# Event Sourcing and CQRS

> Store history instead of state: build an event store, reject conflicting writes, use snapshots, rebuild projections safely, and separate reads.

Source: https://sanoy24.github.io/system-design-academy-site/event-sourcing-cqrs/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> Store every change, and you can explain any state. You pay with old events you can never edit, and with views that lag behind.

A customer disputes a charge. Her account shows a balance of 40. She says it should be 140. Support opens the database and finds one row: `balance = 40`.

That number is correct or it is not, and the row cannot say which. It does not record whether there was one withdrawal of 100 or two, when they happened, what the balance was on Tuesday, or whether a bug last month subtracted something twice. Every update destroyed the value before it. The system knows where it is and has forgotten how it got there.

Some systems do the opposite. They store every change as a fact that is never altered, and work out the current value from the facts. This chapter shows how, what it makes easy, and why most systems should still not do it.

## What you will learn

By the end of this chapter you should be able to:

- Explain the difference between storing state and storing history.
- Build an event store with one stream per entity and reject conflicting writes.
- Separate the code that decides from the code that applies.
- Use snapshots and projections, and rebuild a projection safely.
- Use separate read and write models, with or without event sourcing.
- Change, correct and erase data in a store that is never edited.
- Say when event sourcing is the wrong choice.

You need [event-driven architecture](https://sanoy24.github.io/system-design-academy-site/event-driven/index.md). [Transactions](https://sanoy24.github.io/system-design-academy-site/transactions/index.md) and [isolation](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md) explain the guarantees the examples rely on.

## The ledger

An accountant does not keep one box with today's balance and rub it out at each sale. She writes a line for every movement. The balance is the sum of the lines, and she may note it at the foot of each page so that she does not add from the first line every time. If a line is wrong, she does not erase it. She writes a second line that reverses it, so that anyone can see both the mistake and the correction.

Those three habits are the three ideas of this chapter: append, snapshot, compensate.

The comparison is weak in one way. A ledger line is a number that any accountant can read in fifty years. A program's event is data that only code understands, and the code changes every week.

## State and history

A **state-based** design stores what is true now. A change overwrites it.

An **event-sourced** design stores the sequence of changes, and that sequence is the **system of record**: the data that everything else is derived from and checked against. The current state is calculated.

| Account `acct-1` | State-based | Event-sourced |
|---|---|---|
| Stored | `balance = 40` | `Opened`, `Deposited 100`, `Withdrawn 60` |
| A change | Update the row | Append an event |
| "What was it on Monday?" | Unknown, unless logged | Add up events until Monday |
| "What is it now?" | Read the row | Add up the events |

An **event store** is a database for these events. Its events are grouped into **streams**, one per entity: everything that happened to `acct-1`, in order. Each event in a stream has a **version**: 1, 2, 3. The store offers two main operations: read one stream, and append to one stream.

To get the state, start with an empty value and apply each event in order. This is a **fold**, and doing it for an entity is also called **rehydrating** it.

```mermaid
flowchart TB
    C[Command: withdraw 80] --> L[1. load the stream]
    L --> F[2. fold into state]
    F --> D[3. decide: allowed?]
    D --> A[4. append if version unchanged]
```

1. Read all events of `acct-1`.
2. Fold them: the balance is 100, and the stream is at version 2.
3. Check the business rule against that state. If it fails, reject the command. Nothing is stored.
4. Append `Withdrawn 80`, **stating that the stream must still be at version 2**.

### Deciding and applying

Steps 2 and 3 are two different kinds of code, and keeping them apart is the most important habit in event sourcing.

- **Decide** takes the state and a command, checks the rules, and returns new events or an error. It may refuse.
- **Apply** takes the state and one event and returns the next state. It never refuses and never checks a rule: the event already happened.

Suppose `apply` rejected a withdrawal that takes the balance below zero. Next year the bank forbids overdrafts, you add the check, and old accounts that were once allowed to go negative can no longer be loaded. Rules change. History does not.

`apply` must also be **deterministic**: the same events give the same state. It must not read the clock, call a service or use a random number. If a decision needed an exchange rate, put the rate **in the event**.

### The expected version

Two requests can load the same stream at the same moment, both see a balance of 100, and both decide that a withdrawal of 80 is fine. This is the lost update of [isolation and locking](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md), and the cure is the same: **optimistic concurrency**. An append carries the **expected version**, the version the decision was based on. If the stream has moved on, the store rejects the append, and the caller reloads and **decides again**.

Retrying only the append would be wrong. The decision was made from facts that are no longer complete.

## Build it

### An event store with a version check

`eventstore.py` is an event store in one SQLite table. The unique pair `(stream, version)` and a check inside the transaction implement the expected version. The last part repeats the race with a program that passes the *current* version instead of the one it read.

```python
import json
import sqlite3

db = sqlite3.connect(":memory:", isolation_level=None)
db.execute("""CREATE TABLE events (
    position INTEGER PRIMARY KEY,      -- order across all streams
    stream   TEXT NOT NULL,
    version  INTEGER NOT NULL,         -- order within one stream
    type     TEXT NOT NULL,
    data     TEXT NOT NULL,
    UNIQUE (stream, version))""")


class Conflict(Exception):
    pass


def load(stream):
    rows = db.execute("SELECT type, data FROM events WHERE stream = ?"
                      " ORDER BY version", (stream,)).fetchall()
    return [(kind, json.loads(data)) for kind, data in rows]


def append(stream, expected, events):
    """Append only if the stream is still at version `expected`."""
    db.execute("BEGIN IMMEDIATE")      # one writer at a time
    try:
        now = db.execute(
            "SELECT COUNT(*) FROM events WHERE stream = ?",
            (stream,)).fetchone()[0]
        if now != expected:
            raise Conflict(f"expected version {expected}, is {now}")
        for version, (kind, data) in enumerate(events, expected + 1):
            db.execute(
                "INSERT INTO events (stream, version, type, data)"
                " VALUES (?, ?, ?, ?)",
                (stream, version, kind, json.dumps(data)))
        db.execute("COMMIT")
    except Exception:
        db.execute("ROLLBACK")
        raise


def apply(balance, event):             # facts: never says no
    kind, data = event
    if kind == "Deposited":
        return balance + data["amount"]
    if kind == "Withdrawn":
        return balance - data["amount"]
    return balance


def fold(events):
    balance = 0
    for event in events:
        balance = apply(balance, event)
    return balance


def withdraw(events, amount):          # rules: may say no
    if amount > fold(events):
        raise ValueError(f"only {fold(events)} available")
    return [("Withdrawn", {"amount": amount})]


append("acct-1", 0, [("Opened", {}), ("Deposited", {"amount": 100})])

# Two requests read the same stream before either one writes.
seen_by_a, seen_by_b = load("acct-1"), load("acct-1")
new_a = withdraw(seen_by_a, 80)
new_b = withdraw(seen_by_b, 80)
append("acct-1", len(seen_by_a), new_a)
print("A: appended")
try:
    append("acct-1", len(seen_by_b), new_b)
except Conflict as error:
    print("B: conflict:", error)
    try:
        withdraw(load("acct-1"), 80)   # reload, then decide again
    except ValueError as refusal:
        print("B: rejected after reload:", refusal)

for version, (kind, data) in enumerate(load("acct-1"), 1):
    print(version, kind, data.get("amount", ""))
print("balance:", fold(load("acct-1")))

# The same race, ignoring what the decision was based on.
current = len(load("acct-1"))
append("acct-1", current, [("Deposited", {"amount": 80})])
seen_by_a, seen_by_b = load("acct-1"), load("acct-1")
for seen in (seen_by_a, seen_by_b):
    events = withdraw(seen, 80)
    append("acct-1", len(load("acct-1")), events)     # wrong version
print("balance without the check:", fold(load("acct-1")))
```

```text
A: appended
B: conflict: expected version 2, is 3
B: rejected after reload: only 20 available
1 Opened 
2 Deposited 100
3 Withdrawn 80
balance: 20
balance without the check: -60
```

The last line is the bug in most homemade event stores. The version check is present, and it checks nothing, because the caller asked for the current version just before writing.

The check protects **one stream**. A rule that spans two streams, such as "the total across a customer's accounts must stay positive", is not protected by it. Either put what the rule covers into one stream, or accept that the rule is checked later and corrected. Choosing those boundaries is the subject of [aggregates](https://sanoy24.github.io/system-design-academy-site/ddd/index.md). Keep streams small for another reason too: every writer to a stream competes for the same next version.

A real event store does the same check for you. [KurrentDB's client](https://docs.kurrent.io/clients/python/v1.0/appending-events.html) lets an append state the version the stream is expected to be in, and raises `WrongCurrentVersionError` when it is not.

### Snapshots

Folding three events costs nothing. A busy account may have 100,000. A **snapshot** is the state of a stream saved together with the version it was taken at. Loading becomes: read the snapshot, then apply only the later events.

`snapshots.py` measures both. Times vary from machine to machine and from run to run:

```python
import json
import sqlite3
import statistics
import time

db = sqlite3.connect(":memory:")
db.execute("CREATE TABLE events (stream TEXT, version INTEGER,"
           " data TEXT, PRIMARY KEY (stream, version))")


def apply(balance, event):
    return balance + event["amount"]


def rebuild(stream, snapshot=(0, 0)):
    version, balance = snapshot        # state as of this version
    for (data,) in db.execute(
            "SELECT data FROM events WHERE stream = ? AND version > ?"
            " ORDER BY version", (stream, version)):
        balance = apply(balance, json.loads(data))
    return balance


def median_ms(function):
    times = []
    for _ in range(7):
        start = time.perf_counter()
        function()
        times.append(time.perf_counter() - start)
    return statistics.median(times) * 1000


print(" events   full replay   from snapshot")
for size in (100, 1_000, 10_000, 100_000):
    stream = f"acct-{size}"
    db.executemany(
        "INSERT INTO events VALUES (?, ?, ?)",
        ((stream, v, json.dumps({"amount": 1, "note": "x" * 60}))
         for v in range(1, size + 1)))
    at = size - 50                     # snapshot 50 events ago
    snapshot = (at, at)                # (version, balance)
    assert rebuild(stream) == rebuild(stream, snapshot) == size
    full = median_ms(lambda: rebuild(stream))
    short = median_ms(lambda: rebuild(stream, snapshot))
    print(f"{size:>7} {full:>10.2f} ms {short:>12.2f} ms")
```

One run. Times vary:

```text
 events   full replay   from snapshot
    100       0.66 ms         0.17 ms
   1000       7.30 ms         0.19 ms
  10000      70.72 ms         0.36 ms
 100000     655.88 ms         0.32 ms
```

Full replay grows with the length of the stream, roughly ten times per row. The snapshot column stays flat, because it always reads the last 50 events. This database is in memory. A real one adds network and disk time, so measure your own.

Three rules keep snapshots harmless.

- A snapshot is a **cache**. The events stay the truth, and you can delete every snapshot and lose only time.
- It depends on the `apply` code that produced it. Store a schema number with it, and ignore snapshots with an old number after the code changes.
- Do not add them until loading is actually slow. A stream with 30 events needs none. A stream that ends, such as an order or a monthly account period, may never need one.

### Projections

Folding one stream answers "what is the balance of this account?". It cannot answer "which accounts are overdrawn?" without folding every stream. For queries like that you keep a **projection**: a table (or index, or cache) built by reading events in order and updating it. It is also called a **read model**.

A projector records how far it has come in a **checkpoint**. After a restart it continues from there. That gives the familiar problem from [delivery and idempotency](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md): update the table, crash, and the checkpoint still points before the event. `projection.py` shows the failure and the repair, then a rebuild, a projection that is behind, and a reaction that sends email.

```python
import sqlite3

db = sqlite3.connect(":memory:", isolation_level=None)
db.executescript("""
CREATE TABLE events (position INTEGER PRIMARY KEY,
                     account TEXT, amount INTEGER);
CREATE TABLE balances (account TEXT PRIMARY KEY, balance INTEGER);
CREATE TABLE checkpoints (name TEXT PRIMARY KEY, position INTEGER);
""")


class Crash(Exception):
    pass


def record(account, amount):
    cursor = db.execute("INSERT INTO events (account, amount)"
                        " VALUES (?, ?)", (account, amount))
    return cursor.lastrowid        # the writer learns the position


def checkpoint(name):
    row = db.execute(
        "SELECT position FROM checkpoints WHERE name = ?",
        (name,)).fetchone()
    return row[0] if row else 0


def save(name, position):
    db.execute("INSERT OR REPLACE INTO checkpoints VALUES (?, ?)",
               (name, position))


def project(atomic, limit=None, crash_at=None):
    """Bring the balances table up to date, one event at a time."""
    rows = db.execute(
        "SELECT * FROM events WHERE position > ?"
        " ORDER BY position LIMIT ?",
        (checkpoint("balances"), limit or -1)).fetchall()
    for position, account, amount in rows:
        if atomic:
            db.execute("BEGIN")
        db.execute("INSERT INTO balances VALUES (?, ?) ON CONFLICT"
                   " (account) DO UPDATE SET balance = balance + ?",
                   (account, amount, amount))
        if position == crash_at:
            if atomic:
                db.execute("ROLLBACK")  # what a restart would find
            raise Crash
        save("balances", position)
        if atomic:
            db.execute("COMMIT")


def balance(account="a"):
    row = db.execute("SELECT balance FROM balances WHERE account = ?",
                     (account,)).fetchone()
    return row[0] if row else 0


def rebuild():
    db.execute("DELETE FROM balances")
    save("balances", 0)
    project(atomic=True)


for amount in (100, -30, 50):
    record("a", amount)

for atomic in (False, True):
    db.execute("DELETE FROM balances")
    save("balances", 0)
    try:
        project(atomic, crash_at=2)
    except Crash:
        pass
    project(atomic)                    # restart and carry on
    print(f"atomic={atomic!s:<5}  balance after crash: {balance()}")

rebuild()
print("rebuilt from zero:          ", balance())

mine = record("a", -10)                # a user's own withdrawal
print(f"my event is at position {mine}, projection is at"
      f" {checkpoint('balances')}")
print("a plain read says:          ", balance())
if checkpoint("balances") < mine:
    print("so: wait, or show it as pending")
    project(atomic=True)
print("after catching up:          ", balance())

sent = []


def notify(name):
    """A reaction with an outside effect, with its own checkpoint."""
    for position, _, amount in db.execute(
            "SELECT * FROM events WHERE position > ?"
            " ORDER BY position",
            (checkpoint(name),)).fetchall():
        if amount < 0:
            sent.append(f"withdrawal #{position}")
        save(name, position)


notify("mailer")
rebuild()                              # rebuilding reads, only
notify("mailer")
print("emails, separate reactor:   ", len(sent))
save("mailer", 0)                      # someone "rebuilds" it too
notify("mailer")
print("emails after resetting it:  ", len(sent))
```

```text
atomic=False  balance after crash: 90
atomic=True   balance after crash: 120
rebuilt from zero:           120
my event is at position 4, projection is at 3
a plain read says:           120
so: wait, or show it as pending
after catching up:           110
emails, separate reactor:    2
emails after resetting it:   4
```

**Make projections idempotent.** The correct balance is 120. Without a shared transaction the withdrawal was applied twice and the answer was 90. Updating the table and the checkpoint **in one transaction** fixes it. When the read model lives in another system, such as a search index, there is no shared transaction. Then write values that can be applied twice (set, not add), or store the event's version with the record and skip older ones.

**Rebuilding** is the great gift of event sourcing. A new screen, or a bug in the old projection, means: write the new projector and run it over all history. Plan it as an operation, though. At an example rate of 5,000 events a second, 500 million events take 100,000 seconds, almost 28 hours. Build the new table next to the old one, let it catch up, compare, then switch readers. Never empty the live table first.

**A projection is behind**, always by a little, and sometimes by hours. The writer got position 4 and the read model had reached 3. To let users see their own change, return the position (or stream version) from the command. The read side waits until its checkpoint reaches it, with a time limit, or the screen shows the change as pending. [Replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md) has the same problem and the same cures.

One trap when the event table is in a relational database with many writers: a row that received a lower position can become visible *after* a row with a higher one. A projector that only asks for "positions above my checkpoint" then skips it for ever. SQLite, with one writer at a time, does not show this. [Outbox and sagas](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md) explains it, with a query that is safe for an event table.

**Reactions are not projections.** A projector only builds data, so replaying it is safe. Code that sends an email or charges a card must **not run again** when history is replayed. Give it its own checkpoint that a rebuild never touches, start a new one at the end of the log rather than the beginning, and pass the event's ID as an idempotency key. Fowler's [description of event sourcing](https://martinfowler.com/eaaDev/EventSourcing.html) warns that if replayed events send messages to external systems, "things will go wrong".

## CQRS

**Command Query Responsibility Segregation**, or **CQRS**, means using one model to change data and another to read it. Martin Fowler puts it as using [a different model to update information than the model you use to read it](https://martinfowler.com/bliki/CQRS.html).

The reason is that the two sides want opposite things. Writing wants rules and small, consistent units: one account, one order. Reading wants wide, ready-joined shapes: "all orders this week with customer names and totals". One model that serves both is usually awkward for both.

```mermaid
flowchart TB
    U[User] -->|command| W[Write model<br/>rules]
    W -->|events or rows| S[(Store)]
    S -->|projector| R[(Read model)]
    R -->|query| U
```

1. A command goes to the write model, which checks the rules.
2. The result is stored: as events, or as ordinary rows.
3. A projector, a view or a trigger keeps the read model in step.
4. Queries read the read model and never change anything.

CQRS and event sourcing are **separate choices**.

| | Ordinary writes | Event-sourced writes |
|---|---|---|
| **One model** | Most applications | Fold on every read: only for simple lookups |
| **Separate read model** | CQRS without event sourcing | The common pairing |

The simple form of CQRS needs one database and no messaging. Commands go through code that enforces the rules on normalised tables. Queries read a [view](https://sanoy24.github.io/system-design-academy-site/query-optimization/index.md), or a summary table that the command updates **in the same transaction**. There is no lag, no projector and no broker. Start there. Move the read model to another store only when a measured need, such as full-text search or a read load the main database cannot carry, justifies living with [eventual consistency](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md).

## Changing what cannot be changed

### New code, old events

Events written three years ago have the shape of three years ago. You have four tools.

1. **Tolerate.** Ignore unknown fields, and give missing ones a default. This covers added fields. [Order and delivery](https://sanoy24.github.io/system-design-academy-site/ordering-delivery/index.md) covers compatible schema changes.
2. **Version.** Store a version number with each event.
3. **Upcast.** An **upcaster** converts an old event to the current shape while reading, so that the rest of the code knows only one shape.
4. **New type.** If the meaning changed, it is a different event with a different name.

Rewriting stored events is the last resort: it destroys the record that was the reason to keep events.

### Wrong events

A bug or a typing error wrote a deposit of 900.00 that should have been 9.00. Do not update it: other projections and other services have already acted on it. Append a **compensating event** that reverses it, then the correct one. `upcast.py` shows both techniques on one stream.

```python
import json

# Events as they were stored, years apart. They are never rewritten.
stored = [
    ("Deposited", 1, '{"amount": 19.99}'),
    ("Deposited", 2, '{"amount_cents": 500, "currency": "EUR"}'),
    ("Deposited", 2, '{"amount_cents": 90000, "currency": "EUR"}'),
    # The last one was a typing error: 900.00 for 9.00.
    ("DepositReversed", 1, '{"amount_cents": 90000, "of": 3}'),
    ("Deposited", 2, '{"amount_cents": 900, "currency": "EUR"}'),
]


def deposited_1_to_2(data):
    return {"amount_cents": round(data["amount"] * 100),
            "currency": "EUR"}       # the only currency back then


UPCASTERS = {("Deposited", 1): deposited_1_to_2}


def read(kind, version, raw):
    data = json.loads(raw)
    while (kind, version) in UPCASTERS:
        data = UPCASTERS[kind, version](https://sanoy24.github.io/system-design-academy-site/data)
        version += 1
    return kind, data


def apply(cents, event):
    kind, data = event
    if kind == "Deposited":
        return cents + data["amount_cents"]
    if kind == "DepositReversed":
        return cents - data["amount_cents"]
    raise ValueError(f"unknown event {kind}")


total = 0
for row in stored:
    total = apply(total, read(*row))
    print(f"{row[0]:<16} v{row[1]}  balance {total / 100:>8.2f}")
```

```text
Deposited        v1  balance    19.99
Deposited        v2  balance    24.99
Deposited        v2  balance   924.99
DepositReversed  v1  balance    24.99
Deposited        v2  balance    33.99
```

The upcaster turned 19.99 into 1999 cents. It could only do so because the old meaning was known (euros). Write such facts down when you make the change. An unknown event type raises an error here, which is right for a balance. A projection that only counts logins can safely skip what it does not know.

A compensating event can also arrive too late: the customer may already have spent the 900. The correction is then a business process, not a data fix.

### Personal data

Append-only history meets a hard requirement: a person asks for their data to be erased, or your retention rules say it must go. Deleting events from the middle of a stream breaks the versions and the history, and some stores do not allow it at all: [KurrentDB](https://docs.kurrent.io/server/v26.0/features/streams) can delete a stream, and cannot selectively delete events from the middle of one.

[Microsoft's guidance](https://learn.microsoft.com/en-us/azure/architecture/patterns/event-sourcing) gives two approaches:

1. **Keep personal data outside the events.** Events hold `customer_id`. Names and addresses live in an ordinary table that you can update and delete.
2. **Crypto-shredding.** If the data must be in the events, encrypt it with a key per person, kept in a separate key store. To erase the person, delete the key.

Prefer the first. The second has limits that `shred.py` makes visible. Its cipher is a stand-in so that the program needs only the standard library. **Do not use it for real data.**

```python
import hashlib
import secrets


def toy_cipher(key, nonce, data):
    """A teaching stand-in, NOT safe encryption. Real code uses an
    authenticated cipher from a maintained library."""
    stream = b""
    while len(stream) < len(data):
        block = key + nonce + len(stream).to_bytes(8, "big")
        stream += hashlib.sha256(block).digest()
    return bytes(a ^ b for a, b in zip(data, stream))


keys = {"c7": secrets.token_bytes(32)}           # a separate store
events = []                                      # append only


def register(customer, email):
    nonce = secrets.token_bytes(16)
    secret = toy_cipher(keys[customer], nonce, email.encode())
    events.append({"customer": customer, "nonce": nonce,
                   "email": secret})


def project():
    view = {}
    for event in events:
        key = keys.get(event["customer"])
        if key is None:
            view[event["customer"]] = "(erased)"
        else:
            view[event["customer"]] = toy_cipher(
                key, event["nonce"], event["email"]).decode()
    return view


register("c7", "ada@example.com")
view = project()
export = dict(view)                            # a copy sent elsewhere
print("read model:       ", view["c7"])
del keys["c7"]                                   # erase the key
print("events still there:", len(events))
print("read model before rebuild:", view["c7"])
view = project()
print("read model after rebuild: ", view["c7"])
print("the exported copy:        ", export["c7"])
```

```text
read model:        ada@example.com
events still there: 1
read model before rebuild: ada@example.com
read model after rebuild:  (erased)
the exported copy:         ada@example.com
```

Deleting the key made the **events** unreadable. Projections, snapshots, caches, search indexes, logs and copies in other services still hold the plain text until you remove them too. Backups of the key store can bring the key back until they expire. And whether deleting a key counts as erasure under a given law is a legal question for your organisation, not one this technique answers.

## What it is not

**Event sourcing is not event-driven architecture.** Event sourcing is how **one service stores its own data**. Event-driven architecture is how **services talk**. Either works without the other. Event-sourced events are also fine-grained and internal. Publishing them straight to other services freezes your storage format as a public contract. Translate them into [integration events](https://sanoy24.github.io/system-design-academy-site/event-driven/index.md).

**An audit log is not event sourcing.** An audit log records changes *next to* the state. If the two disagree, the state wins and the log is incomplete. In event sourcing there is nothing to disagree with: if it is not in the events, it did not happen. An audit table is often all that "we need history" requires.

**A Kafka topic alone is a poor event store.** A [topic](https://sanoy24.github.io/system-design-academy-site/kafka/index.md) is a fine log for carrying events between services. An event store needs two more things. First, reading one entity's events cheaply: a partition holds many keys mixed together, so finding one account's history means reading the partition. Second, rejecting an append when the entity has changed: a change that would let a producer state the offset it expects has been [open and unresolved](https://issues.apache.org/jira/browse/KAFKA-2260) for years, and the proposal for it, [KIP-27](https://cwiki.apache.org/confluence/spaces/KAFKA/pages/60623883/KIP-27+-+Conditional+Publish), is marked as under discussion. Log compaction would also delete the history you meant to keep. [Microsoft's guidance](https://learn.microsoft.com/en-us/azure/architecture/patterns/event-sourcing) says brokers such as Kafka typically lack per-entity stream queries and optimistic concurrency, and are not a substitute for an event store. You can build around this (a single writer per partition that keeps state in memory), but then you have built the store yourself.

## Worked example

A company runs a wallet service and, around it, an ordinary shop. Where would event sourcing pay?

**The wallet.** Money moves, disputes happen, and "why is my balance this?" is a daily question. Rules concern one wallet at a time. **Event-source it**, one stream per wallet. Say a busy wallet gains 20 events a day: after three years that is 20 × 365 × 3 = 21,900 events. From the table above, a full replay at that length costs on the order of 150 ms in that toy, so snapshot every 1,000 events and replay at most 999. Or end the stream each month with a closing balance, as ledgers do.

**The product catalogue.** Read thousands of times per change, edited by staff, and nobody asks what a description said in May. **Ordinary tables**, perhaps with an audit table for prices.

**The order list in the back office.** It joins orders, customers and payments and is slow. This calls for a **read model**, not for event sourcing: a summary table updated in the same transaction as the order. CQRS in its simple form.

**Customer profiles.** Full of personal data, changed rarely. Event sourcing would turn every erasure request into a key-management task. **Ordinary rows.**

**Volume check for the wallet.** An example of 200,000 wallets and 2 events per wallet per day on average is 400,000 events a day, under 5 a second. At 500 bytes an event that is 200 MB a day and about 73 GB a year. A single relational database holds that. The difficulty of event sourcing here is in evolving events and operating projections, not in size.

## Trade-offs

| Design | Gives | Costs | Suits |
|---|---|---|---|
| State only | Simplicity, direct queries | History is lost | Most data |
| State plus audit log | Who changed what | Two things that can differ | Accountability |
| Simple CQRS | Fit-for-purpose reads | A second model to keep | Complex screens |
| Event sourcing | Full history, rebuildable views | Versioning, lag, erasure | Ledgers, workflows |

Event sourcing is hard to leave. [Microsoft's pattern page](https://learn.microsoft.com/en-us/azure/architecture/patterns/event-sourcing) calls it costly to migrate to or from, and says that for most systems and most parts of a system, traditional data management is sufficient. So avoid it for plain create-read-update-delete data, for prototypes, where readers need up-to-the-instant query results across many entities, and where the team has not yet run an asynchronous system in production. If you use it, use it in the one part that needs it.

## In real systems

**LMAX**, a trading platform, keeps its business logic in memory. As Martin Fowler describes it, that state is [entirely derivable by processing the input events](https://martinfowler.com/articles/lmax.html), a snapshot is taken every night during a quiet period, and a full restart, including loading the snapshot and replaying, takes less than a minute.

**KurrentDB** (formerly EventStoreDB) is a database built for this. Its appends can carry the [expected version of a stream](https://docs.kurrent.io/clients/python/v1.0/appending-events.html).

**Marten** is a .NET library that uses PostgreSQL as an [event store](https://martendb.io/events/). It offers **inline** projections, updated in the same transaction as the events, and **async** ones that run in the background with eventual consistency. That is the same choice you met above: no lag, or less work at write time.

**Kafka** is widely used to distribute events, and, as shown above, does not itself check an expected version per entity.

## Common mistakes

**Checking the current version instead of the version you read.** The check then always passes, and concurrent commands overdraw accounts.

**Business rules inside `apply`.** Old history stops loading when a rule changes.

**Reading the clock or calling a service during a fold.** A replay gives a different state from the original run.

**State-shaped events.** `BalanceSet 40` records a result and no reason. Record `Withdrawn 60` and why.

**Replaying through reactions.** A rebuild sends every old email again.

**One giant stream.** A single stream for "all orders" makes every writer conflict with every other.

**Querying the event store for screens.** Each screen folds many streams. Build a read model.

**Event sourcing the whole system.** Settings and lookup tables now need projections, upcasters and rebuild plans for no gain.

## Exercises

### 1. Fold by hand

A stream holds `Opened`, `Deposited 50`, `Withdrawn 20`, `Deposited 5`, `Withdrawn 40`. The last withdrawal exceeds the balance. What does `apply` produce, and what does that tell you?

<details><summary>Solution</summary>

50, 30, 35, then −5. `apply` produces −5 without complaint. The event is a fact. Either the rule allowed it at the time, or the write path failed to enforce the rule, for example by checking the wrong version. Investigate the decision, and if the event is wrong, append a compensating one. Do not make `apply` refuse it.

</details>

### 2. Where the rule lives

Change `eventstore.py` so that a withdrawal may take the balance down to −50. Which function changes, and do old streams still load?

<details><summary>Solution</summary>

Only the decision: `if amount > fold(events) + 50:`. `apply` and the stored events are unchanged, so every old stream loads exactly as before. After the change, `withdraw(load("acct-1"), 60)` on a balance of 20 is allowed. Tightening a rule later is just as safe for loading, for the same reason.

</details>

### 3. A projection that sets values

In `projection.py`, the projector adds amounts. Suppose the read model is in a system with no transactions. How can the event help, so that applying it twice is harmless?

<details><summary>Solution</summary>

Store the position of the last event applied **with the record**, in the same single-record write: `{balance, last_position}`. Apply an event only if its position is greater than `last_position`. A repeated event is then skipped. This needs events for one record to arrive in order, which a single projector reading in position order provides. The other way is to put the resulting balance in the event and set it, which is also safe to repeat in order.

</details>

### 4. Snapshot after a code change

A snapshot stores the balance. A new release starts counting a fee event that `apply` previously ignored. What goes wrong, and how do you prevent it?

<details><summary>Solution</summary>

Snapshots taken by the old code do not include the fees, and loading from them gives a different balance from a full replay, with no error. Put a code or schema number in each snapshot, raise it when `apply` changes, and treat snapshots with another number as absent. Loading is slower until new snapshots exist. A test that compares a snapshot load with a full replay on real streams catches a forgotten number.

</details>

### 5. Design the erasure

A wallet's events contain the payee's name in free text ("rent to John Smith"). Design how to honour an erasure request from that payee.

<details><summary>Solution</summary>

This is the hard case: the data is about someone who is not the stream's owner, inside free text. A key per wallet owner does not help. Options: keep free text out of events and store it in an ordinary table referenced by event ID, where a row can be cleared; or encrypt each note with its own key. The first is simpler and makes search over notes possible to clean. Then rebuild or update every projection and export that copied the text, and set how long backups keep it. The design has to be chosen before the first event is written, since moving text out later means rewriting history.

</details>

## Check your understanding

```quiz
? Two commands load a stream at version 7. The first appends successfully. What should happen to the second, which expects version 7?
- It appends as version 9 without checks :: Its decision did not see event 8.
+ It is rejected, reloads and decides again :: Right. The new event may change the decision.
- It overwrites version 8 :: Events are never overwritten.
- It retries the same append until it works :: It can never match version 7 again, and changing the number would skip the decision.
@ expected version

? Where should the rule "a balance may not go below zero" be checked?
+ In the code that decides :: Yes. It may refuse a command before any event exists.
- In the code that applies events :: Old events must always load, whatever today's rules say.
- In the projection :: A projection reports what happened and cannot prevent it.
- In the snapshot :: A snapshot is only a cached state.
@ deciding and applying

? A projector updates a counter, then saves its checkpoint in a separate transaction, and crashes between the two. After restart the counter is
% Debugging
- correct, because events are immutable :: The event is unchanged, and it is read again.
+ too high for that event :: Right. The event is applied a second time.
- too low :: Nothing was lost.
- unchanged until a rebuild :: The restarted projector processes the event at once.
@ projections

? You delete the key used to encrypt a customer's data in events. Which statement holds?
- All copies of the data are now unreadable :: Only data still encrypted with that key is.
- The events are removed from the store :: They remain, unreadable.
+ Plain-text copies in read models remain :: Right. They must be removed or rebuilt separately.
- Compensating events are written automatically :: Deleting a key writes nothing.
@ erasure

? Which system uses CQRS without event sourcing?
+ Commands update tables and a summary table in one transaction; screens read the summary :: Yes. Separate models for writing and reading, ordinary state as the truth.
- Every change is an event and each read folds the stream :: That is event sourcing with one model.
- A table with an audit log beside it :: One model is used for both, with a log.
- Services publishing events to each other :: That describes event-driven architecture.
@ CQRS

? A user saves a change and the next screen, built from a projection, does not show it. Which fix needs no guesswork about timing?
% Scenario
- Sleep for one second before showing the screen :: The lag can be longer than that.
+ Return the event position and wait until the projection reaches it :: Right. The read is known to include the write, with a timeout as a fallback.
- Rebuild the projection on each save :: A rebuild reads all history.
- Read from the snapshot store :: Snapshots serve loading of entities, not this screen.
@ reading your own write

? Why is a plain Kafka topic a weak event store?
- It cannot keep data for long :: Retention can be set very long.
- It has no ordering at all :: It orders records within a partition.
+ It cannot cheaply read one entity or check its version :: Yes. Both are central to event sourcing.
- Events cannot be replayed :: Replay is one of its strengths.
@ event store

? A deposit event from last month has the wrong amount, and other services have used it. What is the sound repair?
- Update the row in the event table :: Projections and services that already processed it would never learn of the change.
- Delete the event and renumber the stream :: That rewrites history and breaks expected versions.
+ Append a reversal and the correct event :: Right. Everyone who follows the stream sees the correction.
- Upcast it to the right amount :: Upcasting converts shapes, and hiding one fix there is invisible to consumers that already read it.
@ compensating events

? A team plans to replay all events to build a new report. The system sends an email on `PaymentFailed`. What must be true?
% Design challenge
= Replay must drive only the projection that builds the report. The code that sends email must be separate, with its own checkpoint that the replay does not reset, so that old events are not handled by it again. An idempotency key taken from the event ID is a further guard at the email provider.
! What is safe to run twice, and what is not?
@ side effects
```

## Summary

- **Event sourcing** stores changes as the system of record and derives state by **folding** a **stream**.
- **Decide** may refuse, **apply** never does. The **expected version** rejects decisions made from stale history.
- **Snapshots** cache state to shorten replay, and are disposable.
- **Projections** answer queries. Keep table and **checkpoint** consistent, rebuild beside the live copy, and expect lag.
- **CQRS** separates the write and read models, and works without event sourcing.
- Events are never edited: **upcast** old shapes, **compensate** mistakes, and keep personal data outside, or use **crypto-shredding** knowing its limits.
- Side effects must not run on replay, and a broker topic is not an event store.

One gap has appeared in every chapter so far. A service saves to its database and must also publish an event, or call a payment provider, and it can die between the two. How do you make several separate steps end in a consistent state? [Outbox, sagas and distributed transactions](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md) answers.

## Mastery checklist

```checklist
I can explain what event sourcing keeps that a state table loses.
I can write an append with an expected version and handle its conflict.
I can keep decision rules out of the code that applies events.
I can say when a snapshot helps and when it becomes wrong.
I can build a projection that survives a crash and can be rebuilt.
I can use a read model without event sourcing.
I can correct, evolve and erase data without editing events.
I can argue against event sourcing for data that does not need it.
```
