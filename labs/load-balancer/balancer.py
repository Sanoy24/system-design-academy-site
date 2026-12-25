"""A small HTTP load balancer: the starting point of the lab.

It already runs, and forwards everything to the first backend.
Work through the TODO comments, one step at a time.

python balancer.py 127.0.0.1:9001 127.0.0.1:9002
"""
import argparse
import http.client
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

# Headers about one connection only (RFC 9110, section 7.6.1).
HOP_BY_HOP = {"connection", "keep-alive", "proxy-connection", "te",
              "trailer", "transfer-encoding", "upgrade",
              "proxy-authenticate", "proxy-authorization"}
# Methods that may be sent twice (RFC 9110, section 9.2.2).
IDEMPOTENT = {"GET", "HEAD", "OPTIONS", "TRACE", "PUT", "DELETE"}
MAX_BODY = 1_000_000
ATTEMPTS = 3


class ConnectFailed(Exception):
    """No connection was made, so the backend saw nothing."""


class Backend:
    def __init__(self, address):
        self.address = address
        self.host, port = address.rsplit(":", 1)
        self.port = int(port)
        self.healthy = True
        self.draining = False
        self.active = 0         # requests in flight from this balancer
        self.passes = 0         # health checks passed in a row
        self.fails = 0          # health checks failed in a row


class Pool:
    """The backends and everything known about them. Thread safe."""

    def __init__(self, addresses, algorithm="roundrobin",
                 fall=2, rise=2):
        self.backends = [Backend(a) for a in addresses]
        self.algorithm = algorithm
        self.fall, self.rise = fall, rise
        self.turn = 0
        self.changed = threading.Condition()    # also the lock

    def acquire(self, exclude=()):
        """Chooses a backend and counts the request, in one step.

        Returns None when there is no backend to use.
        """
        # TODO step 2: take turns. Many threads call this at once, so
        #   use "with self.changed:" around reading AND writing.
        # TODO step 3: skip backends that are not healthy.
        # TODO step 4: for "leastconn", take the smallest b.active.
        # TODO step 5: skip the backends listed in exclude.
        # TODO step 6: skip backends that are draining.
        chosen = self.backends[0]
        chosen.active += 1
        return chosen

    def release(self, backend):
        # TODO step 4: protect the count with the lock.
        # TODO step 6: wake anyone waiting in drain().
        backend.active -= 1

    def report(self, backend, ok):
        """Records one health check result."""
        # TODO step 3: after self.fall failures in a row the backend
        #   is unhealthy; after self.rise passes it is healthy again.

    def drain(self, backend, timeout):
        """Stops new requests. True once none is in flight."""
        # TODO step 6: self.changed is a threading.Condition. Look at
        #   its wait_for method.
        return False

    def undrain(self, backend):
        # TODO step 6
        pass


def without_hop_by_hop(headers):
    """Drops headers that belong to one connection only."""
    # TODO step 1: drop the names in HOP_BY_HOP, and also every name
    #   listed in the Connection header. Ignore upper and lower case.
    return list(headers.items())


def forward_headers(headers, client_ip):
    """The headers to send to a backend."""
    kept = [(name, value) for name, value in
            without_hop_by_hop(headers)
            if name.lower() != "content-length"]   # set when sending
    # TODO step 1: add client_ip to X-Forwarded-For. If the request
    #   already has one, keep it and append, separated by ", ".
    return kept


def send(backend, method, path, headers, body, timeout):
    """One attempt on one backend: (status, reason, headers, body)."""
    conn = http.client.HTTPConnection(
        backend.host, backend.port, timeout=timeout)
    try:
        # TODO step 5: connect first, on its own, with conn.connect().
        #   If that fails, raise ConnectFailed: nothing was sent.
        conn.putrequest(method, path, skip_host=True,
                        skip_accept_encoding=True)
        for name, value in headers:
            conn.putheader(name, value)
        if body or method in ("POST", "PUT", "PATCH"):
            conn.putheader("Content-Length", str(len(body)))
        conn.endheaders(body)
        reply = conn.getresponse()
        return reply.status, reply.reason, reply.headers, reply.read()
    finally:
        conn.close()


def check(backend, timeout=1.0):
    """One active health check: does /health answer 200 in time?"""
    # TODO step 3: use send() to GET /health with a Host header.
    #   Any error means the check failed.
    return True


def check_all(pool, timeout=1.0):
    for backend in pool.backends:
        pool.report(backend, check(backend, timeout))


