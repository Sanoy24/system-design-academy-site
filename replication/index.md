# Database Replication

> How a primary ships its log to read replicas, how to measure replication lag, and how to carry out a failover without split brain.

Source: https://sanoy24.github.io/system-design-academy-site/replication/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> Wait for the copy, and every write is slower. Do not wait, and a failover can lose writes you have confirmed.

Your database runs on one machine. It is well indexed and its transactions are correct. At three in the morning the machine's power supply fails. Every page of your service now fails too, and the newest copy of the data is last night's backup.

A second machine with the same data would fix that. It would also give reads somewhere else to go. But "the same data" is the difficult part, because the data changes many times a second and the two machines can only talk over a network. When the second machine is a little behind, what do users see? And when the first one dies, how do you know what the second one missed?

## What you will learn

By the end of this chapter you should be able to:

- Explain how a primary ships its write-ahead log to replicas, and compare that with logical and statement-based replication.
- Set up a PostgreSQL replica, watch it catch up, and say what a replication slot protects and what it risks.
- Measure replication lag, and recognise the errors users see because of it.
- Choose between synchronous, asynchronous and quorum commit, and state what each `synchronous_commit` level promises.
- Carry out a failover, and deal with lost writes, split brain and fencing.
- Say why a replica is not a backup.

You need [transactions](https://sanoy24.github.io/system-design-academy-site/transactions/index.md), [the write-ahead log](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md#the-write-ahead-log), [reliability](https://sanoy24.github.io/system-design-academy-site/reliability-basics/index.md) and [network basics](https://sanoy24.github.io/system-design-academy-site/network-basics/index.md).

## Start with a branch office

A company keeps its accounts in one ledger at head office. It wants a second copy in another town, in case of fire. Copying the whole ledger every night is slow and leaves a day's gap. So the clerk at head office also writes each change on a numbered slip, "slip 4,812: Amina's balance becomes 70", and sends the slips by courier. The clerk at the branch applies them in order. If the courier is held up, the branch ledger is correct but old. If slips 4,813 to 4,815 are lost, the branch clerk notices the gap in the numbers and asks for them again.

Database replication works much like this. The comparison is weak in one place: a clerk can ring head office and hear that it burned down. A machine that gets no answer cannot tell a dead primary from a broken telephone line.

## Why keep copies

A **replica** is a second server that holds a copy of the database and keeps it up to date. The reason for adding one decides the design:

- **Availability.** When one machine stops, another can take over in seconds. Restoring a backup can take hours.
- **Durability.** A commit that is on two machines survives the loss of one disk.
- **Read capacity.** Queries that only read can be spread over several copies.
- **Distance.** A copy near the users answers their reads faster, and heavy reports can run on a copy that users never touch.

## Primary and replica

The usual arrangement has one **primary**, the only server that accepts changes, and one or more replicas that follow it. Older texts say *master* and *slave*; PostgreSQL's documentation also says **standby** for a replica.

```mermaid
flowchart TB
  A["Application"] -->|writes| P[("Primary")]
  P -->|log records| R1[("Replica 1")]
  P -->|log records| R2[("Replica 2")]
  A -->|reads| R1
  A -->|reads| R2
```

1. Every write goes to the primary, so there is one place that decides the order of changes and checks the constraints.
2. The primary records each change in its log and sends the log records to each replica.
3. Each replica applies them in the same order, so it passes through the same states as the primary, a little later.
4. Reads may go to replicas. They may also go to the primary, which is the only copy that is never behind.

One writer is what keeps this simple. Two transactions that both want the last seat meet on the same server, where [locks and isolation levels](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md) work as before.

## How changes travel

### Shipping the write-ahead log

In [storage engines](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md#the-write-ahead-log) you saw that a database writes every change to the **write-ahead log** (WAL) before it touches the data files, and that after a crash it replays the log. A replica is a server that replays the log **all the time**, using records that arrive from another machine. That is the whole idea, and it is why [PostgreSQL's streaming replication](https://www.postgresql.org/docs/18/warm-standby.html#STREAMING-REPLICATION) needs so little extra machinery.

Each place in the log has a number, the **log sequence number** (LSN), printed like `0/3022800`. A replica's state can be described completely by one LSN: everything up to here has been applied. That single number is how a replica asks for what it is missing, and how you measure how far behind it is.

On the primary, a process called the **WAL sender** streams new records to the replica's **WAL receiver**, which writes them to the replica's own disk. A third process **replays** them into the data pages. A record shows up in queries only after that last stage.

### Three things you could send

**Physical replication** sends the log records themselves, which say which bytes of which page changed. Here is what one small `UPDATE` really put in the log, shown with the `pg_waldump` tool:

```text
rmgr: Heap        len (rec/tot):     74/    74, tx:        768,
  lsn: 0/03072928, prev 0/030728F0, desc: HOT_UPDATE old_xmax: 768,
  old_off: 2, ... new_off: 4, blkref #0: rel 1663/5/16385 blk 0
rmgr: Transaction len (rec/tot):     46/    46, tx:        768,
  lsn: 0/03072978, prev 0/03072928, desc: COMMIT 2026-12-25 ...
```

(Lines wrapped and shortened.) It says: in block 0 of file 16385, the row in slot 2 has a new version in slot 4, and then transaction 768 committed. There is no table name and no SQL, so a replica becomes a byte-for-byte copy. That is also why both servers must run the same major version, and why you cannot copy just one table this way, or add your own index on the replica.

**Logical replication** sends the changed rows. The log is decoded into "this row in this table now has these values". This ran `UPDATE account SET balance = balance + (random() * 10)::int`, and this is what a decoding slot reported:

```text
BEGIN 769
table public.account: UPDATE: id[integer]:1 balance[integer]:76
table public.account: UPDATE: id[integer]:2 balance[integer]:59
COMMIT 769
```

The `random()` is gone. What travels is the result, so the receiver cannot compute something different. Because the message speaks of tables and rows, the receiver may be a different major version, hold only some tables, or have extra indexes. PostgreSQL identifies the rows by their [replica identity, usually the primary key](https://www.postgresql.org/docs/18/logical-replication.html). It has [limits](https://www.postgresql.org/docs/18/logical-replication-restrictions.html): schema changes are not replicated, and neither is the current value of a sequence, so after a switch new IDs can collide with old ones unless you set the sequences forward.

**Statement-based replication** sends the SQL text and runs it again on the replica. It is compact, but anything that can give a different result the second time breaks the copy, such as random numbers, or a `LIMIT` without a complete `ORDER BY`. MariaDB, for example, [offers statement-based, row-based and mixed binary logging](https://mariadb.com/docs/server/server-management/server-monitoring-logs/binary-log/binary-log-formats), and treats some statements as unsafe to replicate as text.

| What is sent | Good | Bad |
|---|---|---|
| Log records (physical) | Exact copy, little to configure | Same major version, whole server |
| Row changes (logical) | Selected tables, other versions | Schema and sequences need care |
| SQL statements | Small and readable | Copies can silently differ |

Use physical replication for a standby that must take over. Use logical replication to feed another system, or to move to a new major version with a short pause.

## Setting up a replica

A replica cannot start from nothing, because the log only describes changes. It needs:

1. **A base backup:** a copy of the primary's files, taken while the primary keeps working.
2. **The log from the moment the backup began.** The copy is not consistent on its own, since files were copied at different moments. Replaying the log over it repairs that.
3. **Catch-up, then streaming.** The replica replays until it reaches the present, then stays connected.

The same steps repair a replica after an outage. If it was stopped for an hour, it restarts, reports its last LSN, and asks for everything after it. Catch-up works only if the primary **still has** that log. Primaries delete old log files to save space.

### Try it

These commands run on any computer with Docker, in a Unix-style shell (Git Bash on Windows). They create a primary `pg1` and a replica `pg2`. The passwords are for a throwaway test only.

```bash
docker network create repl-net
docker run -d --name pg1 --network repl-net -e POSTGRES_PASSWORD=pw \
  postgres:18 -c wal_level=logical
# wait a few seconds for it to start, then allow replication
docker exec pg1 psql -U postgres -c \
  "CREATE ROLE replicator LOGIN REPLICATION PASSWORD 'pw'"
docker exec pg1 bash -c 'rule="host replication replicator all"
  echo "$rule scram-sha-256" >>"$PGDATA/pg_hba.conf"'
docker exec pg1 psql -U postgres -c "SELECT pg_reload_conf()"

docker run -d --name pg2 --network repl-net -e PGPASSWORD=pw \
  --user postgres postgres:18 bash -c '
  test -s "$PGDATA/PG_VERSION" || pg_basebackup \
    -d "host=pg1 user=replicator application_name=pg2" \
    -D "$PGDATA" -R -X stream -C -S pg2_slot --checkpoint=fast
  exec postgres'
```

- `pg_hba.conf` is PostgreSQL's list of who may connect. Replication connections need their own line.
- `pg_basebackup` takes the base backup. `-X stream` collects the log written meanwhile. `-R` writes the settings that make this copy start as a standby, including the connection string (here with the password in it). `-C -S pg2_slot` creates a replication slot, explained below.
- `wal_level=logical` lets you try logical decoding, which gave the second output above (`pg_create_logical_replication_slot` with the `test_decoding` plugin). Drop such a slot afterwards.

Now write on the primary and ask it about its replica:

```bash
docker exec pg1 psql -U postgres -c \
  "CREATE TABLE account (id int PRIMARY KEY, balance int)" \
  -c "INSERT INTO account VALUES (1, 100), (2, 50)"
docker exec pg1 psql -U postgres -x -c "SELECT application_name,
  state, sync_state, sent_lsn, replay_lsn, replay_lag
  FROM pg_stat_replication"
docker exec pg2 psql -U postgres -c "SELECT pg_is_in_recovery()" \
  -c "UPDATE account SET balance = 0"
```

```text
application_name | pg2
state            | streaming
sync_state       | async
sent_lsn         | 0/3022780
replay_lsn       | 0/3022780
replay_lag       | 00:00:00.003305

 pg_is_in_recovery
-------------------
 t
ERROR:  cannot execute UPDATE in a read-only transaction
```

`pg_is_in_recovery` returning true means "I am replaying someone else's log". A [hot standby](https://www.postgresql.org/docs/18/hot-standby.html), as such a readable replica is called, refuses all writes. Your numbers will differ.

### Replication slots and the disk

A **replication slot** is a note kept by the primary: "this consumer has read up to here". The primary [keeps the log a slot still needs](https://www.postgresql.org/docs/18/warm-standby.html#STREAMING-REPLICATION-SLOTS), even while that replica is disconnected. So a replica can always catch up.

The danger is the same sentence read the other way. A replica that is gone for good, but whose slot remains, makes the primary keep **all** its log until the disk is full. Then the primary stops. To see the log pile up, stop the replica, insert 500,000 rows, and look at the slot:

```bash
docker stop pg2
docker exec pg1 psql -U postgres -c "CREATE TABLE filler AS
  SELECT g, repeat('x', 100) FROM generate_series(1, 500000) g"
docker exec pg1 psql -U postgres -c "SELECT slot_name, active,
  pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn))
  AS kept FROM pg_replication_slots"
```

```text
 slot_name | active | kept
-----------+--------+-------
 pg2_slot  | f      | 77 MB
```

Now run `docker start pg2`, wait a few seconds, and repeat the query. It showed `t` and `0 bytes`: the replica had fetched everything.

Alert on inactive slots and on the amount of log they keep. Drop the slot when you retire a replica. And consider a limit: [`max_slot_wal_keep_size`](https://www.postgresql.org/docs/18/runtime-config-replication.html#GUC-MAX-SLOT-WAL-KEEP-SIZE) is `-1`, meaning unlimited, by default. With a limit, a replica that falls too far behind loses its place and must be rebuilt, which is usually better than a stopped primary.

## Watch it work

The simulation has a primary, two replicas and a client. Server 3 is twice as far away as Server 2. Times are examples. "Saved: 2" counts writes the client was told are safe.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/replication/*

Predict before each step:

1. With **Async** and **Long** lag, press Write, then press Read as soon as the client says it is saved. Then Read again.
2. Press Reset. Choose **Sync** and press Write. How long until the client hears "saved"?
3. Press Reset, choose Async, and press Write. When the client hears "saved", press Stop on Server 1 at once, then Promote on Server 2.
4. Choose **Not fenced**, start Server 1 again, and press Write twice.

Step 1 gives a stale read. Step 2 waits for a record to travel there and an answer to travel back. Step 3 loses a write that the client was told about. Step 4 gives two servers that each believe they are in charge, with different data. The rest of the chapter takes these one by one.

## Replication lag

**Replication lag** is how far a replica is behind its primary. With asynchronous replication there is always some. It is usually milliseconds. It grows when the replica is busy with queries, when one huge transaction arrives, when the replica's disk is slow, or when the network is.

### Making it visible

You can pause replay on a replica to see a stale read on demand. The log still arrives; it is just not applied.

```bash
docker exec pg2 psql -U postgres -c "SELECT pg_wal_replay_pause()"
docker exec pg1 psql -U postgres \
  -c "UPDATE account SET balance = balance - 30 WHERE id = 1" \
  -c "SELECT balance, pg_current_wal_lsn() FROM account WHERE id = 1"
docker exec pg2 psql -U postgres -c "SELECT balance,
  pg_last_wal_receive_lsn() AS received,
  pg_last_wal_replay_lsn() AS replayed FROM account WHERE id = 1"
docker exec pg2 psql -U postgres -c "SELECT pg_wal_replay_resume()"
```

```text
 balance | pg_current_wal_lsn
---------+--------------------
      70 | 0/3022800

 balance | received  | replayed
---------+-----------+-----------
     100 | 0/3022800 | 0/3022780
```

The first table is from the primary, the second from the replica. The primary says 70. The replica **has** the change on disk (`received` matches) and still answers 100, because it has not replayed it.

### How to measure it

| Measure | Where | Meaning |
|---|---|---|
| Bytes behind | Primary: `pg_wal_lsn_diff` | Log not yet replayed |
| `replay_lag` and friends | Primary: `pg_stat_replication` | Delay recently observed |
| Time since last replay | Replica | Age of newest applied change |

Two of these have traps. The `write_lag`, `flush_lag` and `replay_lag` columns measure how long recent log took to be written, flushed and replayed; the documentation [warns they do not predict](https://www.postgresql.org/docs/18/monitoring-stats.html#MONITORING-PG-STAT-REPLICATION-VIEW) catch-up time, and on an idle system they become null. The third is worse. On a replica that was completely up to date, with nothing being written:

```bash
docker exec pg2 psql -U postgres -c "SELECT
  now() - pg_last_xact_replay_timestamp() AS since_last_replayed"
```

```text
 since_last_replayed
---------------------
 00:00:07.587222
```

It says seven seconds although nothing is missing. It measures the age of the last change, not lag. Compare LSNs, or have the primary write the time into a small table every second and read it on the replica.

Watch lag in bytes **and** time, and alert on it. A replica an hour behind is also a poor candidate to promote.

### What users see

Lag is invisible until one person reads something they know has changed.

**Reading your own writes.** A user changes their name, the page reloads from a replica, and the old name is back. They save again. **Read-your-writes** is the guarantee that you always see your own changes, even if others see them later. Ways to get it:

- After a user writes, send **that user's** reads to the primary for a short time. Simple, but "a short time" is a guess about lag.
- Send reads of the user's own data always to the primary, and other people's data to replicas. Works for profiles and settings.
- Remember the **LSN** after the write (`pg_current_wal_lsn()`), and use a replica only if its `pg_last_wal_replay_lsn()` has reached it, otherwise the primary. This is exact. The LSN has to travel with the user, for example in their session.
- Make the commit wait until replicas have replayed it (`remote_apply`, below). It costs every write.

**Going back in time.** A user refreshes a comment list. The first request hits an up-to-date replica and shows a new comment; the second hits a slower one and the comment vanishes. **Monotonic reads** is the guarantee that once you have seen a state, you do not later see an older one. The usual fix is to send one user to the same replica, for example by hashing the user ID. When that replica fails, the user moves, and the guarantee can break once.

Decide **per screen** how old data may be. A product description can be a minute old. A bank balance right after a transfer cannot. And never let a replica's answer feed a decision that writes: "is this username free?" must be asked of the primary, and enforced there by a unique constraint.

One more surprise: a long query on a replica can be **cancelled**. The primary may remove old row versions that the query still needs, and the replica must apply that. PostgreSQL waits up to [`max_standby_streaming_delay`, 30 seconds by default](https://www.postgresql.org/docs/18/runtime-config-replication.html#GUC-MAX-STANDBY-STREAMING-DELAY), then cancels the query. The setting `hot_standby_feedback` avoids many of these, at the cost of more dead rows on the primary.

## Read replicas do not scale writes

A **read replica** is a replica that serves queries. Adding them multiplies read capacity. It does nothing for writes, because **every replica must apply every write**.

Take an example. One server can do 10,000 units of work a second. A read costs 1 unit, and so does applying a write. Your load is 8,000 reads and 2,000 writes a second: one server is full.

| Servers | Writes each applies | Room for reads | Total reads |
|---|---|---|---|
| 1 | 2,000 | 8,000 | 8,000 |
| 4 | 2,000 | 8,000 | 32,000 |
| 4, writes grown to 9,000 | 9,000 | 1,000 | 4,000 |

With few writes, four servers give four times the reads. As writes grow, every copy fills with the same write work, and more copies give less and less. When the writes alone exceed one server, replication cannot help. The data must be split, which is [the next chapter](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md).

A replica is also another copy to pay for and watch. And if reads are slow because a query has no index, a replica gives you two slow servers. Check [indexes](https://sanoy24.github.io/system-design-academy-site/indexing/index.md) and [queries](https://sanoy24.github.io/system-design-academy-site/query-optimization/index.md) first.

## Synchronous or asynchronous

When may the primary tell the client "committed"?

```mermaid
sequenceDiagram
  participant C as Client
  participant P as Primary
  participant R as Replica
  C->>P: COMMIT
  P->>P: flush own log
  Note over P,C: asynchronous answers here
  P->>R: log records
  R->>R: flush (and later replay)
  R-->>P: done
  Note over P,C: synchronous answers here
  P-->>C: committed
```

1. Both kinds first make the commit durable on the primary.
2. **Asynchronous replication** answers the client at once and ships the log afterwards. Commits are fast and a slow or dead replica does not matter. If the primary is lost, the last commits can be lost with it, even though clients were told they succeeded.
3. **Synchronous replication** waits for the replica's confirmation before answering. An acknowledged commit is then on two machines.
4. The price is a network round trip on every commit, and a new dependency: if the replica cannot answer, **commits wait**.

PostgreSQL is [asynchronous by default](https://www.postgresql.org/docs/18/warm-standby.html#SYNCHRONOUS-REPLICATION). You turn synchronous commit on by naming standbys in `synchronous_standby_names`.

### The levels of synchronous_commit

The [`synchronous_commit` setting](https://www.postgresql.org/docs/18/runtime-config-wal.html#GUC-SYNCHRONOUS-COMMIT) says what must happen before `COMMIT` returns. It can be set for one transaction.

| Level | COMMIT waits for | Can lose it if |
|---|---|---|
| `off` | Nothing | The primary crashes |
| `local` | Primary's disk | The primary's disk is lost |
| `remote_write` | Also: standby wrote it to its OS | Primary lost **and** standby machine crashes |
| `on` (default) | Also: standby flushed it to disk | Both disks are lost |
| `remote_apply` | Also: standby replayed it | Both disks are lost |

With no synchronous standby named, the last four behave the same as `local`. Only `remote_apply` promises that a query on that standby will already see the commit.

A demonstration with the replica told to delay replay by half a second makes the difference plain:

```bash
docker exec pg1 psql -U postgres \
  -c "ALTER SYSTEM SET synchronous_standby_names = 'pg2'" \
  -c "SELECT pg_reload_conf()"
docker exec pg2 psql -U postgres \
  -c "ALTER SYSTEM SET recovery_min_apply_delay = '500ms'" \
  -c "SELECT pg_reload_conf()"
cat > levels.sql <<'SQL'
\timing on
SET synchronous_commit = on;
UPDATE account SET balance = balance + 1 WHERE id = 2;
SET synchronous_commit = remote_apply;
UPDATE account SET balance = balance + 1 WHERE id = 2;
SQL
docker exec -i pg1 psql -U postgres < levels.sql
docker exec pg2 psql -U postgres \
  -c "ALTER SYSTEM RESET recovery_min_apply_delay" \
  -c "SELECT pg_reload_conf()"
```

The `on` update took a few milliseconds. The `remote_apply` update took `501.753 ms`: it waited out the delay.

Without the delay, three runs of 1,000 single-row commits at each level, both containers on one laptop, gave these averages: `off` took 0.15 to 0.33 ms, `local` 1.5 to 2.5 ms, and the three levels that wait for the standby 1.5 to 5.4 ms. The runs are noisy, and the order of those three is not reliable. What is clear is that not waiting for a disk is several times faster, and waiting for a second machine costs more. Between two machines, add their round trip: if it is 2 ms, a connection that commits one transaction after another can do at most about 500 a second. Across an ocean, with 100 ms, about 10. Many connections can wait at once, but locks are held longer.

### When the synchronous replica is gone

Now stop the replica and try to write. `timeout -s INT 3` interrupts `psql` after 3 seconds, as pressing Ctrl+C would:

```bash
docker stop pg2
docker exec pg1 timeout -s INT 3 psql -U postgres \
  -c "UPDATE account SET balance = 500 WHERE id = 2"
docker exec pg1 psql -U postgres \
  -c "SELECT balance FROM account WHERE id = 2" \
  -c "ALTER SYSTEM RESET synchronous_standby_names" \
  -c "SELECT pg_reload_conf()"
docker start pg2
```

```text
Cancel request sent
WARNING:  canceling wait for synchronous replication due to user
          request
DETAIL:  The transaction has already committed locally, but might not
         have been replicated to the standby.
UPDATE 1
 balance
---------
     500
```

Read that warning twice. The write **is committed** on the primary. Cancelling stopped the waiting, not the commit. It is the [unknown outcome](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#a-timeout-is-not-an-answer) again, and an application that treats it as a failure and tries again may do the work twice.

So with one synchronous replica, **two** machines must both be up for writes.

### Quorum commit

The way out is to have more standbys than you wait for:

```text
synchronous_standby_names = 'ANY 1 (pg2, pg3)'
```

`ANY 1` means [a quorum](https://www.postgresql.org/docs/18/warm-standby.html#SYNCHRONOUS-REPLICATION): wait until any one of the two has confirmed. One replica can fail, or be slow, and commits continue. `FIRST 1 (pg2, pg3)` instead waits for `pg2`, using `pg3` only if `pg2` is not connected. The word *quorum* means more in [quorums and leaderless replication](https://sanoy24.github.io/system-design-academy-site/quorums/index.md); here it only means "enough of them".

Quorum commit has a consequence for failover. With `ANY 1`, a given commit is on `pg2` or `pg3`, not necessarily both. You must look at both and promote the **one that is further ahead**.

A common middle way is synchronous standbys nearby and asynchronous ones far away.

## Failover

**Failover** is making a replica the new primary after the old one fails. It has four steps, and each can go wrong.

```mermaid
flowchart TB
  A["Detect: the primary<br/>stops answering"] --> B["Choose the replica<br/>that is furthest ahead"]
  B --> C["Fence the old primary"]
  C --> D["Promote, and send<br/>clients to it"]
```

1. **Detect.** Something checks the primary and notices silence. A short timeout causes false alarms after a pause or a network blip; a long one means a longer outage. There is no correct value, only a choice about which mistake costs you less.
2. **Choose** the replica with the highest LSN.
3. **Fence** the old primary: make sure it cannot accept writes any more.
4. **Promote** the replica with `pg_promote()`, and change where clients connect, by moving an address, updating a proxy, or changing DNS (remember pooled connections and [DNS caching](https://sanoy24.github.io/system-design-academy-site/dns/index.md)).

PostgreSQL itself [does not detect failure or decide to fail over](https://www.postgresql.org/docs/18/warm-standby-failover.html). People do it by hand, or a separate tool or managed service does it.

### Lost writes

Continue the experiment. The replica is stopped, one more row is written and acknowledged, and then the primary is killed. The replica is started and promoted.

```bash
docker exec pg1 psql -U postgres -c \
  "CREATE TABLE payment (id int PRIMARY KEY, note text)" \
  -c "INSERT INTO payment VALUES (1, 'both have this')"
sleep 1
docker stop pg2
docker exec pg1 psql -U postgres -c \
  "INSERT INTO payment VALUES (2, 'only on pg1')"
docker kill pg1
docker start pg2
sleep 5
docker exec pg2 psql -U postgres -c "SELECT pg_promote()" \
  -c "SELECT * FROM payment" \
  -c "INSERT INTO payment VALUES (2, 'written on pg2')"
```

```text
 id |      note
----+----------------
  1 | both have this
```

Row 2 was confirmed to a client and is not there. Worse, the new primary has now given ID 2 to something else. Anything outside the database that remembers the old row 2 (an email sent, a cache entry, a file) now points at the wrong thing.

Asynchronous failover can lose commits. The amount is the lag at the moment of failure. The time without service is a separate number from the data lost, and you should decide both in advance: [disaster recovery](https://sanoy24.github.io/system-design-academy-site/disaster-recovery/index.md) names them recovery time and recovery point objectives.

### Split brain

Now let the old primary come back:

```bash
docker start pg1
sleep 5
docker exec pg1 psql -U postgres -c \
  "INSERT INTO payment VALUES (3, 'pg1 still thinks it leads')" \
  -c "SELECT * FROM payment ORDER BY id"
docker exec pg2 psql -U postgres -c "SELECT * FROM payment ORDER BY id"
```

```text
 id |           note
----+---------------------------
  1 | both have this
  2 | only on pg1
  3 | pg1 still thinks it leads

 id |      note
----+----------------
  1 | both have this
  2 | written on pg2
```

The first table is from `pg1`, the second from `pg2`. Nobody told `pg1` anything, so it carried on. This is **split brain**: two servers both acting as primary. Every write either one accepts makes the histories differ more, and no tool can merge them for you, because only your application knows what the rows mean.

It happens without a crash too, when only the network between the primary and the failover tool breaks.

**Fencing** prevents it: before promoting, make the old primary unable to write. Options are to power it off (the documentation calls the idea [STONITH, "shoot the other node in the head"](https://www.postgresql.org/docs/18/warm-standby-failover.html)), to cut it off at the network or storage, or to give each new primary a higher number, an **epoch**, and have everything that accepts writes refuse an older one. A rule in a script that says "the old primary should notice and stop" is not fencing, because a frozen or cut-off machine notices nothing. Deciding safely who is primary when messages are lost is the problem of [consensus](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md), in Part 5.

### Bringing the old primary back with pg_rewind

`pg1` cannot simply follow `pg2`: it has log records that `pg2` never had. [`pg_rewind`](https://www.postgresql.org/docs/18/app-pgrewind.html) finds where the histories split and copies back from the new primary whatever differs. It needs data checksums (the default) or `wal_log_hints`.

```bash
docker stop pg1
docker exec pg2 bash -c 'rule="host replication replicator all"
  echo "$rule scram-sha-256" >>"$PGDATA/pg_hba.conf"'
docker exec pg2 psql -U postgres -c "SELECT pg_reload_conf()" \
  -c "SELECT pg_create_physical_replication_slot('pg1_slot')"
docker run --rm --network repl-net --volumes-from pg1 --user postgres \
  postgres:18 bash -c '
  source="host=pg2 user=postgres password=pw dbname=postgres"
  pg_rewind -D "$PGDATA" --source-server="$source"
  touch "$PGDATA/standby.signal"
  follow="host=pg2 user=replicator password=pw application_name=pg1"
  auto="$PGDATA/postgresql.auto.conf"
  printf "primary_conninfo = \047%s\047\n" "$follow" >>"$auto"
  printf "primary_slot_name = \047pg1_slot\047\n" >>"$auto"'
docker start pg1
```

```text
pg_rewind: servers diverged at WAL location 0/7DA58E0 on timeline 1
pg_rewind: rewinding from last common checkpoint at 0/2000080
           on timeline 1
pg_rewind: Done!
```

Then check both ends:

```bash
docker exec pg1 psql -U postgres -c "SELECT pg_is_in_recovery()" \
  -c "SELECT * FROM payment ORDER BY id"
docker exec pg2 psql -U postgres -c \
  "SELECT application_name, state FROM pg_stat_replication"
```

The first command shows `t` and only the rows `both have this` and `written on pg2`. The second lists `pg1` as `streaming`.

`standby.signal` tells the server to start as a standby, and `primary_conninfo` whom to follow (`\047` is how `printf` writes a single quote). So `pg1` is now a replica holding the two rows that `pg2` has. Its own rows 2 and 3 are **gone**. Save them first if they matter. The word *timeline* in the output is PostgreSQL's counter that increases at each promotion, so that two histories cannot be confused.

Remove the experiment with `docker rm -f pg1 pg2` and `docker network rm repl-net`.

## A replica is not a backup

A replica copies everything, quickly and faithfully, including your mistakes. `DROP TABLE` reaches it in milliseconds. So does a buggy `UPDATE`, and often corrupted data written by a bug.

A **backup** is a copy from the past that later changes cannot touch. You need both: replicas to survive a dead machine, and backups (with the log archived, so you can restore to the minute before the mistake) to survive a bad change. A replica delayed by an hour gives a window to stop a mistake, but does not replace them. Backups are taught in [disaster recovery](https://sanoy24.github.io/system-design-academy-site/disaster-recovery/index.md).

## Other shapes, briefly

**Multi-leader** replication lets more than one server accept writes, often one per region, and exchange changes afterwards. Local writes stay fast when regions are cut off. The cost is **conflicts**: two leaders change the same row, and something must decide the result. See [multi-region](https://sanoy24.github.io/system-design-academy-site/multi-region/index.md).

**Leaderless** replication has no primary at all. The client, or a node acting for it, writes to several copies and reads from several. See [quorums and leaderless replication](https://sanoy24.github.io/system-design-academy-site/quorums/index.md).

## Build it yourself

The lab builds replication in plain Python: a primary and replicas over TCP with log shipping, catch-up from a position, synchronous acknowledgement, read-your-writes by log position, and failover fenced by an epoch number.

*Lab for this chapter: https://sanoy24.github.io/system-design-academy-site/lab/db-replication/index.md*

## Worked example: a shop's database

A shop has one PostgreSQL server: 900 reads and 60 writes a second at peak. The owner wants to survive a machine failure, and reports are slowing the site.

**What is the goal?** Availability first, then moving reports away. Not write scale: 60 writes a second is small.

**Design.** One primary. Replica A in a second zone of the same region, ready to take over. Replica B for reports.

**Commit setting.** With a single synchronous standby, losing it stops checkout. So name both: `ANY 1 (a, b)`. Say the round trip to A is 1 ms and to B 2 ms. A commit normally waits for the faster one, about 1 ms more than before. If A dies, commits wait for B and continue.

**Reports.** Long queries on B can delay its replay or be cancelled. Reports may be minutes old, so that is acceptable.

**Reads for users.** Keep them on the primary. 900 small reads a second need no spreading, and you avoid every lag problem. Add read routing when measurements say the primary is busy.

**Failover.** Use a tool or managed service that fences. Promote whichever of A and B has the higher LSN. Then rebuild the other two roles.

**Still missing.** Backups with archived log, stored away from all three, and a restore that someone has actually tried. An alert on slot size and on lag.

## Trade-offs

| Choice | You gain | You pay |
|---|---|---|
| Asynchronous | Fast commits, replica faults ignored | Acknowledged writes can be lost |
| Synchronous, one standby | No loss on one failure | Writes stop if it stops |
| Quorum of several | No loss, survives a replica fault | More servers, careful failover |
| Reads from replicas | Read capacity | Stale reads to design around |
| Automatic failover | Short outages | False alarms, split brain if unfenced |
| Manual failover | A person judges | Minutes or hours down |

## In real systems

**GitHub, October 2018.** A 43-second loss of connectivity led the failover tool to promote MySQL primaries in another data center. Both sides then held writes the other did not have, one busy cluster having 954 unreplicated writes, and GitHub chose data correctness over speed of recovery: service was degraded for [24 hours and 11 minutes](https://github.blog/news-insights/company-news/oct21-post-incident-analysis/).

**GitLab, January 2017.** While repairing a replica that had fallen behind, an engineer removed about 300 GB of data on the **primary** by mistake. The backups then failed them in several ways, and [database changes from a period of several hours were lost](https://about.gitlab.com/blog/postmortem-of-database-outage-of-january-31/). The standby could not help, since it was the thing being rebuilt.

## Common mistakes

**Treating a replica as a backup.** It repeats your deletions.

**Assuming reads from a replica are current.** They usually nearly are, which is why the bug appears only under load.

**Forgetting a slot.** A removed replica with a live slot fills the primary's disk.

**One synchronous standby.** Two machines that must both work.

**Failover without fencing.** Sooner or later, split brain.

**Adding replicas to cure slow writes.** Every replica does every write.

## Exercises

### 1. Which reads may go to a replica?

For a shop, decide for each: (a) the product catalogue page, (b) "my orders" just after ordering, (c) checking stock while placing an order, (d) a nightly sales report.

<details><summary>Solution</summary>

- **(a)** Replica. A few seconds old is fine.
- **(b)** Primary, or a replica only once it has replayed the order's LSN. Otherwise the order "disappears" and the customer buys again.
- **(c)** Primary, inside the ordering transaction. A decision that writes must not rest on old data.
- **(d)** Replica. It is exactly the heavy work to move away, provided you check the replica is not hours behind.

</details>

### 2. How much is at risk?

A primary writes 2 MB of log a second. An asynchronous replica is usually 200 ms behind, but during a nightly batch job it falls 90 seconds behind. The primary dies (a) at noon, (b) during the batch. What is lost?

<details><summary>Solution</summary>

At noon: about 0.2 seconds of commits, roughly 0.4 MB of log. During the batch: up to 90 seconds of commits. The rate of log at that moment is what counts, so "2 MB a second" understates it during a batch. The average lag says little about the risk; the **worst** lag does. Either make critical commits synchronous or accept that figure openly.

</details>

### 3. A full disk

A primary's disk is filling. `pg_replication_slots` shows a slot, `active = f`, keeping 400 GB. What happened, and what do you do?

<details><summary>Solution</summary>

A replica or other consumer that owns the slot has been disconnected for a long time, and the primary keeps all the log it has not read. If that consumer is coming back soon and there is room, reconnect it. Otherwise drop the slot with `pg_drop_replication_slot` and rebuild the replica from a new base backup. Then add an alert on slot size, and consider `max_slot_wal_keep_size`.

</details>

### 4. Design the failover

Two data centers, one primary and one asynchronous replica in the other. The link between them drops for a minute; both sites are healthy. Should the replica be promoted?

<details><summary>Solution</summary>

No, not on this evidence. From the second site, a broken link and a dead primary look identical. Promoting creates split brain, and loses the writes not yet copied. Promotion should need agreement from a third place that can see both, or a person who can check, and it must fence the old primary first. Accept that with two sites and no third vote you cannot have safe automatic failover.

</details>

## Check your understanding

```quiz
? What does a physical PostgreSQL replica receive from the primary?
- The SQL statements, which it runs again :: That is statement-based replication, which can give different results the second time.
+ Write-ahead log records, which it replays :: Yes. It is crash recovery that never stops, fed over the network.
- A fresh copy of the data files every few seconds :: A base copy is taken once. After that only the log travels.
- The query results that clients received :: Results of reads change nothing and are not replicated.
@ log shipping

? A replica was retired last month, but its replication slot was not dropped. What happens?
% Debugging
- Nothing, because an inactive slot is ignored :: Being inactive is exactly when a slot holds log back.
- The primary stops accepting writes at once :: It keeps working until the disk fills.
+ The primary keeps the log, and its disk fills :: Right. The slot says the consumer still needs them.
- The other replicas fall behind :: They have their own positions and are unaffected.
! What does the primary promise to a slot?
@ replication slots

? A user saves a new profile photo, reloads, and sees the old one. The next reload shows the new one. What happened?
+ The read hit a replica that was behind :: Yes. It is a read-your-writes problem caused by lag.
- The write was rolled back and then retried :: A rolled back write would not appear later on its own.
- The primary had not flushed its log yet :: A commit returns after the flush, and the primary shows its own commits.
- The replica applied the changes in the wrong order :: A single log is replayed in order.
@ replication lag

? Which `synchronous_commit` level makes a committed row visible to queries on the synchronous standby when COMMIT returns?
- `on` :: It waits for the standby to flush the record to disk, which can happen before replay.
- `remote_write` :: The standby has only written it to its operating system.
- `local` :: It waits for the primary's disk and no standby.
+ `remote_apply` :: Right. It waits for replay, and pays for it in commit time.
@ commit levels

? With one synchronous standby, the standby crashes. What happens to new writes on the primary?
- They are committed without waiting, automatically :: PostgreSQL does not silently weaken the setting you chose.
+ Their commits wait for a standby to return :: Yes. This is why you name more standbys than you wait for.
- They are rejected with an error at once :: They wait; no error is raised by itself.
- They are queued on the client and sent later :: The client is simply kept waiting for the answer.
@ synchronous replication

? Your service does 500 writes and 5,000 reads a second. A server can do 6,000 such operations a second. Ignoring other costs, about how many reads a second can 3 servers serve?
% Scenario
- 18,000, three times the capacity of one :: Each replica also spends capacity applying writes.
- 17,500, the writes counted once :: Every server applies the writes, not only the primary.
+ 16,500, with writes on all three :: Right. 3 × (6,000 − 500). Every copy does every write.
- 5,500, because replicas cannot serve reads :: Readable replicas are exactly for reads.
! What does each server have to do before it serves a single read?
@ read replicas

? After a failover, the old primary comes back and accepts writes from some clients. What should have been done first?
% Architecture analysis
- Use a shorter failure detection timeout :: That makes false alarms, and so split brain, more likely.
- Add a second replica :: More copies do not stop the old primary.
- Lower `synchronous_commit` :: That only changes when commits are acknowledged.
+ Fence the old primary :: Yes. Powering it off, cutting it off, or rejecting its old epoch.
@ failover

? Someone runs `DELETE FROM orders` without a `WHERE`. Three synchronous replicas exist. What helps?
- Promote the replica with the lowest lag :: It has applied the delete too.
+ Restore to just before the delete :: Right. Only a copy from the past still has the rows.
- Run pg_rewind on the primary :: It aligns a diverged server with another one, and every one has the delete.
- Pause replay on the replicas :: Too late: synchronous replicas already have the commit.
@ backups

? Design replication for a service that must not lose an acknowledged payment when one machine fails, and must keep taking payments when one replica fails.
% Design challenge
! How many copies must confirm, and out of how many?
= One primary and **at least two** standbys with `synchronous_commit = on` and `ANY 1 (a, b)`, the standbys close enough that the round trip is acceptable and not sharing power or rack. Fail over with fencing to whichever standby has the higher LSN. Add backups with archived log, since replicas copy mistakes, and idempotency keys, since a commit can be unknown to the client.
@ design
```

## Summary

- A **replica** follows a **primary** by replaying its write-ahead log. **Logical** replication sends row changes instead; **statement** replication sends SQL and can diverge.
- A new replica needs a **base backup** and the log since it began. A **slot** keeps that log, and an abandoned slot fills the disk.
- **Lag** causes stale reads. Protect **read-your-writes** and **monotonic reads** where users would notice. Replicas add read capacity, never write capacity.
- **Asynchronous** commits can be lost at failover. **Synchronous** commits cost a round trip and need spare standbys, or one failure stops writes.
- **Failover** needs detection, choosing, **fencing** and promotion. Without fencing you get **split brain**.
- A replica repeats your mistakes. Keep **backups**.

Replicas give you more copies of all the data. They do nothing when there is too much data for one machine, or more writes than one primary can take. Then each machine must hold only a part of it, and someone has to decide which part. That is [partitioning and sharding](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md), next.

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can explain how a replica is built from a base backup and kept current from the log
I can compare physical, logical and statement-based replication
I ran a primary and a replica and produced a stale read on purpose
I can say what a replication slot protects and how it can stop the primary
I can give two user-visible errors caused by lag, and a fix for each
I can state what each synchronous_commit level waits for
I can describe failover, lost writes, split brain, fencing and pg_rewind
I can explain why replication does not replace backups
```
