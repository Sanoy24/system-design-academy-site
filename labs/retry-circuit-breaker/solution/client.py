"""A careful client for a dependency that sometimes fails. Solution.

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
    conn = http.client.HTTPConnection(
        parts.hostname, parts.port, timeout=timeout)
    try:
        try:
            conn.connect()
        except OSError as error:
            # Nothing was sent, so nothing was done.
            raise Failed(f"no connection: {error}",
                         retryable=True, blame=True) from error
        try:
            conn.request(method, path, headers=headers)
            reply = conn.getresponse()
            return reply.status, reply.read().decode()
        except TimeoutError as error:
            raise Failed("no answer in time", retryable=True,
                         unknown=True, blame=True) from error
        except (OSError, http.client.HTTPException) as error:
            raise Failed(f"the connection broke: {error!r}",
                         retryable=True, unknown=True,
                         blame=True) from error
    finally:
        conn.close()


def check(status, body):
    """Returns the body, or raises the right kind of Failed."""
    if status < 400:
        return body
    if status == 429:           # asked to slow down
        raise Failed("status 429", retryable=True)
    if status < 500:            # the caller's mistake
        raise Failed(f"status {status}")
    raise Failed(f"status {status}",
                 retryable=status in (500, 502, 503, 504),
                 unknown=True, blame=True)


def may_repeat(method, headers, error):
    """Is another attempt useful, and safe?"""
    if not error.retryable:
        return False
    return (not error.unknown or method in IDEMPOTENT
            or "Idempotency-Key" in headers)


# Step 2: retries with backoff, jitter and a deadline.

def backoff(retry, base, cap, rand):
    """Full jitter: anything from zero to the capped exponential."""
    return rand() * min(cap, base * 2 ** (retry - 1))


def retrying(once, method, headers, *, attempts=3, timeout=0.5,
             base=0.1, cap=1.0, deadline=2.0, budget=None,
             clock=time.monotonic, sleep=time.sleep,
             rand=random.random):
    """Calls once(timeout) until it works or giving up is right."""
    end = clock() + deadline
    if budget:
        budget.deposit()
    for attempt in range(1, attempts + 1):
        try:
            return once(min(timeout, end - clock()))
        except Failed as error:
            if attempt == attempts:
                raise
            if not may_repeat(method, headers, error):
                raise
            pause = backoff(attempt, base, cap, rand)
            if clock() + pause >= end:
                raise
            if budget and not budget.withdraw():
                raise
            sleep(pause)
            if clock() >= end:
                raise


# Step 3: a budget that keeps retries a small share of the traffic.

class RetryBudget:
    """Each request earns percent/100 of a retry."""

    def __init__(self, percent=10, most=10):
        self.percent = percent
        self.most = most * 100      # whole units: 100 is one retry
        self.units = 0
        self.lock = threading.Lock()

    def deposit(self):
        with self.lock:
            self.units = min(self.most, self.units + self.percent)

    def withdraw(self):
        with self.lock:
            if self.units < 100:
                return False
            self.units -= 100
            return True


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
        with self.lock:
            if self.state == "open":
                if self.clock() - self.opened < self.wait:
                    raise Refused("the breaker is open")
                self._change("half-open")
            if self.state == "half-open":
                if self.places >= self.trials:
                    raise Refused("half-open, and no trial place")
                self.places += 1
            return self.epoch

    def record(self, permit, ok):
        """ok: True, False, or None when the call proved nothing."""
        with self.lock:
            if permit != self.epoch:
                return              # sent before the last change
            if self.state == "half-open":
                if ok is None:
                    self.places -= 1
                elif not ok:
                    self._change("open")
                else:
                    self.passed += 1
                    if self.passed >= self.trials:
                        self._change("closed")
            elif ok is not None:
                self.results.append(ok)
                calls = len(self.results)
                failed = self.results.count(False)
                if (calls >= self.minimum
                        and failed * 100 >= self.threshold * calls):
                    self._change("open")

    def call(self, fn):
        permit = self.admit()
        ok = None
        try:
            result = fn()
            ok = True
            return result
        except Failed as error:
            if error.blame:
                ok = False
            raise
        finally:                    # runs however fn ended
            self.record(permit, ok)


# Step 5: the parts, wrapped in order: fallback, retry, breaker, send.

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
            def exchange():
                return check(*self.send(
                    self.url, method, path, headers, timeout))
            if self.breaker:
                return self.breaker.call(exchange)
            return exchange()

        try:
            return retrying(once, method, headers,
                            budget=self.budget, **self.retry)
        except Failed as error:
            usable = error.retryable or isinstance(error, Refused)
            if fallback is None or not usable:
                raise
            return fallback
