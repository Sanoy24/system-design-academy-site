"""Puts your lock service, or your store, behind HTTP.

python server.py lock  --port 8340 --file last-token.txt
python server.py store --port 8341
"""
import argparse
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from loader import load

locks = load()


def lock_calls(service):
    def acquire(q):
        grant = service.acquire(q["name"], q["owner"], q["ttl"])
        return (200, grant._asdict()) if grant else (409, {})

    def renew(q):
        ok = service.renew(q["name"], q["owner"], q["ttl"])
        return (200 if ok else 409), {}

    def release(q):
        ok = service.release(q["name"], q["owner"])
        return (200 if ok else 409), {}

    return {"/acquire": acquire, "/renew": renew, "/release": release}


def store_calls(store):
    def read(q):
        return 200, {"value": store.read(q["key"], q["token"])}

    def write(q):
        store.write(q["key"], q["value"], q["token"])
        return 200, {}

    return {"/read": read, "/write": write}


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get("Content-Length", 0))
        call = self.server.calls.get(self.path)
        try:
            question = json.loads(self.rfile.read(length))
            status, answer = call(question) if call else (404, {})
        except locks.StaleToken as error:
            status, answer = 409, {"error": str(error)}
        except (ValueError, KeyError, TypeError) as error:
            status, answer = 400, {"error": repr(error)}
        print(self.path, status, answer, flush=True)
        body = json.dumps(answer).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def make_server(port, calls):
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.calls = calls
    return server


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("role", choices=["lock", "store"])
    parser.add_argument("--port", type=int)
    parser.add_argument("--file", help="where to keep the last token")
    args = parser.parse_args()
    if args.role == "lock":
        port = args.port or 8340
        calls = lock_calls(locks.LockService(args.file))
    else:
        port = args.port or 8341
        calls = store_calls(locks.Store())
    print(f"{args.role} on http://127.0.0.1:{port}", flush=True)
    try:
        make_server(port, calls).serve_forever()
    except KeyboardInterrupt:
        pass
