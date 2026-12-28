# Data Consistency Across Services

> Write down the rules that connect services, name a source of truth for each fact, and reconcile two large data sets without false alarms.

Source: https://sanoy24.github.io/system-design-academy-site/cross-service-consistency/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Equal totals can hide mistakes that cancel out. Compare item by item, and repair from the service that owns the fact.

On Monday morning the finance team compares two numbers. The Orders service had 1,000 orders on Sunday. The Payments service captured 1,000 payments. Even the totals agree, to the cent. Everybody is satisfied.

Behind those equal numbers, one customer has an order that was never paid. Another was charged twice for the same order. A third paid 5 euros too little and a fourth 5 euros too much. Four mistakes, and they cancel each other out.

Every service did its own work correctly. Each has a sound database with proper transactions. But no transaction covers the *fit* between them, and nobody is looking at it.

Earlier chapters gave you the tools that move changes between services: the [outbox](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md#the-transactional-outbox), [sagas](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md#sagas), [idempotent consumers](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md). This chapter is about the design around them. Which facts must agree at every moment, and which may be late? Who is right when two services disagree? And how do you find and repair the cases that slipped through?

## What you will learn

By the end of this chapter you should be able to:

- Write down the rules that connect several services, and give each one a time limit.
- Name the source of truth for each fact, not for each service.
- Choose between one database, two-phase commit, a saga, and a later repair, with a reason.
- Compare two large sets of data cheaply, and classify each difference.
- Tell a real error from a change that is still on its way.
- Repair a copy without overwriting a newer change, and know when a program must not repair alone.
- Watch the checker itself, so that its silence means something.

It builds on [data in a service architecture](https://sanoy24.github.io/system-design-academy-site/service-data/index.md) and [atomic commit](https://sanoy24.github.io/system-design-academy-site/atomic-commit/index.md).

## Counting the warehouse

A warehouse closes for a day once a year and counts everything. The count is compared with the books. If the books say 40 lamps and the shelf holds 38, someone writes down the difference, looks for the reason and corrects the books.

Now try it while the warehouse is open. Lamps are moving. A box may be on a trolley between two halls, and you count it twice or not at all. The two numbers differ although nothing is wrong. So you either stop the trolleys, or you note which boxes were moving and look at those again later.

Three lessons carry over. Good books still need a count, because boxes fall off trolleys. A difference found while things move is a question, not an answer. And a correction has a reason and a signature.

The comparison is weak in one place. In a warehouse the shelf is always right. Between two services, you must first decide which one is the shelf.

## Start with the rules, not with the tools

An **invariant** is a rule that must hold, such as "an order is paid at most once". Inside one database, constraints and [transactions](https://sanoy24.github.io/system-design-academy-site/transactions/index.md) protect it. When its facts live in two services, you have to ask a question that a single database hides: **for how long may it be broken?**

Ask it for the shop. Catalogue, Payments and Shipping are services with their own databases. Orders and Stock share one.

| Rule | Facts live in | May be broken for | So |
|---|---|---|---|
| Never sell a unit that is not there | Orders, Stock | Never | One database, one transaction |
| A paid order has exactly one captured payment | Orders, Payments | Minutes | Saga, idempotency key, daily check |
| Nothing ships before it is paid | Shipping, Payments | Never, but a refusal is fine | Check before the act |
| The search page shows the current price | Catalogue, Search | A minute | Events to a copy |
| Our captures equal the provider's statement | Payments, the provider | A day or two | Reconciliation |

Three things are worth noticing.

- **"Never" is expensive, so it needs a reason.** The honest question is not "should it be right?" but "what does one wrong minute cost?" An old price on the search page costs nothing if the order uses the price from the Catalogue. A unit sold twice costs an apology and a refund.
- **Some rules only forbid an action.** "Nothing ships before it is paid" does not need both sides to change together. Shipping starts only when it holds proof of payment. If the proof is late, the parcel waits. The rule is never broken, because the delay falls on the safe side. Look for such an order of steps before you look for a protocol.
- **Every "may be late" needs a number.** "Eventually" cannot be tested. "Within ten minutes" can, and it later becomes an alert.

### Name the owner of each fact

The **source of truth** for a fact is the place that is right by definition when copies differ. [One owner for each fact](https://sanoy24.github.io/system-design-academy-site/service-data/index.md#one-owner-for-each-fact) introduced it. The common mistake is to name an owner for each *thing*: "the order belongs to Orders". One order holds facts with different owners:

| Fact in the order | Owner | What the others hold |
|---|---|---|
| Items, quantities, agreed price | Orders | A receipt in Payments |
| Whether money was captured, and how much | Payments | A state in Orders |
| Whether the bank really moved the money | The provider | A record in Payments |
| Where the parcel is | Shipping | A state in Orders |

Without this table a repair is a guess. If Orders says "paid" and Payments has no capture, which one do you change? The table says: money is Payments' fact, so Orders is wrong. The most recent value and the most common value are both bad judges. An old, correct record beats three fresh copies of a mistake.

### Choose the mechanism

```mermaid
flowchart TB
  A["Must both facts change together,<br/>with no moment in between?"] -->|yes| B["Can they live in<br/>one database?"]
  A -->|no| C["Can the second step<br/>be refused?"]
  B -->|yes| D["One database,<br/>one transaction"]
  B -->|no| E["Atomic commit, or<br/>change the rule"]
  C -->|yes| F["Saga with<br/>compensations"]
  C -->|no| G["Event through<br/>an outbox"]
```

1. **Together, and one database is possible.** Move the two facts into one service. This is the cheapest correct answer, and a boundary between services is not sacred.
2. **Together, but not in one database.** [Atomic commit](https://sanoy24.github.io/system-design-academy-site/atomic-commit/index.md), or a [distributed SQL database](https://sanoy24.github.io/system-design-academy-site/distributed-sql/index.md) that does it for you. Everyone waits for the slowest participant, and a failure at the wrong moment can block them. Outside partners offer neither. So first ask whether the rule can be weakened: reserve the stock now, confirm later.
3. **Not together, and the second step can say no.** A card is declined, a hotel is full. A [saga](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md#sagas) undoes the earlier steps.
4. **Not together, and the second step cannot say no.** The search index has no opinion about a price. Publish the change through an outbox and repeat it until it is applied.

Below all four belongs a fifth: **reconciliation**, a regular comparison of the two sides that repairs what differs. It does not replace the others. It finds what they missed.

## Why a good design still drifts

You use an outbox. The consumers are idempotent. What can still go wrong?

- **A bug.** A consumer had a wrong rounding rule for three weeks. It acknowledged every message.
- **A message that was given up.** After five tries it went to a [dead-letter queue](https://sanoy24.github.io/system-design-academy-site/failure-handling/index.md), and nobody looked there.
- **A manual fix.** Someone ran an `UPDATE` directly on the table at night. No event was written.
- **A restore.** One service [went back to last night's backup](https://sanoy24.github.io/system-design-academy-site/service-data/index.md#check-it-because-it-will-drift), and the others did not.
- **A retry after the memory was gone.** The consumer keeps message identifiers for seven days. Someone replays a topic from last month.
- **The outside world.** The provider captured the money, and its answer never reached you.

No protocol inside the services finds these, since each protocol assumes that the code does what it was meant to do. A comparison assumes nothing. It only looks at the results. That independence is its value, so write it apart from the code it checks. If the checker calls the same rounding function, it repeats the same bug.

## Totals are not enough

Back to Monday morning. Save this as `totals.py`. It builds the Sunday of our shop with four faults, and compares it in two ways.

```python
from collections import defaultdict

# order: amount in cents, as the Orders service knows it
orders = {n: 1000 + 500 * (n % 4) for n in range(1, 1001)}

# (payment, order, amount), as the Payments service knows it
payments = [(f"p{n}", n, amount) for n, amount in orders.items()]
del payments[17 - 1]                         # never captured
payments.append(("p1001", 41, orders[41]))   # captured twice
payments[55] = ("p57", 57, orders[57] - 500)
payments[77] = ("p79", 79, orders[79] + 500)

print("orders:  ", len(orders), "total", sum(orders.values()))
print("payments:", len(payments), "total",
      sum(amount for _, _, amount in payments))

by_order = defaultdict(list)
for payment, order, amount in payments:
    by_order[order].append((payment, amount))

for order in sorted(orders.keys() | by_order.keys()):
    found = by_order[order]
    if order not in orders:
        print(f"order {order}: extra, nobody ordered it")
    elif not found:
        print(f"order {order}: missing, no payment")
    elif len(found) > 1:
        print(f"order {order}: duplicate,", [p for p, _ in found])
    elif found[0][1] != orders[order]:
        print(f"order {order}: different, {orders[order]} ordered,"
              f" {found[0][1]} paid")
```

```text
orders:   1000 total 1750000
payments: 1000 total 1750000
order 17: missing, no payment
order 41: duplicate, ['p41', 'p1001']
order 57: different, 1500 ordered, 1000 paid
order 79: different, 2500 ordered, 3000 paid
```

The count agrees because one payment is missing and one is double. The sum agrees because the amounts are chosen to cancel. That was arranged here. In real data faults cancel only by accident, but a total has a worse problem too: when it *does* differ, it says nothing about where.

So compare record by record, by a key that both sides know. The order number travels with the payment for that reason. **If two services share no identifier, they cannot be reconciled**, only guessed at by amount and time. Decide on the key when you design the call.

Each difference falls into one of four classes, and each has its own likely cause and its own repair:

| Class | Usual cause | Usual repair |
|---|---|---|
| Missing | Lost or failed message | Send it again |
| Duplicate | A retry without a key | Undo one, as a business action |
| Different | A bug, a manual fix, an old version | Copy from the owner |
| Extra | A lost delete, or a wrong key | Ask the owner again, then delete |

Totals are still useful as a cheap first look, and finance needs them. They can prove that something is wrong. They cannot prove that everything is right.

## Comparing a large table

The search service holds a copy of 50 million products. If every row is 100 bytes, sending one side to the other means 5 GB for each comparison, nearly all of it equal.

[Merkle trees](https://sanoy24.github.io/system-design-academy-site/quorums/index.md#anti-entropy-and-merkle-trees) solved this for replicas of one database. Between services a simpler version with two levels is usually enough. Split the key space into **ranges** of 1,000 rows. Each side computes a count and a checksum for each range. If they are equal, the range is done. If not, compare its rows. Here that is 50,000 summaries of 16 bytes, or 0.8 MB. Save this as `ranges.py`:

```python
import hashlib

def row_hash(key, version, price):
    text = f"{key}|{version}|{price:.2f}"     # one agreed spelling
    digest = hashlib.sha256(text.encode()).digest()
    return int.from_bytes(digest[:8], "big")

def summary(rows, low, high):
    """What one side sends for a range: a count and a checksum."""
    count = total = 0
    for key in range(low, high):
        if key in rows:
            count += 1
            total += row_hash(key, *rows[key])
    return count, total % 2 ** 64

owner = {key: (1, key % 90 + 0.5) for key in range(100_000)}
copy = dict(owner)
owner[40_123] = (2, 12.0)       # the copy missed this change
del copy[70_007]                # the copy never had this row
del owner[91_500]               # the copy missed the delete
copy[91_501] = (1, 3.33)        # damaged by hand

different = sent = 0
STEP = 1000
for low in range(0, 100_000, STEP):
    if summary(owner, low, low + STEP) == \
            summary(copy, low, low + STEP):
        continue
    different += 1
    for key in range(low, low + STEP):       # now row by row
        sent += key in owner
        if owner.get(key) != copy.get(key):
            print(key, "owner", owner.get(key),
                  "copy", copy.get(key))
print("ranges:", 100_000 // STEP, "different:", different,
      "rows sent:", sent)
```

```text
40123 owner (2, 12.0) copy (1, 73.5)
70007 owner (1, 77.5) copy None
91500 owner None copy (1, 60.5)
91501 owner (1, 61.5) copy (1, 3.33)
ranges: 100 different: 3 rows sent: 2999
```

1. Of 100 ranges, 97 were settled with two numbers each. Two of the faults share a range.
2. The checksum of a range is the **sum** of the row hashes. A sum does not depend on the order in which rows are read. XOR would work too, with one weakness: a row that is there twice cancels itself out. The count beside it catches a missing row whatever the hash does.
3. `row_hash` writes the price with two decimals. Both sides must turn a row into **the same bytes**. A float on one side and a decimal on the other, a time with and without a time zone, or two spellings of "no value" make every range differ. Agree on one written form, with a version number, and test it on a few hundred rows first.
4. The version is part of the hash. It will tell us more in a moment.

The saving is in the *transfer*. Each side still reads all its rows, so run the comparison on a [read replica](https://sanoy24.github.io/system-design-academy-site/replication/index.md) or in small pieces with pauses. A replica is behind its primary, which is fine as long as you treat its answer as one more delayed copy.

### Full and incremental

A **full** comparison reads everything. An **incremental** one looks only at rows that changed lately, for example in the last two hours, every ten minutes. It finds a fault while the cause is still fresh.

It is also blind in four places: rows damaged without touching the "changed at" column, rows that were deleted, old rows that somebody edited by hand, and changes that were committed late with an early time. So use both. Incremental for speed, full for the truth, once a night or spread over a week, a slice each hour. Let the windows overlap by more than the longest delay you know, since checking a row twice costs nothing.

## Changes that are still on their way

Now the difficulty from the warehouse. Both databases are live. You read the owner, then the copy. A price changed two seconds ago and the event is still travelling. The comparison calls it an error.

With a few such false alarms per run, people stop reading the report. There are four ways to deal with them, from the strictest to the simplest.

**Compare at the same position.** The copy records the [position](https://sanoy24.github.io/system-design-academy-site/service-data/index.md#rebuilding) in the owner's change feed up to which it has applied events. Take a snapshot of the copy at position 8,000, and compare it with the owner's state *as of* position 8,000. Then every difference is real. It needs an owner that can show an old state: a database snapshot taken at a known position, or a history of versions. Migrations often work this way.

**Use a watermark.** Compare only what must have settled by now. If messages take at most a minute, look at rows whose last change is more than five minutes old. A **watermark** is that border: everything before it should be complete. It is simple, and right for events that happen once, such as payments. It has a hole: a row that changes every minute is never old enough to be checked.

**Look twice.** Collect the differences, wait longer than the usual delay, and check only those again.

**Compare versions.** If each row carries a version that the owner raises, the kind of difference tells you the cause:

| The copy has | Meaning |
|---|---|
| A lower version | Behind. Normal for a short time, a lost event after that |
| The same version, other content | Damaged. Waiting will not help |
| A higher version | The owner went back, for example after a restore |

"Look twice" sounds safe, and there is a trap in it. Save this as `inflight.py`. A copy follows its owner with one to three seconds of delay. Forty busy rows change every two seconds. Five events are really lost.

```python
import random

rng = random.Random(4)
LAG = 3.0                               # seconds on the way, at most
changes = []                            # (time, key)
for key in range(5000):                 # most rows change once
    changes.append((rng.uniform(0, 600), key))
for key in range(40):                   # and 40 are busy
    changes += [(t + rng.random(), key) for t in range(0, 600, 2)]
changes.sort()

events, version = [], {}
for time, key in changes:
    version[key] = version.get(key, 0) + 1
    events.append((time, time + rng.uniform(1, LAG), key,
                   version[key]))
cold = [e for e in events if e[2] >= 40 and e[0] < 400]
lost = set(rng.sample(cold, 5))         # these never arrive

def owner(now):
    return {k: v for t, _, k, v in events if t <= now}

def copy(now):
    seen = {}
    for event in events:
        _, arrives, key, v = event
        if arrives <= now and event not in lost:
            seen[key] = max(seen.get(key, 0), v)
    return seen

def behind(truth, held):
    return {k for k, v in truth.items() if held.get(k, 0) < v}

first = owner(420)
one_look = behind(first, copy(420))
again = one_look & behind(owner(450), copy(450))
settled = {k for k in one_look if copy(450).get(k, 0) < first[k]}
print("really lost:                        ", len(lost))
print("one look at both sides:             ", len(one_look))
print("different in two looks:             ", len(again))
print("still behind what the first look saw:", len(settled))
print("exactly the lost ones:", settled == {e[2] for e in lost})
```

```text
really lost:                         5
one look at both sides:              52
different in two looks:              29
still behind what the first look saw: 5
exactly the lost ones: True
```

1. **One look** reports 52 rows. Five are real.
2. **Two looks**, half a minute apart, compare the two live sides again. Now 29 rows differ both times, and 24 of those are healthy. They are busy rows. Each time you look, the copy has caught up with the last change and a new one is on its way.
3. **The third way** remembers what the *first* look saw at the owner, and asks: has the copy reached at least *that* version by now? A healthy row has, however busy it is. Only the five lost ones remain.

So a second look must compare with the old observation, not with a new one. If you have no version, compare contents in the same spirit: the copy should by now show the value seen earlier, or a value that is newer than it.

## Repairing

### From the owner, and not over a newer change

You found a row that is behind. Read the correct value from the owner and write it to the copy. Two lines of code, and they contain a race. Between the read and the write, a fresh change can arrive.

Save this as `repair.py`. It takes one ordinary change (saved at the owner, then applied to the copy) and one repair (read from the owner, then written to the copy). It runs them in **every possible order**, with two kinds of write.

```python
import sqlite3
from itertools import permutations

BLIND = """INSERT INTO price VALUES (?, ?, ?)
ON CONFLICT (sku) DO UPDATE
SET version = excluded.version, cents = excluded.cents"""
GUARDED = BLIND + " WHERE price.version <= excluded.version"

def run(order, repair_sql):
    """The steps of one change and one repair, in a given order."""
    owner, copy = (sqlite3.connect(":memory:") for _ in range(2))
    for db in (owner, copy):
        db.execute("CREATE TABLE price (sku TEXT PRIMARY KEY,"
                   " version INT, cents INT)")
    owner.execute("INSERT INTO price VALUES ('lamp', 5, 2000)")
    copy.execute("INSERT INTO price VALUES ('lamp', 4, 1800)")
    read = "SELECT sku, version, cents FROM price"
    seen = {}
    for step in order:
        if step == "change":             # the owner saves a new price
            owner.execute("UPDATE price"
                          " SET version = 6, cents = 2500")
        elif step == "event":            # it reaches the copy
            copy.execute(GUARDED, ("lamp", 6, 2500))
        elif step == "read":             # the repair asks the owner
            seen["row"] = owner.execute(read).fetchone()
        elif step == "write":            # and writes to the copy
            copy.execute(repair_sql, seen["row"])
    return (copy.execute(read).fetchone()
            == owner.execute(read).fetchone())

STEPS = ("change", "event", "read", "write")
print("order of the steps              blind   guarded")
for order in permutations(STEPS):
    if (order.index("change") < order.index("event")
            and order.index("read") < order.index("write")):
        results = [run(order, sql) for sql in (BLIND, GUARDED)]
        print(f"{' '.join(order):<28}" + "".join(
            f"{'right' if ok else 'WRONG':>9}" for ok in results))
```

```text
order of the steps              blind   guarded
change event read write         right    right
change read event write         right    right
change read write event         right    right
read change event write         WRONG    right
read change write event         right    right
read write change event         right    right
```

Five of six orders are harmless, so a test by hand will find nothing. In the fourth, the repair reads version 5, version 6 arrives at the copy, and the repair puts version 5 back. The checker has just *created* the kind of fault that it looks for, and it stays until the product changes again.

The guard is one line: write only if the copy's version is not higher than what was read. `<=` and not `<`, because a damaged row has the *same* version as the owner, and it must be repairable too.

If the rows have no version, you have two other choices:

- **Ask the owner to publish the row again.** The repair is then an ordinary event on the ordinary path, with the ordinary checks. It is slower and nearly always the better design. It also uses the code that has to work anyway.
- **Write only if the copy still holds the wrong value that you saw**: `UPDATE ... WHERE sku = ? AND cents = ?`. If something changed it in the meantime, do nothing and let the next run look again.

### Deleting an extra row

A row that exists only in the copy is the most dangerous class. If you read the owner first and the copy a minute later, every product created in that minute looks like an extra. A repair that deletes extras would delete the newest products.

So read the copy first and the owner second. And before each delete, ask the owner about this one key again. A good answer is "deleted at version 9". "Never heard of it" is suspicious: is it the right database? A checker that is connected to an empty test database sees 50 million extras.

### The rules of a repair job

1. **Idempotent.** The job will crash halfway and run again. Running a repair twice must equal running it once.
2. **Audited.** Record what was changed, from what to what, why, by which run and when. Without it you cannot undo a wrong repair, and nobody can find the cause.
3. **Dry first.** The first weeks, only report. Compare the report with what a person would do.
4. **Limited.** Stop when more than, for example, 50 rows or 0.1% of the table would change in one run. A few differences are drift. Thousands are an accident, or a broken checker, and a fast automatic repair makes both worse.
5. **Never silent.** Each repaired row is a symptom. If the job fixes 30 rows every night, there is a bug, and the job hides it.

Repair **automatically** when the row is a copy, the owner is clear and the write is guarded. Let a **person** decide when the row is itself a source of truth, when money or parcels move, or when the class is one that you have never seen.

## When the difference is not a copy

A payment is not a copy of an order. It is an effect in the real world. Such faults are found by rules, not by comparing rows: an **invariant check** runs a query that should return nothing. Bring the needed columns of each service into one database for checking, through their events or a nightly export. Do not let the checker read the services' private tables, or it couples them all [together again](https://sanoy24.github.io/system-design-academy-site/service-data/index.md#the-shared-database).

Save this as `business_checks.py`. Each rule comes with the time that it is allowed to take.

```python
import sqlite3

db = sqlite3.connect(":memory:")     # the checker's own database
db.executescript("""
CREATE TABLE orders (id INT, state TEXT, changed INT);
CREATE TABLE payments (id TEXT, order_id INT, state TEXT, at INT);
CREATE TABLE shipments (order_id INT, at INT);
""")
NOW = 1000                           # minutes, for the example
db.executemany("INSERT INTO orders VALUES (?, ?, ?)", [
    (1, "PAID", 300), (2, "PAID", 400), (3, "PAID", 998),
    (4, "CANCELLED", 500), (5, "PENDING", 200),
    (6, "PAID", 600), (7, "PENDING", 990)])
db.executemany("INSERT INTO payments VALUES (?, ?, ?, ?)", [
    ("a", 1, "CAPTURED", 299), ("b", 1, "CAPTURED", 301),
    ("d", 4, "CAPTURED", 499), ("e", 6, "CAPTURED", 599),
    ("f", 7, "CAPTURED", 992)])
db.executemany("INSERT INTO shipments VALUES (?, ?)",
               [(1, 350), (2, 450), (4, 560)])

CAPTURED = "SELECT order_id FROM payments WHERE state = 'CAPTURED'"
CHECKS = [   # rule, minutes it may take, query
    ("paid order has a payment", 10,
     f"SELECT id FROM orders WHERE state = 'PAID' AND changed < ?"
     f" AND id NOT IN ({CAPTURED})"),
    ("payment belongs to a paid order", 10,
     "SELECT p.order_id FROM payments p JOIN orders o"
     " ON o.id = p.order_id WHERE p.state = 'CAPTURED'"
     " AND p.at < ? AND o.state <> 'PAID'"),
    ("an order is paid at most once", 0,
     "SELECT order_id FROM payments WHERE state = 'CAPTURED'"
     " AND at < ? GROUP BY order_id HAVING count(*) > 1"),
    ("nothing ships without payment", 0,
     f"SELECT order_id FROM shipments WHERE at < ?"
     f" AND order_id NOT IN ({CAPTURED})"),
    ("a paid order ships within 6 hours", 360,
     "SELECT id FROM orders WHERE state = 'PAID' AND changed < ?"
     " AND id NOT IN (SELECT order_id FROM shipments)"),
    ("no order stays pending", 60,
     "SELECT id FROM orders WHERE state = 'PENDING'"
     " AND changed < ?"),
]
for rule, minutes, query in CHECKS:
    broken = [r[0] for r in db.execute(query, (NOW - minutes,))]
    print(f"{rule:<36}{broken or 'ok'}")
```

```text
paid order has a payment            [2]
payment belongs to a paid order     [4]
an order is paid at most once       [1]
nothing ships without payment       [2]
a paid order ships within 6 hours   [6]
no order stays pending              [5]
```

Read the results next to the data:

- Order 3 was paid two minutes ago and has no payment record yet. It is **not** reported: ten minutes are allowed. Order 2 has been like this for ten hours.
- Order 4 was cancelled and the money was kept. Look at the direction: the first rule walks from orders to payments and cannot see it. **Check both directions.** "Every A has a B" and "every B has an A" are different rules.
- Order 1 was charged twice. Each capture alone looks perfect.
- Order 2 also appears under "nothing ships without payment". One cause often breaks several rules.
- Order 5 has been pending for over 13 hours. No fact contradicts another one here. It is simply **stuck**. Give every state that is not final a maximum age. Comparisons cannot find lost work of this kind, because it leaves no wrong data behind, only silence.

### Repairing an effect

You cannot `DELETE` a second charge. The money has moved. The repair is a **new business action**: a refund, with its own record and its own idempotency key, for example `refund-of-b`. Then a second run of the checker, or a second person, cannot refund twice.

For a missing effect, first find out whether it is really missing. The payment may exist at the provider while your record was lost. Calling again without the original key charges the customer a second time. Ask the provider first, as in [the in-doubt call](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md#when-the-effect-is-somewhere-else).

### Against an outside statement

Payment providers and banks send a statement of what really happened. Compare it with your own records in three steps: your orders with your payments, your payments with the provider's list, and the provider's payout with the bank account.

The usual false alarm is **the edge of the day**. You captured a payment at 23:59:58 in your time zone. The provider books it at 00:00:03 in UTC. In your report it belongs to Sunday, in theirs to Monday. Match by identifier, never by day. Give an unmatched item a few days before it counts as an error, and carry it over from one day's report to the next until its partner appears.

## Watch the checker

A checker that found nothing and a checker that crashed both send no alerts. So measure it as you would measure a service:

- **The time of the last complete run.** Alert when it is too old. This is the most important one.
- **How much was compared**, in rows and as a share of all rows. A filter that is wrong by one letter can make a run compare nothing and report success.
- **Open differences by class**, and the **age of the oldest one** that nobody has explained.
- **Repairs per run.** It should fall to zero after each bug you fix.

To know that it works, plant a fault. Once a week change one row of a test product in the copy, and expect a report. As with [backups](https://sanoy24.github.io/system-design-academy-site/disaster-recovery/index.md), what was never tried may not work.

What deserves to wake somebody? A single broken row does not. A count that jumps from 2 to 400 does, and so does any new case of money taken without an order. Send the rest to a list that a named team empties each week.

## Worked example

At 14:05 on a Tuesday, a new version of the Payments service goes out. A bug stops its relay: payments are captured, and the event `PaymentCaptured` never leaves. At 14:45 the version is rolled back. The relay had also moved its position forward, so the events of those 40 minutes are skipped for good. The shop takes 6 paid orders a minute.

**What the customers see.** They paid, and the order says "waiting for payment". Nothing has crashed. Error rates are normal.

**Detection.** At 14:20 the check "payment belongs to a paid order" reports the payments that are older than ten minutes: those from 14:05 to 14:10, which is 5 × 6 = **30**. The day before, there were none. That jump calls somebody. Without the check, the first sign would be complaints.

**The repair job stops itself.** Its limit is 20 rows per run. It repairs nothing and asks for a person. That is right: the cause is still running, and every repaired row would be followed by new ones. *Stop the cause first.* The rollback does that at 14:45.

**How much?** 40 × 6 = **240** payments, all captured between 14:05 and 14:45, all in one class. One class and one time window mean one cause. If the times were spread over the whole day, there would be a second fault as well.

**Repair, main part.** Money is Payments' fact, so Orders is wrong. The team asks Payments to publish these 240 events again, with their original identifiers, through the normal path. Orders handles them as usual. If one of them did arrive the first time, it is ignored by the [inbox](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md#the-inbox-remember-what-you-have-handled).

**Repair, the rest.** The shop cancels unpaid orders after 60 minutes and gives the stock back. Nobody paused that job. When the events are sent again at 15:09, it has already cancelled the orders from 14:05 to 14:09, which is 4 × 6 = **24**. The event "paid" now meets the state "cancelled", and Orders refuses it, because a cancelled order cannot be paid. No row can be copied from anywhere to fix this. It is a business decision, and the team takes it once for all 24: if the stock is still there, confirm the order again. That works for 17. Refund the other 7, with a message.

**Afterwards.** 216 + 17 + 7 = 240, so every payment is accounted for. The audit list says what happened to each. Two changes follow: the relay's position moves only after the broker has confirmed, and the job that cancels unpaid orders asks Payments before it cancels. The second is worth more than it seems. It checked a *copy* of the fact "paid" before doing something that cannot easily be undone.

## Trade-offs

| Approach | The rule can be broken | It costs | Suits |
|---|---|---|---|
| One database | Never | Services that share a fate | Order and stock |
| Atomic commit | Never, once decided | Waiting, and blocking on failure | Few, trusted databases |
| Saga | For seconds or minutes | Undo steps, visible middle states | Trips, orders with payment |
| Events to a copy | For the delay | An outbox, rebuilds | Search, read models |
| Reconciliation alone | Until the next run | A comparison job | Partners, old systems |

**Reconciliation as the only mechanism** is sometimes enough, and it is underrated. If a nightly job copies the employees from the personnel system to the door system, a full comparison that repairs what differs is simpler than events, and it heals every fault by itself. It fits when a delay of one run is acceptable and the table is small.

**How often?** The time until a fault is found is at most one interval plus the grace period. Compare that with what a fault costs per hour. Money: minutes. A search index: once a night.

**When you do not need it:** both facts are in one database, protected by constraints. Then the constraint is the check. Spend the effort on the connections between services, and begin with the one that moves money.

## In real systems

**Meta** built Polaris to check its caches against the database. It [reports inconsistencies at certain timescales](https://engineering.fb.com/2022/06/08/core-infra/cache-made-consistent/), such as one, five or ten minutes. A sample that differs is put back in the queue and checked again against the same cache server. The article gives the reason: such a measurement "can’t contain any false positives". A strange-looking value that heals after a few seconds is not reported.

**Stripe** keeps a ledger of all its money movements, [an immutable log of events](https://stripe.dev/blog/ledger-stripe-system-for-tracking-and-validating-money-movement). Many of its accounts are clearing accounts, which should return to zero when a movement is complete. So a search for clearing accounts that are not at zero is an invariant check over the whole company. The article says that 99.99% of the dollar volume is fully ingested and verified within four days. Notice that the number has a time limit in it.

**Slack** runs [data consistency checks](https://slack.engineering/data-consistency-checks/), small functions that each look at one team for one kind of problem. Only some of them have an automatic fixer, because many issues need a person. That is the division from the section on repairs.

**Merpay**, the payment service of Mercari, describes [reconciliation in microservices](https://engineering.mercari.com/en/blog/entry/20211222-1df9e3a553). It separates two comparisons: the internal books with each other, and the state of each process across all services that took part. It names time lags between services as a source of false differences, above all for processes that run past the end of a day.

**Percona Toolkit** compares a MySQL primary with its replicas. [`pt-table-checksum`](https://docs.percona.com/percona-toolkit/pt-table-checksum.html) divides each table into chunks and lets the checksum queries flow through replication, so each replica computes the checksum at the same position in the stream of changes. That is a comparison at one position. The repair is a separate tool.

**Kubernetes** uses the same loop as its normal way of working, not as a safety net. Its [controllers](https://kubernetes.io/docs/concepts/architecture/controller/) watch the current state and move it closer to the desired state. It never matters which event was missed, because the comparison starts again from what is there.

## Common mistakes

**Trusting equal counts.** A missing and a double record make a perfect total. Compare by key.

**Reporting lag as an error.** The report is full of differences that heal by themselves, and the real one is on page four. Use versions, watermarks or a second look at the first observation.

**Repairing from the side that is easier to read.** The copy in the reporting database is convenient, and it is a copy. Look at the table of owners.

**Writing without a guard.** The repair overwrites a change that arrived a moment ago. No error is raised.

**Fixing the data and not the cause.** The nightly job has repaired the same class of row for a year.

**No limit.** A wrong setting makes the checker compare with an empty database, and it "repairs" everything.

**Checking one direction only.** All orders have payments, and nobody looks at payments without orders.

**Adding the check in year three.** The two services share no identifier, so there is nothing to compare by. Put the key into the first version of the call.

## Exercises

### 1. Owners and limits

A gym has three services: Members (name, contract), Billing (monthly charges) and Doors (who may enter, a copy kept by events). Write three rules that connect them. For each, name the owner of the facts, how long the rule may be broken, and which direction a check would miss.

<details><summary>Solution</summary>

One possible answer:

- *Every active member is charged once a month.* The contract is Members' fact, the charge is Billing's. It may be broken for a day. A check from members to charges misses a charge for someone who left. You need both directions.
- *A member who left cannot enter.* Members owns the fact, Doors holds a copy. An hour is acceptable. The dangerous class here is "extra": a row that is only in Doors, from a lost delete.
- *An active member can enter.* The same two services, but the limit is seconds, because a person is standing at the door. If the copy says no, the door can ask Members directly. So one connection has two limits, depending on the direction of the fault.

</details>

### 2. The wrong comparison

In `repair.py`, change `<=` in `GUARDED` to `<`. Predict what happens to the table. Then invent a starting state for the copy for which `<` leaves a fault for ever, and try it.

<details><summary>Solution</summary>

The table does not change: in all six orders `<` gives the right answer too. The versions in this story are always lower or higher when it matters.

Now start the copy with version 5 and a wrong price: `VALUES ('lamp', 5, 999)`, and leave out the change, so run only `("read", "write")`. With `<=` the repair writes 2000. With `<` it does nothing, because 5 is not lower than 5, and the wrong price stays until the owner changes the product. A damaged row has the right version and the wrong content. A test that contains only delayed rows does not show the difference.

</details>

### 3. Break the checksum

In `ranges.py`, change the formatting in `row_hash` from `{price:.2f}` to `{price}`, and let the owner hold every price as a whole number of type `int` where that is possible (`12` in place of `12.0`). Predict the number of different ranges. What does it teach about the first run against a real service?

<details><summary>Solution</summary>

With `{price}`, `12` and `12.0` are different texts, so their hashes differ. In this data most prices end in .5 and cannot be whole numbers. Only row 40,123 has the price 12.0, and it differs anyway, so you still see 3 ranges.

Now give the first `owner` prices as `key % 90` without the 0.5, and the copy the same as floats. Every row differs, all 100 ranges differ and the job sends every row, although no price is wrong. A first run that reports 100% differences nearly always means that the two sides spell their values differently. Look at three rows by eye before you look for a bug in the services.

</details>

### 4. Design a check

Shipping charges you for each parcel and sends a monthly file: parcel number, weight, price. Your Shipping service has its own list. Last year 0.8% of the parcels were billed twice or with a wrong weight. You send 50,000 parcels a month. Design the reconciliation: key, classes, limits, who repairs, and what you measure.

<details><summary>Solution</summary>

**Key:** the parcel number, which you store when the label is printed. **Ready when:** the file is final, and parcels from the last three days of the month may appear in the next file, so carry them over.

**Classes:** billed twice (the same number twice), extra (billed, unknown to you), missing (sent, never billed), different weight. Allow a tolerance, for example 100 grams, or scales will drown you in differences.

**Size:** 0.8% of 50,000 is 400 cases a month, too many to do by hand one by one, so group them. The carrier owns "what the scale said" and you own "what we sent". Neither may overwrite the other. The repair is a claim to the carrier, with one line per parcel and a claim number so that no parcel is claimed twice. Missing bills are reported too, not kept quiet: they usually arrive later and then look like extras.

**Measure:** parcels compared, cases by class, money claimed and money returned, and the date of the last file. If the file does not come, that is an alert as well.

</details>

## Check your understanding

```quiz
? Orders and payments of a day have the same count and the same sum. What do you know?
- That each order has one payment, unless two amounts were swapped :: A missing payment and a double one also keep the count and can keep the sum.
+ Only that these two totals agree :: Yes. Faults can cancel out. A comparison by order number would show them.
- That no message was lost :: One lost and one repeated message give the same count.
- That any fault is smaller than one order :: The number of faults has no limit, as long as they balance.
@ totals and classes
? A checker reads the owner and the copy, waits a minute, reads both again, and reports rows that differ both times. It reports the 30 busiest products every run. They are fine. What do you change?
% Debugging
- Wait ten minutes instead of one, so that every event has time to arrive :: A product that changes every few seconds is behind at any moment you choose.
- Leave busy products out of the check :: Then nobody notices when one of them really stops being updated.
+ On the second look, ask if the copy has reached the version seen in the first :: Yes. A healthy copy has passed that version, however busy the row is.
- Read both sides in a single transaction :: They are two databases. Even at the very same instant, the copy is behind by its delay.
@ in-flight changes
? A copy holds version 12 of a row. The owner holds version 9. What is the likely story?
+ The owner was restored from an older backup :: Yes. Versions come from the owner, so a copy can only be ahead if the owner went back.
- An event was lost on its way to the copy :: Then the copy would be behind, with a lower version.
- The copy applied one event three times :: Applying an event again does not create a version that the owner never made.
- The clocks of the two servers differ :: These are version numbers that the owner counts. No clock is involved.
@ in-flight changes
? A repair job reads the right price from the owner and writes it to the copy with a plain UPDATE. All tests pass. Which fault can it cause in production?
% Debugging
- It can update the price at the owner :: It only reads there.
- It can repair a row twice and double the price :: Setting a price twice gives the same price. That part is idempotent.
- It can leave the row locked if it crashes :: The database releases the locks of a broken connection.
+ It can replace a newer price that arrived between its read and its write :: Yes. Only one order of the steps does it, which is why tests miss it.
@ repairs
? The checker finds 3 products that exist only in the copy. It read the owner at 02:00 and the copy at 02:04. What should happen first?
- Delete them, because the owner is the source of truth :: They may have been created at 02:02, and be correct on both sides by now.
+ Ask the owner again about these three keys :: Yes. The owner is right, but its answer from 02:00 is old.
- Insert them at the owner :: That repairs from the wrong side. A lost delete would bring a product back to life.
- Ignore them until there are more than fifty :: A limit protects against mass repairs. It is no reason to leave a fault alone.
@ repairs
? A customer was charged twice for one order. Which repair is right?
% Scenario
- Delete the second payment row :: The row describes money that really moved. Now the books are wrong as well.
- Restore the Payments database to a moment before the charge :: That would remove the payments of everyone else, and move no money.
+ Refund it, with an idempotency key derived from the payment :: Yes. It is a new business action, and the key stops a second refund.
- Mark the order as paid twice, so that both sides agree :: They would agree on something that nobody wants.
@ effects
? Why is "no order stays in PENDING for more than an hour" such a useful rule?
= Lost work leaves no wrong data behind, only a missing next step. No two records contradict each other, so a comparison finds nothing. An age limit on every state that is not final finds each order that is stuck, whatever the cause: a lost event, a crashed worker, a bug or a message in the dead-letter queue.
! What does a lost message look like in the data?
@ invariant checks
? The reconciliation job has reported "0 differences" for two weeks. Last month it found a few per day. No fix was made in between. What do you check first?
% Scenario
- Whether the services got more reliable :: Possible, and the least useful assumption. Nothing was changed that would explain it.
+ How many rows it compared, and when it last ran to the end :: Yes. A broken filter or a job that stops early reports exactly this.
- Whether the limit for automatic repairs is too low :: A low limit stops repairs. The differences would still be reported.
- Whether its schedule is too frequent :: Running often does not hide differences.
@ watching the checker
? A shop splits Orders and Stock into two services. "Never sell a unit that is not there" was one transaction before. A colleague says: "Events and a nightly reconciliation will do." Answer as a designer.
% Design challenge
= Reconciliation finds an oversold unit after it was sold. For a rule that may never be broken, that is too late. First choice: keep the two facts in one database, since they change together on every order. If they must be apart, let Stock own the decision: the order asks it to reserve a unit, the reservation is a transaction inside Stock, and the order is confirmed only after a yes. That is a saga with a reservation that expires. Then reconcile as well, to find reservations without an order and orders without a reservation. The nightly job alone is right only if the business accepts to apologise for some orders, and somebody should say so with a number.
@ choosing a mechanism
```

## Summary

- Start with the **invariants** that cross services. For each, say how long it may be broken. "Never" points to one database, or to a safe order of steps.
- Name a **source of truth for each fact**. One order holds facts with several owners.
- **Reconciliation** compares results, so it also finds bugs, manual fixes and lost messages that no protocol can see. It is the layer below the others.
- Totals prove little. Compare by key, and classify: **missing, duplicate, different, extra**. Checksums of ranges make it cheap for large tables.
- A difference may be a change **in flight**. Compare at one position, behind a **watermark**, or ask whether the copy has reached the version that you saw before.
- **Repair from the owner**, guarded by the version, idempotent, audited and limited. An effect such as a payment is repaired by a new business action.
- Check both directions, limit the age of every state, and **watch the checker**.

Much in this chapter ran "every ten minutes" or "once a night", and one part of a saga waited for a deadline. Something must start this work at the right time, on one machine and not on five, and continue it after a crash. That is the job of [schedulers and workflow engines](https://sanoy24.github.io/system-design-academy-site/schedulers-workflows/index.md).

## Mastery checklist

```checklist
I can write the rules between two services, each with a time limit
I can name the owner of each fact inside one order
I can choose between one database, atomic commit, a saga, events and reconciliation, and defend it
I can show why equal counts and sums prove little
I can compare two large tables with checksums of ranges
I can tell a lost change from one that is still on its way
I can write a repair that never overwrites a newer change, and show the order of steps that breaks a careless one
I can say which repairs a program may do alone
I can list what to measure about the checker itself
```
