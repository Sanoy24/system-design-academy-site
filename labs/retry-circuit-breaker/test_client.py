"""Tests for the lab, grouped by step.

python test_client.py                  all steps, your client.py
python test_client.py Step1Sorting     one step
python test_client.py --solution       test the solution instead
"""
import importlib.util
import socket
import sys
import threading
import time
import unittest
from pathlib import Path

HERE = Path(__file__).parent
FILE = HERE / "client.py"
if "--solution" in sys.argv:
    sys.argv.remove("--solution")
    FILE = HERE / "solution" / "client.py"
spec = importlib.util.spec_from_file_location("client", FILE)
c = importlib.util.module_from_spec(spec)
spec.loader.exec_module(c)


class Clock:
    """A clock that moves only when told to."""

    def __init__(self):
        self.now = 100.0
        self.pauses = []

    def __call__(self):
        return self.now

    def sleep(self, seconds):
        self.pauses.append(seconds)
        self.now += seconds


class Script:
    """Stands in for send(). Each item is a status or an exception.
    The last item repeats."""

    def __init__(self, *items, clock=None, takes=0.0):
        self.items = list(items)
        self.clock = clock
        self.takes = takes
        self.timeouts = []

    def __call__(self, url, method, path, headers, timeout):
        self.timeouts.append(timeout)
        if self.clock:
            self.clock.now += self.takes
        item = self.items[0]
        if len(self.items) > 1:
            self.items.pop(0)
        if isinstance(item, BaseException):
            raise item
        return item, f"status {item}"

    @property
    def count(self):
        return len(self.timeouts)


def lost():
    return c.Failed("no answer", retryable=True, unknown=True,
                    blame=True)


def never_sent():
    return c.Failed("refused", retryable=True, blame=True)


def fail(error):
    def fn():
        raise error
    return fn


def failure(test, fn):
    """Runs fn, which must raise Failed, and returns the error."""
    with test.assertRaises(c.Failed) as caught:
        fn()
    return caught.exception


class Step1Sorting(unittest.TestCase):
    def silent_server(self):
        """Accepts, says nothing, and hangs up after one second."""
        listener = socket.create_server(("127.0.0.1", 0))
        self.addCleanup(listener.close)

        def serve():
            try:
                conn, _ = listener.accept()
            except OSError:
                return
            time.sleep(1.0)
            conn.close()

        threading.Thread(target=serve, daemon=True).start()
        return f"http://127.0.0.1:{listener.getsockname()[1]}"

    def test_silence_ends_at_the_timeout_and_proves_nothing(self):
        url = self.silent_server()
        began = time.monotonic()
        error = failure(
            self, lambda: c.send(url, "GET", "/", {}, 0.2))
        self.assertLess(time.monotonic() - began, 0.8)
        self.assertEqual(
            (error.retryable, error.unknown, error.blame),
            (True, True, True))

    def test_no_connection_means_nothing_was_done(self):
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            url = f"http://127.0.0.1:{probe.getsockname()[1]}"
        error = failure(
            self, lambda: c.send(url, "POST", "/", {}, 0.3))
        self.assertEqual((error.retryable, error.unknown),
                         (True, False))

    def test_statuses(self):
        self.assertEqual(c.check(200, "ok"), "ok")
        for status, retryable, blame in (
                (500, True, True), (503, True, True),
                (501, False, True), (429, True, False),
                (400, False, False), (404, False, False)):
            error = failure(self, lambda: c.check(status, ""))
            self.assertEqual((error.retryable, error.blame),
                             (retryable, blame), status)

    def test_what_may_be_repeated(self):
        self.assertTrue(c.may_repeat("GET", {}, lost()))
        self.assertFalse(c.may_repeat("POST", {}, lost()))
        self.assertTrue(c.may_repeat(
            "POST", {"Idempotency-Key": "k1"}, lost()))
        self.assertTrue(c.may_repeat("POST", {}, never_sent()))
        self.assertFalse(c.may_repeat("GET", {}, c.Failed("404")))


