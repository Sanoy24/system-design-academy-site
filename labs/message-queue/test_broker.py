"""Tests for the lab, grouped by step.

python test_broker.py                 all steps, your broker.py
python test_broker.py Step1Queue      one step
python test_broker.py --solution      test the solution instead
"""
import importlib.util
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).parent
FILE = HERE / "broker.py"
if "--solution" in sys.argv:
    sys.argv.remove("--solution")
    FILE = HERE / "solution" / "broker.py"
spec = importlib.util.spec_from_file_location("broker", FILE)
broker_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(broker_module)

# A second process: publishes, says so, and waits to be killed.
CHILD = """
import importlib.util, sys
spec = importlib.util.spec_from_file_location("broker", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
broker = module.Broker(sys.argv[2])
broker.publish("jobs", "paid order 7")
print("confirmed", flush=True)
sys.stdin.read()
"""


class Inbox:
    """A consumer that only writes down what it is given."""

    def __init__(self, broker, queue="jobs", **options):
        self.broker = broker
        self.got = []               # (tag, body, redelivered)
        self.consumer = broker.consume(queue, self.deliver, **options)

    def deliver(self, tag, body, redelivered):
        self.got.append((tag, body, redelivered))

    def bodies(self):
        return [body for _, body, _ in self.got]

    def flags(self):
        return [(body, again) for _, body, again in self.got]

    def ack(self, body):
        tags = [t for t, b, _ in self.got if b == body]
        assert tags, f"never got {body!r}, only {self.got}"
        return self.broker.ack(self.consumer, tags[-1])

    def close(self):
        self.broker.cancel(self.consumer)


class Case(unittest.TestCase):
    def setUp(self):
        self.broker = self.make()

    def make(self, path=None):
        broker = broker_module.Broker(path)
        self.addCleanup(broker.close)
        return broker

    def publish(self, *bodies, queue="jobs"):
        for body in bodies:
            self.broker.publish(queue, body)

    def counts(self, queue="jobs"):
        c = self.broker.counts(queue)
        return c["ready"], c["unacked"]


class Step1Queue(Case):
    def test_messages_wait_and_come_out_oldest_first(self):
        self.publish("a", "b", "c")
        self.assertEqual(self.broker.counts("jobs")["ready"], 3)
        one = Inbox(self.broker)
        self.assertEqual(one.bodies(), ["a", "b", "c"])

    def test_each_message_goes_to_one_consumer_in_turn(self):
        one, two = Inbox(self.broker), Inbox(self.broker)
        self.publish("a", "b", "c", "d")
        self.assertEqual(one.bodies(), ["a", "c"])
        self.assertEqual(two.bodies(), ["b", "d"])
        self.assertEqual(self.broker.counts("jobs")["ready"], 0)

    def test_queues_are_separate(self):
        self.publish("a", queue="mail")
        self.publish("b")
        self.assertEqual(Inbox(self.broker).bodies(), ["b"])
        self.assertEqual(Inbox(self.broker, "mail").bodies(), ["a"])


class Step2Acks(Case):
    def test_delivered_is_unacked_until_the_ack(self):
        self.publish("a", "b")
        one = Inbox(self.broker)
        self.assertEqual(self.counts(), (0, 2))
        self.assertTrue(one.ack("a"))
        self.assertEqual(self.counts(), (0, 1))

    def test_a_second_ack_is_refused(self):
        self.publish("a")
        one = Inbox(self.broker)
        self.assertTrue(one.ack("a"))
        self.assertFalse(one.ack("a"))

    def test_an_unknown_tag_is_refused(self):
        self.publish("a")
        one = Inbox(self.broker)
        self.assertFalse(self.broker.ack(one.consumer, 999))
        self.assertEqual(self.counts(), (0, 1))

    def test_another_consumers_tag_is_refused(self):
        one = Inbox(self.broker)
        other = Inbox(self.broker, "mail")
        self.publish("a")
        tag = one.got[0][0]
        self.assertFalse(self.broker.ack(other.consumer, tag))
        self.assertEqual(self.counts(), (0, 1))

    def test_auto_ack_keeps_nothing(self):
        self.publish("a")
        one = Inbox(self.broker, auto_ack=True)
        self.assertEqual(self.counts(), (0, 0))
        self.assertFalse(one.ack("a"))


class Step3ClosedConsumer(Case):
    def test_unacked_messages_go_to_another_consumer(self):
        one, two = Inbox(self.broker), Inbox(self.broker)
        self.publish("a", "b")
        one.close()
        self.assertEqual(two.flags(), [("b", False), ("a", True)])
        self.assertEqual(self.counts(), (0, 2))

    def test_they_wait_if_no_one_else_is_there(self):
        self.publish("a", "b")
        one = Inbox(self.broker)
        one.ack("a")
        one.close()
        self.assertEqual(self.counts(), (1, 0))
        self.assertEqual(Inbox(self.broker).flags(), [("b", True)])

    def test_they_go_back_in_their_old_order(self):
        one, two = Inbox(self.broker), Inbox(self.broker)
        self.publish("a", "b", "c", "d")
        one.close()                 # two now holds b, d, a, c
        two.close()
        three = Inbox(self.broker)
        self.assertEqual(three.bodies(), ["a", "b", "c", "d"])

    def test_a_closed_consumer_cannot_ack(self):
        self.publish("a")
        one = Inbox(self.broker)
        one.close()
        one.close()                 # twice is harmless
        self.assertFalse(one.ack("a"))
        self.assertEqual(self.counts(), (1, 0))


