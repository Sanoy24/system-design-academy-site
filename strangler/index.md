# Migrating with the Strangler Pattern

> Replace a system piece by piece: a façade, a backfill with a change feed, comparing old and new on real traffic, and moving write ownership safely.

Source: https://sanoy24.github.io/system-design-academy-site/strangler/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Replace a running system piece by piece, and keep the way back open until you are sure.

The shop's payment code has to leave the main program. It is old, it stores money as floating-point numbers, and every change to it waits for the shop's release. A team proposes a clean rewrite: nine months of building, then one night when the old code is switched off and the new service takes over.

What happens if, at two in the morning, the new service turns out to round one amount in fourteen wrongly? Switching back sounds easy. But for three hours customers have been paying into the new database, and the old one has never heard of them.

The catalogue already left the monolith, and [data ownership](https://sanoy24.github.io/system-design-academy-site/service-data/index.md) explained who should own what. It left a harder question open: **how do you move a part, and its data, to a new owner while old and new code are both serving traffic, and at every step still be able to go back?**

## What you will learn

By the end of this chapter you should be able to:

- Explain why replacing a system piece by piece is safer than one large switch.
- Put a façade in front of old code, and an anti-corruption layer between the models.
- Copy live data with a backfill and a change feed, and prove it arrived.
- Compare old and new behaviour on real traffic without risking users.
- Move write ownership so that a crash at any point loses nothing.
- State, for every step, what going back costs and what it loses.
- Recognise when this method is not worth it.

It builds on [data ownership](https://sanoy24.github.io/system-design-academy-site/service-data/index.md) and [API gateways](https://sanoy24.github.io/system-design-academy-site/api-gateways/index.md).

## A new bridge beside the old one

A town must replace a busy bridge. Closing it for a year is impossible. So the new bridge is built **beside** the old one. When the first lane is ready, one lane of traffic moves over. If the road surface cracks, the cones move back and drivers use the old lane again. Only when all traffic has crossed for some weeks is the old bridge taken down.

Three things carry over. There is something in front that directs traffic, the cones. The change happens a part at a time. And the old structure stays until the new one has proved itself.

The comparison breaks on one point, and it is the hardest one. A car that crosses either bridge leaves nothing behind. A payment does: it is written somewhere. If two places hold data, you must keep them in agreement, and going back means bringing the writes back too.

## The strangler pattern

A **strangler fig** is a plant that grows on a host tree, takes root, and in time can stand where the tree stood. Martin Fowler borrowed the image for [replacing an old system gradually](https://martinfowler.com/bliki/StranglerFigApplication.html): new code grows around the old, takes over one behaviour after another, and the old code is removed when nothing uses it. It is usually called the **strangler pattern**.

The opposite is a **big-bang** replacement: build everything, then switch once. It gives no feedback from real traffic until the end, and its rollback is all or nothing.

The pattern needs a **seam**: a place where calls can be intercepted and sent one way or the other without changing the caller. The code that sits at the seam and chooses is the **façade**. Microsoft's [description of the pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/strangler-fig) shows the façade sending more and more requests to the new system until it can be removed.

```mermaid
flowchart TB
  G["Callers of payments"] --> F["Façade<br/>chooses per request"]
  F --> O["Old payments module<br/>old tables"]
  F --> A["Anti-corruption layer"]
  A --> N["New payments service<br/>new database"]
```

1. Callers talk to the façade and do not know which side answers.
2. At the start, every request goes to the old module.
3. Requests that are moved go to the new service, through a translator.
4. At the end, the old module, its tables and the choosing code are deleted.

For payments there are two kinds of caller, so there are two façades. Code inside the shop calls the payments module's [public interface](https://sanoy24.github.io/system-design-academy-site/monoliths-modularity/index.md), and behind that interface a switch chooses the old code or a network call. Requests from outside, such as the card provider reporting a result, come through the [API gateway](https://sanoy24.github.io/system-design-academy-site/api-gateways/index.md#routing), where a route chooses. A route can also split traffic by weight. In the Kubernetes Gateway API, [weights on two backends](https://gateway-api.sigs.k8s.io/guides/user-guides/traffic-splitting/) give each its proportional share.

A weight is right for services that share their data. It is wrong while two sides own different data: a customer's next request could land on the side that has not heard of the last one. Until writes have moved, split by **who** is asking or **what** is asked about, not at random.

### Keeping the old model out

The old payments table says `st = 'Y'` and `amt = 19.99`. The new service says `state = 'captured'` and `cents = 1999`. An [anti-corruption layer](https://sanoy24.github.io/system-design-academy-site/ddd/index.md#the-anti-corruption-layer) is the one place that translates between the two, so that the new code never learns what `'Y'` meant. Without it, the new service is born with the old one's habits. It is **temporary** code, and it must be tested as carefully as permanent code, because every migrated row passes through it.

Code like this, which only lets old and new live side by side, is what Fowler calls [transitional architecture](https://martinfowler.com/bliki/StranglerFigApplication.html). It is built to be thrown away. Budget for writing it and for deleting it.

## Before anything moves

A [modular monolith](https://sanoy24.github.io/system-design-academy-site/monoliths-modularity/index.md) gives the starting point: an interface, tables that only one module touches, and a **list of shared transactions**. Check the first two, with a [boundary checker](https://sanoy24.github.io/system-design-academy-site/monoliths-modularity/index.md) and database permissions. A forgotten report that reads `payments` tables directly will break on the last day.

The list is the real work. Placing an order writes the reservation, the order and the payment request in [one transaction](https://sanoy24.github.io/system-design-academy-site/monoliths-modularity/index.md#one-transaction-and-the-price-later). That transaction cannot follow payments into another database. So break it **first, inside the monolith**, while everything is still in one place:

1. The order transaction stops calling payments. It writes the order, the reservation and an [outbox](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md#the-transactional-outbox) row that says "payment requested".
2. A relay reads that row and calls the payments interface. Repeating the call does no harm, because payments ignores an order it already has.
3. The order now shows "payment pending" for a moment. Screens and support staff must cope with that. If a payment can fail, a [saga](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md#sagas) releases the stock.

This is a visible change of behaviour, so release it on its own and watch it. If you break the transaction and move the data in one step, you cannot tell which of the two caused a problem.

## Moving the data

The new service starts with an empty database. Until write ownership moves, **the old database is the owner** and the new one is a [copy](https://sanoy24.github.io/system-design-academy-site/service-data/index.md) that must not be written by anyone else.

### Why not write to both?

The tempting method is a **dual write**: change the code so that every write goes to the old store and then to the new one. Within one database that is safe, because both writes can share a transaction. Across two databases it is not. The program can die between them, leaving one side without the change. And two requests can arrive at the two stores in different orders, leaving them different for ever **with no error at all**. `dualwrite.py` below shows both.

### Follow the changes

The safe method lets only the old database be written, and makes it record each change in the same transaction. A separate job reads that **change feed** and applies it to the new database. The feed can be an [outbox](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md#the-transactional-outbox), database triggers, or [change data capture](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md#change-data-capture) from the database log. The follower is then a [copy of the kind in the last chapter](https://sanoy24.github.io/system-design-academy-site/service-data/index.md), with the same rules: whole rows, a version on every row, apply only newer versions, and record progress never before the write.

Existing rows are not in the feed, so they are copied in a **backfill**:

```mermaid
sequenceDiagram
  participant O as Old database
  participant J as Migration job
  participant N as New database
  J->>O: 1. note the feed position
  J->>O: 2. read the next chunk of rows
  J->>N: translate, write, record the key
  J->>O: 3. read changes after the position
  J->>N: apply if newer, record position
```

1. **Note the feed position first.** Changes made during the copy are then replayed.
2. **Copy in chunks, in key order**, and record the last key in the new database. After a crash the job continues from there. Small chunks with pauses keep the load on the old database low.
3. **Follow the feed** from the noted position, and keep following. The new database now trails by a little. That delay is the **lag**.

Deleted rows need care. A feed made from the table must report deletions, or the new side keeps them for ever. Payments are never deleted, which is one reason they are simpler than most data.

### Prove that it arrived

A job that finished without errors has not proved anything. Compare the two sides: row counts, sums of money per day, checksums of ranges of keys, then row by row where a range differs. Compare **through the translation**, so that `'Y'` and `captured` count as equal. Because the data keeps moving, a row may differ only because of lag. Check it again a little later, and treat what still differs as a bug. Keep the comparison running until the old side is deleted. This is [reconciliation](https://sanoy24.github.io/system-design-academy-site/cross-service-consistency/index.md).

## Moving the reads

Comparing stored rows checks the copy. It does not check the new **code**. For that, use **shadow reads**: for a real request, ask the old side, answer the user from it, then also ask the new side and compare. The new answer is never shown.

GitHub's [Scientist library](https://github.com/github/scientist/blob/main/README.md) packages this idea: the old code is the **control**, the new code the **candidate**, and the control's value is what the caller receives. Three rules apply.

- The candidate must not delay or break the request. Run it after answering, or with a short timeout, and catch every error.
- The candidate must not have **effects**. Shadowing "charge this card" charges it twice. Proxies can also copy traffic, and nginx's [mirror module](https://nginx.org/en/docs/http/ngx_http_mirror_module.html) ignores the answers to the copies. It does not stop the copies from doing things.
- Count and explain every difference. A mismatch rate that is "low" but not understood hides a bug.

When the differences are explained, serve reads from the new side: first for staff, then 1% of customers, then more. Choose by a stable hash of the customer, so that one person stays on one side as the share grows. Do not use Python's built-in `hash` for this: its result for a string [changes between program runs](https://docs.python.org/3.13/reference/datamodel.html#object.__hash__).

One trap remains. The old side is still the owner, so the new one is late. A customer pays, the next page reads from the new side, and it still says "not paid". This is the [read-your-writes](https://sanoy24.github.io/system-design-academy-site/replication/index.md) problem. Either keep recently written records on the old side for reads, or leave this kind of read where it is until writes move.

## Moving the writes

This is the step that changes who owns the data. Before it, the old database leads and the new one follows. After it, the reverse. There must be **no moment with two writable sides**, or two records of the same payment drift apart and neither is right. A moment with **none** is acceptable: a request fails and is retried.

The rule has three steps.

1. **Fence the old side.** A **fence** is a check that stops a writer that should no longer write. Here it is a flag in the old database, read **inside the same transaction** as each write. A flag in the façade is not enough: a slow request, or a copy of the program with an old setting, would get past it. Reading is not always enough either. SQLite lets one writer in at a time, so the program below is safe. On a server database, a transaction can read "writable", and commit after the fence and the drain. In PostgreSQL, a transaction that has read a table keeps a light lock on it until it ends. So raise the fence in a transaction that first runs `LOCK TABLE control IN ACCESS EXCLUSIVE MODE`, which [conflicts with every other lock](https://www.postgresql.org/docs/18/explicit-locking.html). It waits for the writers that have read the flag, holds back new ones, and then changes the flag. Reading the flag with `SELECT ... FOR SHARE` also stops late writers, but under steady traffic there is always another reader holding the row, and the fence can wait for a very long time.
2. **Drain.** Apply the rest of the feed to the new side. The old side accepts nothing more, so the feed now has an end.
3. **Open the new side.** Set its flag to writable, and point the façade at it.

```mermaid
sequenceDiagram
  participant J as Switch job
  participant O as Old database
  participant N as New database
  J->>O: 1. fence: stop writes
  J->>N: 2. apply the rest of the feed
  J->>N: 3. open: allow writes
```

Each step can be repeated without harm, so after a crash the job simply runs again. Between steps 1 and 3 nobody can write. That pause should be short, because the follower was already almost level.

Money adds three duties.

- **Background workers and incoming callbacks write too.** Fence them with the rest.
- **Work in progress moves with the data.** A payment sent to the card provider but not yet confirmed will be finished by the new side. It must use the **same [idempotency key](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md)** as the old code, for instance one derived from the order, or a retry becomes a second charge.
- **New identifiers must not collide** with old ones. If each database counts from its own sequence, set the new one well above the old.

### Keeping the way back

Turn the feed around at the moment of the switch: the new side records its changes, and a follower applies them to the old database. This **reverse sync** keeps the old side current, so going back is the same three steps in the other direction: fence new, drain, open old.

Watch for an echo. If the old feed comes from triggers or the database log, the rows written by the reverse copy appear in it too, and travel back to the new side. A version check stops them from going round for ever. It is cleaner to mark and skip the follower's own writes, or to stop the forward copy after the drain.

Without it, "rollback" means the old code wakes up with old data. Every payment since the switch is missing from its point of view. It will show paid orders as unpaid, and may charge them again.

The reverse copy has its own translator, and it has a limit. If the new service stores something the old model cannot hold, such as a partial refund, that value cannot come back. Hold new features until you no longer need the way back.

## Finishing, and the price of each step back

A migration that stops at 90% leaves two systems, two sets of bugs and a translator that nobody remembers. Finishing means: stop the reverse sync, remove the switch from the façade, delete the old code, and delete the old tables after a backup. Keep a date for it in the plan.

The whole route, with the way back from each step:

| Step | How to go back | What it costs | What is lost |
|---|---|---|---|
| Interface and table rules | Revert the release | A deployment | Nothing |
| Break the shared transaction | Drain the outbox, then revert | Careful ordering | Nothing if drained; else pending requests |
| Backfill and follow | Stop the job, drop new tables | The copying work | Nothing |
| Shadow reads | Turn the flag off | Seconds | Nothing |
| Serve reads from new | Route reads to old | Seconds | Nothing stored; users may have seen wrong values |
| Writes to new, with reverse sync | Fence, drain, open old | A short write pause | Nothing that the old model can hold |
| Writes to new, no reverse sync | Repair by hand | Hours or days | All writes since the switch, on the old side |
| Old tables deleted | Restore a backup | A project of its own | Everything written after the backup |

One warning on the sixth row. If the new database is **dead** rather than wrong, you cannot drain it. The writes not yet copied back stay locked inside it until it recovers. The reverse lag is the amount at risk, so watch it.

## Build it

Four programs, standard library only. SQLite files stand for the two databases.

### The dual write

`dualwrite.py` plays the two failures.

```python
import sqlite3


def database():
    db = sqlite3.connect(":memory:")
    db.execute("CREATE TABLE pay (id INT PRIMARY KEY, state TEXT)")
    db.execute("INSERT INTO pay VALUES (81, 'new')")
    db.commit()
    return db


def write(db, state):
    with db:
        db.execute("UPDATE pay SET state = ? WHERE id = 81",
                   (state,))


def state(db):
    return db.execute("SELECT state FROM pay").fetchone()[0]


class Crash(Exception):
    pass


print("The program dies between the two writes")
for first, second in [("old", "new"), ("new", "old")]:
    dbs = {"old": database(), "new": database()}
    try:
        write(dbs[first], "paid")
        raise Crash  # the second write never runs
    except Crash:
        pass
    print(f"  {first} first:  old={state(dbs['old'])}"
          f"  new={state(dbs['new'])}")

print("Two requests, each writing old and then new")
old, new = database(), database()
write(old, "paid")      # request A
write(old, "refunded")  # request B
write(new, "refunded")  # request B overtakes A
write(new, "paid")      # request A arrives last
print(f"  no error at all:  old={state(old)}  new={state(new)}")
```

```text
The program dies between the two writes
  old first:  old=paid  new=new
  new first:  old=new  new=paid
Two requests, each writing old and then new
  no error at all:  old=refunded  new=paid
```

Changing the order of the writes only changes which side is wrong. The second case is worse: nothing failed, so nothing will retry.

### A backfill that survives a crash anywhere

`follow.py` migrates six payments while the shop changes them. Triggers record every change in the same transaction, `translate` is the anti-corruption layer, and each call of `point` is a place to die. The test kills the job at the first such place, restarts it and compares. Then it does the same for the second, and so on. It runs twice: once recording progress after the rows, once before. It takes some tens of seconds.

```python
import os
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path

OLD = """
CREATE TABLE pay (order_id INT PRIMARY KEY, amt REAL, st TEXT,
                  ver INT);
CREATE TABLE feed (pos INTEGER PRIMARY KEY, order_id INT,
                   amt REAL, st TEXT, ver INT);
CREATE TABLE done (n INT);
INSERT INTO done VALUES (0);
CREATE TRIGGER t1 AFTER INSERT ON pay BEGIN
  INSERT INTO feed (order_id, amt, st, ver)
  VALUES (new.order_id, new.amt, new.st, new.ver); END;
CREATE TRIGGER t2 AFTER UPDATE ON pay BEGIN
  INSERT INTO feed (order_id, amt, st, ver)
  VALUES (new.order_id, new.amt, new.st, new.ver); END;
"""
NEW = """
CREATE TABLE payment (order_id INT PRIMARY KEY, cents INT,
                      state TEXT, version INT);
CREATE TABLE progress (name TEXT PRIMARY KEY, value INT);
"""
STATES = {"N": "pending", "Y": "captured", "X": "refunded"}
# What the running shop does while we migrate.
LIVE = [("UPDATE pay SET st='Y', ver=ver+1 WHERE order_id=?", 2),
        ("UPDATE pay SET st='X', ver=ver+1 WHERE order_id=?", 1),
        ("INSERT INTO pay VALUES (?, 5.0, 'N', 1)", 7)]
steps = 0
crash_at = 0


def point():
    """A place where the program can die."""
    global steps
    steps += 1
    if steps == crash_at:
        os._exit(9)


def translate(row):  # the anti-corruption layer
    order_id, amt, st, ver = row
    return order_id, round(amt * 100), STATES[st], ver


def upsert(new, row):
    new.execute(
        "INSERT INTO payment VALUES (?,?,?,?)"
        " ON CONFLICT (order_id) DO UPDATE SET"
        " cents = excluded.cents, state = excluded.state,"
        " version = excluded.version"
        " WHERE excluded.version > payment.version",
        translate(row))


def get(new, name):
    row = new.execute("SELECT value FROM progress WHERE name = ?",
                      (name,)).fetchone()
    return row[0] if row else None


def put(new, name, value):
    new.execute("INSERT OR REPLACE INTO progress VALUES (?,?)",
                (name, value))


def commit(db):
    point()  # written but not committed
    db.commit()
    point()  # committed


def step(new, rows, name, value, progress_first):
    """Write a batch and record how far we got."""
    if progress_first:  # the wrong way
        put(new, name, value)
        commit(new)
    for row in rows:
        upsert(new, row)
    if not progress_first:
        commit(new)  # flushes the rows...
        put(new, name, value)  # ...then records progress
    commit(new)


def live_write(old):
    n = old.execute("SELECT n FROM done").fetchone()[0]
    if n < len(LIVE):
        sql, key = LIVE[n]
        old.execute(sql, (key,))
        old.execute("UPDATE done SET n = n + 1")
        commit(old)


def migrate(folder, progress_first):
    old = sqlite3.connect(folder / "old.db")
    new = sqlite3.connect(folder / "new.db")
    if get(new, "feed") is None:  # 1. note the position first
        start = old.execute("SELECT coalesce(max(pos), 0)"
                            " FROM feed").fetchone()[0]
        put(new, "feed", start)
        commit(new)
    while True:  # 2. backfill, two rows at a time
        rows = old.execute(
            "SELECT * FROM pay WHERE order_id > ?"
            " ORDER BY order_id LIMIT 2",
            (get(new, "key") or 0,)).fetchall()
        if not rows:
            break
        live_write(old)  # the data changes under our feet
        step(new, rows, "key", rows[-1][0], progress_first)
    while True:  # 3. follow the feed
        event = old.execute(
            "SELECT * FROM feed WHERE pos > ? ORDER BY pos"
            " LIMIT 1", (get(new, "feed"),)).fetchone()
        if event is None:
            break
        step(new, [event[1:]], "feed", event[0], progress_first)


def differences(folder):
    old = sqlite3.connect(folder / "old.db")
    new = sqlite3.connect(folder / "new.db")
    want = {translate(r) for r in old.execute("SELECT * FROM pay")}
    have = set(new.execute("SELECT * FROM payment"))
    old.close()
    new.close()
    return len(want - have)


def run(folder, flag, at):
    return subprocess.run([sys.executable, __file__, str(folder),
                           str(flag), str(at)]).returncode


def trial(progress_first):
    points = broken = 0
    while True:
        with tempfile.TemporaryDirectory() as name:
            folder = Path(name)
            old = sqlite3.connect(folder / "old.db")
            old.executescript(OLD)
            for n in range(1, 7):
                old.execute("INSERT INTO pay VALUES (?,?,'N',1)",
                            (n, 19.99 if n == 1 else 10.0 * n))
            old.commit()
            old.close()
            new = sqlite3.connect(folder / "new.db")
            new.executescript(NEW)
            new.close()
            code = run(folder, int(progress_first), points + 1)
            if code == 0:
                return points, broken
            assert code == 9, code
            points += 1
            assert run(folder, int(progress_first), 0) == 0
            broken += differences(folder) > 0


if len(sys.argv) > 1:
    crash_at = int(sys.argv[3])
    migrate(Path(sys.argv[1]), sys.argv[2] == "1")
else:
    for first, label in [(False, "rows, then progress"),
                         (True, "progress, then rows")]:
        points, broken = trial(first)
        print(f"{label}: crashed at {points} points,"
              f" {broken} runs ended wrong")
```

```text
rows, then progress: crashed at 36 points, 0 runs ended wrong
progress, then rows: crashed at 36 points, 8 runs ended wrong
```

The correct order survives all 36 deaths. Recording progress first loses data in 8 of them: the job believes it has copied rows that it never wrote. Both versions work perfectly if nothing crashes, so an ordinary test cannot tell them apart.

Two limits. `os._exit` ends a process, and does not test power failure. And SQLite commits one writer at a time, so feed positions appear in order. A busier database can show a lower position late, the [late-commit gap](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md#polling-relays-two-traps).

### Shadow reads find the bug

`shadow.py` has a new side built with `int(amt * 100)`, one row that has not arrived, and one request that times out. The user is always answered from the old side.

```python
import zlib

# amount in the old table (a float), and in the new service
old = {n: round(n * 0.01 + 0.99, 2) for n in range(1, 2001)}
new = {n: int(amt * 100) for n, amt in old.items()}  # a bug
new[500] = None  # one row has not arrived yet


def old_read(order_id):
    return round(old[order_id] * 100)


def new_read(order_id):
    if order_id == 700:
        raise TimeoutError("new service is slow")
    return new[order_id]


counts = {"same": 0, "different": 0, "error": 0}
examples = []


def read(order_id):
    answer = old_read(order_id)  # the answer the user gets
    try:
        other = new_read(order_id)
        if other == answer:
            counts["same"] += 1
        else:
            counts["different"] += 1
            examples.append((order_id, answer, other))
    except Exception:
        counts["error"] += 1  # never reaches the user
    return answer


served = [read(n) for n in old]
print("reads served:", len(served), counts)
print("first differences (order, old, new):", examples[:2])
missing = sum(1 for e in examples if e[2] is None)
print("caused by lag:", missing,
      " caused by rounding:", len(examples) - missing)


def use_new(customer, percent):
    return zlib.crc32(customer.encode()) % 100 < percent


customers = [f"customer-{n}" for n in range(10_000)]
at5 = {c for c in customers if use_new(c, 5)}
at20 = {c for c in customers if use_new(c, 20)}
print(f"5% gives {len(at5)}, 20% gives {len(at20)},"
      f" all of the 5% still included: {at5 <= at20}")
```

```text
reads served: 2000 {'same': 1857, 'different': 142, 'error': 1}
first differences (order, old, new): [(14, 113, 112), (15, 114, 113)]
caused by lag: 1  caused by rounding: 141
5% gives 494, 20% gives 2072, all of the 5% still included: True
```

This is the two-in-the-morning bug of the opening, found while users saw only old answers. `1.13 * 100` is a hair below 113 in floating point, and `int` cuts it to 112. The copy in `follow.py` uses `round`. The last line shows that raising the share only adds customers.

### Switching the writer

`switch.py` moves write ownership with fence, drain and open. It kills the switch at every point, in both directions, checks that two sides are never writable together, resumes and compares. Then it tries a late request and two ways back.

```python
import os
import sqlite3
import subprocess
import sys
import tempfile
from contextlib import closing
from pathlib import Path

SCHEMA = """
CREATE TABLE control (writable INT);
CREATE TABLE payment (order_id INT PRIMARY KEY, state TEXT,
                      version INT);
CREATE TABLE feed (pos INTEGER PRIMARY KEY, order_id INT,
                   state TEXT, version INT);
CREATE TABLE applied (pos INT);
INSERT INTO applied VALUES (0);
"""


def connect(folder, side):
    return sqlite3.connect(folder / f"{side}.db",
                           isolation_level="IMMEDIATE")


def write(folder, side, order_id, state):
    """An application write. The fence is checked inside it."""
    with closing(connect(folder, side)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if not db.execute("SELECT writable FROM control"
                          ).fetchone()[0]:
            return False
        row = db.execute("SELECT version FROM payment WHERE"
                         " order_id = ?", (order_id,)).fetchone()
        new = (order_id, state, row[0] + 1 if row else 1)
        db.execute("INSERT OR REPLACE INTO payment VALUES (?,?,?)",
                   new)
        db.execute("INSERT INTO feed (order_id, state, version)"
                   " VALUES (?,?,?)", new)
    return True


def drain(folder, source, target, point):
    """Copy the source's own changes to the target."""
    with closing(connect(folder, source)) as src, \
            closing(connect(folder, target)) as dst:
        copy_feed(src, dst, point)


def copy_feed(src, dst, point):
    seen = dst.execute("SELECT pos FROM applied").fetchone()[0]
    for pos, *row in src.execute(
            "SELECT * FROM feed WHERE pos > ?", (seen,)).fetchall():
        with dst:  # the row and the position together
            dst.execute(
                "INSERT INTO payment VALUES (?,?,?) ON CONFLICT"
                " (order_id) DO UPDATE SET state=excluded.state,"
                " version=excluded.version WHERE"
                " excluded.version > payment.version", row)
            dst.execute("UPDATE applied SET pos = ?", (pos,))
            point()
        point()


def set_writable(folder, side, value, point):
    with closing(connect(folder, side)) as db, db:
        db.execute("UPDATE control SET writable = ?", (value,))
        point()
    point()


def switch(folder, source, target, crash_at=0):
    steps = 0

    def point():
        nonlocal steps
        steps += 1
        if steps == crash_at:
            os._exit(9)

    set_writable(folder, source, 0, point)  # 1. fence
    drain(folder, source, target, point)    # 2. drain
    set_writable(folder, target, 1, point)  # 3. open


def setup(folder):
    for side in ("old", "new"):
        with closing(connect(folder, side)) as db:
            db.executescript(SCHEMA)
            db.execute("INSERT INTO control VALUES (?)",
                       (side == "old",))
            db.commit()
    for order_id in (1, 2, 3):
        write(folder, "old", order_id, "pending")


def rows(folder, side):
    with closing(connect(folder, side)) as db:
        return dict(db.execute(
            "SELECT order_id, state FROM payment"))


def writers(folder):
    count = 0
    for side in ("old", "new"):
        with closing(connect(folder, side)) as db:
            count += db.execute("SELECT writable FROM control"
                                ).fetchone()[0]
    return count


def child(folder, source, target, at):
    return subprocess.run(
        [sys.executable, __file__, str(folder), source, target,
         str(at)]).returncode


def crash_test(source, target):
    points = two_writers = lost = 0
    while True:
        with tempfile.TemporaryDirectory() as name:
            folder = Path(name)
            setup(folder)
            if source == "new":  # already moved, and in use
                switch(folder, "old", "new")
                write(folder, "new", 2, "captured")
                write(folder, "new", 4, "pending")
            code = child(folder, source, target, points + 1)
            if code == 0:
                print(f"{source} to {target}: crashed at {points}"
                      f" points, two writers {two_writers},"
                      f" lost data {lost}")
                return
            assert code == 9, code
            points += 1
            two_writers += writers(folder) > 1
            assert child(folder, source, target, 0) == 0  # resume
            lost += rows(folder, source) != rows(folder, target)


def story():
    with tempfile.TemporaryDirectory() as name:
        folder = Path(name)
        setup(folder)
        switch(folder, "old", "new")
        print("A late request to the old side is accepted:",
              write(folder, "old", 1, "captured"))
        write(folder, "new", 1, "captured")
        write(folder, "new", 4, "pending")
        drain(folder, "new", "old", lambda: None)  # reverse copy
        write(folder, "new", 2, "captured")  # not yet copied back
        print("Only flip the flag back, old side has:")
        print(" ", rows(folder, "old"))
        switch(folder, "new", "old")
        print("Fence, drain, open, old side has:")
        print(" ", rows(folder, "old"))


if len(sys.argv) > 1:
    switch(Path(sys.argv[1]), sys.argv[2], sys.argv[3],
           int(sys.argv[4]))
else:
    crash_test("old", "new")
    crash_test("new", "old")
    story()
```

```text
old to new: crashed at 10 points, two writers 0, lost data 0
new to old: crashed at 8 points, two writers 0, lost data 0
A late request to the old side is accepted: False
Only flip the flag back, old side has:
  {1: 'captured', 2: 'pending', 3: 'pending', 4: 'pending'}
Fence, drain, open, old side has:
  {1: 'captured', 2: 'captured', 3: 'pending', 4: 'pending'}
```

Read the two dictionaries. Order 2 was captured on the new side just before the problem. Flip a flag, and the old side says "pending": the shop would ask for the money again. Fence and drain first, and it is there.

## Worked example

The shop plans the move of 4,000,000 payment rows. All numbers are examples; measure your own.

**Backfill time.** At 1,000 rows a second, gentle enough for the old database, 4,000,000 rows take 4,000 seconds, about **67 minutes**. At 10,000 a second it is under 7 minutes, with ten times the load.

**Can the follower keep up?** The shop writes 20 changes a second and the follower can apply 500. It gains 480 a second on any backlog. If it is stopped for 10 minutes, the backlog is 20 × 600 = 12,000 changes, cleared in 12,000 / 480 = **25 seconds**.

**The write pause.** At the switch the follower is 2 seconds behind, so 40 changes wait. Draining them at 500 a second takes 0.08 s. With the fence and the opening, say 0.2 s. At 20 writes a second about **4 requests** are refused. The callers must retry them, with the same idempotency key.

**Shadow reads.** A week of shadowing compares 1,000,000 reads. A mismatch rate of 0.01% sounds tiny and is **100 wrong answers** to explain before any customer sees the new side.

**The order of release.** Break the shared transaction and run that for two weeks. Deploy the empty service. Backfill and follow. Compare and shadow. Move reads for 1%, then all. Move writes for everyone at once, at a quiet hour, with reverse sync. Keep the old side for one full month-end. Delete.

Writes move all at once here to keep one owner simple. The alternative is to move them **customer by customer**, with the fence flag per customer. It limits the damage of a bug to a few people, but both databases then own data, so every report and job must handle both.

## Trade-offs

| Approach | Good at | Pays with | Suits |
|---|---|---|---|
| Big bang | No temporary code | All risk on one night | Small systems that can stop |
| Strangler, code only | Gradual, easy to undo | A façade | New service uses the same data |
| Strangler with data move | Gradual, ownership moves too | Months of two systems | Large live systems |
| Leave it, clean up inside | No network, no migration | The shared release stays | Most monoliths |

Do not use this pattern when nothing can intercept the calls, a limit Microsoft's page also names. It is not worth it for a small system that may be closed for an evening: stop writes, copy, check, start the new one. And if the reason to move is that the code is messy, [tidy it inside the monolith](https://sanoy24.github.io/system-design-academy-site/monoliths-modularity/index.md). A service boundary does not clean code.

## In real systems

**Stripe** described moving subscriptions to a new table in [four phases](https://stripe.com/blog/online-migrations): write to both and backfill, move the reads, move the writes, remove the old data. It used Scientist to compare reads from old and new before trusting the new table. When it moved the writes, it reversed the copying, from the new table back to the old. Its dual write was between two tables; the danger shown above is greatest when two writes cannot share a transaction.

**Shopify** used the pattern [inside its monolith](https://shopify.engineering/refactoring-legacy-code-strangler-fig-pattern), to move settings out of its large `Shop` model. It defines an interface first, moves callers to it, adds a new data source, writes both, backfills, switches the readers, and only then deletes. The team wanted each step to be easy to reverse. The pattern is not only for splitting into services.

**GitHub** moved groups of tables to another MySQL cluster with a [write cutover](https://github.blog/engineering/infrastructure/partitioning-githubs-relational-databases-scale/) that is fence, drain and open: make the old primary read-only, read its last transaction identifier, wait until the new cluster has it, then redirect writes. It reported that the steps took a few tens of milliseconds for its busiest tables.

**Vitess**, a sharding system for MySQL, offers the steps as commands. In [MoveTables](https://vitess.io/docs/24.0/reference/vreplication/movetables/), switching write traffic first stops writes on the source and waits for the copy to catch up. It starts a reverse replication by default, so that `ReverseTraffic` can switch back. Its documentation says plainly that without reverse replication you will not be able to roll back.

## Common mistakes

**Moving code and data together with a behaviour change.** When something breaks, there are three suspects and one rollback for all of them.

**A dual write across two databases.** It passes every test and drifts in production.

**Trusting the job's exit status.** Only a comparison shows that the data arrived.

**The fence in the router.** A slow request or an old process writes to the side that lost ownership.

**No reverse sync.** The rollback exists on paper and loses every write since the switch.

**Shadowing writes.** Two charges, two emails, two parcels.

**Forgetting the hidden readers.** A nightly report still reads the old table and quietly reports old numbers.

**Never finishing.** The façade and translator become permanent, and the next team inherits two systems.

## Exercises

### 1. Order the steps

A colleague's plan: start the backfill, then start recording changes in a feed, then follow the feed. Which rows can be lost?

<details><summary>Solution</summary>

A row that is copied and then changed **before** the feed starts recording is in neither: the copy has the old value and no event exists. Turn on the recording first, note the position, then copy. Rows changed twice are harmless, because versions decide.

</details>

### 2. Remove the version check

In `follow.py`, replace the line `" WHERE excluded.version > payment.version",` with `"",`. Predict whether the first line of output still says 0, then run it.

<details><summary>Solution</summary>

It still says 0 for "rows, then progress". The feed is applied in order, one change after another, from the noted position, so even if an older event overwrites a newer backfilled row, a later event puts it right. The final state is correct, but **between** those two events the new side showed an old value, which shadow reads or users could see. With a feed that can deliver out of order, or with several followers, the check is what keeps the result correct.

</details>

### 3. Break the fence

In `switch.py`, remove the two lines of `write` that return `False` when the side is not writable. What does the story print, and why is this serious?

<details><summary>Solution</summary>

The late request prints `True`. The old side accepted a capture after the drain had finished, so the new owner never learns of it, though the caller was told that it succeeded. The crash tests still pass, because they send no traffic during the switch. A test of a fence must include a late writer.

</details>

### 4. What is the rollback?

For each, say how you go back and what is lost: (a) shadow reads show 3% mismatches; (b) an hour after the write switch, the new service miscalculates refunds, and reverse sync is running; (c) the same, but the new database's disk has failed.

<details><summary>Solution</summary>

- **(a)** Nothing to undo for users, who got old answers. Fix and continue. Do not move forward.
- **(b)** Fence new, drain, open old. No write is lost, but the wrong refunds are now in both databases, and copying back copied the mistake. Find and correct them.
- **(c)** The new side cannot be drained. Opening the old side loses, from its view, the changes not yet copied back. Either wait for the database to be recovered, or open the old side and then repair from the card provider's records. Decide this before it happens.

</details>

### 5. Design challenge

Move **shipping** out of the shop. It owns a table of parcels, learns of paid orders by an in-process event, and receives tracking updates from a courier. Plan the steps, and say what differs from payments.

<details><summary>Solution</summary>

First replace the in-process event with an outbox in the shop, so that "order paid" survives a restart. Then: interface and table rules; new service with a translator for courier words; feed, backfill, compare. Shipping has **no shared transaction** that must hold, so it is an easier first move. Route the courier's callbacks at the gateway. Shadow the tracking page. Never shadow "book a collection", which would book two vans.

At the write switch, move the event consumer too: stop the old one, note how far it got, and start the new one from there, ignoring repeats by order identifier. Courier callbacks received during the pause must fail in a way the courier retries, or be stored and applied later. Check which the courier does. Reverse sync parcels until a few full delivery cycles have passed.

</details>

## Check your understanding

```quiz
? Why does a big-bang rewrite carry more risk than a strangler migration of the same code?
- New code has more bugs than changed code :: The same code can be written in either approach.
+ Real traffic tests it only at the end, all at once :: Yes. There is no early feedback, and going back means undoing everything.
- It needs two databases, and a strangler does not :: A strangler that moves data also has two databases for a while.
- It cannot be placed behind an API gateway of any kind :: A gateway can route to a rewritten system too.
@ strangler pattern

? The façade sends 10% of requests at random to a new cart service, which has its own database. Customers report carts that lose items. Why?
% Debugging
+ One customer's requests reach two different stores :: Yes. Split by customer while the data is divided, so each stays on one side.
- The weight is too low for the new service to warm up its caches :: A small share is normal. The problem is where each request goes.
- Gateways cannot split traffic :: Many can. The trouble is splitting at random between separate data.
- The new service needs a longer timeout :: Timeouts give errors, not carts that differ between requests.
@ façade

? What is the job of an anti-corruption layer in a migration?
- To check that no database rows are damaged :: That is comparison and reconciliation. The layer is about meaning.
+ To translate, so the new model stays free of the old one :: Yes. Codes and units are converted in one temporary place.
- To block attacks on the old system while code is moving :: That is a security control with a different purpose.
- To speed up the reading of old data by caching the rows :: It adds a step, and so a little delay.
@ anti-corruption layer

? The application writes to the old database and then the new one. Both writes are retried on error. Is the copy safe?
- Yes, retries cover every failure :: A process that dies takes its retry loop with it.
- Yes, if the old database is written first :: The order only decides which side is left behind after a crash.
+ No, crashes and reordered requests make them differ :: Yes. Let one database record the change with the write, and follow that.
- No, unless both databases are the same product :: The product does not matter. There is no shared transaction.
@ dual write

? A backfill job records "copied up to key 5000" and then writes those rows. All tests pass. What is the risk?
% Debugging
+ A crash between the two skips rows for ever :: Yes. On restart the job believes they are copied. Record progress after the rows.
- The rows are copied twice after a crash :: That happens with the other order, and the version rule makes it harmless.
- The feed stops working :: The feed has its own position and is unaffected.
- The job holds every copied row in memory until the end :: The order of two writes does not change memory use.
@ backfill

? Which request must never be sent to the candidate as a shadow copy?
- Show the status of order 81 :: A read has no effect, so it is the ideal candidate.
+ Refund order 81 :: Yes. The candidate would really refund it, a second time.
- List the past payments that one customer has made with us :: A read. Only its answer is compared.
- Work out the total of a basket :: A calculation that stores nothing is safe to repeat.
@ shadow reads

? At the write switch, why is the fence a flag read inside the old database's write transaction, and not a setting in the façade?
% Scenario
- Reading a setting in the façade would slow down every request made :: Speed is not the reason.
- A façade cannot be changed while running :: Many can. The change still does not reach requests already inside.
+ Only the database can stop a writer that is already on its way :: Yes. Slow requests and old processes are stopped at the moment they write.
- The database flag makes the drain unnecessary :: The changes made before the fence still have to be copied.
@ fencing

? Writes moved to the new service yesterday, with no reverse sync. Today it must be rolled back. What happens?
% Scenario
- The old side reads yesterday's data from the new database :: The old code reads its own tables.
- Nothing is lost, since the old database was never deleted :: It exists, but it has not received any write since the switch.
+ The old side lacks every write since the switch :: Yes. They must be copied back by hand before or after reopening.
- Nothing is lost, because the old feed replays all of them :: The old feed carried changes towards the new side only.
@ rollback

? Describe the three steps that move write ownership, and what a crash between them leaves behind.
= Fence the old side so it refuses writes, checked inside the write transaction. Drain: apply the rest of its feed to the new side. Open the new side for writes. After a crash nobody may be able to write, but there are never two writers, and each step can be repeated, so the job is run again.
! One side must stop before the other starts.
@ fencing

? You may keep only one of: a row comparison, or shadow reads. Say what each would miss, and which you would keep for a service with complex new read logic.
= A row comparison checks the copied data and misses bugs in the new code that reads it. Shadow reads check the new code on real requests but never look at rows nobody asked for. For complex new read logic, shadow reads find the more likely bugs, while accepting that rarely read data stays unchecked.
! One checks data, the other behaviour.
@ verification
```

## Summary

- The **strangler pattern** replaces a system piece by piece behind a **façade**, with an **anti-corruption layer** keeping the old model out.
- Break **shared transactions** inside the monolith before moving anything.
- Copy data with a **change feed** and a **backfill**, not a **dual write**. Note the position first and record progress last.
- **Compare** the data, and test the new code with **shadow reads** that have no effects.
- Move writes by **fence, drain, open**: never two writers, sometimes none for a moment.
- **Reverse sync** is what makes rollback real. Deleting the old path ends it, so finish deliberately.

Part 7 has dealt with where the boundaries go and how to move them. Part 8 asks how big the system behind them must be. How many requests, how much storage and how many machines does a shop need? That is [traffic estimation and capacity planning](https://sanoy24.github.io/system-design-academy-site/estimation/index.md).

## Mastery checklist

```checklist
I can explain why gradual replacement is safer than one switch
I can choose a seam and describe what the façade routes by
I can say what to untangle before any data moves
I can backfill and follow live data so that a crash at any point is safe
I can compare old and new without affecting users
I can move write ownership without ever having two writers
I can state the cost and loss of rolling back from each step
I can say when this pattern is not worth its temporary code
```
