#!/usr/bin/env python3
"""Standard-library HTTP backend. Audio never leaves the browser."""

from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import logging
import mimetypes
import os
import re
import secrets
import sqlite3
import time
from collections import OrderedDict
from contextlib import contextmanager
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Event, Lock, Thread
from urllib.parse import unquote, urlsplit
from xml.sax.saxutils import escape

import razorpay
import requests
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent
PUBLIC_DIR = Path(os.environ.get("APP_PUBLIC_DIR", str(BASE_DIR / "public"))).resolve()
CONFIG_PATH = Path(os.environ.get("APP_CONFIG_PATH", str(PUBLIC_DIR / "config/app-config.json"))).resolve()
DATA_DIR = Path(os.environ.get("APP_DATA_DIR", str(BASE_DIR / "data"))).resolve()
DB_PATH = Path(os.environ.get("APP_DB_PATH", str(DATA_DIR / "app.sqlite3"))).resolve()
SECRET_FILE = DATA_DIR / ".hmac_secret"
MAX_JSON_BYTES = int(os.environ.get("APP_MAX_JSON_BYTES", "65536"))
if not 1 <= MAX_JSON_BYTES <= 1048576:
    raise ValueError("APP_MAX_JSON_BYTES must be between 1 and 1048576")
TOKEN_TTL = 3600
KEY_PATTERN = re.compile(r"PM3-[A-F0-9]{64}")
LOG = logging.getLogger("puremp3")


class APIError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def load_app_config() -> dict:
    cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    if not isinstance(cfg, dict):
        raise ValueError("Application configuration must be an object")
    return cfg


