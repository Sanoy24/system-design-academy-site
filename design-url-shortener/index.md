# Design: URL Shortener

> A complete URL shortener design, grown from one server: requirements, estimates, short codes and collisions, caching, analytics and failures.

Source: https://sanoy24.github.io/system-design-academy-site/design-url-shortener/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> A redirect that browsers may keep costs you almost nothing. One that always comes back to you can be counted and switched off.

A concert hall prints 200,000 posters. In one corner is a short address, `sho.rt/aZ3kP9x`. Whoever types it lands on the ticket page, whose real address is 140 characters long.

The program behind that corner looks like an afternoon's work: a table with two columns, one insert, one lookup. Now add what the poster needs. Nobody else may ever be given the same seven characters. The address must work on the night the database server dies. If the ticket page turns out to be a fraud, it must stop working within a minute. And the concert hall would like to know how many people came.

The table still has about two columns. The design is everything around it.

This is the first of the design projects. It follows [the method you know](https://sanoy24.github.io/system-design-academy-site/requirements/index.md) from the first question to the last trade-off, with every number worked out, every table written down and every request followed to its end. The finished system is a map in the middle of the chapter that you can use and break.

## What you will learn

By the end of this chapter you should be able to:

- Take a one-sentence request through all steps of a design, and give a reason for each decision.
- Grow an architecture from one server to its final form, adding a part only when a number asks for it.
- Choose how to make a short code, and calculate collisions, length and the chance of a guess.
- Follow every request through the finished system, and say what happens when any part stops.
- Write down the tables, cache entries and background jobs, not only the boxes.
- Count thousands of visits a second without making a visitor wait.
- Compare ways to make **unique IDs** on many machines: counters, blocks, Snowflake and UUIDs.
- Work out what the design costs, find the line that dominates, and say how it is run from day to day.
- Defend the design against the usual questions, and say what would make you change it.

You need [estimation](https://sanoy24.github.io/system-design-academy-site/estimation/index.md), [REST APIs](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md), [CDNs and multi-layer caching](https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/index.md) and [database scaling](https://sanoy24.github.io/system-design-academy-site/database-scaling/index.md). When an older idea returns, this chapter says in a sentence what it is. The links are there if you want all of it again.

## Start with a cloakroom

At a theatre you hand over a coat and get a ticket with a number. The ticket is small and the coat is large. The attendant finds the coat by the number, without knowing you.

Three rules make it work. No two coats share a number. The rail is in order of number, so finding is quick. And holding the ticket is enough: whoever shows it gets the coat.

The comparison breaks in two places. A coat is collected once, but a link is opened again and again, so finding matters far more than storing. And a cloakroom reuses its numbers the next evening. A short link is printed on paper, so a number given out again sends people to a stranger's coat.

## Your turn first

You learn design by deciding, and a finished answer hides the decisions. Take 30 to 45 minutes with the problem below before you read on. Then compare: a different answer with a good reason is worth more than the same answer without one.

*Try this design yourself first: https://sanoy24.github.io/system-design-academy-site/design/#url-shortener*

## Understand the problem

The request is: "People paste a long address and get a short one. Anyone who opens the short address is sent to the long one." The brief adds four facts: 50 million new links a month, 100 visits for each, links work for five years, and owners want to see how often a link was opened.

That leaves gaps. Each question below could change the design, which is the reason to ask it.

| Question | Answer we assume | What it changes |
|---|---|---|
| Can an owner change the target later? | No, only disable the link | How long answers may be cached |
| Are short links secret? | No, anyone may open one | Length of the code, and what we promise |
| Must the count be exact? | No. A crash may lose a few seconds of visits | Whether a visit waits for a write |
| Do two people with the same long address share a link? | No, each has their own count | Rules out codes made from the address |
| Who may create links? | Signed-in users | Limits, and whom to block for abuse |

**Functional requirements**, what it does: create a link, redirect a visitor, show visits per day, disable a link, expire it after five years.

**Non-functional requirements**, how well:

- **Redirects are available 99.99% of the time, creating 99.9%.** They differ on purpose. If creating fails, one person tries again later. If redirects fail, every poster, message and email that holds a link is broken at once.
- **A redirect takes under 50 ms in our servers at the 99th percentile**, because it is a delay added before the page the visitor wants.
- **A link we confirmed is never lost**, and its code is never given to someone else.
- **A disabled link stops within a minute.**

Out of scope: custom names, QR codes, teams and billing. Say so aloud, so that nobody assumes them.

## Estimate the size

Save this as `capacity.py`. The two sizes on disk are measured below, not guessed. The peak factor and the number of active days are assumptions, marked as such.

```python
MONTH = 30 * 86_400                # seconds
NEW = 50_000_000                   # links a month
VISITS = 100                       # for each new link
MONTHS = 60                        # links live five years
PEAK = 3                           # assumed: peak over average

creates = NEW / MONTH
visits = NEW * VISITS / MONTH
links = NEW * MONTHS
for name, rate in ("creates", creates), ("visits", visits):
    print(f"{name:9} {rate:7,.0f}/s average "
          f"{rate * PEAK:7,.0f}/s peak")
print(f"links kept after five years: {links / 1e9:.1f} billion")

LINK, DAY_ROW = 231, 92            # bytes on disk, from size.sql
one = links * LINK
print(f"links     {one / 1e9:7,.0f} GB, three copies "
      f"{3 * one / 1e12:.1f} TB")

ACTIVE_DAYS = 10                   # assumed: days with a visit
rows = NEW * ACTIVE_DAYS * 3       # kept for three months
print(f"day rows  {rows * DAY_ROW / 1e9:7,.0f} GB for "
      f"{rows / 1e9:.1f} billion rows")
raw = NEW * VISITS * 100 * MONTHS  # 100 bytes for each visit
print(f"one row per visit, kept five years: {raw / 1e12:.0f} TB")
out = visits * PEAK * 500           # 500 bytes for each answer
print(f"redirects out: {out / 1e6:.1f} MB/s at the peak")
```

```text
creates        19/s average      58/s peak
visits      1,929/s average   5,787/s peak
links kept after five years: 3.0 billion
links         693 GB, three copies 2.1 TB
day rows      138 GB for 1.5 billion rows
one row per visit, kept five years: 30 TB
redirects out: 2.9 MB/s at the peak
```

Read the result as a designer:

- **Creating is tiny.** At 58 a second, any database will do. We do not need a clever system for writing links.
- **Redirects are moderate.** About 5,800 a second at the peak, 100 reads for each write. That is the path to make fast and hard to break.
- **The links fit on one machine.** 693 GB is large, but it is one server's disk, not a cluster.
- **Counting can become the largest part.** One row for each visit would reach 30 TB, over 40 times the links. The feature that sounded like an extra would decide the cost, so it needs its own design.

The sizes come from this script, `size.sql`, run on PostgreSQL 18. It loads a million links with targets of 120 characters, and one day of visits for each.

```sql
DROP TABLE IF EXISTS links, visits;
CREATE TABLE links (
  code       text PRIMARY KEY,
  owner_id   bigint NOT NULL,
  target     text,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  disabled   boolean NOT NULL DEFAULT false
);
CREATE TABLE visits (
  code text   NOT NULL,
  day  date   NOT NULL,
  n    bigint NOT NULL,
  PRIMARY KEY (code, day)
);
CREATE FUNCTION pg_temp.code() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    || 'abcdefghijklmnopqrstuvwxyz', 1 + floor(random() * 62)::int,
    1), '') FROM generate_series(1, 7)
$$;
INSERT INTO links
SELECT pg_temp.code(), n % 40000,
       'https://example.com/' || repeat('x', 100),
       timestamptz '2026-01-01' + n * interval '1 second',
       timestamptz '2031-01-01' + n * interval '1 second'
FROM generate_series(1, 1000000) AS n
ON CONFLICT DO NOTHING;
INSERT INTO visits
SELECT code, date '2026-01-01', 3 FROM links;

SELECT relname, round(pg_table_size(oid) / 1e6, 1) AS table_mb,
       round(pg_indexes_size(oid) / 1e6, 1) AS index_mb
FROM pg_class WHERE relname IN ('links', 'visits') ORDER BY 1;
```

One run. Yours may vary slightly:

```text
 relname | table_mb | index_mb
---------+----------+----------
 links   |    199.9 |     30.7
 visits  |     52.2 |     39.9
```

A link costs 231 bytes with its index, and a day of visits 92 bytes. Real targets vary in length, so measure your own.

## Define the API

Five requests are enough. Here is each one in full, because the details of an API are decisions too.

**Create a link.**

```http
POST /api/links HTTP/1.1
Host: api.sho.rt
Authorization: Bearer ...
Idempotency-Key: 5f0c9d1e
Content-Type: application/json

{"url": "https://tickets.example/hall/2027/spring?seat=any"}
```

```http
HTTP/1.1 201 Created
Location: https://api.sho.rt/api/links/aZ3kP9x
Content-Type: application/json

{"code": "aZ3kP9x",
 "short_url": "https://sho.rt/aZ3kP9x",
 "expires_at": "2031-12-26T10:00:00Z"}
```

**Open a link.** The one that visitors use, on its own domain:

```http
GET /aZ3kP9x HTTP/1.1
Host: sho.rt
```

```http
HTTP/1.1 302 Found
Location: https://tickets.example/hall/2027/spring?seat=any
Cache-Control: no-store
```

**See the visits, list your links, disable one.**

```http
GET /api/links/aZ3kP9x/stats HTTP/1.1

{"code": "aZ3kP9x", "total": 1550, "as_of": "2026-12-27T09:59:55Z",
 "days": [{"day": "2026-12-26", "visits": 1200},
          {"day": "2026-12-27", "visits": 300}]}
```

```http
GET /api/links?limit=20&after=... HTTP/1.1
DELETE /api/links/aZ3kP9x HTTP/1.1
```

The list uses [cursor paging](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md): `after` holds the position of the last link you saw, so new links do not shift the pages.

And when it does not work:

| Status | When | What the caller should do |
|---|---|---|
| 400 | The target is not acceptable | Fix it. A retry will not help |
| 401, 404 | Not signed in, or not your link | Sign in. We do not say that a link of someone else exists |
| 422 | A used `Idempotency-Key` with a different body | Fix the program that sent it |
| 429 | Too many requests | Wait as long as `Retry-After` says |
| 503 | We cannot store it now | Try again with the **same** key |
| 404, 410 on a visit | Unknown code, or a link that has ended | Show a page that says which |

Three details matter.

**A repeated create must not make a second link.** If the answer is lost, the client asks again. Without protection it gets another link, prints one and watches the count of the other. An **idempotency key** is a name that the client makes up for one piece of work and sends with every try. We store it together with the link, and [a repeat gets the first link](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md).

**404 and 410 say different things.** RFC 9110 describes 410 as [a resource that is no longer available, where the condition is likely to be permanent](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.11). A visitor with an expired poster deserves to read that the link has ended, not that they mistyped it.

**The count carries its own time.** `as_of` says how fresh it is. Counts run some seconds behind, and an owner who knows that does not report it as a fault.

## Make the short code

This is the decision people remember the problem for. A code must be short, unique, and safe to put in a URL.

The alphabet first. Digits and both cases of letters give 62 characters, so a number written with them is in **base62**. RFC 3986 lists [four more characters that never need escaping](https://www.rfc-editor.org/rfc/rfc3986.html#section-2.3): `-`, `.`, `_` and `~`. We leave them out. A full stop at the end of a link in a sentence is often taken for punctuation. If people will read codes aloud or type them from paper, it can be worth dropping lookalikes such as `0`, `O`, `l` and `I` as well, and accepting a slightly smaller space.

Seven base62 characters give 62⁷, about 3.52 million million codes. There are three common ways to pick one.

**Hash the long address.** Take a hash such as SHA-256 of the address and keep seven characters. The same address then always gives the same code. That sounds elegant and breaks a requirement: two owners would share one link, one count and one "disable" button. It does not even avoid collisions, because cutting the hash to seven characters throws away nearly all of its strength. You would add something random to fix both, and then the hash does nothing.

**Count.** Take 1, 2, 3 from the database and write each in base62. No collision is possible. But codes are neighbours: whoever has `3H1h2j` can open `3H1h2k` and `3H1h2l`, and read everyone's newest links. And anyone who creates a link today and another tomorrow can subtract, and knows your sales.

**Pick at random.** Draw seven characters from a secure random source. Codes say nothing about each other. The price is that a draw may hit a code that is taken, and then you draw again.

How often does that happen? Save this as `codes.py`:

```python
import random
import string

ALPHABET = (string.digits + string.ascii_uppercase
            + string.ascii_lowercase)
LINKS = 3_000_000_000


def encode(n):
    out = ""
    while True:
        n, digit = divmod(n, 62)
        out = ALPHABET[digit] + out
        if n == 0:
            return out


print("counter:", *(encode(LINKS - n) for n in (3, 2, 1)))
print("largest 64-bit number:", encode(2**64 - 1))

print("\nlength        codes  retry at 3 billion  one guess in")
for length in (6, 7, 8, 10):
    space = 62**length
    print(f"{length:6} {space:12.3g} {LINKS / space:19.4%} "
          f"{space / LINKS:13,.0f}")

# A small copy of the real thing: 4 characters, 100,000 links.
rng = random.Random(7)
space, n = 62**4, 100_000
taken, retries = set(), 0
for _ in range(n):
    while (code := rng.randrange(space)) in taken:
        retries += 1
    taken.add(code)
print(f"\n4 characters, {n:,} links: {retries} retries, "
      f"formula says {n * n / (2 * space):.0f}")
print(f"7 characters, 3 billion links: formula says "
      f"{LINKS**2 / (2 * 62**7):,.0f} retries")
```

```text
counter: 3H1h2j 3H1h2k 3H1h2l
largest 64-bit number: LygHa16AHYF

length        codes  retry at 3 billion  one guess in
     6     5.68e+10             5.2817%            19
     7     3.52e+12             0.0852%         1,174
     8     2.18e+14             0.0014%        72,780
    10     8.39e+17             0.0000%   279,766,455

4 characters, 100,000 links: 326 retries, formula says 338
7 characters, 3 billion links: formula says 1,277,823 retries
```

The arithmetic behind the table:

- **A retry.** With 3 billion codes taken out of 3.52 million million, a new draw hits a taken one with probability 0.085%, about once in 1,174 creations. One more insert, once in a thousand times, is nothing.
- **All retries together.** The chance grows as the space fills, so the expected total after n links in a space of N is about n²/2N. The small experiment, with 4 characters, agrees with the formula: 326 against 338. For us it is 1.3 million in five years, or 30 an hour.

People often ask "how likely is one collision?" and find that it is nearly certain. This is the **birthday problem**: among only 23 people, two probably share a birthday, because every pair counts. It is the wrong question here. Collisions will happen every day, and what matters is that each is **noticed** and costs little.

`codes.py` uses Python's `random` with a fixed seed, so that you get the same numbers. **The service must not.** Whoever sees enough output of such a generator can calculate what comes next. Use the `secrets` module, which Python provides [for exactly this difference](https://docs.python.org/3/library/secrets.html).

**Our choice: random, seven characters.** Six would work too, but one draw in 19 would be a retry, and one guess in 19 would open somebody's link. The last column is about guessing, and it depends only on how full the space is. A counter that is scrambled with a secret key also hides the order and never collides, yet a guess succeeds just as often.

So be honest in the product: **a short link is public**. One guess in 1,174 finds a live link, and a script at 100 guesses a second would find one every 12 seconds. Rate limits slow it, but do not turn a seven-character code into a password. For private documents use a long random value, 22 base62 characters are more than 128 bits, and still check who is asking.

### Let the database decide who owns a code

To avoid a taken code, many programs look first and insert if nothing is found. Between the two steps, another server can do the same. Save this as `claim.py`. Two servers draw the same code at the same moment, first with "look, then insert", then with a primary key as the judge.

```python
import sqlite3
import tempfile
import threading
from pathlib import Path


def look_then_insert(db, code, target, both_looked):
    found = db.execute("SELECT 1 FROM links WHERE code = ?",
                       (code,)).fetchone()
    both_looked.wait()                  # the unlucky moment
    if found:
        return False
    db.execute("INSERT INTO links VALUES (?, ?)", (code, target))
    return True


def insert_and_see(db, code, target, both_ready):
    both_ready.wait()
    done = db.execute("INSERT INTO links VALUES (?, ?) "
                      "ON CONFLICT DO NOTHING", (code, target))
    return done.rowcount == 1           # 0: the code was taken


def run(name, column, claim):
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "links.db"
        db = sqlite3.connect(path, autocommit=True)
        db.execute(f"CREATE TABLE links ({column}, target TEXT)")
        barrier, results = threading.Barrier(2), []

        def server(target):
            own = sqlite3.connect(path, autocommit=True, timeout=10)
            results.append(claim(own, "aZ3kP9x", target, barrier))
            own.close()

        threads = [threading.Thread(target=server, args=(t,))
                   for t in ("a.example", "b.example")]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        rows = db.execute("SELECT count(*) FROM links").fetchone()[0]
        db.close()
        print(f"{name}: {results.count(True)} told 'yours', "
              f"{rows} rows")


run("look, then insert", "code TEXT", look_then_insert)
run("insert, then see ", "code TEXT PRIMARY KEY", insert_and_see)
```

```text
look, then insert: 2 told 'yours', 2 rows
insert, then see : 1 told 'yours', 1 rows
```

In the first version both servers were told that the code is theirs, and one poster now leads to the other owner's page. The gap between looking and inserting is only closed when **one** step does both. The [primary key](https://sanoy24.github.io/system-design-academy-site/relational-sql/index.md) does: the second insert changes no row, the server sees 0, and draws again.

```sql
INSERT INTO links (code, owner_id, target, created_at, expires_at)
VALUES ($1, $2, $3, now(), now() + interval '5 years')
ON CONFLICT (code) DO NOTHING;
```

Set a limit, such as five tries. Five misses in a row are about as likely as 1 in 2 million billion when 0.085% of the space is full. If it happens, something is broken, for example a random source that repeats itself, and an error with an alarm is better than an endless loop.

## Grow the design, one problem at a time

A finished diagram hides the most useful part: why each box is there. So start with the least that works, find what breaks first, and add only what repairs it. New parts are outlined in amber.

### Stage 1: one server and one database

```mermaid
flowchart LR
  V[Browser] --> A[App server]
  A --> D[(Database)]
```

1. The browser asks for `/aZ3kP9x`.
2. The app server looks the code up in the database, by primary key.
3. It answers 302 with the target.

This is a complete shortener. Suppose a load test finds that one app server answers 1,500 requests a second within our 50 ms. With peaks at three times the average, that is 500 a second on average, or 1.3 billion visits a month: a quarter of our brief. Many real products never outgrow this picture. If yours is one of them, stop here.

**What breaks first?** The peak is 5,800 a second, about four times what the server can do. And if it crashes, every poster is dead.

### Stage 2: several app servers

```mermaid
flowchart LR
  V[Browser] --> L[Load balancer]:::new
  L --> A[App servers<br/>6, in 3 zones]:::new
  A --> D[(Database)]
```

A **load balancer** spreads requests over the healthy servers and [stops using one that fails its checks](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md). That works only because the app servers are **stateless**: nothing in them must survive, so any of them can answer any request.

How many? They stand in three **zones**, which are data centres that fail separately. If one zone is lost, the other two must carry everything, so [each server may run at only two thirds](https://sanoy24.github.io/system-design-academy-site/estimation/index.md#headroom-and-losing-a-zone) of its limit: 1,000 a second. 5,800 needs 6. After losing a zone, four servers carry up to 6,000.

**What breaks next?** The database is one machine. Our target of 99.99% allows 53 minutes of failure **a year**. Restoring 693 GB from a backup at 200 MB/s takes 58 minutes, once.

### Stage 3: copies of the links

```mermaid
flowchart TB
  A[App servers] -->|"create, disable"| P[(Primary)]
  A -->|"look up"| R[(2 replicas)]:::new
  P -.->|"every change"| R
```

1. All writes go to the **primary**.
2. It streams each change to two **replicas**, in other zones.
3. Lookups go to the replicas. They keep working while the primary is away.
4. If the primary dies, a replica takes its place, usually within a minute or so.

By default a primary confirms a write before any replica has it. A crash at that moment would lose a link that somebody has just printed. So we use [quorum commit](https://sanoy24.github.io/system-design-academy-site/replication/index.md#quorum-commit): the primary waits until **one** of the two replicas has the change on disk. In PostgreSQL that is one line:

```text
synchronous_standby_names = 'ANY 1 (links2, links3)'
```

The price is one round trip between zones for each creation, a millisecond or two, 58 times a second. The other price is less obvious: if **both** replicas are away, the primary cannot confirm anything, and creating stops. That is why there are two.

**What breaks next?** Measure before you answer. With the million links from `size.sql`, PostgreSQL 18 in a container on a laptop with 14 logical processors answered about **48,700 lookups a second**, at 0.33 ms each, with 16 connections from `pgbench`. Every lookup even read a second table to pick its code. We need 5,800. So speed is not a problem yet.

But the test was kind: a million links fit in memory. Ours are 3 billion. The index on the code alone will be about 92 GB, and a lookup that is not in memory costs one or two reads from disk. At the peak that could be over 10,000 random reads a second. A good SSD can do that, with little to spare, and a backup or one more index eats the rest.

### Stage 4: remember popular links

```mermaid
flowchart TB
  A["App servers<br/>+ own memory, 10 s"]:::new -->|"1"| C[("Redis, 1 h")]:::new
  A -->|"2: if not there"| R[(2 replicas)]
  A -->|"create, disable"| P[(Primary)]
```

Links are not visited evenly. A link is busy in its first days, and then nearly silent. So a small part of the data gets most of the visits, and that part fits in memory. Room for 10 million links at an assumed 400 bytes each is 4 GB: one small Redis.

This is **cache-aside**: the app server looks in the cache, and on a miss reads the database and stores what it found. There are two layers:

1. **The memory of each app server**, for 10 seconds. It costs nothing to ask, and it protects Redis from one very popular link.
2. **Redis**, shared by all servers, for an hour.

Watch the real [hit ratio](https://sanoy24.github.io/system-design-academy-site/caching-basics/index.md), the share of lookups that a cache answers. That a few links get most visits is an assumption until you have traffic. And because [a cache must never be the only thing that keeps you up](https://sanoy24.github.io/system-design-academy-site/caching-patterns/index.md#cache-down-must-not-mean-site-down), load-test the two replicas with Redis switched off.

**What breaks next?** Nothing yet counts the visits. The obvious way, `UPDATE visits SET n = n + 1` during the redirect, turns 5,800 cheap reads a second into 5,800 writes on the one machine that must accept all writes, and makes each visitor wait for one.

### Stage 5: count on the side

```mermaid
flowchart TB
  A[App servers<br/>add up in memory]:::new -->|"look up, create"| L[(Redis and<br/>the links database)]
  A -.->|"sums, every 5 s"| S[(Visits database)]:::new
```

Each app server adds up visits in memory and sends the sums every five seconds. The dashed line means that nobody waits for it. The visits have **their own database**, for two reasons. Their heavy writing cannot slow down the lookups that every visitor needs. And it can fail without anyone but the owners noticing.

There is no message queue. Five-second sums from memory do the job at this size, and the brief accepts a small loss. [A section below](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#what-if-owners-want-countries-and-devices) shows when a queue becomes right.

**What breaks next?** One link posted by a celebrity. All its visits have the same answer, but our servers must still give it 40,000 times a second, and six of them can give 9,000. The worked example does this calculation in full.

### Stage 6: answer at the edge, and clean up at night

```mermaid
flowchart TB
  V[Browser] --> E[CDN]:::new
  E --> L[Load balancer]
  L --> A[App servers]
  A --> D[("Redis, links,<br/>visits")]
  W[Worker]:::new -->|"jobs"| D
```

Two parts are left.

A **CDN**, a network of servers close to visitors, goes in front of everything. It ends the encrypted connection near the visitor and absorbs attacks. For the few links that are very busy, it also keeps the answer for 45 seconds.

A **worker** does what nobody waits for: it removes the targets of expired links, adds old daily counts to totals, repairs the cache, reads the CDN's logs, and checks old targets for fraud.

## The finished design

This is the whole system, and it runs. Press **Step** to follow a link from its creation to its end, one hop at a time. The buttons above the map send your own requests, and the buttons in the parts stop them.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/design-url-shortener/*

Predict, then try. Press **Reset** before each one.

1. Create a link and visit it twice. Which parts does the second visit not touch?
2. Create a link, visit it, disable it, and visit it at once. What does the browser get, and why is that not a fault? Now wait a minute and visit again.
3. Create a link. Stop **Redis**, then the **replicas**, then the **primary**. After each stop, wait a minute, so that the app servers forget their copy, and visit. When does the visitor first see an error?
4. Start again and create a link. Stop only the **replicas** and create another one. The primary is healthy, so why does it fail?
5. Visit three times, stop the **visits database**, and send the counts. Start it and send them again. What is stored? Then visit twice, crash an app server, and send again.
6. Set the link to **Busy** and visit it five times. Which part answers, and who counts?
7. Stop **Redis** and disable a link. What is the owner told? Visit it. Then start Redis and visit after a minute.

In number 3, visits work **until the last copy is gone**, so only the third stop hurts. Try it again without waiting: even then the visit works, from the memory of the app servers, for up to 10 seconds. In the app servers' part, a number such as `+2` means two visits counted in memory and not stored yet.

### What each part does

| Part | Its job | What it holds | How many |
|---|---|---|---|
| CDN | Ends TLS near the visitor, absorbs floods, keeps answers of busy links | Copies, 45 s | A service |
| Load balancer | Sends each request to a healthy app server | Nothing | A service, in all zones |
| App servers | Check, decide, answer, count | Copies, 10 s, and up to 5 s of counts | 6 |
| Redis | Remembers popular links | Copies, 1 h, and rate limit counters | 1, and 1 standby |
| Links primary | Decides who owns a code, accepts writes | **The truth** about links | 1 |
| Links replicas | Answer lookups, take over | A full copy each | 2 |
| Visits database | Stores counts | **The truth** about visits | 1, and 1 standby |
| Worker | Jobs that nobody waits for | Nothing | 1, restarted if it dies |

Read the third column again: only two rows say "the truth". Everything else can be lost and built again, which is why losing it is never a disaster.

That is 14 machines and two rented services. Each links database needs about 1.2 TB of disk after five years. `size.sql` gave 231 bytes for a link. The two larger indexes that we add below bring it to 285 when measured in the same way, so 855 GB, and we keep 30% free. (`size.sql` is a first sketch with a `disabled` flag. The final table stores the time of disabling, which takes no space while it is empty, and measured 9 bytes less. We keep the larger number.)

### Where the parts stand

```mermaid
flowchart TB
  subgraph A[Zone A]
    a1[App 1 and 2] ~~~ a2[(Links primary)] ~~~ a3[(Redis standby)]
  end
  subgraph B[Zone B]
    b1[App 3 and 4] ~~~ b2[(Links replica)] ~~~ b3[(Visits)]
  end
  subgraph C[Zone C]
    c1[App 5 and 6] ~~~ c2[(Links replica)] ~~~ c3[(Redis)] ~~~ c4[(Visits standby)]
  end
```

Every kind of part stands in at least two zones, and the main ones are spread, so that no zone holds everything important. Go through it with a finger over one zone:

- **Without A:** four app servers, two full copies of the links. Creating pauses until a replica is promoted. Redirects go on.
- **Without B:** four app servers, the primary and one replica, so creating goes on. Counts wait until the standby takes over.
- **Without C:** the same, with an empty or slightly old cache for a while. The replica and the primary's zone carry the lookups.

In each case the app servers left can carry the peak. **This check is what "highly available" means.** Two copies in one zone would not pass it.

## Follow each request

The map shows where a request goes. These drawings show the order, and who waits for whom.

### Creating a link

```mermaid
sequenceDiagram
  participant A as App server
  participant P as Primary
  participant R as A replica
  participant C as Redis
  Note over A: check account, limit, target
  A->>P: insert link and key
  P->>R: the change
  R-->>P: on disk
  P-->>A: committed
  A->>C: SET, 1 hour
  Note over A: answer 201
```

1. The app server checks that the account may create links and is under its limit, then [the target itself](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#security-and-abuse).
2. It draws a code and inserts the link and the idempotency key **in one transaction**, so that both are stored or neither.
3. The primary waits for one replica.
4. Only now is the link real. The app server writes it to Redis, so that it works at once, even if the other replica is a second behind.
5. It answers 201. If Redis did not answer, it does so all the same: a cache is a help, not a promise.

What if the app server dies between 3 and 5? The link exists, and the client never heard of it. It tries again with the same key, and the transaction finds the first one:

```sql
BEGIN;
INSERT INTO links (code, owner_id, target)
VALUES ($1, $2, $3) ON CONFLICT (code) DO NOTHING;
-- 0 rows: the code is taken. Draw another and repeat this line.

INSERT INTO create_requests (owner_id, key, body_hash, code)
VALUES ($2, $4, $5, $1) ON CONFLICT DO NOTHING;
-- 0 rows: this request was handled before. ROLLBACK, read the
-- stored row, and answer with its code, or 422 if the body differs.
COMMIT;
```

If two tries with one key arrive together, the second insert of the key **waits** until the first transaction ends, and then finds the row. The primary key does the work of a lock.

The same helps with a hidden case. When no replica confirms, the app server gives up and answers 503, but the primary [may already have stored the link itself](https://sanoy24.github.io/system-design-academy-site/replication/index.md). So 503 means "not confirmed", not "did not happen", and a retry with the same key is right in both cases.

### Opening a link

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as App server
  participant C as Redis
  participant R as Replica
  B->>A: GET /aZ3kP9x
  Note over A: right shape? own memory?
  A->>C: GET
  alt Redis has it
    C-->>A: target, or "disabled"
  else it does not
    A->>R: SELECT by code
    R-->>A: row
    A->>C: SET NX, 1 hour
  end
  A-->>B: 302, 404 or 410
  Note over A: add 1 in memory
```

1. The server first checks the shape: seven characters, all from the alphabet. Anything else is a 404 without any lookup.
2. It asks its own memory, then Redis, then a replica, and stops at the first that knows.
3. It compares the expiry time with its own clock on **every** visit. Copies can be old, so the copy carries the time with it.
4. It answers, and adds one to a number in memory. The visitor does not wait for the count.

Where does the time go? Assume 1 ms between machines in a region. From its own memory the server answers in well under a millisecond, from Redis in about 1 to 2, from a replica in 3 to 5. Our target of 50 ms leaves room for a slow disk read. For the visitor, the network outside matters more: from Sydney to Virginia one round trip takes, say, 200 ms.

What if Redis is **slow** and does not fail? Then every visit waits for it, and the servers fill up with waiting requests. So a lookup in Redis gets a **timeout** of about 20 ms, and after several failures in a row a [circuit breaker](https://sanoy24.github.io/system-design-academy-site/containing-failure/index.md) skips Redis for a few seconds.

### Disabling a link

```mermaid
sequenceDiagram
  participant A as App server
  participant P as Primary
  participant C as Redis
  participant O as Other servers
  A->>P: disabled_at = now()
  P-->>A: committed
  A->>C: SET "disabled"
  Note over A: answer 204
  Note over O: old copy, up to 10 s
```

The database first, then Redis. If it were the other way round and the database write failed, the cache would say "disabled" for an hour and then the link would come back to life.

### Keep the caches honest

Two caches of our own hold each popular link: the memory of an app server, for 10 seconds, and Redis, for an hour. How long can a disabled link still work? If nothing told Redis, over an hour. So creating and disabling also write to Redis, after the database has committed. The details decide whether it works.

**Do not delete on disable. Write "disabled".** Deleting leaves a gap. A server that missed a moment ago may have read the old row from a replica that is behind. It then stores the old target in the empty place, for an hour. This is [a race you have met](https://sanoy24.github.io/system-design-academy-site/invalidation-consistency/index.md). So:

- Disabling sets the entry to "disabled", whatever is there.
- A server that fills the cache after a miss uses `SET ... NX`, which stores only if nothing is there. An old value can never replace "disabled".

After an hour the entry expires, and by then the replica has long caught up. If it could be an hour behind, you should have been woken long before.

**Unknown codes** are stored as "not found" for 30 seconds, also with `NX`, so that a mistyped address in a popular post does not reach the database each time. Creating a link writes its entry without `NX`, so it replaces such a "not found", and a new link works at once even if the replicas lag.

Add it up: a disabled link works for at most 10 more seconds, from app server memory, **if** the write to Redis succeeded. If it failed, the server tries again, and tells the owner "disabled, may take up to an hour" instead of claiming success. That sentence in the interface is part of the design.

**Two moments remain in which nobody tries again.** The server may die after the commit and before the write to Redis. Or Redis itself fails over: it copies to its standby [with a small delay](https://redis.io/docs/latest/operate/oss_and_stack/management/replication/), so the standby that takes over may never have received the "disabled". In both, Redis says "on", everything looks healthy, and a fraudulent link works for up to an hour. So the worker [writes all recent disables again](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#the-jobs-of-the-worker) every 30 seconds. That adds up to 40 seconds in the worst of these cases, inside our minute. For a busy link the CDN's copy could add 45 more, so the worker repeats the purge there as well. **When two stores must agree, trust the one that holds the truth, and repair the other from it, again and again.**

**Many misses at once.** When the entry of a popular link expires, hundreds of requests can miss in the same instant and all ask the database. This is a [cache stampede](https://sanoy24.github.io/system-design-academy-site/caching-patterns/index.md). Let each app server have only one lookup in progress for a code, while its other requests for that code wait for the answer. Then the database sees at most six.

Here is the race again, as a drawing. It is the reason for `NX`:

```mermaid
sequenceDiagram
  participant S as Server 2
  participant R as Replica, behind
  participant C as Redis
  participant T as Server 1
  S->>R: SELECT
  R-->>S: old row, "on"
  T->>C: SET "disabled"
  S->>C: SET NX "on"
  C-->>S: refused, there is a value
```

Server 2 read the old row before the change reached its replica. It is slow, and writes to Redis **after** server 1. With a plain `SET`, or if server 1 had only deleted the entry, the fraudulent link would work for another hour.

### 301 or 302?

Both send the browser to the address in `Location`. The difference is what the browser remembers.

- **301 Moved Permanently** is [heuristically cacheable](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.4.2). If you say nothing else, a browser may keep it and go straight to the target next time, without asking you.
- **302 Found** says that the address [might be altered on occasion](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.4.3), so clients should keep using the short one. It is stored only if you say so.

With a plain 301, a returning visitor is faster, and invisible. Worse, the link cannot be called back: disable a fraudulent link, and browsers that remember it still go there. We need the count and the off switch, so:

```http
HTTP/1.1 302 Found
Location: https://tickets.example/hall/2027/spring?seat=any
Cache-Control: no-store
```

The status alone is not the whole decision. The header decides, and it can turn a 301 into something short-lived as well. On 26 December 2026 we asked for a bit.ly link with `curl -I`, and the answer was a **301 with `Cache-Control: private, max-age=90`**: the browser may remember it for 90 seconds, and no shared cache may.

Send `no-store` with 404 and 410 too. Both are [cacheable by default](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.1), and a remembered 404 would hide a link that is created a minute later.

## Store the data

Start from the questions the system must answer, each with its frequency:

| Question | How often | Answered by |
|---|---|---|
| The target of a code | 5,800 a second | Primary key of `links` |
| Was this create handled before? | 58 a second | Primary key of `create_requests` |
| Visits of a code, per day | When an owner looks | Primary key of `visits` |
| My links, newest first | When an owner looks | Index `links_by_owner` |
| Which links have expired? | Once a night | Index `links_to_clean` |
| What was disabled in the last hour? | Every 30 seconds | Index `links_disabled` |

Every question has an index that answers it, and there is no index without a question. That is the whole method.

### The links database

```sql
CREATE TABLE links (
  code       text PRIMARY KEY CHECK (code ~ '^[0-9A-Za-z]{7}$'),
  owner_id   bigint NOT NULL,
  target     text,                -- NULL once the link has expired
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '5 years',
  disabled_at timestamptz         -- NULL while the link works
);
-- "My links, newest first"
CREATE INDEX links_by_owner ON links (owner_id, created_at DESC);
-- "What has expired and still has a target?"
CREATE INDEX links_to_clean ON links (expires_at)
  WHERE target IS NOT NULL;
-- "What was disabled just now?"
CREATE INDEX links_disabled ON links (disabled_at)
  WHERE disabled_at IS NOT NULL;

CREATE TABLE create_requests (
  owner_id   bigint NOT NULL,
  key        text   NOT NULL,     -- the Idempotency-Key
  body_hash  bytea  NOT NULL,     -- to notice a different body
  code       text   NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, key)
);
```

A few rows of `links`, with the targets shortened:

```text
 code    | owner_id | target               | expires_at | disabled_at
---------+----------+----------------------+------------+------------
 aZ3kP9x |     1042 | https://tickets.e... | 2031-12-26 |
 Qm81TbR |     1042 | https://shop.exam... | 2031-12-20 | 2026-12-27
 7yWcE2k |      311 |                      | 2025-01-09 |
```

The first works. The second is disabled: its target is kept, because the owner may ask why. The third has expired: its target is gone and **its code remains**.

**Why keep it?** If the row were deleted, the random generator could draw that code again, and an old poster would lead to a new owner's page. This is no rare event, as exercise 2 shows.

**Why a partial index?** `links_to_clean` holds only rows that still have a target. A cleaned link leaves it, so the nightly job never looks at the same link twice, and the index does not grow with links that ended years ago.

**Why PostgreSQL?** We need a primary key that judges races, a transaction over two tables, and a few ordinary indexes, for 58 writes a second. Any relational database does this. A [key-value store](https://sanoy24.github.io/system-design-academy-site/key-value-document/index.md) can do the first lookup just as well, and earns its place when one machine is no longer enough. The section on other designs compares them.

### The visits database

```sql
CREATE TABLE visits (
  code text   NOT NULL,
  day  date   NOT NULL,
  n    bigint NOT NULL,
  PRIMARY KEY (code, day)
) PARTITION BY RANGE (day);
CREATE TABLE visits_2026_12 PARTITION OF visits
  FOR VALUES FROM ('2026-12-01') TO ('2027-01-01');

CREATE TABLE visit_totals (       -- everything older than the days
  code text PRIMARY KEY,
  n    bigint NOT NULL
);
CREATE TABLE batches (
  id        text PRIMARY KEY,     -- 'app3-9f21c0-1841'
  stored_at timestamptz NOT NULL DEFAULT now()
);
```

`visits` has one row for each link and day. It is **partitioned** by month: one table to the outside, one piece of storage for each month inside. Old months can then be removed in an instant, where a `DELETE` of a hundred million rows would take hours and leave holes.

An owner's statistics are the total of the old months plus the recent days. For our link, that is 50 + 1,200 + 300 = 1,550.

### What is in Redis

| Key | Value | Kept |
|---|---|---|
| `link:aZ3kP9x` | target and expiry time | 1 hour |
| `link:Qm81TbR` | `disabled` | 1 hour |
| `link:0000000` | `none`: no such code | 30 seconds |
| `limit:create:1042` | creations of this account | 1 minute |
| `limit:404:203.0.113.9` | misses of this address | 1 minute |

Everything has an expiry time, so nothing can stay wrong for ever. When memory is full, Redis removes the least recently used keys, if you set `maxmemory-policy` to [`allkeys-lru`](https://sanoy24.github.io/system-design-academy-site/eviction/index.md). With its default setting it would refuse new entries.

### The jobs of the worker

**Clean expired links**, a thousand at a time, until no row changes. Small steps keep locks short and give the replicas time to follow:

```sql
UPDATE links SET target = NULL
WHERE code IN (
  SELECT code FROM links
  WHERE expires_at < now() AND target IS NOT NULL
  ORDER BY expires_at LIMIT 1000
);
```

**Add up a finished month and drop it.** Both in one transaction: if the worker dies halfway, neither happened, and it can simply start again.

```sql
BEGIN;
INSERT INTO visit_totals AS t (code, n)
SELECT code, sum(n) FROM visits_2026_12 GROUP BY code
ON CONFLICT (code) DO UPDATE SET n = t.n + excluded.n;
DROP TABLE visits_2026_12;
COMMIT;
```

Without the transaction, a crash between the two steps would leave a month that is in the total **and** in the table, and the next run would add it again. A test on PostgreSQL 18, with a `ROLLBACK` in place of `COMMIT` as the crash, left the total at 50 and both days in the table. After a complete run the total was 1,550 and the month was gone.

Drop a month only when no batch for it can still arrive. We keep three months, and servers give up on a batch after a day.

**Repeat recent disables**, every 30 seconds. This query names them, and the worker writes "disabled" to Redis again for each:

```sql
SELECT code FROM links
WHERE disabled_at > now() - interval '70 minutes';
```

It looks like needless work. [Keep the caches honest](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#keep-the-caches-honest) names the two moments when it saves the promise. Seventy minutes, because an old entry can live for an hour.

**Check old targets again.** Each night, send the links with the most visits to the fraud check. A page that was harmless at creation may not be today.

What if two workers run by accident? Cleaning twice does no harm. The monthly job is protected by its transaction: the second `DROP` finds no table and fails. Still, let each job take [a lock in the database](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md) first, so that only one runs.


## Build it

The part of this design that is most often wrong is the counting, so build that here.

Each server adds up in memory and writes the sums. 5,800 visits a second in windows of five seconds are at most 29,000 rows for all servers together, and fewer when links are popular: a thousand visits to one link become one row. A single row for one popular link, updated by every visit, would be [a hot row](https://sanoy24.github.io/system-design-academy-site/hot-spots/index.md#write-hot-keys) that all servers queue for.

One question remains, the usual one: a server sends a batch, and the answer does not come. Was it stored? If it sends again, the visits may count twice. If not, they may be lost. The batch therefore carries [an ID that is stored in the same transaction](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md). Save this as `counting.py`:

```python
import sqlite3
from collections import Counter

db = sqlite3.connect(":memory:", autocommit=True)
db.executescript("""
CREATE TABLE visits (code TEXT, day TEXT, n INTEGER,
                     PRIMARY KEY (code, day));
CREATE TABLE batches (id TEXT PRIMARY KEY);
""")


def apply(batch_id, counts):
    db.execute("BEGIN IMMEDIATE")
    new = db.execute("INSERT INTO batches VALUES (?) "
                     "ON CONFLICT DO NOTHING", (batch_id,)).rowcount
    if new:
        db.executemany(
            "INSERT INTO visits VALUES (?, ?, ?) ON CONFLICT "
            "(code, day) DO UPDATE SET n = n + excluded.n",
            [(*key, n) for key, n in sorted(counts.items())])
    db.execute("COMMIT")


class Server:
    def __init__(self, name):
        self.name, self.serial = name, 0
        self.open, self.waiting = Counter(), []

    def visit(self, code):
        self.open[code, "2026-12-26"] += 1       # no database here

    def flush(self, lose_answer=False):
        if self.open:                            # close the batch
            self.serial += 1
            batch_id = f"{self.name}-{self.serial}"
            self.waiting.append((batch_id, self.open))
            self.open = Counter()
        while self.waiting:
            apply(*self.waiting[0])
            if lose_answer:
                return print("  committed, but the answer was lost")
            self.waiting.pop(0)


def stored():
    return db.execute("SELECT sum(n) FROM visits").fetchone()[0]


s = Server("a1-boot7")
for _ in range(1000):
    s.visit("aZ3kP9x")
s.flush(lose_answer=True)
for _ in range(200):
    s.visit("aZ3kP9x")
s.flush()               # repeats the first batch, then the second
print("1200 visits, stored:", stored())

for _ in range(300):
    s.visit("aZ3kP9x")
del s                   # the process dies before its next flush
print("1500 visits, stored:", stored())
```

```text
  committed, but the answer was lost
1200 visits, stored: 1200
1500 visits, stored: 1200
```

Three things to notice:

1. **The batch is closed before it is sent.** New visits go into a new batch. If you added them to the waiting one, its ID would stand for two different contents, and the repeat would be thrown away with the new visits in it.
2. **The lost answer did no harm.** The first batch arrived twice and was added once: 1,200, not 2,200.
3. **The crash did.** 300 visits were only in memory and are gone. The program does not protect them, and our requirements allow it. At the peak one server gets about 970 visits a second, so a crash loses up to about 4,800 of them. An orderly shutdown flushes first.

If visits were money, for example in advertising, this would be wrong. You would write each visit to [a durable log such as Kafka](https://sanoy24.github.io/system-design-academy-site/kafka/index.md) before answering, or accept the loss and say so in the contract.

Two limits belong in the real program. The waiting batches must be bounded: when the visits database is away for long, drop the oldest and raise an alarm, or a counting fault becomes a memory fault that takes redirects down. And rows in `batches` can be deleted after a few days, once no server could still repeat them.

A visit is also not a person. Chat programs open links to show a preview, and scanners open them to look for fraud. Call the number "visits", and filter known robots when you show it.

### The whole service

In the lab you build the complete service in Python: codes and collisions, target checks, redirects, the cache, counting that survives a lost answer, and creation that can be repeated safely. Its tests kill the server and check what remains.

*Lab for this chapter: https://sanoy24.github.io/system-design-academy-site/lab/url-shortener/index.md*

## What it costs

A design without a price is half a design. Most articles stop before this point, and it is where one of our decisions gets into trouble.

`cost.py` uses the list prices of one provider, Amazon in Virginia, read from [its public price files](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/using-ppslong.html) on 27 December 2026. Prices change, and other providers differ. The method stays.

```python
HOURS = 730                         # in a month


def hourly(price, count=1):
    return price * HOURS * count


def balancer(visits):               # 1,500 bytes for each visit
    units = max(1, visits * 1500 / 1e9 / HOURS)
    return hourly(0.0225) + hourly(0.008) * units


def show(title, visits, parts):
    print(f"{title}, {visits / 1e6:,.0f} million visits a month")
    for name, dollars in parts.items():
        print(f"  {name:30}{dollars:8,.0f}")
    total = sum(parts.values())
    print(f"  {'total, dollars a month':30}{total:8,.0f}")
    each = total / visits * 1e6
    print(f"  {'for a million visits':30}{each:8.2f}\n")


show("Small start", 100e6, {
    "2 app servers": hourly(0.0725, 2),
    "load balancer": balancer(100e6),
    "small database and standby": hourly(0.129) + 100 * 0.23,
})

V = 5e9
show("Our brief", V, {
    "6 app servers, 1 worker": hourly(0.0725, 7),
    "load balancer": balancer(V),
    "links: 3 databases, 1.2 TB":
        hourly(0.478, 3) + 3 * 1200 * 0.115,
    "visits: database and standby": hourly(0.478) + 200 * 0.23,
    "Redis and standby, 6 GB": hourly(0.158, 2),
    "CDN: 2.5 TB sent": V * 500 / 1e9 * 0.085,
    "CDN: $1 for a million requests": V / 1e6 * 1.00,
})

print(f"34 more app servers, all month: {hourly(0.0725, 34):,.0f}")
own = hourly(0.2142, 3) + 3 * 1200 * 0.08
print(f"the 3 links databases on plain servers: {own:,.0f}")
```

```text
Small start, 100 million visits a month
  2 app servers                      106
  load balancer                       22
  small database and standby         117
  total, dollars a month             245
  for a million visits              2.45

Our brief, 5,000 million visits a month
  6 app servers, 1 worker            370
  load balancer                       76
  links: 3 databases, 1.2 TB       1,461
  visits: database and standby       395
  Redis and standby, 6 GB            231
  CDN: 2.5 TB sent                   213
  CDN: $1 for a million requests   5,000
  total, dollars a month           7,746
  for a million visits              1.55

34 more app servers, all month: 1,799
the 3 links databases on plain servers: 757
```

Not included: people, support, logs, extra backups, traffic between zones, and tax. A promise to use the machines for a year or more lowers the price of most of them.

Now read it as a designer:

- **One line is two thirds of the bill.** The CDN takes a dollar for each million requests, and we have 5,000 million. Our requests are tiny, so we pay for their number, not their size. Our [estimate](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#estimate-the-size) found 2.9 MB/s going out, which is close to nothing. The bytes were right, and the wrong thing to count.
- **Machines are cheap here.** 40 app servers that run all month could take the singer's 40,000 visits a second without any CDN. The 34 extra ones cost $1,799, about a third of what the CDN asks for requests.
- **Running the databases yourself saves about $700 a month**: 757 in place of 1,461. For that you do the failover, the backups and the upgrades, and somebody is woken at night. A day of an engineer's time costs about as much. At this size, rent.
- **A million visits cost about $1.55**, and one new link, with its hundred visits, about 0.015 cents. That tells you what a free account may do, and what a paid one must bring in.

**So was the CDN a mistake?** No, but buying it at that price would be. It also ends connections near the visitor and stands in front of attacks, which servers in one place cannot do. So keep the part, and shop for it: some offers have a fixed price, such as Amazon's own plans with [a monthly price with no overage charges](https://aws.amazon.com/cloudfront/pricing/), and large customers negotiate. Ask for a price for 5,000 million small requests, not for terabytes. If nobody offers one, use the other design: more app servers, and protection from attacks bought separately.

### How much of it do you need?

The six stages are an order of building, not a shopping list:

| Size | Build | Leave out |
|---|---|---|
| **Start**, up to about 100 million visits a month | Stage 2 with two app servers, and one managed database with a standby. About $245 | Redis, replicas for reading, CDN copies, a separate visits database. Counts still go in batches |
| **Growing**, towards a few thousand million | Stages 3 to 6, each when its graph asks: disk reads, lookup time, write load, one busy link | Shards, queues, several regions, separate services |
| **Large**, 20 times our brief | What the next section describes: shards or a key-value store, a second region | A queue, unless owners want details of each visit |

100 million a month are 116 visits a second at the peak. One small database answers them, and any cache would be one more thing to keep honest.

What must be right from the first day is small: random codes, the primary key, 302 with `no-store`, the target check, and your own domain. Those are printed on posters. Everything else can be added later without a visitor noticing.

## Find the limits, then scale

A design is finished for a size. Say which part breaks first as traffic grows, and what you would do then. Do not build it now.

**At 5 times the traffic**, about 29,000 redirects a second. App servers go from 6 to about 30, which is only money. Redis is still comfortable. The visits database is next: up to 29,000 rows a second. Lengthen the flush window for quiet links, or split the visits by code over several databases, which is easy because nothing joins them.

**At 20 times**, over 100,000 a second, the links reach 14 TB in five years. Restoring a backup of that size takes too long, which usually hurts before speed does. Now [shard](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md) by a hash of the code. A redirect goes to one shard. The question "this owner's links" touches all of them, so it gets its own table, sharded by owner. This is also the point where a managed key-value store becomes the simpler choice. New links get 8 characters. Old ones keep their 7, because nothing says that all codes must be equally long.

**Visitors far away.** From Sydney to a server in Virginia a round trip takes, say, 200 ms. A new connection needs one for TCP, one for TLS 1.3 and one for the request: 600 ms before the browser even learns where to go. App servers, a cache and a read replica in a second region bring this down to local round trips. Creation can still go to one primary, since people wait gladly for that. That is [a read-local, write-global design](https://sanoy24.github.io/system-design-academy-site/multi-region/index.md), the easy kind.

**Everything at the edge.** The last step is to keep a copy of all links near every visitor, and to answer there. The section on other designs weighs it.

## When parts fail

| What fails | What visitors and owners notice | Why, and what we do |
|---|---|---|
| CDN | Nothing works | Point DNS at the load balancer. Practise it: records with a short TTL, and servers that can stand direct traffic for a while |
| Load balancer | Only busy links work | A managed service in all zones, which hides the loss of one machine |
| One app server | A few failed requests | The balancer removes it. Up to 5 s of its counts are lost |
| Redis | Redirects a little slower | Replicas take all lookups, as tested. Short timeouts, so nobody waits for a dead cache. The worker repairs what a failover forgot |
| Links primary | No creating or disabling for a minute or so | Redirects use replicas and caches. A replica is promoted |
| Both replicas | No creating or disabling | Nobody confirms writes. Lookups go to the primary |
| Visits database | Counts stop growing | Batches wait in memory, up to the limit |
| Worker | Nothing at first | Expiry is checked at each visit. But the repair of Redis stops too, so watch its last run |
| A zone | Little | Four app servers carry the peak. If the primary was there, see above |
| Bad release | Possibly everything | [Release step by step](https://sanoy24.github.io/system-design-academy-site/safe-delivery/index.md), watch the share of 404 |

You can try each row on the map above. The table shows why the two availability targets were worth separating. **Redirects need any one copy of the data. Creating needs the primary.** Nothing on the visitor's path waits for a part that only owners need.

Two failures deserve more thought.

**The primary dies and cannot be reached to disable a fraudulent link.** For a minute the off switch does not work. If that is not acceptable, let the abuse team write "disabled" straight into Redis, and repeat the database write later.

**Everything is healthy and the answer is wrong.** A bug that answers 404 for good links makes no server unhealthy. So measure what visitors see: the share of 302, 404 and 410, and a test link in each region that is opened every minute. A sudden rise of 404 is either a bug or a scanner, and both are worth a look.

## Run it every day

A design meets its availability target on ordinary Tuesdays, when somebody releases a new version or changes a table.

**Release one server at a time.** Start a seventh server with the new version and give it its share of the traffic. Compare its 404 and 5xx with the others for ten minutes, because a version that answers 404 for everything starts perfectly well. Then replace the others one by one. On the signal to stop, a server refuses new requests, finishes the running ones, and **sends its counts**. Without that last step each release loses up to five seconds of visits. [Safe delivery](https://sanoy24.github.io/system-design-academy-site/safe-delivery/index.md) compares this with blue-green and other methods.

**Change tables in steps.** During a release, old and new versions use the same table. So add first, and remove only when no old version runs. Adding an empty column is instant, even with 3 billion rows. A new index is built with `CREATE INDEX CONCURRENTLY`, which does not block writes. A statement that rewrites all rows would, for hours. This is [expand and contract](https://sanoy24.github.io/system-design-academy-site/database-scaling/index.md#expand-and-contract).

**Count the connections.** A PostgreSQL server allows [typically 100](https://www.postgresql.org/docs/18/runtime-config-connection.html). If all 5,800 lookups a second reached the replicas and each took 2 ms, about 12 would be in progress at any moment. A pool of 10 connections in each app server gives 60, and 70 during a release. That is plenty. Pools of 50 could ask for 300, and the server would refuse most of them just when it is busiest.

**When the primary dies**, five things must happen, and PostgreSQL [does not do the first by itself](https://www.postgresql.org/docs/18/warm-standby-failover.html):

1. Something notices, and is sure. A managed service does it, or a tool such as Patroni.
2. The old primary is cut off. If it came back and accepted writes, two machines would own the truth.
3. The replica that is **further ahead** is promoted. Our quorum commit promises that one of the two has every confirmed link, not that both do. Choosing the wrong one loses links.
4. The other replica follows the new primary. Until it does, nobody can confirm a write.
5. App servers open new connections. Pools must throw the dead ones away.

Amazon sells this arrangement ready-made, [one writer and two readers in three zones, with a commit that waits for one of them](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/multi-az-db-clusters-concepts.html). Practise it on a quiet morning, and measure how long creating was away.

**When Redis dies**, its standby takes over. If you run it yourself, that is the work of **Sentinel**: [at least three small processes](https://redis.io/docs/latest/operate/oss_and_stack/management/sentinel/) that agree the primary is gone and promote the other. Put one in each zone. **Redis Cluster** is something else: it splits the keys over several primaries, for data or load that one cannot hold. Ours is 4 GB, so we have no use for it.

**A replica is not a backup.** Delete a million links by mistake, and the replicas have deleted them a moment later. So keep a copy of the whole database each night, and all changes since, which together allow [a return to any point in time](https://sanoy24.github.io/system-design-academy-site/disaster-recovery/index.md#log-archiving-and-point-in-time-recovery). At 200 MB/s, 855 GB take 71 minutes to come back. Restore once a month for real: count the rows, and open a thousand known links. Redis needs no backup.

**Give the service little power.** Its database user may read and insert links and change `disabled_at`. It may not delete a link or change a target:

```sql
GRANT SELECT, INSERT ON links, create_requests TO shortener;
GRANT UPDATE (disabled_at) ON links TO shortener;
```

A stolen password then cannot send three billion links to a fraudster's page. The worker has a user of its own. Passwords live in [a secret store](https://sanoy24.github.io/system-design-academy-site/security-basics/index.md#secrets), never in the code.

**Virtual machines or containers?** For seven identical programs, whatever your company already runs. A [Kubernetes](https://sanoy24.github.io/system-design-academy-site/safe-delivery/index.md#orchestration) cluster only for this would be more work than the shortener. Either way, describe servers, networks and databases in files that are reviewed like code, with a tool such as Terraform. This is **infrastructure as code**, and it is how you build the second region without remembering what somebody once clicked.

## Know that it works

Servers can all be healthy while visitors see errors. So measure first what visitors and owners get, then what explains it. The values are examples for this design:

| Measure | Normal | Wake somebody when |
|---|---|---|
| Redirects without a 5xx | Over 99.99% | Below 99.9% for 5 minutes |
| Redirect time, 99th percentile | Under 50 ms | Over 200 ms for 5 minutes |
| Share of 404 | About 1% | Over 10%: a bug or a scanner |
| Creates that succeed | Over 99.9% | Below 95% for 5 minutes |
| Test link, opened each minute from each region | 302 to the right target | Two failures in a row |

**What does 99.99% allow?** One failed redirect in 10,000, so 500,000 of our 5,000 million a month. This is the [error budget](https://sanoy24.github.io/system-design-academy-site/slos-incidents/index.md#the-error-budget). At 99.9% it burns ten times too fast and is gone in three days, which is worth waking somebody. Slower damage needs a second alarm: below 99.97% for six hours, seen the next morning. The target is internal (an **SLO**). In a contract with customers (an **SLA**) promise less, such as 99.9%, or each small miss costs money.

**Find one slow visit among millions.** Let the CDN or balancer give each request an ID, pass it on, and write it in each log line. Keep [a trace](https://sanoy24.github.io/system-design-academy-site/observability/index.md#traces), the time spent in each part, for one request in 1,000 and for all that were slow or failed. Then "a few visits take 2 seconds" becomes "those that miss in Redis while the backup runs".

These explain the first group. Look at them in working hours, before they become a problem:

- **Redis hit ratio.** If it falls, the replicas feel it next.
- **Replica lag.** Normally well under a second. It limits how old a cache fill can be.
- **Age of the oldest waiting batch.** Should be under 10 seconds. If it grows, counts are stuck, and visits will soon be dropped.
- **Second draws for a code.** About 1 in 1,174 creations when the space is as full as we planned. A sudden rise means that the random source is broken.
- **Free disk, and links created a day.** Together they say when the next step is due.
- **Last success of each nightly job.** A job that silently stopped is found this way, or a year later.

## Security and abuse

A shortener hides where a link goes. That is useful to people who want to hide it, so abuse is a normal state, not an accident.

- **Fraud and malware.** Check targets when a link is created, and again later, because a page can turn bad after a week. Google's Safe Browsing, for example, lets programs [check addresses against its lists of unsafe web resources](https://developers.google.com/safe-browsing/reference). Offer a report button, and show the target before visiting on request.
- **The checker must not be tricked.** Our service never opens a target, it only sends browsers there. A fraud check or a preview does open it, and somebody will create a link to `http://169.254.169.254/` or to an internal page, to make **your** machine fetch it. This is [server-side request forgery](https://sanoy24.github.io/system-design-academy-site/security-basics/index.md#server-side-request-forgery). Run the checker in a network of its own that cannot reach anything internal, and check the address it really connects to, after DNS and after each redirect.
- **Which targets are allowed.** Accept only `http` and `https`. A `javascript:` address has no place here. Refuse control characters, because a line break inside `Location` could [start a new header](https://www.rfc-editor.org/rfc/rfc9110.html#section-5.5). Refuse your own domain, or two links could send a browser in circles.
- **Keep the domains apart.** Serve short links from one domain and the signed-in website from another, so that no login cookie is ever sent with a visit.
- **Scanning.** [Limit the 404 answers](https://sanoy24.github.io/system-design-academy-site/rate-limiting/index.md) for each address, not only the requests, because a scanner misses over 99.9% of the time. It will [move between addresses](https://sanoy24.github.io/system-design-academy-site/abuse-ddos/index.md), so this slows it and does not stop it.
- **Creating in bulk.** Programs open accounts by the thousand to create links for spam. Limit for each account, with lower limits for new ones, ask for a confirmed email address, and show a puzzle for humans when many accounts come from one network. Block an account and all its links in one step, because fraud comes in series.
- **Personal data.** Long addresses can hold names and tokens. Do not write targets to logs, and do not keep visitors' IP addresses for a feature that only needs a sum.

## Worked example: one link, 40,000 visits a second

A singer with 80 million followers posts one of our links. Within a minute it gets 40,000 visits a second. What happens?

**The database notices nothing.** Each app server holds the link in memory and asks Redis again every 10 seconds. The caches do what they are for.

**The app servers do.** Six servers at 1,500 a second can answer 9,000. The other 31,000 wait or fail, and with them the visitors of every other link. Caching the data did not remove the work of answering. We would need 27 servers at full load, 40 with a safe margin, within a minute. [Autoscaling](https://sanoy24.github.io/system-design-academy-site/stateless-scaling/index.md) is not that fast.

This is the problem that brought the CDN into stage 6. Let it keep the answer. For links marked as busy, send:

```http
HTTP/1.1 302 Found
Location: https://singer.example/tour
Cache-Control: public, max-age=0, s-maxage=60
```

`s-maxage=60` lets the CDN keep the answer for a minute. `max-age=0` makes a browser ask again each time, and it asks the CDN. If the CDN has 300 locations and each fetches once a minute, we get **5 requests a second** in place of 40,000.

Now pay the bill for it:

1. **Counting.** Our servers see 5 of 40,000 visits. The count for these links must come from the CDN's logs, which arrive some minutes later. A link must be counted from one source at a time, or visits count twice.
2. **Disabling.** The CDN may keep an answer that was up to 10 seconds old already, for 60 more. That is 70 seconds, over our promise of a minute. Use `s-maxage=45`, which gives 55, and [purge](https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/index.md#purging-and-versioned-urls) as well. At 45 seconds we get about 7 requests a second, still nothing.
3. **Cost.** At list price the CDN charges for each request, [two thirds of our bill](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#what-it-costs). For quiet links the cache does nothing: a link with ten visits a day is never in the CDN's cache when the next one comes.

**Decision:** put the CDN in front of all redirects, although quiet links gain no caching from it. We cannot know which link will be busy next, and changing DNS in the middle of a rush is too late. The CDN also helps against [attacks](https://sanoy24.github.io/system-design-academy-site/abuse-ddos/index.md), so the money buys more than one thing, if you find an offer without a price per request. Links get `no-store` until a server sees one pass 100 visits a second, and then `s-maxage=45`. Some CDNs also understand a header of their own, [`CDN-Cache-Control`](https://www.rfc-editor.org/rfc/rfc9213.html), which lets you say `no-store` to browsers and 45 seconds to the CDN without mixing the two. Only a few links ever change, and they are the ones that could hurt the rest.

## Unique IDs across many machines

Our codes are random because people see them. Most systems need another kind of ID as well: for orders, messages, photos, and here for each batch of counted visits. Nobody guesses them, but there are many, and many machines make them at once. The problem is worth learning properly here, because later designs use it.

What can you ask of an ID? That it is **unique**, always. Perhaps that it is **small**, because it is repeated in every index and every reference. Perhaps that it **roughly follows time**, so that new rows land at [the right edge of the index](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md) and "the newest 20" is a simple range. And perhaps that machines can make it **without asking anyone**, so that no single part can stop all creation. No method gives all of these at their best.

**One counter.** A database sequence is unique, small and ordered. It needs a round trip, and if that database is down, nobody gets a number. Do not promise that it has no gaps: PostgreSQL's `nextval` calls [are never rolled back, so sequences cannot be used for "gapless" numbering](https://www.postgresql.org/docs/18/sql-createsequence.html).

**Blocks from a counter.** A server takes 1,000 numbers at once and hands them out from memory. One round trip serves 1,000 IDs, and the server can go on for a while if the counter is away. A crash wastes the rest of the block, so there are gaps. Numbers from two servers are mixed, so order is only rough.

**Several counters.** Flickr ran two [ticket servers](https://code.flickr.net/2010/02/08/ticket-servers-distributed-unique-primary-keys-on-the-cheap/), small databases that only gave out numbers, one the odd and one the even. If one stopped, the other carried on. The two drifted apart by some hundred thousand numbers, which, they wrote, "hurts no one".

**Time, machine, sequence.** In 2010 Twitter published [Snowflake](https://github.com/twitter-archive/snowflake/tree/snowflake-2010). A 64-bit number is put together from three parts, with one bit left at zero so that it stays positive:

```text
 0 | 41 bits: milliseconds | 10 bits: machine | 12 bits: sequence
     since a chosen epoch     0 to 1023         0 to 4095
```

The milliseconds since a chosen start, the **epoch**, come first, so sorting by number sorts by time. The machine number keeps machines apart without a word between them. The sequence separates IDs made in the same millisecond. 41 bits of milliseconds last 69 years.

**Random, with or without time.** A **UUID** has 128 bits. Version 4 is almost all random, so any program can make one with no setup at all, and collisions are too rare to plan for. [Version 7](https://www.rfc-editor.org/rfc/rfc9562.html#section-5.7) puts 48 bits of milliseconds first and random bits after, so new values land together in an index. PostgreSQL 18 [has `uuidv7()` built in](https://www.postgresql.org/docs/18/functions-uuid.html).

| Method | Bits | Needs | Watch out for |
|---|---|---|---|
| Counter or blocks | up to 64 | A database, now and then | Shows how many you have |
| Snowflake | 64 | A machine number for each process | Clocks, and numbers used twice |
| UUID version 4 | 128 | Nothing | Random inserts in a large index |
| UUID version 7 | 128 | A roughly right clock | Shows when it was made |

Snowflake hides its difficulty in two words: "machine number" and "clock". Save this as `snowflake.py`. The clock is a variable, so that we can break it on purpose.

```python
from datetime import datetime, timezone

EPOCH = 1_767_225_600_000        # 2026-01-01 in milliseconds


class ClockWentBack(Exception):
    pass


class Generator:
    def __init__(self, machine, clock):
        assert 0 <= machine < 1024
        self.machine, self.clock = machine, clock
        self.last, self.sequence = -1, 0

    def next(self):
        now = self.clock()
        if now < self.last:
            raise ClockWentBack(f"{self.last - now} ms")
        if now == self.last:
            self.sequence += 1
            if self.sequence == 4096:       # this millisecond is full
                while now == self.last:
                    now = self.clock()
        if now != self.last:
            self.last, self.sequence = now, 0
        return ((now - EPOCH) << 22 | self.machine << 12
                | self.sequence)


def read(number):
    ms = (number >> 22) + EPOCH
    when = datetime.fromtimestamp(ms / 1000, timezone.utc)
    return (f"{when:%H:%M:%S.%f}"[:-3], number >> 12 & 1023,
            number & 4095)


time = EPOCH + 43_200_000
a, b = Generator(5, lambda: time), Generator(6, lambda: time)
ids = [a.next(), a.next(), b.next()]
time += 1
ids.append(a.next())
for number in ids:
    print(number, *read(number))
print("in order of time:", ids == sorted(ids))

twin = Generator(5, lambda: time)           # a second machine 5
print("machine number used twice, same ID:", twin.next() == ids[-1])

time -= 20                                  # the clock is set back
try:
    a.next()
except ClockWentBack as error:
    print("refused, clock went back", error)
time += 20                                  # the same moment again
restarted = Generator(5, lambda: time)      # has forgotten self.last
print("after a restart, same ID again:", restarted.next() == ids[-1])
```

```text
181193932820480 12:00:00.000 5 0
181193932820481 12:00:00.000 5 1
181193932824576 12:00:00.000 6 0
181193937014784 12:00:00.001 5 0
in order of time: True
machine number used twice, same ID: True
refused, clock went back 20 ms
after a restart, same ID again: True
```

Read the output from the top. The first two IDs share a millisecond and differ in the sequence. The third comes from machine 6 and never met the other two. All four sort by time.

Then three ways to break it:

1. **A second machine 5.** It makes the same ID, and no error appears anywhere. Machine numbers must be handed out by something that never gives one twice, for example [a lease in a coordination service](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md). Copying a configuration file to a new server is the classic way to go wrong.
2. **The clock goes back.** [Clocks are corrected](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md), sometimes backwards. The generator remembers its last millisecond and refuses to work until time has caught up. Twitter's version [did the same](https://github.com/twitter-archive/snowflake/tree/snowflake-2010). A refusal of 20 ms is a small fault. A duplicate order number is a large one.
3. **The clock goes back and the process restarts.** The memory of the last millisecond is gone, and the same ID comes out again. Defences are to store a "used up to" time on disk now and then and start after it, or to take a new machine number at every start.

**Which one for us?** Not for the code: a 64-bit number takes up to 11 characters in base62, as `codes.py` printed, and it reveals its time and its neighbours. For the ID of a counting batch we use the server's name, a random value drawn at each start, and a counter. No clock is involved, so none can break it.

And in general? If everything goes into one database, use its sequence. If many programs create rows and 16 bytes for each reference are acceptable, UUID version 7 is the least work. Choose Snowflake when 64 bits matter and you can look after machine numbers. The RFC adds a warning for all of them: [do not assume that UUIDs are hard to guess](https://www.rfc-editor.org/rfc/rfc9562.html#section-8). An ID says **which** thing you mean, never that you may see it.

## Extend the design

Two wishes come up in almost every discussion of this system. Each is a small design of its own.

### What if owners want their own names?

`sho.rt/spring-tour` is easier to remember than `sho.rt/aZ3kP9x`. The owner sends `"name": "spring-tour"` with the create request.

- **Same table, same primary key.** A name is a code that the owner chose. The insert either succeeds or changes no row, and then the answer is **409 Conflict**. Do not draw another name: the owner wanted this one.
- **Tell names and codes apart.** Allow names of 4 to 30 characters, but never exactly 7. Then the length of a path says which it is. The `CHECK` in the table becomes a little longer.
- **Upper and lower case.** Codes need the difference, and people typing a name do not expect one. So change names to lower case, when storing and when looking up.
- **Reserved words.** Keep `help`, `login`, `admin` and the like for yourself, with a list. Add well-known brands, or somebody will offer `sho.rt/your-bank`.
- **Names run out, codes do not.** People will take thousands of good names just to have them. Limit them for each account. And a name is never given to a second owner, for the same reason as a code.
- **They can be guessed**, by definition. Another reason never to treat a link as a secret.

Nothing else in the design changes, which is a good sign for it.

### What if owners want countries and devices?

"1,550 visits" becomes "900 from Germany, 70% on a phone, mostly from one newsletter". The number for each day no longer holds that. We need one **event** for each visit, and now a queue is right:

```mermaid
flowchart TB
  A[App servers] -.->|"one event per visit"| K[Kafka<br/>keeps 7 days]:::new
  K --> C[Consumer<br/>adds up each minute]:::new
  C --> D[("Column store:<br/>link, day, country, device")]:::new
  K --> O[("Files, 30 days,<br/>to calculate again")]:::new
```

1. The app server builds an event: a unique ID, code, time, country, kind of device, and the site the visitor came from. The country is looked up from the IP address, and **the address is then thrown away**. You cannot leak what you never stored.
2. It sends events to Kafka in the background, in groups. At 1,929 visits a second and 100 bytes each this is only 0.2 MB/s, but 500 GB a month.
3. A consumer reads them and adds them up for each link, day, country and device.
4. The sums go to a [column store](https://sanoy24.github.io/system-design-academy-site/specialized-databases/index.md), which is built for questions such as "sum over these links by country".
5. The raw events stay for 30 days as files. If the consumer had a bug, correct it and calculate again.

**What did we gain and lose?** Kafka keeps the events when the consumer or the store is down, and new questions can be answered from old events. In return you run three more systems. An event may arrive twice, so the consumer must [recognise what it has seen](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md). And an app server that crashes still loses the events it had not sent, unless visitors wait for Kafka.

How many **different** people came? Exact counting needs a list of all visitors of every link. A [HyperLogLog](https://sanoy24.github.io/system-design-academy-site/stream-processing/index.md), a small structure that estimates the number of different values, does it in about 12 kB for each link, with an error of around 1%. But without cookies or IP addresses you hardly know who is "the same person", so ask first whether the number is worth its privacy cost.

## Other designs you will meet

Articles, books and interviewers often draw this system differently. None of these is wrong everywhere. Know what each is for, and what it costs here.

**Codes made in advance.** A **key generation service** fills a table with millions of unused codes, and servers take them in blocks. Creating never meets a collision. But two tables, a filling job and a service must work, and a block is lost when a server crashes. It replaces one extra insert in a thousand creations. It would make sense if collisions were frequent, for example with 5-character codes.

**A counter in Redis.** `INCR` gives each server the next number, or a block of a thousand. It is fast and simple. But the numbers are guessable unless you scramble them, and now correctness depends on Redis: if it fails over to a standby that missed the last increments, it gives out the same numbers again. Keep the primary key in the database as the judge, whatever makes the codes.

**One code for each long address.** The same address gets the same code, by a hash or by looking the address up. It saves rows when many people shorten the same page. It fits a shortener without accounts or counts. With owners it is wrong, as shown above. It also needs an index on long addresses, larger than the one on codes.

**A Bloom filter in front.** This is a small structure that answers "certainly not there" or "perhaps there", and so [stops lookups of unknown codes](https://sanoy24.github.io/system-design-academy-site/distributed-caching/index.md). For 3 billion codes with 1% false answers it needs 3.6 GB in each server, and must learn every new link at once, or it refuses links that work. We stop most nonsense by its shape, remember misses for 30 seconds, and limit addresses that miss often. Add the filter if scanning really loads the database.

**Two services, one for creating and one for redirecting.** They have different load and different targets, so the idea is sound. The good half of it costs nothing: run the **same program** in two groups behind the balancer, one for `/api/` and one for codes. A flood of creates then cannot starve redirects. Two separate programs with two teams are worth it when there are two teams.

**A key-value store such as DynamoDB or Cassandra.** It spreads over machines by itself, and Bitly made this move at 40 billion links. Creating needs a "store only if absent" operation, which costs more there than a normal write. You give up the transaction over two tables and free questions such as "my links by date", each of which needs its own table. At 693 GB we would pay that price and get nothing for it.

**Redirects computed at the edge.** The CDN runs your code and holds a copy of all links near every visitor. Redirects take a few milliseconds everywhere, and your servers only create. New links and disabled ones take time to reach every location, and you depend on one company's product. For a shortener whose visitors are all over the world it is the strongest alternative to our design.

## Questions a reviewer will ask

Answer each aloud before you open it. These are the usual ones, in a design review and in an interview.

<details><summary>Why not a 301? It would save you most of the traffic.</summary>

It would, and take away two requirements. Browsers that remember the redirect are not counted, and cannot be stopped when a link turns out to be fraud. We save traffic at the CDN instead, for the few links where it matters, because a CDN can be told to forget.

</details>

<details><summary>Two people create a link at the same moment and draw the same code. What happens?</summary>

Both insert. The primary key accepts one. The other sees that 0 rows changed, draws again, and its user notices nothing. It would be wrong to look first and then insert: both would look before either had inserted.

</details>

<details><summary>A link was created a second ago, and the first visit gets a 404. How can that be, and what prevents it?</summary>

The visit missed in Redis and asked a replica that did not have the row yet. Creating therefore writes to Redis before it answers. If that write failed, a 404 is possible for as long as the replica is behind, and the "not found" entry keeps it for 30 seconds more. If that matters, let a miss on a replica ask the primary once before saying 404, with a limit, or a scanner turns every guess into a query on the primary.

</details>

<details><summary>Redis loses all its data at the peak. Do you go down?</summary>

No, if you tested it. The app servers' own memory catches the most popular links, and the two replicas take the rest, up to 5,800 lookups a second. That is within what we planned, but near the limit of their disks. The cache fills again within minutes, most popular links first. If a load test shows that the replicas cannot do it, add one, or let only a part of the misses through at a time.

</details>

<details><summary>How do you know that the counts are right?</summary>

They are not exact, and we say so. A crash loses up to five seconds of one server, and robots are included. What we do guarantee is that nothing is counted twice, because each batch has an ID. To check, compare for one day the sum of all counts with the number of 302 answers in the CDN's log, which sees every visit. A difference far over what crashes explain is a bug.

</details>

<details><summary>What would you build first, with two people and one month?</summary>

Stage 1, with a second app server and a managed database that has a standby. Random codes, the primary key, the target check, 302 and `no-store`, tombstones for expired links. Those are hard to change later, because they are printed on posters. Caches, the CDN copy and the separate visits database can come when a graph asks for them.

</details>

<details><summary>You must move all links to a new database without stopping. How?</summary>

Links are almost never changed, which makes it easy. Write every new link and every disabling to both databases. Copy the old rows in the background, without overwriting newer ones. Compare: read from both, answer from the old one, and count differences. When there are none for some days, answer from the new one, and keep writing to the old one until you are sure. Bitly [did much the same](https://cloud.google.com/blog/products/databases/bitly-migrates-link-data-from-mysql-to-bigtable-for-scalability): it read from the new store and kept writing to the old one, in case it had to go back.

</details>

<details><summary>What is the weakest point of your design?</summary>

The CDN and our domain name. Everything enters through one company and one name. We can point DNS straight at the load balancer if the CDN fails, which takes minutes and exposes our servers, and we should practise it. If the domain itself is lost, through an unpaid bill or a stolen account, every link ever printed is dead or, worse, belongs to somebody else. Register it for many years, lock it, and give few people access. No diagram shows this risk.

</details>

## Trade-offs

Every decision in one place, with what would change it.

| Decision | Instead of | Because | Redesign when |
|---|---|---|---|
| Random code, 7 characters | Counter, hash | No order to follow, collisions are cheap | The space is over 1% full: add a character |
| PostgreSQL, one primary | Sharded or key-value store | 58 writes a second, 693 GB | A restore takes longer than you can accept |
| 302, `no-store` | 301, cached | Counting and the off switch | Nobody needs the count |
| Counts in memory, 5 s | Kafka, or a write for each visit | Little to run, small loss allowed | Visits are billed, or you need detail |
| Redis | Only the database | Steady latency | The working set fits in database memory |
| Wait for one replica | Confirm at once | A printed link must not vanish | You need creates to go on without replicas |
| CDN in front of all | More app servers | No warning before a rush, attacks | You only find offers at $1 for a million requests |

And when is none of this needed? If your company wants short links for its own posters, one table in a database you already run, two app servers and no cache will do. Even simpler: a service that sells short links. Remember that you then print someone else's domain on your posters. If you use your own domain with it, you can move later.

## In real systems

**Bitly** wrote in 2023 that it handles [about 360 million clicks and scans on a typical day, and 6 to 7 million new links](https://cloud.google.com/blog/products/databases/bitly-migrates-link-data-from-mysql-to-bigtable-for-scalability). That is about 4,200 visits a second on average, close to twice our brief. For years its data was in "a self-managed, manually sharded MySQL database". What pushed it to Bigtable was running it: daily backups took almost an entire day, changes to the sharding were error-prone, and several regions were hard. The new store began with just over 40 billion records in 26 TB, about 650 bytes each. Clicks were not the hard part. Data that never goes away was the hard part.

**Google** closed its shortener to new links, and later announced [that goo.gl addresses would stop working in August 2025](https://developers.googleblog.com/en/google-url-shortener-links-will-no-longer-be-available/). Weeks before the date [it changed the plan to preserve actively used links](https://blog.google/innovation-and-ai/technology/developers-tools/googl-link-shortening-update/), because they are "embedded in countless documents, videos, posts and more". Starting a shortener is a promise with no natural end. Decide early what happens to the links if you stop.

**OneDrive and Google Maps** once shared private things by short links. Researchers showed that [5 and 6 characters are so few that all of them can be scanned](https://arxiv.org/abs/1604.02734). They found shared files, accounts that let anyone write into them, and map directions that pointed to people's homes. The links were treated as secrets and had the strength of a public list.

**Twitter** built Snowflake because it was moving to Cassandra, which had [no way to generate sequential IDs](https://github.com/twitter-archive/snowflake/tree/snowflake-2010). The team asked for at least 10,000 IDs a second for each process, no coordination between machines, rough order by time, and under 64 bits. The layout follows from that list. Copy it when your list is the same.

## Common mistakes

**Designing for a billion users that nobody mentioned.** Shards, queues and an ID service for 58 creations a second. Each adds ways to fail, and the estimate says that one primary is enough.

**Using a 301 because the link is "permanent".** Counts are too low, and a fraudulent link cannot be stopped in browsers that remember it.

**Counting inside the redirect.** The least important feature can then stop the most important one.

**Deleting expired links.** Their codes come back, on posters that still hang.

**Drawing first.** A diagram before the numbers has boxes for problems you do not have. Here the estimate removed the shards and showed that counting needs a design.

**Leaving out the price.** The part that looked free, a CDN for tiny answers, was two thirds of the bill. Multiply every price by your own numbers, per request as well as per gigabyte.

**Stopping at the drawing.** The boxes look finished, but nobody has said what a row looks like, what a cache entry means, or what happens when an answer is lost. That is where designs fail.


## Exercises

### 1. Ten times the links

The brief changes to 500 million new links a month, everything else the same. Calculate creations and visits per second at the peak, links after five years, and the share of the 7-character space in use. Would you still choose 7?

<details><summary>Solution</summary>

500 million a month is 193 a second on average, 579 at the peak. Visits are 19,290 and 57,870. After five years there are 30 billion links, 0.85% of the space.

Retries are still cheap: one creation in 117 draws twice. But one guess in 117 finds a link, so scanning is ten times easier. Take 8 characters from the start: one more character on a poster, and guesses drop to one in 7,278. The primary still copes with 579 inserts a second. The storage, about 7 TB, is what needs a plan.

</details>

### 2. A coat for the next guest

A colleague wants to delete rows of expired links to save disk. Suppose 3 billion codes have expired and been deleted, and 50 million links are created a month. How many new links a month get a code that somebody has already printed? What does keeping the codes cost?

<details><summary>Solution</summary>

Each draw hits a dead code with probability 3 billion / 3.52 million million = 0.085%. For 50 million draws that is about **42,600 a month**, or 1,400 a day. Each may send a stranger to the new owner's page, and gives the new owner visits that are not theirs.

Keeping a row without its target costs about 100 bytes with its primary key, in place of 231: the 120-character target is gone. For 3 billion that is roughly 300 GB, on a disk that costs little. You could also keep only the codes, in a table of their own.

</details>

### 3. Break the counting

In `counting.py`, give each attempt its own ID: add `import uuid`, and replace `apply(*self.waiting[0])` with `apply(str(uuid.uuid4()), self.waiting[0][1])`. Predict both "stored" lines before you run it. Then explain why "generate an ID and store it" is not enough as a rule.

<details><summary>Solution</summary>

It prints 2200, and 2200 again. The batch of 1,000 was committed, the answer was lost, and the repeat came with a new ID, so the database could not recognise it: 1,000 + 1,000 + 200.

The ID must be made **once, when the batch is closed**, and stay with it through every attempt. An ID identifies the work, not the attempt.

</details>

### 4. Change the bits of a Snowflake

You have 6,000 small processes that each need an ID, at most 100 IDs a millisecond in any of them, and the numbers must last 30 years. Divide the 63 bits.

<details><summary>Solution</summary>

6,000 processes need 13 bits (8,192). 100 a millisecond need 7 bits (128). That leaves 63 - 20 = 43 bits for time, which is 2⁴³ ms, about 279 years. Far too many, so spread the spare bits: 41 bits for time still give 69 years, and the two bits go to machine numbers, 15 bits or 32,768. That helps because processes that restart can take a fresh number each time, which solves the restart problem, as long as old numbers are only used again after a long while.

There is no single right split. The check is that each part covers its need with room to grow.

</details>

### 5. Let owners change the target

Now an owner may change where a link goes at any time. Go through the design: requirements, API, data, caches, counting, security, busy links. What changes, and what was already right?

<details><summary>Solution</summary>

- **API:** `PATCH /api/links/CODE` with a new `url`, and an [ETag with `If-Match`](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md#two-people-one-order), so that two colleagues do not overwrite each other.
- **Data:** keep the history of targets, with who and when. You need it when somebody reports fraud.
- **Caches:** a change writes the new target to Redis, like disabling. Now two changes can race: the older write may arrive last. Give each link a version number that grows, and let the cache keep the higher one, with a small script. "Store only if empty" still protects against late fills.
- **Status:** 302 with `no-store` was already right. With a plain 301 this feature would be impossible.
- **Security:** this is the big one. A link can pass the check with a harmless target and be changed after it has spread. Check again at every change, and be stricter with links that already have many visits.
- **Busy links:** the CDN keeps the old target for up to 45 seconds. Say so, and purge.
- **Counting:** decide whether the count belongs to the link or to the target. Say it in the interface.

</details>

## Check your understanding

```quiz
? A new link gets a random 7-character code, and the insert reports that the code is taken. What should the server do?
% Scenario
- Return an error to the owner and ask them to try again in a few seconds :: The server can draw again by itself, and it costs a millisecond.
+ Draw another code and insert again, a limited number of times :: Yes. At 0.085% full, one creation in about 1,174 needs a second draw.
- Read the row and return it, since the code already exists :: That row belongs to another owner and has another target.
- Lock the table so that it cannot happen again :: The primary key already prevents harm. A lock would only slow all creations.
@ short codes

? Your team reports that click counts are far below the numbers of the website behind the links. Redirects answer `301` without a `Cache-Control` header. What is the likely cause?
% Debugging
! What may a client do with a 301 when no header says otherwise?
- The counters lose a batch at each flush :: Possible, but it would show as small losses after crashes, not as a steady large gap.
- Visitors are being redirected twice :: That would raise the count of the shortener.
+ Browsers remember the redirect and skip the shortener :: Yes. A 301 may be stored by default, so returning visitors never reach you.
- A 301 is not followed by all browsers :: All common browsers follow it.
@ redirects

? Why does scrambling a counter with a secret key not stop somebody from finding links by guessing?
- The key can be worked out by anyone who collects a few codes in a row :: That depends on the method. With a sound cipher it cannot.
- Scrambled codes collide more often :: Scrambling maps each number to one code, so there are no collisions.
- The codes become longer, and long codes are easier to find :: They keep their length, and longer codes are harder to guess.
+ The chance of a hit depends on how full the space is :: Yes. It hides the order, but one random guess in 1,174 still finds a link.
@ guessing

? Two servers generate Snowflake IDs with the same machine number. When will you find out?
- At startup, because the second one is refused :: Nothing refuses it unless you build a service that hands out numbers.
+ When two IDs happen to collide, perhaps much later :: Yes. There is no error until a unique key or a mixed-up record shows it.
- At once, because every ID will be a duplicate :: Only those with the same millisecond and the same sequence are equal.
- Never, because the sequence keeps them apart :: Each machine starts its own sequence at 0 in each millisecond.
@ unique IDs

? The visits database is down for ten minutes. What should a visitor notice?
% Scenario
+ Nothing :: Yes. Counting happens after the answer, and batches wait in memory up to a limit.
- Slower redirects, because each waits for a timeout :: Then counting is on the visitor's path, which is the mistake to avoid.
- An error page until the database is back :: The feature that matters least would stop the one that matters most.
- A cached page that says the count is unavailable :: Visitors never see counts. Owners do.
@ counting

? A flush is sent, and no answer comes. The server adds the visits of the last five seconds to the same batch and sends it again with the same ID. What goes wrong?
% Debugging
! What does the database do with an ID that it has already stored?
- The first visits are counted twice :: The stored ID prevents exactly that.
- Nothing, because the ID makes the repeat safe :: It is safe only if the contents are the same as before.
- The database rejects the ID as too old :: It has no idea of old. It only knows whether the ID is stored.
+ The new visits disappear if the first attempt had been stored :: Yes. The database skips the whole batch. Close a batch before sending it.
@ counting

? Disabling a link deletes its entry in Redis. An hour later the link still works for some visitors, although the database says "disabled". How can that happen, and what fixes it?
= A server missed in Redis and read the old row from a replica that was behind. The delete happened, and then this server stored the old target for an hour. Fix: disabling writes a "disabled" entry instead of deleting, and servers that fill the cache after a miss store only if nothing is there (NX), so an old value cannot replace it.
@ cache races

? A link gets 40,000 visits a second. All six app servers have it in memory, and the database is idle. Visitors still get errors. Why?
% Architecture analysis
- The entry expires in all servers at once and the database is overloaded :: Six servers asking once each is nothing, and the database is idle.
+ Six servers can answer only about 9,000 a second :: Yes. Answering is work too. A data cache saves the lookup, not the request. A CDN takes the requests away.
- A cache in memory cannot be read by several requests at once :: They can. Reading does not need to exclude other readers.
- The load balancer sends all requests for one link to one server :: It spreads requests over all healthy servers.
@ hot links

? Both replicas are down. The primary is healthy, and creating links fails. A colleague wants to switch off the waiting for a replica. What does that change?
% Architecture analysis
- Nothing, since the primary stores the link either way :: It does store it, and that copy is now the only one.
- Redirects start to work again :: They never stopped. Lookups went to the primary.
+ Links are confirmed again, and lost if the primary's disk dies now :: Yes. It trades the promise "never lost" for being able to create. That can be right for an hour, if somebody decides it knowingly.
- Links may get the same code twice :: The primary key is checked in the primary, with or without replicas.
@ quorum commit

? The monthly job adds a month of visits to the totals, and crashes before it drops the month. On the next night it runs again. When is the total still right?
- When the job runs only once a month :: The repeat after a crash is exactly the problem.
+ When adding and dropping are one transaction :: Yes. After the crash neither has happened, so the repeat starts from the beginning.
- When the job drops the month first :: A crash after that would lose the whole month.
- When a lock stops two jobs from running together :: Only one job ran at a time here. The lock does not undo half of its work.
@ background jobs

? A colleague proposes Cassandra with 12 nodes and a separate Snowflake service "because URL shorteners have to scale". The brief is ours: 50 million links a month. How do you answer?
% Design challenge
= With numbers: 58 creations a second at the peak and 693 GB after five years fit one PostgreSQL primary with two replicas. Redirects are key lookups that replicas and a cache answer. The codes are random, so a Snowflake service would be used by nothing visitors see. Twelve nodes and a service add cost and ways to fail. Then say what would change your mind: links in the tens of terabytes, restores that take too long, or writes in several regions.
@ justification
```

## Summary

- Start from requirements and numbers. Here they said: creating is tiny, redirects are moderate, and **counting** could become the largest part.
- A **short code** is random, 7 **base62** characters. The **primary key** decides who owns it. Collisions are normal, noticed and cheap.
- A short link is **public**. The chance of a guess depends on how full the space is, not on how codes are made.
- **Unique IDs** trade size, order and coordination. **Snowflake** needs machine numbers and clocks looked after, **UUID version 7** needs almost nothing and is twice as large.
- **302 with `no-store`** keeps the count and the off switch. Caching at the edge buys enormous capacity and pays with both.
- Counts are added up in memory and flushed in **closed batches with an ID**, stored in the same transaction. A crash loses seconds, a lost answer loses nothing.
- **Price the design.** Here the number of requests costs more than all machines together. And a cache that must agree with the database is **repaired from it** regularly.
- **Grow in stages.** Each part is there because a number showed what broke without it. Only two parts hold the truth, and all others can be rebuilt.
- Redirects need **any** copy of the data, creating needs the **primary** and one replica. Keep what only owners need off the visitor's path.

Our rows were small: an address of a hundred characters or so. What if people paste the text itself, some of it ten megabytes long, and want it gone in ten minutes? The key stays and nearly everything else moves. That is [the pastebin](https://sanoy24.github.io/system-design-academy-site/design-pastebin/index.md).

## Mastery checklist

```checklist
I can turn a one-sentence request into requirements, and say which question changes which decision.
I can estimate creations, visits and storage, and use the numbers to leave parts out.
I can calculate retries and the chance of a guess for a given code length.
I can explain why "look, then insert" gives one code to two owners, and fix it.
I can compare counters, blocks, Snowflake and UUIDs, and name two ways Snowflake makes duplicates.
I can choose between 301 and 302 with the right cache headers, and say what happens to counting.
I can count visits in batches so that a lost answer changes nothing, and say what a crash loses.
I can draw the six stages from memory, and say for each new part what broke without it.
I can write the tables, indexes and cache entries, and name the question that each index answers.
I can explain how a disabled link could come back through a cache, and what prevents it.
I can say what visitors notice when each part or a whole zone fails, and what traffic would make me redesign.
I can estimate the monthly cost, name the largest line, and say what I would leave out at a tenth of the size.
I can describe a release, a failover of the primary and a restore, step by step.
I can say when a key service, a counter, a Bloom filter or a key-value store would be the better choice.
```
