"""The dependency: a price and payment service you can break.

python dependency.py [--port 9100]

POST /_control?mode=healthy|slow|down|flaky    change how it behaves
GET  /_stats                                   what it has seen
POST /_reset                                   set the counts to zero
"""
import argparse
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

MODES = ("healthy", "slow", "down", "flaky")
PRICES = {"apple": 3, "pear": 4}


class Dependency(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 128

    def __init__(self, port, slow=2.0):
        super().__init__(("127.0.0.1", port), Handler)
        self.mode = "healthy"
        self.slow = slow
        self.lock = threading.Lock()
        self.reset()

    def reset(self):
        self.calls = 0          # requests received, control excluded
        self.charges = 0        # payments really made
        self.keys = set()

    def handle_error(self, request, client_address):
        pass    # a client that gave up is expected here


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def answer(self, status, text):
        body = (text + "\n").encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/_stats":
            s = self.server
            return self.answer(
                200, f"mode={s.mode} calls={s.calls} "
                     f"charges={s.charges}")
        self.work()

    def do_POST(self):
        url = urlsplit(self.path)
        if url.path == "/_reset":
            with self.server.lock:
                self.server.reset()
            return self.answer(200, "counts are zero")
        if url.path == "/_control":
            mode = parse_qs(url.query).get("mode", [""])[0]
            if mode not in MODES:
                return self.answer(400, f"mode is one of {MODES}")
            self.server.mode = mode
            return self.answer(200, f"mode={mode}")
        self.work()

    def work(self):
        server = self.server
        with server.lock:
            server.calls += 1
            number = server.calls
        if server.mode == "down" or (
                server.mode == "flaky" and number % 3 == 1):
            return self.answer(503, "unavailable")
        url = urlsplit(self.path)
        if self.command == "GET" and url.path == "/price":
            item = parse_qs(url.query).get("item", [""])[0]
            if item not in PRICES:
                status, text = 404, "no such item"
            else:
                status, text = 200, f"{item} costs {PRICES[item]}"
        elif self.command == "POST" and url.path == "/charge":
            key = self.headers.get("Idempotency-Key")
            with server.lock:
                if key is None or key not in server.keys:
                    server.charges += 1
                    if key is not None:
                        server.keys.add(key)
            status, text = 200, "charged"
        else:
            status, text = 404, "not found"
        if server.mode == "slow":
            time.sleep(server.slow)     # the work is already done
        self.answer(status, text)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=9100)
    args = parser.parse_args()
    server = Dependency(args.port)
    print(f"dependency on http://127.0.0.1:{args.port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
