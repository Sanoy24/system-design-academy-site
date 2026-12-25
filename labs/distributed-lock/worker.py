"""Adds a number to the stock while it holds the lock.

python worker.py A --add 10 --pause 12
python worker.py B --add 20
"""
import argparse
import json
import time
import urllib.error
import urllib.request
import uuid

parser = argparse.ArgumentParser()
parser.add_argument("name")
parser.add_argument("--add", type=int, default=1)
parser.add_argument("--ttl", type=float, default=5)
parser.add_argument("--pause", type=float, default=0,
                    help="freeze this long between read and write")
parser.add_argument("--check", action="store_true",
                    help="ask 'is it still mine?' before the pause")
parser.add_argument("--lock", default="http://127.0.0.1:8340")
parser.add_argument("--store", default="http://127.0.0.1:8341")
args = parser.parse_args()
owner = f"{args.name}-{uuid.uuid4()}"       # new for each run
start = time.monotonic()


def say(text):
    print(f"{time.monotonic() - start:5.1f} s  {args.name}: {text}",
          flush=True)


def call(url, **question):
    request = urllib.request.Request(
        url, json.dumps(question).encode(),
        {"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=5) as reply:
            return reply.status, json.load(reply)
    except urllib.error.HTTPError as error:
        with error:
            return error.code, json.load(error)


def mine(action, **more):
    return call(f"{args.lock}/{action}", name="stock", owner=owner,
                **more)


status, grant = mine("acquire", ttl=args.ttl)
while status != 200:
    say("the lock is taken, waiting")
    time.sleep(1)
    status, grant = mine("acquire", ttl=args.ttl)
token = grant["token"]
say(f"has the lock, token {token}")

status, answer = call(args.store + "/read", key="stock", token=token)
if status != 200:
    raise SystemExit(f"read refused: {answer.get('error')}")
value = answer["value"]
say(f"reads {value}")

if args.check:
    ok = mine("renew", ttl=args.ttl)[0] == 200
    say(f"still mine? {ok}")
    if not ok:
        raise SystemExit("gave up")
if args.pause:
    say(f"freezes for {args.pause:g} s")
    time.sleep(args.pause)

status, answer = call(args.store + "/write", key="stock",
                      value=value + args.add, token=token)
if status == 200:
    say(f"wrote {value + args.add}")
else:
    say(f"write refused: {answer.get('error')}")
status, _ = mine("release")
say("released the lock" if status == 200
    else "the lock was no longer mine")
