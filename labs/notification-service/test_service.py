"""Tests for the lab, grouped by step.

python test_service.py                   all steps, your service.py
python test_service.py Step1AcceptOnce   one step
python test_service.py --solution        test the solution instead
"""
import http.client
import importlib.util
import json
import sqlite3
import sys
import tempfile
import threading
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import base  # noqa: E402

FILE = HERE / "service.py"
if "--solution" in sys.argv:
    sys.argv.remove("--solution")
    FILE = HERE / "solution" / "service.py"
spec = importlib.util.spec_from_file_location("service", FILE)
service = importlib.util.module_from_spec(spec)
spec.loader.exec_module(service)

PATIENCE = 4    # seconds a test with threads waits before it fails


class Clock:
    """Time that moves only when a test moves it."""

    def __init__(self):
        self.now = 1_800_000_000.0

    def __call__(self):
        return self.now

    def pass_time(self, seconds):
        self.now += seconds


class Crash(Exception):
    """The worker process dies here."""


class Provider:
    """Stands in for the gateway and the three companies.

    answers[channel] is a list of what to do next: a status, a
    (status, retry_after) pair, "lost" (sent, no answer),
    "die before" or "die after". An empty list means 200.
    """

    def __init__(self):
        self.answers = {name: [] for name in base.PROVIDERS}
        self.calls = []         # (channel, key) of each call
        self.received = []      # (channel, key) that reached a user

    def send(self, channel, message, key):
        self.calls.append((channel, key))
        todo = self.answers[channel]
        what = todo.pop(0) if todo else 200
        if what == "die before":
            raise Crash()
        if what in (200, "lost", "die after"):
            self.received.append((channel, key))
        if what == "die after":
            raise Crash()
        if what == "lost":
            return base.Answer(None)
        if isinstance(what, tuple):
            return base.Answer(*what)
        return base.Answer(what)


class Hanging:
    """A gateway where some calls do not return until released."""

    def __init__(self, hangs):
        self.hangs = hangs              # hangs(channel, message)
        self.release = threading.Event()
        self.changed = threading.Condition()
        self.waiting = []               # channels of hanging calls
        self.done = []                  # (channel, text) answered

    def send(self, channel, message, key):
        if self.hangs(channel, message) and not self.release.is_set():
            with self.changed:
                self.waiting.append(channel)
                self.changed.notify_all()
            self.release.wait(30)
        with self.changed:
            self.done.append((channel, message["text"]))
            self.changed.notify_all()
        return base.Answer(200)

    def wait_for(self, condition):
        with self.changed:
            return self.changed.wait_for(condition, PATIENCE)


