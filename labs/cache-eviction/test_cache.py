"""Tests for the lab, grouped by step.

python test_cache.py                  all steps, your cache.py
python test_cache.py Step1LinkedList  one step
python test_cache.py --solution       test the solution instead

No test depends on how fast your computer is. Time is a fake clock.
"""
import faulthandler
import importlib.util
import sys
import threading
import unittest
from pathlib import Path

from traces import TRACES

HERE = Path(__file__).parent
FILE = HERE / "cache.py"
if "--solution" in sys.argv:
    sys.argv.remove("--solution")
    FILE = HERE / "solution" / "cache.py"
spec = importlib.util.spec_from_file_location("cache", FILE)
cache = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cache)

MISSING = object()


class Clock:
    """A clock that moves only when a test says so."""

    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def present(box, keys):
    """Which of keys are stored. Does not count as using them."""
    return "".join(k for k in keys if k in box.data)


def fill(box, keys):
    for k in keys:
        box.set(k, k.upper())


class Step1LinkedList(unittest.TestCase):
    def make(self, keys):
        row = cache.LinkedList()
        nodes = {k: cache.Node(k) for k in keys}
        for node in nodes.values():
            row.push_front(node)
        return row, nodes

    def forwards(self, row):
        node, seen = row.end.next, []
        while node is not row.end and len(seen) < 20:
            self.assertIs(node.next.prev, node, "a prev link is wrong")
            seen.append(node.key)
            node = node.next
        return "".join(seen)

    def test_newest_is_in_front_and_oldest_at_the_back(self):
        row, _ = self.make("abc")
        self.assertEqual(self.forwards(row), "cba")
        self.assertEqual(row.back().key, "a")

    def test_remove_from_middle_and_both_ends(self):
        for gone, left in (("b", "cba"), ("a", "cb"), ("c", "ba")):
            row, nodes = self.make("abc")
            row.remove(nodes[gone])
            self.assertEqual(self.forwards(row), left.replace(gone, ""))

    def test_empty_list_has_no_back(self):
        row, nodes = self.make("a")
        self.assertEqual(row.back().key, "a")
        row.remove(nodes["a"])
        self.assertIsNone(row.back())
        self.assertTrue(row.empty())


class Step2Capacity(unittest.TestCase):
    def test_never_holds_more_than_capacity(self):
        box = cache.Cache(3, "fifo")
        fill(box, "abcdefg")
        self.assertEqual(len(box), 3)
        self.assertEqual(present(box, "abcdefg"), "efg")

    def test_fifo_ignores_reads(self):
        box = cache.Cache(2, "fifo")
        fill(box, "ab")
        box.get("a")
        fill(box, "c")
        self.assertEqual(present(box, "abc"), "bc")

    def test_overwriting_evicts_nothing(self):
        box = cache.Cache(2, "fifo")
        fill(box, "ab")
        box.set("b", "new")
        self.assertEqual(present(box, "ab"), "ab")
        self.assertEqual(box.get("b"), "new")
        fill(box, "c")                          # now one must go
        self.assertEqual(present(box, "abc"), "bc")

    def test_delete_frees_a_place(self):
        box = cache.Cache(2, "fifo")
        fill(box, "ab")
        self.assertTrue(box.delete("a"))
        self.assertFalse(box.delete("a"))
        fill(box, "c")
        self.assertEqual(present(box, "abc"), "bc")
        fill(box, "d")
        self.assertEqual(present(box, "abcd"), "cd")

    def test_capacity_must_be_positive(self):
        with self.assertRaises(ValueError):
            cache.Cache(0, "fifo")


