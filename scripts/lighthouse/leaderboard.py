#!/usr/bin/env python3
"""Zero-dependency Top 10 leaderboard microservice for Archer Maze."""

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
import tempfile
import threading
import time
from typing import Any, Iterator
from urllib.parse import urlsplit
import uuid

LEVELS: tuple[int, ...] = (10, 20, 35, 55, 80, 110)
MAX_ENTRIES = 10
MAX_BODY_BYTES = 2048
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
    if CONTROL_CHAR_RE.search(raw):
        raise ValueError("Field 'name' must not contain control characters")
    normalized = WHITESPACE_RE.sub(" ", raw.strip())
    if not normalized:
        raise ValueError("Field 'name' must not be empty")
    if len(normalized) > NICKNAME_MAX:
        raise ValueError(f"Field 'name' must be at most {NICKNAME_MAX} characters")
    return normalized


def validate_submission(payload: Any) -> dict[str, Any]:
    """Validate and normalize a POST /api/leaderboard JSON payload."""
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


class LeaderboardHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(
        self,
        server_address: tuple[str, int],
        store: LeaderboardStore,
        rate_limiter: SlidingWindowRateLimiter,
        quiet: bool = False,
    ) -> None:
        self.store = store
        self.rate_limiter = rate_limiter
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

    def _read_post_body(self) -> bytes | None:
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
        if not length_text.isascii() or not length_text.isdigit():
            self.close_connection = True
            self._send_json(400, {"error": "Invalid Content-Length header"})
            return None

        content_length = int(length_text)
        if content_length <= 0:
            self.close_connection = True
            self._send_json(400, {"error": "Content-Length must be positive"})
            return None

        if content_length > MAX_BODY_BYTES:
            self.close_connection = True
            self._send_json(413, {"error": f"Request body exceeds {MAX_BODY_BYTES} bytes"})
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
            self._send_json(200, {"ok": True})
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
        if path != "/api/leaderboard":
            self.close_connection = True
            self._send_json(404, {"error": "Not found"})
            return

        if not self.server.rate_limiter.allow(self._client_ip()):
            self.close_connection = True
            self._send_json(429, {"error": "Too many submissions, please try again later"})
            return

        content_type = self.headers.get("Content-Type", "")
        if not _is_json_content_type(content_type):
            self.close_connection = True
            self._send_json(400, {"error": "Content-Type must be application/json"})
            return

        body = self._read_post_body()
        if body is None:
            return

        try:
            text = body.decode("utf-8")
            parsed = json.loads(text, parse_constant=_reject_json_constant)
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError):
            self._send_json(400, {"error": "Invalid JSON body"})
            return

        try:
            candidate = validate_submission(parsed)
        except ValueError as exc:
            self._send_json(400, {"error": str(exc)})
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
) -> LeaderboardHTTPServer:
    store = LeaderboardStore(data_path)
    limiter = SlidingWindowRateLimiter(limit=rate_limit, window_seconds=rate_window)
    return LeaderboardHTTPServer((host, port), store, limiter, quiet=quiet)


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
