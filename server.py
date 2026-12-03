#!/usr/bin/env python3
"""
Zero-Dependency Config-Driven Python Backend Server
Reads all tool slugs, legal pages, branding, and Pro settings dynamically from
public/config/app-config.json and environment variables (zero hardcoded routes or keys).
"""

from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import mimetypes
import os
import secrets
import sqlite3
import sys
import time
import uuid
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

BASE_DIR = Path(__file__).resolve().parent
PUBLIC_DIR = Path(os.environ.get("APP_PUBLIC_DIR", str(BASE_DIR / "public"))).resolve()
CONFIG_PATH = Path(os.environ.get("APP_CONFIG_PATH", str(PUBLIC_DIR / "config" / "app-config.json"))).resolve()
DATA_DIR = Path(os.environ.get("APP_DATA_DIR", str(BASE_DIR / "data"))).resolve()
DB_PATH = Path(os.environ.get("APP_DB_PATH", str(DATA_DIR / "app.sqlite3"))).resolve()
SECRET_FILE = DATA_DIR / ".hmac_secret"
MAX_JSON_BYTES = int(os.environ.get("APP_MAX_JSON_BYTES", "65536"))


def load_app_config() -> dict:
    if not CONFIG_PATH.is_file():
        return {"brand": {"name": "Audio Studio"}, "tools": [], "legalPages": [], "monetization": {}}
    return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))


def get_or_create_secret() -> str:
    env_secret = os.environ.get("APP_HMAC_SECRET")
    if env_secret:
        return env_secret
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if SECRET_FILE.is_file():
        return SECRET_FILE.read_text(encoding="utf-8").strip()
    generated = secrets.token_hex(32)
    try:
        SECRET_FILE.write_text(generated, encoding="utf-8")
    except OSError:
        pass
    return generated


def get_dynamic_routes(cfg: dict) -> dict[str, dict]:
    """Builds route table dynamically from app-config.json tools & legalPages."""
    routes: dict[str, dict] = {"/": {"id": "home", "priority": "1.0"}}
    for tool in cfg.get("tools", []):
        slug = "/" + str(tool.get("slug", "")).strip("/")
        if slug != "/":
            routes[slug] = {"id": tool.get("id", ""), "priority": "0.9"}
    for page in cfg.get("legalPages", []):
        slug = "/" + str(page.get("slug", "")).strip("/")
        if slug != "/":
            routes[slug] = {"id": page.get("id", ""), "priority": "0.5"}
    return routes


