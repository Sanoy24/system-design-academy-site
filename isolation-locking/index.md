# Isolation Levels, Locking and MVCC

> Dirty reads, phantoms, lost updates and write skew: which isolation level prevents which in PostgreSQL and MySQL, plus MVCC, SKIP LOCKED and deadlocks.

Source: https://sanoy24.github.io/system-design-academy-site/isolation-locking/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Two transactions that are each correct can be wrong together. Know what your isolation level lets through, and protect the rest yourself.

A hospital rule says at least one doctor must be on call. Two are on call tonight, Ada and Bo, and both feel ill. Each opens the app at the same moment. The app checks, for each of them, that someone else is still on call. It is true both times. It lets both go. Now nobody is on call.

Each request ran in a transaction. Each was correct on its own. Each committed successfully. The bug appeared only because they overlapped, it will not appear in any test that sends one request at a time, and the database's default settings allow it.

This chapter is about what transactions can see of one another while they run, what can go wrong, and the tools that stop it.

## What you will learn

By the end of this chapter you should be able to:

- Recognise dirty, non-repeatable and phantom reads, lost updates and write skew.
- Say which isolation level prevents which, and how PostgreSQL and MySQL differ from the standard and from each other.
- Explain how row versions (MVCC) let readers and writers work without blocking, and what they cost.
- Use row locks, and read a queue with `SKIP LOCKED`.
- Explain and prevent deadlocks.
- Choose between optimistic and pessimistic control, and retry safely.

