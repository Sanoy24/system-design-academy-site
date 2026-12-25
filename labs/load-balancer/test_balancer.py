"""Tests for the lab, grouped by step.

python test_balancer.py                 all steps, your balancer.py
python test_balancer.py Step1Headers    one step
python test_balancer.py --solution      test the solution instead
"""
import http.client
import importlib.util
import socket
import sys
import threading
import unittest
from email.message import Message
from pathlib import Path

from backend import Backend

HERE = Path(__file__).parent
FILE = HERE / "balancer.py"
if "--solution" in sys.argv:
    sys.argv.remove("--solution")
    FILE = HERE / "solution" / "balancer.py"
spec = importlib.util.spec_from_file_location("balancer", FILE)
balancer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(balancer)


def run(server):
    threading.Thread(target=server.serve_forever,
                     kwargs={"poll_interval": 0.02},
                     daemon=True).start()
    return server


def dead_address():
    """An address where nothing listens."""
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return f"127.0.0.1:{probe.getsockname()[1]}"


def headers(*pairs):
    message = Message()
    for name, value in pairs:
        message[name] = value
    return message


class Case(unittest.TestCase):
    def backends(self, count):
        made = [run(Backend(name=f"b{i + 1}")) for i in range(count)]
        for server in made:
            self.addCleanup(self.stop, server)
        return made

    def stop(self, server):
        server.gate.set()
        server.shutdown()
        server.server_close()

    def balance(self, addresses, **options):
        algorithm = options.pop("algorithm", "roundrobin")
        pool = balancer.Pool(addresses, algorithm)
        server = run(balancer.make_server(0, pool, **options))
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.port = server.server_port
        return pool

    def call(self, method="GET", body=None, extra=None):
        conn = http.client.HTTPConnection(
            "127.0.0.1", self.port, timeout=10)
        try:
            conn.request(method, "/x?y=1", body, extra or {})
            reply = conn.getresponse()
            return reply.status, reply.read().decode().strip()
        finally:
            conn.close()

    def in_thread(self):
        """Starts a GET and returns a function that waits for it."""
        result = []
        thread = threading.Thread(
            target=lambda: result.append(self.call()), daemon=True)
        thread.start()

        def finish():
            thread.join(10)
            return result[0]
        return finish

    def holding(self, server):
        """Sends a request that stays inside server until released."""
        server.gate.clear()
        finish = self.in_thread()
        self.assertTrue(server.arrived.acquire(timeout=5),
                        f"{server.name} never got the request")
        return finish


class Step1Headers(Case):
    def test_hop_by_hop_headers_are_removed(self):
        sent = balancer.forward_headers(headers(
            ("Host", "shop.example"), ("Keep-Alive", "timeout=5"),
            ("Connection", "keep-alive, X-Secret"),
            ("x-secret", "1"), ("Upgrade", "h2c"),
            ("Accept", "*/*")), "10.0.0.7")
        names = {name.lower() for name, _ in sent}
        self.assertEqual(names, {"host", "accept", "x-forwarded-for"})

    def test_client_address_is_appended(self):
        sent = dict(balancer.forward_headers(headers(
            ("X-Forwarded-For", "203.0.113.9")), "10.0.0.7"))
        self.assertEqual(sent["X-Forwarded-For"],
                         "203.0.113.9, 10.0.0.7")

    def test_request_arrives_whole(self):
        one, = self.backends(1)
        self.balance([one.address])
        status, text = self.call("POST", b"hello", {"X-Id": "7"})
        self.assertEqual((status, text), (200, "b1 got POST"))
        method, path, seen, body = one.requests[0]
        self.assertEqual((path, body), ("/x?y=1", b"hello"))
        self.assertEqual(seen["X-Id"], "7")
        self.assertEqual(seen["X-Forwarded-For"], "127.0.0.1")
        self.assertEqual(seen.get_all("Content-Length"), ["5"])


