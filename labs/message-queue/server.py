"""Puts your broker on the network. Ready made: nothing to change.

python server.py              keeps messages in broker.log
python server.py --solution   uses solution/broker.py

A client sends one JSON object per line and gets JSON lines back.
"""
import argparse
import importlib.util
import json
import os
import queue
import socket
import socketserver
import threading
from pathlib import Path

HERE = Path(__file__).parent


class Connection(socketserver.StreamRequestHandler):
    def handle(self):
        self.consumer = None
        self.outbox = queue.Queue()
        writer = threading.Thread(target=self.write_lines,
                                  daemon=True)
        writer.start()
        try:
            for line in self.rfile:
                self.serve(json.loads(line))
        except (OSError, ValueError):
            pass            # the client went away, or sent nonsense
        finally:
            with self.server.lock:
                if self.consumer:
                    self.server.broker.cancel(self.consumer)
                    print(f"consumer of {self.consumer.queue.name} "
                          "disconnected", flush=True)
            self.outbox.put(None)
            writer.join(2)

    def write_lines(self):
        """Its own thread, so a slow client never stops the broker."""
        while (reply := self.outbox.get()) is not None:
            try:
                self.wfile.write(json.dumps(reply).encode() + b"\n")
            except OSError:
                return

    def deliver(self, tag, body, redelivered):
        self.outbox.put({"tag": tag, "body": body,
                         "redelivered": redelivered})

    def serve(self, request):
        broker = self.server.broker
        with self.server.lock:
            try:
                reply = self.run(broker, request)
            except Exception as error:      # show bugs to the client
                reply = {"ok": False, "error": repr(error)}
                print("error:", repr(error), flush=True)
            if reply:
                self.outbox.put(reply)

    def run(self, broker, request):
        op = request["op"]
        if op == "publish" and "exchange" in request:
            names = broker.publish_fanout(request["exchange"],
                                          request["body"])
            return {"ok": True, "queues": names}
        if op == "publish":
            broker.publish(request["queue"], request["body"])
            return {"ok": True}
        if op == "bind":
            broker.bind(request["exchange"], request["queue"])
            return {"ok": True}
        if op == "consume" and not self.consumer:
            self.consumer = broker.consume(
                request["queue"], self.deliver,
                request["prefetch"], request["auto_ack"])
            return None
        if op == "ack" and self.consumer:
            if broker.ack(self.consumer, request["tag"]):
                return None
            return {"ok": False,
                    "error": f"unknown delivery tag {request['tag']}"}
        if op == "status":
            return {"ok": True, "queues": {
                name: broker.counts(name) for name in broker.queues}}
        return {"ok": False, "error": f"cannot do {op!r} here"}


class Server(socketserver.ThreadingTCPServer):
    daemon_threads = True
    # Lets a restarted broker take its port back at once. On Windows
    # this option would let two brokers share a port.
    allow_reuse_address = os.name != "nt"

    def server_bind(self):
        if os.name == "nt":
            self.socket.setsockopt(socket.SOL_SOCKET,
                                   socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def load(path):
    spec = importlib.util.spec_from_file_location("broker", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def main():
    parser = argparse.ArgumentParser(description="A tiny broker.")
    parser.add_argument("--port", type=int, default=8320)
    parser.add_argument("--log", default="broker.log")
    parser.add_argument("--solution", action="store_true")
    args = parser.parse_args()
    folder = HERE / "solution" if args.solution else HERE
    try:        # take the port first: one broker for each log
        server = Server(("127.0.0.1", args.port), Connection)
    except OSError as error:
        raise SystemExit(f"Port {args.port} is not free: {error}")
    server.broker = load(folder / "broker.py").Broker(args.log)
    server.lock = threading.Lock()      # one broker call at a time
    print(f"Broker on port {args.port}, process id {os.getpid()}",
          flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
