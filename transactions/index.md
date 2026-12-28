# Transactions and ACID

> What each letter of ACID promises and what it does not, how a database recovers from a crash with redo and undo, and what durability costs.

Source: https://sanoy24.github.io/system-design-academy-site/transactions/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> A transaction is committed at one moment: when its record in the log is safely on disk. A crash before that leaves nothing, a crash after it loses nothing.

Ada sends Bo 30. The program takes 30 from Ada's account, and then, before it can add 30 to Bo's, the process is killed. A deployment, a full disk, a power cut: it does not matter which. Ada has paid. Bo has received nothing. The money is not in either account, and no line of code did anything wrong.

You cannot prevent the crash. You cannot make two changes happen at the same instant. So how can a database promise that a crash at *any* moment leaves both changes made, or neither? And how can it promise that once it has said "done", the change is still there after the machine restarts?

## What you will learn

By the end of this chapter you should be able to:

- Group changes into a transaction, and use commit, rollback and savepoints.
- Say exactly what each letter of ACID promises, and what it does not.
- Explain how a database recovers after a crash, using redo, undo and checkpoints.
- Explain torn pages, and what durability costs in speed.
- Choose between waiting for the disk and not waiting, knowing what can be lost.
- Store an idempotency key and its effect together, so that a retry is safe.

