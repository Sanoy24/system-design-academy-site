"""Fake push, email and SMS companies, in one program. Ready made.

It writes down what each user really received, and it can
misbehave when you tell it to (see client.py provider).

python providers.py
"""
import argparse
import json
import os
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from base import PROVIDERS, SECRETS, sign

CALLBACKS = {       # what the provider reports, and in which order
    "off": [],
    "on": ["sent", "delivered"],
    "twice": ["sent", "sent", "delivered", "delivered"],
    "reversed": ["delivered", "sent"],
    "early": ["sent", "delivered"],     # before it answers you
}


class Company:
    """The switches of one provider."""

    def __init__(self, keys):
        self.slow = 0.0         # seconds before it does anything
        self.fail = False       # answer 503, send nothing
        self.rate = 0           # messages a second, 0: no limit
        self.lose = 0           # send, but lose this many answers
        self.keys = keys        # does it honour Idempotency-Key?
        self.callbacks = "off"
        self.dead = set()       # addresses that no longer exist
        self.seen = set()       # idempotency keys used
        self.window = (0, 0)    # (second, messages in it)


class World:
    def __init__(self, service_url):
        self.service_url = service_url
        self.lock = threading.Lock()
        self.inbox = []
        self.companies = {name: Company(keys=name == "email")
                          for name in PROVIDERS}

    def set(self, name, changes):
        company = self.companies[name]
        with self.lock:
            for field, value in changes.items():
                if field == "dead":
                    company.dead.add(value)
                elif field in ("fail", "keys"):
                    setattr(company, field, value == "on")
                elif field in ("lose", "rate"):
                    setattr(company, field, int(value))
                elif field == "slow":
                    company.slow = float(value)
                elif field == "callbacks" and value in CALLBACKS:
                    company.callbacks = value
                else:
                    raise ValueError(f"unknown switch: {field}")

    def too_fast(self, company):
        with self.lock:
            second = int(time.time())
            start, count = company.window
            count = count + 1 if start == second else 1
            company.window = (second, count)
            return company.rate and count > company.rate

    def deliver(self, name, message, key):
        """The message reaches the user, unless its key is known."""
        company = self.companies[name]
        now = time.time()
        with self.lock:
            if company.keys and key in company.seen:
                say(f"{name}: key {key[:12]} seen before, "
                    "nothing sent")
                return
            company.seen.add(key)
            repeat = any(m["ref"] == message["ref"]
                         for m in self.inbox)
            late = max(0, now - message["expires"])
            self.inbox.append({
                "provider": name, "to": message["to"],
                "text": message["text"], "ref": message["ref"],
                "repeat": repeat, "late": round(late, 1)})
            say(describe(self.inbox[-1]))

    def report(self, name, ref, statuses):
        """Sends signed callbacks to the service."""
        for status in statuses:
            raw = json.dumps(
                {"ref": ref, "status": status}).encode()
            request = urllib.request.Request(
                f"{self.service_url}/v1/callbacks/{name}", raw,
                {"X-Signature": sign(SECRETS[name], raw)})
            try:
                with urllib.request.urlopen(request, timeout=5) as r:
                    say(f"{name}: callback {status}: {r.status}")
            except urllib.error.HTTPError as answer:
                say(f"{name}: callback {status}: {answer.code}")
            except OSError:
                say(f"{name}: callback {status}: no answer")


def describe(entry):
    marks = ""
    if entry["repeat"]:
        marks += "  [AGAIN]"
    if entry["late"]:
        marks += f"  [LATE by {entry['late']} s]"
    return (f"{entry['provider']:5} {entry['to']}: "
            f"{entry['text']}{marks}")


def say(line):
    print(time.strftime("%H:%M:%S"), line, flush=True)


class Handler(BaseHTTPRequestHandler):
    timeout = 10

    def do_GET(self):
        if self.path == "/inbox":
            with self.server.world.lock:
                return self.reply(200, self.server.world.inbox)
        self.reply(404, {})

    def do_DELETE(self):
        world = self.server.world
        with world.lock:
            world.inbox.clear()
            for company in world.companies.values():
                company.seen.clear()
        self.reply(200, {})

    def do_POST(self):
        parts = self.path.strip("/").split("/")
        length = int(self.headers.get("Content-Length", 0))
        body = json.loads(self.rfile.read(length))
        world = self.server.world
        if parts[0] == "control" and parts[-1] in PROVIDERS:
            try:
                world.set(parts[1], body)
            except ValueError as problem:
                return self.reply(400, {"error": str(problem)})
            return self.reply(200, {})
        if parts[0] in PROVIDERS and parts[1:] == ["messages"]:
            return self.message(parts[0], body)
        self.reply(404, {})

    def message(self, name, message):
        world = self.server.world
        company = world.companies[name]
        if world.too_fast(company):
            return self.reply(429, {}, {"Retry-After": "1"})
        # A slow company is slow, but it still does the work, even
        # if the caller has stopped waiting.
        time.sleep(company.slow)
        if company.fail:
            return self.reply(503, {})
        if message["to"] in company.dead:
            return self.reply(410, {})
        world.deliver(name, message, self.headers["Idempotency-Key"])
        statuses = CALLBACKS[company.callbacks]
        if company.callbacks == "early":
            world.report(name, message["ref"], statuses)
        elif statuses:
            threading.Timer(1.0, world.report,
                            (name, message["ref"], statuses)).start()
        with world.lock:
            lost = company.lose > 0
            company.lose -= lost
        if lost:        # close the connection and say nothing
            say(f"{name}: the answer is lost")
            self.close_connection = True
            return
        self.reply(200, {})

    def reply(self, status, data, headers={}):
        body = json.dumps(data).encode()
        try:
            self.send_response(status)
            for field, value in headers.items():
                self.send_header(field, value)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except OSError:
            self.close_connection = True    # the caller has gone

    def log_message(self, form, *args):
        pass


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 128
    allow_reuse_address = os.name != "nt"

    def handle_error(self, request, client_address):
        pass        # a caller that was killed: nothing to report


def main():
    parser = argparse.ArgumentParser(description="Fake providers.")
    parser.add_argument("--port", type=int, default=47260)
    parser.add_argument("--callbacks",
                        default="http://127.0.0.1:47250",
                        help="address of your service")
    args = parser.parse_args()
    server = Server(("127.0.0.1", args.port), Handler)
    server.world = World(args.callbacks)
    say(f"providers on http://127.0.0.1:{server.server_port}, "
        f"pid {os.getpid()}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