class Step2Backoff(unittest.TestCase):
    def run_it(self, script, clock, method="GET", headers=None,
               **options):
        options.setdefault("rand", lambda: 1.0)
        return c.retrying(
            lambda timeout: c.check(*script(
                "", method, "/", {}, timeout)),
            method, headers or {}, clock=clock, sleep=clock.sleep,
            **options)

    def test_backoff_doubles_up_to_the_cap_with_full_jitter(self):
        full = [c.backoff(n, 0.1, 0.5, lambda: 1.0)
                for n in range(1, 6)]
        self.assertEqual(full, [0.1, 0.2, 0.4, 0.5, 0.5])
        self.assertEqual(c.backoff(3, 0.1, 0.5, lambda: 0.0), 0.0)
        self.assertAlmostEqual(
            c.backoff(2, 0.1, 0.5, lambda: 0.25), 0.05)

    def test_a_passing_fault_is_hidden(self):
        clock, script = Clock(), Script(503, 503, 200)
        self.assertEqual(self.run_it(script, clock), "status 200")
        self.assertEqual(clock.pauses, [0.1, 0.2])

    def test_attempts_are_limited(self):
        clock, script = Clock(), Script(503)
        failure(self, lambda: self.run_it(script, clock))
        self.assertEqual(script.count, 3)

    def test_a_4xx_is_not_tried_again(self):
        clock, script = Clock(), Script(404)
        failure(self, lambda: self.run_it(script, clock))
        self.assertEqual(script.count, 1)

    def test_an_unknown_result_of_a_post_is_not_repeated(self):
        clock, script = Clock(), Script(lost(), 200)
        failure(self, lambda: self.run_it(script, clock, "POST"))
        self.assertEqual(script.count, 1)
        script = Script(lost(), 200)
        self.run_it(script, clock, "POST",
                    {"Idempotency-Key": "k1"})
        self.assertEqual(script.count, 2)

    def test_the_deadline_covers_all_attempts(self):
        clock = Clock()
        script = Script(lost(), clock=clock, takes=0.5)
        failure(self, lambda: self.run_it(
            script, clock, deadline=0.8, timeout=0.5, attempts=10))
        self.assertEqual(script.count, 2)
        self.assertEqual(script.timeouts[0], 0.5)
        self.assertAlmostEqual(script.timeouts[1], 0.2)

    def test_no_pause_that_ends_past_the_deadline(self):
        clock = Clock()
        script = Script(503, clock=clock, takes=0.1)
        failure(self, lambda: self.run_it(
            script, clock, deadline=0.15))
        self.assertEqual((script.count, clock.pauses), (1, []))


class Step3Budget(unittest.TestCase):
    def test_ten_requests_earn_one_retry(self):
        budget = c.RetryBudget(percent=10)
        for _ in range(9):
            budget.deposit()
        self.assertFalse(budget.withdraw())
        budget.deposit()
        self.assertTrue(budget.withdraw())
        self.assertFalse(budget.withdraw())

    def test_savings_are_limited(self):
        budget = c.RetryBudget(percent=10, most=2)
        for _ in range(1000):
            budget.deposit()
        got = [budget.withdraw() for _ in range(3)]
        self.assertEqual(got, [True, True, False])

    def test_an_outage_adds_about_a_tenth(self):
        clock, budget = Clock(), c.RetryBudget(percent=10)
        script = Script(503)
        for _ in range(100):
            failure(self, lambda: c.retrying(
                lambda t: c.check(*script("", "GET", "/", {}, t)),
                "GET", {}, budget=budget, clock=clock,
                sleep=clock.sleep, rand=lambda: 0.5))
        self.assertEqual(script.count, 110)


