"""The producer: put jobs in the queue. Ready made.

python enqueue.py email bob@example.com "Order 17 has shipped"
python enqueue.py points ann 10 --key order-17-points
python enqueue.py export              a job that kills its worker
--count 15      enqueue it 15 times (keys and texts are numbered)
--wait          when the queue is full, wait and try again
"""
import argparse
import sys
import time

import jobs


def add(store, kind, payload, key, wait):
    delay = 0.5
    while True:
        try:
            job_id = store.enqueue(kind, payload, key)
            print(f"accepted job {job_id}", flush=True)
            return True
        except jobs.QueueFull as error:
            if not wait:
                print(f"REFUSED: {error}", flush=True)
                return False
            print(f"{error}; waiting {delay:g} s", flush=True)
            time.sleep(delay)
            delay = min(delay * 2, 4)


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kind", choices=["email", "points", "export"])
    parser.add_argument("values", nargs="*")
    parser.add_argument("--key")
    parser.add_argument("--count", type=int, default=1)
    parser.add_argument("--wait", action="store_true")
    args = parser.parse_args(argv)
    needed = 0 if args.kind == "export" else 2
    if len(args.values) != needed:
        parser.error(f"{args.kind} needs {needed} values")
    store = jobs.open_store()
    refused = 0
    try:
        for i in range(1, args.count + 1):
            number = f" #{i}" if args.count > 1 else ""
            payload = {}
            if args.kind == "email":
                to, text = args.values
                payload = {"to": to, "text": text + number}
            elif args.kind == "points":
                customer, points = args.values
                payload = {"customer": customer,
                           "points": int(points)}
            key = args.key
            if key and args.count > 1:
                key = f"{key}-{i}"
            if not add(store, args.kind, payload, key, args.wait):
                refused += 1
    finally:
        store.close()
    if args.count > 1:
        print(f"{args.count - refused} accepted, {refused} refused")
    return 1 if refused else 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except KeyboardInterrupt:
        sys.exit(1)
