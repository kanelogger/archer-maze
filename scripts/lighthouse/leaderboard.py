#!/usr/bin/env python3
"""Replay-verified Top 10 leaderboard service for Archer Maze."""

from __future__ import annotations

from collections import deque
from contextlib import contextmanager
from datetime import datetime, timezone
import fcntl
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import os
from pathlib import Path
import re
import secrets
import subprocess
import tempfile
import threading
import time
from typing import Any, Iterator, NamedTuple
from urllib.parse import urlsplit
import uuid

LEVELS: tuple[int, ...] = (10, 20, 35, 55, 80, 110)
MAX_ENTRIES = 10
MAX_BODY_BYTES = 512 * 1024  # 18,000 20-byte runs, Base64 + JSON
MAX_SESSIONS = 4096
MATCH_TTL = 30 * 60
DEFAULT_VERIFIER = Path(__file__).resolve().parents[2] / "output/leaderboard/verify.mjs"
NICKNAME_MAX = 12
ALLOWED_ROLES: frozenset[str] = frozenset(("archer", "assassin"))
CONTROL_CHAR_RE = re.compile(r"[\x00-\x1f\x7f]")
WHITESPACE_RE = re.compile(r"\s+")
REQUIRED_FIELDS: tuple[str, ...] = (
    "name",
    "role",
    "xp",
    "level",
    "kills",
    "deaths",
    "rank",
    "scoreTime",
)


def expected_level(xp: int) -> int:
    """Match src/core/progression.ts statsFor(xp) level calculation."""
    level = 1
    while level < len(LEVELS) and xp >= LEVELS[level]:
        level += 1
    return level


def utc_now_iso() -> str:
    """Return current UTC timestamp in ISO-8601 format with millisecond Z suffix."""
    now = datetime.now(timezone.utc)
    return now.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now.microsecond // 1000:03d}Z"


def score_key(entry: dict[str, Any]) -> tuple[int, int, int, float]:
    """Comparable tuple for strict ranking comparison (excluding createdAt)."""
    return (
        -int(entry["xp"]),
        -int(entry["kills"]),
        int(entry["deaths"]),
        float(entry["scoreTime"]),
    )


def rank_key(entry: dict[str, Any]) -> tuple[int, int, int, float, str]:
    """Full deterministic ranking key aligned with compareRank + createdAt asc."""
    return (*score_key(entry), str(entry["createdAt"]))


def _reject_json_constant(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token}")


def _validate_int(payload: dict[str, Any], field: str, lo: int, hi: int) -> int:
    if field not in payload:
        raise ValueError(f"Missing field: {field}")
    value = payload[field]
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"Field '{field}' must be an integer")
    if value < lo or value > hi:
        raise ValueError(f"Field '{field}' must be between {lo} and {hi}")
    return value


def _validate_name(payload: dict[str, Any]) -> str:
    if "name" not in payload:
        raise ValueError("Missing field: name")
    raw = payload["name"]
    if not isinstance(raw, str):
        raise ValueError("Field 'name' must be a string")
    if CONTROL_CHAR_RE.search(raw) or re.search(r"[\ud800-\udfff]", raw):
        raise ValueError("Field 'name' must not contain control characters")
    normalized = WHITESPACE_RE.sub(" ", raw.strip())
    if not normalized:
        raise ValueError("Field 'name' must not be empty")
    if len(normalized) > NICKNAME_MAX:
        raise ValueError(f"Field 'name' must be at most {NICKNAME_MAX} characters")
    return normalized


