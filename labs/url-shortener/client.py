"""Talks to the shortener, the same way on every system.

python client.py create https://example.com/a --days 7 --key k1
python client.py visit CODE --times 3
python client.py stats CODE
python client.py disable CODE
python client.py inject          a URL that tries to add a header
python client.py lock links.db 30     block writes for 30 seconds
Add --port to talk to another copy.
"""
import argparse
import http.client
import json
import sqlite3
import time

SHOWN = ("Location", "Cache-Control", "Set-Cookie")


def call(port, method, path, body=None, headers=None):
    """Sends one request. Redirects are not followed."""
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=15)
    try:
        conn.request(method, path, body, headers or {})
        reply = conn.getresponse()
        return reply.status, reply.headers, reply.read().decode()
    finally:
        conn.close()


def show(answer):
    status, headers, text = answer
    print(status, http.client.responses.get(status, ""))
    for name in SHOWN:
        for value in headers.get_all(name, []):
            print(f"  {name}: {value}")
    if text:
        print(" ", text.strip())


def create(port, url, days=None, key=None):
    data = {"url": url} if days is None else {"url": url,
                                             "days": days}
    headers = {"Content-Type": "application/json"}
    if key:
        headers["Idempotency-Key"] = key
    return call(port, "POST", "/api/links", json.dumps(data), headers)


def lock(path, seconds):
    """Holds the write lock of the database. Reads still work."""
    db = sqlite3.connect(path, isolation_level=None)
    db.execute("BEGIN IMMEDIATE")
    print(f"{path} is locked for writing for {seconds} s", flush=True)
    time.sleep(seconds)
    db.close()
    print("released")


def main():
    parser = argparse.ArgumentParser(description="Lab client.")
    parser.add_argument("action", choices=[
        "create", "visit", "stats", "disable", "inject", "lock"])
    parser.add_argument("what", nargs="?", help="URL, code or file")
    parser.add_argument("seconds", nargs="?", type=float, default=30)
    parser.add_argument("--port", type=int, default=8410)
    parser.add_argument("--days", type=int)
    parser.add_argument("--key")
    parser.add_argument("--times", type=int, default=1)
    args = parser.parse_args()
    if args.action != "inject" and not args.what:
        parser.error(f"{args.action} needs a value")
    port = args.port
    if args.action == "create":
        show(create(port, args.what, args.days, args.key))
    elif args.action == "visit":
        for _ in range(args.times):
            show(call(port, "GET", f"/{args.what}"))
    elif args.action == "stats":
        show(call(port, "GET", f"/api/links/{args.what}/stats"))
    elif args.action == "disable":
        show(call(port, "DELETE", f"/api/links/{args.what}"))
    elif args.action == "inject":
        answer = create(port, "https://example.com/\r\n"
                              "Set-Cookie: session=stolen")
        show(answer)
        if answer[0] == 201:
            code = json.loads(answer[2])["code"]
            print("Following it:")
            show(call(port, "GET", f"/{code}"))
    else:
        lock(args.what, args.seconds)


if __name__ == "__main__":
    main()