class Step2RoundRobin(Case):
    def test_backends_take_turns(self):
        three = self.backends(3)
        self.balance([b.address for b in three])
        names = [self.call()[1].split()[0] for _ in range(6)]
        self.assertEqual(names, ["b1", "b2", "b3"] * 2)

    def test_turns_are_fair_with_many_threads(self):
        pool = balancer.Pool(["a:1", "b:2", "c:3"])
        chosen = []

        def work():
            for _ in range(3000):
                backend = pool.acquire()
                chosen.append(backend.address)
                pool.release(backend)
        threads = [threading.Thread(target=work) for _ in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        counts = [chosen.count(a) for a in ("a:1", "b:2", "c:3")]
        self.assertEqual(counts, [8000, 8000, 8000])
        self.assertEqual([b.active for b in pool.backends], [0, 0, 0])


class Step3HealthChecks(Case):
    def test_one_failed_check_is_not_enough(self):
        pool = balancer.Pool(["a:1"])
        backend = pool.backends[0]
        pool.report(backend, False)
        self.assertTrue(backend.healthy)
        pool.report(backend, True)
        pool.report(backend, False)
        self.assertTrue(backend.healthy, "failures must be in a row")
        pool.report(backend, False)
        self.assertFalse(backend.healthy)
        pool.report(backend, True)
        self.assertFalse(backend.healthy)
        pool.report(backend, True)
        self.assertTrue(backend.healthy)

    def test_a_sick_backend_is_skipped_and_returns(self):
        one, two = self.backends(2)
        pool = self.balance([one.address, two.address])
        one.health = 503
        balancer.check_all(pool)
        balancer.check_all(pool)
        names = {self.call()[1].split()[0] for _ in range(4)}
        self.assertEqual(names, {"b2"})
        one.health = 200
        balancer.check_all(pool)
        balancer.check_all(pool)
        names = {self.call()[1].split()[0] for _ in range(4)}
        self.assertEqual(names, {"b1", "b2"})

    def test_nothing_healthy_means_503(self):
        pool = self.balance([dead_address()])
        balancer.check_all(pool, timeout=0.3)
        balancer.check_all(pool, timeout=0.3)
        self.assertEqual(self.call()[0], 503)


class Step4LeastConnections(Case):
    def test_a_busy_backend_is_avoided(self):
        one, two = self.backends(2)
        self.balance([one.address, two.address],
                     algorithm="leastconn", timeout=2)
        finish = self.holding(one)
        names = {self.call()[1].split()[0] for _ in range(4)}
        self.assertEqual(names, {"b2"})
        one.gate.set()
        self.assertEqual(finish()[0], 200)

    def test_the_count_comes_down_when_a_backend_fails(self):
        one, = self.backends(1)
        pool = self.balance([one.address])
        one.drop = True
        self.assertEqual(self.call("POST", b"x")[0], 502)
        # The reply can arrive just before the handler releases.
        with pool.changed:
            pool.changed.wait_for(
                lambda: pool.backends[0].active == 0, 2)
        self.assertEqual(pool.backends[0].active, 0)


class Step5Retries(Case):
    def test_unreachable_backend_is_retried_even_for_post(self):
        one, = self.backends(1)
        self.balance([dead_address(), one.address], timeout=0.5)
        self.assertEqual(self.call("POST", b"x"), (200, "b1 got POST"))

    def test_get_is_retried_after_a_hang_up(self):
        one, two = self.backends(2)
        self.balance([one.address, two.address])
        one.drop = True
        self.assertEqual(self.call(), (200, "b2 got GET"))

    def test_post_is_not_sent_twice(self):
        one, two = self.backends(2)
        self.balance([one.address, two.address])
        one.drop = True
        self.assertEqual(self.call("POST", b"pay")[0], 502)
        self.assertEqual((len(one.requests), len(two.requests)),
                         (1, 0))
        # A GET in the same trouble is retried and succeeds.
        self.assertEqual([self.call()[0] for _ in range(2)],
                         [200, 200])

    def test_a_slow_backend_gives_504_and_no_retry(self):
        one, two = self.backends(2)
        self.balance([one.address, two.address], timeout=0.3)
        one.gate.clear()
        self.assertEqual(self.call()[0], 504)
        self.assertEqual(len(two.requests), 0)

    def test_an_error_answer_is_passed_on(self):
        one, two = self.backends(2)
        self.balance([one.address, two.address])
        one.status = 500
        self.assertEqual(self.call()[0], 500)
        self.assertEqual(len(two.requests), 0, "a 500 was retried")
        self.assertEqual(self.call()[0], 200, "b2 has its turn")

    def test_each_backend_is_tried_once_then_502(self):
        one, two = self.backends(2)
        self.balance([one.address, two.address])
        one.drop = two.drop = True
        self.assertEqual(self.call()[0], 502)
        self.assertEqual((len(one.requests), len(two.requests)),
                         (1, 1))


class Step6Draining(Case):
    def test_drain_waits_and_new_requests_go_elsewhere(self):
        one, two = self.backends(2)
        pool = self.balance([one.address, two.address], timeout=2)
        finish = self.holding(one)
        first = pool.backends[0]
        self.assertFalse(pool.drain(first, timeout=0.05),
                         "one request is still in flight")
        names = {self.call()[1].split()[0] for _ in range(3)}
        self.assertEqual(names, {"b2"})
        one.gate.set()
        self.assertTrue(pool.drain(first, timeout=5))
        self.assertEqual(finish(), (200, "b1 got GET"))
        pool.undrain(first)
        names = {self.call()[1].split()[0] for _ in range(4)}
        self.assertEqual(names, {"b1", "b2"})


if __name__ == "__main__":
    unittest.main()