def validate_result(payload: Any) -> dict[str, Any]:
    """Sanity-check the private verifier output before writing."""
    if not isinstance(payload, dict):
        raise ValueError("Request body must be a JSON object")

    for field in REQUIRED_FIELDS:
        if field not in payload:
            raise ValueError(f"Missing field: {field}")

    name = _validate_name(payload)

    role = payload["role"]
    if not isinstance(role, str) or role not in ALLOWED_ROLES:
        raise ValueError("Field 'role' must be 'archer' or 'assassin'")

    xp = _validate_int(payload, "xp", 0, 9999)
    level = payload["level"]
    if isinstance(level, bool) or not isinstance(level, int):
        raise ValueError("Field 'level' must be an integer")
    want_level = expected_level(xp)
    if level != want_level:
        raise ValueError(f"Field 'level' must equal {want_level} for xp={xp}")

    kills = _validate_int(payload, "kills", 0, 500)
    deaths = _validate_int(payload, "deaths", 0, 500)
    rank = _validate_int(payload, "rank", 1, 8)

    raw_score_time = payload["scoreTime"]
    if isinstance(raw_score_time, bool) or not isinstance(raw_score_time, (int, float)):
        raise ValueError("Field 'scoreTime' must be a finite number")
    score_time_float = float(raw_score_time)
    if not math.isfinite(score_time_float):
        raise ValueError("Field 'scoreTime' must be a finite number")
    if score_time_float < 0 or score_time_float > 300:
        raise ValueError("Field 'scoreTime' must be between 0 and 300")
    score_time = round(score_time_float, 2)

    return {
        "name": name,
        "role": role,
        "xp": xp,
        "level": level,
        "kills": kills,
        "deaths": deaths,
        "rank": rank,
        "scoreTime": score_time,
    }


def _is_json_content_type(header_value: str) -> bool:
    lowered = header_value.strip().lower()
    if not lowered.startswith("application/json"):
        return False
    if len(lowered) == len("application/json"):
        return True
    next_char = lowered[len("application/json")]
    return next_char == ";" or next_char.isspace()


class SlidingWindowRateLimiter:
    """Thread-safe sliding-window per-IP rate limiter with bounded memory."""

    def __init__(self, limit: int, window_seconds: float) -> None:
        self.limit = limit
        self.window_seconds = window_seconds
        self._lock = threading.Lock()
        self._buckets: dict[str, deque[float]] = {}
        self._last_prune = time.monotonic()

    def allow(self, key: str) -> bool:
        now = time.monotonic()
        cutoff = now - self.window_seconds
        with self._lock:
            if (
                len(self._buckets) > 256
                or now - self._last_prune >= max(self.window_seconds, 1.0)
            ):
                stale_keys = []
                for ip, dq in self._buckets.items():
                    while dq and dq[0] <= cutoff:
                        dq.popleft()
                    if not dq:
                        stale_keys.append(ip)
                for ip in stale_keys:
                    del self._buckets[ip]
                self._last_prune = now

            if self.limit <= 0:
                return False

            dq = self._buckets.get(key)
            if dq is None:
                dq = deque()
                self._buckets[key] = dq
            else:
                while dq and dq[0] <= cutoff:
                    dq.popleft()

            if len(dq) >= self.limit:
                return False

            dq.append(now)
            return True


class LeaderboardStore:
    """File-backed Top 10 store with in-process lock, flock, and atomic writes."""

    def __init__(self, data_path: Path) -> None:
        self.data_path = Path(data_path)
        self.lock_path = self.data_path.with_name(f"{self.data_path.name}.lock")
        self._thread_lock = threading.Lock()

    @contextmanager
    def _locked(self) -> Iterator[None]:
        with self._thread_lock:
            self.data_path.parent.mkdir(parents=True, exist_ok=True)
            with self.lock_path.open("a+", encoding="utf-8") as lock_file:
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
                try:
                    yield
                finally:
                    fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)

    def _read_unlocked(self) -> list[dict[str, Any]]:
        if not self.data_path.exists():
            return []
        raw = self.data_path.read_text(encoding="utf-8").strip()
        if not raw:
            return []
        data = json.loads(raw)
        if not isinstance(data, list):
            raise ValueError("Corrupt leaderboard data: expected JSON array")
        entries = [entry for entry in data if isinstance(entry, dict)]
        entries.sort(key=rank_key)
        return entries[:MAX_ENTRIES]

    def _write_unlocked(self, entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
        trimmed = sorted(entries, key=rank_key)[:MAX_ENTRIES]
        tmp_path: str | None = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                dir=str(self.data_path.parent),
                prefix=f".{self.data_path.name}.",
                suffix=".tmp",
                delete=False,
            ) as tmp_file:
                tmp_path = tmp_file.name
                json.dump(trimmed, tmp_file, ensure_ascii=False, indent=2)
                tmp_file.write("\n")
                tmp_file.flush()
                os.fsync(tmp_file.fileno())
            os.replace(tmp_path, self.data_path)
            tmp_path = None
            try:
                dir_fd = os.open(str(self.data_path.parent), os.O_RDONLY)
                try:
                    os.fsync(dir_fd)
                finally:
                    os.close(dir_fd)
            except OSError:
                pass
        finally:
            if tmp_path is not None:
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass
        return trimmed

    def list_entries(self) -> list[dict[str, Any]]:
        with self._locked():
            return self._read_unlocked()

    def submit(
        self, candidate: dict[str, Any]
    ) -> tuple[bool, int | None, str | None, list[dict[str, Any]]]:
        with self._locked():
            entries = self._read_unlocked()
            if len(entries) >= MAX_ENTRIES and score_key(candidate) >= score_key(
                entries[MAX_ENTRIES - 1]
            ):
                return False, None, None, entries

            entry: dict[str, Any] = {
                "id": str(uuid.uuid4()),
                "name": candidate["name"],
                "role": candidate["role"],
                "xp": candidate["xp"],
                "level": candidate["level"],
                "kills": candidate["kills"],
                "deaths": candidate["deaths"],
                "rank": candidate["rank"],
                "scoreTime": candidate["scoreTime"],
                "createdAt": utc_now_iso(),
            }
            updated = self._write_unlocked([*entries, entry])
            placement = next(
                (idx + 1 for idx, item in enumerate(updated) if item["id"] == entry["id"]),
                None,
            )
            if placement is None:
                return False, None, None, updated
            return True, placement, entry["id"], updated