class Step3TTL(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        self.box = cache.Cache(5, "fifo", self.clock)

    def test_lives_until_its_time_and_not_after(self):
        self.box.set("a", 1, ttl=10)
        self.clock.now += 9.999
        self.assertEqual(self.box.get("a"), 1)
        self.clock.now = 1010.0
        self.assertEqual(self.box.get("a", "gone"), "gone")

    def test_expiry_is_lazy(self):
        self.box.set("a", 1, ttl=1)
        self.clock.now += 100
        self.assertEqual(len(self.box), 1)     # nobody has looked yet
        self.box.get("a")
        self.assertEqual(len(self.box), 0)

    def test_setting_again_replaces_the_ttl(self):
        self.box.set("a", 1, ttl=10)
        self.box.set("b", 1, ttl=10)
        self.clock.now += 8
        self.box.set("a", 2, ttl=10)
        self.box.set("b", 2)                   # now it never expires
        self.clock.now += 8
        self.assertEqual(self.box.get("a"), 2)
        self.clock.now += 1000
        self.assertIsNone(self.box.get("a"))
        self.assertEqual(self.box.get("b"), 2)

    def test_reading_does_not_extend_the_ttl(self):
        self.box.set("a", 1, ttl=10)
        for _ in range(4):
            self.clock.now += 3
            self.box.get("a")
        self.assertIsNone(self.box.get("a"))

    def test_deleting_an_expired_entry_returns_false(self):
        self.box.set("a", 1, ttl=1)
        self.clock.now += 2
        self.assertFalse(self.box.delete("a"))
        self.assertEqual(len(self.box), 0)

    def test_ttl_must_be_positive(self):
        for bad in (0, -5):
            with self.assertRaises(ValueError):
                self.box.set("a", 1, ttl=bad)


class Counted:
    """Counts lines run inside cache.py and comparisons of entries."""

    def __init__(self):
        self.work = 0

    def trace(self, frame, event, arg):
        if frame.f_code.co_filename != cache.__file__:
            return None
        if event == "line":
            self.work += 1
        return self.trace

    def __enter__(self):
        def equal(node, other):
            self.work += 1
            return node is other
        self.had = cache.Node.__dict__.get("__eq__")
        cache.Node.__eq__ = equal
        self.old = sys.gettrace()
        sys.settrace(self.trace)
        return self

    def __exit__(self, *exc):
        sys.settrace(self.old)
        if self.had is None:
            del cache.Node.__eq__
        else:
            cache.Node.__eq__ = self.had


class Key:
    """A key that counts how often it is compared with another."""
    compared = 0

    def __init__(self, n):
        self.n = n

    def __hash__(self):
        return self.n

    def __eq__(self, other):
        Key.compared += 1
        return isinstance(other, Key) and self.n == other.n


def work_for_hits_and_evictions(policy, size):
    box = cache.Cache(size, policy)
    keys = [Key(n) for n in range(size + 50)]
    for n, k in enumerate(keys[:size]):
        box.set(k, k)
        for _ in range(n % 200):    # many different use counts, for LFU
            box.get(k)
    Key.compared = 0
    with Counted() as count:
        for k in keys[size // 2:size // 2 + 4]:
            box.get(k)
        for k in keys[size:size + 50]:
            box.set(k, k)
    assert len(box) == size, f"{len(box)} entries, capacity {size}"
    return count.work + Key.compared


class Step4LRU(unittest.TestCase):
    def test_a_read_saves_an_entry(self):
        box = cache.Cache(3, "lru")
        fill(box, "abc")
        box.get("a")
        fill(box, "d")
        self.assertEqual(present(box, "abcd"), "acd")

    def test_a_write_is_also_a_use(self):
        box = cache.Cache(3, "lru")
        fill(box, "abc")
        box.set("a", "new")
        fill(box, "d")
        self.assertEqual(present(box, "abcd"), "acd")

    def test_order_of_eviction(self):
        box = cache.Cache(3, "lru")
        fill(box, "abc")
        box.get("b")
        box.get("a")
        fill(box, "d")
        self.assertEqual(present(box, "abcd"), "abd")
        fill(box, "e")
        self.assertEqual(present(box, "abcde"), "ade")

    def test_work_does_not_grow_with_size(self):
        small = work_for_hits_and_evictions("lru", 20)
        large = work_for_hits_and_evictions("lru", 2000)
        self.assertLessEqual(large, small + 100,
                             f"work grew from {small} to {large}")


class Step5LFU(unittest.TestCase):
    def test_least_used_goes_first(self):
        box = cache.Cache(3, "lfu")
        fill(box, "abc")
        for k in "aabc c":
            box.get(k)
        fill(box, "d")                         # b has been used least
        self.assertEqual(present(box, "abcd"), "acd")

    def test_among_equals_the_oldest_use_goes(self):
        box = cache.Cache(3, "lfu")
        fill(box, "abc")
        box.get("a")
        box.get("b")
        box.get("c")
        fill(box, "d")
        self.assertEqual(present(box, "abcd"), "bcd")

    def test_a_new_entry_is_not_its_own_victim(self):
        box = cache.Cache(2, "lfu")
        fill(box, "ab")
        box.get("a")
        box.get("b")
        fill(box, "c")
        self.assertEqual(present(box, "abc"), "bc")
        fill(box, "d")                         # c was used once only
        self.assertEqual(present(box, "abcd"), "bd")

    def test_delete_and_refill(self):
        box = cache.Cache(2, "lfu")
        fill(box, "ab")
        box.get("b")
        box.delete("a")
        box.get("b")
        fill(box, "cd")
        self.assertEqual(present(box, "abcd"), "bd")

    def test_work_does_not_grow_with_size(self):
        small = work_for_hits_and_evictions("lfu", 20)
        large = work_for_hits_and_evictions("lfu", 2000)
        self.assertLessEqual(large, small + 100,
                             f"work grew from {small} to {large}")


class Step6Statistics(unittest.TestCase):
    def counts(self, box):
        return (box.hits, box.misses, box.evictions, box.expirations)

    def test_hits_misses_and_evictions(self):
        box = cache.Cache(2, "lru")
        self.assertEqual(box.hit_ratio(), 0.0)
        fill(box, "ab")
        box.get("a")
        box.get("a")
        box.get("z")
        fill(box, "a")                         # overwrite: no eviction
        fill(box, "cd")
        self.assertEqual(self.counts(box), (2, 1, 2, 0))
        self.assertAlmostEqual(box.hit_ratio(), 2 / 3)

    def test_an_expired_entry_is_a_miss_and_an_expiration(self):
        clock = Clock()
        box = cache.Cache(2, "lru", clock)
        box.set("a", 1, ttl=1)
        box.set("b", 1, ttl=1)
        clock.now += 1
        box.get("a")
        box.delete("b")
        box.get("a")
        self.assertEqual(self.counts(box), (0, 2, 0, 2))

    def test_a_stored_none_is_a_hit(self):
        box = cache.Cache(2, "lru")
        box.set("a", None)
        self.assertIsNone(box.get("a", MISSING))
        self.assertEqual(self.counts(box), (1, 0, 0, 0))


class Gate:
    """A key that stops whoever looks it up, until the test says go."""

    def __init__(self):
        self.armed = False
        self.inside = threading.Event()
        self.go = threading.Event()

    def __hash__(self):
        if self.armed:
            self.armed = False      # only the first caller waits here
            self.inside.set()
            self.go.wait(10)
        return 1


class Step7ThreadSafety(unittest.TestCase):
    def run_thread(self, work):
        done = threading.Event()

        def body():
            work()
            done.set()
        threading.Thread(target=body, daemon=True).start()
        return done

    def one_at_a_time(self, operation):
        """While one thread is inside operation, others must wait."""
        box = cache.Cache(4, "lru")
        gate = Gate()
        box.set(gate, 1)
        others = {
            "get": lambda: box.get("x"),
            "set": lambda: box.set("y", 2),
            "delete": lambda: box.delete("z"),
        }
        gate.armed = True
        first = self.run_thread(lambda: operation(box, gate))
        self.assertTrue(gate.inside.wait(5), "key never looked up")
        waiting = {n: self.run_thread(f) for n, f in others.items()}
        try:
            for name, done in waiting.items():
                self.assertFalse(
                    done.wait(0.2),
                    f"{name} ran while another operation was inside")
        finally:
            gate.go.set()
        for done in [first, *waiting.values()]:
            self.assertTrue(done.wait(5), "a thread is stuck: deadlock")

    def test_get_holds_the_lock(self):
        self.one_at_a_time(lambda box, key: box.get(key))

    def test_set_holds_the_lock(self):
        self.one_at_a_time(lambda box, key: box.set(key, 2))

    def test_delete_holds_the_lock(self):
        self.one_at_a_time(lambda box, key: box.delete(key))


class Step8Traces(unittest.TestCase):
    def ratio(self, name, policy):
        return cache.replay(cache.Cache(100, policy), TRACES[name]())

    def test_replay_loads_on_a_miss(self):
        box = cache.Cache(2, "lru")
        self.assertEqual(cache.replay(box, "abab"), 0.5)
        self.assertEqual(cache.replay(cache.Cache(2), "abcabc"), 0)
        self.assertEqual(cache.replay(cache.Cache(2, "lru"), []), 0)

    def test_skewed_traffic_rewards_counting(self):
        fifo, lru, lfu = (self.ratio("skewed", p)
                          for p in ("fifo", "lru", "lfu"))
        self.assertGreater(lru, fifo + 0.03)
        self.assertGreater(lfu, lru + 0.05)

    def test_a_scan_hurts_lru_more_than_lfu(self):
        self.assertGreater(self.ratio("scan", "lfu"),
                           self.ratio("scan", "lru") + 0.03)

    def test_changing_popularity_ruins_plain_lfu(self):
        self.assertGreater(self.ratio("shifting", "lru"),
                           self.ratio("shifting", "lfu") + 0.2)


if __name__ == "__main__":
    # If a deadlock hangs the tests, show where, and stop.
    faulthandler.dump_traceback_later(120, exit=True)
    unittest.main()