You need [transactions and ACID](https://sanoy24.github.io/system-design-academy-site/transactions/index.md) and [indexing](https://sanoy24.github.io/system-design-academy-site/indexing/index.md). You met lost updates and `If-Match` in [REST APIs](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md); here is the database underneath.

## Start with a shared whiteboard

A team plans the week on a whiteboard. Several people work on it at once.

One way to stay safe is a single marker: whoever holds it works, the others wait. Nothing goes wrong, and very little gets done. Another way is for each person to take a photo, plan from the photo, and write their changes later. Nobody waits. But the board may have changed since the photo, and your plan was made for a board that no longer exists.

Databases use both ideas: locks are the marker, snapshots are the photo. The weak point of the comparison is that people notice each other. Transactions notice only what the database is set to check.

## Why not one at a time?

The simplest way to make concurrent transactions safe is not to make them concurrent. A set of transactions that runs one after another, in some order, is called **serial**. A concurrent run whose result equals *some* serial order is **serializable**. That is the ideal form of the I in ACID.

Running serially wastes the server, since a transaction spends much of its time waiting for disk or for the next statement from the client. So databases overlap transactions and offer weaker **isolation levels**, each allowing some strange results in exchange for less waiting and fewer failed transactions.

## The anomalies

An **anomaly** is a result that could not happen if transactions ran one at a time.

| Anomaly | What happens |
|---|---|
| **Dirty read** | You read a change that is not committed, and may be rolled back |
| **Non-repeatable read** | You read a row twice and get two values |
| **Phantom read** | You repeat a search and the set of matching rows has changed |
| **Lost update** | Two transactions read a value, both write it, and one change disappears |
| **Write skew** | Two transactions read the same facts, each changes a *different* row, and together they break a rule |

The doctors are write skew. No row was overwritten, so there was no lost update. Each decision rested on a fact that the other transaction was about to change.

## Isolation levels

The SQL standard names four levels by the first three anomalies: what each level must prevent.

| Level | Dirty read | Non-repeatable read | Phantom |
|---|---|---|---|
| Read uncommitted | possible | possible | possible |
| Read committed | prevented | possible | possible |
| Repeatable read | prevented | prevented | possible |
| Serializable | prevented | prevented | prevented |

These names are less precise than they look. [A well-known critique](https://arxiv.org/abs/cs/0701157) by database researchers showed that the standard's three phenomena are ambiguous and leave out others, such as lost update and write skew. So two products can use one name for different behaviour. They do:

| Level | PostgreSQL | MySQL (InnoDB) |
|---|---|---|
| Read uncommitted | Behaves as read committed | Allows dirty reads |
| Read committed | **Default**: new snapshot per statement | New snapshot per read |
| Repeatable read | Snapshot isolation; no phantoms | **Default**: snapshot for plain reads; locks for writes |
| Serializable | Detects conflicts and aborts | Plain reads become locking reads |

Sources: [PostgreSQL's isolation chapter](https://www.postgresql.org/docs/18/transaction-iso.html) and [InnoDB's](https://dev.mysql.com/doc/refman/8.4/en/innodb-transaction-isolation-levels.html).

A **snapshot** is a view of the data as it was at one moment: changes committed before it are visible, later ones are not. **Snapshot isolation** gives each transaction one snapshot for its whole life.

## Build it: two sessions, one database

Concurrency is something to watch. Start a server (`docker run --name sql-lab -e POSTGRES_PASSWORD=learn -d postgres:18`, unless yours is still running) and open **two terminals**, each with `docker exec -it sql-lab psql -U postgres`. Call them A and B. Run this setup once, and again before each experiment to reset:

```sql
DROP TABLE IF EXISTS account, doctor, job;
CREATE TABLE account (name text PRIMARY KEY, balance int NOT NULL);
INSERT INTO account VALUES ('ada', 100), ('bo', 50);
CREATE TABLE doctor (name text PRIMARY KEY,
                     on_call boolean NOT NULL);
INSERT INTO doctor VALUES ('ada', true), ('bo', true);
CREATE TABLE job (id int PRIMARY KEY,
                  done boolean NOT NULL DEFAULT false);
INSERT INTO job SELECT generate_series(1, 5);
```

In the listings, `A>` and `B>` show who types, in order from top to bottom. Before each reset, type `ROLLBACK;` in both terminals: a transaction left open makes the `DROP TABLE` wait.

### Read committed

```text
A> BEGIN;
A> SELECT balance FROM account WHERE name = 'ada';   -- 100
B> BEGIN;
B> UPDATE account SET balance = 80 WHERE name = 'ada';
A> SELECT balance FROM account WHERE name = 'ada';   -- 100
B> COMMIT;
A> SELECT balance FROM account WHERE name = 'ada';   -- 80
A> COMMIT;
```

No dirty read: A did not see the 80 while B was uncommitted. But A's third read differs from its second. That is a non-repeatable read, and it is allowed here.

### Repeatable read

Reset, then:

```text
A> BEGIN ISOLATION LEVEL REPEATABLE READ;
A> SELECT balance FROM account WHERE name = 'ada';   -- 100
B> UPDATE account SET balance = 80 WHERE name = 'ada';
B> INSERT INTO account VALUES ('cy', 10);
A> SELECT balance FROM account WHERE name = 'ada';   -- 100
A> SELECT count(*) FROM account;                     -- 2
A> UPDATE account SET balance = balance - 10
   WHERE name = 'ada';
   ERROR:  could not serialize access due to concurrent update
A> ROLLBACK;
```

B's changes are committed, and A sees neither: no new value and no phantom row. But A may not *change* a row that someone else changed since A's snapshot. PostgreSQL aborts A, and the program must run the whole transaction again.

### Lost update

Reset. Both sessions read Ada's balance, subtract in the application, and write the result, under the default level:

```text
A> BEGIN;
B> BEGIN;
A> SELECT balance FROM account WHERE name = 'ada';   -- 100
B> SELECT balance FROM account WHERE name = 'ada';   -- 100
A> UPDATE account SET balance = 70 WHERE name = 'ada';  -- 100 - 30
B> UPDATE account SET balance = 50 WHERE name = 'ada';  -- 100 - 50
   (B waits)
A> COMMIT;
   (B continues)
B> COMMIT;
A> SELECT balance FROM account WHERE name = 'ada';   -- 50
```

Ada spent 30 and 50 and has 50 left instead of 20. B waited for A, and then wrote a number computed from what it had read **before** A's change. Waiting is not enough.

Three fixes, all worth knowing:

**1. Let one statement do it.** `SET balance = balance - 30` in A and `balance - 50` in B gives **20**. B waits, and then PostgreSQL [applies B's statement to the new version of the row](https://www.postgresql.org/docs/18/transaction-iso.html), rechecking its `WHERE` clause. This is the best fix when the rule fits in one statement: `... WHERE name = 'ada' AND balance >= 50`, then check that one row changed.

**2. Lock the row when you read it** (below).

**3. Use repeatable read** and retry. The second writer gets the error shown above. In MySQL this third fix does **not** work: under its repeatable read, a plain `SELECT` reads the snapshot but `UPDATE` [acts on the latest committed row](https://dev.mysql.com/doc/refman/8.4/en/innodb-consistent-read.html), with no such error, so the update is lost.

### Write skew and serializable

Reset, then run the doctors. Both start with `BEGIN ISOLATION LEVEL REPEATABLE READ;`:

```text
A> SELECT count(*) FROM doctor WHERE on_call;        -- 2
B> SELECT count(*) FROM doctor WHERE on_call;        -- 2
A> UPDATE doctor SET on_call = false WHERE name = 'ada';
B> UPDATE doctor SET on_call = false WHERE name = 'bo';
A> COMMIT;
B> COMMIT;
```

Both commit. Nobody is on call. Each wrote a different row, so there was no write conflict to detect. Snapshot isolation [does not stop this](https://www.postgresql.org/docs/18/transaction-iso.html).

Reset and repeat with `SERIALIZABLE` in both. B's commit fails:

```text
ERROR:  could not serialize access due to read/write dependencies
        among transactions
HINT:  The transaction might succeed if retried.
```

PostgreSQL's method is **serializable snapshot isolation (SSI)**. Transactions run on snapshots, without extra blocking, while the server records what each one read. If the reads and writes of overlapping transactions form a pattern that no serial order could produce, it aborts one. It may sometimes abort a transaction that would in fact have been fine; that is the price of not blocking.

MySQL gets serializability the older way. With autocommit off, its `SERIALIZABLE` turns [every plain `SELECT` into a locking read](https://dev.mysql.com/doc/refman/8.4/en/innodb-transaction-isolation-levels.html), so the doctors' reads would block each other's writes until one is rolled back by a deadlock.

## Locks

A **lock** is a claim on something that makes conflicting claims wait. A **shared** lock lets others hold shared locks too. An **exclusive** lock is alone.

### Row locks

Writing a row locks it until the transaction ends. You can also lock rows while reading them:

```text
A> BEGIN;
B> BEGIN;
A> SELECT balance FROM account WHERE name = 'ada' FOR UPDATE; -- 100
B> SELECT balance FROM account WHERE name = 'ada' FOR UPDATE;
   (B waits)
A> UPDATE account SET balance = 70 WHERE name = 'ada';
A> COMMIT;
   (B now gets its answer: 70)
B> COMMIT;
```

**`SELECT ... FOR UPDATE`** means "I intend to change this; make others who intend the same wait". B reads only after A is finished, so B reads 70. In PostgreSQL, row locks [never block plain reads](https://www.postgresql.org/docs/18/explicit-locking.html). `FOR SHARE` is the shared form: others may also read with it, but nobody may change the row.

A lock on a row cannot protect a row that **does not exist yet**. "Insert a booking if no booking overlaps" finds no rows to lock. InnoDB handles some of this by locking the **gaps** between index entries: a [next-key lock](https://dev.mysql.com/doc/refman/8.4/en/innodb-locking.html) covers an index entry and the space before it, so inserts there wait. PostgreSQL's row locks cover only rows that exist. There, use a unique or exclusion constraint, serializable isolation, or lock a parent row that all such transactions share, such as the room being booked.

InnoDB's row locks are locks on index entries. If no index suits an `UPDATE`, then at the default level it scans the whole table and [locks every row](https://dev.mysql.com/doc/refman/8.4/en/innodb-locks-set.html), and blocks inserts too.

### Skip locked: a queue in a table

Several workers take jobs from one table. With plain `FOR UPDATE` they would line up behind the first. `SKIP LOCKED` passes over rows that are taken:

```text
A> BEGIN;
A> SELECT id FROM job WHERE NOT done ORDER BY id
   LIMIT 2 FOR UPDATE SKIP LOCKED;                   -- 1, 2
B> BEGIN;
B> SELECT id FROM job WHERE NOT done ORDER BY id
   LIMIT 2 FOR UPDATE SKIP LOCKED;                   -- 3, 4
```

Each worker does its jobs, marks them done and commits. If a worker dies, its transaction rolls back and the jobs become free. The documentation warns that this gives an [inconsistent view](https://www.postgresql.org/docs/18/sql-select.html), suited to queues and not to general queries. `NOWAIT` is the other option: fail at once instead of waiting.

### Table locks and the queue behind them

Every query also takes a light lock on the whole table. A `SELECT` takes `ACCESS SHARE`. Many schema changes take `ACCESS EXCLUSIVE`, which [conflicts with everything](https://www.postgresql.org/docs/18/explicit-locking.html). Add a third session, C:

```text
A> BEGIN;
A> SELECT count(*) FROM account;
B> ALTER TABLE account ADD COLUMN note text;
   (B waits for A)
C> SELECT count(*) FROM account;
   (C waits too)
A> COMMIT;
```

C is only reading, and reading is compatible with A. But it queues **behind** B's waiting request. So one slow report plus one quick schema change stops every query on the table. Before changing a live table, run `SET lock_timeout = '2s';` so the change [gives up](https://www.postgresql.org/docs/18/runtime-config-client.html) instead of holding the queue, and try again later.

To see who blocks whom:

```sql
SELECT pid, pg_blocking_pids(pid), query
FROM pg_stat_activity
WHERE wait_event_type = 'Lock';
```

### Two-phase locking

The classic route to serializability is **two-phase locking (2PL)**. A transaction first only acquires locks, and after releasing any it acquires none. The usual strict form holds write locks, and often read locks, until commit. Readers then block writers and writers block readers. It is easy to reason about and waits a lot. (It is not the same as *two-phase commit*, which coordinates several databases and belongs to [atomic commit](https://sanoy24.github.io/system-design-academy-site/atomic-commit/index.md).)

## MVCC: keep old versions

**Multiversion concurrency control (MVCC)** is how PostgreSQL and InnoDB let readers and writers avoid blocking each other. A write does not destroy the old value. Each reader picks the version that its snapshot should see.

See the versions for yourself. PostgreSQL has hidden columns: `ctid` is where a row version sits (page, slot), `xmin` is the transaction that created it, and `xmax` the one that replaced or locked it. Reset, then:

```text
A> BEGIN;
A> UPDATE account SET balance = 80 WHERE name = 'ada';
A> SELECT ctid, xmin, xmax, * FROM account WHERE name = 'ada';

 ctid  |  xmin   | xmax | name | balance
-------+---------+------+------+---------
 (0,3) | 1439622 |    0 | ada  |      80

B> SELECT ctid, xmin, xmax, * FROM account WHERE name = 'ada';

 ctid  |  xmin   |  xmax   | name | balance
-------+---------+---------+------+---------
 (0,1) | 1439617 | 1439622 | ada  |     100
```

Your transaction numbers will differ. The row exists twice. A sees its new version at `(0,3)`. B sees the old one at `(0,1)`, stamped "ended by 1439622", a transaction that has not committed as far as B's snapshot knows. After A commits, B's next statement sees `(0,3)`.

So a version is visible to a snapshot when the transaction that created it had committed by then, and the one that ended it had not. Rollback needs no undoing: the new version's creator is marked aborted, and no one ever sees it.

InnoDB reaches the same result differently. It updates the row in place and keeps what is needed to rebuild older versions in the [undo log](https://dev.mysql.com/doc/refman/8.4/en/innodb-undo-logs.html).

### Build a small one

This program is a toy MVCC store, plus the doctors. Each transaction reads the versions committed before it started. On commit, it fails if a key it wrote was changed meanwhile: **first committer wins**. With `serializable`, it also checks the keys it *read*. Save as `mvcc.py`:

```python
import itertools

class Conflict(Exception):
    pass

class Store:
    def __init__(self, data):
        self.clock = itertools.count(1)
        # key -> list of (commit time, value), oldest first
        self.versions = {k: [(0, v)] for k, v in data.items()}

    def begin(self, serializable=False):
        return Tx(self, next(self.clock), serializable)

class Tx:
    def __init__(self, store, start, serializable):
        self.store, self.start = store, start
        self.serializable = serializable
        self.reads, self.writes = set(), {}

    def read(self, key):
        self.reads.add(key)
        if key in self.writes:
            return self.writes[key]
        for committed, value in reversed(self.store.versions[key]):
            if committed < self.start:      # existed when we began
                return value

    def write(self, key, value):
        self.writes[key] = value

    def changed(self, key):
        return self.store.versions[key][-1][0] > self.start

    def commit(self):
        check = set(self.writes)
        if self.serializable:
            check |= self.reads
        if self.writes and any(self.changed(k) for k in check):
            raise Conflict
        now = next(self.store.clock)
        for key, value in self.writes.items():
            self.store.versions[key].append((now, value))

def go_off_call(tx, me):
    on_call = [d for d in ("ada", "bo") if tx.read(d)]
    if len(on_call) >= 2:          # someone else remains
        tx.write(me, False)

def run(serializable):
    store = Store({"ada": True, "bo": True})
    a, b = store.begin(serializable), store.begin(serializable)
    go_off_call(a, "ada")
    go_off_call(b, "bo")
    a.commit()
    try:
        b.commit()
    except Conflict:
        print("  bo: conflict, running the whole transaction again")
        b = store.begin(serializable)
        go_off_call(b, "bo")
        b.commit()
    now = store.begin()
    print("  on call:", [d for d in ("ada", "bo") if now.read(d)])

print("snapshot isolation")
run(serializable=False)
print("with read checks")
run(serializable=True)

store = Store({"x": 100})
old = store.begin()
for amount in (90, 80, 70):
    t = store.begin()
    t.write("x", amount)
    t.commit()
print("old snapshot reads", old.read("x"),
      "| new reads", store.begin().read("x"),
      "| versions kept", len(store.versions["x"]))
```

```text
snapshot isolation
  on call: []
with read checks
  bo: conflict, running the whole transaction again
  on call: ['bo']
old snapshot reads 100 | new reads 70 | versions kept 4
```

Look at the retry. The **whole function** ran again, read fresh values, and decided *not* to write. Re-sending only the failed write would have repeated the mistake. The toy checks single keys, so it cannot catch phantoms; real SSI also tracks what a search *would have* matched.

## The price of old versions: vacuum

The last output line is the catch. Old versions take space until no snapshot can need them. PostgreSQL removes them with **`VACUUM`**, normally run by autovacuum. A long transaction holds everything back. Make a table, open an old snapshot in A, then update every row 100 times from B (`\gexec` runs each line of a query's result as a command):

```sql
CREATE TABLE counter (id int PRIMARY KEY, n int NOT NULL)
  WITH (autovacuum_enabled = off);
INSERT INTO counter SELECT i, 0 FROM generate_series(1, 1000) i;
VACUUM ANALYZE counter;
```

```text
A> BEGIN ISOLATION LEVEL REPEATABLE READ;
A> SELECT sum(n) FROM counter;                       -- 0
B> SELECT 'UPDATE counter SET n = n + 1'
   FROM generate_series(1, 100) \gexec
B> SELECT pg_size_pretty(pg_relation_size('counter'));  -- 3576 kB
B> VACUUM (VERBOSE) counter;
   tuples: 0 removed, 101000 remain, 100000 are dead
           but not yet removable
A> COMMIT;
B> VACUUM (VERBOSE) counter;
   tuples: 100000 removed, 1000 remain, 0 are dead
           but not yet removable
```

(Only the important line of each report is shown.) The table had 40 kB before the updates. While A's snapshot lived, not one dead version could be removed, though A never touched the table again after its one read. After the vacuum the file is **still** 3,576 kB: ordinary `VACUUM` [marks space for reuse](https://www.postgresql.org/docs/18/routine-vacuuming.html) but does not usually give it back. `VACUUM FULL` rewrites the table and locks everyone out while it does.

Bloated tables mean more pages to read, so queries slow down. Vacuum also has a second duty: transaction numbers are 32 bits and must be "frozen" before they wrap around. A server that falls too far behind [stops accepting writes](https://www.postgresql.org/docs/18/routine-vacuuming.html). InnoDB has the same pressure in another place: while an old transaction is open, it [cannot discard undo history](https://dev.mysql.com/doc/refman/8.4/en/innodb-multi-versioning.html).

So: **keep transactions short**, especially ones that are idle. `idle_in_transaction_session_timeout` ends sessions that sit with a transaction open.

## Deadlocks

A **deadlock** is a circle of waiting: A holds what B wants, and B holds what A wants. Neither can move. Reset, then:

```text
A> BEGIN;
B> BEGIN;
A> UPDATE account SET balance = balance - 1 WHERE name = 'ada';
B> UPDATE account SET balance = balance - 1 WHERE name = 'bo';
A> UPDATE account SET balance = balance + 1 WHERE name = 'bo';
   (A waits for B)
B> UPDATE account SET balance = balance + 1 WHERE name = 'ada';
```

After about a second, one of them gets:

```text
ERROR:  deadlock detected
DETAIL:  Process 156 waits for ShareLock on transaction 1439605;
         blocked by process 157.
         Process 157 waits for ShareLock on transaction 1439604;
         blocked by process 156.
```

The other carries on. PostgreSQL looks for a cycle only after a session has waited [`deadlock_timeout`, one second by default](https://www.postgresql.org/docs/18/runtime-config-locks.html), because checking is costly. Which one it aborts is hard to predict. InnoDB detects deadlocks too and [tries to roll back the smaller transaction](https://dev.mysql.com/doc/refman/8.4/en/innodb-deadlock-detection.html).

The main cure is **lock ordering**: every code path takes locks in the same order, for example by account name or id. Then a circle cannot form. A transfer from Bo to Ada still locks Ada first:

```sql
SELECT name FROM account
WHERE name IN ('ada', 'bo')
ORDER BY name
FOR UPDATE;
```

Ordering cannot cover every path, such as locks taken by foreign keys and indexes, so code must still be ready to retry.

## Optimistic or pessimistic

There are two attitudes to conflict.

**Pessimistic** control assumes it will happen and locks first: `FOR UPDATE`, then work.

**Optimistic** control assumes it usually will not. Read without locking, and at write time check that nothing changed. In [REST APIs](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md) that was an `ETag` and `If-Match`, answered with `412`. In a table it is a **version column**: `UPDATE ... SET version = version + 1 WHERE id = ? AND version = ?`, and zero rows changed means someone got there first. The check and the write are one statement, so nothing can come between them.

This compares three strategies with two buyers who are forced to read before either writes. Save as `lost.py`:

```python
import sqlite3
import threading

def open_db():
    return sqlite3.connect("stock.db", isolation_level=None,
                           timeout=10)

def read_then_write(db, gate, take):
    (stock,) = db.execute("SELECT stock FROM item").fetchone()
    gate.wait()                  # both have read before either writes
    db.execute("UPDATE item SET stock = ?", (stock - take,))
    return 1

def one_statement(db, gate, take):
    gate.wait()
    db.execute("UPDATE item SET stock = stock - ? "
               "WHERE stock >= ?", (take, take))
    return 1

def with_version(db, gate, take):
    attempts = 0
    while True:
        attempts += 1
        stock, version = db.execute(
            "SELECT stock, version FROM item").fetchone()
        if attempts == 1:
            gate.wait()
        done = db.execute(
            "UPDATE item SET stock = ?, version = version + 1 "
            "WHERE version = ?", (stock - take, version)).rowcount
        if done:
            return attempts

def run(strategy):
    db = open_db()
    db.execute("DROP TABLE IF EXISTS item")
    db.execute("CREATE TABLE item (stock INTEGER, version INTEGER)")
    db.execute("INSERT INTO item VALUES (10, 1)")
    gate = threading.Barrier(2)
    tries = []

    def buyer(take):
        own = open_db()
        tries.append(strategy(own, gate, take))
        own.close()

    buyers = [threading.Thread(target=buyer, args=(n,)) for n in (3, 4)]
    for t in buyers:
        t.start()
    for t in buyers:
        t.join()
    (left,) = db.execute("SELECT stock FROM item").fetchone()
    db.close()
    print(f"{strategy.__name__:<16} stock left {left}, "
          f"attempts {sum(tries)}")

for strategy in (read_then_write, one_statement, with_version):
    run(strategy)
```

```text
read_then_write  stock left 6, attempts 2
one_statement    stock left 3, attempts 2
with_version     stock left 3, attempts 3
```

Ten items minus 3 and 4 is 3. The first strategy says 6 (on some runs it could say 7, if the other writer finishes last): one sale vanished. The second is right with no extra work. The third is right at the cost of one retry. The loop here has no limit, so real code should cap it and back off, as in [retries](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md). It also has no stock check, which real code needs inside the loop.

### Retrying serialization failures

Repeatable read, serializable and deadlocks all end the same way: an error that means "run it again". PostgreSQL gives these the codes `40001` (serialization failure) and `40P01` (deadlock). Its documentation is clear that you must retry the [**complete transaction**](https://www.postgresql.org/docs/18/mvcc-serialization-failure-handling.html), including the logic that decided what to write. Write each transaction as one function that can be called again, keep outside effects such as emails out of it, and cap the attempts.

## Worked example: the last seats

A concert has 100 seats and 500 people try in the same second. Three designs:

**Read, check, write** under read committed: many read "1 seat left" and all sell it. Wrong.

**Lock the event row** with `FOR UPDATE`, then count and insert. Correct, and every buyer queues for one row. If the transaction holds the lock for 5 ms (an example), at most 200 complete each second, so the last of 500 waits about 2.5 seconds. With a 200 ms payment call inside, at most 5 a second, and the last waits 100 seconds.

**One conditional update:**

```sql
UPDATE event SET free = free - 1 WHERE id = 7 AND free > 0;
```

One row changed means a seat is yours; zero means sold out. The row is still locked until commit, so commit right after. Add `CHECK (free >= 0)` as a second guard. Then take payment outside, with the seat marked "held" and released if unpaid in ten minutes.

If one row is still too hot, split the seats into blocks, each with its own counter, at the price of sometimes showing "sold out" for one block while another has seats.

## Trade-offs

| Approach | Good when | Costs |
|---|---|---|
| Single atomic statement | The rule fits in one row | Not always expressible |
| `FOR UPDATE` | Conflicts are common | Waiting; deadlocks |
| Version check | Conflicts are rare; user thinks for a while | Retries; wasted work |
| Serializable | Rules span several rows | Retries; you must handle them everywhere |
| Constraint | The database can state the rule | Limited to what constraints express |

Under heavy contention, optimistic control does badly: many transactions do their work and then throw it away. With little contention, locking buys safety you rarely need. Measure conflicts before choosing.

## In real systems

**PostgreSQL** defaults to read committed, MySQL to repeatable read, so the same application code can have different bugs on each. **SQLite** allows [one writer at a time](https://sqlite.org/lang_transaction.html), which avoids most of these anomalies at the cost of write concurrency.

Everything here is about **one** database. Across several machines, the question of what a reader may see returns as [consistency models](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md), and cached copies bring their own [stale-write races](https://sanoy24.github.io/system-design-academy-site/invalidation-consistency/index.md).

## Common mistakes

**Believing a transaction means no concurrency bugs.** The default level allows lost updates and write skew.

**Reading, computing in the application, then writing.** Use one statement, a lock or a version.

**Trusting a level's name.** Check what your product does.

**Using serializable and not retrying.** Then users see errors.

**Checking "does it exist?" and then inserting.** Two requests both see nothing. Use a unique constraint.

**Running a schema change without a lock timeout.**

**Long or idle transactions.** They hold locks and block cleanup.

## Exercises

### 1. Name the anomaly

(a) A report reads account balances one query at a time while a transfer runs, and counts the moved money twice. (b) Two editors save a page; only the second text remains. (c) A rule allows five members per team; two joins at once make six.

<details><summary>Solution</summary>

(a) A non-repeatable or phantom kind of read, often called *read skew*: the report saw different rows at different times. One snapshot (repeatable read) fixes it. (b) Lost update. (c) Write skew with a phantom: each counted four members, and each inserted a new row. Locking existing member rows does not stop an insert; lock the team row, or use serializable.

</details>

### 2. Will it block?

Under PostgreSQL's default, A has updated a row and not committed. What happens to B if B (a) selects the row, (b) updates it, (c) selects it `FOR UPDATE SKIP LOCKED`, (d) inserts another row?

<details><summary>Solution</summary>

(a) Returns at once with the old version. (b) Waits. (c) Returns at once without that row. (d) Proceeds, unless it conflicts with a unique value that A inserted or changed.

</details>

### 3. Fix the deadlock

A job updates rows of one table in whatever order the input file lists them. Two copies run on different files and deadlock. Give two fixes.

<details><summary>Solution</summary>

Sort each batch by id before updating, so both lock in one order. Or commit in smaller batches to shorten how long locks are held, which reduces but does not remove the risk. Either way, retry on `40P01`.

</details>

### 4. Break the toy

In `mvcc.py`, make `go_off_call` retry *without* reading again: after the conflict, just write `False` and commit. What is printed, and why?

<details><summary>Solution</summary>

In the `except` block use `b = store.begin(serializable)`, `b.write("bo", False)`, `b.commit()`. It prints `on call: []`. The new transaction read nothing, so there is nothing to check, and it repeats a decision that was made from stale facts.

</details>

### 5. Design a booking

A room cannot have two overlapping bookings. Give two correct designs in PostgreSQL.

<details><summary>Solution</summary>

One: lock the room's row with `FOR UPDATE`, search for overlaps, insert. All bookings for that room queue behind it, which is fine for one room. Two: run at serializable, search, insert, and retry on `40001`. PostgreSQL also has [*exclusion constraints*](https://www.postgresql.org/docs/18/ddl-constraints.html#DDL-CONSTRAINTS-EXCLUSION), which can state "no two ranges for the same room may overlap", the strongest choice since no code path can forget it. A plain unique constraint does not catch overlaps.

</details>

## Check your understanding

```quiz
? Under PostgreSQL's read committed, a transaction runs the same `SELECT` twice and another transaction commits a change in between. What happens?
- Both return the old value, because of the snapshot :: That is repeatable read, with one snapshot for the whole transaction.
+ The second returns the new value :: Yes. Each statement takes its own snapshot.
- The second waits for the other transaction :: Plain reads do not wait, and it has already committed.
- The second fails with a serialization error :: Reads do not raise that error at this level.
@ read committed

? Two requests each read stock 10, subtract in the program and write. Under read committed, both succeed. What is this?
- A dirty read, because each request used data that the other had not yet committed :: Both read committed data.
- A deadlock that the database resolved :: Nothing waited in a circle.
- A phantom read of the stock row :: No new matching rows appeared.
+ A lost update :: Right. The later write was computed from a value that was already out of date.
@ lost update

? Why can two doctors both go off call under snapshot isolation?
+ They write different rows, so no write conflict is seen :: Yes. Each decision rested on a row the other was changing: write skew.
- Their snapshots let each of them read the data that the other has not yet committed :: A snapshot shows only committed data.
- The second update overwrites the first :: They updated separate rows, and both changes remain.
- Row locks expire before the commit happens :: Row locks last until the transaction ends.
@ write skew

? How does PostgreSQL's serializable level mainly prevent such results?
- It puts an exclusive lock on every table that a transaction reads and holds it until commit :: It would block constantly; PostgreSQL tracks reads without blocking writers.
- It runs all transactions one after another on one thread :: They run concurrently.
+ It tracks reads and writes and aborts a transaction on a dangerous pattern :: Right. This is serializable snapshot isolation, and the program retries.
- It rejects any transaction that reads a row twice :: Reading twice is harmless.
@ serializable

? MySQL's default level is repeatable read. A program reads a balance with a plain `SELECT`, computes, and writes. Is it safe?
- Yes, since repeatable read forbids lost updates :: That holds for PostgreSQL's version, which raises an error, not for InnoDB's.
+ No: the update applies to the latest row, and no error is raised :: Yes. Use a locking read, an atomic update or a version check.
- Yes, since InnoDB locks every row that it reads :: Plain reads are snapshot reads and take no row locks.
- No: InnoDB permits dirty reads at this level :: It does not; dirty reads need read uncommitted.
@ MySQL differences

? A dead row version cannot be removed by vacuum even hours later. What is the likely cause?
% Debugging
- The table has no primary key, so the database cannot track which versions belong together :: Versions are tracked without any key.
- The update was rolled back and left its row locked :: A rolled back version is removable.
+ Some old transaction is still open and might see it :: Right. Find long or idle transactions and end them.
- Vacuum only removes rows that were deleted, not updated :: An update leaves a dead version just as a delete does.
@ vacuum

? Two transfers in opposite directions deadlock now and then. What is the best first fix?
% Scenario
+ Lock the two accounts in one fixed order in every transfer :: Yes. A circle of waits cannot form if all go the same way.
- Raise `deadlock_timeout` to a minute, so that the two transfers have time to finish :: The deadlock still happens and is only reported later.
- Switch both transactions to read uncommitted :: Writes take the same locks at every level.
- Add an index to the balance column :: It does not change the order in which rows are locked.
@ deadlocks

? A schema change waits behind a long report, and then every query on the table stalls. Why?
- The report's own lock was upgraded to an exclusive one as soon as the schema change arrived :: The report's lock stayed as it was.
+ New queries queue behind the waiting exclusive lock request :: Right. Set `lock_timeout` on the change so that it gives up.
- Vacuum started and took the table away from everyone :: Ordinary vacuum does not block reads.
- Readers always block other readers on a changed table :: Readers are compatible with each other.
@ table locks

? A user edits a profile for several minutes, then saves. Two people may edit the same one. What do you use?
% Design challenge
! Would you hold a lock while the user types?
= **Optimistic control.** Send a version number with the form. On save, `UPDATE ... SET version = version + 1 WHERE id = ? AND version = ?`; if no row changes, tell the user someone else saved, and show both. Do not hold a transaction or row lock while a person thinks: it blocks others, holds a connection and stops vacuum.
@ optimistic control
```

## Summary

- Concurrency causes **dirty**, **non-repeatable** and **phantom reads**, **lost updates** and **write skew**.
- **Level names differ between products.** PostgreSQL defaults to read committed, InnoDB to repeatable read, and the latter's writes act on the latest data.
- Fix lost updates with one atomic statement, `FOR UPDATE`, or a version check. Write skew needs a shared lock target, a constraint or **serializable**.
- **MVCC** keeps versions so readers and writers do not block. Old versions cost space until **vacuum**, which long transactions hold back.
- **Deadlocks** are circles of waiting: lock in one order, and retry. Retry the **whole** transaction.

You can now trust one database with many users at once. It is still one machine. When it stops, everything stops, and when reads outgrow it, there is nowhere else to send them. The next chapter, [database replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md), keeps copies on other machines, and meets these questions again with a network in the middle.

## Mastery checklist

```checklist
I can name the anomaly in a description of two overlapping transactions
I can say what PostgreSQL and MySQL do at their default levels
I can fix a lost update in three ways and say when each suits
I can explain why snapshot isolation allows write skew
I can explain how a reader sees an old version while a writer is changing the row
I can say why a long transaction bloats a table
I can cause a deadlock, read the error and prevent it by ordering
I reproduced the experiments with two sessions
```
