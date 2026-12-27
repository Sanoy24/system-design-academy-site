"""Sends requests, so that you need no curl and no quoting.

python client.py send login_code ann
python client.py status ID
python client.py prefs ann offer email off
python client.py campaign 200
python client.py provider email slow=10
python client.py inbox
python client.py counts
python client.py forge ID
"""
import argparse
import json
import sqlite3
import time
import urllib.error
import urllib.request
import uuid

from providers import describe


def call(method, url, data=None, headers={}):
    if data is not None:
        data = json.dumps(data).encode()
    request = urllib.request.Request(
        url, data, dict(headers), method=method)
    try:
        with urllib.request.urlopen(request, timeout=30) as reply:
            status, body = reply.status, reply.read()
    except urllib.error.HTTPError as answer:
        status, body = answer.code, answer.read()
    except OSError as problem:
        raise SystemExit(f"no answer from {url}: {problem}")
    return status, json.loads(body) if body else None


def send(args, user, kind, key, data):
    return call(
        "POST", f"{args.service}/v1/notifications",
        {"user_id": user, "kind": kind, "data": data},
        {"Idempotency-Key": key})


def main():
    parser = argparse.ArgumentParser(description="Lab client.")
    parser.add_argument("--service",
                        default="http://127.0.0.1:47250")
    parser.add_argument("--providers",
                        default="http://127.0.0.1:47260")
    commands = parser.add_subparsers(dest="command", required=True)

    def command(name, *names):
        new = commands.add_parser(name)
        for one in names:
            new.add_argument(one)
        return new

    new = command("send", "kind", "user")
    new.add_argument("--key")
    new.add_argument("--code", default="123456")
    new.add_argument("--order", default="A-17")
    command("status", "id")
    command("prefs", "user", "kind", "channel", "value")
    command("campaign", "count")
    command("provider", "name").add_argument("switches", nargs="+")
    command("inbox").add_argument("--clear", action="store_true")
    command("counts").add_argument(
        "db", nargs="?", default="notifications.db")
    command("forge", "id")
    args = parser.parse_args()

    if args.command == "send":
        key = args.key or uuid.uuid4().hex[:8]
        data = {"code": args.code, "order": args.order}
        status, body = send(args, args.user, args.kind, key, data)
        print(f"{status} {json.dumps(body)}  (key {key})")
    elif args.command == "status":
        status, body = call(
            "GET", f"{args.service}/v1/notifications/{args.id}")
        if status != 200:
            raise SystemExit(f"{status} {body}")
        for row in body["deliveries"]:
            print(f"{row['channel']:5} {row['state']:10} "
                  f"attempts {row['attempts']}")
    elif args.command == "prefs":
        status, body = call(
            "PUT", f"{args.service}/v1/users/{args.user}"
            "/preferences",
            {args.kind: {args.channel: args.value == "on"}})
        print(status, "" if body is None else json.dumps(body))
    elif args.command == "campaign":
        run = uuid.uuid4().hex[:6]
        began = time.monotonic()
        for number in range(int(args.count)):
            status, _ = send(
                args, f"u{number}", "offer", f"{run}-{number}",
                {"text": f"Sale! ({number})"})
            if status != 202:
                raise SystemExit(f"stopped at {number}: {status}")
        print(f"{args.count} offers accepted in "
              f"{time.monotonic() - began:.1f} s")
    elif args.command == "provider":
        changes = dict(s.split("=", 1) for s in args.switches)
        status, body = call(
            "POST", f"{args.providers}/control/{args.name}", changes)
        print(status, body.get("error", "set") if body else "set")
    elif args.command == "inbox":
        if args.clear:
            call("DELETE", f"{args.providers}/inbox")
            return print("cleared")
        _, inbox = call("GET", f"{args.providers}/inbox")
        for entry in inbox[-20:]:
            print(describe(entry))
        print(f"{len(inbox)} received, "
              f"{sum(e['repeat'] for e in inbox)} again, "
              f"{sum(e['late'] > 0 for e in inbox)} late")
    elif args.command == "counts":
        db = sqlite3.connect(args.db, timeout=5)
        try:
            for row in db.execute(
                    "SELECT channel, state, count(*) FROM "
                    "deliveries GROUP BY 1, 2 ORDER BY 1, 2"):
                print(f"{row[0]:5} {row[1]:10} {row[2]}")
        finally:
            db.close()
    elif args.command == "forge":
        status, body = call(
            "POST", f"{args.service}/v1/callbacks/email",
            {"ref": f"{args.id}-email", "status": "delivered"},
            {"X-Signature": "0" * 64})
        print(status, json.dumps(body))


if __name__ == "__main__":
    main()