def get_or_create_secret() -> str:
    secret = os.environ.get("APP_HMAC_SECRET")
    if secret is None:
        DATA_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
        try:
            fd = os.open(SECRET_FILE, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            secret = SECRET_FILE.read_text(encoding="ascii").strip()
        else:
            secret = secrets.token_hex(32)
            with os.fdopen(fd, "w", encoding="ascii") as handle:
                handle.write(secret)
    if len(secret) < 32:
        raise ValueError("APP_HMAC_SECRET or persisted secret must contain at least 32 characters")
    return secret


@contextmanager
def database():
    conn = sqlite3.connect(DB_PATH, timeout=5)
    try:
        conn.execute("PRAGMA foreign_keys = ON")
        with conn:
            yield conn
    finally:
        conn.close()


def init_db(cfg: dict) -> None:
    if DATA_DIR.is_relative_to(PUBLIC_DIR) or DB_PATH.is_relative_to(PUBLIC_DIR):
        raise ValueError("Data storage must be outside the public directory")
    DATA_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    DB_PATH.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    # Pre-create privately, including when the service uses a permissive umask.
    fd = os.open(DB_PATH, os.O_CREAT | os.O_RDWR, 0o600)
    os.close(fd)
    DB_PATH.chmod(0o600)
    with database() as conn:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS tool_stats (
                tool_id TEXT PRIMARY KEY,
                conversions INTEGER NOT NULL DEFAULT 0 CHECK(conversions >= 0),
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS licenses (
                key_hash TEXT PRIMARY KEY,
                plan TEXT NOT NULL,
                expires_at INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0, 1))
            );
            CREATE TABLE IF NOT EXISTS contact_messages (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                email TEXT NOT NULL,
                message TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS daily_cleanup (
                id INTEGER PRIMARY KEY CHECK(id = 1),
                last_cleanup_day TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS payment_orders (
                order_id TEXT PRIMARY KEY,
                plan TEXT NOT NULL,
                amount INTEGER NOT NULL,
                currency TEXT NOT NULL,
                days INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                payment_id TEXT UNIQUE,
                key_hash TEXT,
                license_expires_at INTEGER
            );
        """)
        conn.execute(
            "INSERT OR IGNORE INTO daily_cleanup (id, last_cleanup_day) VALUES (1, ?)",
            (datetime.now(timezone.utc).date().isoformat(),),
        )


def cleanup_daily_records(now: float | None = None) -> dict[str, int] | None:
    today = datetime.fromtimestamp(time.time() if now is None else now, timezone.utc).date().isoformat()
    with database() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT last_cleanup_day FROM daily_cleanup WHERE id = 1").fetchone()
        if row is None:
            raise RuntimeError("Daily cleanup state is missing; initialize the database first")
        if row[0] >= today:
            return None
        removed = {
            "contact_messages": conn.execute("DELETE FROM contact_messages").rowcount,
            "tool_stats": conn.execute("DELETE FROM tool_stats").rowcount,
        }
        conn.execute("UPDATE daily_cleanup SET last_cleanup_day = ? WHERE id = 1", (today,))
    LOG.info("Daily UTC cleanup completed: removed %d contact messages and %d usage counters; licenses preserved",
             removed["contact_messages"], removed["tool_stats"])
    return removed


def run_daily_cleanup(stop: Event) -> None:
    while not stop.is_set():
        try:
            cleanup_daily_records()
        except sqlite3.Error:
            LOG.exception("Daily database cleanup failed; retrying within 60 seconds")
        seconds_to_midnight = 86400 - time.time() % 86400
        if stop.wait(min(60, seconds_to_midnight)):
            return


def license_hash(key: str) -> str:
    return hashlib.sha256(key.encode("ascii")).hexdigest()


def issue_license(plan: str, days: int) -> str:
    if not plan.strip() or len(plan) > 120 or not 1 <= days <= 3650:
        raise ValueError("Plan must be 1-120 characters and days between 1 and 3650")
    key = "PM3-" + secrets.token_hex(32).upper()
    now = int(time.time())
    with database() as conn:
        conn.execute(
            "INSERT INTO licenses (key_hash, plan, expires_at, created_at) VALUES (?, ?, ?, ?)",
            (license_hash(key), plan.strip(), now + days * 86400, now),
        )
    return key


class RazorpayAuthenticationError(Exception):
    pass


class RazorpaySession(requests.Session):
    def request(self, method, url, **kwargs):
        response = super().request(method, url, **kwargs)
        if response.status_code in (401, 403):
            raise RazorpayAuthenticationError()
        return response


def razorpay_client():
    key_id = os.environ.get("RAZORPAY_KEY_ID", "").strip()
    secret = os.environ.get("RAZORPAY_KEY_SECRET", "").strip()
    if not key_id or not secret:
        raise APIError(503, "Razorpay credentials are not configured")
    return key_id, secret, razorpay.Client(auth=(key_id, secret), session=RazorpaySession())


def razorpay_request(operation):
    try:
        return operation()
    except RazorpayAuthenticationError as exc:
        LOG.warning("Razorpay authentication failed")
        raise APIError(401, "Razorpay authentication failed") from exc
    except (razorpay.errors.BadRequestError, razorpay.errors.GatewayError,
            razorpay.errors.ServerError, requests.exceptions.RequestException, ValueError) as exc:
        LOG.warning("Razorpay request failed: %s", type(exc).__name__)
        raise APIError(500, "Razorpay request failed; please retry") from exc


def revoke_license(key: str) -> bool:
    if not KEY_PATTERN.fullmatch(key):
        raise ValueError("Invalid license key format")
    with database() as conn:
        return conn.execute(
            "UPDATE licenses SET revoked = 1 WHERE key_hash = ?", (license_hash(key),)
        ).rowcount == 1


def sign_token(key_hash: str, expires_at: int, secret: str) -> str:
    payload = f"{key_hash}:{expires_at}"
    sig = hmac.new(secret.encode(), payload.encode(), hashlib.sha256).hexdigest()
    return f"{payload}:{sig}"


def verify_token(token: str, secret: str) -> dict | None:
    if not re.fullmatch(r"[a-f0-9]{64}:[0-9]{1,12}:[a-f0-9]{64}", token):
        return None
    key_hash, exp_str, _ = token.split(":")
    expires_at = int(exp_str)
    now = int(time.time())
    if expires_at <= now or expires_at > now + TOKEN_TTL:
        return None
    if not hmac.compare_digest(token, sign_token(key_hash, expires_at, secret)):
        return None
    with database() as conn:
        row = conn.execute(
            "SELECT plan, expires_at FROM licenses WHERE key_hash = ? AND revoked = 0",
            (key_hash,),
        ).fetchone()
    if not row or row[1] <= now or expires_at > row[1]:
        return None
    return {"plan": row[0], "expires_at": expires_at}


def get_dynamic_routes(cfg: dict) -> dict[str, dict]:
    routes = {"/": {"id": "home", "priority": "1.0"}}
    for collection, priority in (("tools", "0.9"), ("legalPages", "0.5")):
        for item in cfg.get(collection, []):
            slug = "/" + str(item.get("slug", "")).strip("/")
            if slug != "/":
                routes[slug] = {"id": item.get("id", ""), "priority": priority}
    return routes


class AudioHTTPServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, handler, base_url: str | None = None):
        self.secret = get_or_create_secret()
        self.config = load_app_config()
        self.rate_lock = Lock()
        self.rate_windows: OrderedDict = OrderedDict()
        super().__init__(address, handler)
        host, port = self.server_address[:2]
        self.base_url = (base_url or f"http://{host}:{port}").rstrip("/")
        parsed = urlsplit(self.base_url)
        if (parsed.scheme not in ("http", "https") or not parsed.hostname
                or parsed.username or parsed.password or parsed.path or parsed.query or parsed.fragment):
            self.server_close()
            raise ValueError("APP_BASE_URL must be an HTTP(S) origin without a path")

    def allow_request(self, address: str, category: str) -> bool:
        limit = 10 if category == "license" else 60
        key = (address, category)
        now = time.monotonic()
        with self.rate_lock:
            start, count = self.rate_windows.pop(key, (now, 0))
            if now - start >= 60:
                start, count = now, 0
            self.rate_windows[key] = (start, count + 1)
            while len(self.rate_windows) > 4096:
                self.rate_windows.popitem(last=False)
            return count < limit


class DynamicAudioSuiteHandler(BaseHTTPRequestHandler):
    server: AudioHTTPServer
    server_version = "AudioSliceLab"
    sys_version = ""

    def setup(self) -> None:
        super().setup()
        self.connection.settimeout(10)

    def log_message(self, fmt: str, *args) -> None:
        # Do not log request targets, which may contain user-supplied secrets.
        LOG.info("HTTP request from %s", self.client_address[0])

    def end_headers(self) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; "
            "script-src 'self' 'wasm-unsafe-eval' https://cdn.jsdelivr.net https://checkout.razorpay.com https://pagead2.googlesyndication.com; "
            "style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: https:; "
            "media-src 'self' blob:; "
            "connect-src 'self' https://cdn.jsdelivr.net https://huggingface.co https://*.hf.co https://*.huggingface.co https://*.modal.run https://api.razorpay.com https://lumberjack.razorpay.com https://pagead2.googlesyndication.com; "
            "frame-src https://api.razorpay.com https://checkout.razorpay.com https://googleads.g.doubleclick.net https://tpc.googlesyndication.com; "
            "worker-src 'self'; object-src 'none'; "
            "base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
        )
        if self.server.base_url.startswith("https://"):
            self.send_header("Strict-Transport-Security", "max-age=31536000")
        super().end_headers()

    def _send(self, status: int, body: bytes, content_type: str) -> None:
        self.send_response(status)
        if status in (429, 503):
            self.send_header("Retry-After", "60" if status == 429 else "5")
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store" if self.path.startswith("/api/") else "no-cache")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _send_json(self, status: int, data: dict) -> None:
        self._send(status, json.dumps(data).encode(), "application/json; charset=utf-8")

    def send_error(self, code, message=None, explain=None) -> None:
        self._send_json(code, {"error": HTTPStatus(code).phrase})

    def _read_json_body(self) -> dict:
        if self.headers.get("Transfer-Encoding"):
            raise APIError(400, "Transfer-Encoding is not supported")
        lengths = self.headers.get_all("Content-Length", [])
        if len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,10}", lengths[0]):
            raise APIError(400, "One valid Content-Length header is required")
        length = int(lengths[0])
        if length > MAX_JSON_BYTES:
            raise APIError(413, "Request body is too large")
        if length == 0:
            raise APIError(400, "A JSON object is required")
        if self.headers.get_content_type() != "application/json":
            raise APIError(415, "Content-Type must be application/json")
        raw = self.rfile.read(length)
        if len(raw) != length:
            raise APIError(400, "Incomplete request body")

        def object_pairs(pairs):
            obj = {}
            for key, value in pairs:
                if key in obj:
                    raise ValueError("Duplicate JSON field")
                obj[key] = value
            return obj

        def reject_constant(value):
            raise ValueError("Non-finite JSON number")

        try:
            body = json.loads(raw.decode("utf-8"), object_pairs_hook=object_pairs,
                              parse_constant=reject_constant)
        except (ValueError, RecursionError) as exc:
            raise APIError(400, "Malformed JSON") from exc
        if not isinstance(body, dict):
            raise APIError(400, "A JSON object is required")
        return body

    @staticmethod
    def _field(body: dict, name: str, maximum: int) -> str:
        value = body.get(name)
        if not isinstance(value, str) or not 1 <= len(value.strip()) <= maximum:
            raise APIError(400, f"{name} must be a nonempty string of at most {maximum} characters")
        value = value.strip()
        if any(ord(char) < 32 and char not in "\n\t" for char in value):
            raise APIError(400, f"{name} contains invalid characters")
        return value

    def do_GET(self) -> None:
        self._dispatch()

    def do_HEAD(self) -> None:
        self._dispatch()

    def do_POST(self) -> None:
        self._dispatch()

    def _dispatch(self) -> None:
        try:
            hosts = self.headers.get_all("Host", [])
            if len(hosts) != 1 or hosts[0].lower() != urlsplit(self.server.base_url).netloc.lower():
                raise APIError(400, "Invalid Host header")
            parsed = urlsplit(self.path)
            if parsed.scheme or parsed.netloc:
                raise APIError(400, "Only origin-form request targets are supported")
            path = unquote(parsed.path, errors="strict").rstrip("/") or "/"
            if self.command == "POST":
                origin = self.headers.get("Origin")
                if origin is not None and origin != self.server.base_url:
                    raise APIError(403, "Cross-origin requests are not allowed")
                if self.headers.get("Sec-Fetch-Site") == "cross-site":
                    raise APIError(403, "Cross-site requests are not allowed")
                category = "license" if path.startswith("/api/pro/") else "write"
                if not self.server.allow_request(self.client_address[0], category):
                    raise APIError(429, "Too many requests; retry in one minute")
                self._post(path, self.server.config, self._read_json_body())
            else:
                self._get(path, self.server.config)
        except APIError as exc:
            self.close_connection = True
            self._send_json(exc.status, {"ok": False, "error": str(exc)})
        except (UnicodeError, ValueError):
            self.close_connection = True
            self._send_json(400, {"error": "Invalid request"})
        except sqlite3.Error:
            LOG.exception("Database operation failed")
            self._send_json(503, {"error": "Database temporarily unavailable"})
        except TimeoutError:
            self.close_connection = True
            self._send_json(408, {"error": "Request timed out"})
        except (BrokenPipeError, ConnectionResetError):
            LOG.warning("Client disconnected before the response completed")
            self.close_connection = True
        except OSError:
            LOG.exception("Request I/O failed")
            self.close_connection = True
            self._send_json(500, {"error": "Request could not be completed"})

    def _get(self, path: str, cfg: dict) -> None:
        routes = get_dynamic_routes(cfg)
        if path == "/api/health":
            with database() as conn:
                conn.execute("SELECT COUNT(*) FROM licenses").fetchone()
            self._send_json(200, {"status": "ok", "tool_count": len(cfg.get("tools", []))})
        elif path == "/api/config":
            self._send_json(200, cfg)
        elif path == "/api/stats/summary":
            with database() as conn:
                by_tool = dict(conn.execute("SELECT tool_id, conversions FROM tool_stats").fetchall())
            self._send_json(200, {"total_conversions": sum(by_tool.values()), "by_tool": by_tool})
        elif path == "/robots.txt":
            self._send(200, f"User-agent: *\nAllow: /\nSitemap: {self.server.base_url}/sitemap.xml\n".encode(),
                       "text/plain; charset=utf-8")
        elif path == "/sitemap.xml":
            today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
            urls = "".join(
                f"<url><loc>{escape(self.server.base_url + slug)}</loc><lastmod>{today}</lastmod>"
                f"<priority>{meta['priority']}</priority></url>" for slug, meta in routes.items()
            )
            self._send(200, ('<?xml version="1.0" encoding="UTF-8"?>'
                            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
                            + urls + "</urlset>").encode(), "application/xml; charset=utf-8")
        elif path.startswith("/api/"):
            raise APIError(404, "API endpoint not found")
        else:
            if "\\" in path or "\x00" in path or any(p.startswith(".") for p in path.split("/") if p):
                raise APIError(404, "File not found")
            candidate = (PUBLIC_DIR / ("index.html" if path in routes else path.lstrip("/"))).resolve()
            if not candidate.is_relative_to(PUBLIC_DIR):
                raise APIError(404, "File not found")
            if not candidate.is_file():
                raise APIError(404, "File not found")
            mime = mimetypes.guess_type(str(candidate))[0] or "application/octet-stream"
            if candidate.suffix == ".js":
                mime = "application/javascript"
            elif candidate.suffix == ".wasm":
                mime = "application/wasm"
            self._send(200, candidate.read_bytes(), mime)

    def _post(self, path: str, cfg: dict, body: dict) -> None:
        now = int(time.time())
        if path == "/api/stats/track":
            tool_id = self._field(body, "tool_id", 80)
            if tool_id not in {tool["id"] for tool in cfg.get("tools", [])}:
                raise APIError(400, "Unknown tool_id")
            with database() as conn:
                conn.execute(
                    """INSERT INTO tool_stats (tool_id, conversions, updated_at) VALUES (?, 1, ?)
                    ON CONFLICT(tool_id) DO UPDATE SET conversions = conversions + 1,
                    updated_at = excluded.updated_at""", (tool_id, now),
                )
                total = conn.execute("SELECT SUM(conversions) FROM tool_stats").fetchone()[0]
            self._send_json(200, {"ok": True, "total_conversions": total})
        elif path == "/api/pro/activate":
            key = self._field(body, "license_key", 68).upper()
            if not KEY_PATTERN.fullmatch(key):
                raise APIError(400, "Invalid or expired Pro key")
            key_hash = license_hash(key)
            with database() as conn:
                row = conn.execute(
                    "SELECT plan, expires_at FROM licenses WHERE key_hash = ? AND revoked = 0",
                    (key_hash,),
                ).fetchone()
            if not row or row[1] <= now:
                raise APIError(400, "Invalid or expired Pro key")
            expires_at = min(row[1], now + TOKEN_TTL)
            self._send_json(200, {"ok": True, "plan": row[0], "expires_at": expires_at,
                                  "token": sign_token(key_hash, expires_at, self.server.secret)})
        elif path == "/api/pro/verify":
            token = self._field(body, "token", 256)
            verified = verify_token(token, self.server.secret)
            self._send_json(200, {"valid": bool(verified), **(verified or {})})
        elif path == "/api/razorpay/create-order":
            plan_id = self._field(body, "plan_id", 80)
            pro = cfg.get("monetization", {}).get("pro", {})
            plan = next((p for p in pro.get("plans", []) if p.get("id") == plan_id), None)
            if not plan:
                raise APIError(400, "Unknown payment plan")
            amount, days = plan.get("amountPaise"), pro.get("passDays")
            if type(amount) is not int or amount < 100 or type(days) is not int or not 1 <= days <= 3650:
                LOG.error("Invalid Razorpay plan configuration")
                raise APIError(500, "Payment plan is not configured correctly")
            label = f"{days}-Day Pro Pass ({plan_id})"
            rzp_id, _, client = razorpay_client()
            order = razorpay_request(lambda: client.order.create({
                "amount": amount, "currency": "INR", "receipt": "asl_" + secrets.token_hex(12),
            }, timeout=5))
            if (not isinstance(order, dict) or not re.fullmatch(r"order_[A-Za-z0-9]+", str(order.get("id", "")))
                    or order.get("amount") != amount or order.get("currency") != "INR"):
                LOG.error("Razorpay returned an invalid order response")
                raise APIError(500, "Razorpay returned an invalid order")
            with database() as conn:
                conn.execute(
                    "INSERT INTO payment_orders (order_id, plan, amount, currency, days, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                    (order["id"], label, amount, "INR", days, now),
                )
            self._send_json(200, {
                "ok": True,
                "key_id": rzp_id,
                "order_id": order["id"],
                "amount": order["amount"],
                "currency": order["currency"],
                "plan_label": label,
            })
        elif path == "/api/razorpay/verify-payment":
            order_id = self._field(body, "razorpay_order_id", 120)
            payment_id = self._field(body, "razorpay_payment_id", 120)
            sig = self._field(body, "razorpay_signature", 160).lower()
            if (not re.fullmatch(r"order_[A-Za-z0-9]+", order_id)
                    or not re.fullmatch(r"pay_[A-Za-z0-9]+", payment_id)
                    or not re.fullmatch(r"[a-f0-9]{64}", sig)):
                raise APIError(400, "Invalid payment verification parameters")
            _, rzp_secret, client = razorpay_client()
            with database() as conn:
                order = conn.execute(
                    "SELECT plan, amount, currency, days FROM payment_orders WHERE order_id = ?", (order_id,)
                ).fetchone()
            if not order:
                raise APIError(400, "Unknown payment order")
            expected = hmac.new(rzp_secret.encode(), f"{order_id}|{payment_id}".encode(), hashlib.sha256).hexdigest()
            if not hmac.compare_digest(sig, expected):
                raise APIError(400, "Payment signature verification failed")
            payment = razorpay_request(lambda: client.payment.fetch(payment_id, timeout=5))
            if (not isinstance(payment, dict) or payment.get("id") != payment_id
                    or payment.get("order_id") != order_id or payment.get("amount") != order[1]
                    or payment.get("currency") != order[2]):
                raise APIError(400, "Payment does not match the order")
            if payment.get("status") != "captured":
                raise APIError(400, "Payment has not been captured; retry verification shortly")
            new_key = "PM3-" + hmac.new(
                self.server.secret.encode(), f"razorpay-license:{order_id}|{payment_id}".encode(),
                hashlib.sha256,
            ).hexdigest().upper()
            key_hash = license_hash(new_key)
            with database() as conn:
                conn.execute("BEGIN IMMEDIATE")
                existing = conn.execute(
                    "SELECT payment_id, key_hash, license_expires_at FROM payment_orders WHERE order_id = ?",
                    (order_id,),
                ).fetchone()
                if existing[0] is None:
                    license_expires_at = now + order[3] * 86400
                    conn.execute(
                        "INSERT INTO licenses (key_hash, plan, expires_at, created_at) VALUES (?, ?, ?, ?)",
                        (key_hash, order[0], license_expires_at, now),
                    )
                    conn.execute(
                        "UPDATE payment_orders SET payment_id = ?, key_hash = ?, license_expires_at = ? WHERE order_id = ?",
                        (payment_id, key_hash, license_expires_at, order_id),
                    )
                else:
                    if existing[0] != payment_id or existing[1] != key_hash:
                        raise APIError(400, "This order has already been fulfilled")
                    license_expires_at = existing[2]
                    license_row = conn.execute(
                        "SELECT revoked FROM licenses WHERE key_hash = ?", (key_hash,)
                    ).fetchone()
                    if not license_row or license_row[0] or license_expires_at <= now:
                        raise APIError(400, "The license for this payment is no longer active")
            expires_at = min(license_expires_at, now + TOKEN_TTL)
            self._send_json(200, {
                "ok": True,
                "plan": order[0],
                "license_key": new_key,
                "token": sign_token(key_hash, expires_at, self.server.secret),
                "expires_at": expires_at,
            })
        elif path in ("/api/ai/status", "/api/ai/authorize"):
            pro_cfg = cfg.get("monetization", {}).get("pro", {})
            free_mins = int(pro_cfg.get("freeAiMinutesPerDay", 10))
            pro_mins = int(pro_cfg.get("proAiMinutesPerDay", 50))
            raw_token = str(body.get("token") or "").strip()
            verified = verify_token(raw_token, self.server.secret) if raw_token else None
            is_pro = bool(verified)

            day_key = datetime.now(timezone.utc).strftime("%Y-%m-%d")
            usage_store = getattr(self.server, "_ai_daily_usage", None)
            if not isinstance(usage_store, dict) or usage_store.get("day") != day_key:
                usage_store = {"day": day_key, "buckets": {}}
                self.server._ai_daily_usage = usage_store

            bucket_key = f"pro:{raw_token[-28:]}" if is_pro else f"ip:{self.client_address[0]}"
            limit_sec = (pro_mins if is_pro else free_mins) * 60
            used_sec = float(usage_store["buckets"].get(bucket_key, 0.0))

            if path == "/api/ai/status":
                self._send_json(200, {
                    "ok": True,
                    "is_pro": is_pro,
                    "used_sec": round(used_sec),
                    "limit_sec": limit_sec,
                    "remaining_sec": max(0, round(limit_sec - used_sec)),
                })
                return

            req_sec = body.get("duration_sec")
            if not isinstance(req_sec, (int, float)) or isinstance(req_sec, bool) or not 0 < float(req_sec) <= 3300:
                raise APIError(400, "Track duration must be between 1 second and 55 minutes")

            if used_sec + float(req_sec) > limit_sec:
                rem_mins = f"{max(0.0, (limit_sec - used_sec) / 60.0):.1f}"
                if not is_pro:
                    raise APIError(
                        402,
                        f"Free daily AI limit ({free_mins} mins/day) reached ({rem_mins}m left today). Unlock Pro Pass for {pro_mins} mins/day!",
                    )
                raise APIError(
                    429,
                    f"Daily {pro_mins}-minute Pro AI limit reached ({rem_mins}m left). Quota resets automatically at midnight UTC.",
                )

            next_used = used_sec + float(req_sec)
            usage_store["buckets"][bucket_key] = next_used

            modal_secret = os.environ.get("MODAL_API_SECRET", "").strip()
            ticket = ""
            if modal_secret:
                exp = now + 300
                sig = hmac.new(modal_secret.encode(), f"ASL-AI:{exp}".encode(), hashlib.sha256).hexdigest()
                ticket = f"{exp}.{sig}"

            self._send_json(200, {
                "ok": True,
                "is_pro": is_pro,
                "used_sec": round(next_used),
                "limit_sec": limit_sec,
                "remaining_sec": max(0, round(limit_sec - next_used)),
                "ticket": ticket,
            })
        elif path == "/api/contact":
            name = self._field(body, "name", 120)
            email = self._field(body, "email", 160)
            message = self._field(body, "message", 4000)
            if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
                raise APIError(400, "A valid email address is required")
            with database() as conn:
                conn.execute(
                    "INSERT INTO contact_messages (id, name, email, message, created_at) VALUES (?, ?, ?, ?, ?)",
                    (secrets.token_hex(16), name, email, message, now),
                )
            self._send_json(200, {"ok": True, "message": "Thank you! Your message has been received."})
        else:
            raise APIError(404, "API endpoint not found")


def main() -> None:
    load_dotenv(BASE_DIR / ".env", override=False)
    parser = argparse.ArgumentParser(description="Audio Slice Lab backend and local license administration")
    parser.add_argument("--host", default=os.environ.get("HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8080")))
    sub = parser.add_subparsers(dest="action")
    issue = sub.add_parser("issue-license")
    issue.add_argument("--plan", default="30-Day Pro Pass")
    issue.add_argument("--days", type=int, default=30)
    sub.add_parser("revoke-license")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO)
    cfg = load_app_config()
    init_db(cfg)
    if args.action == "issue-license":
        print(issue_license(args.plan, args.days))
        return
    if args.action == "revoke-license":
        from getpass import getpass
        key = getpass("License key to revoke: ").strip().upper()
        if not revoke_license(key):
            parser.exit(1, "License not found\n")
        print("License revoked")
        return
    server = AudioHTTPServer((args.host, args.port), DynamicAudioSuiteHandler,
                             os.environ.get("APP_BASE_URL"))
    cleanup_stop = Event()
    cleanup_thread = Thread(target=run_daily_cleanup, args=(cleanup_stop,),
                            name="daily-database-cleanup", daemon=True)
    cleanup_thread.start()
    LOG.info("Audio Slice Lab listening at %s", server.base_url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        LOG.info("Shutting down")
    finally:
        cleanup_stop.set()
        cleanup_thread.join()
        server.server_close()


if __name__ == "__main__":
    main()
