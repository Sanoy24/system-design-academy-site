"""Publishes messages, binds queues and shows the counts.

python producer.py orders "order 1" "order 2"
python producer.py orders --count 5
python producer.py --exchange news "sale today"
python producer.py --bind news email
python producer.py --status
"""
import argparse
import json
import socket


class Client:
    def __init__(self, port):
        try:
            self.sock = socket.create_connection(("127.0.0.1", port))
        except OSError as error:
            raise SystemExit(f"No broker on port {port}: {error}")
        self.lines = self.sock.makefile("rb")

    def send(self, **request):
        self.sock.sendall(json.dumps(request).encode() + b"\n")

    def read(self):
        """The next line from the broker, or None when it is gone."""
        try:
            line = self.lines.readline()
        except OSError:
            return None
        return json.loads(line) if line.endswith(b"\n") else None

    def call(self, **request):
        self.send(**request)
        reply = self.read()
        if reply is None:
            raise SystemExit("The broker closed the connection. "
                             "No confirm: stored or not, unknown.")
        if not reply["ok"]:
            raise SystemExit("The broker refused: " + reply["error"])
        return reply


def main():
    parser = argparse.ArgumentParser(description="Publish messages.")
    parser.add_argument("words", nargs="*",
                        help="the queue, then the messages")
    parser.add_argument("--exchange", help="publish to a fanout")
    parser.add_argument("--bind", nargs=2,
                        metavar=("EXCHANGE", "QUEUE"))
    parser.add_argument("--count", type=int, default=0)
    parser.add_argument("--status", action="store_true")
    parser.add_argument("--port", type=int, default=8320)
    args = parser.parse_args()
    client = Client(args.port)
    if args.bind:
        exchange, name = args.bind
        client.call(op="bind", exchange=exchange, queue=name)
        print(f"bound {name} to {exchange}")
    elif args.status:
        queues = client.call(op="status")["queues"]
        if not queues:
            print("no queues")
        for name, c in queues.items():
            print(f"{name}: ready={c['ready']} "
                  f"unacked={c['unacked']} "
                  f"consumers={c['consumers']}")
    else:
        if args.exchange:
            target, bodies = {"exchange": args.exchange}, args.words
        elif args.words:
            target = {"queue": args.words[0]}
            bodies = args.words[1:]
        else:
            parser.error("say which queue, or use --exchange")
        bodies += [f"job {n}" for n in range(1, args.count + 1)]
        for body in bodies:
            reply = client.call(op="publish", body=body, **target)
            extra = ""
            if args.exchange:
                extra = f" (copies: {len(reply['queues'])})"
            print(f"confirmed {body!r}{extra}")


if __name__ == "__main__":
    main()
