"""Messages between nodes and clients: one JSON object per line, over TCP.

Given to you complete. You do not need to change it.
"""
import json
import os
import socket
import socketserver
import threading


def parse(address):
    host, port = address.rsplit(":", 1)
    return host, int(port)


class Connection:
    """One TCP connection that sends a request and reads its reply."""

    def __init__(self, address, timeout=5.0):
        self.sock = socket.create_connection(parse(address), timeout=0.5)
        self.sock.settimeout(timeout)
        self.lines = self.sock.makefile("rb")

    def call(self, message):
        self.sock.sendall(json.dumps(message).encode() + b"\n")
        line = self.lines.readline()
        if not line.endswith(b"\n"):
            raise ConnectionError("the other side closed the connection")
        return json.loads(line)

    def close(self):
        self.lines.close()
        self.sock.close()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()


def call(address, message, timeout=5.0):
    with Connection(address, timeout) as connection:
        return connection.call(message)


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        self.server.open.add(self.connection)
        try:
            for line in self.rfile:
                reply = self.server.answer(json.loads(line))
                self.wfile.write(json.dumps(reply).encode() + b"\n")
        except (OSError, ValueError):
            pass                        # the caller went away
        finally:
            self.server.open.discard(self.connection)


class Server(socketserver.ThreadingTCPServer):
    """Calls answer(request) for every line and sends back the result."""

    daemon_threads = True
    # On Windows this option would let two programs share one port.
    allow_reuse_address = os.name != "nt"

    def __init__(self, port, answer):
        super().__init__(("127.0.0.1", port), Handler)
        self.answer = answer
        self.open = set()
        self.address = f"127.0.0.1:{self.server_address[1]}"

    def start(self):
        threading.Thread(target=self.serve_forever,
                         kwargs={"poll_interval": 0.02},
                         daemon=True).start()

    def stop(self):
        """Closes the port and every connection, like a killed process."""
        self.shutdown()
        self.server_close()
        for sock in list(self.open):
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
