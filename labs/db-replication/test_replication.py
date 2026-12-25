"""Tests for the lab, grouped by step.

python test_replication.py                 all steps, your node.py
python test_replication.py Step1Shipping   one step
python test_replication.py --solution      test the solution instead
"""
import importlib.util
import socket
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
sys.dont_write_bytecode = True

import wire  # noqa: E402

FILE = HERE / "node.py"
if "--solution" in sys.argv:
    sys.argv.remove("--solution")
    FILE = HERE / "solution" / "node.py"
spec = importlib.util.spec_from_file_location("node", FILE)
node_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(node_module)
Node = node_module.Node


class Link:
    """A network path to a node that a test can cut and repair."""

    def __init__(self, target):
        self.target = wire.parse(target)
        self.up = True
        self.open = []
        self.listener = socket.create_server(("127.0.0.1", 0))
        self.address = "127.0.0.1:%d" % self.listener.getsockname()[1]
        threading.Thread(target=self.accept, daemon=True).start()

    def accept(self):
        while True:
            try:
                near, _ = self.listener.accept()
            except OSError:
                return                      # closed
            if not self.up:
                near.close()
                continue
            try:
                far = socket.create_connection(self.target, timeout=0.5)
                far.settimeout(None)
            except OSError:
                near.close()
                continue
            self.open += [near, far]
            for a, b in ((near, far), (far, near)):
                threading.Thread(target=self.copy, args=(a, b),
                                 daemon=True).start()

    def copy(self, source, sink):
        try:
            while data := source.recv(4096):
                sink.sendall(data)
        except OSError:
            pass
        for sock in (source, sink):
            self.shut(sock)

    def shut(self, sock):
        try:
            sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass

    def cut(self):
        self.up = False
        for sock in self.open:
            self.shut(sock)

    def heal(self):
        self.up = True

    def close(self):
        self.cut()
        self.listener.close()
        for sock in self.open:
            sock.close()


class Case(unittest.TestCase):
    def node(self, **options):
        node = Node(0, **options).start()
        self.addCleanup(node.stop)
        return node

    def link(self, node):
        link = Link(node.address)
        self.addCleanup(link.close)
        return link

    def send(self, node, cmd, **fields):
        return wire.call(node.address, {"cmd": cmd, **fields}, 10)

    def write(self, node, key, value):
        reply = self.send(node, "set", key=key, value=value)
        self.assertTrue(reply["ok"], reply)
        return reply

    def until(self, condition, message, timeout=3.0):
        end = time.monotonic() + timeout
        while not condition():
            if time.monotonic() > end:
                self.fail(message)
            time.sleep(0.005)

    def reaches(self, node, position):
        self.until(lambda: node.store.position >= position,
                   f"never reached position {position}, "
                   f"stopped at {node.store.position}")

    def pair(self, **options):
        """A primary and a replica, with a link between them."""
        primary = self.node(**options)
        primary.server_fetches = set()
        answer = primary.server.answer

        def watch(request):
            if request.get("cmd") == "fetch":
                primary.server_fetches.add(request.get("name"))
            return answer(request)
        primary.server.answer = watch
        link = self.link(primary)
        replica = self.node(replica_of=link.address)
        self.until(lambda: replica.address in primary.server_fetches,
                   "the replica never asked for entries")
        return primary, replica, link


class Step1Shipping(Case):
    def test_writes_reach_the_replica_in_order(self):
        primary, replica, _ = self.pair()
        for key, value in [("a", "1"), ("b", "2"), ("a", "3")]:
            self.write(primary, key, value)
        self.reaches(replica, 3)
        self.assertEqual(replica.store.entries, primary.store.entries)
        self.assertEqual(replica.store.data, {"a": "3", "b": "2"})

    def test_a_replica_refuses_writes(self):
        primary, replica, _ = self.pair()
        self.write(primary, "a", "1")
        self.reaches(replica, 1)
        reply = self.send(replica, "set", key="a", value="2")
        self.assertEqual(reply["error"], "not primary")