You need [relational databases and SQL](https://sanoy24.github.io/system-design-academy-site/relational-sql/index.md) and [storage engines](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md): pages, the buffer pool, `fsync` and the write-ahead log.

## Start with a ledger and a pencil

A careful bookkeeper records a transfer in two lines: minus 30 here, plus 30 there. Suppose the rule of the office is that lines written today count for nothing until the bookkeeper writes "approved" under them. If the lights go out after the first line, tomorrow's reader finds no "approved", and ignores the line. If they go out after "approved", both lines are there.

The important part is that one small mark turns "not yet" into "done", for any number of lines. A database uses the same idea: a single record in a log decides the fate of all the changes before it.

The comparison leaves out the hard parts. The bookkeeper's ink stays where it is put. A database's writes wait in memory, may reach the disk in any order, and may arrive half written.

## Transactions

A **transaction** is a group of operations that the database treats as one. You start it, do your work, and end it in one of two ways:

- **`COMMIT`**: keep every change.
- **`ROLLBACK`**: discard every change.

A transfer looks like this (the table is created in a moment):

```sql
BEGIN;
UPDATE account SET balance = balance - 30 WHERE name = 'ada';
UPDATE account SET balance = balance + 30 WHERE name = 'bo';
COMMIT;
```

If you never write `BEGIN`, you are still using transactions. PostgreSQL wraps [each single statement in one](https://www.postgresql.org/docs/18/tutorial-transactions.html), and MySQL does the same while its default autocommit mode is on. So `UPDATE` of a million rows is already all or nothing. `BEGIN` is for making **several** statements share one fate.

### When a statement fails

Start a PostgreSQL server as in [the previous chapter](https://sanoy24.github.io/system-design-academy-site/query-optimization/index.md) (`docker run --name sql-lab -e POSTGRES_PASSWORD=learn -d postgres:18`), open `docker exec -it sql-lab psql -U postgres`, and type:

```sql
CREATE TABLE account (name text PRIMARY KEY,
                      balance int NOT NULL CHECK (balance >= 0));
INSERT INTO account VALUES ('ada', 100), ('bo', 50);

BEGIN;
UPDATE account SET balance = balance + 500 WHERE name = 'bo';
UPDATE account SET balance = balance - 500 WHERE name = 'ada';
SELECT * FROM account;
COMMIT;
SELECT * FROM account ORDER BY name;
```

Bo is credited first. Then taking 500 from Ada breaks the rule that no balance goes below zero:

```text
ERROR:  new row for relation "account" violates check constraint
        "account_balance_check"
DETAIL:  Failing row contains (ada, -400).
ERROR:  current transaction is aborted, commands ignored until end
        of transaction block
ROLLBACK
 name | balance
------+---------
 ada  |     100
 bo   |      50
```

(Error lines are wrapped here.) After one error PostgreSQL marks the whole transaction **aborted**. It refuses further commands, and `COMMIT` answers `ROLLBACK`. Bo's 500 is gone, as it should be.

**MySQL behaves differently**, and this matters when you move between them. In InnoDB, its default storage engine, a duplicate-key error [rolls back only the failing statement](https://dev.mysql.com/doc/refman/8.4/en/innodb-error-handling.html). The transaction stays open, and a `COMMIT` keeps the earlier changes. A lock wait timeout also undoes only the statement, unless the server is configured otherwise; a deadlock undoes the whole transaction. In MySQL, your code must decide to `ROLLBACK`. Ignoring an error there can commit half a transfer.

### Savepoints

A **savepoint** is a marker inside a transaction that you can roll back to without losing what came before.

```sql
BEGIN;
UPDATE account SET balance = balance - 10 WHERE name = 'ada';
SAVEPOINT bonus;
INSERT INTO account VALUES ('bo', 1);
ROLLBACK TO SAVEPOINT bonus;
UPDATE account SET balance = balance + 10 WHERE name = 'bo';
COMMIT;
SELECT * FROM account ORDER BY name;
```

The insert fails because Bo exists. Rolling back to the savepoint clears the error, and the transaction continues. The result is Ada 90, Bo 60. Database libraries often build "nested transactions" from savepoints. They are not independent: if the outer transaction rolls back, everything inside goes with it.

### Changing the schema

In PostgreSQL, most statements that change tables can be rolled back too:

```sql
BEGIN;
DROP TABLE account;
ROLLBACK;
SELECT count(*) FROM account;
```

The count is 2. The table survived. In MySQL, statements such as `CREATE TABLE`, `ALTER TABLE` and `DROP TABLE` [commit the open transaction first](https://dev.mysql.com/doc/refman/8.4/en/implicit-commit.html), so they cannot be undone this way, and neither can the changes made just before them.

## ACID

**ACID** names four properties that a transaction is meant to have.

### Atomicity: all or nothing

**Atomicity** means that either every change in a transaction happens, or none does, whatever goes wrong: an error, a killed program, a lost connection, a power cut. It is about failure, not about timing. It does *not* by itself say what other people see while you are halfway.

### Consistency: rules stay true

**Consistency** means a transaction takes the database from one valid state to another. "Valid" means the rules you declared: primary and foreign keys, `NOT NULL`, `UNIQUE`, `CHECK`. The database enforces those and nothing more. "The two sides of a transfer must be equal" is true only if your code makes it true. This letter is as much your job as the database's.

It is also a different "consistency" from the one in [consistency models](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md), which is about what copies of data show on different machines.

### Isolation: others do not get in the way

**Isolation** is about transactions that run at the same time. The ideal is that the result is as if they had run one after another. Databases usually give less than the ideal by default, for speed, and the gap causes real bugs. That is the whole of [the next chapter](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md).

### Durability: committed means kept

**Durability** means that once `COMMIT` has returned success, the change survives a crash. It is a promise about particular failures. One machine's disk cannot survive that machine burning. Surviving that needs copies elsewhere ([replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md)) and [backups](https://sanoy24.github.io/system-design-academy-site/disaster-recovery/index.md), and backups are also the only cure for a committed mistake, such as a `DELETE` with no `WHERE`.

| Property | Protects against | Mainly provided by |
|---|---|---|
| Atomicity | Half-done work | Log, undo or old row versions |
| Consistency | Broken rules | Constraints, and your code |
| Isolation | Interference | Locks and row versions |
| Durability | Loss after "done" | Log flushed to disk, replicas |

## Build it: crash in the middle

This program makes a real process die between the two halves of a transfer. SQLite comes with Python, so there is nothing to install. Save as `transfer.py`:

```python
import os
import sqlite3
import subprocess
import sys

def open_db():
    # isolation_level=None: nothing begins unless we say BEGIN
    return sqlite3.connect("bank.db", isolation_level=None)

def transfer(use_transaction):
    db = open_db()
    if use_transaction:
        db.execute("BEGIN")
    db.execute("UPDATE account SET balance = balance - 30 "
               "WHERE name = 'ada'")
    os._exit(1)        # the process dies here, mid-transfer
    db.execute("UPDATE account SET balance = balance + 30 "
               "WHERE name = 'bo'")
    db.execute("COMMIT")

if len(sys.argv) > 1:
    transfer(sys.argv[1] == "with")

for mode in ("without", "with"):
    db = open_db()
    db.execute("DROP TABLE IF EXISTS account")
    db.execute("CREATE TABLE account "
               "(name TEXT PRIMARY KEY, balance INTEGER)")
    db.execute("INSERT INTO account VALUES ('ada', 100), ('bo', 50)")
    db.close()
    subprocess.run([sys.executable, __file__, mode])
    db = open_db()
    rows = db.execute("SELECT * FROM account ORDER BY name").fetchall()
    db.close()
    total = sum(balance for _, balance in rows)
    print(f"{mode:<8} a transaction: {rows}  total {total}")
```

```text
without  a transaction: [('ada', 70), ('bo', 50)]  total 120
with     a transaction: [('ada', 100), ('bo', 50)]  total 150
```

`os._exit` ends the process at once: no cleanup, no `finally`, no chance to roll back. Without a transaction, the first update had already committed by itself, and 30 vanished. With one, nobody ever wrote the commit, so the next program to open the file sees the old balances.

Who did the undoing? Not the program that died. That is the key to what follows: **rollback after a crash is done by whoever opens the data next.**

## How a commit works

You know the [write-ahead log](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md): before a changed page is written to the data files, a description of the change is appended to the log and, at the right moment, forced to disk. Transactions add one thing: a **commit record**.

```mermaid
flowchart TB
  A["Change pages<br/>in the buffer pool"] --> B["Append change records<br/>to the log"]
  B --> C["Append the<br/>commit record"]
  C --> D["fsync the log"]
  D --> E["Reply: committed"]
  E --> F["Later: write changed pages<br/>to the data files"]
```

1. The transaction changes pages in memory only.
2. Each change is described in the log.
3. At `COMMIT`, a commit record is added.
4. The log is flushed to disk with `fsync`. **This is the moment of commit.** Before it, a crash forgets the transaction. After it, the transaction will survive.
5. Only now does the client get its answer.
6. The changed pages are written out whenever convenient, perhaps minutes later.

The data files may therefore be far behind the log. That is deliberate. Appending to one log and flushing once is much cheaper than writing many pages scattered across the disk at every commit.

One case remains unclear, and no database can remove it: the commit succeeds and the reply is lost. The client sees a broken connection and [cannot know](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md) whether the transfer happened. We return to that below.

## Redo, undo and recovery

At the moment of a crash, the data files are a mixture. Two things may be wrong with them:

- **Missing changes** of committed transactions, whose pages were still in memory. These must be applied again: **redo**.
- **Present changes** of unfinished transactions, whose pages happened to be written early, for example because the buffer pool needed the space. These must be taken back: **undo**.

**Recovery** is the work a database does at start-up to put this right, using the log.

The two big open-source servers solve the second problem differently.

**InnoDB** keeps an **undo log**: for each change, [how to reverse it](https://dev.mysql.com/doc/refman/8.4/en/innodb-undo-logs.html). At start-up it [replays the redo log, then rolls back](https://dev.mysql.com/doc/refman/8.4/en/innodb-recovery.html) the transactions that never committed. A very large unfinished transaction takes a long time to undo; the manual says rollback can take several times as long as the transaction had been running.

**PostgreSQL** has no undo log. An update does not overwrite a row: it writes a **new version** and leaves the old one. Each version records which transaction made it, and a small separate record says whether that transaction committed. Recovery replays the log, and unfinished transactions count as aborted. Their versions are simply never shown. Rollback is almost instant, and the dead versions have to be cleaned up later. [MVCC](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md) is the full story.

### Checkpoints

If recovery had to replay the log from the day the database was created, a restart could take weeks. A **checkpoint** is a point at which every page changed so far has been [written to the data files](https://www.postgresql.org/docs/18/wal-configuration.html). Recovery only has to start from the last one, and older log can be reused or archived.

PostgreSQL starts a checkpoint every 5 minutes or when about 1 GB of log has built up, whichever comes first, by default. More frequent checkpoints mean faster recovery and more writing during normal work.

### Torn pages

A database page in PostgreSQL is 8 KB. A storage device writes in smaller units, often 512 bytes or 4 KB. If power fails during a page write, some pieces may be new and others old. This is a **torn page**, and the log's description "add this row at slot 7" cannot repair a page that is garbage.

- PostgreSQL writes a [full image of each page into the log](https://www.postgresql.org/docs/18/wal-reliability.html) the first time it changes after a checkpoint (`full_page_writes`, on by default). Recovery restores the whole page from the log, then applies later changes.
- InnoDB first writes pages to a [doublewrite buffer](https://dev.mysql.com/doc/refman/8.4/en/innodb-doublewrite-buffer.html), a separate area, and only then to their real place. A torn page has a good copy to restore from.

Both pay extra writing to be safe. It also explains a surprise: right after a checkpoint, PostgreSQL's log grows faster.

## Watch a real recovery

With the `sql-lab` server from before, open a **first terminal** with `docker exec -it sql-lab psql -U postgres`. Prepare a table, slow down a background writer (this will matter in a moment), commit one row, then start a transaction and leave it open:

```sql
CREATE TABLE ledger (note text);
ALTER SYSTEM SET wal_writer_delay = '10s';
SELECT pg_reload_conf();
INSERT INTO ledger VALUES ('A: committed');
BEGIN;
INSERT INTO ledger VALUES ('B: never committed');
```

In a **second terminal**, save these two statements as `async.sql`. They commit a third row without waiting for the disk:

```sql
SET synchronous_commit = off;
INSERT INTO ledger VALUES ('C: committed, async');
```

Copy the file in. Then paste the last two lines together, so that the server is killed immediately after the commit:

```bash
docker cp async.sql sql-lab:/
docker exec sql-lab psql -U postgres -f async.sql
docker kill sql-lab
```

The client is told `INSERT 0 1`: the insert is committed. Now restart and look:

```bash
docker start sql-lab
docker exec sql-lab psql -U postgres -c "SELECT * FROM ledger"
docker logs --tail 12 sql-lab
```

```text
     note
--------------
 A: committed
(1 row)
```

The log of one run, with timestamps and some lines removed:

```text
LOG:  database system was not properly shut down;
      automatic recovery in progress
LOG:  redo starts at 0/16D81050
LOG:  invalid record length at 0/16D81220:
      expected at least 24, got 0
LOG:  redo done at 0/16D811F8 system usage: ...
LOG:  checkpoint starting: end-of-recovery immediate wait
LOG:  database system is ready to accept connections
```

Your positions will differ. Read the three rows:

- **A** is there. It was flushed at commit.
- **B** is not. It never committed, so recovery counts it as aborted.
- **C** is not either, **although the client was told it was committed.** Its log records were still in the server's memory when the processes died.

The line "invalid record length" looks alarming and is normal here: it is how recovery finds the end of the log. Occasionally the background writer happens to flush between your commit and the kill, and C survives. Put the setting back with `ALTER SYSTEM RESET wal_writer_delay` and `SELECT pg_reload_conf()`.

Be clear about what you tested. `docker kill` ends the database's processes, but the operating system underneath stays alive, along with its file cache. This shows recovery from a **process** crash. It cannot show what a power cut would do, or whether your disk really writes what it says. Some drives acknowledge writes that are still in a [volatile cache](https://www.postgresql.org/docs/18/wal-reliability.html), and then no database setting helps.

## What durability costs

An `fsync` is slow compared with work in memory, and every commit waits for one.

### Group commit

If twenty transactions are ready to commit while one flush is in progress, one following `fsync` can make all twenty durable. This is **group commit**. PostgreSQL does it [without being asked](https://www.postgresql.org/docs/18/wal-configuration.html): sessions that arrive during a flush share the next one.

`pgbench`, which ships with PostgreSQL, can show it. Each client inserts one row per transaction:

Open a shell inside the container with `docker exec -it sql-lab bash`, and run there:

```bash
psql -U postgres -c "CREATE TABLE hit (id bigserial PRIMARY KEY)"
echo 'INSERT INTO hit DEFAULT VALUES;' > /tmp/hit.sql
pgbench -U postgres -n -f /tmp/hit.sql -c 1 -T 6 postgres
pgbench -U postgres -n -f /tmp/hit.sql -c 16 -j 4 -T 6 postgres

export PGOPTIONS="-c synchronous_commit=off"
pgbench -U postgres -n -f /tmp/hit.sql -c 1 -T 6 postgres
pgbench -U postgres -n -f /tmp/hit.sql -c 16 -j 4 -T 6 postgres
```

Three runs on one laptop, in commits per second, rounded:

| Clients | Wait for the flush | Do not wait |
|---|---|---|
| 1 | 700 to 1,000 | 5,800 to 7,000 |
| 16 | 7,000 to 7,800 | 59,000 to 75,000 |

Your numbers will differ, possibly a lot, since they depend mostly on how fast your storage flushes. The shape is the point. One client is limited to one flush per commit, 1 to 1.4 ms each. Sixteen clients did not get sixteen times more disk; they shared flushes and did roughly ten times the work.

### Asynchronous commit

With **asynchronous commit** (`synchronous_commit = off`), the server replies before the log is flushed. A background process flushes shortly afterwards, and the documented worst case for loss is [three times `wal_writer_delay`](https://www.postgresql.org/docs/18/wal-async-commit.html), which is 0.6 s at the default 200 ms.

The same page is precise about the risk: recent transactions can be **lost**, but the database is not **corrupted**, because recovery still replays a consistent log up to some point. The setting can be chosen per transaction. Page views and debug events can use it; payments cannot.

Do not confuse it with `fsync = off`, which removes the ordering guarantees altogether. After a power or operating system crash the database may be damaged beyond repair.

MySQL has the same choice in `innodb_flush_log_at_trx_commit`. The default, 1, [flushes at each commit](https://dev.mysql.com/doc/refman/8.4/en/innodb-parameters.html#sysvar_innodb_flush_log_at_trx_commit); 0 and 2 flush about once a second and can lose that much. SQLite has [`PRAGMA synchronous`](https://sqlite.org/pragma.html#pragma_synchronous): in its WAL mode, `NORMAL` stays consistent but may lose recent commits on power loss, and `FULL` does not.

## The idempotency key, done properly

[Connections and timeouts](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md) left a promise. A client that hears nothing retries with the same **idempotency key**, and the server must store the key **together with** the effect. "Together" means one transaction. This program kills the server at the two worst moments, then fires eight copies of a request at once. Save as `pay_once.py`:

```python
import os
import sqlite3
import subprocess
import sys
import threading

def open_db():
    return sqlite3.connect("shop.db", isolation_level=None,
                           timeout=10)

def pay(key, amount, crash=None):
    db = open_db()
    try:
        db.execute("BEGIN IMMEDIATE")        # take the write lock now
        row = db.execute("SELECT amount, reply FROM idem "
                         "WHERE key = ?", (key,)).fetchone()
        if row:
            db.execute("ROLLBACK")
            if row[0] != amount:
                return "422 key reused with another amount"
            return row[1] + " (saved reply)"
        cur = db.execute("INSERT INTO payment (amount) VALUES (?)",
                         (amount,))
        if crash == "before commit":
            os._exit(1)
        reply = f"201 payment {cur.lastrowid} of {amount}"
        db.execute("INSERT INTO idem VALUES (?, ?, ?)",
                   (key, amount, reply))
        db.execute("COMMIT")
        if crash == "after commit":
            os._exit(1)
        return reply
    finally:
        db.close()

def count():
    db = open_db()
    n = db.execute("SELECT COUNT(*) FROM payment").fetchone()[0]
    db.close()
    return n

if len(sys.argv) > 1:                        # the doomed child
    pay(sys.argv[1], 20, crash=sys.argv[2])

if os.path.exists("shop.db"):
    os.remove("shop.db")
db = open_db()
db.execute("CREATE TABLE payment "
           "(id INTEGER PRIMARY KEY, amount INTEGER NOT NULL)")
db.execute("CREATE TABLE idem (key TEXT PRIMARY KEY, "
           "amount INTEGER NOT NULL, reply TEXT NOT NULL)")
db.close()

for key, moment in (("k1", "before commit"), ("k2", "after commit")):
    print(f"{key}: server dies {moment}")
    subprocess.run([sys.executable, __file__, key, moment])
    print(f"  payments after the crash: {count()}")
    print(f"  retry: {pay(key, 20)}")
    print(f"  payments after the retry: {count()}")

print("k3: eight copies of one request at once")
replies = []
threads = [threading.Thread(
    target=lambda: replies.append(pay("k3", 20))) for _ in range(8)]
for t in threads:
    t.start()
for t in threads:
    t.join()
for reply in sorted(set(replies)):
    print(f"  {replies.count(reply)} x {reply}")
print(f"  payments in total: {count()}")
print("k3 again, other amount:", pay("k3", 99))
```

```text
k1: server dies before commit
  payments after the crash: 0
  retry: 201 payment 1 of 20
  payments after the retry: 1
k2: server dies after commit
  payments after the crash: 2
  retry: 201 payment 2 of 20 (saved reply)
  payments after the retry: 2
k3: eight copies of one request at once
  1 x 201 payment 3 of 20
  7 x 201 payment 3 of 20 (saved reply)
  payments in total: 3
k3 again, other amount: 422 key reused with another amount
```

- **Dies before commit:** neither payment nor key exists. The retry does the work, once.
- **Dies after commit:** both exist (the count is 2 because it includes the payment for `k1`). The retry finds the key and returns the saved reply. This is the lost-reply case.
- **Eight at once:** `BEGIN IMMEDIATE` makes SQLite give one writer at a time the right to write, so each check happens after the previous commit. One does the work and seven see it.

No ordering of two separate writes can do this. Payment first, then key: a crash between them pays twice on retry. Key first: a crash between them means the retry believes in a payment that never happened.

On a server database, do not check first and insert later. Let the unique constraint on `key` decide (this is the pattern for a table `idem`, not a complete program):

```sql
BEGIN;
INSERT INTO idem (key) VALUES ('k1') ON CONFLICT (key) DO NOTHING;
-- one row inserted: do the work, save the reply in the same row
-- no row inserted: read the saved reply
COMMIT;
```

If another transaction has inserted `k1` and not yet committed, PostgreSQL makes this insert **wait** for it. In a test where the first transaction stayed open for 5 seconds, a second session started 1 second later was held for about 3.9 seconds, then inserted nothing and read the reply.

### Where a transaction cannot reach

A transaction covers one database. It cannot take back an email, a call to a payment provider or a message to another service. If the call succeeds and the `COMMIT` fails, the world and your data disagree.

So do not make outside calls inside a transaction. It also holds locks and a connection for as long as the other side takes. Record the intention and commit, make the call with its own idempotency key, then record the result in a second transaction, and have something that checks on intentions left pending. [Outbox and sagas](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md) builds this properly. Transactions that span several databases are a harder subject, in [atomic commit](https://sanoy24.github.io/system-design-academy-site/atomic-commit/index.md).

## Worked example: placing an order

An order must: check stock, reduce it, insert the order and its lines, charge a card, and send a confirmation email. What belongs in the transaction?

**Inside:** reduce stock, insert the order and lines, record "payment pending" and "email to send". These are all rows in one database, and they must agree. The stock change should also be the check: `UPDATE item SET stock = stock - 1 WHERE id = 7 AND stock >= 1`, then see whether one row changed.

**Outside:** the card charge and the email.

**Now price the alternative.** Suppose the database work takes 5 ms and the card provider 800 ms (example figures). With the charge inside, each order holds a connection for 805 ms. By [Little's law](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md), 50 orders a second need 50 × 0.805 ≈ 40 connections, against 50 × 0.005 = 0.25 without it. And everyone buying the same item waits in line for its stock row for 805 ms each, so that item can sell at most about 1.2 times a second.

**And the failures.** Crash before the first commit: nothing happened. Crash after it, before the charge: a pending order that a background job retries. Crash after the charge, before recording it: the job repeats the call with the same key, and the provider returns the first result.

## Trade-offs

| Choice | Gains | Costs |
|---|---|---|
| One large transaction | All or nothing | Holds locks longer; slow rollback |
| Many small ones | Little blocking | You must handle half-done work |
| Flush at commit | Nothing lost on crash | Slower commits |
| Asynchronous commit | Much faster | Last moments can be lost |
| Frequent checkpoints | Quick recovery | More writing |

Some work needs no explicit transaction: a single statement already has one. And a bulk load of ten million rows is often better in batches of a few thousand, each committed, as long as a half-finished load can be resumed.

## In real systems

**PostgreSQL** and **MySQL/InnoDB** both flush their log at each commit by default. The differences you have seen are in failed statements, schema changes and how unfinished work is removed.

**SQLite** gives the same four properties [inside one file](https://sqlite.org/transactional.html), with one writer at a time.

**Many key-value and document stores** offer atomic changes to one item, and weaker or costlier transactions across several. Check what yours promises before assuming; [choosing a database](https://sanoy24.github.io/system-design-academy-site/choosing-a-database/index.md) returns to this.

## Common mistakes

**Assuming several statements are atomic.** Without `BEGIN`, each one commits alone.

**Ignoring an error and committing.** In MySQL, earlier changes are kept.

**Calling another service inside a transaction.** Slow, and not undone by rollback.

**Treating a failed `COMMIT` call as "not committed".** If the connection broke, you do not know.

**Leaving a transaction open.** A forgotten `BEGIN` holds locks and, in PostgreSQL, stops cleanup of old row versions.

**Believing durability means safe.** It does not protect against a wrong `UPDATE`, a lost machine or a lost data centre.

**Turning off `fsync` for speed.** Use asynchronous commit for data you can afford to lose.

## Exercises

### 1. What survives?

A server uses synchronous commit. T1 committed. T2 had changed rows and its changed pages were already in the data files, but it had not committed. T3 committed, but none of its pages had been written. The process crashes. What does recovery do for each?

<details><summary>Solution</summary>

T1: kept; any of its pages not yet written are redone from the log. T2: must not be visible. InnoDB undoes it with the undo log; PostgreSQL treats it as aborted and never shows its row versions. T3: redone from the log, since its commit record was flushed.

</details>

### 2. Count the flushes

A job inserts 10,000 rows, one transaction each. A flush takes 2 ms (an example). How long is spent flushing? What if it commits every 500 rows?

<details><summary>Solution</summary>

10,000 × 2 ms = **20 seconds**. With 20 commits: 20 × 2 ms = **40 ms**. The price: a failure now loses up to 500 rows of progress, and the job must know where to resume.

</details>

### 3. Break the program

In `pay_once.py`, commit right after inserting the payment, and then insert the key in a second transaction. Predict the output for `k1` with a crash placed between the two commits.

<details><summary>Solution</summary>

The payment is saved and the key is not. After the crash there is 1 payment. The retry finds no key and pays again: 2 payments for one intention. This is why they share a transaction.

</details>

### 4. Which setting?

Choose synchronous or asynchronous commit, with a reason: (a) a bank transfer; (b) recording which page a user last read; (c) a queue of emails to send; (d) 50,000 sensor readings a second, where a gap of a second is acceptable.

<details><summary>Solution</summary>

(a) Synchronous. Money. (b) Asynchronous is fine; losing a moment costs nothing. (c) Synchronous: if a row is lost, that email is never sent and nobody knows. (d) Asynchronous, or batch many readings into one transaction, which keeps durability and shares the flush. Batching is usually the first thing to try.

</details>

### 5. The import that would not end

A MySQL server is restarted during a transaction that had been deleting rows for two hours. After restart, some statements keep waiting. Why?

<details><summary>Solution</summary>

The transaction never committed, so InnoDB is rolling it back, and undoing can take longer than doing. The rollback runs in the background while new connections are accepted, but rows it has not yet restored are still locked. Restarting again does not help, because the rollback still has to be done. Delete large sets in committed batches.

</details>

## Check your understanding

```quiz
? A program runs two `UPDATE` statements without `BEGIN` and crashes between them. What is in the database?
- Neither change, because the connection closed early :: Each statement had already committed by itself.
- Both changes, because the server finishes what was sent :: The second statement was never sent.
+ The first change only :: Yes. In autocommit mode each statement is its own transaction.
- A torn page that recovery will remove :: A crashed client does not tear the server's pages.
@ transactions

? In a PostgreSQL transaction, the second statement fails. The program ignores it and sends `COMMIT`. What happens?
+ The whole transaction is rolled back :: Right. The transaction is aborted after an error, so `COMMIT` answers `ROLLBACK`.
- The first statement's change is committed :: That is what MySQL can do after some errors, not PostgreSQL.
- The server waits for the statement to be sent again :: It does not wait for repairs. It refuses commands until the block ends.
- The connection is closed by the server :: The session stays open and can start a new transaction.
@ errors

? Which of these is a consistency rule that the database will not enforce by itself?
- Every order line must refer to an order that really exists in the orders table :: A foreign key enforces this.
- Two users cannot have the same email :: A unique constraint enforces this.
- A quantity must be greater than zero :: A check constraint enforces this.
+ Money taken from one account must be added to another :: Yes. Nothing declared this rule, so only the code of the transaction keeps it.
@ ACID

? At what moment is a transaction durably committed, with synchronous commit on one server?
- When every page it changed has been written out to its place in the data files :: Those may be written much later.
+ When the log, including the commit record, is flushed to disk :: Right. Recovery can then redo everything.
- When the application sends `COMMIT` :: The server has not done anything yet, and may crash first.
- At the next checkpoint :: A checkpoint limits recovery time; commit does not wait for it.
@ commit

? Why does PostgreSQL write a whole page image to the log after a checkpoint?
- To make later queries read the page from the log :: Queries read the buffer pool and data files.
- So that a transaction can be rolled back without the database keeping old row versions :: Rollback relies on the row versions.
+ So that a half-written page can be restored during recovery :: Yes. A torn page cannot be repaired by small change records.
- So that the checkpoint can skip writing the page :: The page is still written to the data file.
@ torn pages

? With `synchronous_commit = off`, the server crashes. What can happen?
- The database files are left corrupted, and the whole server must be restored from a backup :: That risk belongs to `fsync = off`.
- Nothing is lost, since the log is in memory and replayed :: Memory does not survive the crash of the server processes.
+ The most recent commits are lost, and the data stays consistent :: Right. Recovery replays the log up to where it was flushed.
- Old committed data is rolled back to the last checkpoint :: Flushed log is replayed, so older commits are safe.
@ durability

? A client sends `COMMIT` and the connection drops before the answer. What should it assume?
% Scenario
- The server rolled the transaction back when the line dropped, so simply run it again :: The commit may have succeeded just before the drop.
- The transaction was committed, so carry on :: The server may never have received the request.
+ Nothing: the outcome is unknown, so check or retry idempotently :: Yes. Look for the effect, or retry with an idempotency key.
- The server is rolling it back now :: The client has no way to see that.
@ unknown outcome

? An import of 1,000 rows takes 3 s with one transaction per row, and the disk is busy flushing. What is the best change that keeps durability?
% Debugging
- Turn off `fsync` for the whole server :: It risks corrupting everything on a power failure.
- Add an index to the table :: An index adds work to each insert.
+ Put many rows in each transaction :: Right. Far fewer commits means far fewer flushes.
- Take a checkpoint before each row :: That adds a great deal of writing.
@ group commit

? Design a "redeem this voucher once" operation that stays correct if the process crashes or the request is sent twice at once. What goes in the transaction?
% Design challenge
! Let one statement both check and claim.
= In one transaction: **claim the voucher with a conditional update** (`SET used = true WHERE code = ? AND used = false`) and check that one row changed; then **add the credit** in the same transaction, and store the idempotency key with its reply under a unique constraint. A crash before commit leaves the voucher unused. A second simultaneous request waits for the first, then finds it claimed. Nothing that cannot be rolled back, such as an email, is sent inside.
@ transaction design
```

## Summary

- A **transaction** groups changes: **commit** keeps all, **rollback** discards all. A **savepoint** undoes part.
- **Atomicity** handles failure, **consistency** is the declared rules plus your code, **isolation** handles concurrency, **durability** keeps what was committed.
- A commit is durable when its **commit record is flushed** in the write-ahead log. Data pages follow later.
- **Recovery** redoes committed work and removes unfinished work, starting from the last **checkpoint**. Full-page images or a doublewrite buffer deal with **torn pages**.
- **Group commit** shares flushes. **Asynchronous commit** trades the last moments for speed.
- Store an **idempotency key and its effect in one transaction**. A transaction cannot reach outside its database.

This chapter assumed that transactions, in effect, take turns. They do not. Hundreds run at once, reading and changing the same rows, and two correct transactions can combine into a wrong result. [Isolation levels, locking and MVCC](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md) is about what they can see of each other, and how to stop them spoiling each other's work.

## Mastery checklist

```checklist
I can use BEGIN, COMMIT, ROLLBACK and SAVEPOINT, and say what an error does in PostgreSQL and MySQL
I can explain each letter of ACID, including what it does not promise
I can walk through what happens between COMMIT and the reply
I can explain redo, undo and why checkpoints exist
I can explain a torn page and one way to survive it
I can say what asynchronous commit can lose, and why that is not corruption
I can put an idempotency key and its effect in one transaction and defend it against crashes
I crashed a database and read its recovery log
```
