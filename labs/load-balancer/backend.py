"""A small server to put behind the balancer. It can be slow, or fail, on command.

Run:      python backend.py 9001
Control:  curl -X POST "http://127.0.0.1:9001/_control?delay=2"

Settings: delay=seconds  status=500  drop=1  health=503
"""
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit


class Backend(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, port=0, name=None):
        super().__init__(("127.0.0.1", port), Handler)
        self.address = f"127.0.0.1:{self.server_port}"
        self.name = name or self.address
        self.delay = 0.0        # seconds to wait before answering
        self.status = 200       # the status of ordinary answers
        self.health = 200       # the status of /health
        self.drop = False       # read the request, then hang up
        self.verbose = False    # print a line for every request
        self.gate = threading.Event()       # tests clear it to hold
        self.gate.set()                     # requests inside
        self.arrived = threading.Semaphore(0)
        self.requests = []      # (method, path, headers, body)

    def handle_error(self, request, client_address):
        pass                    # a caller that gave up is not news


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 10

    def serve(self):
        server = self.server
        length = int(self.headers.get("Content-Length", 0))
        body = self.rfile.read(length)
        url = urlsplit(self.path)
        if url.path == "/_control":
            return self.control(parse_qs(url.query))
        if url.path == "/health":
            return self.reply(server.health, "health")
        server.requests.append(
            (self.command, self.path, self.headers, body))
        server.arrived.release()
        server.gate.wait(10)
        time.sleep(server.delay)
        if server.drop:
            self.close_connection = True
            return
        self.reply(server.status, f"{server.name} got {self.command}")

    def control(self, query):
        for key, kind in [("delay", float), ("status", int),
                          ("health", int), ("drop", int)]:
            if key in query:
                setattr(self.server, key, kind(query[key][0]))
        self.reply(200, "ok")

    def reply(self, status, text):
        data = (text + "\n").encode()
        self.send_response(status)
        self.send_header("Content-Type", "text/plain")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    do_GET = do_HEAD = do_POST = do_PUT = do_DELETE = serve

    def log_message(self, form, *args):
        if self.server.verbose:
            print(f"{self.server.name}: {form % args}")


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 9001
    backend = Backend(port)
    backend.verbose = True
    print(f"Backend on http://{backend.address} (Ctrl+C stops it)")
    try:
        backend.serve_forever()
    except KeyboardInterrupt:
        pass
