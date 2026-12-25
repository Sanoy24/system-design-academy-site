"""Tests for the lab, grouped by step.

python test_jobs.py                  all steps, your jobs.py
python test_jobs.py Step1Claim       one step
python test_jobs.py --solution       test the solution instead
"""
import importlib.util
import os
import random
import shutil
import sqlite3
import sys
import tempfile
import threading
import unittest
from pathlib import Path

import targets

HERE = Path(__file__).parent
FILE = HERE / "jobs.py"
if "--solution" in sys.argv:
    sys.argv.remove("--solution")
    FILE = HERE / "solution" / "jobs.py"
spec = importlib.util.spec_from_file_location("jobs", FILE)
jobs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(jobs)

EMAIL = {"to": "bob@example.com", "text": "hello"}


class Clock:
    """A clock that moves only when a test moves it."""

    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now

    def pass_time(self, seconds):
        self.now += seconds


class Half(random.Random):
    """A "random" source that always gives one half."""

    def random(self):
        return 0.5


class Case(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.folder)
        self.clock = Clock()
        self.mail = targets.MailService(
            os.path.join(self.folder, "mail.db"))
        self.addCleanup(self.mail.close)

    def store(self, **options):
        options.setdefault("rng", Half())
        options.setdefault("clock", self.clock)
        store = jobs.JobStore(
            os.path.join(self.folder, "jobs.db"), **options)
        self.addCleanup(store.close)
        return store

    def row(self, store, job_id):
        return store.con.execute(
            "SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()

    def points(self, store):
        return store.con.execute(
            "SELECT coalesce(sum(points), 0) FROM accounts"
        ).fetchone()[0]

    def meanwhile(self, store, word, action):
        """Just before `store` runs its first statement that starts
        with `word`, let another process try `action`. It gets half
        a second. If `store` holds the write lock, it must wait."""
        results, started = [], []

        def other():
            second = jobs.JobStore(
                os.path.join(self.folder, "jobs.db"),
                clock=self.clock, capacity=store.capacity)
            try:
                results.append(action(second))
            except Exception as error:
                results.append(error)
            finally:
                second.close()

        def trace(statement):
            if not started and statement.lstrip().startswith(word):
                started.append(threading.Thread(target=other))
                started[0].start()
                started[0].join(0.5)

        store.con.set_trace_callback(trace)

        def finish():
            store.con.set_trace_callback(None)
            self.assertTrue(started, f"no {word} statement was run")
            started[0].join()
            return results[0]
        return finish


class Step1Claim(Case):
    def test_claim_marks_the_job_and_sets_a_lease(self):
        store = self.store(lease=5)
        job_id = store.enqueue("email", EMAIL)
        job = store.claim("A")
        self.assertEqual((job.id, job.attempts), (job_id, 1))
        row = self.row(store, job_id)
        self.assertEqual(row["state"], "running")
        self.assertEqual(row["lease_until"], self.clock.now + 5)

    def test_a_claimed_job_is_not_given_out_again(self):
        store = self.store()
        store.enqueue("email", EMAIL)
        store.claim("A")
        self.assertIsNone(store.claim("B"))

    def test_two_workers_at_the_same_moment(self):
        store = self.store()
        first = store.enqueue("email", EMAIL)
        finish = self.meanwhile(store, "UPDATE",
                                lambda other: other.claim("B"))
        mine = store.claim("A")
        theirs = finish()
        self.assertNotIsInstance(theirs, Exception)
        taken = [job.id for job in (mine, theirs) if job]
        self.assertEqual(taken, [first], "both got the same job")

    def test_oldest_first_and_complete(self):
        store = self.store()
        first = store.enqueue("email", EMAIL)
        self.clock.pass_time(1)
        store.enqueue("email", EMAIL)
        job = store.claim("A")
        self.assertEqual(job.id, first)
        self.assertTrue(store.complete(job))
        self.assertEqual(self.row(store, first)["state"], "done")


class Step2Lease(Case):
    def claimed(self):
        store = self.store(lease=5)
        store.enqueue("email", EMAIL)
        return store, store.claim("A")

    def test_job_returns_when_the_lease_ends(self):
        store, old = self.claimed()
        self.clock.pass_time(4.9)
        self.assertIsNone(store.claim("B"))
        self.clock.pass_time(0.2)
        new = store.claim("B")
        self.assertEqual((new.id, new.attempts), (old.id, 2))
        self.assertNotEqual(new.token, old.token)

    def test_late_worker_cannot_finish(self):
        store, old = self.claimed()
        self.clock.pass_time(6)
        new = store.claim("B")
        self.assertFalse(store.complete(old))
        self.assertEqual(self.row(store, old.id)["state"], "running")
        self.assertTrue(store.complete(new))

    def test_late_worker_cannot_fail_it(self):
        store, old = self.claimed()
        self.clock.pass_time(6)
        new = store.claim("B")
        self.assertEqual(store.fail(old, "late", retry=False), "lost")
        self.assertTrue(store.complete(new))

    def test_nobody_finishes_a_job_twice(self):
        store, job = self.claimed()
        self.assertTrue(store.complete(job))
        self.assertFalse(store.complete(job))
        self.assertEqual(store.fail(job, "x", retry=True), "lost")
        self.assertEqual(self.row(store, job.id)["state"], "done")


class Step3Retry(Case):
    def test_backoff_doubles_up_to_the_cap(self):
        store = self.store(base=1, cap=5)
        # The source gives one half, so each wait is half the limit.
        self.assertEqual(
            [store.backoff(n) for n in (1, 2, 3, 4, 5)],
            [0.5, 1.0, 2.0, 2.5, 2.5])

    def test_jitter_comes_from_the_random_source(self):
        a = self.store(rng=random.Random(7), base=8, cap=8)
        expected = random.Random(7)
        for _ in range(3):
            self.assertAlmostEqual(a.backoff(1),
                                   8 * expected.random())

    def test_temporary_failure_waits_and_comes_back(self):
        store = self.store(base=4, cap=60)
        self.mail.set("down", "yes")
        job_id = store.enqueue("email", EMAIL)
        outcome = jobs.handle(store, self.mail, store.claim("A"))
        self.assertEqual(outcome, "retry")
        row = self.row(store, job_id)
        self.assertEqual(row["state"], "ready")
        self.assertEqual(row["run_at"], self.clock.now + 2)
        self.assertEqual(row["last_error"], "mail service is down")
        self.clock.pass_time(1.9)
        self.assertIsNone(store.claim("A"))
        self.clock.pass_time(0.2)
        self.assertEqual(store.claim("A").attempts, 2)

    def test_a_waiting_job_blocks_nothing(self):
        store = self.store()
        self.mail.set("down", "yes")
        store.enqueue("email", EMAIL)
        later = store.enqueue("points",
                              {"customer": "ann", "points": 1})
        jobs.handle(store, self.mail, store.claim("A"))
        self.assertEqual(store.claim("A").id, later)

    def test_permanent_failure_is_not_retried(self):
        store = self.store()
        self.mail.set("block " + EMAIL["to"], "yes")
        job_id = store.enqueue("email", EMAIL)
        outcome = jobs.handle(store, self.mail, store.claim("A"))
        self.assertEqual(outcome, "dead")
        self.clock.pass_time(100)
        self.assertIsNone(store.claim("A"))
        self.assertEqual(self.row(store, job_id)["attempts"], 1)

    def test_an_unforeseen_error_is_retried(self):
        store = self.store()
        store.enqueue("email", {"text": "no address"})
        outcome = jobs.handle(store, self.mail, store.claim("A"))
        self.assertEqual(outcome, "retry")


class Step4DeadLetters(Case):
    def fail_for_good(self, store):
        self.mail.set("down", "yes")
        job_id = store.enqueue("email", EMAIL)
        outcomes = []
        for _ in range(3):
            self.clock.pass_time(100)
            outcomes.append(
                jobs.handle(store, self.mail, store.claim("A")))
        self.assertEqual(outcomes, ["retry", "retry", "dead"])
        return job_id

    def test_dead_after_the_last_attempt(self):
        store = self.store(max_attempts=3)
        job_id = self.fail_for_good(store)
        row = self.row(store, job_id)
        self.assertEqual(
            (row["state"], row["attempts"], row["last_error"]),
            ("dead", 3, "mail service is down"))
        self.clock.pass_time(100)
        self.assertIsNone(store.claim("A"))

    def test_history_says_what_happened(self):
        store = self.store(max_attempts=3)
        job_id = self.fail_for_good(store)
        events = [r["event"] for r in store.con.execute(
            "SELECT event FROM history WHERE job_id = ?"
            " ORDER BY id", (job_id,))]
        self.assertEqual(
            sum("mail service is down" in e for e in events), 3)

    def test_a_job_that_kills_its_worker_is_buried(self):
        store = self.store(max_attempts=3, lease=5)
        job_id = store.enqueue("export", {})
        for attempt in (1, 2, 3):
            job = store.claim("A")      # and the worker dies
            self.assertEqual(job.attempts, attempt)
            self.clock.pass_time(6)
        self.assertIsNone(store.claim("A"))
        row = self.row(store, job_id)
        self.assertEqual(row["state"], "dead")
        self.assertIn("lease ended", row["last_error"])
        self.assertFalse(store.complete(job))

    def test_redrive_gives_fresh_attempts(self):
        store = self.store(max_attempts=3)
        job_id = self.fail_for_good(store)
        self.mail.set("down", "no")
        self.assertTrue(store.redrive(job_id))
        job = store.claim("A")
        self.assertEqual(job.attempts, 1)
        self.assertEqual(jobs.handle(store, self.mail, job), "done")
        self.assertFalse(store.redrive(job_id), "it is not dead")

    def test_redrive_does_not_revive_an_old_claim(self):
        store = self.store(max_attempts=1, lease=5)
        job_id = store.enqueue("email", EMAIL)
        old = store.claim("A")
        self.clock.pass_time(6)
        store.claim("B")                # buries the job
        store.redrive(job_id)
        new = store.claim("B")
        self.assertFalse(store.complete(old))
        self.assertTrue(store.complete(new))


class Crash(BaseException):
    """Stands for the process being killed."""


class Step5Once(Case):
    ANN = {"customer": "ann", "points": 10}

    def run_twice(self, kind, payload):
        """The first worker does the work and dies before it can say
        so. The second one runs the same job."""
        store = self.store(lease=5)
        store.enqueue(kind, payload, key="order-17")
        jobs.perform(store, self.mail, store.claim("A"))
        self.clock.pass_time(6)
        again = store.claim("B")
        self.assertEqual(jobs.handle(store, self.mail, again), "done")
        return store

    def test_points_are_added_once(self):
        store = self.run_twice("points", self.ANN)
        self.assertEqual(self.points(store), 10)

    def test_the_email_is_sent_once(self):
        self.run_twice("email", EMAIL)
        self.assertEqual(len(self.mail.sent()), 1)

    def test_the_same_request_enqueued_twice(self):
        store = self.store()
        for _ in range(2):
            store.enqueue("points", self.ANN, key="order-17")
            jobs.handle(store, self.mail, store.claim("A"))
        self.assertEqual(self.points(store), 10)

    def test_different_keys_are_different_work(self):
        store = self.store()
        for key in ("order-17", "order-18"):
            store.enqueue("points", self.ANN, key=key)
            jobs.handle(store, self.mail, store.claim("A"))
        self.assertEqual(self.points(store), 20)

    def test_killed_during_the_effect(self):
        store = self.store()

        def effect(con):
            targets.add_points(con, "ann", 10)
            raise Crash

        with self.assertRaises(Crash):
            store.apply_once("order-17", effect)
        self.assertEqual(self.points(store), 0)
        self.assertTrue(store.apply_once(
            "order-17",
            lambda con: targets.add_points(con, "ann", 10)))
        self.assertEqual(self.points(store), 10)

    def test_no_effect_without_its_key(self):
        store = self.store()

        def authorize(action, table, *rest):
            insert = action == sqlite3.SQLITE_INSERT
            if insert and table == "done_keys":
                return sqlite3.SQLITE_DENY
            return sqlite3.SQLITE_OK

        store.con.set_authorizer(authorize)
        with self.assertRaises(sqlite3.DatabaseError):
            store.apply_once(
                "order-17",
                lambda con: targets.add_points(con, "ann", 10))
        store.con.set_authorizer(None)
        self.assertEqual(self.points(store), 0,
                         "the effect was saved and its key was not")


class Step6Backpressure(Case):
    def test_a_full_queue_refuses(self):
        store = self.store(capacity=2)
        store.enqueue("email", EMAIL)
        store.enqueue("email", EMAIL)
        with self.assertRaises(jobs.QueueFull):
            store.enqueue("email", EMAIL)
        store.claim("A")                # running still counts
        with self.assertRaises(jobs.QueueFull):
            store.enqueue("email", EMAIL)

    def test_finished_and_dead_jobs_free_their_place(self):
        store = self.store(capacity=1)
        store.enqueue("email", EMAIL)
        store.complete(store.claim("A"))
        store.enqueue("email", EMAIL)
        store.fail(store.claim("A"), "bad", retry=False)
        store.enqueue("email", EMAIL)

    def test_two_producers_and_one_place(self):
        store = self.store(capacity=1)
        finish = self.meanwhile(
            store, "INSERT INTO jobs",
            lambda other: other.enqueue("email", EMAIL))
        try:
            store.enqueue("email", EMAIL)
        except jobs.QueueFull:
            pass
        theirs = finish()
        self.assertIsInstance(theirs, Exception,
                              "both producers got in")
        self.assertEqual(type(theirs).__name__, "QueueFull")

    def test_redrive_respects_the_limit(self):
        store = self.store(capacity=1)
        dead = store.enqueue("email", EMAIL)
        store.fail(store.claim("A"), "bad", retry=False)
        store.enqueue("email", EMAIL)
        with self.assertRaises(jobs.QueueFull):
            store.redrive(dead)
        self.assertEqual(self.row(store, dead)["state"], "dead")

    def test_only_so_many_jobs_run_at_once(self):
        store = self.store(max_running=2, lease=5)
        for _ in range(4):
            store.enqueue("email", EMAIL)
        first = store.claim("A")
        store.claim("B")
        self.assertIsNone(store.claim("C"))
        store.complete(first)
        self.assertIsNotNone(store.claim("C"))
        self.clock.pass_time(6)         # dead workers hold no place
        self.assertIsNotNone(store.claim("D"))

    def test_age_of_the_oldest_unfinished_job(self):
        store = self.store()
        self.assertIsNone(store.stats()["oldest_age"])
        store.enqueue("email", EMAIL)
        self.clock.pass_time(30)
        store.enqueue("email", EMAIL)
        self.clock.pass_time(5)
        job = store.claim("A")          # running is not finished
        self.assertEqual(store.stats()["oldest_age"], 35)
        store.complete(job)
        self.assertEqual(store.stats()["oldest_age"], 5)


if __name__ == "__main__":
    unittest.main()
