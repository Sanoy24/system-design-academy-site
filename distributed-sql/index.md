# Distributed Databases and Distributed SQL

> Follow a transaction across replicated groups, compare TrueTime, hybrid clocks and a timestamp service, handle retry errors and fix hot ranges.

Source: https://sanoy24.github.io/system-design-academy-site/distributed-sql/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> You get one SQL database that grows over many machines. Each write pays for it with a trip to a majority.

A payment company has one PostgreSQL server, the biggest that its provider rents out. It has 12 TB of data and 25,000 writes per second at peak. Next year there will be more of both, and there is no bigger machine.

The team knows how to split the data into [shards](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md). It also knows the price: the application must know where each row is, a transfer between two shards needs [two-phase commit](https://sanoy24.github.io/system-design-academy-site/atomic-commit/index.md), a report over all shards sees different moments in time, and moving data to a new shard is a project.

Then somebody says: "There are databases that do all this inside. You connect to any of thirty machines, it speaks SQL, and transactions just work."

It is true. The statement is the same one as before:

```sql
UPDATE account SET balance = balance - 30 WHERE id = 7;
```

But on one machine it takes 2 ms, always. Here it may take 2 ms, or 60, or end with an error that asks you to try again. The database hides *where* the data is. It cannot hide *how far away* it is. What happens inside, and when is it worth it?

## What you will learn

By the end of this chapter you should be able to:

- Follow a read and a write from the SQL statement to the machines that carry it out
- Explain how a transaction over several replicated groups commits, and what parallel commits save
- Compare three ways to give a whole database one order in time: a timestamp server, TrueTime with commit wait, and hybrid clocks with an uncertainty window
- Handle retry errors, and know which isolation level each product gives you by default
- Find and repair a hot range that comes from sequential keys
- Place tables in regions with survival goals, table localities and stale reads
- Tell Aurora, Aurora Limitless and Aurora DSQL apart
- Say when one PostgreSQL server is the better choice

It brings together three chapters: [sharding](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md), [atomic commit](https://sanoy24.github.io/system-design-academy-site/atomic-commit/index.md), and the hybrid clocks and TrueTime of [time and clocks](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md).

## An encyclopedia in many rooms

Imagine an encyclopedia that has become too large for one room. It is cut into volumes: A to Be, Bf to Co, and so on. Each volume exists three times, in three buildings. For each volume, one of the three librarians is in charge: only she accepts changes, and a change counts when two of the three copies have it.

A visitor may go to any desk. The clerk there looks up which volume holds the word, calls the librarian in charge, and gives the answer. The visitor never sees a volume number. When a volume gets too thick, it is cut in two. When a building burns down, another librarian takes over its volumes.

The picture fails at one point: people. A visitor who hears "please come back, somebody is editing this article" understands it. A program has to be written to understand it.

## What a distributed database hides

A **distributed database** keeps its data on several machines and lets clients use it as one. What does it hide from them? Location (which machine has the row), copies (how many there are), failures (another copy takes over), and concurrency (transactions do not disturb each other).

Many databases hide some of this. A [leaderless key-value store](https://sanoy24.github.io/system-design-academy-site/quorums/index.md) hides location and failures, and gives up joins and general transactions. Shards behind a router hide location, more or less. **Distributed SQL** names the products that try to keep everything a relational database offers, namely SQL, secondary indexes, joins and ACID transactions over any rows, while the data is spread and replicated automatically. Google's Spanner started this family. CockroachDB, YugabyteDB and TiDB belong to it.

What can *not* be hidden is latency. A signal takes about 1 ms for 200 km of glass fibre. Every design decision in this chapter is about the same question: **which messages must travel before the client gets its answer?**

## From a table to ranges

### One sorted map, cut into pieces

Underneath the SQL, the database is one large sorted map from keys to values. A row becomes an entry: table, index, primary key → the other columns. A secondary index is a second set of entries, sorted by the indexed column.

The map is cut into contiguous pieces. CockroachDB calls them **ranges**, TiDB *Regions*, YugabyteDB *tablets*, Spanner *splits*. Each piece is a [Raft or Paxos group](https://sanoy24.github.io/system-design-academy-site/raft-paxos/index.md) of its own, usually with three replicas on different machines.

```mermaid
flowchart TB
  T["Table account, sorted by id"] --> R1["Range 1<br/>id below 1000"]
  T --> R2["Range 2<br/>1000 to 1999"]
  T --> R3["Range 3<br/>2000 and above"]
  R1 --> N1["Copies on<br/>nodes 1*, 2, 3"]
  R2 --> N2["Copies on<br/>nodes 1, 2*, 4"]
  R3 --> N3["Copies on<br/>nodes 2, 3, 4*"]
```

1. The table is sorted by its primary key and cut at two keys.
2. Each range has its own three copies and its own log. There is no log of the whole database.
3. The star marks the replica in charge. Different ranges have different ones, so **all machines work at the same time**. This is where the ability to grow comes from. A single Raft group does not get faster with more members, but a thousand groups can use a hundred machines.

How big is a piece? This depends on the product and has changed over the years, so check yours. In CockroachDB the maximum is [512 MiB by default](https://www.cockroachlabs.com/docs/stable/configure-replication-zones), in TiDB [256 MiB since version 8.4](https://docs.pingcap.com/tidb/stable/release-8.4.0), up from 96. YugabyteDB has no single number: it splits early while there are few tablets and later only at [10 GiB and then 100 GiB](https://docs.yugabyte.com/stable/architecture/docdb-sharding/tablet-splitting/).

The 12 TB of the payment company would be about 22,000 ranges of 512 MiB. When a range grows too large, or gets too much traffic, it is **split**. That is quick, because at first only the border changes, and no data moves. Then the new range can be moved: add a [learner](https://sanoy24.github.io/system-design-academy-site/raft-paxos/index.md#learners-catch-up-first-vote-later) on another machine, let it catch up, replace an old replica. The database does this all day by itself. What was a project with hand-made shards is background work here.

### The way of a statement

The client may connect to any node. That node becomes the **gateway** for the connection.

```mermaid
sequenceDiagram
  participant C as Client
  participant G as Gateway (any node)
  participant L as Leaseholder of range 1
  participant F as Two followers
  C->>G: UPDATE ... WHERE id = 7
  Note over G: which range? look in the cache
  G->>L: write key 7
  L->>F: Raft entry
  F-->>L: saved (one is enough)
  L-->>G: done
  G-->>C: UPDATE 1
```

1. The gateway parses and plans the SQL, and turns it into reads and writes of keys.
2. It must know which range holds the key and who is in charge of it. This **range directory** is itself stored in ranges. Every node caches the parts it has used. If the cached entry is old, the asked node answers "not me", the gateway looks it up again and repeats. The client never sees that.
3. The replica in charge is the **leaseholder**. In CockroachDB it is normally also the Raft leader. It orders the writes of its range and sends them through its Raft group.
4. A **read** goes to the leaseholder as well, but needs no Raft round. All writes pass through the leaseholder, and its lease guarantees that nobody else is in charge, so [its own copy is current](https://www.cockroachlabs.com/docs/stable/architecture/replication-layer).

So a simple write costs one trip to the leaseholder and one round to a majority. If client, gateway and leaseholder are in one data centre with the followers in neighbouring zones, that is a few milliseconds. If the leaseholder is 60 ms away, it is 60 ms plus its Raft round, and **ten such statements one after the other are 600 ms**. The number of round trips becomes the thing to design for: fewer statements per transaction, sets instead of loops.

A secondary index makes this visible. The index on `email` is sorted by email, so its entry for a user lies in a different range from the row, probably on another machine. One `INSERT` into a table with two indexes writes to three ranges. In PostgreSQL that is a small extra cost. Here it turns the insert into a **distributed transaction**.

## A transaction over several ranges

Alice's row is in range 1, Bob's in range 3. Each range is a safe, replicated group, but the two know nothing of each other. The last chapter had the answer: two-phase commit, with [every participant a replicated group](https://sanoy24.github.io/system-design-academy-site/atomic-commit/index.md#give-each-party-a-replicated-memory). This is how CockroachDB carries it out. The others differ in names and details.

### Intents and the transaction record

A write inside a transaction does not change the value. It adds a **write intent**: a new version of the row, marked as provisional, that names its transaction. The old version stays. The intent is also a lock.

For the transaction there is one small entry, the **transaction record**, in the range of the first key it wrote. Its state decides about all intents at once. If it says `COMMITTED`, all of them count. If it says `ABORTED`, none does. One write to one range changes the state, and that makes the commit atomic, no matter how many ranges have intents.

What does another transaction do that finds an intent? It looks up the record:

- `COMMITTED`: treat the intent as a normal value, and clean it up on the way.
- `ABORTED`: ignore it and remove it.
- `PENDING`: a reader or writer in conflict waits, or one of the two is aborted. While the transaction lives, its gateway keeps the record alive with heartbeats. If these stop, the transaction counts as dead, and anybody may abort it.

So the rule from [two-phase commit](https://sanoy24.github.io/system-design-academy-site/atomic-commit/index.md#recovery-state-by-state), "ask the coordinator", has become "ask the record". The record lives in a Raft group and survives its machine.

### Parallel commits

Plain two-phase commit needs two rounds, one after the other. First all intents must be replicated. Then the record is written as `COMMITTED`, which is a second round of consensus. If a majority is 60 ms away, the client waits 120 ms.

**Parallel commits** send both at once. The gateway writes a record with the state `STAGING`, which contains the **list of all keys** that the transaction writes. At the same time it sends the last intents. The rule is:

> A transaction is committed if its record is `STAGING` and every write on its list is replicated.

When all answers are in, the gateway tells the client "done". That took one round. Afterwards, without anybody waiting, it changes the record to `COMMITTED` and turns the intents into normal values.

And if the gateway dies in between? Whoever meets an intent reads the record, sees `STAGING`, and checks the keys on the list. If all writes are there, the transaction *is* committed, and the reader completes the record. If one is missing, the reader first makes sure that it can no longer arrive, and then aborts. As in [Paxos Commit](https://sanoy24.github.io/system-design-academy-site/atomic-commit/index.md#give-each-party-a-replicated-memory), the decision is not stored in one place. It is a fact that anybody can work out from replicated data. Cockroach Labs [describes it](https://www.cockroachlabs.com/blog/parallel-commits/) as halving the latency of such a transaction. You will see it happen below.

A transaction whose writes all fall into *one* range needs none of this. One Raft entry does everything. So it pays to keep together what changes together, for example an order and its lines, with the order number first in both primary keys.

## One time for the whole database

Atomic is not isolated, as the last chapter showed: somebody could see Alice's 70 and Bob's 0. To prevent that, all readers must read **at one moment**.

Every version of a row carries the timestamp of its transaction. A transaction reads "as of" a time T: in every range, the newest version that is not later than T. That is a **snapshot**, the same idea as in [PostgreSQL's row versions](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md), but with a time in place of a transaction number. It needs no messages between ranges, as long as the timestamps are right. And there is the difficulty. In a single server a counter gives them. Which clock gives them here?

We want one property above all: **if one transaction has finished before another begins, its timestamp is lower.** Spanner's name for this is **external consistency**. In [other words](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md): strictly serializable.

### Way 1: ask one server

TiDB has a **timestamp oracle**, a small replicated service that hands out ever larger numbers. A transaction [fetches a number when it starts and another when it commits](https://docs.pingcap.com/tidb/stable/optimistic-transaction). The order is right by construction, and wrong clocks do no harm.

The price is a trip to that service for every transaction. In one region that is under a millisecond or little more. Between regions it is a problem: whoever is 80 ms away from the oracle pays 80 ms at the start and again at the commit, even for data next door.

### Way 2: a clock with a known error

Spanner uses [TrueTime](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md#truetime-a-clock-that-admits-its-error). You know the clock itself: it returns an interval that certainly contains the true time, and **commit wait** holds back a result until its timestamp has certainly passed. Here is what the whole database does with it, following the [2012 paper](https://static.googleusercontent.com/media/research.google.com/en//archive/spanner-osdi2012.pdf).

*A transaction that writes:*

1. It takes locks at the leaders of all splits it touches. One of these leaders becomes the coordinator.
2. The others prepare. Each writes a prepare record through its Paxos group and reports a timestamp higher than anything it has given out.
3. The coordinator picks the commit timestamp. It is at least as high as all those, and higher than the *latest* possible present time.
4. It writes the commit through its own Paxos group and **waits until that timestamp is certainly past**. Only then does it answer the client and let the others apply the change and release the locks.

*A transaction that only reads* takes no locks at all. It picks a timestamp and reads every split at that time. Any replica may answer that is known to be complete up to there. It never blocks a writer, and is consistent over the whole database, over continents.

Google says that commit wait [typically takes a few milliseconds](https://docs.cloud.google.com/spanner/docs/true-time-external-consistency) and mostly overlaps with the messages between replicas. So the global order costs almost nothing extra, as long as the clocks are good. Google builds special hardware for that.

### Way 3: ordinary clocks and an uncertainty window

CockroachDB and YugabyteDB run on any machine, with clocks set by [NTP](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md#how-ntp-sets-a-clock). They use [hybrid logical clocks](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md#hybrid-logical-clocks-readable-and-causal), and assume a **maximum offset** between any two clocks. The default is 500 ms in [CockroachDB](https://www.cockroachlabs.com/docs/stable/cockroach-start) and in [YugabyteDB](https://docs.yugabyte.com/stable/reference/configuration/yb-tserver/). Waiting half a second at every commit is out of the question. So the *reader* does the work.

A read at time T finds a version with a timestamp shortly after T. Was it written later? Or before, by a server whose clock is ahead? It cannot tell, if the difference is within the maximum offset. This zone, from T to T plus the offset, is the **uncertainty window**. The reader decides for the careful side: it treats the value as older than itself, raises its own time above it, and repeats what it has read so far. This is called a **read restart**. Mostly the database does it silently. Sometimes the client gets an error.

This guarantees that you never miss a finished write to a row you read. It does **not** give the same guarantee as TrueTime.

Say Ana writes to row X through server 1, whose clock is ahead, and gets 105. She calls Bo. He writes to row Y through server 2, whose clock is behind, and gets 100. The two rows are in different ranges, no message passed between the servers, and the database cannot know of the phone call. A snapshot at time 102 contains Bo's answer without Ana's question. Cockroach Labs [calls this a causal reverse](https://www.cockroachlabs.com/blog/living-without-atomic-clocks/) and says plainly that CockroachDB claims serializability, and not the stronger property of Spanner. There is still *some* serial order. It just need not be the order in which people saw things happen. For most applications this is harmless. For an audit "as of 12:00", think about it.

And the assumption has to be true. If a clock is off by more than the maximum, reads can miss finished writes. This is why a CockroachDB node [shuts itself down](https://www.cockroachlabs.com/docs/stable/architecture/transaction-layer) when it sees that its clock differs from at least half of the others by 80% of the maximum. A broken time service can stop machines of such a cluster.

| | Timestamp server | TrueTime | Hybrid clock + window |
|---|---|---|---|
| Who waits | Every transaction, for a round trip | Writers, a few ms | Readers that hit a fresh write |
| Needs | One reachable service | Special clocks | NTP within the limit |
| Order of unrelated rows | As in real time | As in real time | Can be reversed |
| Example | TiDB | Spanner | CockroachDB, YugabyteDB |

## Isolation levels and retries

The word "SQL" does not tell you how isolated your transactions are, and the defaults differ more than between ordinary databases:

| Database | Default isolation |
|---|---|
| CockroachDB | [`SERIALIZABLE`](https://www.cockroachlabs.com/docs/stable/read-committed); `READ COMMITTED` can be chosen |
| Spanner | [Serializable](https://docs.cloud.google.com/spanner/docs/isolation-levels), with external consistency; repeatable read can be chosen |
| TiDB | [Snapshot isolation](https://docs.pingcap.com/tidb/stable/transaction-isolation-levels), under the name `REPEATABLE READ` |
| YugabyteDB (SQL) | [Snapshot isolation](https://docs.yugabyte.com/stable/explore/transactions/isolation-levels/) in older or hand-made installations; read committed in new ones from v2025.2 deployed with its own tools |
| Aurora DSQL | [Snapshot isolation](https://docs.aws.amazon.com/aurora-dsql/latest/userguide/working-with-concurrency-control.html) |

Snapshot isolation still allows [write skew](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md). If your rule covers several rows, check what you have.

The stronger levels have a visible effect: **transactions fail and must be repeated**. PostgreSQL does that too at `SERIALIZABLE`, but few applications use it. Here it is daily life. Two transactions that collide cannot always both be saved, and the loser gets SQLSTATE `40001`. The code must then run the **whole transaction again**, from its first read, because the values it calculated with are old. Four rules:

- Put every transaction into a function and call it in a loop with a limit, a growing pause and some randomness, as for [any retry](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md).
- Nothing in the function may have an effect outside: no email, no call to a payment service.
- Keep transactions short. The longer one lives, the more others it meets.
- A lost connection during `COMMIT` means "unknown", as always. An [idempotency key](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md) in the same transaction makes the repetition safe.

## Work goes to the data

"Sum of all balances" touches every range. If all rows travelled to the gateway, one node and its network would be the limit. So the plan is cut into parts. Each node with ranges of the table sums *its own* rows and sends one number. The gateway adds the numbers. This is **distributed execution**: move the calculation, not the rows.

Joins are harder, because matching rows may be on different nodes. If one side is small, it is sent to all nodes. If both are large, both are redistributed by the join key, and that is a lot of network. If both tables have the join key at the start of their primary key, matching rows may already be neighbours.

A distributed SQL database is made for many small transactions. A report over terabytes also works, but it competes with them for the same machines. Column storage in separate [specialised systems](https://sanoy24.github.io/system-design-academy-site/specialized-databases/index.md) does that better. TiDB, for example, offers extra [column-oriented replicas](https://docs.pingcap.com/tidb/stable/tidb-architecture) for it.

## Hot ranges

Splitting helps if the load has many keys. It does not help if all the load goes to **one end**.

Take a primary key that counts up, or begins with the time. Every new row is greater than all others. So every insert goes to the **last range**, to one leaseholder on one machine. The range splits, and now the inserts go to the new last one. With 30 machines you have the insert speed of one.

| Key | Where inserts go | Price |
|---|---|---|
| Number that counts up, timestamp, UUID v7 | One range | None for reads by time |
| Random, such as UUID v4 | Everywhere | No order; neighbours in time are scattered |
| Bucket + number, bucket = hash(number) mod 16 | 16 places | A read by time must ask 16 places |

Many people miss UUID v7 here. It is recommended for PostgreSQL, *because* it is [ordered by time](https://www.rfc-editor.org/rfc/rfc9562) and fills an index at its end. In a database that is cut by key order, the same property makes the hot spot. The bucket variant has a built-in form in CockroachDB, the [hash-sharded index](https://www.cockroachlabs.com/docs/stable/hash-sharded-indexes). TiDB has [`AUTO_RANDOM`](https://docs.pingcap.com/tidb/stable/auto-random). YugabyteDB [hashes the first key column by default](https://docs.yugabyte.com/stable/api/ysql/the-sql-language/statements/ddl_create_table/), so counting keys are spread and range reads on them are not cheap.

Do not forget the **secondary indexes**. A random primary key does not help if there is an index on `created_at`.

And one row that everybody updates stays hot in any system. A range can be split between rows, not inside one. [Hot spots](https://sanoy24.github.io/system-design-academy-site/hot-spots/index.md) treats such keys.

## A database over several regions

[Multi-region systems](https://sanoy24.github.io/system-design-academy-site/multi-region/index.md) gave the hard limit: a write that must survive the loss of a region has to reach another region before it is confirmed. A **global database** does not remove it. It lets you choose, table by table and in SQL, who pays. The words below are CockroachDB's. Spanner has similar choices under other names.

**The survival goal** says what the database must survive.

- *Zone failure* (the default): the voting replicas are in one region, in different zones. Writes are fast there. If the region fails, its data is unavailable until it returns.
- *Region failure*: a majority must reach over regions, [at least three of them](https://www.cockroachlabs.com/docs/stable/multiregion-survival-goals). Every write waits for the round trip to the nearest other region.

**The table locality** says where data is close.

- *Regional by row*: each row has a home region, in a hidden column. For customers, orders, accounts. Users near their own row are fast.
- *Regional by table*: the whole table has one home.
- [*Global*](https://www.cockroachlabs.com/docs/stable/table-localities): every region can read the current value locally, and writes are slow. For prices, currencies, settings: read all the time, changed seldom.

How can a global table be current everywhere without a question to the leader? By a use of time that is almost a trick. A write gets a timestamp **in the future**, far enough away that all regions have the value before that moment comes. The writer waits until the moment has passed. Readers never wait. It is commit wait again, made longer on purpose.

**Stale reads.** A read of the state five seconds ago can be answered by the *nearest* replica, since the past no longer changes. This is a **follower read**. It is consistent, one snapshot over all tables, only not the newest. In CockroachDB such a read must be [at least 4.2 seconds old](https://www.cockroachlabs.com/docs/stable/follower-reads). Spanner advises a staleness of [at least 10 seconds](https://docs.cloud.google.com/spanner/docs/timestamp-bounds) to get the benefit. For a product page or a report that is fine. For deciding whether an account can pay, it is not.

Take regions that are 60 ms apart, with a user in region 2. As an example, count only the trips between regions:

| Operation | Zone survival | Region survival |
|---|---|---|
| Read own row, home region 2 | 0 ms | 0 ms |
| Write own row, home region 2 | 0 ms | 60 ms |
| Read a row whose home is region 1 | 60 ms | 60 ms |
| The same as a stale read | 0 ms | 0 ms |
| Write a row whose home is region 1 | 60 ms | 120 ms |

The last line is 60 to the leaseholder and back, plus 60 for its majority. A `UNIQUE (email)` over a table that is regional by row needs one more look: is this email already used in *another* region? Each insert has to ask everywhere. Generated IDs avoid the question.

## Build it

### Three clocks, one promise

Save this as `clocks.py`. No clock is wrong by more than 5 ms. Ana writes. When she has her answer, she tells Bo, and he writes to another row on another server.

```python
import random

E = 5.0            # no clock is wrong by more than this (ms)

def run(rng, mode):
    """Bo writes after he has seen Ana's write on his screen."""
    error = [rng.uniform(-E, E) for _ in range(3)]
    now = 1000.0                          # true time
    ana = now + error[0]                  # server 0 stamps Ana
    if mode == "commit wait":
        ana += E                          # the latest it can be
        while now + error[0] - E <= ana:  # surely in the past?
            now += 0.1
    now += rng.uniform(0.1, 3)            # she tells him
    bo = now + error[1]                   # server 1 stamps Bo
    if mode == "commit wait":
        bo += E

    # 1. Read Ana's row from server 2. Is her write visible?
    read_at = now + error[2]
    if mode == "commit wait":
        read_at += E
    restart = False
    if mode == "window" and read_at < ana <= read_at + 2 * E:
        read_at, restart = ana, True      # unsure: go up, read again
    missing = ana > read_at

    # 2. Can any snapshot show Bo's write without Ana's?
    reversed_order = bo < ana
    return missing, restart, reversed_order

for mode in ("plain clocks", "window", "commit wait"):
    rng = random.Random(7)
    results = [run(rng, mode) for _ in range(10_000)]
    missing, restarts, reverse = (sum(r) for r in zip(*results))
    print(f"{mode:<12} write missing {missing:>4}  "
          f"read again {restarts:>4}  order reversed {reverse:>4}")
```

```text
plain clocks write missing 3696  read again    0  order reversed 3714
window       write missing    0  read again 3696  order reversed 3714
commit wait  write missing    0  read again    0  order reversed    0
```

- **Plain clocks:** in more than a third of the runs, a reader who starts *after* Ana's write was confirmed does not see it. This is why timestamps from ordinary clocks are not enough.
- **Window:** nobody misses a write any more. The reader noticed the uncertain value and read again, in exactly those cases. But Bo's write still has the lower timestamp as often as before. A snapshot between the two shows the answer without the question.
- **Commit wait:** both problems are gone, and nobody reads twice. Ana waited until her timestamp was certainly past, about 2 × 5 = 10 ms in the worst case.

The window is `2 * E` wide, because one clock can be 5 ms ahead and the other 5 ms behind. That is what a "maximum offset" means. Try what happens with a window of `E`: some writes are missing again. **A limit that is set too low is worse than an honest large one.**

### Which range gets the inserts?

Save this as `keys.py`. It fills a table with 20,000 keys, cuts it into 16 equal ranges, and sends 20,000 more.

```python
import hashlib
import random
from bisect import bisect_right

RANGES, WRITES = 16, 20_000

def hottest(first, later):
    """Split where the first keys lie, then write the later ones."""
    first = sorted(first)
    step = len(first) // RANGES
    borders = first[step::step][:RANGES - 1]
    load = [0] * RANGES
    for key in later:
        load[bisect_right(borders, key)] += 1
    return max(load) / len(later)

def bucket(n):
    return hashlib.sha256(str(n).encode()).digest()[0] % RANGES

rng = random.Random(1)
old, new = range(WRITES), range(WRITES, 2 * WRITES)
cases = {
    "sequential number": (old, new),
    "random (UUID v4)": ([rng.getrandbits(122) for _ in old],
                         [rng.getrandbits(122) for _ in new]),
    "bucket + number": ([(bucket(n), n) for n in old],
                        [(bucket(n), n) for n in new]),
}
for name, (first, later) in cases.items():
    print(f"{name:<18} hottest range takes "
          f"{hottest(first, later):.0%} of the writes")
```

```text
sequential number  hottest range takes 100% of the writes
random (UUID v4)   hottest range takes 7% of the writes
bucket + number    hottest range takes 13% of the writes
```

With 16 ranges, perfect would be about 6%. Random keys come close. The buckets are not perfect, because each bucket fills at its end and the borders do not lie exactly between buckets, but the load is spread. With counting keys all other machines wait.

### A real cluster

Three CockroachDB nodes, each pretending to be in another region. Save this as `compose.yaml` in an empty folder:

```yaml
name: rangedemo
x-roach: &roach
  image: cockroachdb/cockroach:v26.4.3
services:
  roach1:
    <<: *roach
    command: start --insecure --join=roach1,roach2,roach3
      --advertise-addr=roach1 --cache=256MiB
      --locality=region=north
  roach2:
    <<: *roach
    command: start --insecure --join=roach1,roach2,roach3
      --advertise-addr=roach2 --cache=256MiB
      --locality=region=south
  roach3:
    <<: *roach
    command: start --insecure --join=roach1,roach2,roach3
      --advertise-addr=roach3 --cache=256MiB
      --locality=region=west
```

(`--insecure` means no passwords and no encryption: for a test on your own machine only. A test cluster needs no licence key for the first seven days.)

```bash
docker compose up -d
docker compose exec roach1 cockroach init --insecure
docker compose exec roach1 cockroach sql --insecure
```

The last command opens a SQL prompt. Make a table and cut it by hand at two keys, because 3,000 rows would never fill a range:

```sql
CREATE TABLE account (id INT PRIMARY KEY, name STRING,
  balance INT NOT NULL CHECK (balance >= 0));
INSERT INTO account SELECT n, 'user ' || n::STRING, 100
  FROM generate_series(1, 3000) n;
ALTER TABLE account SPLIT AT VALUES (1000), (2000);
SELECT start_key, lease_holder_locality AS leaseholder, replicas
  FROM [SHOW RANGES FROM TABLE account WITH DETAILS];
```

After a minute, one run gave this. The leaseholders vary:

```text
   start_key   | leaseholder  | replicas
---------------+--------------+-----------
  <before>     | region=north | {1,2,3}
  …/1/1000     | region=west  | {1,2,3}
  …/1/2000     | region=west  | {1,2,3}
```

One table, three Raft groups, two machines in charge. Now `EXPLAIN ANALYZE SELECT count(*), sum(balance) FROM account;`. These lines are from a longer output, and the numbers vary:

```text
  distribution: full
  rows decoded from KV: 3,000 (124 KiB, 2 gRPC calls)
  DistSQL network usage: 232 B (3 messages)
  sql nodes: n1, n2
```

Two nodes read 124 KiB from their own ranges, and 232 *bytes* crossed the network for the result. The work went to the data.

**A transaction over two ranges.** Trace a transfer from user 1 to user 2500, and look for the commit:

```sql
SET tracing = on;
BEGIN;
UPDATE account SET balance = balance - 30 WHERE id = 1;
UPDATE account SET balance = balance + 30 WHERE id = 2500;
COMMIT;
SET tracing = off;
SELECT message FROM [SHOW TRACE FOR SESSION]
  WHERE message LIKE '%EndTxn(%' OR message LIKE '%explicit%';
```

Shortened, with IDs that vary:

```text
flushing 2 buffered requests in batch: Put [.../1/1/0],
  Put [.../1/2500/0], EndTxn(commit)
executing Put [.../1/1/0], EndTxn(parallel commit)
making txn commit explicit: ... stat=STAGING
```

This is the protocol from above. The gateway held both writes back until the commit, which is [current behaviour at this isolation level](https://www.cockroachlabs.com/docs/stable/architecture/transaction-layer), and then sent both together with the end of the transaction. The record was `STAGING` first. "Making it explicit" is the step after the client had its answer.

**A conflict.** Open a second prompt. Prompt 1 takes out 10 euros in two steps, and prompt 2 takes out 5 in between:

```text
prompt 1                         prompt 2
BEGIN;
SELECT balance FROM account
  WHERE id = 1;     -- 70
                                 UPDATE account
                                   SET balance = balance - 5
                                   WHERE id = 1;
UPDATE account SET balance = 60
  WHERE id = 1;     -- 70 - 10
COMMIT;
```

```text
ERROR: restart transaction: TransactionRetryWithProtoRefreshError:
  WriteTooOldError: write for key ... too old
SQLSTATE: 40001
```

Prompt 1 wanted to write a value calculated from an old balance. The database refused, and the balance is 65. Now repeat it with `BEGIN ISOLATION LEVEL READ COMMITTED;`. Prompt 1 reads 65 and writes 55. Both succeed, and the balance is 55 where 50 would be right: the 5 euros of prompt 2 came back without a message. **The retry error is not the problem. It is the protection.**

**A dead machine.** Leave the prompt. Kill a node that is the leaseholder of the last range, here `roach3`, and ask for a row in it:

```bash
docker compose kill roach3
docker compose exec roach1 cockroach sql --insecure \
  -e "SELECT balance FROM account WHERE id = 2500"
```

In three trials the answer came after 3 to 4 seconds, of which about 1.3 were the start of the client. The lease had to pass to another replica. No error, only a slow answer. Kill `roach2` as well, and an `UPDATE` of that row hangs: one of three replicas is no majority.

**Regions.** Start all nodes again. Two statements make a table regional, and one changes the survival goal:

```sql
CREATE DATABASE shop PRIMARY REGION north REGIONS south, west;
USE shop;
CREATE TABLE users (id UUID PRIMARY KEY
  DEFAULT gen_random_uuid(), name STRING) LOCALITY REGIONAL BY ROW;
ALTER DATABASE shop SURVIVE REGION FAILURE;
INSERT INTO users (name) VALUES ('Ana');
```

Insert `Bo` from a prompt on `roach2`, and select the hidden column:

```text
  crdb_region | name
--------------+-------
  north       | Ana
  south       | Bo
```

Each row got the region of the gateway through which it came. Clean up with `docker compose down -v`.

## Worked example: three companies ask

**A shop.** 300 GB, 500 writes per second at peak, customers in one country. A failover of a minute is acceptable.

One PostgreSQL server with a [synchronous standby](https://sanoy24.github.io/system-design-academy-site/replication/index.md) does this with a lot of room. A distributed database would make each statement slower, need at least three machines, and bring retry errors into every part of the code. It would solve a problem that the shop does not have. **Stay.**

**The payment company from the beginning.** 12 TB, 25,000 writes per second, growing. It must lose no confirmed payment if a region fails. Its three regions are 15 ms apart (round trip).

- *Size.* To survive a region failure with the settings above, assume 5 replicas: 60 TB in total. With 4 TB of data per machine, 15 machines, five in each region, and disks with room above that.
- *Commit.* One round between regions, 15 ms, with parallel commits. With plain two-phase commit it would be 30.
- *A payment.* It reads two accounts and writes two accounts and one entry. Written as five statements from a gateway in the wrong region, this is 5 × 15 + 15 = 90 ms. As one statement with a common table expression, 15 + 15 = 30 ms.
- *Keys.* The entries have a counting number today. It becomes a random ID, with a bucketed index for "latest first".
- *The company's own account* gets one update per payment. At 25,000 per second on one row, with a lock of 15 ms, the row allows 1,000 ÷ 15 ≈ 67 per second. This cannot work. It must be entries that are summed up later.

The size, the writes and the region rule all speak for distributed SQL. **But the last two points are changes in the application,** and they cost more time than the move itself. A test with real traffic must come first.

**A sensor platform.** 200,000 measurements per second, never changed, read as averages per hour. It needs no transactions over several rows. A [time-series or column store](https://sanoy24.github.io/system-design-academy-site/specialized-databases/index.md) is many times cheaper. **Something else.**

## Trade-offs

| Choice | You gain | You pay |
|---|---|---|
| One PostgreSQL server | Fast joins, small latency, all features, simple operation | One machine for all writes; failover |
| Your own shards | Full control, each shard an ordinary database | Routing, moving data and cross-shard work are yours |
| Distributed SQL | Growing by adding machines, automatic failover, ACID over all rows | Every write is a network round; retries; hot-key design |
| Key-value store | Even simpler growth | No joins, few transactions |

**When one PostgreSQL is better.** Large servers handle several terabytes and many thousands of transactions per second. As long as you fit, with room to grow, you get lower latency, extensions, a mature planner, and a system that many people can operate. "PostgreSQL-compatible" means that drivers and most statements work. It does not mean that every extension, lock command or trigger does. First use [indexes, caches and replicas](https://sanoy24.github.io/system-design-academy-site/database-scaling/index.md). Reasons to change are writes that no longer fit on one machine, and a requirement to survive a zone or region without losing a confirmed write *and* without a person acting. "We might grow" is not one.

## In real systems

**Google Spanner** is the original, a service in Google's cloud. It divides tables into [splits, by size and by load](https://docs.cloud.google.com/spanner/docs/schema-and-data-model), and warns in its own manual against keys that count up. Since the first paper, a second isolation level (repeatable read) has been added, which causes fewer aborts for applications that come from other databases.

**CockroachDB** speaks the PostgreSQL protocol. Its licence has changed: [since November 2024](https://www.cockroachlabs.com/enterprise-license-update/) there is no free core edition any more. The full product is free for companies with less than 10 million dollars of yearly revenue, and such free clusters must [send usage data](https://www.cockroachlabs.com/docs/stable/licensing-faqs) or are slowed down. Read the licence before you plan with it.

**YugabyteDB** uses PostgreSQL's own code for its SQL layer, over a store of tablets with Raft. Its database is [open source under Apache 2.0](https://github.com/yugabyte/yugabyte-db). Its manual explains the [read restart error](https://docs.yugabyte.com/stable/architecture/transactions/read-restart-error/), the uncertainty window as an application sees it.

**TiDB** speaks the MySQL protocol, is under [Apache 2.0](https://github.com/pingcap/tidb), and separates the parts: stateless SQL servers, storage servers (TiKV) with one Raft group per Region, and the placement driver, which keeps the range directory, moves Regions and is the timestamp oracle.

**Amazon has three products with similar names**, and only two of them spread writes:

- *Aurora* is **not** distributed SQL. It has [one writer instance](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Concepts.AuroraHighAvailability.html) and up to 15 readers over shared storage, and each write goes to six storage nodes in three zones. Storage and reads grow. All writes pass through one machine.
- *Aurora PostgreSQL Limitless Database* adds [routers and shards](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/limitless-architecture.html). You choose the shard key. The routers handle distributed transactions, up to repeatable read and [not serializable](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/limitless-reqs-limits.html).
- *Aurora DSQL* is a separate, serverless system. It takes [no locks and checks for conflicts at commit](https://docs.aws.amazon.com/aurora-dsql/latest/userguide/working-with-concurrency-control.html); the loser gets a 40001. Its makers avoided two-phase commit by writing [each whole commit into one journal](https://www.allthingsdistributed.com/2025/05/just-make-it-scale-an-aurora-dsql-story.html), whatever rows it changes. A transaction may change [at most 3,000 rows and last 5 minutes](https://docs.aws.amazon.com/aurora-dsql/latest/userguide/CHAP_quotas.html), and long batch jobs must be cut into pieces.

## Common mistakes

**Moving the application without changing it.** Loops of single statements, counting keys and missing retries turn a fast system into a slow one.

**Repeating only the last statement after a 40001.** The whole transaction must run again, with new reads.

**Assuming that "serializable" means "in real order".** With hybrid clocks, unrelated writes can appear reversed in a snapshot.

**Believing that hybrid clocks need no clock care.** They need NTP on every machine, with an alarm on the offset.

**Taking a size, a default or a licence from an old article.** In this chapter alone, three products changed one of them within about two years.

**Expecting that three regions make things faster.** They make them survive. Fast is only what is near.

**Choosing zone survival and calling the database "global".** If its region fails, that data is gone until it returns.

## Exercises

### 1. Count the ranges

A table has 40 million rows of 1 KB and two secondary indexes with entries of 50 bytes. Ranges hold at most 512 MiB, and there are three replicas. How many ranges are there at least? How many ranges does one `INSERT` write to? And an `UPDATE` of a column that is in no index?

<details><summary>Solution</summary>

Rows: 40 GB ÷ 0.537 GB ≈ 75 ranges. Each index: 2 GB ÷ 0.537 GB ≈ 4 ranges. Together about 83, and more in practice, since ranges are split and not always full. With three replicas, about 250 copies.

An `INSERT` writes to three ranges: the row and one entry in each index. So it is a distributed transaction. The `UPDATE` touches only the row: one range, no two-phase commit.

</details>

### 2. Which guarantee is missing?

An online game stores "player X bought the key" (row 1) and "player X opened the door" (row 2), in this order, through two different servers. A nightly job reads a snapshot "as of 03:00" and reports players who opened the door without a key. It sometimes finds one. The database is CockroachDB, and all clocks are within the limit. What happened? Give two repairs.

<details><summary>Solution</summary>

A causal reverse. The two writes are in different ranges, and the second got the lower timestamp from a server whose clock was behind. A snapshot between the two shows the door without the key. Serializability allows it.

Repair 1: let the second transaction *read* the first row before it writes. In any serial order it must then come after the purchase, and its timestamp is higher. This is also the right check in itself: may this door be opened? Repair 2: put both facts into one transaction, or into the same row. Raising the maximum offset does not help, because the window concerns reads of the same row.

</details>

### 3. Repair the keys

In `keys.py`, add a case for keys of the form (tenant, number) with 200 tenants of equal size and a number that counts up. Predict the load of the hottest range. Then give one tenant half of all writes. Run both.

<details><summary>Solution</summary>

~~~python
tenants = lambda rows: [(rng.randrange(200), n) for n in rows]
big = lambda rows: [
    (0 if rng.random() < 0.5 else rng.randrange(200), n)
    for n in rows]
cases["tenant + number"] = (tenants(old), tenants(new))
cases["one big tenant"] = (big(old), big(new))
~~~

Add the lines before the loop. In our run the first case gave 7%: each tenant grows at its own end, and 200 ends are spread over 16 ranges. The second gave 56%. The big tenant's new rows are all at *its* end, in one range, which it shares with a few small tenants, although it already filled about eight ranges. A tenant at the front of the key spreads the load only as far as the tenants are similar in size. For the big one, add a bucket after the tenant.

</details>

### 4. Choose the localities

A travel site has regions in Europe, America and Asia. Say which locality you would choose for: users, bookings, currency rates (updated each minute, read by every request), and hotels (500,000, owned by partners all over the world, read from everywhere, with changing free rooms). Which operations stay slow?

<details><summary>Solution</summary>

*Users:* regional by row, home where they live. *Bookings:* regional by row, with the home of the hotel or of the user. The hotel is better, because the booking and the number of free rooms change in one transaction. *Currency rates:* global. A slow write each minute is no problem. *Hotels:* split it. Descriptions are read everywhere and seldom change: a global table, or a stale read. Free rooms: regional by row, home of the hotel.

Slow: a European who books in Asia pays at least one trip between continents. That cannot be avoided without the risk of selling a room twice, but it is one trip per booking, not one per page.

</details>

## Check your understanding

```quiz
? Why can a distributed SQL database with 100 machines take more writes than one Raft group with 100 members?
- Raft gets faster when a leader has more followers :: Each write must then be sent to more members. It gets slower.
+ Its data is cut into many groups with different leaders :: Yes. Each range has its own log and leaseholder, so many machines accept writes at once.
- It confirms writes before a majority has saved them :: Then a crash could lose confirmed data. Each range waits for its majority.
- Its machines share the same disks :: Each node has its own storage. Shared storage is the idea of Aurora.
! How many logs are there?
@ ranges

? An INSERT into a table with three secondary indexes is much slower than in PostgreSQL. What is the main reason?
- SQL has to be translated into the language of the cluster :: Planning takes little time compared with the network.
- Three copies of the row have to be written to disk :: That applies to a table without indexes as well.
+ It has become a transaction over several ranges :: Right. The row and each index entry lie in different ranges: four Raft groups and one atomic commit over them.
- Each index has to be sorted again after an insert :: The entries go directly to their place in the sorted map.
! Where does the entry for an email address lie?
@ secondary-indexes

? In parallel commits, a gateway dies after it has written the record as STAGING. A reader finds one of the intents. How does it learn the result?
- It waits until the gateway has been started again :: Nothing in the protocol depends on the return of that machine.
- It asks the other nodes and takes a majority vote :: Replicas of one range vote on entries, not on the fate of a transaction.
- It takes STAGING as aborted, because it is not COMMITTED :: The client may already have been told that the payment succeeded.
+ It checks whether all writes on the record's list are there :: Yes. If all are there, the transaction is committed. If one is missing, it can be prevented and aborted.
@ parallel-commits

? What do CockroachDB's hybrid clocks NOT give that Spanner's TrueTime does?
- One serial order of all transactions :: At its default level CockroachDB gives this. The question is which order.
+ That unrelated writes are ordered as they really happened :: Right. If the first has ended before the second begins, Spanner's timestamps show it. A hybrid clock knows only what messages told it.
- That a read sees finished writes to the same row :: The uncertainty window takes care of this, if clocks are within the limit.
- Consistent snapshots over several tables :: Both give this. A snapshot just may contain a reversed pair.
! Think of two rows and a phone call.
@ truetime-and-hlc

? A cluster reports an error 40001 for 2% of all transactions. What should the application do?
% Scenario
- Send the failed statement again on the same connection :: The transaction is already over, and its earlier reads are old.
- Switch to READ COMMITTED for everything, since then the errors stop :: The conflicts remain, and some now destroy updates in silence.
- Report the error to the user, because the data may be damaged :: Nothing was written. It is the normal answer to a conflict.
+ Run the whole transaction again, with a limit and a pause :: Yes. New reads give correct values. If the rate rises, look for a hot row or long transactions.
@ retries

? A team replaces its counting key by UUID v7 to remove a hot range at inserts. What is the effect?
- The load is spread evenly over all ranges :: That is what UUID v4 does, at the price of any order.
+ Almost none: new v7 keys still go to the end :: Yes. They begin with the time. This order is useful in one PostgreSQL server, and harmful where ranges are cut by key.
- Inserts are spread, but reads by ID get slow :: A read by complete ID is fast in any case.
- The table is split more often, which solves the problem :: After each split the new keys all go to the last part again.
! Sort ten new v7 values. Where do they lie among the old ones?
@ hot-ranges

? A database runs over three regions with the goal of surviving a zone failure. The region that is home to European customers goes down completely. What happens to their rows?
% Scenario
- Another region takes over after an election :: The voting replicas are all in the lost region, so no majority exists elsewhere.
- They can be read and written as usual, only slower :: That would need the goal "region failure", and slower writes on all other days.
+ They are unavailable until the region returns :: Yes. That was the choice: fast local writes instead of survival.
- They are deleted, and must be restored from a backup :: The data is still in the region. It cannot be reached.
@ survival-goals

? Your company runs a 400 GB PostgreSQL server at 20% load. Management wants "a modern distributed database, to be safe". Write a short answer: what would get worse, and which facts would change your mind?
% Short answer
= Every commit would need a network round, statements to distant leaseholders would be slower, transactions would fail with 40001 and need retries, some extensions and features would be missing, and at least three machines must be operated. Safety against the loss of a machine is available today with a synchronous standby, automatic failover and tested backups. I would change my mind if measured growth shows that writes will no longer fit on one large server, or if there is a real requirement to survive a zone or a region without data loss and without a person acting.
! Separate what a distributed database makes safer from what it makes slower.
@ when-not-to-use

? Someone says: "We use Aurora, so our writes scale with the number of instances." What is right?
- Yes, because each instance writes to its own part of the storage :: Aurora instances share one storage volume, and only one of them writes.
- Yes, up to 15 instances :: Up to 15 is the number of readers.
+ Only reads and storage grow, not writes :: Right. All writes go through one instance. Spreading them is the subject of Limitless Database and of DSQL, which are different products.
- No, because Aurora is a cache in front of PostgreSQL :: It is a database with its own storage layer.
@ aurora
```

## Summary

- A **distributed SQL** database is one sorted map, cut into **ranges**. Each is a consensus group with its own **leaseholder**, so many machines take writes at once. Splitting and moving ranges is automatic.
- A **gateway** routes each statement to leaseholders. The cost is counted in round trips, and every secondary index adds a range.
- A transaction over ranges leaves **write intents** and decides by one **transaction record**. **Parallel commits** do it in one round.
- One snapshot needs one order in time: a **timestamp server**, **TrueTime with commit wait**, or **hybrid clocks with an uncertainty window**. The last does not keep the real order of unrelated writes.
- Default isolation differs between products. Conflicts end in `40001`, and the whole transaction must be repeated.
- Counting keys make a **hot range**. Random or bucketed keys spread it.
- **Survival goals** and **table localities** choose who pays for distance. **Stale reads** are local and consistent, but old.
- If one server is enough, it is faster and simpler.

All of this keeps one promise: a single truth, for which every write pays with a trip to a majority. Some applications do not want to pay. They want to accept a write in every region at once, even while the regions cannot talk, and settle the differences later. What does "later" do when two people changed the same thing? That is the subject of [conflicts and CRDTs](https://sanoy24.github.io/system-design-academy-site/conflicts-crdts/index.md).

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can draw the way of an UPDATE from the client to a majority and back, and count the round trips
I can explain what a write intent and a transaction record are, and what a reader does when it meets them
I can explain why a STAGING transaction can already be committed, although nobody has written COMMITTED
I can compare the three ways to order transactions in time, and name what each one costs
I can tell the story of a causal reverse, and say why TrueTime prevents it
I can write the rules for a transaction that may have to be repeated
I can recognise a key that makes a hot range, also in a secondary index
I can choose a survival goal and a table locality, and estimate the latency of a read and a write
I can say why Aurora is not distributed SQL, and what Limitless and DSQL do differently
I can argue for one PostgreSQL server with numbers
```