class Step4Breaker(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        self.breaker = c.CircuitBreaker(clock=self.clock)

    def good(self, times=1):
        for _ in range(times):
            self.breaker.call(lambda: "ok")

    def bad(self, times=1):
        for _ in range(times):
            with self.assertRaises(c.Failed):
                self.breaker.call(fail(lost()))

    def refused(self):
        with self.assertRaises(c.Refused):
            self.breaker.call(lambda: "ok")

    def test_it_needs_the_minimum_number_of_calls(self):
        self.bad(4)
        self.assertEqual(self.breaker.state, "closed")
        self.bad()
        self.assertEqual(self.breaker.state, "open")
        self.refused()

    def test_it_opens_at_exactly_the_threshold(self):
        self.good(6)
        self.bad(4)
        self.assertEqual(self.breaker.state, "closed")
        self.bad()      # the window of 10 now holds 5 and 5
        self.assertEqual(self.breaker.state, "open")

    def test_the_callers_mistakes_do_not_open_it(self):
        for _ in range(20):
            with self.assertRaises(c.Failed):
                self.breaker.call(fail(c.Failed("status 404")))
        self.assertEqual(self.breaker.state, "closed")

    def test_after_the_wait_three_trials_close_it(self):
        self.bad(5)
        self.clock.now += 4.9
        self.refused()
        self.clock.now += 0.1
        self.good()
        self.assertEqual(self.breaker.state, "half-open")
        self.good(2)
        self.assertEqual(self.breaker.state, "closed")
        self.bad(4)     # a new window: the old failures are gone
        self.assertEqual(self.breaker.state, "closed")

    def test_one_failed_trial_starts_the_wait_again(self):
        self.bad(5)
        self.clock.now += 5
        self.bad()
        self.assertEqual(self.breaker.state, "open")
        self.clock.now += 4.9
        self.refused()

    def test_a_trial_that_proves_nothing_gives_its_place_back(self):
        self.bad(5)
        self.clock.now += 5
        for error in (ValueError("a bug"), c.Failed("status 404")):
            for _ in range(5):
                with self.assertRaises(type(error)):
                    self.breaker.call(fail(error))
        self.good(3)
        self.assertEqual(self.breaker.state, "closed")

    def test_a_late_result_is_not_a_trial_result(self):
        old = self.breaker.admit()
        self.bad(5)
        self.clock.now += 5
        trial = self.breaker.admit()
        self.breaker.record(old, False)
        self.assertEqual(self.breaker.state, "half-open")
        self.breaker.record(trial, True)
        self.assertEqual(self.breaker.passed, 1)

    def test_many_threads_get_only_three_trials(self):
        def slow_clock():
            time.sleep(0.005)   # widens the gap a lock must cover
            return self.clock.now

        self.breaker.clock = slow_clock
        self.bad(5)
        self.clock.now += 5
        start = threading.Barrier(20)
        release = threading.Event()
        lock = threading.Lock()
        inside, turned_away = [], []

        def trial():
            with lock:
                inside.append(1)
            release.wait(5)

        def caller():
            start.wait()
            try:
                self.breaker.call(trial)
            except c.Refused:
                with lock:
                    turned_away.append(1)

        threads = [threading.Thread(target=caller)
                   for _ in range(20)]
        for t in threads:
            t.start()
        end = time.monotonic() + 3
        while (len(inside) + len(turned_away) < 20
               and time.monotonic() < end):
            time.sleep(0.01)
        release.set()
        for t in threads:
            t.join()
        self.assertEqual((len(inside), len(turned_away)), (3, 17))


class Step5Together(unittest.TestCase):
    def client(self, script, **options):
        clock = Clock()
        breaker = c.CircuitBreaker(clock=clock)
        client = c.Client(
            "", breaker=breaker, send=script, clock=clock,
            sleep=clock.sleep, rand=lambda: 0.5, **options)
        return client, breaker, clock

    def test_every_attempt_is_counted_by_the_breaker(self):
        script = Script(503)
        client, breaker, _ = self.client(script)
        client.call("GET", "/", fallback="spare")
        self.assertEqual(len(breaker.results), 3)

    def test_a_refusal_is_not_retried_or_counted(self):
        script = Script(503)
        client, breaker, clock = self.client(script, attempts=10)
        self.assertEqual(
            client.call("GET", "/", fallback="spare"), "spare")
        # Five calls opened it. The sixth attempt was refused, and
        # nothing was tried after that.
        self.assertEqual((script.count, len(clock.pauses)), (5, 5))
        before = breaker.opened
        clock.now += 1
        self.assertEqual(
            client.call("GET", "/", fallback="spare"), "spare")
        self.assertEqual((script.count, len(clock.pauses)), (5, 5))
        self.assertEqual(breaker.opened, before)

    def test_no_fallback_for_the_callers_mistake(self):
        client, _, _ = self.client(Script(404))
        failure(self, lambda: client.call(
            "GET", "/", fallback="spare"))

    def test_without_a_fallback_the_error_reaches_the_caller(self):
        script = Script(lost())
        client, _, _ = self.client(script)
        error = failure(
            self, lambda: client.call("POST", "/charge"))
        self.assertTrue(error.unknown)
        self.assertEqual(script.count, 1)

    def test_a_working_call_returns_the_live_answer(self):
        client, _, _ = self.client(Script(503, 200))
        self.assertEqual(
            client.call("GET", "/", fallback="spare"), "status 200")


if __name__ == "__main__":
    unittest.main()