def init_db(cfg: dict) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS tool_stats (
                tool_id TEXT PRIMARY KEY,
                conversions INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS pro_licenses (
                license_key TEXT PRIMARY KEY,
                plan TEXT NOT NULL,
                expires_at INTEGER NOT NULL,
                created_at INTEGER NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS contact_messages (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                email TEXT NOT NULL,
                message TEXT NOT NULL,
                created_at INTEGER NOT NULL
            )
            """
        )
        pro_cfg = cfg.get("monetization", {}).get("pro", {})
        demo_key = os.environ.get("APP_DEMO_PRO_KEY", str(pro_cfg.get("demoKey", ""))).strip().upper()
        pass_days = int(pro_cfg.get("passDays", 30))
        if demo_key:
            now = int(time.time())
            conn.execute(
                """
                INSERT OR IGNORE INTO pro_licenses (license_key, plan, expires_at, created_at)
                VALUES (?, ?, ?, ?)
                """,
                (demo_key, f"{pass_days}-Day Pro Pass", now + pass_days * 86400, now),
            )
        conn.commit()


def sign_token(license_key: str, expires_at: int) -> str:
    secret = get_or_create_secret()
    payload = f"{license_key}:{expires_at}"
    sig = hmac.new(secret.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()[:24]
    return f"{payload}:{sig}"


def verify_token(token: str) -> dict | None:
    parts = token.split(":")
    if len(parts) != 3:
        return None
    license_key, exp_str, _ = parts
    if not exp_str.isdigit():
        return None
    expires_at = int(exp_str)
    if expires_at < int(time.time()):
        return None
    expected = sign_token(license_key, expires_at)
    if not hmac.compare_digest(token, expected):
        return None
    return {"license_key": license_key, "expires_at": expires_at}


class DynamicAudioSuiteHandler(BaseHTTPRequestHandler):
    def version_string(self) -> str:
        brand = load_app_config().get("brand", {}).get("name", "AudioSuite").replace(" ", "")
        return f"{brand}/2.0"

    def log_message(self, fmt: str, *args) -> None:
        sys.stdout.write(f"[{datetime.now().strftime('%H:%M:%S')}] {fmt % args}\n")

    def _infer_base_url(self) -> str:
        proto = self.headers.get("X-Forwarded-Proto")
        host = self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or "localhost"
        if not proto:
            proto = "http" if host.startswith(("127.", "localhost", "[::1]")) else "https"
        return f"{proto}://{host}"

    def _send_json(self, status: int, data: dict) -> None:
        body = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_text(self, status: int, content: str, content_type: str = "text/plain; charset=utf-8") -> None:
        body = content.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0 or length > MAX_JSON_BYTES:
            return {}
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError:
            return {}

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"
        cfg = load_app_config()
        routes = get_dynamic_routes(cfg)

        if path == "/api/health":
            self._send_json(
                HTTPStatus.OK,
                {
                    "status": "ok",
                    "engine": "python-stdlib-sqlite",
                    "zero_dependencies": True,
                    "tool_count": len(cfg.get("tools", [])),
                    "timestamp": int(time.time()),
                },
            )
            return

        if path == "/api/config":
            self._send_json(HTTPStatus.OK, cfg)
            return

        if path == "/api/stats/summary":
            with sqlite3.connect(DB_PATH) as conn:
                rows = conn.execute("SELECT tool_id, conversions FROM tool_stats").fetchall()
            by_tool = {r[0]: r[1] for r in rows}
            self._send_json(
                HTTPStatus.OK,
                {
                    "total_conversions": sum(by_tool.values()),
                    "by_tool": by_tool,
                },
            )
            return

        if path == "/robots.txt":
            base_url = self._infer_base_url()
            self._send_text(HTTPStatus.OK, f"User-agent: *\nAllow: /\nSitemap: {base_url}/sitemap.xml\n")
            return

        if path == "/sitemap.xml":
            base_url = self._infer_base_url()
            today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
            urls_xml = [
                f"  <url>\n    <loc>{base_url}{slug}</loc>\n    <lastmod>{today}</lastmod>\n    <priority>{meta['priority']}</priority>\n  </url>"
                for slug, meta in routes.items()
            ]
            xml = (
                '<?xml version="1.0" encoding="UTF-8"?>\n'
                '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
                + "\n".join(urls_xml)
                + "\n</urlset>\n"
            )
            self._send_text(HTTPStatus.OK, xml, "application/xml; charset=utf-8")
            return

        if path in routes:
            self._serve_file(PUBLIC_DIR / "index.html")
            return

        rel = path.lstrip("/")
        candidate = (PUBLIC_DIR / rel).resolve()
        if not str(candidate).startswith(str(PUBLIC_DIR)) or not candidate.is_file():
            if "." not in Path(rel).name:
                self._serve_file(PUBLIC_DIR / "index.html")
                return
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "File not found"})
            return

        self._serve_file(candidate)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/")
        cfg = load_app_config()

        if path == "/api/stats/track":
            body = self._read_json_body()
            valid_ids = {t.get("id") for t in cfg.get("tools", [])}
            raw_id = str(body.get("tool_id", "")).strip()
            tool_id = raw_id if raw_id in valid_ids else "general"
            now = int(time.time())
            with sqlite3.connect(DB_PATH) as conn:
                conn.execute(
                    """
                    INSERT INTO tool_stats (tool_id, conversions, updated_at)
                    VALUES (?, 1, ?)
                    ON CONFLICT(tool_id) DO UPDATE SET
                        conversions = conversions + 1,
                        updated_at = excluded.updated_at
                    """,
                    (tool_id, now),
                )
                total = conn.execute("SELECT COALESCE(SUM(conversions), 0) FROM tool_stats").fetchone()[0]
                conn.commit()
            self._send_json(HTTPStatus.OK, {"ok": True, "total_conversions": total})
            return

        if path == "/api/pro/activate":
            body = self._read_json_body()
            key = str(body.get("license_key", "")).strip().upper()
            if not key:
                self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Please enter a Pro key."})
                return

            now = int(time.time())
            with sqlite3.connect(DB_PATH) as conn:
                row = conn.execute(
                    "SELECT plan, expires_at FROM pro_licenses WHERE license_key = ?",
                    (key,),
                ).fetchone()

            if not row or row[1] < now:
                demo_hint = cfg.get("monetization", {}).get("pro", {}).get("demoKey", "")
                hint_suffix = f" (Demo key: {demo_hint})" if demo_hint else ""
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"ok": False, "error": f"Invalid or expired Pro key.{hint_suffix}"},
                )
                return

            plan, expires_at = row
            self._send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "plan": plan,
                    "expires_at": expires_at,
                    "token": sign_token(key, expires_at),
                },
            )
            return

        if path == "/api/pro/verify":
            body = self._read_json_body()
            token = str(body.get("token", "")).strip()
            verified = verify_token(token)
            self._send_json(HTTPStatus.OK, {"valid": bool(verified), **(verified or {})})
            return

        if path == "/api/contact":
            body = self._read_json_body()
            name = str(body.get("name", "")).strip()[:120]
            email = str(body.get("email", "")).strip()[:160]
            message = str(body.get("message", "")).strip()[:4000]
            if not name or not email or not message:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"ok": False, "error": "Please fill in your name, email, and message."},
                )
                return
            with sqlite3.connect(DB_PATH) as conn:
                conn.execute(
                    "INSERT INTO contact_messages (id, name, email, message, created_at) VALUES (?, ?, ?, ?, ?)",
                    (uuid.uuid4().hex[:12], name, email, message, int(time.time())),
                )
                conn.commit()
            self._send_json(HTTPStatus.OK, {"ok": True, "message": "Thank you! Your message has been received."})
            return

        self._send_json(HTTPStatus.NOT_FOUND, {"error": "API endpoint not found"})

    def _serve_file(self, file_path: Path) -> None:
        if not file_path.exists():
            self._send_text(HTTPStatus.NOT_FOUND, "Not found")
            return
        mime, _ = mimetypes.guess_type(str(file_path))
        if file_path.suffix == ".js":
            mime = "application/javascript; charset=utf-8"
        elif file_path.suffix == ".css":
            mime = "text/css; charset=utf-8"
        elif file_path.suffix == ".json":
            mime = "application/json; charset=utf-8"
        elif file_path.suffix == ".html":
            mime = "text/html; charset=utf-8"
        data = file_path.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", mime or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def main() -> None:
    parser = argparse.ArgumentParser(description="Dynamic Audio Suite Server")
    parser.add_argument("--host", default=os.environ.get("HOST", "127.0.0.1"), help="Bind host")
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8080")), help="Bind port (0 for auto)")
    args = parser.parse_args()

    cfg = load_app_config()
    init_db(cfg)
    server = ThreadingHTTPServer((args.host, args.port), DynamicAudioSuiteHandler)
    actual_host, actual_port = server.server_address
    brand_name = cfg.get("brand", {}).get("name", "Audio Studio")
    demo_key = cfg.get("monetization", {}).get("pro", {}).get("demoKey", "")

    print(f"\n  {brand_name} running at: http://{actual_host}:{actual_port}")
    print(f"  Loaded {len(cfg.get('tools', []))} dynamic tools from: {CONFIG_PATH.name}")
    if demo_key:
        print(f"  Configured Demo Pro Key: {demo_key}\n")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down server...")
        server.server_close()


if __name__ == "__main__":
    main()
