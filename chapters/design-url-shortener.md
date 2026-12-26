A concert hall prints 200,000 posters. In one corner is a short address, `sho.rt/aZ3kP9x`. Whoever types it lands on the ticket page, whose real address is 140 characters long.

The program behind that corner looks like an afternoon's work: a table with two columns, one insert, one lookup. Now add what the poster needs. Nobody else may ever be given the same seven characters. The address must work on the night the database server dies. If the ticket page turns out to be a fraud, it must stop working within a minute. And the concert hall would like to know how many people came.

The table still has about two columns. The design is everything around it.

This is the first of the design projects. It follows [the method you know](#/requirements) from the first question to the last trade-off, and every number in it is worked out in front of you.

## What you will learn

By the end of this chapter you should be able to:

- Take a one-sentence request through all steps of a design, and give a reason for each decision.
- Choose how to make a short code, and calculate collisions, length and the chance of a guess.
- Compare ways to make **unique IDs** on many machines: counters, blocks, Snowflake and UUIDs.
- Choose the right redirect status and cache headers, and say what each does to the visit count.
- Count thousands of visits a second without making a visitor wait.
- Say what fails when each part fails, and what traffic would make you redesign.

You need [estimation](#/estimation), [REST APIs](#/rest-apis), [CDNs and multi-layer caching](#/cdn-multilayer) and [database scaling](#/database-scaling).

## Start with a cloakroom

At a theatre you hand over a coat and get a ticket with a number. The ticket is small and the coat is large. The attendant finds the coat by the number, without knowing you.

Three rules make it work. No two coats share a number. The rail is in order of number, so finding is quick. And holding the ticket is enough: whoever shows it gets the coat.

The comparison breaks in two places. A coat is collected once, but a link is opened again and again, so finding matters far more than storing. And a cloakroom reuses its numbers the next evening. A short link is printed on paper, so a number given out again sends people to a stranger's coat.

## Your turn first

You learn design by deciding, and a finished answer hides the decisions. Take 30 to 45 minutes with the problem below before you read on. Then compare: a different answer with a good reason is worth more than the same answer without one.

<design-url-shortener></design-url-shortener>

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

Save this as `capacity.py`. The two sizes on disk are measured further down, not guessed. The peak factor and the number of active days are assumptions, marked as such.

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

| Request | Success | Other answers |
|---|---|---|
| `POST /api/links` | 201 with the code | 400 bad target, 422 key reused, 429 too many |
| `GET /aZ3kP9x` | 302 to the target | 404 unknown, 410 expired or disabled |
| `GET /api/links/aZ3kP9x/stats` | 200, visits per day | 404 if not yours |
| `DELETE /api/links/aZ3kP9x` | 204 | 404 if not yours |

```http
POST /api/links HTTP/1.1
Authorization: Bearer ...
Idempotency-Key: 5f0c9d1e
Content-Type: application/json

{"url": "https://tickets.example/hall/2027/spring?seat=any"}
```

Three details matter.

**Creating is not idempotent by nature.** If the answer is lost, the client asks again and gets a second link. That is only untidy, but the owner may print one and watch the count of the other. The `Idempotency-Key` makes [a repeat return the first link](#/connections-timeouts). The same key with a different body is a mistake in the caller, and gets 422. We keep each key for a day, with a [unique constraint](#/transactions), in the same transaction as the link.

**404 and 410 say different things.** RFC 9110 describes 410 as [a resource that is no longer available, where the condition is likely to be permanent](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.11). A visitor with an expired poster deserves to read that the link has ended, not that they mistyped it.

**The redirect lives at the root, and the API under `/api/`.** Codes always have seven characters, so a path such as `/api` or `/help` can never be a code. If you add custom names later, you need a list of reserved words.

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

In the first version both servers were told that the code is theirs, and one poster now leads to the other owner's page. The gap between looking and inserting is only closed when **one** step does both. The [primary key](#/relational-sql) does: the second insert changes no row, the server sees 0, and draws again.

```sql
INSERT INTO links (code, owner_id, target, created_at, expires_at)
VALUES ($1, $2, $3, now(), now() + interval '5 years')
ON CONFLICT (code) DO NOTHING;
```

Set a limit, such as five tries. Five misses in a row are about as likely as 1 in 2 million billion when 0.085% of the space is full. If it happens, something is broken, for example a random source that repeats itself, and an error with an alarm is better than an endless loop.

## Unique IDs across many machines

Our codes are random because people see them. Most systems need another kind of ID as well: for orders, messages, photos, and here for each batch of counted visits. Nobody guesses them, but there are many, and many machines make them at once. The problem is worth learning properly here, because later designs use it.

What can you ask of an ID? That it is **unique**, always. Perhaps that it is **small**, because it is repeated in every index and every reference. Perhaps that it **roughly follows time**, so that new rows land at [the right edge of the index](#/storage-engines) and "the newest 20" is a simple range. And perhaps that machines can make it **without asking anyone**, so that no single part can stop all creation. No method gives all of these at their best.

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

1. **A second machine 5.** It makes the same ID, and no error appears anywhere. Machine numbers must be handed out by something that never gives one twice, for example [a lease in a coordination service](#/coordination-locks). Copying a configuration file to a new server is the classic way to go wrong.
2. **The clock goes back.** [Clocks are corrected](#/time-clocks), sometimes backwards. The generator remembers its last millisecond and refuses to work until time has caught up. Twitter's version [did the same](https://github.com/twitter-archive/snowflake/tree/snowflake-2010). A refusal of 20 ms is a small fault. A duplicate order number is a large one.
3. **The clock goes back and the process restarts.** The memory of the last millisecond is gone, and the same ID comes out again. Defences are to store a "used up to" time on disk now and then and start after it, or to take a new machine number at every start.

**Which one for us?** Not for the code: a 64-bit number takes up to 11 characters in base62, as `codes.py` printed, and it reveals its time and its neighbours. For the ID of a counting batch we use the server's name, a random value drawn at each start, and a counter. No clock is involved, so none can break it.

And in general? If everything goes into one database, use its sequence. If many programs create rows and 16 bytes for each reference are acceptable, UUID version 7 is the least work. Choose Snowflake when 64 bits matter and you can look after machine numbers. The RFC adds a warning for all of them: [do not assume that UUIDs are hard to guess](https://www.rfc-editor.org/rfc/rfc9562.html#section-8). An ID says **which** thing you mean, never that you may see it.

## Model the data

Start from the questions the system must answer, each with its frequency:

1. The target for a code: 5,800 a second.
2. The visits per day for a code: rarely, when an owner looks.
3. An owner's links, newest first: rarely.
4. Links that have expired: once a day.

The first is a lookup of one row by one key. Almost any store can do it, so the choice of database rests on the rest. We take PostgreSQL: a primary key that judges races, transactions for the idempotency key, and one ordinary index each for questions 3 and 4. A [key-value store](#/key-value-document) would be a sound choice too. It earns its place when one machine is no longer enough, and at 693 GB and 58 creations a second we are not there.

The `links` table is the one in `size.sql`: `code`, `owner_id`, `target`, `created_at`, `expires_at` and `disabled`. The indexes for questions 3 and 4 come on top of the 231 bytes. Add perhaps a quarter, and measure.

**Expired links keep their row.** A nightly job sets `target` to `NULL`, which removes the private part and most of the bytes, and leaves the code. If it deleted the row, the random generator could draw that code again, and an old poster would lead to a new owner's page. This is no rare event, as exercise 2 shows.

**Visits live in another database.** One row for each link and day, partitioned by day. Its heavy writes then cannot slow down the lookup that every visitor needs, and it can fail without stopping redirects. After three months a job adds the finished days to a total for each link and [drops the old partition](#/partitioning-sharding/dropping-old-data).

## Draw the architecture

```mermaid
flowchart TB
  V[Visitors and owners] --> LB[Load balancer]
  LB --> A[App servers<br/>6, in 3 zones]
  A -->|"1: look up"| R[(Redis<br/>popular links)]
  A -->|"2: on a miss"| L[(Links: 2 replicas)]
  A -->|"create, disable"| P[(Links: primary)]
  P -.->|replication| L
  A -.->|"counts, every 5 s"| S[(Visits database)]
```

Follow a visit through it:

1. The load balancer picks a healthy app server. App servers [keep no state that must survive](#/stateless-scaling), so any of them will do.
2. The server checks the shape of the code: seven characters, all in the alphabet. If not, it answers 404 at once.
3. It looks in its own memory, then in Redis, then in a replica of the links database. The first that knows wins, and the answer is stored on the way back.
4. It checks the expiry time and the `disabled` flag, and answers 302, 404 or 410.
5. It adds one to a counter in memory. Every five seconds the counts go to the visits database. The visitor is long gone.

Now what each part is for, and why it is there at all:

- **App servers.** Suppose a load test finds that one handles 1,500 requests a second within the target. In three zones we [run each at two thirds](#/estimation/headroom-and-losing-a-zone), 1,000, so 5,800 a second needs 6. If a zone fails, four remain and carry 6,000.
- **Links primary and two replicas.** They are there for safety before speed. A creation is confirmed when the primary **and at least one replica** have it, with [quorum commit](#/replication/quorum-commit). Losing the primary then loses no confirmed link.
- **Redis.** Is it needed? The next section measures before it answers.
- **Visits database.** Separate, for the reasons above.

There is no message queue. Five-second batches from memory do that job at this size, and the brief allows a small loss. A queue would add [a system to run](#/message-queues) and take away nothing we suffer from yet.

## The redirect

### Do we need a cache?

Measure the database first. With the million links from `size.sql`, PostgreSQL 18 in a container on a laptop with 14 logical processors, and `pgbench` with 16 connections, looking up random codes gave about **48,700 a second** at 0.33 ms each. Every lookup also read a helper table to pick its code. We need 5,800. For that data set, no cache is needed.

But the test was kind: a million links fit in memory. Ours are 3 billion. The primary key index alone will be about 92 GB, and a lookup outside memory costs one or two disk reads. At the peak that could be over 10,000 random reads a second. A good SSD can do it, but with little to spare, and one more index or a slow backup eats it.

Links are not visited evenly. A link is busy in its first days, and most are then nearly silent. So a small part of the data gets most of the visits. Room for 10 million links at an assumed 400 bytes each is 4 GB, one small Redis. We use it for two reasons: steady latency, and a database that stays far from its limit. Watch the real [hit ratio](#/caching-basics), because the skew is an assumption until you see traffic.

And because [a cache must never be the only thing that keeps you up](#/caching-patterns/cache-down-must-not-mean-site-down), load-test the two replicas with Redis switched off.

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

### Keep the caches honest

Two caches of our own hold each popular link: the memory of an app server, for 10 seconds, and Redis, for an hour. How long can a disabled link still work? If nothing told Redis, over an hour. So creating and disabling also write to Redis, after the database has committed. The details decide whether it works.

**Do not delete on disable. Write "disabled".** Deleting leaves a gap. A server that missed a moment ago may have read the old row from a replica that is behind. It then stores the old target in the empty place, for an hour. This is [a race you have met](#/invalidation-consistency). So:

- Disabling sets the entry to "disabled", whatever is there.
- A server that fills the cache after a miss uses `SET ... NX`, which stores only if nothing is there. An old value can never replace "disabled".

After an hour the entry expires, and by then the replica has long caught up. If it could be an hour behind, you should have been woken long before.

**Unknown codes** are stored as "not found" for 30 seconds, also with `NX`, so that a mistyped address in a popular post does not reach the database each time. Creating a link writes its entry without `NX`, so it replaces such a "not found", and a new link works at once even if the replicas lag.

Add it up: a disabled link works for at most 10 more seconds, from app server memory, **if** the write to Redis succeeded. If it failed, the server tries again, and tells the owner "disabled, may take up to an hour" instead of claiming success. That sentence in the interface is part of the design.

## Build it

The part of this design that is most often wrong is the counting, so build that here. The simple way, `UPDATE visits SET n = n + 1` during the redirect, has two faults. The visitor waits for a write they do not care about, and if the visits database is down, redirects fail with it. A popular link also becomes [a hot row](#/hot-spots/write-hot-keys) that all servers queue for.

So each server adds up in memory and writes the sums. 5,800 visits a second in windows of five seconds are at most 29,000 rows for all servers together, and fewer when links are popular: a thousand visits to one link become one row.

One question remains, the usual one: a server sends a batch, and the answer does not come. Was it stored? If it sends again, the visits may count twice. If not, they may be lost. The batch therefore carries [an ID that is stored in the same transaction](#/delivery-idempotency). Save this as `counting.py`:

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
3. **The crash did.** 300 visits were only in memory and are gone. The program does not protect them, and the brief allows it. At the peak one server gets about 970 visits a second, so a crash loses up to about 4,800 of them. An orderly shutdown flushes first.

If visits were money, for example in advertising, this would be wrong. You would write each visit to [a durable log such as Kafka](#/kafka) before answering, or accept the loss and say so in the contract.

Two limits belong in the real program. The waiting batches must be bounded: when the visits database is away for long, drop the oldest and raise an alarm, or a counting fault becomes a memory fault that takes redirects down. And rows in `batches` can be deleted after a few days, once no server could still repeat them.

A visit is also not a person. Chat programs open links to show a preview, and scanners open them to look for fraud. Call the number "visits", and filter known robots when you show it.

### The whole service

In the lab you build the complete service in Python: codes and collisions, target checks, redirects, the cache, counting that survives a lost answer, and creation that can be repeated safely. Its tests kill the server and check what remains.

<lab-url-shortener></lab-url-shortener>

## Find the limits, then scale

A design is finished for a size. Say which part breaks first as traffic grows, and what you would do then. Do not build it now.

**At 5 times the traffic**, about 29,000 redirects a second. App servers go from 6 to about 30, which is only money. Redis is still comfortable. The visits database is next: up to 29,000 rows a second. Lengthen the flush window for quiet links, or split the visits by code over several databases, which is easy because nothing joins them.

**At 20 times**, over 100,000 a second, the links reach 14 TB in five years. Restoring a backup of that size takes too long, which usually hurts before speed does. Now [shard](#/partitioning-sharding) by a hash of the code. A redirect goes to one shard. The question "this owner's links" touches all of them, so it gets its own table, sharded by owner. This is also the point where a managed key-value store becomes the simpler choice. New links get 8 characters. Old ones keep their 7, because nothing says that all codes must be equally long.

**Visitors far away.** From Sydney to a server in Virginia a round trip takes, say, 200 ms. A new connection needs one for TCP, one for TLS 1.3 and one for the request: 600 ms before the browser even learns where to go. App servers, a cache and a read replica in a second region bring this down to local round trips. Creation can still go to one primary, since people wait gladly for that. That is [a read-local, write-global design](#/multi-region), the easy kind.

**At the edge.** The largest step is to let a [CDN](#/cdn-multilayer) answer, with the price that your servers no longer see each visit. The worked example does it for one link.

## When parts fail

| What fails | What visitors and owners notice | Why, and what we do |
|---|---|---|
| One app server | A few failed requests | The balancer removes it. Up to 5 s of its counts are lost |
| Redis | Redirects a little slower | Replicas take all lookups, as tested. Short timeouts, so nobody waits for a dead cache |
| Links primary | No creating or disabling for a minute or so | Redirects use replicas and caches. A replica is promoted |
| Visits database | Counts stop growing | Batches wait in memory, up to the limit |
| A zone | Little | Four app servers carry the peak. If the primary was there, see above |
| Bad release | Possibly everything | [Release step by step](#/safe-delivery), watch the share of 404 |

The table shows why the two availability targets were worth separating. **Redirects need any one copy of the data. Creating needs the primary.** Nothing on the visitor's path waits for a part that only owners need.

Two failures deserve more thought.

**The primary dies and cannot be reached to disable a fraudulent link.** For a minute the off switch does not work. If that is not acceptable, let the abuse team write "disabled" straight into Redis, and repeat the database write later.

**Everything is healthy and the answer is wrong.** A bug that answers 404 for good links makes no server unhealthy. So measure what visitors see: the share of 302, 404 and 410, and a test link in each region that is opened every minute. A sudden rise of 404 is either a bug or a scanner, and both are worth a look.

## Security and abuse

A shortener hides where a link goes. That is useful to people who want to hide it, so abuse is a normal state, not an accident.

- **Fraud and malware.** Check targets when a link is created, and again later, because a page can turn bad after a week. Google's Safe Browsing, for example, lets programs [check addresses against its lists of unsafe web resources](https://developers.google.com/safe-browsing/reference). Offer a report button, and show the target before visiting on request.
- **Which targets are allowed.** Accept only `http` and `https`. A `javascript:` address has no place here. Refuse control characters, because a line break inside `Location` could [start a new header](https://www.rfc-editor.org/rfc/rfc9110.html#section-5.5). Refuse your own domain, or two links could send a browser in circles.
- **Keep the domains apart.** Serve short links from one domain and the signed-in website from another, so that no login cookie is ever sent with a visit.
- **Scanning.** [Limit the 404 answers](#/rate-limiting) for each address, not only the requests, because a scanner misses over 99.9% of the time. It will [move between addresses](#/abuse-ddos), so this slows it and does not stop it.
- **Creating in bulk.** Limit for each account, with lower limits for new ones.
- **Personal data.** Long addresses can hold names and tokens. Do not write targets to logs, and do not keep visitors' IP addresses for a feature that only needs a sum.

## Worked example: one link, 40,000 visits a second

A singer with 80 million followers posts one of our links. Within a minute it gets 40,000 visits a second. What happens?

**The database notices nothing.** Each app server holds the link in memory and asks Redis again every 10 seconds. The caches do what they are for.

**The app servers do.** Six servers at 1,500 a second can answer 9,000. The other 31,000 wait or fail, and with them the visitors of every other link. Caching the data did not remove the work of answering. We would need 27 servers at full load, 40 with a safe margin, within a minute. [Autoscaling](#/stateless-scaling) is not that fast.

So move the answer closer to the visitor. Put a CDN in front and send, for links marked as busy:

```http
HTTP/1.1 302 Found
Location: https://singer.example/tour
Cache-Control: public, max-age=0, s-maxage=60
```

`s-maxage=60` lets the CDN keep the answer for a minute. `max-age=0` makes a browser ask again each time, and it asks the CDN. If the CDN has 300 locations and each fetches once a minute, we get **5 requests a second** in place of 40,000.

Now pay the bill for it:

1. **Counting.** Our servers see 5 of 40,000 visits. The count for these links must come from the CDN's logs, which arrive some minutes later. A link must be counted from one source at a time, or visits count twice.
2. **Disabling.** The CDN may keep an answer that was up to 10 seconds old already, for 60 more. That is 70 seconds, over our promise of a minute. Use `s-maxage=45`, which gives 55, and [purge](#/cdn-multilayer/purging-and-versioned-urls) as well. At 45 seconds we get about 7 requests a second, still nothing.
3. **Cost.** The CDN charges for each request. For quiet links the cache does nothing: a link with ten visits a day is never in the CDN's cache when the next one comes.

**Decision:** put the CDN in front of all redirects, although quiet links gain no caching from it. We cannot know which link will be busy next, and changing DNS in the middle of a rush is too late. The CDN also helps against [attacks](#/abuse-ddos), so the price per request buys more than one thing. Links get `no-store` until a server sees one pass 100 visits a second, and then `s-maxage=45`. Only a few links ever change, and they are the ones that could hurt the rest.

## Trade-offs

Every decision in one place, with what would change it.

| Decision | Instead of | Because | Redesign when |
|---|---|---|---|
| Random code, 7 characters | Counter, hash | No order to follow, collisions are cheap | The space is over 1% full: add a character |
| PostgreSQL, one primary | Sharded or key-value store | 58 writes a second, 693 GB | A restore takes longer than you can accept |
| 302, `no-store` | 301, cached | Counting and the off switch | Nobody needs the count |
| Counts in memory, 5 s | Kafka, or a write for each visit | Little to run, small loss allowed | Visits are billed, or you need detail |
| Redis | Only the database | Steady latency | The working set fits in database memory |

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

Keeping a row without its target costs about 110 bytes with its index in place of 231: the 120-character target is gone. For 3 billion that is roughly 330 GB, on a disk that costs little. You could also keep only the codes, in a table of their own.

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

- **API:** `PATCH /api/links/CODE` with a new `url`, and an [ETag with `If-Match`](#/rest-apis/two-people-one-order), so that two colleagues do not overwrite each other.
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
- Redirects need **any** copy of the data, creating needs the **primary**. Keep what only owners need off the visitor's path.

Our rows were small: an address of a hundred characters or so. What if people paste the text itself, some of it ten megabytes long, and want it gone in ten minutes? The key stays and nearly everything else moves. That is [the pastebin](#/design-pastebin).

## Mastery checklist

```checklist
I can turn a one-sentence request into requirements, and say which question changes which decision.
I can estimate creations, visits and storage, and use the numbers to leave parts out.
I can calculate retries and the chance of a guess for a given code length.
I can explain why "look, then insert" gives one code to two owners, and fix it.
I can compare counters, blocks, Snowflake and UUIDs, and name two ways Snowflake makes duplicates.
I can choose between 301 and 302 with the right cache headers, and say what happens to counting.
I can count visits in batches so that a lost answer changes nothing, and say what a crash loses.
I can say what visitors notice when each part fails, and what traffic would make me redesign.
```
