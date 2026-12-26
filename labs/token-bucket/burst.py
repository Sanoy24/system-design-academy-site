"""Sends several requests and prints what comes back.

python burst.py                          8 requests to port 8080
python burst.py --count 3 --client bob
python burst.py --port 8080 --port 8081  takes the ports in turn
python burst.py --path report
python burst.py --every 1                one request each second
"""
import argparse
import http.client
import time


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, action="append")
    parser.add_argument("--count", type=int, default=8)
    parser.add_argument("--client", default="ann")
    parser.add_argument("--path", default="",
                        help="without the first slash")
    parser.add_argument("--every", type=float, default=0.0)
    args = parser.parse_args()
    ports = args.port or [8080]
    passed = 0
    for n in range(args.count):
        if n:
            time.sleep(args.every)
        port = ports[n % len(ports)]
        conn = http.client.HTTPConnection(
            "127.0.0.1", port, timeout=5)
        conn.request("GET", "/" + args.path.lstrip("/"),
                     headers={"X-Client": args.client})
        reply = conn.getresponse()
        reply.read()
        passed += reply.status == 200
        line = (f"{n + 1:>3}  port {port}  {reply.status}  "
                f"left {reply.getheader('X-Tokens-Left')}")
        if reply.getheader("Retry-After"):
            wait = reply.getheader("Retry-After")
            line += f"  retry after {wait} s"
        print(line)
        conn.close()
    print(f"{passed} of {args.count} passed")


if __name__ == "__main__":
    main()
