"""A small URL shortener: the starting point of the lab.

It already runs: it creates links and redirects to them.
Work through the TODO comments, one step at a time.

python shortener.py
"""
import argparse
import json
import os
import re
import secrets
import sqlite3
import string
import threading
import time
import uuid
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

ALPHABET = string.digits + string.ascii_letters    # base62
LENGTH = 7
TRIES = 5                   # codes to try before giving up
MAX_URL = 2048
MAX_KEY = 200
MAX_DAYS = 3650
CACHE_TTL = 5.0             # seconds a found link is remembered
MISSING_TTL = 1.0           # seconds an unknown code is remembered
CACHE_SIZE = 10_000
MAX_WAITING = 10_000        # (code, day) pairs not yet in a batch
MISS = object()             # "the cache does not know"

SCHEMA = """
CREATE TABLE IF NOT EXISTS links (
    code TEXT PRIMARY KEY, url TEXT NOT NULL,
    expires REAL, disabled INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS requests (
    key TEXT PRIMARY KEY, body TEXT NOT NULL, code TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS visits (
    code TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL,
    PRIMARY KEY (code, day));
CREATE TABLE IF NOT EXISTS batches (id TEXT PRIMARY KEY);
"""


class BadRequest(Exception):
    """The caller sent something we refuse."""


class KeyReused(Exception):
    """An idempotency key came back with a different body."""


class NoFreeCode(Exception):
    """Every code we tried was taken."""


def random_code():
    # TODO step 1: LENGTH characters from ALPHABET, chosen with
    #   secrets.choice. (Service.insert does not call this yet.)
    return "1"


def check_target(url, own_hosts):
    """Returns url if we are willing to redirect to it."""
    # TODO step 2: raise BadRequest("why") unless url is a string,
    #   not too long, made only of characters "!" to "~" with no
    #   backslash, http or https, with a readable port and a plain
    #   host (no "%") that is not in own_hosts. Check the
    #   characters before you parse: urlsplit removes some.
    return url


class Store:
    """The database. Each operation opens its own connection, so no
    connection is ever shared between threads."""

    def __init__(self, path):
        self.path = str(path)
        with self.connect() as db:
            db.executescript(SCHEMA)

    @contextmanager
    def connect(self):
        # timeout: how long to wait for another writer's lock.
        db = sqlite3.connect(self.path, timeout=5,
                             isolation_level=None)
        try:
            yield db
        finally:
            db.close()      # rolls back a transaction still open

    @contextmanager
    def writing(self):
        """One transaction, holding the write lock from the start."""
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            yield db
            db.execute("COMMIT")

    def find(self, code):
        """(url, expires, disabled), or None."""
        with self.connect() as db:
            return db.execute(
                "SELECT url, expires, disabled FROM links "
                "WHERE code = ?", (code,)).fetchone()

    def save_batch(self, batch_id, counts):
        """Adds one batch of visits, at most once.

        counts is {(code, day): number}.
        """
        # TODO step 5: in ONE "with self.writing() as db:" block,
        #   insert batch_id into batches. If it is already there
        #   (sqlite3.IntegrityError), stop. Otherwise add every
        #   count to the visits table.


class Cache:
    """Remembers lookups for a short time, also "there is none"."""

    def __init__(self, timer, size=CACHE_SIZE):
        self.timer = timer
        self.size = size
        self.entries = {}           # code -> (row, good until)
        self.lock = threading.Lock()

    def get(self, code):
        """The row, None for "no such code", or MISS."""
        # TODO step 4: MISS when there is no entry, or its time
        #   has passed. Read self.entries under self.lock.
        return MISS

    def put(self, code, row, read_at):
        """read_at is when the database read began."""
        # TODO step 4: keep (row, read_at + ttl), where ttl is
        #   MISSING_TTL for row None and CACHE_TTL otherwise.
        #   Never hold more than self.size entries.

    def forget(self, code):
        # TODO step 4
        pass


