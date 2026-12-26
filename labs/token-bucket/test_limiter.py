"""Tests for the lab, grouped by step.

python test_limiter.py                 all steps, your limiter.py
python test_limiter.py Step1Spend      one step
python test_limiter.py --solution      test the solution instead

Time is moved by hand, so no test waits for tokens to come back.
"""
import importlib.util
import random
import sys
import threading
import time
import unittest
from pathlib import Path

HERE = Path(__file__).parent
FILE = HERE / "limiter.py"
if "--solution" in sys.argv:
    sys.argv.remove("--solution")
    FILE = HERE / "solution" / "limiter.py"
spec = importlib.util.spec_from_file_location("limiter", FILE)
limiter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(limiter)


def bucket(capacity=5, refill=1, period_ms=1000, start=0):
    clock = limiter.ManualClock(start)
    made = limiter.TokenBucket(capacity, refill, period_ms, clock)
    return made, clock


def keyed(capacity=3, refill=1, period_ms=1000, start=0):
    clock = limiter.ManualClock(start)
    made = limiter.KeyedLimiter(capacity, refill, period_ms, clock)
    return made, clock


def passed(take, times):
    """How many of `times` calls of `take` are allowed."""
    return sum(take().allowed for _ in range(times))


def together(threads, job):
    """Runs `job` in several threads at once, pausing each thread
    after every line it runs in limiter.py. A race that would be rare
    otherwise then happens nearly every time."""
    def pause(frame, event, arg):
        if frame.f_code.co_filename != limiter.__file__:
            return None
        if event == "line":
            time.sleep(0.0002)
        return pause

    results, start = [], threading.Barrier(threads)

    def run():
        start.wait()
        results.append(job())

    old = threading.gettrace()
    threading.settrace(pause)
    try:
        made = [threading.Thread(target=run) for _ in range(threads)]
        for thread in made:
            thread.start()
        for thread in made:
            thread.join(20)
    finally:
        threading.settrace(old)
    assert len(results) == threads, "a thread failed or is stuck"
    return results


def slow_reads(box, name):
    """Makes every read of one attribute slow, so that two threads
    can easily both read it before either has written it."""
    def get(self):
        value = self.__dict__["held"]
        time.sleep(0.002)
        return value

    def set_(self, value):
        self.__dict__["held"] = value

    box.__dict__["held"] = box.__dict__.pop(name)
    box.__class__ = type("Slow", (type(box),),
                         {name: property(get, set_)})


class Step1Spend(unittest.TestCase):
    def test_a_new_bucket_is_full(self):
        box, _ = bucket(capacity=5)
        self.assertEqual(passed(box.take, 8), 5)

    def test_the_answer_says_what_is_left(self):
        box, _ = bucket(capacity=5)
        self.assertEqual(box.take().remaining, 4)
        self.assertEqual(box.take(3).remaining, 1)

    def test_a_large_request_takes_more(self):
        box, _ = bucket(capacity=10)
        self.assertTrue(box.take(7).allowed)
        self.assertFalse(box.take(4).allowed)
        self.assertTrue(box.take(3).allowed)

    def test_a_refused_request_takes_nothing(self):
        box, _ = bucket(capacity=2)
        self.assertFalse(box.take(3).allowed)
        self.assertEqual(passed(box.take, 3), 2)

    def test_a_cost_must_be_a_whole_number_above_zero(self):
        box, _ = bucket()
        for wrong in (0, -5, 1.5):
            with self.assertRaises(ValueError, msg=repr(wrong)):
                box.take(wrong)


class Step2Refill(unittest.TestCase):
    def test_tokens_come_back_with_time(self):
        box, clock = bucket(capacity=5, refill=1, period_ms=1000)
        passed(box.take, 5)
        clock.advance(999)
        self.assertFalse(box.take().allowed)
        clock.advance(1)
        self.assertTrue(box.take().allowed)
        self.assertFalse(box.take().allowed)

    def test_an_idle_client_saves_no_more_than_the_capacity(self):
        box, clock = bucket(capacity=5)
        passed(box.take, 5)
        clock.advance(86_400_000)  # a day
        self.assertEqual(passed(box.take, 20), 5)

    def test_frequent_calls_lose_nothing(self):
        box, clock = bucket(capacity=5, refill=3, period_ms=1000)
        allowed = 0
        for _ in range(10_001):     # one call each millisecond
            allowed += box.take().allowed
            clock.advance(1)
        self.assertEqual(allowed, 5 + 30)

    def test_no_timer_is_needed_for_a_large_step(self):
        box, clock = bucket(capacity=1000, refill=7, period_ms=60_000)
        self.assertTrue(box.take(1000).allowed)
        clock.advance(600_000)      # ten minutes: 70 tokens
        self.assertFalse(box.take(71).allowed)
        self.assertTrue(box.take(70).allowed)


