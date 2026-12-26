"""Sends the same traffic to a token bucket and to a fixed window.

Both are set to 5 requests in 10 seconds. Time is moved by hand, so
the run takes no time and always prints the same.

python compare.py               your limiter.py
python compare.py --solution    the solution
"""
import sys

if "--solution" in sys.argv:
    from solution import limiter
else:
    import limiter

TRAFFIC = {
    # name: the times of the requests, in milliseconds
    "burst": [1000 + i for i in range(12)],
    "window edge": [9500 + i * 100 for i in range(10)],
    "steady, 1 a second": [i * 1000 for i in range(1, 61)],
    "1 every 2 seconds": [i * 2000 for i in range(1, 31)],
}


def run(times, make):
    clock = limiter.ManualClock()
    box = make(clock)
    passed = []
    for at in times:
        clock.now = at
        if box.take().allowed:
            passed.append(at)
    return passed


def busiest(passed, span=10_000):
    """The most requests that passed in any `span` milliseconds."""
    return max((sum(1 for t in passed if end - span < t <= end)
                for end in passed), default=0)


def main():
    makers = {
        "token bucket":
            lambda c: limiter.TokenBucket(5, 5, 10_000, c),
        "fixed window":
            lambda c: limiter.FixedWindow(5, 10_000, c),
    }
    print(f"{'traffic':20}{'limiter':15}{'sent':>5}{'passed':>8}"
          f"{'most in 10 s':>14}")
    for name, times in TRAFFIC.items():
        for label, make in makers.items():
            passed = run(times, make)
            print(f"{name:20}{label:15}{len(times):>5}"
                  f"{len(passed):>8}{busiest(passed):>14}")


if __name__ == "__main__":
    main()
