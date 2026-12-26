"""Tests for the lab, grouped by step.

python test_shortener.py                 all steps, your shortener.py
python test_shortener.py Step1Codes      one step
python test_shortener.py --solution      test the solution instead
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
HERE = Path(__file__).parent
FILE = HERE / "shortener.py"
if "--solution" in sys.argv:
    sys.argv.remove("--solution")
    FILE = HERE / "solution" / "shortener.py"
spec = importlib.util.spec_from_file_location("shortener", FILE)
shortener = importlib.util.module_from_spec(spec)
spec.loader.exec_module(shortener)

URL = "https://example.com/page?q=1"
OWN = {"sho.rt"}


class Clock:
    """Time that moves only when a test says so."""

    def __init__(self):
        self.now = 1_800_000_000.0      # 2027-01-15, UTC

    def __call__(self):
        return self.now


def offers(*codes):
    """A code generator that gives these codes, in this order."""
    remaining = iter(codes)
    return lambda: next(remaining)


class Case(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "links.db"
        self.clock = Clock()

    def service(self, **options):
        return shortener.Service(
            self.path, "http://sho.rt", clock=self.clock,
            timer=self.clock, **options)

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

    def serve(self, service):
        server = shortener.make_server(0, service)
        threading.Thread(
            target=server.serve_forever, daemon=True,
            kwargs={"poll_interval": 0.02}).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.port = server.server_port

    def call(self, method, path, data=None, key=None):
        conn = http.client.HTTPConnection(
            "127.0.0.1", self.port, timeout=10)
        try:
            headers = {"Idempotency-Key": key} if key else {}
            body = None if data is None else json.dumps(data)
            conn.request(method, path, body, headers)
            reply = conn.getresponse()
            text = reply.read()
            found = json.loads(text) if text else None
            return reply.status, reply.headers, found
        finally:
            conn.close()

    def counting_reads(self, service):
        """Lists the codes that reach the database."""
        reads = []
        real = service.store.find

        def find(code):
            reads.append(code)
            return real(code)
        service.store.find = find
        return reads


class Step1Codes(Case):
    def test_codes_are_seven_random_base62_characters(self):
        codes = [shortener.random_code() for _ in range(200)]
        for code in codes:
            self.assertRegex(code, r"\A[0-9A-Za-z]{7}\Z")
        self.assertEqual(len(set(codes)), 200)

    def test_the_same_url_twice_gives_two_links(self):
        service = self.service(make_code=offers("aaa", "bbb"))
        self.assertEqual(service.create(URL), "aaa")
        self.assertEqual(service.create(URL), "bbb")

    def test_a_taken_code_is_not_overwritten(self):
        service = self.service(
            make_code=offers("aaa", "aaa", "aaa", "bbb"))
        service.create("https://example.com/first")
        self.assertEqual(
            service.create("https://example.com/second"), "bbb")
        self.assertEqual(
            self.rows("SELECT url FROM links WHERE code = 'aaa'"),
            [("https://example.com/first",)])

    def test_it_gives_up_after_a_few_tries(self):
        calls = []

        def same():
            calls.append(1)
            if len(calls) > 100:
                raise AssertionError("the tries have no limit")
            return "aaa"
        service = self.service(make_code=same)
        service.create(URL)
        with self.assertRaises(shortener.NoFreeCode):
            service.create(URL)
        self.assertEqual(len(calls), 1 + shortener.TRIES)

    def test_many_creates_at_once_never_share_a_code(self):
        # Each code is offered twice, so half the offers collide.
        offered = iter([f"c{n // 2}" for n in range(200)])
        guard = threading.Lock()

        def make_code():
            with guard:
                return next(offered)
        service = self.service(make_code=make_code)
        codes, errors = [], []

        def work():
            try:
                codes.append(service.create(URL))
            except Exception as problem:
                errors.append(problem)
        threads = [threading.Thread(target=work) for _ in range(20)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(errors, [])
        self.assertEqual(sorted(codes),
                         sorted(f"c{n}" for n in range(20)))


class Step2Targets(Case):
    def refused(self, *urls):
        for url in urls:
            with self.subTest(url=str(url)[:60]):
                with self.assertRaises(shortener.BadRequest):
                    shortener.check_target(url, OWN)

    def test_only_web_addresses_with_a_host(self):
        for url in (URL, "http://example.com",
                    "HTTPS://Example.com:8443/a%20b#top",
                    "http://[2001:db8::1]/"):
            self.assertEqual(shortener.check_target(url, OWN), url)
        self.refused(
            "javascript:alert(1)", "data:text/html,hi",
            "file:///etc/passwd", "ftp://example.com/x",
            "example.com/page", "//example.com/page", "http://",
            "https:///path", "http://:80/", "http://[1:2/",
            "http://example.com:99999/", "http://ex%41mple.com/",
            "", None, 7)

    def test_control_characters_are_refused(self):
        self.refused(
            "https://example.com/\r\nSet-Cookie: a=b",
            "https://example.com/\n", "https://exa\tmple.com/",
            "https://example.com/\x00", "https://example.com/\x7f",
            "https://example.com/a b", " https://example.com/",
            "https://example.com\\@other.example/",
            "https://example.com/\u00e9")

    def test_length_has_a_limit(self):
        start = "https://example.com/"
        longest = start + "a" * (shortener.MAX_URL - len(start))
        self.assertEqual(
            shortener.check_target(longest, OWN), longest)
        self.refused(longest + "a")

    def test_links_to_the_shortener_are_refused(self):
        self.refused("http://sho.rt/abc", "https://SHO.RT./abc",
                     "http://sho.rt:8080/",
                     "http://user@sho.rt/abc")
        other = "http://sho.rt.example.com/"
        self.assertEqual(
            shortener.check_target(other, OWN), other)

    def test_the_api_answers_400_and_stores_nothing(self):
        self.serve(self.service())
        status, _, data = self.call(
            "POST", "/api/links", {"url": "javascript:alert(1)"})
        self.assertEqual(status, 400)
        self.assertIn("error", data)
        self.assertEqual(self.rows("SELECT * FROM links"), [])


class Step3Redirects(Case):
    def test_redirect_is_302_and_must_not_be_stored(self):
        self.serve(self.service(make_code=offers("aaa")))
        status, _, data = self.call(
            "POST", "/api/links", {"url": URL})
        self.assertEqual(
            (status, data),
            (201, {"code": "aaa",
                   "short_url": "http://sho.rt/aaa"}))
        for method in ("GET", "HEAD"):
            status, headers, _ = self.call(method, "/aaa")
            self.assertEqual(status, 302)
            self.assertEqual(headers["Location"], URL)
            self.assertEqual(headers["Cache-Control"], "no-store")

    def test_unknown_is_404_and_not_stored_either(self):
        self.serve(self.service())
        status, headers, _ = self.call("GET", "/nothing")
        self.assertEqual(status, 404)
        self.assertEqual(headers["Cache-Control"], "no-store")

    def test_a_link_expires_at_the_exact_time(self):
        service = self.service()
        code = service.create(URL, days=2)
        self.clock.now += 2 * 86400 - 1
        self.assertEqual(service.follow(code), (302, URL))
        self.clock.now += 1
        self.assertEqual(service.follow(code), (410, None))

    def test_a_disabled_link_is_410(self):
        self.serve(self.service(make_code=offers("aaa")))
        self.call("POST", "/api/links", {"url": URL})
        self.assertEqual(
            self.call("DELETE", "/api/links/aaa")[0], 204)
        status, headers, _ = self.call("GET", "/aaa")
        self.assertEqual(status, 410)
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertNotIn("Location", headers)
        self.assertEqual(
            self.call("DELETE", "/api/links/zzz")[0], 404)

    def test_disabled_and_expired_codes_are_never_reused(self):
        service = self.service(
            make_code=offers("aaa", "bbb", "aaa", "bbb", "ccc"))
        service.create(URL)
        service.create(URL, days=1)
        service.disable("aaa")
        self.clock.now += 86400
        self.assertEqual(service.create(URL), "ccc")


class Step4Cache(Case):
    def test_a_found_link_is_read_once_per_ttl(self):
        service = self.service()
        code = service.create(URL)
        reads = self.counting_reads(service)
        for _ in range(5):
            self.assertEqual(service.follow(code), (302, URL))
        self.assertEqual(len(reads), 1)
        self.clock.now += shortener.CACHE_TTL
        service.follow(code)
        self.assertEqual(len(reads), 2)

    def test_unknown_codes_are_cached_for_less_time(self):
        self.assertLess(shortener.MISSING_TTL, shortener.CACHE_TTL)
        service = self.service()
        reads = self.counting_reads(service)
        for _ in range(5):
            self.assertEqual(service.follow("nothing")[0], 404)
        self.assertEqual(len(reads), 1)
        self.clock.now += shortener.MISSING_TTL
        service.follow("nothing")
        self.assertEqual(len(reads), 2)

    def test_creating_removes_the_unknown_entry(self):
        service = self.service(make_code=offers("aaa"))
        reads = self.counting_reads(service)
        service.follow("aaa")
        service.follow("aaa")
        self.assertEqual(len(reads), 1, "the 404 was not cached")
        service.create(URL)
        self.assertEqual(service.follow("aaa"), (302, URL))

    def test_disable_is_late_only_in_another_process(self):
        here, there = self.service(), self.service()
        code = here.create(URL)
        here.follow(code)
        there.follow(code)
        here.disable(code)
        self.assertEqual(here.follow(code)[0], 410)
        self.clock.now += shortener.CACHE_TTL - 0.1
        self.assertEqual(there.follow(code)[0], 302,
                         "the other copy has no cache")
        self.clock.now += 0.1
        self.assertEqual(there.follow(code)[0], 410)

    def test_age_is_counted_from_before_the_read(self):
        service = self.service()
        code = service.create(URL)
        real = service.store.find

        def slow_find(wanted):
            row = real(wanted)
            self.clock.now += 3     # the answer is slow to arrive
            return row
        service.store.find = slow_find
        reads = self.counting_reads(service)
        service.follow(code)
        service.follow(code)
        self.assertEqual(len(reads), 1, "the row was not cached")
        self.clock.now += shortener.CACHE_TTL - 3
        service.follow(code)
        self.assertEqual(len(reads), 2)

    def test_the_cache_has_a_size_limit(self):
        cache = shortener.Cache(self.clock, size=3)
        for n in range(10):
            cache.put(f"c{n}", None, self.clock.now)
        self.assertEqual(len(cache.entries), 3)
        self.assertIsNone(cache.get("c9"))
        self.assertIs(cache.get("c0"), shortener.MISS)


class Step5Counting(Case):
    def total(self, service, code):
        return service.stats(code)["visits"]

    def with_visits(self, count):
        service = self.service()
        code = service.create(URL)
        for _ in range(count):
            service.follow(code)
        return service, code

    def test_visits_are_stored_by_day_at_the_flush(self):
        service, code = self.with_visits(3)
        self.assertEqual(self.total(service, code), 0)
        service.visits.flush()
        self.clock.now += 86400
        service.follow(code)
        service.follow(code, count=False)
        service.visits.flush()
        service.visits.flush()
        self.assertEqual(
            service.stats(code)["days"],
            {"2027-01-15": 3, "2027-01-16": 1})

    def test_a_lost_answer_does_not_count_twice(self):
        service, code = self.with_visits(3)
        real = service.visits.send
        sent = []

        def answer_lost(batch_id, counts):
            sent.append(batch_id)
            real(batch_id, counts)
            raise OSError("the answer was lost")
        service.visits.send = answer_lost
        with self.assertRaises(OSError):
            service.visits.flush()
        service.follow(code)

        def working(batch_id, counts):
            sent.append(batch_id)
            real(batch_id, counts)
        service.visits.send = working
        service.visits.flush()
        self.assertEqual(self.total(service, code), 4)
        self.assertEqual(sent[0], sent[1], "retry with the same id")
        self.assertNotEqual(sent[1], sent[2], "a new batch, new id")

    def failing_table(self, table):
        """Writing to one table fails during the first flush."""
        service, code = self.with_visits(3)
        # json() of a bad text is an error, so the insert fails.
        self.script(
            f"CREATE TRIGGER boom BEFORE INSERT ON {table} "
            "BEGIN SELECT json('disk trouble'); END")
        with self.assertRaises(sqlite3.Error):
            service.visits.flush()
        self.script("DROP TRIGGER boom")
        service.visits.flush()
        self.assertEqual(self.total(service, code), 3)

    def test_failure_at_the_counts_loses_nothing(self):
        self.failing_table("visits")

    def test_failure_at_the_batch_id_adds_nothing_twice(self):
        self.failing_table("batches")

    def test_a_crash_loses_only_what_was_not_flushed(self):
        service, code = self.with_visits(3)
        service.visits.flush()
        service.follow(code)
        service.follow(code)
        restarted = self.service()      # the memory is gone
        restarted.visits.flush()
        self.assertEqual(self.total(restarted, code), 3)

    def test_redirects_do_not_wait_for_a_flush(self):
        service, code = self.with_visits(1)
        started, finish = threading.Event(), threading.Event()
        done = threading.Event()
        real = service.visits.send

        def stuck(batch_id, counts):
            started.set()
            finish.wait(5)
            real(batch_id, counts)
        service.visits.send = stuck
        flusher = threading.Thread(
            target=service.visits.flush, daemon=True)
        flusher.start()
        self.assertTrue(started.wait(2), "flush() sent nothing")
        visitor = threading.Thread(
            target=lambda: (service.follow(code), done.set()),
            daemon=True)
        visitor.start()
        answered = done.wait(2)
        finish.set()
        flusher.join(5)
        visitor.join(5)
        self.assertTrue(answered, "the redirect waited")
        service.visits.send = real
        service.visits.flush()
        self.assertEqual(self.total(service, code), 2)

    def test_what_waits_has_a_limit(self):
        visits = shortener.Visits(lambda *batch: None, max_waiting=2)
        for code in ("a", "b", "c", "a"):
            visits.add(code, "2027-01-15")
        self.assertEqual(
            visits.current,
            {("a", "2027-01-15"): 2, ("b", "2027-01-15"): 1})
        self.assertEqual(visits.dropped, 1)


class Step6Idempotency(Case):
    def test_the_same_request_again_gives_the_first_link(self):
        self.serve(self.service())
        body = {"url": URL, "days": 3}
        first = self.call("POST", "/api/links", body, "k1")
        self.clock.now += 60
        again = self.call("POST", "/api/links", body, "k1")
        self.assertEqual((first[0], again[0]), (201, 201))
        self.assertEqual(first[2], again[2])
        other = self.call("POST", "/api/links", body, "k2")
        self.assertNotEqual(other[2], first[2])
        self.assertEqual(len(self.rows("SELECT * FROM links")), 2)

    def test_the_same_key_with_another_body_is_422(self):
        self.serve(self.service())
        self.call("POST", "/api/links", {"url": URL}, "k1")
        for body in ({"url": URL, "days": 1},
                     {"url": "https://example.com/other"}):
            status = self.call("POST", "/api/links", body, "k1")[0]
            self.assertEqual(status, 422)
        self.assertEqual(len(self.rows("SELECT * FROM links")), 1)

    def test_the_key_survives_a_restart(self):
        code = self.service().create(URL, key="k1")
        self.assertEqual(self.service().create(URL, key="k1"), code)

    def test_two_at_once_make_one_link(self):
        results = []
        second = threading.Thread(target=lambda: results.append(
            service.create(URL, key="k1")), daemon=True)

        def make_code():
            # The second request arrives while the first is in
            # the middle of creating.
            if second.ident is None:
                second.start()
                second.join(0.3)
            return shortener.random_code()
        service = self.service(make_code=make_code)
        first = service.create(URL, key="k1")
        self.assertIsNotNone(second.ident, "make_code was not used")
        second.join(10)
        self.assertEqual(results, [first])
        self.assertEqual(len(self.rows("SELECT * FROM links")), 1)


if __name__ == "__main__":
    unittest.main()
