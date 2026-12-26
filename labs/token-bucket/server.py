"""A small web server that limits each client. It uses limiter.py.

python server.py                        token buckets, port 8080
python server.py --algorithm window     fixed windows instead
python server.py --solution             use the solution

A client is named by the X-Client header, or else by its address.
A real service must not trust a header that anyone can write.
"""
import argparse
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# Tokens that each path costs. Other paths cost 1.
COSTS = {"/report": 3, "/export": 20}


class Windows:
    """One fixed window for each client. They are never removed."""

    def __init__(self, limiter, limit, window_ms):
        self.make = lambda: limiter.FixedWindow(limit, window_ms)
        self.windows = {}
        self.lock = threading.Lock()

    def take(self, client, cost):
        with self.lock:
            if client not in self.windows:
                self.windows[client] = self.make()
            return self.windows[client].take(cost)

    def cleanup(self):
        return 0

    def __len__(self):
        return len(self.windows)


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        client = (self.headers.get("X-Client")
                  or self.client_address[0])
        cost = COSTS.get(self.path, 1)
        answer = self.server.limits.take(client, cost)
        headers = {"X-Tokens-Left": str(answer.remaining)}
        if answer.allowed:
            status, text = 200, f"ok, cost {cost}\n"
        elif answer.retry_ms is None:
            status, text = 400, f"cost {cost} can never pass\n"
        else:
            status, text = 429, "too many requests\n"
            # Retry-After is in whole seconds, so round up.
            seconds = max(1, -(-answer.retry_ms // 1000))
            headers["Retry-After"] = str(seconds)
        body = text.encode()
        self.send_response(status)
        headers["Content-Type"] = "text/plain"
        headers["Content-Length"] = str(len(body))
        for name, value in headers.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def clean_every(limits, seconds):
    while True:
        time.sleep(seconds)
        removed = limits.cleanup()
        if removed:
            print(f"cleanup removed {removed}, {len(limits)} left",
                  flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--algorithm", default="bucket",
                        choices=["bucket", "window"])
    parser.add_argument("--capacity", type=int, default=5)
    parser.add_argument("--refill", type=int, default=5,
                        help="tokens added in each period (bucket)")
    parser.add_argument("--period", type=int, default=10,
                        help="seconds")
    parser.add_argument("--cleanup", type=int, default=5,
                        help="seconds between cleanups")
    parser.add_argument("--solution", action="store_true")
    args = parser.parse_args()
    if args.solution:
        from solution import limiter
    else:
        import limiter

    period_ms = args.period * 1000
    if args.algorithm == "bucket":
        limits = limiter.KeyedLimiter(args.capacity, args.refill,
                                      period_ms)
    else:
        limits = Windows(limiter, args.capacity, period_ms)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    server.limits = limits
    threading.Thread(target=clean_every, daemon=True,
                     args=(limits, args.cleanup)).start()
    print(f"listening on 127.0.0.1:{args.port}, {args.algorithm}",
          flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        sys.exit(0)


if __name__ == "__main__":
    main()
