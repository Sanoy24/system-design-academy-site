"""A careful client for a dependency that sometimes fails.

This is your starting point. It sends one request and hopes. Work
through the TODO comments, one step at a time.

The clock, the sleep function and the random source are passed in, so
that tests can move time by hand.
"""
import http.client
import random
import threading
import time
from collections import deque
from urllib.parse import urlsplit

IDEMPOTENT = {"GET", "HEAD", "PUT", "DELETE", "OPTIONS"}


class Failed(Exception):
    """A call that did not succeed, and what is known about it."""

    def __init__(self, why, *, retryable=False, unknown=False,
                 blame=False):
        super().__init__(why)
        self.retryable = retryable  # could another attempt succeed?
        self.unknown = unknown      # may the work have been done?
        self.blame = blame          # does the dependency look unwell?


class Refused(Failed):
    """The circuit breaker did not let the call out."""


# Step 1: one exchange, with a timeout, and failures sorted.

def send(url, method, path, headers, timeout):
    """One HTTP exchange. Returns (status, body)."""
    parts = urlsplit(url)
    # TODO 1: pass the timeout on. Without one, a silent server can
    # keep this thread for ever.
    conn = http.client.HTTPConnection(parts.hostname, parts.port)
    try:
        # TODO 1: connect first, on its own. Then turn every failure
        # into Failed, saying what is known in each case.
        conn.request(method, path, headers=headers)
        reply = conn.getresponse()
        return reply.status, reply.read().decode()
    finally:
        conn.close()


def check(status, body):
    """Returns the body, or raises the right kind of Failed."""
    if status < 400:
        return body
    # TODO 1: not all of these are alike.
    raise Failed(f"status {status}")


def may_repeat(method, headers, error):
    """Is another attempt useful, and safe?"""
    return False    # TODO 1


# Step 2: retries with backoff, jitter and a deadline.

def backoff(retry, base, cap, rand):
    """Full jitter: anything from zero to the capped exponential."""
    return 0.0      # TODO 2


def retrying(once, method, headers, *, attempts=3, timeout=0.5,
             base=0.1, cap=1.0, deadline=2.0, budget=None,
             clock=time.monotonic, sleep=time.sleep,
             rand=random.random):
    """Calls once(timeout) until it works or giving up is right."""
    # TODO 2: try up to `attempts` times, while may_repeat allows it
    # and the deadline has room. Wait with backoff() in between.
    # TODO 3: use the budget, when there is one.
    return once(timeout)


# Step 3: a budget that keeps retries a small share of the traffic.

class RetryBudget:
    """Each request earns percent/100 of a retry."""

    def __init__(self, percent=10, most=10):
        self.percent = percent
        self.most = most * 100      # whole units: 100 is one retry
        self.units = 0
        self.lock = threading.Lock()

    def deposit(self):
        pass        # TODO 3

    def withdraw(self):
        return True     # TODO 3: True only if a retry is paid for


# Step 4: the circuit breaker.

class CircuitBreaker:
    def __init__(self, *, window=10, minimum=5, threshold=50,
                 wait=5.0, trials=3, clock=time.monotonic):
        self.minimum = minimum
        self.threshold = threshold  # percent of failures that opens
        self.wait = wait
        self.trials = trials
        self.clock = clock
        self.results = deque(maxlen=window)  # True means success
        self.state = "closed"
        self.epoch = 0              # goes up at every change of state
        self.places = 0             # trials let through
        self.passed = 0             # trials that succeeded
        self.opened = 0.0
        self.lock = threading.Lock()

    def _change(self, state):       # the caller holds the lock
        self.state = state
        self.epoch += 1
        self.results.clear()
        self.places = self.passed = 0
        if state == "open":
            self.opened = self.clock()

    def admit(self):
        """Lets a call out and returns its permit, or raises."""
        return self.epoch       # TODO 4

    def record(self, permit, ok):
        """ok: True, False, or None when the call proved nothing."""
        pass                    # TODO 4

    def call(self, fn):
        # TODO 4: ask for a permit, run fn, and record what happened,
        # however fn ends.
        return fn()


# Step 5: put the parts together, in the right order.

class Client:
    def __init__(self, url, *, breaker=None, budget=None, send=send,
                 **retry):
        self.url = url
        self.breaker = breaker
        self.budget = budget
        self.send = send
        self.retry = retry          # options for retrying()

    def call(self, method, path, headers=None, fallback=None):
        headers = dict(headers or {})

        def once(timeout):
            # TODO 5: where does the breaker go?
            return check(*self.send(
                self.url, method, path, headers, timeout))

        # TODO 5: answer with the fallback when that is right.
        return retrying(once, method, headers,
                        budget=self.budget, **self.retry)
