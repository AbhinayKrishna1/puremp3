import concurrent.futures
import hashlib
import hmac
import http.client
import json
import os
from pathlib import Path
import socket
import sqlite3
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch

import server


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.paths = patch.multiple(server, DATA_DIR=root, DB_PATH=root / "db.sqlite3",
                                    SECRET_FILE=root / ".secret")
        self.paths.start()
        self.addCleanup(self.paths.stop)
        self.environment = patch.dict(os.environ, {"APP_HMAC_SECRET": "test-secret-" * 8})
        self.environment.start()
        self.addCleanup(self.environment.stop)
        self.cfg = server.load_app_config()
        server.init_db(self.cfg)
        self.httpd = server.AudioHTTPServer(("127.0.0.1", 0), server.DynamicAudioSuiteHandler)
        self.thread = threading.Thread(target=self.httpd.serve_forever,
                                       kwargs={"poll_interval": 0.01}, daemon=True)
        self.thread.start()
        self.addCleanup(self.close_server)

    def close_server(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=5)

    def request(self, path, body=None, method=None, headers=None, raw=None):
        conn = http.client.HTTPConnection(*self.httpd.server_address, timeout=10)
        try:
            data = raw if raw is not None else (json.dumps(body) if body is not None else None)
            conn.request(method or ("POST" if data is not None else "GET"), path, data,
                         {"Content-Type": "application/json", **(headers or {})})
            response = conn.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            conn.close()

    def post(self, path, body):
        status, _, raw = self.request(path, body)
        return status, json.loads(raw)

    def activate(self):
        key = server.issue_license("Test Pro", 30)
        status, data = self.post("/api/pro/activate", {"license_key": key})
        self.assertEqual(status, 200)
        return key, data

    def test_static_routes_modules_and_headers(self):
        paths = ["/", self.cfg["tools"][0]["slug"], "/privacy", "/js/app.js", "/js/media.js"]
        for path in paths:
            with self.subTest(path=path):
                status, headers, body = self.request(path)
                self.assertEqual(status, 200)
                self.assertTrue(body)
                self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
                self.assertIn("frame-ancestors 'none'", headers["Content-Security-Policy"])
                self.assertIn("worker-src 'self'", headers["Content-Security-Policy"])
                self.assertIn("'wasm-unsafe-eval'", headers["Content-Security-Policy"])
                self.assertNotIn("'unsafe-eval'", headers["Content-Security-Policy"])
                self.assertEqual(headers["X-Frame-Options"], "DENY")
                self.assertEqual(headers["Server"].strip(), "AudioSliceLab")
                self.assertNotIn("Python", headers["Server"])
        self.assertIn("javascript", self.request("/js/app.js")[1]["Content-Type"])

    def test_wasm_assets_have_the_correct_content_type(self):
        public = (Path(self.temp.name) / "public").resolve()
        public.mkdir()
        (public / "test.wasm").write_bytes(b"\x00asm\x01\x00\x00\x00")
        with patch.object(server, "PUBLIC_DIR", public):
            status, headers, body = self.request("/test.wasm")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "application/wasm")
        self.assertEqual(body[:4], b"\x00asm")

    def test_head_matches_get_without_body(self):
        _, headers, body = self.request("/js/app.js")
        status, head_headers, head_body = self.request("/js/app.js", method="HEAD")
        self.assertEqual(status, 200)
        self.assertEqual(head_headers["Content-Length"], str(len(body)))
        self.assertEqual(head_headers["Content-Type"], headers["Content-Type"])
        self.assertEqual(head_body, b"")

    def test_unknown_routes_and_unsupported_methods(self):
        for path in ["/api/nope", "/missing", "/missing.js"]:
            self.assertEqual(self.request(path)[0], 404)
        status, headers, body = self.request("/", method="DELETE")
        self.assertEqual(status, 501)
        self.assertIn("Content-Security-Policy", headers)
        self.assertIn("error", json.loads(body))

    def test_path_traversal_and_hidden_files_are_denied(self):
        for path in ["/../server.py", "/%2e%2e/server.py", "/.git/config",
                     "/%00", "/%5c..%5cserver.py", "/config/../../server.py"]:
            with self.subTest(path=path):
                self.assertEqual(self.request(path)[0], 404)

    def test_symlink_cannot_escape_public_directory(self):
        public = (Path(self.temp.name) / "public").resolve()
        sibling = Path(self.temp.name) / "public-secret"
        public.mkdir()
        sibling.mkdir()
        (sibling / "private.txt").write_text("private")
        (public / "allowed.txt").write_text("public")
        (public / "escape.txt").symlink_to(sibling / "private.txt")
        (public / "index.html").symlink_to(sibling / "private.txt")
        with patch.object(server, "PUBLIC_DIR", public):
            self.assertEqual(self.request("/allowed.txt")[0], 200)
            self.assertEqual(self.request("/escape.txt")[0], 404)
            self.assertEqual(self.request("/")[0], 404)

    def test_refuses_database_storage_in_public_directory(self):
        with patch.object(server, "DB_PATH", server.PUBLIC_DIR / "data.sqlite3"):
            with self.assertRaisesRegex(ValueError, "outside the public directory"):
                server.init_db(self.cfg)

    def test_host_origin_and_forwarded_header_handling(self):
        self.assertEqual(self.request("/", headers={"Host": "evil.invalid"})[0], 400)
        self.assertEqual(self.request("/api/stats/track", {"tool_id": "cutter"},
                                      headers={"Origin": "https://evil.invalid"})[0], 403)
        self.assertEqual(self.request("/api/stats/track", {"tool_id": "cutter"},
                                      headers={"Sec-Fetch-Site": "cross-site"})[0], 403)
        status, _, body = self.request("/sitemap.xml", headers={
            "X-Forwarded-Host": "evil.invalid", "X-Forwarded-Proto": "javascript",
        })
        self.assertEqual(status, 200)
        self.assertNotIn(b"evil.invalid", body)
        self.assertIn(self.httpd.base_url.encode(), body)
        self.assertEqual(self.request("/api/stats/track", {"tool_id": "cutter"},
                                      headers={"Origin": self.httpd.base_url})[0], 200)

    def test_hsts_only_for_configured_https_origin(self):
        self.assertNotIn("Strict-Transport-Security", self.request("/")[1])
        with patch.object(self.httpd, "base_url", "https://studio.example"):
            status, headers, _ = self.request("/", headers={"Host": "studio.example"})
            self.assertEqual(status, 200)
            self.assertEqual(headers["Strict-Transport-Security"], "max-age=31536000")

    def test_rejects_malformed_and_nonobject_json(self):
        for raw in [b"{", b"\xff", b"[]", b"null", b"true", b"1", b'{"a":NaN}',
                    b'{"tool_id":"cutter","tool_id":"mp4"}', b"[" * 1500]:
            with self.subTest(raw=raw[:40]):
                status, _, body = self.request("/api/stats/track", raw=raw)
                self.assertEqual(status, 400)
                self.assertIn("error", json.loads(body))

    def test_body_length_and_content_type(self):
        self.assertEqual(self.request("/api/contact", raw=b"")[0], 400)
        self.assertEqual(self.request("/api/contact", raw=b"x" * (server.MAX_JSON_BYTES + 1))[0], 413)
        self.assertEqual(self.request("/api/contact", raw=b"{}",
                                      headers={"Content-Type": "text/plain"})[0], 415)
        for length in ["-1", "abc", "1, 1"]:
            self.assertEqual(self.request("/api/contact", raw=b"{}",
                                          headers={"Content-Length": length})[0], 400)
        self.assertEqual(self.request("/api/contact", raw=b"{}",
                                      headers={"Transfer-Encoding": "chunked"})[0], 400)

    def test_duplicate_and_missing_content_length(self):
        host, port = self.httpd.server_address
        for length_headers in ["", "Content-Length: 2\r\nContent-Length: 2\r\n"]:
            with socket.create_connection((host, port), timeout=5) as conn:
                conn.sendall((f"POST /api/contact HTTP/1.1\r\nHost: {host}:{port}\r\n"
                              f"{length_headers}Content-Type: application/json\r\n\r\n{{}}").encode())
                self.assertIn(b"400", conn.recv(4096).split(b"\r\n")[0])

    def test_stats_rejects_invalid_tool_without_mutation(self):
        for value in ["unknown", "'; DROP TABLE tool_stats;--", None, 1, [], {}]:
            self.assertEqual(self.post("/api/stats/track", {"tool_id": value})[0], 400)
        self.assertEqual(json.loads(self.request("/api/stats/summary")[2])["total_conversions"], 0)

    def test_razorpay_checkout_verification_and_replay(self):
        client = Mock()
        client.order.create.return_value = {"id": "order_test123", "amount": 9900, "currency": "INR"}
        client.payment.fetch.return_value = {
            "id": "pay_test123", "order_id": "order_test123",
            "amount": 9900, "currency": "INR", "status": "captured",
        }
        with patch.dict(os.environ, {"RAZORPAY_KEY_ID": "test-key", "RAZORPAY_KEY_SECRET": "test-secret"}), \
                patch.object(server.razorpay, "Client", return_value=client):
            status, created = self.post("/api/razorpay/create-order", {"plan_id": "india", "amount": 100})
            self.assertEqual(status, 200)
            self.assertEqual((created["amount"], created["currency"]), (9900, "INR"))
            self.assertEqual(client.order.create.call_args.args[0]["amount"], 9900)
            signature = hmac.new(b"test-secret", b"order_test123|pay_test123", hashlib.sha256).hexdigest()
            body = {"razorpay_order_id": "order_test123", "razorpay_payment_id": "pay_test123",
                    "razorpay_signature": signature, "plan_id": "global"}
            self.assertEqual(self.post("/api/razorpay/verify-payment", {**body, "razorpay_signature": "0" * 64})[0], 400)
            self.assertEqual(self.post("/api/razorpay/verify-payment", {**body, "razorpay_order_id": "order_unknown"})[0], 400)
            self.assertEqual(self.post("/api/razorpay/verify-payment", {})[0], 400)
            client.payment.fetch.return_value["status"] = "authorized"
            self.assertEqual(self.post("/api/razorpay/verify-payment", body)[0], 400)
            client.payment.fetch.return_value["status"] = "captured"
            client.payment.fetch.return_value["amount"] = 100
            self.assertEqual(self.post("/api/razorpay/verify-payment", body)[0], 400)
            client.payment.fetch.return_value["amount"] = 9900
            with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
                results = list(pool.map(lambda _: self.post("/api/razorpay/verify-payment", body), range(2)))
            self.assertTrue(all(status == 200 for status, _ in results))
            first, second = (data for _, data in results)
            self.assertEqual(first["license_key"], second["license_key"])
            self.assertEqual(first["plan"], "30-Day Pro Pass (india)")
            with server.database() as conn:
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM licenses").fetchone()[0], 1)
            self.assertEqual(self.post("/api/pro/verify", {"token": first["token"]})[1]["valid"], True)
            server.revoke_license(first["license_key"])
            self.assertEqual(self.post("/api/razorpay/verify-payment", body)[0], 400)

    def test_razorpay_order_validation_and_provider_errors(self):
        client = Mock()
        with patch.dict(os.environ, {"RAZORPAY_KEY_ID": "test-key", "RAZORPAY_KEY_SECRET": "test-secret"}), \
                patch.object(server.razorpay, "Client", return_value=client):
            self.assertEqual(self.post("/api/razorpay/create-order", {"plan_id": "unknown"})[0], 400)
            self.httpd.config["monetization"]["pro"]["plans"][0]["amountPaise"] = 99
            self.assertEqual(self.post("/api/razorpay/create-order", {"plan_id": "india"})[0], 500)
            self.httpd.config["monetization"]["pro"]["plans"][0]["amountPaise"] = 9900
            client.order.create.side_effect = server.RazorpayAuthenticationError()
            self.assertEqual(self.post("/api/razorpay/create-order", {"plan_id": "india"})[0], 401)
            client.order.create.side_effect = server.razorpay.errors.ServerError("provider failure")
            self.assertEqual(self.post("/api/razorpay/create-order", {"plan_id": "india"})[0], 500)

    def test_parallel_stats_are_atomic(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(lambda _: self.post("/api/stats/track", {"tool_id": "cutter"}), range(16)))
        self.assertTrue(all(status == 200 for status, _ in results))
        data = json.loads(self.request("/api/stats/summary")[2])
        self.assertEqual(data, {"total_conversions": 16, "by_tool": {"cutter": 16}})

    def test_contact_validation_and_persistence(self):
        valid = {"name": "Pat", "email": "pat@example.com", "message": "Please add a feature"}
        cases = [{"name": []}, {"name": " "}, {"email": "invalid"}, {"email": "a@b.c\nBcc: other@x.c"},
                 {"message": "x" * 4001}, {"name": "x" * 121}, {"message": "\x00"}]
        for changes in cases:
            with self.subTest(changes=str(changes)[:50]):
                self.assertEqual(self.post("/api/contact", {**valid, **changes})[0], 400)
        self.assertEqual(self.post("/api/contact", valid)[0], 200)
        with server.database() as conn:
            self.assertEqual(conn.execute("SELECT name, email, message FROM contact_messages").fetchall(),
                             [(valid["name"], valid["email"], valid["message"])])

    def test_licenses_are_hashed_and_public_config_has_no_demo_key(self):
        key, data = self.activate()
        with server.database() as conn:
            row = conn.execute("SELECT key_hash FROM licenses").fetchone()
        self.assertEqual(row[0], server.license_hash(key))
        self.assertNotIn(key, data["token"])
        self.assertNotIn(b"demoKey", self.request("/api/config")[2])
        self.assertEqual(self.post("/api/pro/activate", {"license_key": "PUREMP3-PRO-DEMO"})[0], 400)
        self.assertLessEqual(data["expires_at"], int(time.time()) + server.TOKEN_TTL)

    def test_license_activation_verification_revocation(self):
        key, data = self.activate()
        status, verified = self.post("/api/pro/verify", {"token": data["token"]})
        self.assertEqual(status, 200)
        self.assertTrue(verified["valid"])
        self.assertEqual(verified["plan"], "Test Pro")
        self.assertTrue(server.revoke_license(key))
        self.assertFalse(self.post("/api/pro/verify", {"token": data["token"]})[1]["valid"])
        self.assertEqual(self.post("/api/pro/activate", {"license_key": key})[0], 400)

    def test_tampered_expired_unknown_and_forged_long_lived_tokens(self):
        key, data = self.activate()
        now = int(time.time())
        key_hash = server.license_hash(key)
        tokens = [data["token"] + "0", "LOCAL-PRO-123", "x:" + "9" * 5000,
                  server.sign_token(key_hash, now, self.httpd.secret),
                  server.sign_token(key_hash, now + 7200, self.httpd.secret),
                  server.sign_token("0" * 64, now + 30, self.httpd.secret),
                  server.sign_token(key_hash, now + 30, "other-secret")]
        for token in tokens:
            with self.subTest(token=token[:30]):
                self.assertIsNone(server.verify_token(token, self.httpd.secret))

    def test_expired_license_and_shortened_license_invalidate_tokens(self):
        key, data = self.activate()
        with server.database() as conn:
            conn.execute("UPDATE licenses SET expires_at = ?", (int(time.time()) - 1,))
        self.assertEqual(self.post("/api/pro/activate", {"license_key": key})[0], 400)
        self.assertFalse(self.post("/api/pro/verify", {"token": data["token"]})[1]["valid"])

    def test_old_demo_table_is_not_trusted(self):
        with server.database() as conn:
            conn.execute("CREATE TABLE pro_licenses (license_key TEXT, plan TEXT, expires_at INTEGER)")
            conn.execute("INSERT INTO pro_licenses VALUES (?, ?, ?)",
                         ("PUREMP3-PRO-DEMO", "Demo", int(time.time()) + 86400))
        server.init_db(self.cfg)
        with server.database() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM licenses").fetchone()[0], 0)

    def test_rate_limit_has_retry_header(self):
        for _ in range(10):
            self.assertEqual(self.post("/api/pro/verify", {"token": "invalid"})[0], 200)
        status, headers, _ = self.request("/api/pro/activate", {"license_key": "invalid"})
        self.assertEqual(status, 429)
        self.assertEqual(headers["Retry-After"], "60")

    def test_database_failure_is_explicit(self):
        with patch.object(server.sqlite3, "connect", side_effect=sqlite3.OperationalError("locked")):
            with self.assertLogs("puremp3", level="ERROR"):
                status, headers, body = self.request("/api/stats/summary")
        self.assertEqual(status, 503)
        self.assertEqual(headers["Retry-After"], "5")
        self.assertNotIn(b"locked", body)

    def test_transaction_rolls_back_and_closes(self):
        with self.assertRaises(RuntimeError):
            with server.database() as conn:
                conn.execute("INSERT INTO tool_stats VALUES ('cutter', 1, 0)")
                raise RuntimeError("abort")
        with server.database() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM tool_stats").fetchone()[0], 0)
        with self.assertRaises(sqlite3.ProgrammingError):
            conn.execute("SELECT 1")
        self.assertEqual(stat.S_IMODE(server.DB_PATH.stat().st_mode), 0o600)

    def seed_daily_cleanup_records(self):
        with server.database() as conn:
            conn.execute(
                "INSERT INTO contact_messages VALUES ('daily-test', 'Pat', 'pat@example.com', 'Feedback', 0)"
            )
            conn.execute("INSERT INTO tool_stats VALUES ('cutter', 3, 0)")

    def test_daily_cleanup_waits_for_utc_midnight_and_preserves_every_license(self):
        key, token = self.activate()
        revoked = server.issue_license("Revoked Pro", 1)
        server.revoke_license(revoked)
        with server.database() as conn:
            conn.execute("UPDATE licenses SET expires_at = 0 WHERE key_hash = ?", (server.license_hash(revoked),))
            licenses = conn.execute("SELECT * FROM licenses ORDER BY key_hash").fetchall()
        self.seed_daily_cleanup_records()
        midnight = (int(time.time()) // 86400 + 1) * 86400
        self.assertIsNone(server.cleanup_daily_records(midnight - 1))
        with server.database() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM contact_messages").fetchone()[0], 1)
        self.assertEqual(server.cleanup_daily_records(midnight), {"contact_messages": 1, "tool_stats": 1})
        with server.database() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM contact_messages").fetchone()[0], 0)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM tool_stats").fetchone()[0], 0)
            self.assertEqual(conn.execute("SELECT * FROM licenses ORDER BY key_hash").fetchall(), licenses)
        self.assertTrue(server.verify_token(token["token"], self.httpd.secret))
        self.assertEqual(self.post("/api/pro/activate", {"license_key": key})[0], 200)
        self.seed_daily_cleanup_records()
        for now in [midnight, midnight + 3600, midnight - 1]:
            self.assertIsNone(server.cleanup_daily_records(now))
        with server.database() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM contact_messages").fetchone()[0], 1)
        self.assertEqual(server.cleanup_daily_records(midnight + 86400), {"contact_messages": 1, "tool_stats": 1})

    def test_daily_cleanup_catches_up_after_downtime_without_resetting_marker(self):
        self.seed_daily_cleanup_records()
        with server.database() as conn:
            conn.execute("UPDATE daily_cleanup SET last_cleanup_day = '2000-01-01' WHERE id = 1")
        server.init_db(self.cfg)
        self.assertEqual(server.cleanup_daily_records(), {"contact_messages": 1, "tool_stats": 1})
        self.seed_daily_cleanup_records()
        server.init_db(self.cfg)
        self.assertIsNone(server.cleanup_daily_records())
        with server.database() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM contact_messages").fetchone()[0], 1)

    def test_daily_cleanup_failure_rolls_back_deletions_and_marker(self):
        self.seed_daily_cleanup_records()
        with server.database() as conn:
            conn.execute("UPDATE daily_cleanup SET last_cleanup_day = '2000-01-01' WHERE id = 1")
            conn.execute("""
                CREATE TRIGGER fail_cleanup BEFORE DELETE ON tool_stats
                BEGIN SELECT RAISE(ABORT, 'test cleanup failure'); END
            """)
        with self.assertRaisesRegex(sqlite3.IntegrityError, "test cleanup failure"):
            server.cleanup_daily_records()
        with server.database() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM contact_messages").fetchone()[0], 1)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM tool_stats").fetchone()[0], 1)
            self.assertEqual(conn.execute("SELECT last_cleanup_day FROM daily_cleanup").fetchone()[0], "2000-01-01")

    def test_cleanup_worker_logs_failure_retries_and_wakes_at_midnight(self):
        stop = Mock(spec=threading.Event)
        stop.is_set.side_effect = [False, False]
        stop.wait.side_effect = [False, True]
        before_midnight = (int(time.time()) // 86400 + 1) * 86400 - 5
        with patch.object(server, "cleanup_daily_records",
                          side_effect=[sqlite3.OperationalError("locked"), None]) as cleanup:
            with patch.object(server.time, "time", return_value=before_midnight):
                with self.assertLogs("puremp3", level="ERROR") as logs:
                    server.run_daily_cleanup(stop)
        self.assertEqual(cleanup.call_count, 2)
        self.assertEqual([call.args[0] for call in stop.wait.call_args_list], [5, 5])
        self.assertIn("retrying", logs.output[0])

    def test_secret_persists_privately_and_weak_secret_fails(self):
        with patch.dict(os.environ):
            os.environ.pop("APP_HMAC_SECRET", None)
            first = server.get_or_create_secret()
            self.assertEqual(first, server.get_or_create_secret())
            self.assertEqual(stat.S_IMODE(server.SECRET_FILE.stat().st_mode), 0o600)
        with patch.dict(os.environ, {"APP_HMAC_SECRET": "weak"}):
            with self.assertRaises(ValueError):
                server.get_or_create_secret()

    def test_license_cli_persists_a_key_usable_by_running_server(self):
        result = subprocess.run(
            [sys.executable, "server.py", "issue-license", "--plan", "CLI Pro", "--days", "2"],
            env={**os.environ, "APP_DATA_DIR": self.temp.name, "APP_DB_PATH": str(server.DB_PATH)},
            capture_output=True, text=True, timeout=10, check=True,
        )
        key = result.stdout.strip()
        self.assertRegex(key, server.KEY_PATTERN)
        status, data = self.post("/api/pro/activate", {"license_key": key})
        self.assertEqual(status, 200)
        self.assertEqual(data["plan"], "CLI Pro")

    def test_container_healthcheck_command_against_native_server(self):
        command_line = next(line.strip()[4:] for line in
                            (server.BASE_DIR / "Dockerfile").read_text().splitlines()
                            if line.strip().startswith('CMD ["python", "-c"'))
        command = json.loads(command_line)
        command[0] = sys.executable
        subprocess.run(
            command, env={**os.environ, "PORT": str(self.httpd.server_port),
                          "APP_BASE_URL": self.httpd.base_url},
            capture_output=True, text=True, timeout=10, check=True,
        )


if __name__ == "__main__":
    unittest.main()