class Step3RetryAfter(unittest.TestCase):
    def test_an_allowed_request_has_no_wait(self):
        box, _ = bucket(capacity=1)
        self.assertEqual(box.take().retry_ms, 0)
        self.assertEqual(box.take().retry_ms, 1000)

    def test_the_wait_depends_on_the_cost(self):
        box, clock = bucket(capacity=5, refill=1, period_ms=1000)
        passed(box.take, 5)
        clock.advance(400)
        self.assertEqual(box.take().retry_ms, 600)
        self.assertEqual(box.take(3).retry_ms, 2600)

    def test_the_wait_is_rounded_up(self):
        box, _ = bucket(capacity=1, refill=3, period_ms=1000)
        box.take()
        self.assertEqual(box.take().retry_ms, 334)

    def test_the_wait_is_exactly_long_enough(self):
        rnd = random.Random(1)
        refused = 0
        for _ in range(300):
            capacity = rnd.randint(1, 20)
            box, clock = bucket(capacity, rnd.randint(1, 9),
                                rnd.randint(1, 5000))
            box.take(rnd.randint(1, capacity))
            clock.advance(rnd.randint(0, 300))
            cost = rnd.randint(1, capacity)
            answer = box.take(cost)
            if answer.allowed:
                continue
            refused += 1
            clock.advance(answer.retry_ms - 1)
            self.assertFalse(box.take(cost).allowed, "wait too long")
            clock.advance(1)
            self.assertTrue(box.take(cost).allowed, "wait too short")
        self.assertGreater(refused, 50)

    def test_a_cost_above_the_capacity_never_passes(self):
        box, clock = bucket(capacity=5)
        answer = box.take(6)
        self.assertEqual((answer.allowed, answer.retry_ms),
                         (False, None))
        clock.advance(1_000_000)
        self.assertIsNone(box.take(6).retry_ms)
        self.assertTrue(box.take(5).allowed)


class Step4ClockBack(unittest.TestCase):
    def test_a_clock_set_back_takes_nothing_away(self):
        box, clock = bucket(capacity=5, start=100_000)
        box.take(2)
        clock.now = 40_000
        answer = box.take()
        self.assertTrue(answer.allowed)
        self.assertEqual(answer.remaining, 2)

    def test_the_same_time_is_not_counted_twice(self):
        box, clock = bucket(capacity=5, start=100_000)
        box.take(5)
        clock.now = 90_000
        self.assertFalse(box.take().allowed)
        clock.now = 100_000         # back where it was
        self.assertFalse(box.take().allowed, "extra tokens")
        clock.now = 101_000
        self.assertEqual(passed(box.take, 3), 1)

    def test_the_wait_includes_the_catching_up(self):
        box, clock = bucket(capacity=5, start=100_000)
        box.take(5)
        clock.now = 90_000
        answer = box.take()
        self.assertEqual(answer.retry_ms, 11_000)
        clock.advance(answer.retry_ms)
        self.assertTrue(box.take().allowed)


class Step5Threads(unittest.TestCase):
    def test_many_threads_cannot_overspend(self):
        for _ in range(3):
            box, _clock = bucket(capacity=5)
            slow_reads(box, "level")
            answers = together(16, box.take)
            self.assertEqual(sum(a.allowed for a in answers), 5)

    def test_refill_is_not_added_twice(self):
        for _ in range(3):
            box, clock = bucket(capacity=10)
            box.take(10)
            clock.advance(3000)     # exactly three tokens
            slow_reads(box, "level")
            answers = together(16, box.take)
            self.assertEqual(sum(a.allowed for a in answers), 3)


class Step6Clients(unittest.TestCase):
    def test_each_client_has_its_own_bucket(self):
        box, _ = keyed(capacity=3)
        self.assertEqual(passed(lambda: box.take("ann"), 5), 3)
        self.assertEqual(passed(lambda: box.take("bob"), 5), 3)
        self.assertEqual(len(box), 2)

    def test_a_bucket_is_remembered(self):
        box, clock = keyed(capacity=3)
        box.take("ann", 3)
        clock.advance(1000)
        self.assertEqual(passed(lambda: box.take("ann"), 3), 1)

    def test_two_first_requests_make_one_bucket(self):
        real = limiter.TokenBucket.__init__

        def slow(self, *args, **kwargs):
            time.sleep(0.05)        # hold the gap open
            real(self, *args, **kwargs)

        box, _ = keyed(capacity=3)
        limiter.TokenBucket.__init__ = slow
        try:
            answers = together(10, lambda: box.take("ann"))
        finally:
            limiter.TokenBucket.__init__ = real
        self.assertEqual(sum(a.allowed for a in answers), 3)


