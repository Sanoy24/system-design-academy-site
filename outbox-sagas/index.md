# Outbox, Sagas and Distributed Transactions

> Why saving and publishing as two writes loses messages, how an outbox and change data capture fix it, and how to design a saga that can undo.

Source: https://sanoy24.github.io/system-design-academy-site/outbox-sagas/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> You cannot change a database and send a message in one step. Store the message together with the change, and send it afterwards.

A customer is charged for an order that does not exist. Another places an order, sees "thank you", and no parcel is ever packed. The logs show no bug in the usual sense. Both times a process stopped between two steps: it had done one, and had not yet done the other.

A database transaction would make the two steps one. But the second step is not in the database. It is a message to a broker, a call to a payment provider, or a change in another service's database, and no `COMMIT` reaches that far.

This chapter is about getting several systems to end in a consistent state when nothing can change them all at once.

## What you will learn

By the end of this chapter you should be able to:

- Show why saving and publishing as two writes loses or invents messages.
- Build a transactional outbox and its relay, and name what it does not guarantee.
- Compare polling with change data capture from the database log.
- Explain two-phase commit and why it blocks.
- Design a saga with compensations, a pivot step and retryable steps.
- Protect a saga against the lack of isolation, against timeouts and against its own crashes.
- Recognise when one local transaction is the better design.

