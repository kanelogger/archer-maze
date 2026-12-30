#!/usr/bin/env python3
"""Unit and HTTP integration tests for scripts/lighthouse/leaderboard.py."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
import base64
import http.client
import importlib.util
import json
from pathlib import Path
import struct
import sys
import tempfile
import threading
import time
from typing import Any
import unittest
from unittest.mock import patch
import uuid

MODULE_PATH = Path(__file__).with_name("leaderboard.py")
SPEC = importlib.util.spec_from_file_location("archer_leaderboard", MODULE_PATH)
assert SPEC is not None and SPEC.loader is not None
lb = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = lb
SPEC.loader.exec_module(lb)


def make_payload(**overrides: Any) -> dict[str, Any]:
    xp = overrides.get("xp", 142)
    base: dict[str, Any] = {
        "name": "Archer",
        "role": "archer",
        "xp": xp,
        "level": lb.expected_level(xp),
        "kills": 8,
        "deaths": 1,
        "rank": 1,
        "scoreTime": 286.5,
    }
    base.update(overrides)
    return base


class StubVerifier:
    """Supply controlled *server-side* results for ranking and persistence tests."""
    version = "fixture"
    seconds = 0

    def __init__(self) -> None:
        self.results = {}

    def score(self, seed, role, replay):
        score = self.results.pop(replay)
        assert score["role"] == role
        return score


class LeaderboardServerMixin:
    def start_server(
        self,
        data_path: Path,
        rate_limit: int = 100,
        rate_window: float = 60.0,
        verifier=None,
    ) -> tuple[Any, threading.Thread, int]:
        server = lb.create_server(
            "127.0.0.1",
            0,
            data_path,
            rate_limit=rate_limit,
            rate_window=rate_window,
            quiet=True,
            verifier=verifier or StubVerifier(),
        )
        port = server.server_address[1]
        thread = threading.Thread(target=lambda: server.serve_forever(0.05), daemon=True)
        thread.start()
        return server, thread, port

    def stop_server(self, server: Any, thread: threading.Thread) -> None:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)

    def request_raw(
        self,
        port: int,
        method: str,
        path: str,
        body: bytes | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict[str, str], dict[str, Any]]:
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=15)
        try:
            conn.request(method, path, body=body, headers=headers or {})
            resp = conn.getresponse()
            raw = resp.read().decode("utf-8")
            resp_headers = {k.lower(): v for k, v in resp.getheaders()}
            return resp.status, resp_headers, json.loads(raw)
        finally:
            conn.close()

    def post_json(
        self,
        port: int,
        payload: Any,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict[str, str], dict[str, Any]]:
        return self.send_json(port, "/api/leaderboard", payload, headers)

    def send_json(self, port, path, payload, headers=None):
        hdrs = {"Content-Type": "application/json; charset=utf-8"}
        if headers:
            hdrs.update(headers)
        body = json.dumps(payload).encode("utf-8")
        return self.request_raw(port, "POST", path, body=body, headers=hdrs)

    def post_result(self, port, score, headers=None):
        matches = self.server.matches
        ticket = matches.issue({"role": score["role"], "version": "fixture"}, False)
        replay = uuid.uuid4().hex
        matches.verifier.results[replay] = score
        return self.post_json(port, {
            "matchId": ticket["matchId"], "token": ticket["token"],
            "version": ticket["version"], "name": score["name"], "replay": replay,
        }, headers)


class TestExpectedLevel(unittest.TestCase):
    def test_matches_game_progression(self) -> None:
        cases = [
            (0, 1),
            (10, 1),
            (19, 1),
            (20, 2),
            (34, 2),
            (35, 3),
            (54, 3),
            (55, 4),
            (79, 4),
            (80, 5),
            (109, 5),
            (110, 6),
            (999, 6),
        ]
        for xp, expected in cases:
            with self.subTest(xp=xp):
                self.assertEqual(lb.expected_level(xp), expected)


class TestLeaderboardAPI(LeaderboardServerMixin, unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.data_path = Path(self.tmpdir.name) / "leaderboard.json"
        self.server, self.thread, self.port = self.start_server(self.data_path)

    def tearDown(self) -> None:
        self.stop_server(self.server, self.thread)
        self.tmpdir.cleanup()

    def _assert_standard_headers(self, headers: dict[str, str]) -> None:
        self.assertEqual(headers.get("cache-control"), "no-store")
        self.assertEqual(headers.get("content-type"), "application/json; charset=utf-8")

    def test_health_and_empty_get(self) -> None:
        status, headers, body = self.request_raw(self.port, "GET", "/api/leaderboard/health")
        self.assertEqual(status, 200)
        self._assert_standard_headers(headers)
        self.assertEqual(body, {"ok": True, "replayVersion": "fixture", "matchSeconds": 0})

        status, headers, body = self.request_raw(self.port, "GET", "/api/leaderboard")
        self.assertEqual(status, 200)
        self._assert_standard_headers(headers)
        self.assertEqual(body, {"entries": []})

        # Empty/whitespace file also returns []
        self.data_path.write_text("   \n", encoding="utf-8")
        status, headers, body = self.request_raw(self.port, "GET", "/api/leaderboard")
        self.assertEqual(status, 200)
        self._assert_standard_headers(headers)
        self.assertEqual(body, {"entries": []})

    def test_unknown_route_404(self) -> None:
        status, headers, body = self.request_raw(self.port, "GET", "/api/other")
        self.assertEqual(status, 404)
        self._assert_standard_headers(headers)
        self.assertIn("error", body)

        status, headers, body = self.request_raw(self.port, "POST", "/api/other")
        self.assertEqual(status, 404)
        self._assert_standard_headers(headers)
        self.assertIn("error", body)

    def test_insert_schema_normalization_and_rounding(self) -> None:
        payload = make_payload(
            name="  Alpha   One  ",
            role="assassin",
            xp=55,
            level=4,
            kills=6,
            deaths=2,
            rank=2,
            scoreTime=123.456,
        )
        status, headers, body = self.post_result(self.port, payload)
        self.assertEqual(status, 200)
        self._assert_standard_headers(headers)
        self.assertTrue(body["accepted"])
        self.assertEqual(body["placement"], 1)
        entry_id = body["entryId"]
        uuid.UUID(entry_id)

        self.assertEqual(len(body["entries"]), 1)
        entry = body["entries"][0]
        self.assertEqual(entry["id"], entry_id)
        self.assertEqual(entry["name"], "Alpha One")
        self.assertEqual(entry["role"], "assassin")
        self.assertEqual(entry["xp"], 55)
        self.assertEqual(entry["level"], 4)
        self.assertEqual(entry["kills"], 6)
        self.assertEqual(entry["deaths"], 2)
        self.assertEqual(entry["rank"], 2)
        self.assertEqual(entry["scoreTime"], 123.46)
        self.assertTrue(entry["createdAt"].endswith("Z"))
        self.assertRegex(entry["createdAt"], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$")
        datetime.strptime(entry["createdAt"], "%Y-%m-%dT%H:%M:%S.%fZ")

    def test_top_10_truncation_and_strict_qualification(self) -> None:
        for i in range(12):
            xp = 100 + i * 10
            status, _, body = self.post_result(
                self.port,
                make_payload(name=f"P{i}", xp=xp, kills=1, deaths=1, scoreTime=200.0),
            )
            self.assertEqual(status, 200)
            self.assertTrue(body["accepted"])
            self.assertEqual(body["placement"], 1)
            self.assertLessEqual(len(body["entries"]), 10)

        status, _, get_body = self.request_raw(self.port, "GET", "/api/leaderboard")
        self.assertEqual(status, 200)
        entries = get_body["entries"]
        self.assertEqual(len(entries), 10)
        self.assertEqual([e["xp"] for e in entries], [210, 200, 190, 180, 170, 160, 150, 140, 130, 120])

        # Strictly lower score does not qualify
        status, _, low_body = self.post_result(
            self.port,
            make_payload(name="Low", xp=119, kills=99, deaths=0, scoreTime=1.0),
        )
        self.assertEqual(status, 200)
        self.assertFalse(low_body["accepted"])
        self.assertIsNone(low_body["placement"])
        self.assertIsNone(low_body["entryId"])
        self.assertEqual(len(low_body["entries"]), 10)

        # Exact tie with #10 does NOT qualify (must strictly beat #10)
        status, _, tie_body = self.post_result(
            self.port,
            make_payload(name="Tie", xp=120, kills=1, deaths=1, scoreTime=200.0),
        )
        self.assertEqual(status, 200)
        self.assertFalse(tie_body["accepted"])
        self.assertIsNone(tie_body["placement"])
        self.assertIsNone(tie_body["entryId"])
        self.assertEqual(len(tie_body["entries"]), 10)

        # Strictly better than #10 on scoreTime qualifies and evicts old #10
        status, _, win_body = self.post_result(
            self.port,
            make_payload(name="Win", xp=120, kills=1, deaths=1, scoreTime=199.99),
        )
        self.assertEqual(status, 200)
        self.assertTrue(win_body["accepted"])
        self.assertEqual(win_body["placement"], 10)
        self.assertEqual(win_body["entries"][9]["name"], "Win")
        self.assertEqual(len(win_body["entries"]), 10)

    def test_tie_breaking_order(self) -> None:
        # Insert in scrambled order so ranking rules are genuinely tested.
        samples = [
            ("low-xp", dict(xp=80, kills=20, deaths=0, scoreTime=10.0)),
            ("low-kills", dict(xp=120, kills=5, deaths=0, scoreTime=10.0)),
            ("more-deaths", dict(xp=120, kills=10, deaths=3, scoreTime=10.0)),
            ("slower", dict(xp=120, kills=10, deaths=1, scoreTime=200.0)),
            ("best-first", dict(xp=120, kills=10, deaths=1, scoreTime=100.0)),
        ]
        for name, fields in samples:
            status, _, body = self.post_result(self.port, make_payload(name=name, **fields))
            self.assertEqual(status, 200, f"{name}: {body}")
            self.assertTrue(body["accepted"])

        # Add a second entry identical to best-first slightly later -> createdAt asc puts best-first ahead.
        time.sleep(0.01)
        status, _, body = self.post_result(
            self.port,
            make_payload(name="best-second", xp=120, kills=10, deaths=1, scoreTime=100.0),
        )
        self.assertEqual(status, 200, body)
        self.assertEqual(
            [e["name"] for e in body["entries"]],
            [
                "best-first",
                "best-second",
                "slower",
                "more-deaths",
                "low-kills",
                "low-xp",
            ],
        )

    def test_duplicate_nicknames_allowed(self) -> None:
        status1, _, body1 = self.post_result(self.port, make_payload(name="Shadow", xp=100))
        status2, _, body2 = self.post_result(self.port, make_payload(name="Shadow", xp=120))
        self.assertEqual((status1, status2), (200, 200))
        self.assertTrue(body1["accepted"] and body2["accepted"])
        self.assertEqual([e["name"] for e in body2["entries"]], ["Shadow", "Shadow"])
        self.assertNotEqual(body1["entryId"], body2["entryId"])

    def test_invalid_payloads_rejected(self) -> None:
        invalid_cases: list[tuple[str, dict[str, Any]]] = [
            ("bad_role", make_payload(role="mage")),
            ("mismatched_level_low", make_payload(xp=110, level=5)),
            ("mismatched_level_high", make_payload(xp=19, level=2)),
            ("empty_name", make_payload(name="")),
            ("whitespace_name", make_payload(name="   ")),
            ("too_long_name", make_payload(name="A" * 13)),
            ("control_char_nul", make_payload(name="Ab\x00c")),
            ("control_char_nl", make_payload(name="Ab\nc")),
            ("control_char_cr", make_payload(name="Ab\rc")),
            ("control_char_tab", make_payload(name="Ab\tc")),
            ("control_char_del", make_payload(name="Ab\x7fc")),
            ("non_string_name", make_payload(name=1234)),
            ("bool_xp", make_payload(xp=True, level=1)),
            ("bool_level", make_payload(xp=10, level=True)),
            ("bool_kills", make_payload(kills=False)),
            ("bool_deaths", make_payload(deaths=True)),
            ("bool_rank", make_payload(rank=True)),
            ("bool_scoreTime", make_payload(scoreTime=False)),
            ("xp_negative", make_payload(xp=-1, level=1)),
            ("xp_too_high", make_payload(xp=10000, level=6)),
            ("kills_negative", make_payload(kills=-1)),
            ("kills_too_high", make_payload(kills=501)),
            ("deaths_negative", make_payload(deaths=-1)),
            ("deaths_too_high", make_payload(deaths=501)),
            ("rank_low", make_payload(rank=0)),
            ("rank_high", make_payload(rank=9)),
            ("scoreTime_negative", make_payload(scoreTime=-0.1)),
            ("scoreTime_too_high", make_payload(scoreTime=300.01)),
        ]
        for label, payload in invalid_cases:
            with self.subTest(case=label):
                with self.assertRaises(ValueError):
                    lb.validate_result(payload)
                status, headers, body = self.post_json(self.port, payload)
                self.assertEqual(status, 400, f"{label} got {status}: {body}")
                self._assert_standard_headers(headers)
                self.assertIn("error", body)

    def test_nan_inf_non_object_and_malformed_json(self) -> None:
        raw_cases = [
            b'{"name":"A","role":"archer","xp":10,"level":1,"kills":0,"deaths":0,"rank":1,"scoreTime":NaN}',
            b'{"name":"A","role":"archer","xp":10,"level":1,"kills":0,"deaths":0,"rank":1,"scoreTime":Infinity}',
            b'{"name":"A","role":"archer","xp":10,"level":1,"kills":0,"deaths":0,"rank":1,"scoreTime":-Infinity}',
            b"[1,2,3]",
            b'"hello"',
            b"null",
            b"{bad json",
            b"\xff\xfe",
        ]
        headers = {"Content-Type": "application/json"}
        for raw in raw_cases:
            with self.subTest(raw=raw):
                status, resp_headers, body = self.request_raw(
                    self.port, "POST", "/api/leaderboard", body=raw, headers=headers
                )
                self.assertEqual(status, 400)
                self._assert_standard_headers(resp_headers)
                self.assertIn("error", body)

    def test_bad_content_type_and_length_headers(self) -> None:
        valid_body = json.dumps(make_payload()).encode("utf-8")

        for ct in ("text/plain", "application/json-patch+json", ""):
            with self.subTest(content_type=ct):
                hdrs = {"Content-Type": ct} if ct else {}
                status, _, body = self.request_raw(
                    self.port, "POST", "/api/leaderboard", body=valid_body, headers=hdrs
                )
                self.assertEqual(status, 400)
                self.assertIn("error", body)

        # Missing Content-Length (explicitly send raw HTTP/1.1 request)
        raw_missing_len = (
            b"POST /api/leaderboard HTTP/1.1\r\n"
            b"Host: 127.0.0.1\r\n"
            b"Content-Type: application/json\r\n"
            b"Connection: close\r\n\r\n"
        )
        status, body = self._send_raw_socket(raw_missing_len)
        self.assertEqual(status, 400)
        self.assertIn("error", body)

        # Malformed Content-Length
        raw_bad_len = (
            b"POST /api/leaderboard HTTP/1.1\r\n"
            b"Host: 127.0.0.1\r\n"
            b"Content-Type: application/json\r\n"
            b"Content-Length: abc\r\n"
            b"Connection: close\r\n\r\n"
        )
        status, body = self._send_raw_socket(raw_bad_len)
        self.assertEqual(status, 400)
        self.assertIn("error", body)

        # Non-positive Content-Length (zero and negative)
        for bad_len in (b"0", b"-5"):
            raw_nonpos = (
                b"POST /api/leaderboard HTTP/1.1\r\n"
                b"Host: 127.0.0.1\r\n"
                b"Content-Type: application/json\r\n"
                b"Content-Length: " + bad_len + b"\r\n"
                b"Connection: close\r\n\r\n"
            )
            status, body = self._send_raw_socket(raw_nonpos)
            self.assertEqual(status, 400)
            self.assertIn("error", body)

        # Chunked Transfer-Encoding rejected cleanly
        raw_chunked = (
            b"POST /api/leaderboard HTTP/1.1\r\n"
            b"Host: 127.0.0.1\r\n"
            b"Content-Type: application/json\r\n"
            b"Transfer-Encoding: chunked\r\n"
            b"Connection: close\r\n\r\n"
            b"2\r\n{}\r\n0\r\n\r\n"
        )
        status, body = self._send_raw_socket(raw_chunked)
        self.assertEqual(status, 400)
        self.assertIn("error", body)

    def test_oversize_body_413(self) -> None:
        # Reject before reading any body. Sending the full 512 KiB here races
        # the intentional early close and can break the client write.
        status, headers, body = self.request_raw(
            self.port,
            "POST",
            "/api/leaderboard",
            headers={"Content-Type": "application/json", "Content-Length": str(lb.MAX_BODY_BYTES + 1)},
        )
        self.assertEqual(status, 413)
        self._assert_standard_headers(headers)
        self.assertIn("error", body)

        # Server rejects huge declared Content-Length without reading unbounded bytes
        raw_huge = (
            b"POST /api/leaderboard HTTP/1.1\r\n"
            b"Host: 127.0.0.1\r\n"
            b"Content-Type: application/json\r\n"
            b"Content-Length: 999999999\r\n"
            b"Connection: close\r\n\r\n"
        )
        status, body = self._send_raw_socket(raw_huge)
        self.assertEqual(status, 413)
        self.assertIn("error", body)

    def _send_raw_socket(self, raw_request: bytes) -> tuple[int, dict[str, Any]]:
        import socket

        with socket.create_connection(("127.0.0.1", self.port), timeout=5) as sock:
            sock.sendall(raw_request)
            chunks = []
            while True:
                data = sock.recv(4096)
                if not data:
                    break
                chunks.append(data)
        response = b"".join(chunks).decode("utf-8")
        head, _, json_body = response.partition("\r\n\r\n")
        status_code = int(head.splitlines()[0].split()[1])
        return status_code, json.loads(json_body)

    def test_concurrent_posts(self) -> None:
        def submit_one(i: int) -> tuple[int, dict[str, Any]]:
            status, _, body = self.post_result(
                self.port,
                make_payload(name=f"C{i}", xp=50 + i * 5, kills=i % 10, deaths=i % 3),
            )
            return status, body

        with ThreadPoolExecutor(max_workers=10) as pool:
            results = list(pool.map(submit_one, range(20)))

        for status, _ in results:
            self.assertEqual(status, 200)

        status, _, get_body = self.request_raw(self.port, "GET", "/api/leaderboard")
        self.assertEqual(status, 200)
        entries = get_body["entries"]
        self.assertEqual(len(entries), 10)
        xps = [e["xp"] for e in entries]
        self.assertEqual(xps, sorted(xps, reverse=True))
        self.assertEqual(xps, [50 + i * 5 for i in range(19, 9, -1)])

    def test_persistence_across_restart(self) -> None:
        status, _, body = self.post_result(
            self.port,
            make_payload(name="Persist", xp=160, kills=9, deaths=1, scoreTime=180.25),
        )
        self.assertEqual(status, 200)
        entry_id = body["entryId"]

        # No stray temp files left behind
        tmp_files = list(self.data_path.parent.glob("*.tmp"))
        self.assertEqual(tmp_files, [])

        self.stop_server(self.server, self.thread)
        self.server, self.thread, self.port = self.start_server(self.data_path)

        status, _, get_body = self.request_raw(self.port, "GET", "/api/leaderboard")
        self.assertEqual(status, 200)
        self.assertEqual(len(get_body["entries"]), 1)
        self.assertEqual(get_body["entries"][0]["id"], entry_id)
        self.assertEqual(get_body["entries"][0]["name"], "Persist")


class TestReplayAPI(LeaderboardServerMixin, unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.verifier = lb.ReplayVerifier(lb.DEFAULT_VERIFIER)

    def setUp(self):
        tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(tmpdir.cleanup)
        self.data_path = Path(tmpdir.name) / "board.json"
        self.server, thread, self.port = self.start_server(self.data_path, verifier=self.verifier)
        self.addCleanup(self.stop_server, self.server, thread)
        # Isolate the HTTP service's clock. The Node worker always plays all 18,000 ticks.
        timer = patch.object(lb, "time", wraps=time)
        self.clock = timer.start().monotonic
        self.addCleanup(timer.stop)
        self.clock.return_value = 100
        self.version = self.verifier.version

    def start(self, role="archer", **more):
        status, headers, ticket = self.send_json(self.port, "/api/leaderboard/start",
                                                 {"version": self.version, "role": role, **more})
        self.assertEqual(status, 200)
        self.assertEqual(headers["cache-control"], "no-store")
        self.assertEqual(ticket["role"], role)
        self.assertEqual(ticket["version"], self.version)
        return ticket

    def submission(self, ticket):
        # One run of neutral input for a full match.
        recording = base64.b64encode(struct.pack(">HHdd", 18000, 4, 0, 0)).decode()
        return {k: ticket[k] for k in ("matchId", "token", "version")} | {
            "name": "走迷宫", "replay": recording,
        }

    def test_health_identifies_the_bundled_rules_without_issuing_tickets(self):
        status, _, health = self.request_raw(self.port, "GET", "/api/leaderboard/health")
        self.assertEqual(status, 200)
        self.assertEqual(health, {"ok": True, "replayVersion": self.version, "matchSeconds": 300})
        self.assertFalse(self.server.matches.active)
        self.assertFalse(self.server.matches.drafts)

    def test_legacy_and_client_chosen_rules_are_rejected(self):
        self.assertEqual(self.post_json(self.port, make_payload())[0], 400)
        for payload in [
            {"version": "old", "role": "archer"},
            {"version": self.version, "role": "admin"},
            {"version": self.version, "role": "archer", "seed": 123},
            {"version": self.version, "role": "archer", "started": 0},
        ]:
            self.assertEqual(self.send_json(self.port, "/api/leaderboard/start", payload)[0], 400)
        ticket = self.start()
        body = self.submission(ticket)
        self.clock.return_value += 300
        for extra in [make_payload(), {"xp": 9999}, {"seed": 3}, {"role": "assassin"},
                      {"name": "\ud800"}, {"replay": []}, {"name": " "}, {"token": []}]:
            self.assertEqual(self.post_json(self.port, body | extra)[0], 400)
        for extra in [{"version": "old"}, {"token": "0" * 64}, {"matchId": "0" * 32}]:
            self.assertEqual(self.post_json(self.port, body | extra)[0], 409)
        self.assertFalse(self.data_path.exists())

    def test_draft_cannot_start_clock_and_is_consumed_once(self):
        with patch.object(lb.secrets, "randbits", return_value=42):
            status, _, draft = self.send_json(self.port, "/api/leaderboard/prepare", {"version": self.version})
        self.assertEqual(status, 200)
        self.assertNotIn("token", draft)
        self.clock.return_value += 350
        ticket = self.start("assassin", draftId=draft["draftId"])
        self.assertEqual(ticket["seed"], draft["seed"])
        self.assertNotIn(draft["draftId"], self.server.matches.drafts)
        body = self.submission(ticket)
        self.clock.return_value += 299.99
        self.assertEqual(self.post_json(self.port, body)[0], 425)
        self.clock.return_value += 0.02
        status, _, result = self.post_json(self.port, body)
        self.assertEqual(status, 200)
        entry = result["entries"][0]
        self.assertEqual(entry["role"], "assassin")
        self.assertEqual(entry["name"], body["name"])
        self.assertEqual(entry["xp"], 10)
        self.assertEqual(entry["kills"], 0)
        self.assertEqual(set(entry), set(lb.REQUIRED_FIELDS) | {"id", "createdAt"})
        self.assertEqual(self.post_json(self.port, body)[0], 409)

    def test_largest_recording_and_small_start_limit(self):
        status, _, _ = self.send_json(self.port, "/api/leaderboard/start", {"padding": "x" * 2048})
        self.assertEqual(status, 413)
        body = self.submission(self.start())
        body["replay"] = base64.b64encode(b"".join(
            struct.pack(">HHdd", 1, 4, i / 1000, 0) for i in range(18000)
        )).decode()
        self.clock.return_value += 300
        self.assertEqual(self.post_json(self.port, body)[0], 200)

    def test_capacity_never_evicts_active_tickets_and_expiry_frees_space(self):
        with patch.object(lb, "MAX_SESSIONS", 1):
            first = self.start()
            status, _, _ = self.send_json(self.port, "/api/leaderboard/start",
                                          {"role": "archer", "version": self.version})
            self.assertEqual(status, 429)
            self.assertIn(first["matchId"], self.server.matches.active)
            self.clock.return_value += lb.MATCH_TTL
            self.start()
            self.assertNotIn(first["matchId"], self.server.matches.active)

    def test_start_quota_does_not_block_scoring(self):
        ticket = self.start()
        for _ in range(19):
            self.start()
        status, _, _ = self.send_json(self.port, "/api/leaderboard/start",
                                      {"role": "archer", "version": self.version})
        self.assertEqual(status, 429)
        self.assertEqual(self.post_json(self.port, self.submission(ticket))[0], 425)

    def test_racing_submissions_have_one_winner(self):
        body = self.submission(self.start())
        self.clock.return_value += 300
        with ThreadPoolExecutor(max_workers=4) as pool:
            statuses = list(pool.map(lambda _: self.post_json(self.port, body)[0], range(4)))
        self.assertEqual(sorted(statuses), [200, 409, 409, 409])
        self.assertEqual(len(self.server.store.list_entries()), 1)

    def test_expired_match_and_invalid_replay(self):
        expired = self.submission(self.start())
        self.clock.return_value += lb.MATCH_TTL
        self.assertEqual(self.post_json(self.port, expired)[0], 409)
        body = self.submission(self.start())
        self.clock.return_value += 300
        self.assertEqual(self.post_json(self.port, body | {"replay": "AAAA"})[0], 422)
        self.assertEqual(self.post_json(self.port, body)[0], 409)
        self.assertFalse(self.data_path.exists())

    def test_busy_and_unavailable_workers_fail_closed(self):
        body = self.submission(self.start())
        self.clock.return_value += 300
        slots = self.server.matches.slots
        with slots, slots:
            self.assertEqual(self.post_json(self.port, body)[0], 429)
        with patch.object(self.verifier, "score", side_effect=TimeoutError):
            self.assertEqual(self.post_json(self.port, body)[0], 503)
        self.assertEqual(self.post_json(self.port, body)[0], 409)
        self.assertFalse(self.data_path.exists())


class TestRateLimiting(LeaderboardServerMixin, unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.data_path = Path(self.tmpdir.name) / "leaderboard.json"
        self.server, self.thread, self.port = self.start_server(
            self.data_path, rate_limit=5, rate_window=0.35
        )

    def tearDown(self) -> None:
        self.stop_server(self.server, self.thread)
        self.tmpdir.cleanup()

    def test_rate_limit_per_ip_and_no_get_counting(self) -> None:
        # GET and health never consume POST rate limit budget.
        for _ in range(8):
            s1, _, _ = self.request_raw(
                self.port, "GET", "/api/leaderboard", headers={"X-Real-IP": "10.0.0.1"}
            )
            s2, _, _ = self.request_raw(
                self.port, "GET", "/api/leaderboard/health", headers={"X-Real-IP": "10.0.0.1"}
            )
            self.assertEqual((s1, s2), (200, 200))

        # 5 POSTs allowed from IP A; 6th gets 429.
        for i in range(5):
            status, _, body = self.post_result(
                self.port,
                make_payload(name=f"A{i}", xp=50 + i),
                headers={"X-Real-IP": "10.0.0.1"},
            )
            self.assertEqual(status, 200, body)

        status, headers, body = self.post_result(
            self.port,
            make_payload(name="A5", xp=60),
            headers={"X-Real-IP": "10.0.0.1"},
        )
        self.assertEqual(status, 429)
        self.assertEqual(headers.get("cache-control"), "no-store")
        self.assertIn("error", body)

        # GET / health remain 200 even while IP A is rate-limited.
        s1, _, _ = self.request_raw(
            self.port, "GET", "/api/leaderboard", headers={"X-Real-IP": "10.0.0.1"}
        )
        s2, _, _ = self.request_raw(
            self.port, "GET", "/api/leaderboard/health", headers={"X-Real-IP": "10.0.0.1"}
        )
        self.assertEqual((s1, s2), (200, 200))

        # Different X-Real-IP has its own quota.
        status, _, _ = self.post_result(
            self.port,
            make_payload(name="B0", xp=80),
            headers={"X-Real-IP": "10.0.0.2"},
        )
        self.assertEqual(status, 200)

        # Wait for sliding window to expire and verify IP A recovers.
        time.sleep(0.4)
        status, _, _ = self.post_result(
            self.port,
            make_payload(name="A_retry", xp=90),
            headers={"X-Real-IP": "10.0.0.1"},
        )
        self.assertEqual(status, 200)

    def test_keepalive_connection_after_429(self) -> None:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=15)
        try:
            hdrs = {
                "Content-Type": "application/json; charset=utf-8",
                "X-Real-IP": "10.0.0.9",
            }
            for i in range(5):
                body = json.dumps(make_payload(name=f"K{i}", xp=60 + i)).encode("utf-8")
                conn.request("POST", "/api/leaderboard", body=body, headers=hdrs)
                resp = conn.getresponse()
                resp.read()
                self.assertEqual(resp.status, 400)  # legacy client, still rate limited

            # 6th POST triggers 429 and must send Connection: close so unread body doesn't poison keep-alive.
            body = json.dumps(make_payload(name="K5", xp=70)).encode("utf-8")
            conn.request("POST", "/api/leaderboard", body=body, headers=hdrs)
            resp = conn.getresponse()
            raw = resp.read().decode("utf-8")
            self.assertEqual(resp.status, 429)
            self.assertEqual((resp.getheader("Connection") or "").lower(), "close")
            self.assertIn("error", json.loads(raw))

            # Following GET on the same HTTPConnection succeeds cleanly with 200.
            conn.request("GET", "/api/leaderboard/health")
            resp = conn.getresponse()
            raw = resp.read().decode("utf-8")
            self.assertEqual(resp.status, 200)
            self.assertTrue(json.loads(raw)["ok"])
        finally:
            conn.close()


if __name__ == "__main__":
    unittest.main()
