# Partitioning and Sharding

> What to try before sharding, how to choose a shard key, range, hash, directory and geographic sharding, resharding, and what gets harder afterwards.

Source: https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> The shard key decides everything: which queries stay on one server, and whether the load is spread or piles up.

An orders table has grown to two billion rows. The indexes no longer fit in memory, so lookups that took a millisecond now read from disk. Deleting last year's data takes a night and leaves the table as large as before. And the primary is writing as fast as it can, while the team adds replicas that change nothing, because [every replica does every write](https://sanoy24.github.io/system-design-academy-site/replication/index.md#read-replicas-do-not-scale-writes).

The way out is to cut the data into pieces. Cutting is easy. The hard part is choosing **where** to cut, because every query you run later either knows which piece to look in, or has to look in all of them.

## What you will learn

By the end of this chapter you should be able to:

- Partition a PostgreSQL table by range, list or hash, and read a plan to see whether partitions were skipped.
- Tell partitioning apart from sharding, and say what to try before sharding.
- Choose a shard key, and predict the effect of a bad one.
- Compare range, hash, directory and geographic sharding, and three ways to route requests.
- List what gets harder across shards: queries, joins, transactions, uniqueness, IDs and indexes.
- Recognise a hot shard, and move data between shards while the system keeps running.

You need [replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md), [indexing](https://sanoy24.github.io/system-design-academy-site/indexing/index.md) and [scalability](https://sanoy24.github.io/system-design-academy-site/scalability/index.md).

## Start with a library

A library with one room and one librarian works until the shelves are full and the queue reaches the door. You can reorganise the single room into labelled sections: history here, science there. A reader who wants history walks past the rest. This is partitioning.

Or you can open branches. Each holds part of the collection, with its own librarian and its own queue, so ten branches serve far more readers. But someone must now know which branch has which book. A reader who knows the author goes to one branch. A reader who asks "which books have a blue cover?" must visit all ten. This is sharding.

## Two ways to split

**Partitioning** splits one table into smaller pieces, called **partitions**, inside **one database server**. Queries see one table. The server decides which pieces to read.

**Sharding** splits data across **several database servers**, called **shards**. Each shard holds some of the rows and does the reads and writes for them. It is also called *horizontal partitioning across machines*.

| | Partitioning | Sharding |
|---|---|---|
| Where the pieces live | One server | Many servers |
| What grows | Manageability, some query speed | Storage, writes and reads |
| Joins and transactions | Work as before | Hard across shards |

Splitting by **rows** is *horizontal*. Splitting by columns or by whole tables onto different servers ("users here, billing there") is *vertical*. Vertical splitting is often the first step a company takes, and it runs out when one table alone is too big.

## Partitioning inside one database

### Three ways to divide

PostgreSQL calls this [declarative partitioning](https://www.postgresql.org/docs/18/ddl-partitioning.html). You declare a **partition key**, the column that decides where a row goes, and one of three methods:

| Method | A partition holds | Typical use |
|---|---|---|
| **Range** | Values between two bounds | Time: one month each |
| **List** | A listed set of values | Region or tenant group |
| **Hash** | Values whose hash has a given remainder | Spreading evenly with no natural order |

Start a server to follow along, then open `psql`:

```bash
docker run -d --name part -e POSTGRES_PASSWORD=pw postgres:18
# wait a few seconds
docker exec -it part psql -U postgres
```

An event table with one partition for each month of 2026, holding a million rows:

```sql
SET timezone = 'UTC';
CREATE TABLE event (
  id bigint GENERATED ALWAYS AS IDENTITY,
  user_id int NOT NULL,
  created_at timestamptz NOT NULL,
  kind text NOT NULL,
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

DO $$
BEGIN
  FOR m IN 0..11 LOOP
    EXECUTE format(
      'CREATE TABLE event_2026_%s PARTITION OF event
         FOR VALUES FROM (%L) TO (%L)',
      to_char(m + 1, 'FM00'),
      date '2026-01-01' + make_interval(months => m),
      date '2026-01-01' + make_interval(months => m + 1));
  END LOOP;
END $$;

CREATE INDEX ON event (user_id);
INSERT INTO event (user_id, created_at, kind)
SELECT (g % 50000) + 1,
       timestamptz '2026-01-01' + g * interval '31.536 seconds',
       (ARRAY['view','click','buy'])[g % 3 + 1]
FROM generate_series(0, 999999) g;
ANALYZE event;
```

The upper bound of a range is not included, so the month ends exactly where the next begins. The index is declared once on the parent, and PostgreSQL creates one on every partition.

### Pruning

**Partition pruning** is skipping partitions that cannot contain matching rows. [Read the plan](https://sanoy24.github.io/system-design-academy-site/query-optimization/index.md) to see it happen:

```sql
EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF, BUFFERS OFF)
SELECT count(*) FROM event
WHERE created_at >= '2026-03-10' AND created_at < '2026-03-11';
```

```text
 Aggregate (actual rows=1.00 loops=1)
   ->  Seq Scan on event_2026_03 event (actual rows=2740.00 loops=1)
         Filter: ((created_at >= '2026-03-10 00:00:00+00'...) AND ...)
         Rows Removed by Filter: 82192
```

(One long line is shortened.) Only March is read. Eleven months are not touched. Now a query that filters on something else:

```sql
EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF, BUFFERS OFF)
SELECT * FROM event WHERE user_id = 42;
```

```text
 Append (actual rows=20.00 loops=1)
   ->  Index Scan using event_2026_01_user_id_idx on event_2026_01 ...
         Index Cond: (user_id = 42)
   ->  Bitmap Heap Scan on event_2026_02 event_2 ...
   ...the same for every month, down to event_2026_12
```

All twelve partitions are searched, each through its own index, to find 20 rows. **A query that does not mention the partition key pays for every partition.** Twelve index lookups are cheap; a thousand are not, and the documentation warns that [too many partitions](https://www.postgresql.org/docs/18/ddl-partitioning.html#DDL-PARTITIONING-DECLARATIVE-BEST-PRACTICES) cost planning time and memory.

Pruning also works when the value is only known at run time, as in a prepared statement:

```sql
PREPARE q(timestamptz) AS SELECT count(*) FROM event
  WHERE created_at >= $1 AND created_at < $1 + interval '1 day';
SET plan_cache_mode = force_generic_plan;
EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF, BUFFERS OFF)
EXECUTE q('2026-03-10');
RESET plan_cache_mode;
```

The plan contains the line `Subplans Removed: 11`.

The filter must be on the key itself. `WHERE date_trunc('day', created_at) = ...` wraps the column in a function, and, as with [indexes](https://sanoy24.github.io/system-design-academy-site/indexing/index.md), the planner can no longer use it.

### Dropping old data

This is where partitioning pays most. Compare deleting January from an ordinary copy of the table with dropping January's partition:

```sql
CREATE TABLE event_plain AS SELECT * FROM event;
CREATE INDEX ON event_plain (created_at);
SELECT pg_size_pretty(pg_total_relation_size('event_plain'));
\timing on
DELETE FROM event_plain WHERE created_at < '2026-02-01';
\timing off
SELECT pg_size_pretty(pg_total_relation_size('event_plain'));
\timing on
DROP TABLE event_2026_01;
\timing off
```

In three runs, `DELETE 84932` took **32 to 76 ms**, and the table was **79 MB before and 79 MB after**, because deleted rows stay as dead versions until [vacuum](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md) reclaims them for reuse. `DROP TABLE` removed the same 84,932 rows in **3 to 8 ms** and gave the disk space back. At hundreds of millions of rows the difference is hours against moments.

`DROP TABLE` on a partition takes a strong lock on the parent for a moment. `ALTER TABLE ... DETACH PARTITION ... CONCURRENTLY` removes it from the table with a weaker lock and keeps it for archiving.

### What partitioning forbids

```sql
ALTER TABLE event ADD UNIQUE (id);
INSERT INTO event (user_id, created_at, kind)
VALUES (1, '2027-01-01', 'view');
```

```text
ERROR:  unique constraint on partitioned table must include all
        partitioning columns
DETAIL:  UNIQUE constraint on table "event" lacks column "created_at"
         which is part of the partition key.
ERROR:  no partition of relation "event" found for row
DETAIL:  Partition key of the failing row contains (created_at) =
         (2027-01-01 00:00:00+00).
```

Both matter. Each partition has its **own** index, so the database can only guarantee uniqueness inside one partition. A unique rule therefore has to include the partition key, which is why the primary key above is `(id, created_at)`. And somebody must create next month's partition **before** next month, or inserts fail. A `DEFAULT` partition catches strays, but rows that pile up there have to be moved out by hand.

List and hash look like this:

```sql
CREATE TABLE customer (id int, country text)
  PARTITION BY LIST (country);
CREATE TABLE customer_eu PARTITION OF customer
  FOR VALUES IN ('DE','FR');
CREATE TABLE customer_other PARTITION OF customer DEFAULT;

CREATE TABLE session (user_id int, data text)
  PARTITION BY HASH (user_id);
CREATE TABLE session_0 PARTITION OF session
  FOR VALUES WITH (MODULUS 4, REMAINDER 0);
CREATE TABLE session_1 PARTITION OF session
  FOR VALUES WITH (MODULUS 4, REMAINDER 1);
CREATE TABLE session_2 PARTITION OF session
  FOR VALUES WITH (MODULUS 4, REMAINDER 2);
CREATE TABLE session_3 PARTITION OF session
  FOR VALUES WITH (MODULUS 4, REMAINDER 3);
INSERT INTO session SELECT g, 'x' FROM generate_series(1,100000) g;

SELECT tableoid::regclass AS partition, count(*) FROM session
GROUP BY 1 ORDER BY 1;
EXPLAIN (COSTS OFF) SELECT * FROM session WHERE user_id = 42;
EXPLAIN (COSTS OFF) SELECT * FROM session WHERE user_id < 42;
```

The four partitions receive 25,126, 24,978, 24,971 and 24,925 rows. `user_id = 42` reads only `session_2`. `user_id < 42` reads **all four**, because a hash scatters neighbouring values on purpose. That is the trade between range and hash, and it returns below. Remove the server with `docker rm -f part`.

## Sharding: many servers

Partitioning leaves one machine doing all the work. Sharding gives each piece its own machine, usually each with its own [replicas](https://sanoy24.github.io/system-design-academy-site/replication/index.md). Ten shards can take about ten times the writes, **if** the load spreads evenly and most requests touch one shard. Both conditions depend on your choices.

```mermaid
flowchart TB
  A["Application"] --> R["Router:<br/>which shard?"]
  R --> S1[("Shard 1<br/>primary + replicas")]
  R --> S2[("Shard 2<br/>primary + replicas")]
  R --> S3[("Shard 3<br/>primary + replicas")]
```

1. A request arrives with some value, such as a customer ID.
2. The router turns that value into a shard.
3. Only that shard does the work. The others are free for other requests.

### Try these first

Sharding is hard to undo and makes every later change harder. Exhaust the cheaper options, roughly in this order:

1. **Fix queries and indexes.** A missing index often looks like a scaling problem.
2. **Buy a bigger machine.** Dull and effective.
3. **Cache** reads, and add **read replicas**, if reads are the problem.
4. **Remove data:** archive or drop old rows, move large files to object storage.
5. **Partition** the big tables.
6. **Split by function:** move a separate area, such as analytics or audit logs, to its own database.

Shard when **writes** or **data size** exceed what one primary can handle with room to spare, or when data must live in particular places. Start before the machine is full, since moving data needs spare capacity.

## The shard key

The **shard key** is the column (or columns) that decides a row's shard. Changing it later means moving nearly everything, so judge it on four things:

- **Cardinality**, the number of different values. A key with few values cannot be divided far. `country` gives you at most a few hundred pieces, and one country may hold half your users.
- **Spread** of data and traffic. High cardinality is not enough: if one customer sends 40% of requests, their shard takes 40%.
- **Query fit.** Your most frequent queries should contain the key. Then each goes to one shard.
- **Growth over time.** A key that only increases, such as a timestamp or a sequence number, sends all new rows to the same place under range sharding.

A good key for a business tool is often the **tenant** (the customer company): almost every query is about one tenant, and tenants do not join each other. Notion, for example, [sharded by workspace ID](https://www.notion.com/blog/sharding-postgres-at-notion). Keep related tables on the same key, so that a user's orders and order lines sit on the same shard. This is **colocation**, and it keeps joins and transactions local.

No key suits every query. A marketplace keyed by buyer makes "my orders" cheap and "orders for this seller" expensive. Choose for the queries that run most and matter most, and plan separately for the rest.

## Sharding strategies

### Range

Each shard owns a continuous range of keys: A to F here, G to M there. Scans over neighbouring keys touch few shards, and a full range can be split in two. The danger is uneven load, above all with increasing keys.

### Hash

The router hashes the key and uses the number to pick a shard. Keys that are next to each other land far apart, so load spreads even when keys increase. Range queries must now ask every shard. How to map hashes to shards so that adding one does not move everything is the subject of [consistent hashing](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md).

### Directory

A lookup table says where each key, usually each tenant, lives. You can place a huge customer on a shard alone and move one tenant without touching others. The price: the directory is consulted on every request, so it must be cached, replicated and never wrong. Caches of it go stale during a move.

### Geographic

The shard is chosen by where the user or the data belongs. Data stays near its users and can stay inside a legal boundary. Load follows population and time of day, users move, and anything global (a username that must be unique everywhere) needs a cross-region step. See [multi-region](https://sanoy24.github.io/system-design-academy-site/multi-region/index.md).

| Strategy | Good at | Weak at |
|---|---|---|
| Range | Range queries, splitting | Increasing keys |
| Hash | Even spread | Range queries |
| Directory | Control, moving one tenant | An extra system to keep right |
| Geographic | Latency, data residency | Even load, global queries |

These combine: a directory of tenants on top of hash buckets, or regions first and hash inside each.

## Who routes the request

- **The client library** knows the shard map and connects to the right shard itself. No extra hop. Every program, in every language, needs the logic and a current map.
- **A proxy** sits in front, speaks the database's protocol and forwards each query. Applications stay simple. The proxy adds a hop and must itself be replicated.
- **A coordinator** is a database node that takes the query, sends parts to the shards and combines the answers. The Citus extension for PostgreSQL works this way: the [coordinator routes a query to one worker or runs it across several](https://docs.citusdata.com/en/stable/get_started/concepts.html).

All three need the **shard map**, and all three must handle a map that changed a moment ago. A safe pattern is for a shard to refuse a key it no longer owns, so that a router with an old map learns and retries, instead of writing to the wrong place.

## Watch it work

The simulation starts with two shards and 60 orders. The shard key is the order number.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/*

Predict, then try:

1. With **Range**, press **New numbers**, then **Rising numbers** twice. Which shard takes the writes?
2. Switch to **Hash mod N** and repeat.
3. In both, press **Find one**, **Find a span** and **By product**. How many shards are asked?
4. Press **Add shard** under each of the three strategies, and compare how many orders move.

You should find that rising numbers make one range shard hot while hashing spreads them; that only the range strategy can answer a span from few shards; that a query not using the key always asks everyone, and one slow reply sets the time; and that hash mod N moves orders between the old shards too, while range splitting and fixed buckets move orders only to the new one.

## What gets harder

### Scatter-gather

A query without the shard key must be sent to every shard, and the answers combined. This is **scatter-gather**. It costs work on every shard, so adding shards does not add capacity for such queries.

It also hurts latency. The router waits for the **slowest** reply. Suppose each shard is slow 1% of the time, independently:

| Shards asked | Chance that at least one is slow |
|---|---|
| 1 | 1.0% |
| 10 | 9.6% |
| 50 | 39.5% |
| 100 | 63.4% |

A rare delay on one machine becomes the normal case for the whole query. This is **tail latency** amplification, described in [The Tail at Scale](https://research.google/pubs/the-tail-at-scale/) by two Google engineers.

Combining answers needs care too. "The newest 3 orders" means asking **each** shard for 3, then sorting the union. An average needs sums and counts from each shard, not averages. "Page 1,000" means each shard must return everything up to page 1,000.

### Joins

A join between rows on different shards must move data across the network. The usual answers: colocate by the same key; copy small, rarely changing tables (countries, plans) to every shard, which Citus calls [reference tables](https://docs.citusdata.com/en/stable/get_started/concepts.html); store a copy of the needed fields alongside the row; or do analytics in a separate system fed from all shards.

### Transactions

A [transaction](https://sanoy24.github.io/system-design-academy-site/transactions/index.md) on one shard works as always. A change that touches two shards, such as moving money between accounts on different machines, is not atomic by itself: one side can commit while the other fails. **Two-phase commit** can make it atomic, at a cost in speed and availability, and a **saga** undoes completed steps with compensating ones. Both are in [atomic commit](https://sanoy24.github.io/system-design-academy-site/atomic-commit/index.md) and [sagas](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md). Figma, when it sharded, [chose not to support atomic cross-shard transactions](https://www.figma.com/blog/how-figmas-databases-team-lived-to-tell-the-scale/) and made the application cope. Your first tool is still the shard key: put what must change together in the same place.

### Uniqueness and IDs

Each shard checks only its own rows. A `UNIQUE` on email means "unique on this shard". Options: make the unique column the shard key; keep a separate table, sharded by email, where each address is claimed first; or accept duplicates and clean up.

Auto-increment counters also repeat on every shard. Use instead:

- **UUIDs.** No coordination. Random ones scatter inserts across a B-tree; [time-ordered ones (version 7)](https://www.rfc-editor.org/rfc/rfc9562.html) avoid much of that.
- **Composite IDs** that contain a shard or machine number plus a time and a sequence. They are unique, roughly ordered, and can tell the router where to look.
- **A central ID service** handing out blocks of numbers. Simple, and one more thing that must be up.

### Secondary indexes

You shard by order number but search by product. Where is the index on product?

| | Local index | Global index |
|---|---|---|
| Contains | Only rows on its own shard | All rows, split by the indexed value |
| A write touches | One shard | The row's shard and the index's shard |
| A search touches | Every shard | One shard, then the rows' shards |
| Risk | Slow searches | Index briefly out of step |

A **local** index keeps writes cheap and makes searches scatter. A **global** index, itself sharded by product, makes searches direct, but each write now updates two machines. Doing both atomically needs a distributed transaction, so it is often updated a moment later, and searches can miss the newest rows.

## Hot shards

A **hot shard** receives far more than its share of load. Adding shards does not help if the load stays in one place.

| Cause | Sign | Remedy |
|---|---|---|
| Increasing key with ranges | The last shard takes all writes | Hash the key, or put something else first |
| One giant tenant | One shard busy, one tenant dominant | Give it its own shard, or split its data further |
| One popular key | One row read or written constantly | Cache it, or split the value |
| Time-based traffic | Heat moves around the day | Spread within each period |

Hashing spreads **different** keys. It does nothing for **one** key that everyone wants: a celebrity's post hashes to one place. Splitting such a key, for example by keeping a like count in 16 sub-counters and adding them when reading, trades cheap writes for dearer reads. [Hot partitions and hot keys](https://sanoy24.github.io/system-design-academy-site/hot-spots/index.md) goes further.

Watch each shard separately. An average over ten shards hides one that is at 100%.

## Resharding

**Resharding** is changing how data is divided: adding shards, splitting a full one, or moving a tenant.

### Why hash mod N is a trap

With `shard = hash(key) % N`, changing N changes the answer for most keys. A key stays only if its hash gives the same remainder both ways. Going from 4 to 5 shards, about one key in five does. The fix is to separate two decisions: hash into a **fixed, large number of logical shards** that never changes, and keep a small map from logical shards to servers. Adding a server changes only the map. Save as `moves.py`:

```python
import hashlib

def h(key):
    digest = hashlib.blake2b(key.encode(), digest_size=8).digest()
    return int.from_bytes(digest, "big")

KEYS = [h(f"user:{i}") for i in range(100_000)]

def moved(before, after):
    changed = sum(before(k) != after(k) for k in KEYS)
    return f"{changed / len(KEYS):6.1%}"

print("shards      hash mod N   1024 logical shards")
for n in (2, 4, 10, 20):
    # The map from 1024 logical shards to servers, before and after.
    old = [i % n for i in range(1024)]
    new = list(old)
    for _ in range(1024 // (n + 1)):     # the new server's share
        donor = max(range(n), key=new.count)
        new[new.index(donor)] = n
    plain = moved(lambda k: k % n, lambda k: k % (n + 1))
    fixed = moved(lambda k: old[k % 1024], lambda k: new[k % 1024])
    print(f"{n:>2} to {n + 1:<4}{plain:>10}{fixed:>15}")

print()
print("shards asked   chance that at least one reply is slow")
for n in (1, 10, 50, 100):
    print(f"{n:>12}   {1 - 0.99 ** n:.1%}")
```

```text
shards      hash mod N   1024 logical shards
 2 to 3        66.7%          33.3%
 4 to 5        80.2%          20.1%
10 to 11       90.9%           9.2%
20 to 21       95.3%           4.7%

shards asked   chance that at least one reply is slow
           1   1.0%
          10   9.6%
          50   39.5%
         100   63.4%
```

The new server needs about 1/(N+1) of the data for balance, and the logical-shard scheme moves just that. Mod N moves several times as much, and the gap widens as you grow. Notion used [480 logical shards on 32 databases](https://www.notion.com/blog/sharding-postgres-at-notion), 480 being divisible many ways. Too few logical shards limit how far you can grow; very many add bookkeeping.

**Splitting** is the range version: cut a full range at its middle key and move one half. Only that shard's data moves.

### Moving a shard while it is in use

```mermaid
flowchart TB
  A["1. Copy the existing rows"] --> B["2. Catch up: replay<br/>changes made meanwhile"]
  B --> C["3. Pause writes briefly,<br/>replay the rest, verify"]
  C --> D["4. Switch the map,<br/>resume writes"]
```

1. **Copy** a snapshot to the new shard, while the old one keeps serving. Record the log position first.
2. **Catch up** by replaying changes made since that position, using [logical replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md#how-changes-travel). Repeat until the gap is tiny.
3. **Pause** writes to this shard only, apply the last changes, and **verify** that both sides match.
4. **Switch** the shard map so that routers use the new shard. Keep the old copy until you are sure.

This is the same shape as building a [replica](https://sanoy24.github.io/system-design-academy-site/replication/index.md) and failing over to it. Vitess, a sharding system for MySQL, names the same stages: [copy, compare with VDiff, then switch traffic](https://vitess.io/docs/reference/vreplication/reshard/). Another route has the application **write to both** places and backfill the old rows, which Notion describes as double-write, backfill, verification and switch-over. Double writing has its own trap: one of the two writes can fail, or two writes can arrive in different orders.

Here are the four steps in miniature. Save as `move.py`:

```python
import random

random.seed(5)
source = {f"order:{i}": 1 for i in range(1000)}   # key -> version
target = {}
changes = []                      # the source's log of changes
owner = "source"

def write():
    """An application write, sent to whoever owns the shard."""
    db = source if owner == "source" else target
    key = f"order:{random.randrange(1100)}"
    if key in db and random.random() < 0.2:
        del db[key]
        value = None
    else:
        value = db[key] = db.get(key, 0) + 1
    if owner == "source":
        changes.append((key, value))

def differences():
    return sum(source.get(k) != target.get(k)
               for k in source.keys() | target.keys())

# 1. Copy, while writes continue.
start = len(changes)              # remember the log position first
for n, key in enumerate(list(source)):
    if key in source:
        target[key] = source[key]
    if n % 4 == 0:
        write()
print(f"after copy:     {differences():>3} keys differ,"
      f" {len(changes) - start} changes to replay")

# 2. Catch up: replay the log while writes still arrive.
applied = start
rounds = 0
while len(changes) - applied > 5:
    batch = changes[applied:]
    for key, value in batch:
        if value is None:
            target.pop(key, None)
        else:
            target[key] = value
    applied += len(batch)
    rounds += 1
    for _ in range(len(batch) // 4):
        write()
print(f"after catch-up: {differences():>3} keys differ,"
      f" {rounds} rounds, {len(changes) - applied} left")

# 3. Pause writes, apply the rest, and verify.
for key, value in changes[applied:]:
    if value is None:
        target.pop(key, None)
    else:
        target[key] = value
print(f"writes paused:  {differences():>3} keys differ")
assert differences() == 0

# 4. Switch the map, then let writes go on.
owner = "target"
for _ in range(50):
    write()
print(f"after switch:   {differences():>3} keys differ,"
      " all of them new writes on the target")
```

```text
after copy:     117 keys differ, 250 changes to replay
after catch-up:   3 keys differ, 3 rounds, 3 left
writes paused:    0 keys differ
after switch:    48 keys differ, all of them new writes on the target
```

Catch-up converges only because replaying is faster than new writes arrive (here four times faster). If it is not, the gap never closes, and you must slow the writes or copy faster. Note also the last line: once writes go to the new shard, going back means copying in the other direction, so decide in advance how you would.

## Build it: a tiny sharded store

Four SQLite databases stand for four shards. Save as `router.py`:

```python
import hashlib
import sqlite3

SHARDS = 4
dbs = [sqlite3.connect(":memory:") for _ in range(SHARDS)]
for db in dbs:
    db.execute("CREATE TABLE users (id INTEGER PRIMARY KEY,"
               " email TEXT UNIQUE, country TEXT)")

def shard_of(user_id):
    digest = hashlib.blake2b(str(user_id).encode(), digest_size=8)
    return int.from_bytes(digest.digest(), "big") % SHARDS

def add_user(user_id, email, country):
    shard = shard_of(user_id)          # the shard key is the user id
    dbs[shard].execute("INSERT INTO users VALUES (?, ?, ?)",
                       (user_id, email, country))
    return shard

def get_user(user_id):                 # one shard
    shard = shard_of(user_id)
    row = dbs[shard].execute(
        "SELECT email FROM users WHERE id = ?", (user_id,)).fetchone()
    return shard, row and row[0]

def scatter(sql, args=()):             # every shard
    return [row for db in dbs for row in db.execute(sql, args)]

countries = ["ET", "DE", "IN", "BR"]
for i in range(1, 1001):
    add_user(i, f"user{i}@example.com", countries[i % 4])
counts = [db.execute("SELECT count(*) FROM users").fetchone()[0]
          for db in dbs]
print("rows per shard:", counts)
print("user 42 (shard, email):", get_user(42))

newest = scatter("SELECT id FROM users WHERE country = ?"
                 " ORDER BY id DESC LIMIT 3", ("ET",))
print("rows the router received:", len(newest))
print("newest three in ET:", sorted(newest, reverse=True)[:3])

parts = scatter("SELECT sum(id), count(*) FROM users")
print("average of the shard averages:",
      round(sum(s / c for s, c in parts) / len(parts), 3))
print("correct average, from sums and counts:",
      sum(s for s, _ in parts) / sum(c for _, c in parts))

shard = add_user(1001, "user42@example.com", "ET")
print("a second user42@example.com was accepted, on shard", shard)
print("copies of that email:", len(scatter(
    "SELECT id FROM users WHERE email = ?", ("user42@example.com",))))
```

```text
rows per shard: [247, 252, 273, 228]
user 42 (shard, email): (2, 'user42@example.com')
rows the router received: 12
newest three in ET: [(1000,), (996,), (992,)]
average of the shard averages: 501.379
correct average, from sums and counts: 500.5
a second user42@example.com was accepted, on shard 1
copies of that email: 2
```

Look at three lines. Twelve rows crossed the network to show three. The average of averages is wrong, because the shards hold different numbers of rows. And `UNIQUE` did not stop a duplicate email, because the two rows are on different shards and each database checked only its own. (The shards here are asked one after another; a real router asks them at once.)

## Worked example: a chat service

A chat service stores messages: 50,000 new messages a second at peak, 1 KB each with indexes, kept for a year. The average over the day is 15,000 a second.

**Size.** 15,000 × 86,400 × 365 × 1 KB is about 473 TB a year, before replicas. One server is out of the question.

**Queries.** Nearly all are "the latest 50 messages in conversation X" and "add a message to conversation X". Occasionally "search my messages".

**Key.** `conversation_id`. High cardinality, present in the frequent queries, and each conversation's messages stay together. `user_id` would copy group messages to many shards. `message_time` would put all writes on one shard.

**Inside a shard**, partition by month and order by conversation and time, so old months can be dropped or moved to cheaper storage.

**Count.** Suppose one primary comfortably takes 5,000 writes a second and holds 5 TB. Writes need 10 shards; data needs about 95. **Data size decides**: plan about 100 servers, or fewer if old months move elsewhere. Use, say, 4,096 logical shards so that servers can be added in small steps.

**Left over.** A very large group is a hot key; watch for it and be ready to split it by time. Search scatters, so give it a separate search system, fed from the shards.

The numbers are examples. The method is the point: size, list the queries, choose the key, then count.

## In real systems

**Notion** moved from one PostgreSQL database to 480 logical shards on 32 databases, keyed by workspace, as its [write-up](https://www.notion.com/blog/sharding-postgres-at-notion) explains, including what they wished they had done earlier.

**Figma** first split by function, then sharded tables horizontally, and [separated logical sharding from the physical move](https://www.figma.com/blog/how-figmas-databases-team-lived-to-tell-the-scale/), so that each step could be tested and undone.

**Redis Cluster** divides all keys into [16,384 slots](https://redis.io/docs/latest/operate/oss_and_stack/reference/cluster-spec/), the fixed-logical-shard idea, taken up in the next chapter.

## Common mistakes

**Sharding too early.** You pay all of the costs for none of the benefit.

**Choosing the key from the schema, not the queries.** List the queries first.

**Range sharding on a timestamp or counter.** All new data goes to one machine.

**`hash(key) % number_of_servers`.** The first expansion moves most of your data.

**Forgetting that constraints became local.** Uniqueness, foreign keys and counters stop working across shards.

**Averaging metrics across shards.** The hot one disappears into the mean.

**No plan for moving data.** You will need it. Build and rehearse it while the shards are small.

## Exercises

### 1. Will it prune?

`event` is partitioned by `created_at`. Which of these can skip partitions? (a) `WHERE created_at >= '2026-06-01'` (b) `WHERE id = 500` (c) `WHERE user_id = 7 AND created_at >= now() - interval '1 day'` (d) `WHERE extract(month FROM created_at) = 3`

<details><summary>Solution</summary>

- (a) Yes: months before June are skipped.
- (b) No. `id` is not the partition key, so every partition is searched, even though `id` is part of the primary key.
- (c) Yes, down to the current month (or two), then the `user_id` index inside.
- (d) No. The column is wrapped in a function, so the planner cannot compare it with the partition bounds.

</details>

### 2. Choose a key

A food delivery service has orders with `order_id`, `customer_id`, `restaurant_id`, `city` and `created_at`. Customers track their orders, restaurants see their incoming orders, and all deliveries happen within one city. Choose a shard key.

<details><summary>Solution</summary>

`city`, or a finer region, is attractive: customer, restaurant and courier are all in it, so ordering is a single-shard transaction. But cardinality is low and cities differ hugely, so map cities to shards through a directory, and split the biggest city by district. `customer_id` spreads well but makes every restaurant screen scatter; `restaurant_id` does the reverse. Either of those needs a second copy or a global index for the other view. `created_at` is wrong: all current orders would be on one shard.

</details>

### 3. Tail latency

A search asks 40 shards. Each replies slowly 0.5% of the time. What fraction of searches are slow?

<details><summary>Solution</summary>

`1 - 0.995 ** 40` = 1 − 0.818 = about **18%**. One machine slow once in 200 requests becomes a search slow almost once in five.

</details>

### 4. Break the move

In `move.py`, move the line `start = len(changes)` to just **after** the copy loop. Predict what happens.

<details><summary>Solution</summary>

The changes made during the copy are never replayed, so keys that were written after they had been copied stay stale or wrongly present. The final check fails: `differences()` is not zero and the `assert` stops the program. The log position must be recorded **before** the copy begins. Replaying a change that the copy already contains is harmless here, because each change carries the whole new value.

</details>

### 5. A unique username

Users are sharded by `user_id`. Usernames must be unique. Design the sign-up.

<details><summary>Solution</summary>

Keep a `username` table sharded by the username itself, with it as primary key, so one shard can enforce uniqueness. Sign-up first inserts the name there with the new user ID; if that fails, the name is taken. Then it creates the user on the user's shard. The two writes are not atomic, so mark the claim as pending, confirm it afterwards, and expire pending claims whose user was never created. Make both steps safe to repeat.

</details>

## Check your understanding

```quiz
? What is the main difference between partitioning and sharding, as used here?
+ Where the pieces live: one server or many :: Yes. That is why sharding adds write capacity and makes cross-piece work hard.
- Partitioning splits columns, sharding splits rows :: Both usually split rows.
- Partitioning is by range, sharding is by hash :: Either can use ranges or hashes.
- Sharding copies all data to each server :: That is replication.
@ partitioning and sharding

? A table partitioned by month became slower for lookups by `customer_id` after partitioning. Why?
% Debugging
- Partitioning removed the index on `customer_id` :: An index on the parent is created on every partition.
+ Every partition is now searched :: Right. One index lookup became one per partition.
- Partitions are stored on slower disks :: Nothing about partitioning changes the disk.
- Rows must be copied between partitions for each query :: Reads do not move rows.
! Which column decides what can be skipped?
@ pruning

? Why is dropping a partition better than `DELETE` for removing a month of data?
- It can be undone more easily :: A dropped table is harder to get back than rows.
- It takes no lock at all :: It takes a strong lock on the parent, briefly.
+ It removes a whole table at once and frees its space, leaving no dead rows :: Yes. DELETE marks each row and the space stays.
- It skips the write-ahead log, so nothing is recorded :: The change is logged like any other schema change.
@ pruning

? Orders are range sharded by creation time across 8 shards. What will you see?
% Scenario
- Even load, since time moves steadily :: At any moment the newest values all fall in one range.
- Every write sent to all 8 shards :: Each row has one owner.
- The oldest shard taking the most writes :: New rows have new times.
+ Nearly all new writes on the shard that owns the latest range :: Right. It is hot while the others sit idle.
! Where does a row created right now belong?
@ shard key

? Which shard key is best for a business tool where almost every query is about one company's data?
+ The company (tenant) ID :: Yes, provided no single company is too big for a shard.
- The row's creation time :: It hot-spots, and one company's rows scatter over time.
- A random value per row :: It spreads well, but every company query must ask every shard.
- The country of the company :: Too few values, and very uneven.
@ shard key

? A query with no shard key runs on 50 shards, and each is slow 1% of the time. About how often is the query slow?
- 1% of the time, like one shard :: It needs all 50 replies, so any one of them can delay it.
+ About 40% of the time :: Right: 1 − 0.99⁵⁰ is about 39.5%.
- 50% of the time, one percent each :: Probabilities do not add this way; it is 1 − 0.99⁵⁰.
- 0.02% of the time, shared among 50 :: More shards make it more likely, not less.
! What is the chance that none of them is slow?
@ scatter-gather

? You go from 4 to 5 shards with `hash(key) % N`. About what share of keys moves?
- One fifth, the new shard's share :: That is what fixed logical shards would achieve.
- One quarter of them :: The remainders change for far more than that.
+ Four fifths of them :: Yes. A key stays only if both remainders match.
- All of them, without exception :: About one in five keeps its shard.
@ resharding

? While moving a shard, why record the log position before copying the rows?
- So that the copy can be done in one transaction :: The position does not change how the copy runs.
- To know which rows are already on the target :: The position is a place in the log, not a list of rows.
- To lock the source against writes :: Writes continue during the copy; that is the point.
+ So that every change made during the copy gets replayed :: Right. A later position would silently lose changes.
! What happens to a row changed after it has been copied?
@ resharding

? A `UNIQUE` constraint on email exists on every shard, yet two accounts have the same address. Why?
% Debugging
= Each shard enforces the rule only over **its own rows**. If users are sharded by something other than email, two rows with the same email can sit on different shards. Enforce it with a table sharded by email, or make email the shard key.
@ cross-shard constraints

? One product page gets half of all traffic, and its data is on one shard. You double the number of shards. What happens, and what would you do?
% Design challenge
! Can one key be in two places by hashing alone?
= Little changes: one key still maps to one shard, which keeps taking half the traffic. Spread that key itself: **cache** it, serve reads from **replicas**, or split a frequently written value into several sub-keys and combine them on read.
@ hot shards
```

## Summary

- **Partitioning** splits a table inside one server. **Pruning** skips partitions, only when the query uses the partition key. Dropping a partition is far cheaper than deleting rows.
- **Sharding** splits data across servers. Try indexes, hardware, caching, replicas and partitioning first.
- The **shard key** decides everything: cardinality, spread, query fit and whether it only increases.
- **Range**, **hash**, **directory** and **geographic** strategies trade range queries against even spread and control. A client library, proxy or coordinator routes.
- Across shards, queries **scatter-gather** and inherit the slowest reply; joins, transactions, uniqueness, IDs and secondary indexes all need design.
- Watch for **hot shards**. **Reshard** with fixed logical shards or splits, moving data by copy, catch-up, verify, switch.

Mod N moved most of the keys when one server was added, and fixed logical shards needed a map that someone has to keep. There is a family of methods in which the keys find their own server, and adding one moves only its share. That is [consistent hashing](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md), next.

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can partition a table and prove from a plan which partitions were read
I can say what to try before sharding and why
I can judge a shard key on cardinality, spread, query fit and growth
I can compare range, hash, directory and geographic sharding
I can explain why scatter-gather makes slow replies common
I can say what happens to unique constraints, joins and transactions across shards
I can recognise a hot shard and suggest a remedy for its cause
I can describe the steps of moving a shard without losing writes
```