class Step2CatchUp(Case):
    def test_missed_writes_arrive_after_a_disconnect(self):
        primary, replica, link = self.pair()
        self.write(primary, "a", "1")
        self.reaches(replica, 1)
        link.cut()
        for number in range(2, 6):
            self.write(primary, "a", str(number))
        link.heal()
        self.reaches(replica, 5)
        self.assertEqual(replica.store.entries, primary.store.entries)

    def test_a_restarted_replica_continues_from_its_log(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        path = str(Path(folder.name) / "replica.log")
        primary = self.node()
        first = Node(0, replica_of=primary.address, log_path=path)
        first.start()
        try:
            self.write(primary, "a", "1")
            self.reaches(first, 1)
        finally:
            first.stop()
        self.write(primary, "b", "2")
        second = self.node(replica_of=primary.address, log_path=path)
        self.reaches(second, 2)
        self.assertEqual(second.store.entries, primary.store.entries)

    def test_a_replica_can_start_before_its_primary(self):
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
        replica = self.node(replica_of=f"127.0.0.1:{port}")
        time.sleep(0.7)     # long enough for a first attempt to fail
        primary = Node(port).start()
        self.addCleanup(primary.stop)
        self.write(primary, "a", "1")
        self.reaches(replica, 1)

    def test_an_entry_sent_twice_is_stored_once(self):
        primary, replica, _ = self.pair()
        self.write(primary, "a", "1")
        self.reaches(replica, 1)
        replica.receive(primary.store.entries, primary.epoch)
        self.assertEqual(replica.store.position, 1)
        gap = {"position": 3, "epoch": 1, "key": "z", "value": "9"}
        replica.receive([gap], primary.epoch)
        self.assertEqual(replica.store.position, 1, "it left a gap")


class Step3Synchronous(Case):
    def test_the_replica_has_it_when_the_write_is_confirmed(self):
        primary, replica, _ = self.pair(sync=True, sync_timeout=5)
        for number in range(1, 21):
            reply = self.write(primary, "a", str(number))
            self.assertGreaterEqual(replica.store.position,
                                    reply["position"])

    def test_without_a_replica_the_outcome_is_unknown(self):
        primary = self.node(sync=True, sync_timeout=0.2)
        reply = self.send(primary, "set", key="a", value="1")
        self.assertFalse(reply["ok"])
        self.assertEqual(reply["error"], "unknown")
        self.assertEqual(reply["position"], 1)
        # "Unknown" is not "failed": the write can still go through.
        replica = self.node(replica_of=primary.address)
        self.reaches(replica, 1)
        self.assertEqual(replica.store.data, {"a": "1"})

    def test_a_cut_link_stops_confirmations_until_healed(self):
        primary, replica, link = self.pair(sync=True, sync_timeout=0.3)
        self.write(primary, "a", "1")
        link.cut()
        reply = self.send(primary, "set", key="a", value="2")
        self.assertEqual(reply.get("error"), "unknown")
        link.heal()
        self.reaches(replica, 2)
        self.write(primary, "a", "3")


class Step4ReadYourWrites(Case):
    def test_a_replica_that_is_behind_says_so(self):
        primary, replica, link = self.pair()
        self.write(primary, "a", "old")
        self.reaches(replica, 1)
        link.cut()
        position = self.write(primary, "a", "new")["position"]
        stale = self.send(replica, "get", key="a")
        self.assertEqual(stale["value"], "old")
        reply = self.send(replica, "get", key="a",
                          min_position=position, wait=0.1)
        self.assertEqual(reply.get("error"), "behind", reply)

    def test_a_read_waits_for_its_position(self):
        primary, replica, link = self.pair()
        link.cut()
        position = self.write(primary, "a", "new")["position"]
        timer = threading.Timer(0.2, link.heal)
        timer.start()
        self.addCleanup(timer.cancel)
        reply = self.send(replica, "get", key="a",
                          min_position=position, wait=5)
        self.assertEqual(reply.get("value"), "new", reply)


class Step5Failover(Case):
    def split(self, **options):
        """One write is copied, then two more are not."""
        primary, replica, link = self.pair(**options)
        self.write(primary, "a", "1")
        self.reaches(replica, 1)
        link.cut()
        self.write(primary, "b", "2")
        self.write(primary, "c", "3")
        return primary, replica, link

    def promote(self, node):
        reply = self.send(node, "promote")
        self.assertEqual((reply.get("role"), reply.get("epoch")),
                         ("primary", 2), reply)

    def test_promotion_loses_what_was_not_copied(self):
        primary, replica, _ = self.split()
        self.promote(replica)
        for key in ("b", "c"):
            self.assertIsNone(self.send(replica, "get", key=key)["value"])
        self.assertEqual(self.write(replica, "d", "4")["position"], 2)

    def test_the_old_primary_is_fenced_by_the_new_epoch(self):
        primary, replica, _ = self.split()
        self.promote(replica)
        self.write(primary, "x", "split brain")   # nobody has told it
        reply = self.send(primary, "set", key="x", value="1", epoch=2)
        self.assertEqual(reply.get("error"), "fenced", reply)
        reply = self.send(primary, "set", key="x", value="2")
        self.assertEqual(reply.get("error"), "fenced", "it forgot")

    def test_a_replica_ignores_an_older_primary(self):
        primary, replica, _ = self.pair()
        self.promote(replica)
        self.send(replica, "follow", primary=primary.address)
        self.until(lambda: primary.role == "fenced",
                   "the old primary never heard of epoch 2")
        old = {"position": 1, "epoch": 1, "key": "a", "value": "1"}
        replica.receive([old], 1)
        self.assertEqual(replica.store.position, 0)

    def test_the_old_primary_rejoins_and_drops_its_extra_entries(self):
        primary, replica, _ = self.split()
        self.promote(replica)
        self.write(replica, "d", "4")
        self.send(primary, "follow", primary=replica.address)
        self.until(lambda: primary.store.entries == replica.store.entries,
                   "the logs never became equal")
        self.assertEqual(primary.store.data, {"a": "1", "d": "4"})
        self.assertEqual(primary.epoch, 2)


if __name__ == "__main__":
    unittest.main()
