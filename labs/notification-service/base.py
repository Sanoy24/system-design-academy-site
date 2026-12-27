"""The ready-made part of the service. You need not change it.

It holds the rules of each kind of message, the database tables,
the calls to the providers, the worker threads and the HTTP API.
Your work is in service.py.
"""
import argparse
import hashlib
import hmac
import http.client
import json
import os
import random
import re
import sqlite3
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

PROVIDERS = ("push", "email", "sms")
URGENT, NORMAL, BULK = 0, 1, 2          # lanes, most urgent first
LANES = (URGENT, NORMAL, BULK)


@dataclass(frozen=True)
class Kind:
    channels: tuple         # one delivery for each
    lane: int
    lives: float            # seconds until it is useless
    required: bool          # the user cannot turn it off
    resend: bool            # send again if the outcome is unknown


KINDS = {
    "login_code": Kind(("sms",), URGENT, 60, True, True),
    "order_shipped": Kind(("push", "email"), NORMAL, 86400,
                          False, True),
    "offer": Kind(("push", "email", "sms"), BULK, 86400,
                  False, False),
}

LEASE = 30.0                # seconds a worker may hold a delivery
BACKOFF_BASE = 2.0          # seconds
BACKOFF_CAP = 300.0
BREAKER_FAILURES = 5        # in a row, to open the breaker
BREAKER_OPEN = 10.0         # seconds before it tries one again
WORKERS = 4                 # threads for each provider
# Lab secrets. A real one is long, random and not in the code.
SECRETS = {name: f"{name}-secret".encode() for name in PROVIDERS}

SCHEMA = """
CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL,
    kind TEXT NOT NULL, data TEXT NOT NULL,
    created REAL NOT NULL);
CREATE TABLE IF NOT EXISTS request_keys (
    key TEXT PRIMARY KEY, body TEXT NOT NULL,
    notification_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS deliveries (
    id TEXT PRIMARY KEY,            -- also the provider's key
    notification_id TEXT NOT NULL,
    channel TEXT NOT NULL,          -- push, email or sms
    address TEXT NOT NULL,
    lane INTEGER NOT NULL,          -- 0 urgent, 1 normal, 2 bulk
    state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN
        ('pending', 'sending', 'sent', 'delivered', 'failed',
         'expired', 'suppressed', 'unknown')),
    attempts INTEGER NOT NULL DEFAULT 0,
    token INTEGER NOT NULL DEFAULT 0,   -- which claim: only goes up
    next_at REAL NOT NULL,          -- not before this time
    lease_until REAL,               -- set while sending
    maybe_sent INTEGER NOT NULL DEFAULT 0,  -- an answer was missing
    expires REAL NOT NULL);         -- the end time
CREATE INDEX IF NOT EXISTS due
    ON deliveries (channel, state, lane, next_at);
CREATE TABLE IF NOT EXISTS preferences (
    user_id TEXT NOT NULL, kind TEXT NOT NULL,
    channel TEXT NOT NULL, enabled INTEGER NOT NULL,
    PRIMARY KEY (user_id, kind, channel));
CREATE TABLE IF NOT EXISTS dead_addresses (
    channel TEXT NOT NULL, address TEXT NOT NULL,
    PRIMARY KEY (channel, address));
"""


class BadRequest(Exception):
    """400: the caller sent something we cannot read."""


class Refused(Exception):
    """422: understood, but we will not do it."""


class BadSignature(Exception):
    """401: a callback that the provider did not sign."""


@dataclass
class Answer:
    """What came back from a provider.

    status None means no answer: the message may or may not
    have been sent.
    """
    status: int | None
    retry_after: float = 0.0


@dataclass
class Job:
    """One delivery that a worker has claimed."""
    id: str
    channel: str
    kind: str
    address: str
    text: str
    expires: float
    token: int


def address_of(user_id, channel):
    """A real service reads this from the user's profile."""
    if channel == "email":
        return f"{user_id}@example.com"
    return ("phone-" if channel == "sms" else "device-") + user_id


def message_text(kind, data):
    if kind == "login_code":
        return f"Your login code is {data.get('code', '000000')}"
    if kind == "order_shipped":
        return f"Order {data.get('order', '?')} has shipped"
    return str(data.get("text", "A new offer for you"))


def sign(secret, body):
    """The signature of a callback: HMAC-SHA256 of its bytes."""
    return hmac.new(secret, body, hashlib.sha256).hexdigest()