class Visits:
    """Counts in memory, and writes to the database in batches."""

    def __init__(self, send, max_waiting=MAX_WAITING):
        self.send = send            # send(batch_id, counts)
        self.max_waiting = max_waiting
        self.current = {}           # (code, day) -> count
        self.sealed = None          # (batch_id, counts) being sent
        self.dropped = 0
        self.lock = threading.Lock()        # guards current
        self.flushing = threading.Lock()    # one flush at a time

    def add(self, code, day):
        # TODO step 5: under self.lock, add one to
        #   current[(code, day)]. If the pair is new and current
        #   already has max_waiting pairs, add to dropped instead.
        pass

    def flush(self):
        """Sends what waits. Raises if the database refuses."""
        # TODO step 5: with self.flushing:
        #   1. if a batch is sealed, send it again, same id;
        #   2. move current into a new sealed batch with a new id
        #      (uuid.uuid4().hex), and start an empty current;
        #   3. send that one.
        #   Forget a sealed batch only after send() returns. Do
        #   not hold self.lock while sending.


class Service:
    """The rules of the shortener, without HTTP."""

    def __init__(self, path, base="http://127.0.0.1:8410",
                 clock=time.time, timer=time.monotonic,
                 make_code=random_code):
        self.base = base.rstrip("/")
        host = urlsplit(self.base).hostname
        self.own_hosts = {host}
        if host in ("127.0.0.1", "localhost"):
            self.own_hosts |= {"127.0.0.1", "localhost"}
        self.clock = clock          # the date, for expiry
        self.timer = timer          # never jumps, for the cache
        self.make_code = make_code
        self.store = Store(path)
        self.cache = Cache(timer)
        self.visits = Visits(self.store.save_batch)

    def create(self, url, days=None, key=None):
        """Returns the code of a new link."""
        url = check_target(url, self.own_hosts)
        if days is not None and not (
                type(days) is int and 1 <= days <= MAX_DAYS):
            raise BadRequest(f"days must be 1 to {MAX_DAYS}")
        if key is not None and not 0 < len(key) <= MAX_KEY:
            raise BadRequest("bad Idempotency-Key")
        expires = days and self.clock() + days * 86400
        with self.store.writing() as db:
            # TODO step 6: if key is not None, look for it in the
            #   requests table. Found with the same body: return its
            #   code. Another body: raise KeyReused. Not found:
            #   after insert(), save (key, body, code) in this same
            #   transaction. body can be json.dumps([url, days]).
            code = self.insert(db, url, expires)
        # TODO step 4: the cache may say this code does not exist.
        return code

    def insert(self, db, url, expires):
        """Stores the link under a new code."""
        # TODO step 1: use self.make_code(). Insert, and if the
        #   primary key refuses (sqlite3.IntegrityError), try
        #   another code. After TRIES codes, raise NoFreeCode.
        count = db.execute("SELECT COUNT(*) FROM links").fetchone()
        code = str(count[0] + 1)
        db.execute(
            "INSERT INTO links (code, url, expires) "
            "VALUES (?, ?, ?)", (code, url, expires))
        return code

    def find(self, code):
        # TODO step 4: ask self.cache first. On MISS, note
        #   self.timer(), read the store, then put the result.
        return self.store.find(code)

    def follow(self, code, count=True):
        """(302, url), (404, None) or (410, None)."""
        row = self.find(code)
        if row is None:
            return 404, None
        url, expires, disabled = row
        # TODO step 3: 410 if disabled, or if expires has been
        #   reached (self.clock()). Answer 302, not 301.
        # TODO step 5: if count is true, call self.visits.add with
        #   the code and the UTC day, like "2026-01-31".
        return 301, url

    def disable(self, code):
        """True if the link existed."""
        # TODO step 3: keep the row and set disabled = 1. A deleted
        #   row frees the code for someone else.
        # TODO step 4: the cache may still hold the old row.
        with self.store.writing() as db:
            found = db.execute(
                "DELETE FROM links WHERE code = ?", (code,)).rowcount
        return bool(found)

    def stats(self, code):
        """Stored visits only. None for an unknown code."""
        if self.store.find(code) is None:
            return None
        with self.store.connect() as db:
            days = dict(db.execute(
                "SELECT day, count FROM visits WHERE code = ? "
                "ORDER BY day", (code,)))
        return {"code": code, "visits": sum(days.values()),
                "days": days}