class RequestError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


class ReplayVerifier:
    """Run a bounded, isolated simulation with the exact game rules from the build."""

    def __init__(self, path: Path) -> None:
        self.command = ["node", str(path.resolve())]
        info = subprocess.run(
            [*self.command, "--info"], check=True, capture_output=True, timeout=5
        )
        rules = json.loads(info.stdout)
        self.version = rules["version"]
        self.seconds = rules["seconds"]

    def score(self, seed: int, role: str, replay: str) -> dict[str, Any]:
        # Use stdin, never command-line arguments, for the untrusted recording.
        data = {"version": self.version, "seed": seed, "role": role, "replay": replay}
        result = subprocess.run(
            self.command, input=json.dumps(data).encode(), capture_output=True, timeout=10
        )
        if result.returncode == 2:
            raise RequestError(422, "操作记录无效，无法记入全服榜")
        result.check_returncode()
        score = json.loads(result.stdout)
        if not isinstance(score, dict) or score.get("role") != role:
            raise RuntimeError("Unexpected verifier result")
        return score


class Ticket(NamedTuple):
    started: float
    token: str
    seed: int
    role: str


class Matches:
    """Process-local tickets. A restart invalidates pending matches, never revives them."""

    def __init__(self, verifier: ReplayVerifier) -> None:
        self.verifier = verifier
        self.lock = threading.Lock()
        self.slots = threading.BoundedSemaphore(2)
        self.drafts: dict[str, tuple[float, int]] = {}
        self.active: dict[str, Ticket] = {}

    def _prune(self, now: float) -> None:
        # Insertion order is monotonic. Never evict live tickets to make room.
        for records, lifetime in ((self.drafts, 600), (self.active, MATCH_TTL)):
            while records:
                key = next(iter(records))
                if now - records[key][0] < lifetime:
                    break
                del records[key]

    def issue(self, payload: Any, prepare: bool) -> dict[str, Any]:
        if not isinstance(payload, dict) or payload.get("version") != self.verifier.version:
            raise RequestError(400, "游戏版本已更新，请刷新页面")
        with self.lock:
            now = time.monotonic()
            self._prune(now)
            if prepare:
                # Optional menu preloading only. A draft cannot submit or start the clock.
                if set(payload) != {"version"}:
                    raise RequestError(400, "无效的预加载请求")
                if len(self.drafts) >= MAX_SESSIONS:
                    raise RequestError(429, "请稍后再试")
                draft_id = secrets.token_hex(16)
                seed = secrets.randbits(32)
                self.drafts[draft_id] = now, seed
                return {"draftId": draft_id, "seed": seed, "version": self.verifier.version}

            role = payload.get("role")
            draft_id = payload.get("draftId", "")
            if (payload.keys() - {"role", "version", "draftId"} or
                    not isinstance(role, str) or role not in ALLOWED_ROLES or
                    not isinstance(draft_id, str)):
                raise RequestError(400, "无效的开局请求")
            if len(self.active) >= MAX_SESSIONS:
                raise RequestError(429, "请稍后再试")
            draft = self.drafts.pop(draft_id, None)
            seed = draft[1] if draft else secrets.randbits(32)
            match_id, token = secrets.token_hex(16), secrets.token_hex(32)
            self.active[match_id] = Ticket(now, token, seed, role)
            return {"matchId": match_id, "token": token, "seed": seed,
                    "role": role, "version": self.verifier.version}

    def verify(self, payload: Any) -> dict[str, Any]:
        fields = {"matchId", "token", "version", "name", "replay"}
        if not isinstance(payload, dict) or set(payload) != fields:
            raise RequestError(400, "请使用新版游戏完成对局后再提交")
        if payload["version"] != self.verifier.version:
            raise RequestError(409, "游戏版本已更新，请刷新页面")
        try:
            name = _validate_name(payload)
        except ValueError as exc:
            raise RequestError(400, "昵称无效") from exc
        match_id, token, replay = payload["matchId"], payload["token"], payload["replay"]
        if (not isinstance(match_id, str) or not isinstance(token, str) or
                not re.fullmatch(r"[a-f0-9]{32}", match_id) or
                not re.fullmatch(r"[a-f0-9]{64}", token) or
                not isinstance(replay, str) or not replay or not replay.isascii()):
            raise RequestError(400, "无效的对局凭证或操作记录")

        with self.lock:
            now = time.monotonic()
            self._prune(now)
            match = self.active.get(match_id)
            if not match or not secrets.compare_digest(match.token, token):
                raise RequestError(409, "对局凭证已失效或已使用")
            if now - match.started < self.verifier.seconds:
                raise RequestError(425, "对局时间不足，请稍后再试")
            if not self.slots.acquire(blocking=False):
                raise RequestError(429, "验证繁忙，请稍后再试")
            # Claim once before expensive work, even if the recording turns out invalid.
            del self.active[match_id]

        try:
            score = self.verifier.score(match.seed, match.role, replay)
            return validate_result({**score, "name": name})
        finally:
            self.slots.release()


class LeaderboardHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(
        self,
        server_address: tuple[str, int],
        store: LeaderboardStore,
        rate_limiter: SlidingWindowRateLimiter,
        verifier: ReplayVerifier,
        quiet: bool = False,
    ) -> None:
        self.store = store
        self.rate_limiter = rate_limiter
        self.starts = SlidingWindowRateLimiter(20, 60)
        self.matches = Matches(verifier)
        self.quiet = quiet
        super().__init__(server_address, LeaderboardRequestHandler)


class LeaderboardRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server: LeaderboardHTTPServer

    def log_message(self, format: str, *args: Any) -> None:
        if not self.server.quiet:
            super().log_message(format, *args)

    def _client_ip(self) -> str:
        real_ip = self.headers.get("X-Real-IP", "").strip()
        if real_ip:
            return real_ip
        return str(self.client_address[0])

    def _send_json(self, status: int, body: dict[str, Any]) -> None:
        payload = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(payload)))
            if self.close_connection:
                self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _read_post_body(self, limit: int) -> bytes | None:
        transfer_encoding = self.headers.get("Transfer-Encoding", "").strip()
        if transfer_encoding:
            self.close_connection = True
            self._send_json(400, {"error": "Transfer-Encoding is not supported"})
            return None

        raw_length = self.headers.get("Content-Length")
        if raw_length is None:
            self.close_connection = True
            self._send_json(400, {"error": "Missing Content-Length header"})
            return None

        length_text = raw_length.strip()
        if len(length_text) > 16 or not length_text.isascii() or not length_text.isdigit():
            self.close_connection = True
            self._send_json(400, {"error": "Invalid Content-Length header"})
            return None

        content_length = int(length_text)
        if content_length <= 0:
            self.close_connection = True
            self._send_json(400, {"error": "Content-Length must be positive"})
            return None

        if content_length > limit:
            self.close_connection = True
            self._send_json(413, {"error": f"Request body exceeds {limit} bytes"})
            return None

        body = self.rfile.read(content_length)
        if len(body) != content_length:
            self.close_connection = True
            self._send_json(400, {"error": "Incomplete request body"})
            return None
        return body

    def do_GET(self) -> None:
        path = urlsplit(self.path).path
        if path == "/api/leaderboard/health":
            verifier = self.server.matches.verifier
            self._send_json(200, {"ok": True, "replayVersion": verifier.version,
                                  "matchSeconds": verifier.seconds})
            return
        if path == "/api/leaderboard":
            try:
                entries = self.server.store.list_entries()
            except Exception as exc:
                self.log_message("failed to read leaderboard: %s", exc)
                self._send_json(500, {"error": "Failed to read leaderboard"})
                return
            self._send_json(200, {"entries": entries})
            return
        self._send_json(404, {"error": "Not found"})

    def do_POST(self) -> None:
        path = urlsplit(self.path).path
        if path not in ("/api/leaderboard", "/api/leaderboard/prepare", "/api/leaderboard/start"):
            self.close_connection = True
            self._send_json(404, {"error": "Not found"})
            return

        submitting = path == "/api/leaderboard"
        limiter = self.server.rate_limiter if submitting else self.server.starts
        if not limiter.allow(self._client_ip()):
            self.close_connection = True
            self._send_json(429, {"error": "请求过于频繁，请稍后再试"})
            return

        content_type = self.headers.get("Content-Type", "")
        if not _is_json_content_type(content_type):
            self.close_connection = True
            self._send_json(400, {"error": "Content-Type must be application/json"})
            return

        body = self._read_post_body(MAX_BODY_BYTES if submitting else 2048)
        if body is None:
            return

        try:
            text = body.decode("utf-8")
            parsed = json.loads(text, parse_constant=_reject_json_constant)
        except (ValueError, RecursionError):
            self._send_json(400, {"error": "Invalid JSON body"})
            return

        try:
            if not submitting:
                self._send_json(200, self.server.matches.issue(parsed, path.endswith("/prepare")))
                return
            candidate = self.server.matches.verify(parsed)
        except RequestError as exc:
            self._send_json(exc.status, {"error": str(exc)})
            return
        except Exception as exc:
            self.log_message("match verification failed: %s", type(exc).__name__)
            self._send_json(503, {"error": "暂时无法验证本局"})
            return

        try:
            accepted, placement, entry_id, entries = self.server.store.submit(candidate)
        except Exception as exc:
            self.log_message("failed to write leaderboard: %s", exc)
            self._send_json(500, {"error": "Failed to persist leaderboard"})
            return

        self._send_json(
            200,
            {
                "accepted": accepted,
                "placement": placement,
                "entryId": entry_id,
                "entries": entries,
            },
        )


def create_server(
    host: str,
    port: int,
    data_path: Path,
    rate_limit: int = 5,
    rate_window: float = 60.0,
    quiet: bool = False,
    verifier: ReplayVerifier | None = None,
) -> LeaderboardHTTPServer:
    store = LeaderboardStore(data_path)
    limiter = SlidingWindowRateLimiter(limit=rate_limit, window_seconds=rate_window)
    if verifier is None:
        verifier = ReplayVerifier(Path(os.environ.get("LEADERBOARD_VERIFIER", DEFAULT_VERIFIER)))
    return LeaderboardHTTPServer((host, port), store, limiter, verifier, quiet=quiet)


def main() -> None:
    host = os.environ.get("LEADERBOARD_HOST", "127.0.0.1")
    port = int(os.environ.get("LEADERBOARD_PORT", "8787"))
    data_path = Path(
        os.environ.get("LEADERBOARD_DATA", "/var/lib/archer-leaderboard/leaderboard.json")
    )
    rate_limit = int(os.environ.get("LEADERBOARD_RATE_LIMIT", "5"))
    rate_window = float(os.environ.get("LEADERBOARD_RATE_WINDOW", "60"))

    server = create_server(host, port, data_path, rate_limit=rate_limit, rate_window=rate_window)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
