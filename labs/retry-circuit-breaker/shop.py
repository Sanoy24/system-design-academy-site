"""Sends traffic through your client and reports what happened.

python shop.py                   100 price lookups from 10 threads
python shop.py --no-breaker --no-budget
python shop.py --watch 30        one lookup every half second
python shop.py --charge --key    payments with idempotency keys
python shop.py --solution        use the solution's client
"""
import argparse
import importlib.util
import threading
import time
import urllib.request
import uuid
from collections import Counter
from pathlib import Path

FALLBACK = "price on request"


def load(solution):
    folder = Path(__file__).parent
    name = "solution/client.py" if solution else "client.py"
    file = folder / name
    spec = importlib.util.spec_from_file_location("client", file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def ask(url, method="GET"):
    request = urllib.request.Request(url, method=method)
    # Talk to 127.0.0.1 directly, whatever proxy is configured.
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({}))
    with opener.open(request, timeout=5) as reply:
        return reply.read().decode().strip()


def stats(url):
    try:
        return ask(url + "/_stats")
    except OSError:
        return "mode=stopped calls=? charges=?"


def one(client, args):
    """Makes one request and says how it ended."""
    try:
        if args.charge:
            headers = {}
            if args.key:
                headers["Idempotency-Key"] = str(uuid.uuid4())
            client.call("POST", "/charge", headers)
            return "live"
        answer = client.call("GET", f"/price?item={args.item}",
                             fallback=FALLBACK)
        return "fallback" if answer == FALLBACK else "live"
    except Exception as error:
        return f"error: {error}"


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--url", default="http://127.0.0.1:9100")
    p.add_argument("--requests", type=int, default=100)
    p.add_argument("--threads", type=int, default=10)
    p.add_argument("--attempts", type=int, default=3)
    p.add_argument("--item", default="apple")
    p.add_argument("--watch", type=float, metavar="SECONDS")
    for name in ("no-budget", "no-breaker", "charge", "key",
                 "solution"):
        p.add_argument(f"--{name}", action="store_true")
    args = p.parse_args()

    m = load(args.solution)
    breaker = None if args.no_breaker else m.CircuitBreaker()
    budget = None if args.no_budget else m.RetryBudget()
    client = m.Client(args.url, breaker=breaker, budget=budget,
                      attempts=args.attempts)
    try:
        ask(args.url + "/_reset", "POST")
    except OSError:
        print("nothing answers at", args.url)
    start = time.monotonic()

    if args.watch:
        while time.monotonic() - start < args.watch:
            began = time.monotonic()
            result = one(client, args)
            now = time.monotonic()
            state = breaker.state if breaker else "none"
            calls = stats(args.url).split()[1]
            print(f"{now - start:5.1f} s  took {now - began:4.2f}"
                  f"  breaker {state:<9}  {calls:<10} {result}",
                  flush=True)
            time.sleep(max(0.0, began + 0.5 - time.monotonic()))
        return

    results, times = Counter(), []
    lock = threading.Lock()
    left = iter(range(args.requests))

    def worker():
        while True:
            with lock:
                if next(left, None) is None:
                    return
            began = time.monotonic()
            result = one(client, args)
            with lock:
                results[result] += 1
                times.append(time.monotonic() - began)

    threads = [threading.Thread(target=worker)
               for _ in range(args.threads)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    took = time.monotonic() - start

    print(f"requests {args.requests}")
    for result, count in sorted(results.items()):
        print(f"  {count:4}  {result}")
    print("dependency:", stats(args.url))
    if breaker:
        print("breaker:", breaker.state)
    print(f"median {sorted(times)[len(times) // 2]:.2f} s, "
          f"slowest {max(times):.2f} s, whole run {took:.1f} s")


if __name__ == "__main__":
    main()