class Case(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "notifications.db"
        self.clock = Clock()
        self.provider = Provider()
        self.keys = 0

    def service(self, gateway=None, **options):
        options.setdefault("rng", lambda: 0.5)
        return service.Service(
            self.path, gateway or self.provider,
            clock=self.clock, **options)

    def accept(self, svc, kind, user="ann", key=None, **data):
        self.keys += 1
        return svc.accept(key or f"key-{self.keys}", {
            "user_id": user, "kind": kind, "data": data})

    def state(self, svc, note, channel):
        for row in svc.status(note)["deliveries"]:
            if row["channel"] == channel:
                return row["state"]

    def work(self, svc, channel):
        return svc.work_once(channel, base.LANES)

    def drain(self, svc):
        """Works until nothing is due now."""
        for _ in range(500):
            if not any([self.work(svc, name)
                        for name in base.PROVIDERS]):
                return
        self.fail("the queue never emptied: a retry without a wait?")

    def rows(self, sql):
        db = sqlite3.connect(self.path)
        try:
            return db.execute(sql).fetchall()
        finally:
            db.close()

    def script(self, sql):
        db = sqlite3.connect(self.path)
        try:
            db.executescript(sql)
        finally:
            db.close()

    def break_inserts(self, table):
        """Every insert into this table now fails."""
        self.script(
            f"CREATE TRIGGER broken BEFORE INSERT ON {table} "
            "BEGIN SELECT RAISE(ABORT, 'disk broke'); END")

    def run_workers(self, svc, gateway):
        runner = base.Runner(svc, idle=0.01)
        runner.start()
        # Cleanups run last in, first out: release, then stop.
        self.addCleanup(runner.stop)
        self.addCleanup(gateway.release.set)

    def serve(self, svc):
        server = base.Server(0, svc)
        threading.Thread(
            target=server.serve_forever, daemon=True,
            kwargs={"poll_interval": 0.02}).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.port = server.server_port

    def call(self, method, path, data=None, headers=None):
        conn = http.client.HTTPConnection(
            "127.0.0.1", self.port, timeout=10)
        try:
            if data is not None and not isinstance(data, bytes):
                data = json.dumps(data)
            conn.request(method, path, data, headers or {})
            reply = conn.getresponse()
            text = reply.read()
            return reply.status, json.loads(text) if text else None
        finally:
            conn.close()


class Step1AcceptOnce(Case):
    def test_the_same_request_twice_is_one_notification(self):
        svc = self.service()
        first = self.accept(svc, "order_shipped", key="a", order="7")
        again = self.accept(svc, "order_shipped", key="a", order="7")
        self.assertEqual(first, again)
        self.assertEqual(
            self.rows("SELECT channel FROM deliveries ORDER BY 1"),
            [("email",), ("push",)])

    def test_the_same_key_with_another_body_is_refused(self):
        svc = self.service()
        self.accept(svc, "order_shipped", key="a", order="7")
        with self.assertRaises(base.Refused):
            self.accept(svc, "order_shipped", key="a", order="8")
        self.assertEqual(
            self.rows("SELECT count(*) FROM notifications"), [(1,)])

    def test_a_request_without_a_key_is_refused(self):
        svc = self.service()
        with self.assertRaises(base.BadRequest):
            svc.accept(None, {"user_id": "ann", "kind": "offer"})

    def test_the_key_survives_a_restart(self):
        first = self.accept(self.service(), "offer", key="a")
        again = self.accept(self.service(), "offer", key="a")
        self.assertEqual(first, again)

    def test_a_failure_between_deliveries_leaves_nothing(self):
        svc = self.service()
        self.break_inserts("deliveries")
        with self.assertRaises(sqlite3.DatabaseError):
            self.accept(svc, "offer", key="a")
        self.assertEqual(
            self.rows("SELECT count(*) FROM notifications"), [(0,)])
        self.script("DROP TRIGGER broken")
        self.accept(svc, "offer", key="a")      # the retry works

    def test_a_failure_while_saving_the_key_leaves_nothing(self):
        svc = self.service()
        self.break_inserts("request_keys")
        with self.assertRaises(sqlite3.DatabaseError):
            self.accept(svc, "offer", key="a")
        self.assertEqual(
            self.rows("SELECT (SELECT count(*) FROM notifications),"
                      " (SELECT count(*) FROM deliveries)"),
            [(0, 0)])

    def test_ten_requests_at_once_with_one_key(self):
        svc = self.service()
        together = threading.Barrier(10)
        ids = []

        def send():
            together.wait()
            ids.append(self.accept(svc, "offer", key="a"))
        threads = [threading.Thread(target=send) for _ in range(10)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual((len(ids), len(set(ids))), (10, 1))

    def test_the_api_answers_202_and_422(self):
        self.serve(self.service())
        body = {"user_id": "ann", "kind": "offer", "data": {}}
        key = {"Idempotency-Key": "a"}
        path = "/v1/notifications"
        status, first = self.call("POST", path, body, key)
        self.assertEqual((status, first["status"]),
                         (202, "accepted"))
        self.assertEqual(self.call("POST", path, body, key),
                         (202, first))
        body["user_id"] = "bob"
        self.assertEqual(
            self.call("POST", path, body, key)[0], 422)
        self.assertEqual(self.call("POST", path, body)[0], 400)


class Step2BeforeSending(Case):
    def test_turned_off_while_waiting_is_not_sent(self):
        svc = self.service()
        note = self.accept(svc, "offer")
        svc.set_preferences("ann", {"offer": {"email": False}})
        self.drain(svc)
        self.assertEqual(self.state(svc, note, "email"),
                         "suppressed")
        self.assertEqual(self.state(svc, note, "push"), "sent")
        self.assertNotIn(
            "email", [call[0] for call in self.provider.calls])

    def test_turned_off_before_arrival_is_suppressed_at_once(self):
        svc = self.service()
        svc.set_preferences("ann", {"offer": {"email": False}})
        note = self.accept(svc, "offer")
        self.assertEqual(self.state(svc, note, "email"),
                         "suppressed")

    def test_a_login_code_cannot_be_turned_off(self):
        svc = self.service()
        with self.assertRaises(base.Refused):
            svc.set_preferences("ann", {
                "offer": {"email": False},
                "login_code": {"sms": False}})
        # Nothing of a refused request is stored.
        self.assertEqual(
            self.rows("SELECT count(*) FROM preferences"), [(0,)])

    def test_a_login_code_is_not_sent_after_60_seconds(self):
        svc = self.service()
        early = self.accept(svc, "login_code", user="ann")
        late = self.accept(svc, "login_code", user="bob")
        self.clock.pass_time(59)
        self.work(svc, "sms")
        self.clock.pass_time(1)
        self.work(svc, "sms")
        self.assertEqual(self.state(svc, early, "sms"), "sent")
        self.assertEqual(self.state(svc, late, "sms"), "expired")
        self.assertEqual(len(self.provider.calls), 1)


class Step3Lanes(Case):
    def test_a_login_code_overtakes_a_campaign(self):
        svc = self.service()
        for number in range(20):
            self.accept(svc, "offer", user=f"u{number}")
        self.clock.pass_time(5)
        note = self.accept(svc, "login_code")
        self.work(svc, "sms")
        self.assertEqual(self.state(svc, note, "sms"), "sent")

    def test_normal_goes_before_bulk(self):
        svc = self.service()
        self.accept(svc, "offer", user="bob")
        self.clock.pass_time(5)
        note = self.accept(svc, "order_shipped")
        self.work(svc, "push")
        self.assertEqual(self.state(svc, note, "push"), "sent")

    def test_urgent_goes_when_every_bulk_worker_is_busy(self):
        gateway = Hanging(
            lambda channel, message: "offer" in message["text"])
        svc = self.service(gateway)
        for number in range(30):
            self.accept(svc, "offer", user=f"u{number}")
        busy = sum(base.BULK in lanes for _, lanes in svc.plan())
        self.assertGreater(busy, 0, "no worker takes bulk")
        self.run_workers(svc, gateway)
        self.assertTrue(gateway.wait_for(
            lambda: len(gateway.waiting) == busy))
        self.accept(svc, "login_code", code="4242")
        self.assertTrue(gateway.wait_for(
            lambda: any("4242" in text for _, text in gateway.done)),
            "the login code waited behind the campaign")


class Step4Retries(Case):
    def calls_after(self, svc, seconds, channel="sms"):
        """Passes time, works once, returns the number of calls."""
        self.clock.pass_time(seconds)
        self.work(svc, channel)
        return len(self.provider.calls)

    def test_each_retry_waits_twice_as_long(self):
        self.provider.answers["sms"] = [503, 503, 503]
        svc = self.service()
        note = self.accept(svc, "login_code")
        self.assertEqual(self.calls_after(svc, 0), 1)
        self.assertEqual(self.calls_after(svc, 0.9), 1)
        self.assertEqual(self.calls_after(svc, 0.1), 2)   # after 1
        self.assertEqual(self.calls_after(svc, 1.9), 2)
        self.assertEqual(self.calls_after(svc, 0.1), 3)   # after 2
        self.assertEqual(self.calls_after(svc, 3.9), 3)
        self.assertEqual(self.calls_after(svc, 0.1), 4)   # after 4
        self.assertEqual(self.state(svc, note, "sms"), "sent")

    def test_the_wait_is_random_below_the_limit(self):
        self.provider.answers["sms"] = [503]
        svc = self.service(rng=lambda: 0.25)
        self.accept(svc, "login_code")
        self.calls_after(svc, 0)
        self.assertEqual(self.calls_after(svc, 0.4), 1)
        self.assertEqual(self.calls_after(svc, 0.1), 2)

    def test_the_wait_has_a_cap(self):
        self.provider.answers["push"] = [503]
        svc = self.service(rng=lambda: 0.999)
        self.accept(svc, "order_shipped")
        self.script("UPDATE deliveries SET attempts = 40")
        self.calls_after(svc, 0, "push")
        self.assertEqual(self.calls_after(svc, 200, "push"), 1)
        self.assertEqual(self.calls_after(svc, 100, "push"), 2)

    def test_retry_after_is_obeyed(self):
        self.provider.answers["sms"] = [(429, 20.0)]
        svc = self.service()
        self.accept(svc, "login_code")
        self.calls_after(svc, 0)
        self.assertEqual(self.calls_after(svc, 19), 1)
        self.assertEqual(self.calls_after(svc, 1), 2)

    def test_no_retry_is_planned_past_the_end_time(self):
        self.provider.answers["sms"] = [(429, 100.0)]
        svc = self.service()
        note = self.accept(svc, "login_code")
        self.calls_after(svc, 0)
        self.assertEqual(self.state(svc, note, "sms"), "expired")

    def test_a_permanent_error_is_not_retried(self):
        self.provider.answers["sms"] = [400]
        svc = self.service()
        note = self.accept(svc, "login_code")
        self.calls_after(svc, 0)
        self.assertEqual(self.state(svc, note, "sms"), "failed")
        self.assertEqual(self.calls_after(svc, 30), 1)

    def test_a_gone_address_is_not_used_again(self):
        self.provider.answers["email"] = [410]
        svc = self.service()
        first = self.accept(svc, "order_shipped")
        self.drain(svc)
        later = self.accept(svc, "order_shipped")
        self.drain(svc)
        self.assertEqual(self.state(svc, first, "email"), "failed")
        self.assertEqual(self.state(svc, later, "email"),
                         "suppressed")
        self.assertEqual(self.state(svc, later, "push"), "sent")

    def test_the_result_and_the_dead_address_are_one_write(self):
        self.provider.answers["sms"] = [410]
        svc = self.service()
        note = self.accept(svc, "login_code")
        self.break_inserts("dead_addresses")
        with self.assertRaises(sqlite3.DatabaseError):
            self.work(svc, "sms")
        self.assertEqual(self.state(svc, note, "sms"), "sending")


class Step5Providers(Case):
    def fail_email(self, svc, times=5, what=503):
        """Five emails that fail, and five more that wait."""
        self.provider.answers["email"] = [what] * times
        for number in range(10):
            self.accept(svc, "order_shipped", user=f"u{number}")
        for _ in range(times):
            self.work(svc, "email")

    def emails(self):
        return sum(c[0] == "email" for c in self.provider.calls)

    def test_five_failures_in_a_row_open_the_breaker(self):
        svc = self.service()
        self.fail_email(svc)
        self.assertFalse(self.work(svc, "email"))
        self.assertEqual(self.emails(), 5)
        # A blocked delivery is left alone: no attempt is used.
        self.assertEqual(
            self.rows("SELECT count(*) FROM deliveries WHERE "
                      "channel = 'email' AND attempts = 0"), [(5,)])

    def test_missing_answers_count_as_failures(self):
        svc = self.service()
        self.fail_email(svc, what="lost")
        self.work(svc, "email")
        self.assertEqual(self.emails(), 5)

    def test_after_ten_seconds_one_call_is_tried(self):
        svc = self.service()
        self.fail_email(svc)
        self.provider.answers["email"] = [503]
        self.clock.pass_time(10)
        self.work(svc, "email")
        self.work(svc, "email")
        self.assertEqual(self.emails(), 6)  # open again

    def test_a_good_trial_closes_the_breaker(self):
        svc = self.service()
        self.fail_email(svc)
        self.clock.pass_time(10)
        for _ in range(4):
            self.work(svc, "email")
        self.assertEqual(self.emails(), 9)

    def test_one_breaker_does_not_stop_another_provider(self):
        svc = self.service()
        self.fail_email(svc)
        self.assertFalse(self.work(svc, "email"))
        self.assertTrue(self.work(svc, "push"))

    def test_rate_limiting_does_not_open_the_breaker(self):
        svc = self.service()
        self.fail_email(svc, what=429)
        self.assertTrue(self.work(svc, "email"))

    def test_an_idle_moment_does_not_use_up_the_trial(self):
        svc = self.service()
        self.provider.answers["sms"] = [(503, 30.0)] * 5
        for number in range(5):
            self.accept(svc, "login_code", user=f"u{number}")
        for _ in range(5):
            self.work(svc, "sms")
        self.clock.pass_time(10)
        self.assertFalse(self.work(svc, "sms"))     # nothing due
        self.accept(svc, "login_code", user="new")
        self.assertTrue(self.work(svc, "sms"))

    def test_a_crash_during_the_trial_does_not_block_for_ever(self):
        svc = self.service()
        self.fail_email(svc)
        self.provider.answers["email"] = ["die before"]
        self.clock.pass_time(10)
        with self.assertRaises(Crash):
            self.work(svc, "email")
        self.clock.pass_time(10)
        self.assertTrue(self.work(svc, "email"))

    def test_a_late_success_does_not_close_the_breaker(self):
        breaker = service.Breaker(self.clock)
        slow = breaker.allow()          # a call that takes long
        for _ in range(base.BREAKER_FAILURES):
            breaker.record(breaker.allow(), False)
        breaker.record(slow, True)
        self.assertIsNone(breaker.allow())
        self.clock.pass_time(base.BREAKER_OPEN)
        self.assertIsNotNone(breaker.allow())   # the trial
        breaker.record(slow, True)      # not the trial's answer
        self.assertIsNone(breaker.allow())

    def test_a_hanging_email_company_delays_only_email(self):
        gateway = Hanging(lambda channel, message:
                          channel == "email")
        svc = self.service(gateway)
        for number in range(20):
            self.accept(svc, "order_shipped", user=f"u{number}")
        self.accept(svc, "login_code", code="4242")
        self.run_workers(svc, gateway)
        self.assertTrue(gateway.wait_for(
            lambda: len(gateway.done) == 21),
            "push or sms waited for email")
        self.assertLessEqual(len(gateway.waiting), base.WORKERS)


class Step6UnknownAndCrashes(Case):
    def crash(self, kind, channel, when):
        """A worker dies while it holds one delivery."""
        svc = self.service()
        note = self.accept(svc, kind)
        self.provider.answers[channel] = [when]
        with self.assertRaises(Crash):
            self.work(svc, channel)
        return self.service(), note     # a new process

    def test_another_worker_takes_over_after_30_seconds(self):
        svc, note = self.crash("order_shipped", "email",
                               "die before")
        self.clock.pass_time(29)
        self.assertFalse(self.work(svc, "email"))
        self.clock.pass_time(1)
        self.assertTrue(self.work(svc, "email"))
        self.assertEqual(self.state(svc, note, "email"), "sent")

    def test_with_provider_keys_the_same_key_is_asked_again(self):
        svc, note = self.crash("offer", "email", "die after")
        self.clock.pass_time(30)
        self.work(svc, "email")
        first, second = self.provider.calls
        self.assertEqual(first, second)
        self.assertEqual(first[1], f"{note}-email")

    def test_an_offer_without_keys_becomes_unknown(self):
        for when in ("die before", "die after"):
            with self.subTest(when=when):
                svc, note = self.crash("offer", "push", when)
                calls = len(self.provider.calls)
                self.clock.pass_time(30)
                self.work(svc, "push")
                self.assertEqual(
                    self.state(svc, note, "push"), "unknown")
                self.assertEqual(len(self.provider.calls), calls)

    def test_a_login_code_and_an_order_are_sent_again(self):
        for kind, channel in (("login_code", "sms"),
                              ("order_shipped", "push")):
            with self.subTest(kind=kind):
                svc, note = self.crash(kind, channel, "die after")
                self.clock.pass_time(30)
                self.work(svc, channel)
                self.assertEqual(
                    self.state(svc, note, channel), "sent")
                key = (channel, f"{note}-{channel}")
                self.assertEqual(
                    self.provider.received.count(key), 2)

    def test_found_too_late_after_a_crash_is_unknown(self):
        svc, note = self.crash("login_code", "sms", "die after")
        self.clock.pass_time(61)
        self.work(svc, "sms")
        self.assertEqual(self.state(svc, note, "sms"), "unknown")
        self.assertEqual(len(self.provider.calls), 1)

    def test_turned_off_after_a_crash_is_unknown(self):
        svc, note = self.crash("order_shipped", "push", "die after")
        svc.set_preferences(
            "ann", {"order_shipped": {"push": False}})
        self.clock.pass_time(30)
        self.work(svc, "push")
        self.assertEqual(self.state(svc, note, "push"), "unknown")
        self.assertEqual(len(self.provider.calls), 1)

    def test_no_answer_follows_the_rule_of_each_case(self):
        cases = [("offer", "push", "unknown"),
                 ("offer", "email", "pending"),
                 ("login_code", "sms", "pending")]
        for kind, channel, expected in cases:
            with self.subTest(kind=kind, channel=channel):
                self.provider.answers[channel] = ["lost"]
                svc = self.service()
                note = self.accept(svc, kind)
                self.work(svc, channel)
                self.assertEqual(
                    self.state(svc, note, channel), expected)

    def test_after_no_answer_the_end_is_unknown_not_expired(self):
        self.provider.answers["sms"] = ["lost", 503, 503]
        svc = self.service(rng=lambda: 0.999)
        note = self.accept(svc, "login_code")
        for seconds in (0, 3, 50):
            self.clock.pass_time(seconds)
            self.work(svc, "sms")
        self.clock.pass_time(10)
        self.work(svc, "sms")
        self.assertEqual(self.state(svc, note, "sms"), "unknown")

    def test_a_no_after_no_answer_is_unknown_not_failed(self):
        self.provider.answers["sms"] = ["lost", 400]
        svc = self.service()
        note = self.accept(svc, "login_code")
        self.work(svc, "sms")
        self.clock.pass_time(2)
        self.work(svc, "sms")
        self.assertEqual(self.state(svc, note, "sms"), "unknown")

    def test_a_worker_that_lost_its_lease_writes_nothing(self):
        svc = self.service()
        note = self.accept(svc, "order_shipped")
        old = svc.claim("email", base.LANES)
        self.clock.pass_time(31)
        new = svc.claim("email", base.LANES)
        self.assertIsNotNone(new, "no takeover after the lease")
        self.assertFalse(svc.record(old, base.Answer(400)))
        self.assertEqual(self.state(svc, note, "email"), "sending")
        self.assertTrue(svc.record(new, base.Answer(200)))
        self.assertFalse(svc.record(old, base.Answer(503)))
        self.assertEqual(self.state(svc, note, "email"), "sent")

    def test_two_workers_never_hold_the_same_delivery(self):
        svc = self.service()
        for number in range(20):
            self.accept(svc, "offer", user=f"u{number}")
        claimed = []

        def take():
            while True:
                job = svc.claim("push", base.LANES)
                if job is None:
                    return
                claimed.append(job.id)
        threads = [threading.Thread(target=take) for _ in range(6)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual((len(claimed), len(set(claimed))), (20, 20))
        self.assertEqual(
            self.rows("SELECT count(*) FROM deliveries WHERE state ="
                      " 'sending' AND lease_until IS NOT NULL"),
            [(20,)])

    def news(self, svc, channel, note, status, **more):
        """A signed callback, as the provider sends it."""
        raw = json.dumps({"ref": f"{note}-{channel}",
                          "status": status, **more}).encode()
        svc.callback(channel, raw,
                     base.sign(base.SECRETS[channel], raw))
        return self.state(svc, note, channel)

    def test_a_callback_before_the_worker_has_stored_sent(self):
        svc = self.service()
        for late_answer in (200, 503, None):
            with self.subTest(late_answer=late_answer):
                note = self.accept(svc, "order_shipped")
                job = svc.claim("email", base.LANES)
                self.assertEqual(
                    self.news(svc, "email", note, "delivered"),
                    "delivered")
                svc.record(job, base.Answer(late_answer))
                self.assertEqual(
                    self.state(svc, note, "email"), "delivered")

    def test_callbacks_repeat_and_arrive_in_any_order(self):
        svc = self.service()
        note = self.accept(svc, "order_shipped")
        self.drain(svc)
        for status in ("delivered", "delivered", "sent", "failed"):
            self.assertEqual(
                self.news(svc, "email", note, status), "delivered")

    def test_a_callback_stops_a_planned_retry(self):
        self.provider.answers["email"] = ["lost"]
        svc = self.service()
        note = self.accept(svc, "order_shipped")
        self.work(svc, "email")
        self.news(svc, "email", note, "sent")
        self.clock.pass_time(100)
        self.work(svc, "email")
        self.assertEqual(len(self.provider.calls), 1)

    def test_a_callback_settles_an_unknown_delivery(self):
        self.provider.answers["push"] = ["lost"]
        svc = self.service()
        note = self.accept(svc, "offer")
        self.work(svc, "push")
        self.assertEqual(
            self.news(svc, "push", note, "delivered"), "delivered")

    def test_a_wrong_signature_changes_nothing(self):
        svc = self.service()
        note = self.accept(svc, "order_shipped")
        raw = json.dumps({"ref": f"{note}-email",
                          "status": "delivered"}).encode()
        for wrong in ("", "0" * 64, base.sign(b"guess", raw),
                      "caf\u00e9"):
            with self.assertRaises(base.BadSignature):
                svc.callback("email", raw, wrong)
        self.assertEqual(self.state(svc, note, "email"), "pending")

    def test_a_provider_speaks_only_for_its_own_channel(self):
        svc = self.service()
        note = self.accept(svc, "order_shipped")
        raw = json.dumps({"ref": f"{note}-email",
                          "status": "delivered"}).encode()
        svc.callback("sms", raw,
                     base.sign(base.SECRETS["sms"], raw))
        self.assertEqual(self.state(svc, note, "email"), "pending")

    def test_a_bounce_and_its_dead_address_are_one_write(self):
        svc = self.service()
        note = self.accept(svc, "order_shipped")
        self.drain(svc)
        self.break_inserts("dead_addresses")
        with self.assertRaises(sqlite3.DatabaseError):
            self.news(svc, "email", note, "failed", reason="gone")
        self.assertEqual(self.state(svc, note, "email"), "sent")
        self.script("DROP TRIGGER broken")
        self.assertEqual(
            self.news(svc, "email", note, "failed", reason="gone"),
            "failed")
        later = self.accept(svc, "order_shipped")
        self.assertEqual(
            self.state(svc, later, "email"), "suppressed")

    def test_the_api_answers_204_or_401(self):
        svc = self.service()
        note = self.accept(svc, "order_shipped")
        self.serve(svc)
        raw = json.dumps({"ref": f"{note}-email",
                          "status": "delivered"}).encode()
        good = {"X-Signature":
                base.sign(base.SECRETS["email"], raw)}
        path = "/v1/callbacks/email"
        self.assertEqual(self.call("POST", path, raw)[0], 401)
        self.assertEqual(self.call("POST", path, raw, good)[0], 204)
        self.assertEqual(self.call("POST", path, raw, good)[0], 204)
        self.assertEqual(self.state(svc, note, "email"), "delivered")


if __name__ == "__main__":
    unittest.main()
