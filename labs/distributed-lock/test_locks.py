"""Tests for the lab, grouped by step. No test sleeps.

python test_locks.py                 all steps, your locks.py
python test_locks.py Step1OneHolder  one step
python test_locks.py --solution      test the solution instead
"""
import tempfile
import threading
import unittest
from pathlib import Path

from loader import load

locks = load()


class Clock:
    """Time that moves only when a test says so."""
    now = 1000.0

    def __call__(self):
        return self.now


class Case(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        self.service = locks.LockService(clock=self.clock)

    def take(self, owner, name="stock", ttl=10):
        return self.service.acquire(name, owner, ttl)

    def must_take(self, owner, name="stock", ttl=10):
        grant = self.take(owner, name, ttl)
        self.assertIsNotNone(grant, f"{owner} should get the lock")
        return grant


class Step1OneHolder(Case):
    def test_a_second_client_is_refused(self):
        self.assertEqual(self.must_take("A").owner, "A")
        self.assertIsNone(self.take("B"), "A still has the lock")
        self.must_take("B", name="prices")      # another lock is free

    def test_release_frees_the_lock(self):
        self.must_take("A")
        self.assertIsNone(self.take("B"))
        self.assertTrue(self.service.release("stock", "A"))
        self.must_take("B")

    def test_only_one_of_many_threads_wins(self):
        ready, winners = threading.Barrier(20), []

        def client(owner):
            ready.wait()
            if self.take(owner):
                winners.append(owner)

        threads = [threading.Thread(target=client, args=(f"c{i}",))
                   for i in range(20)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(len(winners), 1)


class Step2Lease(Case):
    def test_a_crashed_holder_does_not_block_for_ever(self):
        self.must_take("A")
        self.clock.now += 9.9
        self.assertIsNone(self.take("B"), "the lease still runs")
        self.clock.now += 0.2
        self.must_take("B")

    def test_renew_restarts_the_time(self):
        self.must_take("A")
        self.clock.now += 8
        self.assertTrue(self.service.renew("stock", "A", 10))
        self.clock.now += 8
        self.assertIsNone(self.take("B"), "A renewed 8 s ago")
        self.clock.now += 2.1
        self.must_take("B")

    def test_renew_is_too_late_after_the_lease(self):
        self.must_take("A")
        self.clock.now += 10.1
        self.assertFalse(self.service.renew("stock", "A", 10))


class Step3OnlyTheOwner(Case):
    def test_a_late_release_does_not_free_the_next_holder(self):
        self.must_take("A")
        self.clock.now += 10.1
        self.must_take("B")
        self.assertFalse(self.service.release("stock", "A"))
        self.assertIsNone(self.take("C"), "B still has the lock")

    def test_nobody_renews_for_another(self):
        self.must_take("A")
        self.clock.now += 8
        self.assertFalse(self.service.renew("stock", "B", 10))
        self.clock.now += 2.1
        self.must_take("B")

    def test_release_says_when_it_was_too_late(self):
        self.must_take("A")
        self.clock.now += 10.1
        self.assertFalse(self.service.release("stock", "A"))


class Step4Tokens(Case):
    def test_every_grant_has_a_larger_token(self):
        tokens = [self.must_take("A").token]
        self.service.release("stock", "A")
        tokens.append(self.must_take("A").token)
        self.clock.now += 10.1                  # this time it expires
        tokens.append(self.must_take("B").token)
        tokens.append(self.must_take("B", name="prices").token)
        self.assertGreater(tokens[0], 0)
        self.assertEqual(tokens, sorted(set(tokens)))

    def test_renewing_keeps_the_token(self):
        first = self.must_take("A").token
        self.assertTrue(self.service.renew("stock", "A", 10))
        self.service.release("stock", "A")
        self.assertGreater(self.must_take("B").token, first)


class Step5Fencing(Case):
    def test_an_older_token_cannot_write(self):
        store = locks.Store()
        store.write("stock", 100, 33)
        store.write("stock", 120, 34)
        with self.assertRaises(locks.StaleToken):
            store.write("stock", 110, 33)
        self.assertEqual(store.read("stock", 34), 120)
        store.write("stock", 125, 34)           # same holder, again
        self.assertEqual(store.read("stock", 34), 125)

    def test_a_read_shuts_out_older_holders(self):
        store = locks.Store()
        store.write("stock", 100, 33)
        self.assertEqual(store.read("stock", 34), 100)
        with self.assertRaises(locks.StaleToken):
            store.write("stock", 110, 33)
        with self.assertRaises(locks.StaleToken):
            store.read("stock", 33)

    def test_each_key_has_its_own_highest_token(self):
        store = locks.Store()
        store.write("stock", 1, 34)
        store.write("prices", 2, 33)
        with self.assertRaises(locks.StaleToken):
            store.write("stock", 3, 33)
        self.assertEqual(store.read("prices", 33), 2)

    def test_the_paused_holder(self):
        store = locks.Store()
        first = self.must_take("A")
        store.write("stock", 100, first.token)
        seen = store.read("stock", first.token)
        self.clock.now += 10.1                  # A freezes
        second = self.must_take("B")
        value = store.read("stock", second.token)
        store.write("stock", value + 20, second.token)
        with self.assertRaises(locks.StaleToken):
            store.write("stock", seen + 10, first.token)
        self.assertEqual(store.read("stock", second.token), 120)


class Step6Restart(Case):
    def setUp(self):
        super().setUp()
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.path = self.folder / "last-token.txt"

    def start(self, path=None):
        self.service = locks.LockService(path or self.path, self.clock)

    def test_tokens_keep_growing_after_a_restart(self):
        self.start()
        tokens = [self.must_take("A").token]
        for owner in "BC":
            self.start()                        # a crash: no goodbye
            tokens.append(self.must_take(owner).token)
        self.assertGreater(tokens[0], 0)
        self.assertEqual(tokens, sorted(set(tokens)))

    def test_no_token_without_the_disk(self):
        inner = self.folder / "inner"
        inner.mkdir()
        self.start(inner / "last-token.txt")
        inner.rmdir()                           # the disk goes away
        with self.assertRaises(OSError):
            self.take("A")
        inner.mkdir()
        self.must_take("B")                     # A got nothing

    def test_a_damaged_file_stops_the_service(self):
        self.path.write_text("not a number")
        with self.assertRaises(ValueError):
            self.start()


if __name__ == "__main__":
    unittest.main()