class Step4Prefetch(Case):
    def test_never_more_than_the_limit(self):
        self.publish("a", "b", "c", "d", "e")
        one = Inbox(self.broker, prefetch=2)
        self.assertEqual(one.bodies(), ["a", "b"])
        self.assertEqual(self.counts(), (3, 2))

    def test_each_ack_makes_room_for_one(self):
        one = Inbox(self.broker, prefetch=2)
        self.publish("a", "b", "c", "d")
        self.assertTrue(one.ack("b"))
        self.assertEqual(one.bodies(), ["a", "b", "c"])
        self.assertEqual(self.counts(), (1, 2))

    def test_a_full_consumer_is_skipped(self):
        slow = Inbox(self.broker, prefetch=1)
        fast = Inbox(self.broker, prefetch=1)
        self.publish("a", "b", "c", "d")
        fast.ack("b")
        fast.ack("c")
        self.assertEqual(slow.bodies(), ["a"])
        self.assertEqual(fast.bodies(), ["b", "c", "d"])

    def test_returned_messages_go_ahead_of_newer_ones(self):
        self.publish("a", "b", "c", "d")
        one = Inbox(self.broker, prefetch=2)
        one.close()
        two = Inbox(self.broker)
        self.assertEqual(two.flags(), [("a", True), ("b", True),
                                       ("c", False), ("d", False)])


class Step5Durability(Case):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = os.path.join(folder.name, "broker.log")
        super().setUp()

    def make(self, path=None):
        return super().make(path or self.path)

    def restart(self):
        self.broker.close()
        self.broker = self.make()

    def test_messages_are_there_after_a_restart(self):
        self.publish("a", "b")
        self.publish("c", queue="mail")
        self.restart()
        self.assertEqual(Inbox(self.broker).bodies(), ["a", "b"])
        self.assertEqual(Inbox(self.broker, "mail").bodies(), ["c"])

    def test_acked_stay_gone_and_unacked_come_back(self):
        self.publish("a", "b", "c")
        Inbox(self.broker).ack("b")
        self.restart()
        self.publish("d")
        self.restart()
        self.assertEqual(Inbox(self.broker).flags(),
                         [("a", True), ("c", True), ("d", True)])

    def test_auto_acked_messages_stay_gone(self):
        self.publish("a")
        Inbox(self.broker, auto_ack=True)
        self.publish("b", queue="mail")
        self.restart()
        self.assertEqual(Inbox(self.broker).bodies(), [])
        self.assertEqual(Inbox(self.broker, "mail").bodies(), ["b"])

    def test_on_disk_before_the_confirm(self):
        synced = []

        def spy(fd):
            synced.append(Path(self.path).read_bytes())
        with mock.patch("os.fsync", spy):
            self.broker.publish("jobs", "keep me")
        self.assertTrue(synced, "publish returned without fsync")
        self.assertIn(b"keep me", synced[-1],
                      "fsync ran before the message left Python")

    def test_a_half_written_last_line_is_dropped(self):
        self.publish("a")
        self.broker.close()
        with open(self.path, "ab") as log:
            log.write(b'{"op": "publish", "queues": ["jo')
        self.broker = self.make()
        self.publish("b")
        self.restart()
        self.assertEqual(Inbox(self.broker).bodies(), ["a", "b"])

    def test_a_killed_process_loses_no_confirmed_message(self):
        self.broker.close()
        child = subprocess.Popen(
            [sys.executable, "-B", "-c", CHILD, str(FILE), self.path],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        try:
            self.assertEqual(child.stdout.readline(), "confirmed\n")
        finally:
            child.kill()            # SIGKILL, or TerminateProcess
            child.wait()
            child.stdin.close()
            child.stdout.close()
        self.broker = self.make()
        self.assertEqual(Inbox(self.broker).bodies(),
                         ["paid order 7"])


class Step6Fanout(Case):
    def test_each_bound_queue_gets_a_copy(self):
        self.broker.bind("news", "mail")
        self.broker.bind("news", "audit")
        self.broker.bind("news", "audit")       # twice is once
        names = self.broker.publish_fanout("news", "sale")
        self.assertEqual(sorted(names), ["audit", "mail"])
        mail = Inbox(self.broker, "mail")
        audit = Inbox(self.broker, "audit")
        self.assertEqual(mail.bodies(), ["sale"])
        self.assertEqual(audit.bodies(), ["sale"])
        self.assertTrue(mail.ack("sale"))
        self.assertEqual(self.counts("audit"), (0, 1))

    def test_with_no_bound_queue_the_message_is_dropped(self):
        self.assertEqual(self.broker.publish_fanout("news", "a"), [])
        self.broker.bind("news", "mail")
        self.broker.publish_fanout("news", "b")
        self.assertEqual(Inbox(self.broker, "mail").bodies(), ["b"])

    def test_bindings_and_copies_survive_a_restart(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        path = os.path.join(folder.name, "broker.log")
        self.broker = self.make(path)
        self.broker.bind("news", "mail")
        self.broker.bind("news", "audit")
        self.broker.publish_fanout("news", "a")
        Inbox(self.broker, "mail").ack("a")
        self.broker.close()
        self.broker = self.make(path)
        self.broker.publish_fanout("news", "b")
        self.assertEqual(Inbox(self.broker, "mail").bodies(), ["b"])
        self.assertEqual(Inbox(self.broker, "audit").bodies(),
                         ["a", "b"])


if __name__ == "__main__":
    unittest.main()