def read_request(body):
    if not isinstance(body, dict) or set(body) - {
            "user_id", "kind", "data"}:
        raise BadRequest("send user_id, kind and data")
    user_id, kind = body.get("user_id"), body.get("kind")
    data = body.get("data", {})
    if not (isinstance(user_id, str)
            and re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", user_id)):
        raise BadRequest("bad user_id")
    if not isinstance(kind, str) or kind not in KINDS:
        raise BadRequest("unknown kind")
    if not isinstance(data, dict):
        raise BadRequest("data must be an object")
    return user_id, kind, data


def read_preferences(body):
    """[(kind, channel, enabled), ...] from a PUT body."""
    if not isinstance(body, dict):
        raise BadRequest("send a JSON object")
    changes = []
    for kind, channels in body.items():
        if kind not in KINDS or not isinstance(channels, dict):
            raise BadRequest(f"unknown kind: {kind}")
        for channel, enabled in channels.items():
            if (channel not in KINDS[kind].channels
                    or type(enabled) is not bool):
                raise BadRequest(f"bad setting for {channel}")
            changes.append((kind, channel, enabled))
    return changes


class Store:
    """The database. Each operation opens its own connection, so no
    connection is ever shared between threads."""

    def __init__(self, path):
        self.path = str(path)
        for tries in range(100):
            try:
                with self.connect() as db:
                    # WAL: readers and the writer do not block.
                    db.execute("PRAGMA journal_mode=WAL")
                    db.executescript(SCHEMA)
                return
            except sqlite3.OperationalError:
                # Another process is setting up the same new file.
                if tries == 99:
                    raise
                time.sleep(0.05)

    @contextmanager
    def connect(self):
        # timeout: how long to wait for another writer's lock.
        db = sqlite3.connect(self.path, timeout=5,
                             isolation_level=None)
        db.row_factory = sqlite3.Row
        try:
            db.execute("PRAGMA synchronous=FULL")
            yield db
        finally:
            db.close()      # rolls back a transaction still open

    @contextmanager
    def writing(self):
        """One transaction, holding the write lock from the start.
        Leaving the block with an error undoes all of it."""
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            yield db
            db.execute("COMMIT")


class Gateway:
    """Sends one message to a provider, over HTTP."""

    def __init__(self, base, timeout=2.0):
        parts = urlsplit(base)
        self.host, self.port = parts.hostname, parts.port
        self.timeout = timeout

    def send(self, channel, message, key):
        conn = http.client.HTTPConnection(
            self.host, self.port, timeout=self.timeout)
        try:
            try:
                conn.connect()
            except OSError:
                return Answer(503)  # never reached: nothing sent
            conn.request(
                "POST", f"/{channel}/messages",
                json.dumps(message), {"Idempotency-Key": key})
            reply = conn.getresponse()
            reply.read()
            wait = reply.getheader("Retry-After", "")
            return Answer(reply.status,
                          float(wait) if wait.isdigit() else 0.0)
        except (OSError, http.client.HTTPException):
            return Answer(None)     # sent, perhaps
        finally:
            conn.close()


class BaseService:
    """What every version of the service needs."""

    def __init__(self, path, gateway, clock=time.time,
                 rng=random.random, takes_keys=("email",),
                 log=lambda line: None):
        self.store = Store(path)
        self.gateway = gateway
        self.clock = clock              # time.time, or a test clock
        self.rng = rng                  # 0 <= rng() < 1
        self.takes_keys = set(takes_keys)
        self.log = log

    def status(self, notification_id):
        """The state of each delivery, or None."""
        with self.store.connect() as db:
            db.execute("BEGIN")         # one consistent view
            found = db.execute(
                "SELECT * FROM notifications WHERE id = ?",
                (notification_id,)).fetchone()
            if found is None:
                return None
            rows = db.execute(
                "SELECT id, channel, state, attempts FROM deliveries"
                " WHERE notification_id = ? ORDER BY channel",
                (notification_id,)).fetchall()
        return {"id": found["id"], "kind": found["kind"],
                "user_id": found["user_id"],
                "deliveries": [dict(row) for row in rows]}


class Runner:
    """The worker threads. service.plan() says what each may take."""

    def __init__(self, service, idle=0.1):
        self.service = service
        self.idle = idle
        self.stopping = threading.Event()
        self.threads = [
            threading.Thread(target=self.work, args=entry,
                             daemon=True)
            for entry in service.plan()]

    def start(self):
        for thread in self.threads:
            thread.start()

    def stop(self):
        self.stopping.set()
        for thread in self.threads:
            thread.join(10)

    def work(self, channels, lanes):
        while not self.stopping.is_set():
            worked = False
            for channel in channels:
                if self.stopping.is_set():
                    return
                try:
                    if self.service.work_once(channel, lanes):
                        worked = True
                except Exception as problem:    # keep working
                    self.service.log(f"worker error: {problem!r}")
            if not worked:
                self.stopping.wait(self.idle)


class Handler(BaseHTTPRequestHandler):
    timeout = 10                # frees a thread from a silent client

    def do_GET(self):
        path = urlsplit(self.path).path
        match = re.fullmatch(r"/v1/notifications/([\w-]{1,64})",
                             path)
        if path == "/health":
            return self.reply(200, {"status": "ok"})
        found = match and self.server.service.status(match[1])
        if found:
            return self.reply(200, found)
        self.reply(404, {"error": "not found"})

    def do_POST(self):
        path = urlsplit(self.path).path
        callback = re.fullmatch(r"/v1/callbacks/(\w+)", path)
        if path == "/v1/notifications":
            return self.answer(self.accept)
        if callback and callback[1] in PROVIDERS:
            return self.answer(self.callback, callback[1])
        self.reply(404, {"error": "not found"})

    def do_PUT(self):
        match = re.fullmatch(
            r"/v1/users/([\w.-]{1,64})/preferences",
            urlsplit(self.path).path)
        if match:
            return self.answer(self.preferences, match[1])
        self.reply(404, {"error": "not found"})

    def accept(self, raw):
        key = self.headers.get("Idempotency-Key")
        new_id = self.server.service.accept(key, self.parse(raw))
        return 202, {"id": new_id, "status": "accepted"}

    def preferences(self, raw, user_id):
        self.server.service.set_preferences(user_id, self.parse(raw))
        return 204, None

    def callback(self, raw, provider):
        # The signature covers the bytes, so pass them unparsed.
        self.server.service.callback(
            provider, raw, self.headers.get("X-Signature", ""))
        return 204, None

    def parse(self, raw):
        try:
            return json.loads(raw)
        except (ValueError, RecursionError):
            raise BadRequest("body is not JSON") from None

    def answer(self, action, *args):
        length = self.headers.get("Content-Length", "")
        if not length.isdigit() or int(length) > 10_000:
            return self.reply(400, {"error": "bad Content-Length"})
        try:
            status, data = action(self.rfile.read(int(length)),
                                  *args)
        except BadRequest as problem:
            status, data = 400, {"error": str(problem)}
        except BadSignature:
            status, data = 401, {"error": "bad signature"}
        except Refused as problem:
            status, data = 422, {"error": str(problem)}
        except sqlite3.OperationalError as problem:
            status, data = 503, {"error": str(problem)}
        self.reply(status, data)

    def reply(self, status, data):
        body = b"" if data is None else (
            json.dumps(data) + "\n").encode()
        self.send_response(status)
        if data is not None:
            self.send_header("Content-Type", "application/json")
        if status != 204:
            self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, form, *args):
        pass


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 128
    # On Windows, address reuse lets two programs take one port.
    allow_reuse_address = os.name != "nt"

    def __init__(self, port, service):
        super().__init__(("127.0.0.1", port), Handler)
        self.service = service


