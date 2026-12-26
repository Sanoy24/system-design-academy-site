"""A token bucket rate limiter, and a fixed window beside it.

Fill in the TODOs, one step at a time. See README.md.

All time is in whole milliseconds, and all token amounts are whole
numbers, so nothing is lost to rounding.
"""
import threading
import time
from collections import namedtuple

# allowed: did the request pass?
# remaining: whole tokens (or places) left afterwards
# retry_ms: 0 if it passed, else the wait, or None if it never can
Decision = namedtuple("Decision", "allowed remaining retry_ms")


def real_clock():
    """Milliseconds from a clock that does not go backwards."""
    return time.monotonic_ns() // 1_000_000


class ManualClock:
    """A clock that moves only when a test or a demo moves it."""

    def __init__(self, now=0):
        self.now = now

    def __call__(self):
        return self.now

    def advance(self, ms):
        self.now += ms


def check_positive(**values):
    for name, value in values.items():
        if not isinstance(value, int) or value < 1:
            raise ValueError(f"{name} must be a whole number above 0")


class TokenBucket:
    """Holds up to `capacity` tokens and gains `refill` tokens every
    `period_ms` milliseconds.

    `level` counts parts of a token: one token is `period_ms` parts,
    so each millisecond adds exactly `refill` parts.
    """

    def __init__(self, capacity, refill, period_ms, clock=real_clock):
        check_positive(capacity=capacity, refill=refill,
                       period_ms=period_ms)
        self.capacity = capacity
        self.refill = refill
        self.period_ms = period_ms
        self.clock = clock
        self.level = capacity * period_ms
        self.updated = clock()
        self.lock = threading.Lock()

    def _refill(self):
        """Adds what has come in since `updated`. Returns now."""
        now = self.clock()
        # TODO step 2: add `refill` parts for each millisecond since
        # self.updated, stop at full, and remember the time.
        # TODO step 4: do the right thing when the clock went back.
        return now

    def take(self, cost=1):
        # TODO step 1: refuse a cost that is not a whole number of 1
        # or more. Take `cost` tokens if the bucket holds them.
        # TODO step 2: call self._refill() first.
        # TODO step 3: say how long to wait when you refuse.
        # TODO step 5: use self.lock.
        return Decision(True, self.capacity, 0)

    def full(self):
        # TODO step 7: is the bucket full right now?
        return False


class KeyedLimiter:
    """One token bucket for each client."""

    def __init__(self, capacity, refill, period_ms, clock=real_clock):
        check_positive(capacity=capacity, refill=refill,
                       period_ms=period_ms)
        self.capacity = capacity
        self.refill = refill
        self.period_ms = period_ms
        self.clock = clock
        self.buckets = {}
        self.lock = threading.Lock()

    def take(self, client, cost=1):
        # TODO step 6: keep one bucket for each client in
        # self.buckets. This line makes a new one for every request.
        bucket = TokenBucket(self.capacity, self.refill,
                             self.period_ms, self.clock)
        return bucket.take(cost)

    def cleanup(self):
        """Removes the buckets that are safe to remove."""
        # TODO step 7
        return 0

    def __len__(self):
        with self.lock:
            return len(self.buckets)


class FixedWindow:
    """At most `limit` in each window of `window_ms` milliseconds.

    A request at exactly the start of a window belongs to that window.
    """

    def __init__(self, limit, window_ms, clock=real_clock):
        check_positive(limit=limit, window_ms=window_ms)
        self.limit = limit
        self.window_ms = window_ms
        self.clock = clock
        self.window = clock() // window_ms
        self.count = 0
        self.lock = threading.Lock()

    def take(self, cost=1):
        # TODO step 8: count `cost` in the current window, or refuse.
        return Decision(True, self.limit, 0)