def keep_checking(pool, interval):
    while True:
        check_all(pool)
        time.sleep(interval)


class Proxy(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 10                # frees a thread from a silent client

    def forward(self):
        lengths = set(self.headers.get_all("Content-Length", ["0"]))
        if self.headers.get("Transfer-Encoding"):
            return self.refuse(501, "chunked bodies are not supported")
        if len(lengths) != 1 or not next(iter(lengths)).isdigit():
            return self.refuse(400, "bad Content-Length")
        length = int(lengths.pop())
        if length > MAX_BODY:
            return self.refuse(413, "body too large")
        body = self.rfile.read(length)  # all of it, before a backend
        headers = forward_headers(self.headers, self.client_address[0])
        pool = self.server.pool
        # TODO step 5: try up to ATTEMPTS backends, each only once.
        #   ConnectFailed: retry, whatever the method.
        #   TimeoutError: do not retry, answer 504.
        #   Other errors: retry only if the method is in IDEMPOTENT,
        #   else answer 502. No backend at all to try: 503.
        backend = pool.acquire()
        if backend is None:
            return self.refuse(503, "no backend is available")
        try:
            reply = send(backend, self.command, self.path,
                         headers, body, self.server.timeout_s)
        except (ConnectFailed, OSError, http.client.HTTPException):
            return self.refuse(502, "the backend failed")
        # TODO step 4: this line is skipped when send() raises.
        #   Release the backend on every path.
        pool.release(backend)
        self.relay(*reply)

    do_GET = do_HEAD = do_POST = do_PUT = forward
    do_DELETE = do_PATCH = do_OPTIONS = forward

    def relay(self, status, reason, headers, body):
        self.send_response_only(status, reason)
        bodiless = self.command == "HEAD" or status in (204, 304)
        for name, value in without_hop_by_hop(headers):
            if bodiless or name.lower() != "content-length":
                self.send_header(name, value)
        if not bodiless:
            self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if not bodiless:
            self.wfile.write(body)

    def refuse(self, status, text):
        data = (text + "\n").encode()
        self.send_response(status)
        self.send_header("Content-Type", "text/plain")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Connection", "close")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def log_message(self, form, *args):
        if self.server.verbose:
            super().log_message(form, *args)


class Admin(BaseHTTPRequestHandler):
    """POST /drain?backend=host:port   POST /undrain?backend=...
    GET /status"""

    def do_GET(self):
        lines = [f"{b.address} healthy={b.healthy} "
                 f"draining={b.draining} active={b.active}"
                 for b in self.server.pool.backends]
        self.reply(200, "\n".join(lines))

    def do_POST(self):
        url = urlsplit(self.path)
        wanted = parse_qs(url.query).get("backend", [""])[0]
        pool = self.server.pool
        for backend in pool.backends:
            if backend.address != wanted:
                continue
            if url.path == "/drain":
                done = pool.drain(backend, timeout=30)
                return self.reply(200, "drained" if done
                                  else "still busy")
            if url.path == "/undrain":
                pool.undrain(backend)
                return self.reply(200, "in use")
        self.reply(404, "no such backend or action")

    def reply(self, status, text):
        data = (text + "\n").encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, port, handler, pool, timeout=5.0, verbose=False):
        super().__init__(("127.0.0.1", port), handler)
        self.pool = pool
        self.timeout_s = timeout    # for each wait on a backend
        self.verbose = verbose

    def handle_error(self, request, client_address):
        if self.verbose:
            super().handle_error(request, client_address)


def make_server(port, pool, timeout=5.0, verbose=False):
    return Server(port, Proxy, pool, timeout, verbose)


def main():
    parser = argparse.ArgumentParser(description="A tiny balancer.")
    parser.add_argument("backends", nargs="+", help="host:port")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--admin-port", type=int, default=8081)
    parser.add_argument("--algorithm", default="roundrobin",
                        choices=["roundrobin", "leastconn"])
    args = parser.parse_args()
    pool = Pool(args.backends, args.algorithm)
    threading.Thread(target=keep_checking, args=(pool, 2.0),
                     daemon=True).start()
    admin = Server(args.admin_port, Admin, pool)
    threading.Thread(target=admin.serve_forever, daemon=True).start()
    print(f"Balancing http://127.0.0.1:{args.port} "
          f"over {', '.join(args.backends)}")
    try:
        make_server(args.port, pool, verbose=True).serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