def say(line):
    print(time.strftime("%H:%M:%S"), line, flush=True)


def run(service_class):
    """The command line of service.py."""
    parser = argparse.ArgumentParser(
        description="A small notification service.")
    parser.add_argument("--port", type=int, default=47250)
    parser.add_argument("--db", default="notifications.db")
    parser.add_argument("--providers",
                        default="http://127.0.0.1:47260")
    parser.add_argument("--timeout", type=float, default=2.0,
                        help="seconds to wait for a provider")
    parser.add_argument("--keys", default="email",
                        help="providers that take a key, or none")
    parser.add_argument("--no-api", action="store_true")
    parser.add_argument("--no-workers", action="store_true")
    args = parser.parse_args()
    service = service_class(
        args.db, Gateway(args.providers, args.timeout), log=say,
        takes_keys=[name for name in args.keys.split(",")
                    if name in PROVIDERS])
    server = None if args.no_api else Server(args.port, service)
    runner = None if args.no_workers else Runner(service)
    where = "no API" if server is None else (
        f"API on http://127.0.0.1:{server.server_port}")
    say(f"{where}, {len(runner.threads) if runner else 0} workers,"
        f" database {args.db}, pid {os.getpid()}")
    if runner:
        runner.start()
    try:
        if server:
            server.serve_forever()
        else:
            while True:
                time.sleep(1)
    except KeyboardInterrupt:
        if runner:
            runner.stop()       # finish the sends in hand