class Handler(BaseHTTPRequestHandler):
    timeout = 10                # frees a thread from a silent client

    def do_GET(self):
        path = urlsplit(self.path).path
        stats = re.fullmatch(r"/api/links/([0-9A-Za-z]{1,32})/stats",
                             path)
        if path == "/health":
            return self.reply(200, {"status": "ok"})
        if stats:
            found = self.server.service.stats(stats[1])
            if found is None:
                return self.reply(404, {"error": "no such link"})
            return self.reply(200, found)
        if not re.fullmatch(r"/[0-9A-Za-z]{1,32}", path):
            return self.reply(404, {"error": "no such link"})
        status, url = self.server.service.follow(
            path[1:], count=self.command == "GET")
        if status in (301, 302):
            return self.reply(status, None, Location=url)
        error = "no such link" if status == 404 else "link is gone"
        self.reply(status, {"error": error})

    do_HEAD = do_GET

    def do_POST(self):
        if urlsplit(self.path).path != "/api/links":
            return self.reply(404, {"error": "no such address"})
        length = self.headers.get("Content-Length", "")
        if not length.isdigit() or int(length) > 10_000:
            return self.reply(400, {"error": "bad Content-Length"})
        service = self.server.service
        try:
            data = json.loads(self.rfile.read(int(length)))
            if not isinstance(data, dict):
                raise BadRequest("send a JSON object")
            code = service.create(
                data.get("url"), data.get("days"),
                self.headers.get("Idempotency-Key"))
        except (ValueError, RecursionError):
            return self.reply(400, {"error": "body is not JSON"})
        except BadRequest as problem:
            return self.reply(400, {"error": str(problem)})
        except KeyReused as problem:
            return self.reply(422, {"error": str(problem)})
        except (NoFreeCode, sqlite3.OperationalError) as problem:
            return self.reply(503, {"error": str(problem)})
        self.reply(201, {"code": code,
                         "short_url": f"{service.base}/{code}"})

    def do_DELETE(self):
        match = re.fullmatch(r"/api/links/([0-9A-Za-z]{1,32})",
                             urlsplit(self.path).path)
        try:
            if not match or not self.server.service.disable(match[1]):
                return self.reply(404, {"error": "no such link"})
        except sqlite3.OperationalError as problem:
            return self.reply(503, {"error": str(problem)})
        self.reply(204, None)

    def reply(self, status, data, **headers):
        body = b"" if data is None else (
            json.dumps(data) + "\n").encode()
        self.send_response(status)
        for name, value in headers.items():
            self.send_header(name, value)
        # TODO step 3: tell browsers and proxies not to store these
        #   answers, with the Cache-Control field.
        if data is not None:
            self.send_header("Content-Type", "application/json")
        if status != 204:
            self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def log_message(self, form, *args):
        if self.server.verbose:
            super().log_message(form, *args)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 64
    # On Windows, address reuse lets two programs take one port.
    allow_reuse_address = os.name != "nt"

    def __init__(self, port, service, verbose=False):
        super().__init__(("127.0.0.1", port), Handler)
        self.service = service
        self.verbose = verbose


def make_server(port, service, verbose=False):
    return Server(port, service, verbose)


def flush_and_report(visits):
    try:
        visits.flush()
    except Exception as problem:    # keep the thread alive
        print(f"flush failed: {problem}", flush=True)
    if visits.dropped:
        print(f"visits dropped, memory full: {visits.dropped}",
              flush=True)


def keep_flushing(visits, every):
    while True:
        time.sleep(every)
        flush_and_report(visits)


def main():
    parser = argparse.ArgumentParser(description="A tiny shortener.")
    parser.add_argument("--port", type=int, default=8410)
    parser.add_argument("--db", default="links.db")
    parser.add_argument("--base", help="public address of the links")
    parser.add_argument("--flush-every", type=float, default=5.0)
    args = parser.parse_args()
    base = args.base or f"http://127.0.0.1:{args.port}"
    service = Service(args.db, base)
    server = make_server(args.port, service, verbose=True)
    threading.Thread(target=keep_flushing, daemon=True,
                     args=(service.visits, args.flush_every)).start()
    print(f"Shortener on http://127.0.0.1:{server.server_port}, "
          f"database {args.db}, pid {os.getpid()}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        flush_and_report(service.visits)    # a clean stop


if __name__ == "__main__":
    main()