class Step7Cleanup(unittest.TestCase):
    def test_full_buckets_go_and_others_stay(self):
        box, clock = keyed(capacity=3)
        box.take("ann", 1)
        box.take("bob", 3)
        clock.advance(1000)         # ann is full again, bob is not
        self.assertEqual(box.cleanup(), 1)
        self.assertEqual(len(box), 1)
        self.assertEqual(box.take("bob").remaining, 0)

    def test_nothing_goes_while_it_is_refilling(self):
        box, clock = keyed(capacity=3)
        box.take("ann", 3)
        clock.advance(2999)
        self.assertEqual(box.cleanup(), 0)
        clock.advance(1)
        self.assertEqual(box.cleanup(), 1)
        self.assertEqual(len(box), 0)

    def test_cleanup_never_changes_an_answer(self):
        rnd = random.Random(2)
        refused = removed = 0
        for _ in range(200):
            clean, clean_clock = keyed(start=100_000)
            plain, plain_clock = keyed(start=100_000)
            history = []
            for _ in range(60):
                # sometimes the clock is set back
                step = rnd.choice([0, 0, 200, 1000, 5000, -4000])
                clean_clock.advance(step)
                plain_clock.advance(step)
                client, cost = rnd.choice("abc"), rnd.randint(1, 3)
                if rnd.random() < 0.3:
                    removed += clean.cleanup()
                    history.append("cleanup")
                history.append((step, client, cost))
                got = clean.take(client, cost).allowed
                want = plain.take(client, cost).allowed
                self.assertEqual(got, want, history[-6:])
                refused += not got
        self.assertGreater(refused, 100)
        self.assertGreater(removed, 100)

    def test_cleanup_cannot_remove_a_bucket_in_use(self):
        real = limiter.TokenBucket.take
        inside, go = threading.Event(), threading.Event()

        def slow(self, cost=1):
            if not inside.is_set():
                inside.set()
                go.wait(5)
            return real(self, cost)

        box, _ = keyed(capacity=3)
        answers = []
        limiter.TokenBucket.take = slow
        try:
            user = threading.Thread(
                target=lambda: answers.append(box.take("ann", 3)))
            user.start()
            self.assertTrue(inside.wait(5))
            cleaner = threading.Thread(target=box.cleanup)
            cleaner.start()
            cleaner.join(0.3)       # it may have to wait
            go.set()
            user.join(5)
            cleaner.join(5)
        finally:
            limiter.TokenBucket.take = real
        self.assertTrue(answers[0].allowed)
        self.assertFalse(box.take("ann").allowed, "a second bucket")


class Step8Window(unittest.TestCase):
    def window(self, limit=5, window_ms=10_000, start=0):
        clock = limiter.ManualClock(start)
        return limiter.FixedWindow(limit, window_ms, clock), clock

    def test_the_limit_in_one_window(self):
        box, clock = self.window()
        self.assertEqual(passed(box.take, 8), 5)
        clock.advance(9999)
        answer = box.take()
        self.assertFalse(answer.allowed)
        self.assertEqual(answer.retry_ms, 1)

    def test_the_edge_belongs_to_the_new_window(self):
        box, clock = self.window()
        passed(box.take, 5)
        clock.advance(10_000)
        self.assertEqual(box.take().remaining, 4)

    def test_cost_and_never(self):
        box, _ = self.window()
        self.assertEqual(box.take(4).remaining, 1)
        self.assertFalse(box.take(2).allowed)
        self.assertEqual(box.take(1).remaining, 0)
        self.assertIsNone(box.take(6).retry_ms)
        with self.assertRaises(ValueError):
            box.take(-1)

    def test_a_clock_set_back_does_not_empty_the_count(self):
        box, clock = self.window(start=20_000)
        passed(box.take, 5)
        clock.now = 15_000
        self.assertFalse(box.take().allowed)
        clock.now = 20_000
        self.assertFalse(box.take().allowed)

    def test_twice_the_limit_passes_at_the_edge(self):
        box, clock = self.window(start=9_900)
        first = passed(box.take, 8)
        clock.advance(100)
        self.assertEqual((first, passed(box.take, 8)), (5, 5))

    def test_many_threads_cannot_overspend(self):
        for _ in range(3):
            box, _clock = self.window()
            slow_reads(box, "count")
            answers = together(16, box.take)
            self.assertEqual(sum(a.allowed for a in answers), 5)


if __name__ == "__main__":
    unittest.main()
