"""A small HTTP load balancer: the solution of the lab.

python solution/balancer.py 127.0.0.1:9001 127.0.0.1:9002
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
        """Chooses a backend and counts the request, in one step."""
        with self.changed:
            count = len(self.backends)
            # All backends, starting with the one whose turn it is.
            order = [self.backends[(self.turn + i) % count]
                     for i in range(count)]
            usable = [b for b in order if b.healthy
                      and not b.draining and b not in exclude]
            if not usable:
                return None
            if self.algorithm == "leastconn":
                chosen = min(usable, key=lambda b: b.active)
            else:
                chosen = usable[0]
            self.turn = (self.backends.index(chosen) + 1) % count
            chosen.active += 1
            return chosen

    def release(self, backend):
        with self.changed:
            backend.active -= 1
            self.changed.notify_all()

    def report(self, backend, ok):
        """Records one health check result."""
        with self.changed:
            if ok:
                backend.passes += 1
                backend.fails = 0
                if backend.passes >= self.rise:
                    backend.healthy = True
            else:
                backend.fails += 1
                backend.passes = 0
                if backend.fails >= self.fall:
                    backend.healthy = False

    def drain(self, backend, timeout):
        """Stops new requests. True once none is in flight."""
        with self.changed:
            backend.draining = True
            return self.changed.wait_for(
                lambda: backend.active == 0, timeout)

    def undrain(self, backend):
        with self.changed:
            backend.draining = False


def without_hop_by_hop(headers):
    """Drops headers that belong to one connection only."""
    named = set()
    for value in headers.get_all("Connection", []):
        named |= {name.strip().lower() for name in value.split(",")}
    return [(name, value) for name, value in headers.items()
            if name.lower() not in HOP_BY_HOP | named]


def forward_headers(headers, client_ip):
    """The headers to send to a backend."""
    kept, chain = [], []
    for name, value in without_hop_by_hop(headers):
        if name.lower() == "x-forwarded-for":
            chain.append(value)
        elif name.lower() != "content-length":   # set when sending
            kept.append((name, value))
    chain.append(client_ip)
    kept.append(("X-Forwarded-For", ", ".join(chain)))
    return kept


def send(backend, method, path, headers, body, timeout):
    """One attempt on one backend: (status, reason, headers, body)."""
    conn = http.client.HTTPConnection(
        backend.host, backend.port, timeout=timeout)
    try:
        try:
            conn.connect()
        except OSError as error:
            raise ConnectFailed(error) from error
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
    try:
        status = send(backend, "GET", "/health",
                      [("Host", backend.address)], b"", timeout)[0]
        return status == 200
    except (ConnectFailed, OSError, http.client.HTTPException):
        return False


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
        pool, tried = self.server.pool, []
        for _ in range(ATTEMPTS):
            backend = pool.acquire(exclude=tried)
            if backend is None:
                break
            tried.append(backend)
            try:
                reply = send(backend, self.command, self.path,
                             headers, body, self.server.timeout_s)
            except ConnectFailed:
                continue        # nothing was sent: safe for anything
            except TimeoutError:
                return self.refuse(504, "the backend took too long")
            except (OSError, http.client.HTTPException):
                if self.command in IDEMPOTENT:
                    continue
                return self.refuse(502, "the backend hung up")
            finally:
                pool.release(backend)   # runs on every path
            return self.relay(*reply)
        if tried:
            return self.refuse(502, "no backend could be reached")
        self.refuse(503, "no backend is available")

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
