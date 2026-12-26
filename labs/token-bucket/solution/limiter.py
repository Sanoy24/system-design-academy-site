"""A token bucket rate limiter, and a fixed window beside it.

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
        if now > self.updated:
            gained = (now - self.updated) * self.refill
            full = self.capacity * self.period_ms
            self.level = min(full, self.level + gained)
            self.updated = now
        return now

    def take(self, cost=1):
        check_positive(cost=cost)
        with self.lock:
            now = self._refill()
            need = cost * self.period_ms
            if need <= self.level:
                self.level -= need
                return Decision(True, self.level // self.period_ms, 0)
            left = self.level // self.period_ms
            if cost > self.capacity:
                return Decision(False, left, None)
            # round up, and first wait for the clock to catch up
            wait = -(-(need - self.level) // self.refill)
            return Decision(False, left, self.updated - now + wait)

    def full(self):
        with self.lock:
            self._refill()
            return self.level == self.capacity * self.period_ms


class KeyedLimiter:
    """One token bucket for each client."""

    def __init__(self, capacity, refill, period_ms, clock=real_clock):
        check_positive(capacity=capacity, refill=refill,
                       period_ms=period_ms)
        self.capacity = capacity
        self.refill = refill
        self.period_ms = period_ms
        self.clock = clock
        self.latest = clock()
        self.buckets = {}
        self.lock = threading.Lock()

    def _now(self):
        """The latest time seen. It never goes backwards."""
        self.latest = max(self.latest, self.clock())
        return self.latest

    def take(self, client, cost=1):
        # One lock around finding the bucket and using it, so that
        # cleanup cannot remove it in between.
        with self.lock:
            bucket = self.buckets.get(client)
            if bucket is None:
                bucket = TokenBucket(self.capacity, self.refill,
                                     self.period_ms, self._now)
                self.buckets[client] = bucket
            return bucket.take(cost)

    def cleanup(self):
        """Removes the full buckets. Returns how many."""
        with self.lock:
            full = [c for c, b in self.buckets.items() if b.full()]
            for client in full:
                del self.buckets[client]
            return len(full)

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
        check_positive(cost=cost)
        with self.lock:
            now = self.clock()
            window = now // self.window_ms
            if window > self.window:  # never go back to an old one
                self.window = window
                self.count = 0
            left = self.limit - self.count
            if cost <= left:
                self.count += cost
                return Decision(True, left - cost, 0)
            if cost > self.limit:
                return Decision(False, left, None)
            end = (self.window + 1) * self.window_ms
            return Decision(False, left, end - now)
