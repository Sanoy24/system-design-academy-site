"""Takes messages from a queue and "works" on them.

python consumer.py orders --name A --work 2 --prefetch 1

The work is a wait, followed by one line added to done.txt. That
line is the effect: it stays when the consumer is killed.
"""
import argparse
import os
import signal
import time

from producer import Client


def say(text):
    print(text, flush=True)


def main():
    parser = argparse.ArgumentParser(description="Consume.")
    parser.add_argument("queue")
    parser.add_argument("--name", default="A")
    parser.add_argument("--work", type=float, default=1.0,
                        help="seconds of work for each message")
    parser.add_argument("--before-ack", type=float, default=0.0,
                        help="seconds between the work and the ack")
    parser.add_argument("--prefetch", type=int, default=0,
                        help="most unacked messages, 0 = no limit")
    parser.add_argument("--auto-ack", action="store_true")
    parser.add_argument("--port", type=int, default=8320)
    args = parser.parse_args()
    # Ctrl+C ends at once, also on Windows while waiting.
    signal.signal(signal.SIGINT, signal.SIG_DFL)
    client = Client(args.port)
    client.send(op="consume", queue=args.queue,
                prefetch=args.prefetch, auto_ack=args.auto_ack)
    say(f"{args.name}: waiting on {args.queue}, "
        f"process id {os.getpid()}")
    try:
        while (message := client.read()) is not None:
            if "error" in message:
                say(f"{args.name}: refused: {message['error']}")
                continue
            body, tag = message["body"], message["tag"]
            flag = " (redelivered)" if message["redelivered"] else ""
            say(f"{args.name}: starts {body!r}, tag {tag}{flag}")
            time.sleep(args.work)
            with open("done.txt", "a") as done:
                done.write(f"{body} by {args.name}\n")
            say(f"{args.name}: did {body!r}")
            if not args.auto_ack:
                time.sleep(args.before_ack)
                client.send(op="ack", tag=tag)
                say(f"{args.name}: sent ack for {body!r}")
    except OSError:
        pass
    say(f"{args.name}: the broker is gone")


if __name__ == "__main__":
    main()