You need [event-driven architecture](https://sanoy24.github.io/system-design-academy-site/event-driven/index.md) and [transactions](https://sanoy24.github.io/system-design-academy-site/transactions/index.md). Duplicate messages are handled with the tools of [delivery and idempotency](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md).

## Booking a trip

You book a holiday through several separate companies: a flight, a hotel, a car. No company can make the other two part of its own sale. So you book one after another. If the car cannot be had, you cancel the hotel and the flight.

Cancelling is not the same as never having booked. The airline may keep a fee. For an hour the seat was yours, and somebody else was told the flight was full. And if your phone dies half way, you need your notes to know what is booked.

Those notes are the **outbox** and the **saga state** of this chapter. The cancelling is **compensation**.

The comparison is weak in one way. You remember that you were booking a trip. A process that restarts remembers nothing that it did not write down.

## The dual write

A **dual write** is one logical change written to two systems with no transaction around both. The usual case: an order service saves the order in its database and then publishes `OrderPlaced` to a broker.

There are only two orders in which to do it, and both fail.

- **Save, then publish.** Die in between: the order exists and nobody is told.
- **Publish, then save.** Die in between: stock is reserved and payment taken for an order that does not exist.

Retrying does not help by itself. The retry lived in the memory of the process that died.

### Watching it happen

`dualwrite.py` runs the service in a child process and kills it while it is between two steps, using an operating system kill, so no `finally` block and no cleanup runs. SQLite files stand in for the database and the broker. The last two runs use an outbox, explained below.

```python
import os
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
from pathlib import Path


def connect(folder, name):
    return sqlite3.connect(Path(folder) / name, isolation_level=None)


def service(folder, design):
    """Runs in its own process, which the parent will kill."""
    shop = connect(folder, "shop.db")
    broker = connect(folder, "broker.db")

    def wait_to_be_killed():
        print(os.getpid(), flush=True)
        time.sleep(60)

    save = "INSERT INTO orders VALUES ('o1')"
    send = "INSERT INTO messages VALUES ('o1')"
    note = "INSERT INTO outbox VALUES ('o1')"
    if design == "save, then publish":
        shop.execute(save)
        wait_to_be_killed()
        broker.execute(send)
    elif design == "publish, then save":
        broker.execute(send)
        wait_to_be_killed()
        shop.execute(save)
    else:                                       # the two outbox runs
        shop.execute("BEGIN")
        shop.execute(save)
        shop.execute(note)
        if design == "outbox, before commit":
            wait_to_be_killed()
        shop.execute("COMMIT")
        wait_to_be_killed()


def relay(shop, broker):
    for (order,) in shop.execute("SELECT id FROM outbox").fetchall():
        broker.execute("INSERT INTO messages VALUES (?)", (order,))
        shop.execute("DELETE FROM outbox WHERE id = ?", (order,))


def experiment(design):
    with tempfile.TemporaryDirectory() as folder:
        shop = connect(folder, "shop.db")
        broker = connect(folder, "broker.db")
        shop.execute("CREATE TABLE orders (id TEXT)")
        shop.execute("CREATE TABLE outbox (id TEXT)")
        broker.execute("CREATE TABLE messages (id TEXT)")
        child = subprocess.Popen(
            [sys.executable, __file__, folder, design],
            stdout=subprocess.PIPE, text=True)
        pid = int(child.stdout.readline())      # it is at the gap
        os.kill(pid, signal.SIGTERM)            # no cleanup runs
        child.wait()
        child.stdout.close()
        relay(shop, broker)                     # a restarted relay
        count = "SELECT COUNT(*) FROM "
        orders = shop.execute(count + "orders").fetchone()[0]
        sent = broker.execute(count + "messages").fetchone()[0]
        print(f"{design:<24} orders: {orders}  messages: {sent}")
        shop.close()
        broker.close()


if len(sys.argv) > 1:
    service(sys.argv[1], sys.argv[2])
else:
    for design in ("save, then publish", "publish, then save",
                   "outbox, before commit", "outbox, after commit"):
        experiment(design)
```

```text
save, then publish       orders: 1  messages: 0
publish, then save       orders: 0  messages: 1
outbox, before commit    orders: 0  messages: 0
outbox, after commit     orders: 1  messages: 1
```

The first two lines are the two failures. The last two are the repair: whichever moment the process dies, the order and the message either both exist or neither does.

## The transactional outbox

The broker cannot join the database transaction. So do not write to the broker there. Write **the message itself into the database**, in a table of your own, in the same transaction as the change. This table is the **outbox**. A separate worker, the **relay**, reads it and publishes to the broker.

```mermaid
flowchart TB
    S[Order service] -->|1. one transaction| D[(orders and outbox)]
    R[Relay] -->|2. read waiting rows| D
    R -->|3. publish| B[Broker]
    R -->|4. mark or delete| D
```

1. The service inserts the order and the outbox row, and commits. Both happen or neither.
2. The relay, at its own pace, reads rows not yet published.
3. It publishes each one and waits for the broker's acknowledgement.
4. It marks the row as sent, or deletes it.

The question "did we publish?" now has a durable answer. A broker outage no longer fails the order: rows simply wait.

### What the outbox does not give

Look at steps 3 and 4. They are a dual write again. The relay can publish and die before marking the row, and after a restart it publishes the same message again. The outbox therefore gives [at-least-once](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md) delivery, **not exactly-once**. [The pattern's own description](https://microservices.io/patterns/data/transactional-outbox.html) warns that the relay "might publish a message more than once".

That is acceptable because this failure can be repaired at the receiver, and a lost message cannot. `relay.py` crashes a relay at the worst moment. The consumer records each message number in an **inbox** table in the same transaction as its effect.

```python
import sqlite3

shop = sqlite3.connect(":memory:", isolation_level=None)
shop.execute("CREATE TABLE outbox (id INTEGER PRIMARY KEY,"
             " event TEXT, sent INTEGER DEFAULT 0)")
email = sqlite3.connect(":memory:", isolation_level=None)
email.execute("CREATE TABLE inbox (id INTEGER PRIMARY KEY)")
email.execute("CREATE TABLE emails (event TEXT)")
broker = []


class Crash(Exception):
    pass


def relay(crash_after=None):
    """Publish what is waiting, oldest first, then mark it sent."""
    waiting = shop.execute("SELECT id, event FROM outbox"
                           " WHERE sent = 0 ORDER BY id").fetchall()
    for number, event in waiting:
        broker.append((number, event))            # 1. publish
        if number == crash_after:
            raise Crash
        shop.execute("UPDATE outbox SET sent = 1"  # 2. mark
                     " WHERE id = ?", (number,))


def consume():
    while broker:
        number, event = broker.pop(0)
        email.execute("BEGIN")
        try:
            email.execute("INSERT INTO inbox VALUES (?)", (number,))
            email.execute("INSERT INTO emails VALUES (?)", (event,))
            email.execute("COMMIT")
            print(f"  message {number}: handled")
        except sqlite3.IntegrityError:
            email.execute("ROLLBACK")
            print(f"  message {number}: duplicate, ignored")


for event in ("OrderPlaced o1", "OrderPlaced o2", "OrderPlaced o3"):
    shop.execute("INSERT INTO outbox (event) VALUES (?)", (event,))

try:
    relay(crash_after=2)
except Crash:
    print("relay crashed after publishing 2, before marking it")
relay()                                           # restarted
print("published:", [number for number, _ in broker])
consume()
count = email.execute("SELECT COUNT(*) FROM emails").fetchone()[0]
print("emails:", count)
shop.execute("DELETE FROM outbox WHERE sent = 1")
left = shop.execute("SELECT COUNT(*) FROM outbox").fetchone()[0]
print("rows left in the outbox after cleaning:", left)
```

```text
relay crashed after publishing 2, before marking it
published: [1, 2, 2, 3]
  message 1: handled
  message 2: handled
  message 2: duplicate, ignored
  message 3: handled
emails: 3
rows left in the outbox after cleaning: 0
```

Message 2 went out twice and caused one email. Note the limit of the last step: an email sent through a provider is outside the consumer's transaction, so it needs the provider's [idempotency key](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md) as well.

**Cleaning.** An outbox grows with every change. Delete rows when they are sent, or keep a few days for debugging and remove them in batches, or partition the table by day and drop old partitions. An index on the unsent rows only keeps the relay's query small. Alert on the **age of the oldest unsent row**: it is the one number that shows a stuck relay.

**Order.** One relay that reads in ID order publishes in ID order. Two relays do not, as the next program shows. Order usually matters per entity (`paid` must not arrive before `placed`), so give the message the entity's ID as its [partition key](https://sanoy24.github.io/system-design-academy-site/kafka/index.md) and see to it that one worker at a time handles each key.

## Polling relays: two traps

A **polling** relay asks the table for new rows every so often. It is simple, and it has two traps.

**Trap one: "give me IDs above the last one I saw".** An identity column or sequence hands out numbers when rows are **inserted**. Rows become visible when transactions **commit**. These orders can differ.

**Trap two: several relays.** To go faster you run two, and let each skip the rows the other has locked with `SELECT ... FOR UPDATE SKIP LOCKED`. PostgreSQL says skipping locked rows [gives an inconsistent view](https://www.postgresql.org/docs/18/sql-select.html), unsuitable for general work, but usable to avoid lock contention with multiple consumers of a queue-like table.

Both are visible on a real database. Start one for this program and the next two:

```bash
docker run -d --name pg-events -e POSTGRES_PASSWORD=pw \
  postgres:18 -c wal_level=logical -c max_prepared_transactions=5
```

The two settings are needed later. The command is written for a Unix shell, so put it on one line in PowerShell. Give the server a few seconds to start, and remove it afterwards with `docker rm -f pg-events`. `gap.py` talks to the server through `psql` inside the container, over connections that stay open.

```python
import subprocess


class Session:
    """One psql connection that stays open between commands."""

    def __init__(self):
        self.process = subprocess.Popen(
            ["docker", "exec", "-i", "pg-events",
             "psql", "-U", "postgres", "-XqAt"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, text=True)

    def run(self, sql):
        self.process.stdin.write(sql + "\n\\echo --done\n")
        self.process.stdin.flush()
        lines = []
        while (line := self.process.stdout.readline()) != "--done\n":
            if not line:
                raise SystemExit("psql stopped: " + " ".join(lines))
            lines.append(line.rstrip("\n"))
        return lines

    def close(self):
        self.process.communicate()


a, b, relay = Session(), Session(), Session()
relay.run("DROP TABLE IF EXISTS outbox;")
relay.run("CREATE TABLE outbox ("
          " id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,"
          " event text, sent boolean NOT NULL DEFAULT false);")

add = "INSERT INTO outbox (event) VALUES ('{}') RETURNING id;"
a.run("BEGIN;")
print("A inserts, gets id", a.run(add.format("from A"))[0])
b.run("BEGIN;")
print("B inserts, gets id", b.run(add.format("from B"))[0])
b.run("COMMIT;")
print("B commits first")

newer = "SELECT id, event FROM outbox WHERE id > {} ORDER BY id;"
seen = relay.run(newer.format(0))
last = int(seen[-1].split("|")[0])
print("relay reads ids above 0:", seen)
a.run("COMMIT;")
print("A commits")
print(f"relay reads ids above {last}:", relay.run(newer.format(last)))
print("rows never marked sent:",
      relay.run("SELECT id, event FROM outbox WHERE NOT sent"
                " ORDER BY id;"))

print("-- two relays with FOR UPDATE SKIP LOCKED")
relay.run("TRUNCATE outbox RESTART IDENTITY;")
for step in ("placed", "paid", "packed", "shipped"):
    relay.run(add.format("order o1 " + step))
claim = ("SELECT event FROM outbox WHERE NOT sent ORDER BY id"
         " LIMIT 2 FOR UPDATE SKIP LOCKED;")
a.run("BEGIN;")
first = a.run(claim)
b.run("BEGIN;")
second = b.run(claim)
print("relay 1 claims:", first)
print("relay 2 claims:", second)
for event in second + first:           # relay 2 happens to be faster
    print("published:", event)
a.run("ROLLBACK;")
b.run("ROLLBACK;")
for session in (a, b, relay):
    session.close()
```

```text
A inserts, gets id 1
B inserts, gets id 2
B commits first
relay reads ids above 0: ['2|from B']
A commits
relay reads ids above 2: []
rows never marked sent: ['1|from A', '2|from B']
-- two relays with FOR UPDATE SKIP LOCKED
relay 1 claims: ['order o1 placed', 'order o1 paid']
relay 2 claims: ['order o1 packed', 'order o1 shipped']
published: order o1 packed
published: order o1 shipped
published: order o1 placed
published: order o1 paid
```

Row 1 was inserted first and committed second. The relay that remembered "2" never asks for it again. **The message is lost, silently**, only under concurrent writes, which is why it passes every test on a laptop. The repairs:

- Select by a **sent flag** (or delete sent rows), not by a position. The late row is still unsent, so it is found.
- Or store the transaction's number with each row, and read only rows older than every transaction still open. The query is below.
- Or read the database log instead, where concurrent transactions are [decoded in commit order](https://www.postgresql.org/docs/18/logicaldecoding-output-plugin.html). That is the next section.

A flag suits an outbox with one relay. It does not suit an [event store](https://sanoy24.github.io/system-design-academy-site/event-sourcing-cqrs/index.md), whose rows never change and which many projections read, each with its own position. There, use the second repair. Give the table a column `tx xid8 DEFAULT pg_current_xact_id()`, and read like this:

```sql
SELECT tx, id, event FROM log
WHERE (tx, id) > (:last_tx, :last_id)
  AND tx < pg_snapshot_xmin(pg_current_snapshot())
ORDER BY tx, id;
```

`pg_snapshot_xmin` is [the lowest transaction ID that was still active](https://www.postgresql.org/docs/18/functions-info.html). Everything below it has finished, so no row can appear there later. The reader must remember the **pair** `(tx, id)`: an older transaction can hold a higher `id`, so a position made of `id` alone would skip rows again. The price is delay: one long transaction anywhere on the server holds every reader back until it ends.

Can a late commit put two events of the **same order** in the wrong sequence? Not if each transaction changes the order's row before it inserts its event. The second one then waits for the first one's [row lock](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md), and gets both its `id` and its commit later.

The second half shows the other trap: relay 2 published `packed` and `shipped` before relay 1 published `placed` and `paid`. `SKIP LOCKED` prevents two relays from taking the same row. It does nothing for order. Use one active relay, or give each relay its own set of order IDs.

## Change data capture

A database already writes every change, in order, to its own log, the [write-ahead log](https://sanoy24.github.io/system-design-academy-site/transactions/index.md) or WAL. **Change data capture** (**CDC**) reads that log and turns changes into messages. In PostgreSQL the feature is [logical decoding](https://www.postgresql.org/docs/18/logicaldecoding-explanation.html): extracting all persistent changes into a form that can be understood without knowing the database's internals.

A reader holds a **replication slot**, a named position in the log that the server remembers. `slot.py` creates one with the demonstration output plugin `test_decoding`, makes some changes, reads them, then stops reading while writes continue.

```python
import subprocess


def psql(sql):
    result = subprocess.run(
        ["docker", "exec", "-i", "pg-events",
         "psql", "-U", "postgres", "-XqAt", "-v", "ON_ERROR_STOP=1"],
        input=sql, capture_output=True, text=True)
    if result.returncode:
        raise SystemExit(result.stderr)
    return result.stdout.splitlines()


psql("""
DROP TABLE IF EXISTS orders;
CREATE TABLE orders (id int PRIMARY KEY, state text);
SELECT pg_drop_replication_slot(slot_name)
  FROM pg_replication_slots WHERE slot_name = 'demo';
SELECT pg_create_logical_replication_slot('demo', 'test_decoding');
""")
psql("INSERT INTO orders VALUES (1, 'placed');")
psql("UPDATE orders SET state = 'paid' WHERE id = 1;")
psql("BEGIN; INSERT INTO orders VALUES (2, 'placed'); ROLLBACK;")
psql("DELETE FROM orders WHERE id = 1;")

read = ("SELECT data FROM pg_logical_slot_get_changes("
        "'demo', NULL, NULL, 'skip-empty-xacts', '1');")
for line in psql(read):
    if line.startswith("table public.orders"):
        print(line)

held = ("SELECT pg_wal_lsn_diff(pg_current_wal_lsn(),"
        " restart_lsn)::bigint FROM pg_replication_slots"
        " WHERE slot_name = 'demo';")
before = int(psql(held)[0])
psql("INSERT INTO orders SELECT n, repeat('x', 100)"
     " FROM generate_series(10, 100000) AS n;")
after = int(psql(held)[0])
grew = (after - before) >> 20
print(f"reader stopped: WAL held grew by {grew} MiB")
psql("SELECT pg_drop_replication_slot('demo'); DROP TABLE orders;")
print("slot dropped")
```

The amount of log held varies from run to run:

```text
table public.orders: INSERT: id[integer]:1 state[text]:'placed'
table public.orders: UPDATE: id[integer]:1 state[text]:'paid'
table public.orders: DELETE: id[integer]:1
reader stopped: WAL held grew by 21 MiB
slot dropped
```

Read the output. The insert that was rolled back is not there: only committed changes are decoded. The delete is there, which polling would never have seen, and it carries only the primary key, because that is what the table logs about a deleted row by default.

The last lines are the operational trap. **A slot keeps the log the reader has not confirmed.** PostgreSQL's documentation says a slot prevents removal of needed resources [even when no connection is using it](https://www.postgresql.org/docs/18/logicaldecoding-explanation.html), and that a slot no longer needed should be dropped. Stop a CDC connector for a weekend and the disk can fill, which stops the database. The setting [`max_slot_wal_keep_size`](https://www.postgresql.org/docs/18/runtime-config-replication.html) caps it, and its default, -1, means no limit. With a cap, a reader that falls too far behind loses its place and must start again. Choose which failure you prefer, and alert on the retained size either way.

The same page warns that after a crash a slot may return to an earlier position and send recent changes again. CDC is at-least-once too.

**Snapshot, then stream.** The log does not go back to the beginning of time. A tool that starts on an existing table first copies it. [Debezium](https://debezium.io/documentation/reference/stable/connectors/postgresql.html), a widely used CDC platform, takes a consistent snapshot on first connecting, and then streams changes from the exact point at which the snapshot was made.

**CDC and the outbox together.** Pointing CDC at your business tables publishes your schema to the world, and a row change does not say why it happened. Instead, keep writing an outbox row, and let CDC carry it. Debezium has an [outbox event router](https://debezium.io/documentation/reference/stable/transformations/outbox-event-router.html) for this, which by default expects columns such as `id`, `aggregatetype`, `aggregateid` (used as the message key) and `payload`. The row may even be deleted in the same transaction: the insert is still in the log.

| Way to read changes | Delay | Extra load | Watch out for |
|---|---|---|---|
| Polling | The interval | Repeated queries | Late commits, deletes |
| Triggers to a change table | The interval | Work in every write | Hidden logic, locks |
| Log-based CDC | Usually small | Reading the log | Slots, setup, schema changes |

A **trigger** is code the database runs on each change. Start with polling an outbox: it is a table and a loop. Move to CDC when the polling load or delay is measured and too high, or when you must capture changes made by programs you cannot modify.

## Two other ways round the dual write

**Listen to yourself.** Publish the event first, and let the service consume its own event to update its database. There is one write at request time, to the broker. The costs: the service cannot show the change until it has consumed it, checks such as "is this username free?" happen against a database that may be behind, and a broker outage stops all writes.

**Event sourcing.** If the service stores [events as its state](https://sanoy24.github.io/system-design-academy-site/event-sourcing-cqrs/index.md), appending the event is the only write, and publishing is a reader of the event store with its own checkpoint. The late-commit trap applies to that reader too.

## Calls you cannot take back

An outbox row can also mean "please charge this card". The rule from [transactions](https://sanoy24.github.io/system-design-academy-site/transactions/index.md) is the same idea: record the intention and commit, make the outside call with its own idempotency key, record the result in a second transaction, and have something that checks on intentions left pending. That last part is often forgotten. A crash after the call leaves a row that says "pending" for ever, unless a job finds old pending rows, asks the provider what happened, and finishes the work.

## Two-phase commit

Can the databases not simply commit together? They can, with **two-phase commit** (**2PC**). A **coordinator** asks each **participant** to **prepare**: to do the work, keep its locks, and promise that it can commit even after a crash. If all say yes, the coordinator records the decision and tells all to **commit**. If any says no, all roll back.

```mermaid
flowchart TB
    C[Coordinator] -->|1. prepare| A[(Database A)]
    C -->|1. prepare| B[(Database B)]
    C -->|2. commit or abort| A
    C -->|2. commit or abort| B
```

1. Each participant prepares and answers yes or no.
2. The coordinator decides and sends the decision.

This makes the change atomic, at a cost in speed (more round trips and forced disk writes) and in availability. A participant that has said yes may not decide alone. If the coordinator dies, it waits, **holding its locks**. `twophase.py` plays one participant. PostgreSQL's command for phase 1 is `PREPARE TRANSACTION`.

```python
import subprocess


def psql(sql):
    """Run statements in a new connection, then disconnect."""
    result = subprocess.run(
        ["docker", "exec", "-i", "pg-events",
         "psql", "-U", "postgres", "-XqAt"],
        input=sql, capture_output=True, text=True)
    return (result.stdout + result.stderr).strip().splitlines()


left_over = psql("SELECT gid FROM pg_prepared_xacts;")
if "order-1" in left_over:
    psql("ROLLBACK PREPARED 'order-1';")
psql("""
DROP TABLE IF EXISTS stock;
CREATE TABLE stock (sku text PRIMARY KEY, qty int);
INSERT INTO stock VALUES ('mug', 5);
""")

# Phase 1. The participant promises it can commit.
psql("""
BEGIN;
UPDATE stock SET qty = qty - 1 WHERE sku = 'mug';
PREPARE TRANSACTION 'order-1';
""")
print("prepared, and the coordinator's connection is gone")
print("still waiting:", psql("SELECT gid FROM pg_prepared_xacts;"))
print("readers see qty", psql("SELECT qty FROM stock;")[0])
update = "UPDATE stock SET qty = qty - 1 WHERE sku = 'mug';"
print(psql("SET lock_timeout = '2s';\n" + update)[0])

# Phase 2, by whoever finally knows the decision.
psql("COMMIT PREPARED 'order-1';")
psql(update)
print("after the decision, qty is", psql("SELECT qty FROM stock;")[0])
```

```text
prepared, and the coordinator's connection is gone
still waiting: ['order-1']
readers see qty 5
ERROR:  canceling statement due to lock timeout
after the decision, qty is 3
```

The connection that prepared is gone, and the transaction is still there. Readers see the old value. Every writer of that row waits, until somebody who knows the decision says `COMMIT PREPARED` or `ROLLBACK PREPARED`.

PostgreSQL ships with this disabled: [`max_prepared_transactions` defaults to zero](https://www.postgresql.org/docs/18/runtime-config-resource.html). The documentation calls it [unwise to leave transactions prepared for long](https://www.postgresql.org/docs/18/sql-prepare-transaction.html), and says the command is meant for transaction managers, not for applications. 2PC also needs every participant to support it, and an ordinary HTTP API, such as a payment provider's, offers no "prepare" step. [Atomic commit](https://sanoy24.github.io/system-design-academy-site/atomic-commit/index.md) treats 2PC and three-phase commit in full.

## Sagas

A **saga** gives up atomicity across services and keeps a weaker promise. It is a sequence of **local transactions**. Each one commits at once, in one service. If a later step cannot be done, the saga runs **compensating transactions** that undo the effects of the earlier ones in business terms.

The idea is from [a 1987 paper by Garcia-Molina and Salem](https://www.cs.princeton.edu/research/techreps/598). It was about long-lived transactions inside one database, which tie up resources for a long time: "A LLT is a saga if it can be written as a sequence of transactions that can be interleaved with other transactions." The same shape now serves steps spread across services.

A **compensation is a new action, not a rollback**. The first transaction committed, others saw it, and history keeps both. A refund is a second line on the card statement. A cancelled reservation frees a seat that someone was already refused.

### Three kinds of step

[Microsoft's description of the pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/saga) names them.

- **Compensable** steps can be undone by a compensating one: reserve stock, hold a seat.
- The **pivot** step is the point of no return. Once it succeeds, the saga goes forward.
- **Retryable** steps follow the pivot. They cannot be refused for business reasons, and are idempotent, so they are retried until they succeed.

The design work is the order. Put the steps most likely to say no, and cheapest to undo, first. Put what cannot be undone (ship the parcel, send the email) at or after the pivot.

### Orchestrated or choreographed

In a **choreographed** saga each service reacts to the previous event, and a failure event triggers the compensations. In an **orchestrated** saga one component records the progress and sends commands. [Event-driven architecture](https://sanoy24.github.io/system-design-academy-site/event-driven/index.md) compared the two. For sagas the orchestrator is usually easier: compensation order, timeouts and "where is it?" live in one place. Either way, **every participant needs an outbox** (or an equivalent) for its replies, and every handler must accept a repeat.

## Build it: an orchestrator that survives a crash

`saga.py` runs an order saga of four steps. The pivot is booking the courier. The saga's progress is a row in the database, saved after every step. Participants record an **idempotency key**, `saga:action`, so that a repeated command does nothing. Everything is in one SQLite database to keep it short; real participants have their own.

```python
import sqlite3

db = sqlite3.connect(":memory:", isolation_level=None)
db.executescript("""
CREATE TABLE sagas (id TEXT PRIMARY KEY, step INT, state TEXT);
CREATE TABLE orders (id TEXT PRIMARY KEY, status TEXT);
CREATE TABLE done (key TEXT PRIMARY KEY);
""")
log = []


class Refused(Exception):      # a clear "no": nothing was done
    pass


class Crash(Exception):
    pass


FAULTS = {}                    # (saga, action): what goes wrong


def call(saga, action):
    """A participant. The key makes a repeated call do nothing."""
    fault = FAULTS.get((saga, action))
    if fault == "refuse":
        raise Refused(action)
    if fault == "down":
        raise ConnectionError(action)
    key = f"{saga}:{action}"
    seen = "SELECT 1 FROM done WHERE key = ?"
    if db.execute(seen, (key,)).fetchone():
        log.append(f"{action} (already done)")
        return
    db.execute("INSERT INTO done VALUES (?)", (key,))
    log.append(action)


# (action, how to undo it). The pivot and later steps have no undo.
STEPS = [("reserve", "release"), ("charge", "refund"),
         ("courier", None), ("email", None)]
PIVOT = 2


def save(saga, step, state):
    db.execute("UPDATE sagas SET step = ?, state = ? WHERE id = ?",
               (step, state, saga))


def set_order(saga, status):
    db.execute("UPDATE orders SET status = ? WHERE id = ?",
               (status, saga))


def start(saga):
    db.execute("BEGIN")        # order and saga, or neither
    db.execute("INSERT INTO orders VALUES (?, 'PENDING')", (saga,))
    db.execute("INSERT INTO sagas VALUES (?, 0, 'forward')", (saga,))
    db.execute("COMMIT")
    run(saga)


def run(saga):
    """Continue from whatever was last saved."""
    saved = "SELECT step, state FROM sagas WHERE id = ?"
    step, state = db.execute(saved, (saga,)).fetchone()
    if state in ("done", "STUCK"):
        return                 # finished, or waiting for a person
    while state == "forward" and step < len(STEPS):
        action = STEPS[step][0]
        try:
            call(saga, action)
        except Refused:
            if step > PIVOT:
                raise          # after the pivot, "no" is a bug
            state = "back"
            save(saga, step, state)      # decide before undoing
            break
        if FAULTS.get((saga, "crash after")) == action:
            del FAULTS[saga, "crash after"]
            raise Crash
        step += 1
        save(saga, step, state)
    while state == "back" and step > 0:
        undo = STEPS[step - 1][1]
        for attempt in range(3):
            try:
                call(saga, undo)
                break
            except ConnectionError:
                log.append(f"{undo} failed")
        else:
            set_order(saga, "NEEDS ATTENTION")
            save(saga, step, "STUCK")
            return
        step -= 1
        save(saga, step, state)
    ok = state == "forward"
    set_order(saga, "CONFIRMED" if ok else "CANCELLED")
    save(saga, step, "done")   # last: a restart may repeat the rest


def report(saga, title):
    status = db.execute("SELECT status FROM orders WHERE id = ?",
                        (saga,)).fetchone()[0]
    print(f"{title}: {status}")
    print("   ", ", ".join(log))
    log.clear()


start("o1")
report("o1", "all well")

FAULTS["o2", "courier"] = "refuse"
start("o2")
report("o2", "no courier")

FAULTS["o3", "crash after"] = "charge"
try:
    start("o3")
except Crash:
    report("o3", "crash after charging")
run("o3")                      # the restarted orchestrator
report("o3", "resumed")

FAULTS["o4", "courier"] = "refuse"
FAULTS["o4", "refund"] = "down"
start("o4")
report("o4", "refund is down")
```

```text
all well: CONFIRMED
    reserve, charge, courier, email
no courier: CANCELLED
    reserve, charge, refund, release
crash after charging: PENDING
    reserve, charge
resumed: CONFIRMED
    charge (already done), courier, email
refund is down: NEEDS ATTENTION
    reserve, charge, refund failed, refund failed, refund failed
```

Read the four stories.

- **No courier.** The failed step did nothing, so compensation starts with the one before it, in reverse order: refund, then release.
- **Crash after charging.** The card was charged and the progress not yet saved. The restarted orchestrator repeated the charge, the participant recognised the key, and the card was charged once. Saving first and then charging would fail the other way, by skipping a charge. **Effect first, then record, and make the effect repeatable.**
- **Refund is down.** Compensation failed three times. The saga does not pretend: it stops in a state that a person or a later job must handle. Real systems retry with [backoff](https://sanoy24.github.io/system-design-academy-site/failure-handling/index.md) for much longer first. A compensation must not simply give up.
- Note that `run` saves `back` **before** it undoes anything. Without that line, a crash after the refund would restart in `forward`, try the courier again, and could confirm an order whose money has been returned.

With services that talk by messages, the orchestrator does not call them directly. In **one transaction** it saves its new state and writes the next command to **its own outbox**. A crash then loses neither the record nor the command.

This orchestrator also leaves out things a real one needs: a lock so that two workers never run one saga at once (or a version check on the row), handling of errors that are not a clear "no", and timers.

### When the answer never comes

A call to charge the card times out. The charge may have happened or not. [This is unknown](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md), and compensating at once is a guess.

1. **Ask.** Retry with the same idempotency key, or query by it. The reply settles the question.
2. If the saga must give up, send the compensation anyway, and make it safe in both cases.
3. Watch for **the reverse order**: the cancel arrives before the delayed charge. The participant must remember that this saga was cancelled and refuse the charge when it arrives. A compensation for something that has not happened records that fact and succeeds.

Every waiting state needs a **deadline** and a job that looks for passed deadlines. A saga without one can wait for ever, holding a seat.

## Sagas have no isolation

Each local transaction commits at once, so other requests see the saga half done. A saga is neither atomic nor isolated in the sense of [ACID](https://sanoy24.github.io/system-design-academy-site/transactions/index.md). Microsoft's page lists the anomalies.

- **Dirty read.** A second order sees stock as reserved and tells a customer "sold out". The first saga then compensates.
- **Lost update.** The saga sets an order to `CONFIRMED` while the customer cancels it, and one write silently replaces the other.
- **Non-repeatable read.** Step 1 priced the order at one value and step 3 reads a new price.

The countermeasures are application code.

| Countermeasure | What you do | Guards against |
|---|---|---|
| **Semantic lock** | Mark the record `PENDING` | Acting on unfinished data |
| **Commutative updates** | Add and subtract, do not set | Lost updates |
| **Pessimistic view** | Move risky updates after the pivot | Dirty reads |
| **Reread the value** | Update only if unchanged | Lost updates |

In `saga.py` the status `PENDING` is a **semantic lock**: a mark that says "a saga owns this". It locks nothing by itself. Every other operation must check it and then refuse, wait or queue: a customer cancelling a `PENDING` order is told "one moment", or the cancel becomes a message to the saga. "Reread the value" is a conditional write, `UPDATE ... WHERE version = 7`, from [isolation and locking](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md). Some flows deserve more than a saga. Where a half-done state is unacceptable, keep the data in one database.

## How often will compensation run?

It is not a rare path. Take an example checkout of 50,000 orders a day, with these example failure chances: stock refuses 1%, the card is declined 3%, no courier 0.5%.

A refused card needs compensation only if stock was reserved first: 0.99 × 0.03 = 2.97% of orders. A missing courier needs it if both earlier steps passed: 0.99 × 0.97 × 0.005 = 0.48%. Together 3.45%, or about **1,725 compensations a day**, more than one a minute. About 240 of them are refunds.

If a compensation still fails after all retries once in 1,000 times, that is about 1.7 sagas a day that a person must fix. Build the screen for that person. And test compensation as you test success, because at this rate it runs all day.

Reliability multiplies as well. With five steps that each complete 99.9% of the time, a saga completes without trouble 0.999⁵ = 99.5% of the time, so 1 in 200 takes an unusual path.

## Watch it

One order must change three databases: orders, payment and stock. A customer with 100 euros buys an item for 30. Choose **Two-phase commit** or **Saga**, and turn any machine off at any moment. **Spend 90** is another purchase by the same customer while the order is running. Times are not to scale.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/outbox-sagas/*

Predict each result, then try it. Use **Step**, not Play, to follow one exact story, and press **Reset** between items.

1. **Two-phase commit**, no failures. Press **Step** until the order is complete. Which single event is the decision? When does each service let go of its lock?
2. **The coordinator dies.** Reset, and step until it has 2 of 3 votes. Turn the coordinator off and step until nothing moves. Which services are locked? Now press **Spend 90**. What happens to that purchase, and what does the coordinator decide when you turn it on again?
3. **A participant dies after the decision.** Reset, and step until the coordinator writes "commit". Turn **Stock** off and step on. Is the order cancelled? Turn Stock on again.
4. **A saga that must undo.** Choose **Saga** and **Sold out**. Step until Payment takes 30 euros, then press **Spend 90**. Is it refused? Step to the end. Would it have been refused if the order had never been placed?
5. **The orchestrator dies.** Choose **Saga** and **In stock**. Step until Payment takes 30 euros, and turn the orchestrator off. Step once, then turn it on again. How often is the customer charged?

Compare items 2 and 4. With two-phase commit the other purchase **waits**, for as long as the coordinator is away. With a saga it gets an answer at once, and the answer rests on an order that is then cancelled. That is the choice between blocking and a lack of isolation.

## Worked example

A travel company sells a flight and a hotel together. Flights and hotels are other companies' systems, reached over HTTP. Design the booking.

**Why not one transaction or 2PC?** The data is in three companies. None offers a prepare step. So: a saga.

**Order the steps.** The airline offers a free hold that expires after 30 minutes. The hotel offers free cancellation. The card charge can be refunded, but refunds cost a fee and upset customers. Issuing the ticket cannot be undone. So (the holds and terms here are assumptions of the example):

1. Create the booking as `PENDING` (local).
2. Hold the flight. Compensation: release the hold.
3. Book the hotel. Compensation: cancel.
4. Charge the card. **Pivot.**
5. Issue the ticket from the held seat. Retryable.
6. Confirm the booking and send the email, through the outbox. Retryable.

Holds come before money, so most failures cost nothing.

**Check the pivot's promise.** Step 5 is "retryable" only if the airline cannot refuse it. The hold expires after 30 minutes, so the saga needs a deadline well inside that, say 10 minutes for steps 2 to 4. If the deadline passes, compensate. Otherwise a slow payment could succeed after the seat is gone.

**Unknown outcomes.** A timeout on the hotel: query by booking reference, which the company chooses and sends in the request.

**State and recovery.** One saga row with step, direction and deadline. Saved after each step. A scanner resumes sagas that have not moved for a minute, under a version check so that two scanners do not both run one.

**What the customer sees.** "Booking in progress", then "confirmed" or "not booked, you have not been charged". Only say the second sentence when the state shows it.

## Trade-offs

| Approach | Guarantees | Costs | Suits |
|---|---|---|---|
| One local transaction | Atomic and isolated | Data in one database | Whenever possible |
| Two-phase commit | Atomic across participants | Blocking, support needed | Few databases, one operator |
| Saga | Ends done or compensated, if compensations succeed | Visible half states, much code | Services and outside APIs |
| Outbox alone | The message follows the change, at least once | A relay, duplicates | Telling others about a change |

**Prefer one local transaction.** If two services must change together on most requests, they are probably one service, or the data belongs in one [database](https://sanoy24.github.io/system-design-academy-site/service-data/index.md) with two modules. A transaction is a few lines and is correct under crashes and concurrency. A saga is states, compensations, timers, dashboards and tests. Also skip the outbox when a lost message does not matter (a cache refresh with a short expiry), or when a regular job that compares both sides would repair it anyway.

## In real systems

**Debezium** reads database logs and can act as the relay, with the [outbox event router](https://debezium.io/documentation/reference/stable/transformations/outbox-event-router.html) shaping outbox rows into messages.

**AWS Step Functions** can run an orchestrated saga as a state machine. A step can have [`Retry` and `Catch` fields](https://docs.aws.amazon.com/step-functions/latest/dg/concepts-error-handling.html): retries first, then a transition to another state, such as a compensation. `MaxAttempts` defaults to 3, so set it on purpose.

**Temporal** records each step of a workflow and, after a crash, [resumes where it left off](https://docs.temporal.io/temporal). This is the saved state of `saga.py`, provided by a platform. Compensations are still yours to write. See [workflow engines](https://sanoy24.github.io/system-design-academy-site/schedulers-workflows/index.md), and [consistency across services](https://sanoy24.github.io/system-design-academy-site/cross-service-consistency/index.md) for the wider design.

## Common mistakes

**Publishing inside the database transaction.** The send can succeed and the commit fail, and the transaction holds locks while the broker is slow.

**Believing the outbox gives exactly-once.** The relay repeats messages after a crash. Consumers without an inbox or a natural idempotency act twice.

**Tracking the outbox by last ID.** Late commits are skipped for ever.

**A replication slot nobody watches.** The log grows until the disk is full.

**Treating compensation as rollback.** Others have already seen and acted on the data.

**Saga state in memory.** A restart leaves half-finished business with no record.

**Compensating on a timeout without asking.** The action may still succeed later.

**No end for failed compensation.** Without a stuck state and an alert, it loops or disappears.

## Exercises

### 1. Which failure?

A service commits an order, then calls `publish()` inside a `try` block that retries three times. Name two ways the message is still lost.

<details><summary>Solution</summary>

The process dies (deploy, out of memory, power) after the commit and before a publish succeeds, so the retry loop is gone. Or the broker stays unavailable longer than three tries, and the code gives up. Both are cured by writing the message to an outbox in the order's transaction, where the retry is durable and unlimited.

</details>

### 2. Change the relay

In `relay.py`, mark the row as sent **before** publishing. Predict what the crash now does.

<details><summary>Solution</summary>

Move the `UPDATE` above `broker.append` and crash between them. Message 2 is marked and never published, and after the restart only message 3 goes out: published `[1, 3]`, two emails. That is at-most-once: no duplicates, and a lost message that nothing will notice.

</details>

### 3. A safe participant

Change `call` in `saga.py`, on paper or in code, so that a `refund` that arrives before its `charge` is safe.

<details><summary>Solution</summary>

When handling `refund`, look for the key of the charge. If it is absent, record a **cancelled** mark for the saga and report success without moving money. When handling `charge`, first look for that mark, and if it is there, refuse. Check and record in one transaction of the participant, or two concurrent messages can both pass.

</details>

### 4. Find the pivot

A sign-up saga does: create the account, charge the first month, send a welcome letter by post, create a mailbox. Order the steps and name the pivot.

<details><summary>Solution</summary>

Create the account as pending, then create the mailbox (both can be deleted), then charge (pivot: after it the sign-up will go ahead), then activate the account and order the letter (retryable). The letter cannot be recalled, so it comes after the pivot. If creating a mailbox were costly or irreversible, it would move after the charge, provided it can never be refused for business reasons.

</details>

### 5. Design challenge

A warehouse service updates its stock table and must keep a search index in another system up to date, about 300 changes a second. The team cannot change the program that writes the table. Choose a mechanism and name three things to monitor.

<details><summary>Solution</summary>

No outbox row can be added by the program, so use log-based CDC (or triggers that fill an outbox, which adds work to every write). Let a connector stream the table's changes to a topic keyed by product ID, and let an indexer apply them by setting the whole document with a version check, so that repeats are harmless. Start with a snapshot. Monitor the log retained by the replication slot, the lag from commit to index, and errors or dead letters in the indexer. Plan a periodic comparison of table and index as a backstop.

</details>

## Check your understanding

```quiz
? A service publishes an event and then saves the record. It crashes between the two. What is the state?
- Both exist :: The save never ran.
+ Others act on a record that does not exist :: Right. The message is out and cannot be recalled.
- Neither exists :: The broker already has the message.
- The broker removes the message :: A broker knows nothing of your database.
@ dual write

? What does a transactional outbox guarantee?
- Each consumer acts exactly once :: The relay can publish twice, and consumers must cope.
+ A committed change will be published at least once :: Yes, as long as the relay eventually runs.
- The message arrives before the commit :: It is published after the commit.
- Messages arrive in order with any number of relays :: Parallel relays can reorder them.
@ outbox

? A relay reads `WHERE id > last_seen`. Under load a few events never arrive, and no errors are logged. Why?
% Debugging
- The sequence reused numbers :: Sequence numbers are not handed out twice here.
- The broker dropped them silently at random :: Possible anywhere, but this query has a specific flaw.
+ A lower ID committed after a higher one :: Right. The relay had already moved past it.
- The relay polls too rarely :: A slow poll delays rows and does not skip them.
@ polling

? A CDC connector is switched off on Friday and forgotten. What is the risk for the source database?
- Writes are rejected at once :: Writes continue normally at first.
+ Retained log fills the disk :: Right. The slot keeps everything not yet confirmed.
- Old rows are deleted :: A slot removes no data.
- The tables are locked :: A replication slot takes no table locks.
@ change data capture

? In 2PC, a participant has answered yes and the coordinator disappears. The participant
- commits after a timeout :: Another participant may have voted no.
- rolls back after a timeout :: The coordinator may have decided to commit and told others.
+ waits, keeping its locks :: Yes. It may not decide alone.
- asks the client to decide :: The client does not take part in the protocol.
@ two-phase commit

? Step 3 of a saga fails for a business reason. What happens to steps 1 and 2, which committed?
- The database rolls them back :: Their transactions are finished and cannot be rolled back.
+ New actions compensate them :: Right. They stay in history, followed by their reversals.
- They stay, and the saga reports success :: That leaves the work half done.
- They are rerun :: Rerunning does not undo anything.
@ compensation

? A shipping email has been sent and a later step can still fail. What is wrong?
% Design challenge
- Nothing, send a second email :: The design should not rely on apologies as its normal path.
+ An irreversible step comes before the pivot :: Yes. Move it after the point of no return.
- The email should use 2PC :: An email system offers no prepare step.
- The saga needs choreography :: The style does not change the order problem.
@ pivot and order

? A charge call times out. What should the orchestrator do first?
% Scenario
- Refund at once :: The charge may not have happened, or may still happen later.
- Treat it as declined :: That guesses, and the customer may be charged.
+ Retry or query with the same key :: Right. It turns unknown into a known result.
- Charge again with a new key :: That can charge twice.
@ timeouts

? A customer cancels an order while its saga is running. Which protection fits?
+ A pending mark that other operations check :: Yes. This semantic lock makes the cancel wait or go through the saga.
- A database lock held until the saga ends :: It would be held across services and for a long time.
- A larger isolation level in one service :: It does not span the saga's separate transactions.
- Nothing, since sagas are isolated :: Sagas are not isolated.
@ isolation

? Why should a saga's progress be stored in a database and not only in the orchestrator's memory? Say what happens on restart in each case.
= After a restart, a saga held in memory is gone: completed steps stay committed, with nothing to finish or compensate them. A saved state lets a new process continue from the last recorded step, repeating at most the step in progress, which idempotent participants absorb.
! Think of a crash after the card is charged.
@ saga state
```

## Summary

- A **dual write** loses or invents messages whichever order you choose.
- The **outbox** stores the message with the change. A **relay** publishes it **at least once**, so consumers must be idempotent.
- Polling by last ID skips late commits, and parallel relays reorder. **CDC** reads the log in commit order, and its **replication slots** must be watched.
- **Two-phase commit** is atomic but blocks while a coordinator is away.
- A **saga** is a chain of local transactions with **compensations**, a **pivot** and **retryable** steps. It is not atomic or isolated.
- Save saga state, give every wait a deadline, ask before compensating on a timeout, and give failed compensation a place to land.
- The best distributed transaction is often the one avoided by keeping the data together.

That closes the part on messaging: events move between services, and state stays consistent without a global transaction. Splitting a system into services created most of these problems, so the next question is how to draw the boundaries well. It starts with [monoliths and modules](https://sanoy24.github.io/system-design-academy-site/monoliths-modularity/index.md).

## Mastery checklist

```checklist
I can explain why both orders of a dual write fail.
I can build an outbox and a relay and make its consumer safe.
I can find the flaw in a relay that tracks the last ID.
I can say what a replication slot does when its reader stops.
I can explain why two-phase commit blocks.
I can order saga steps around a pivot and name each compensation.
I can handle a timeout, a crash and a failed compensation in a saga.
I can say when one local transaction is the better design.
```
