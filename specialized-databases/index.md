# Wide-Column, Graph and Time-Series Databases

> How wide-column, graph and time-series databases store data, when each one wins, and when PostgreSQL will do the job just as well.

Source: https://sanoy24.github.io/system-design-academy-site/specialized-databases/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Each of these databases is built for one shape of data. It pays off when your data has that shape and your scale needs it.

A chat service stores every message ever sent: billions of rows, always read as "the latest fifty in this room". A bank looks for fraud by asking whether two accounts are connected through any chain of shared phones, cards and addresses. A factory collects a temperature from each of 10,000 sensors every few seconds, and nobody ever changes a reading.

All three could go into a relational database, and for a long while that may be right. Yet each has a shape that general tables handle with effort: a huge sorted list, a web of connections, an endless stream. What does a database do differently when it is built for one of these shapes, and what does it stop doing?

## What you will learn

By the end of this chapter you should be able to:

- Design a wide-column table from its queries, with partition and clustering keys, and explain large partitions and tombstones.
- Say how a graph database stores connections, and judge when recursive SQL is enough.
- Explain how time-series databases use time chunks, compression, retention and downsampling, and why high cardinality hurts.
- For each of the three, say when it wins and when PostgreSQL will do.

You need [key-value and document stores](https://sanoy24.github.io/system-design-academy-site/key-value-document/index.md), especially modelling by access pattern, and [consistent hashing](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md). The [LSM tree](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md) returns here.

## Three rooms in a library

A library keeps its old newspapers in boxes, one row of shelves for each title, the boxes in date order. Ask for last week's issues of one paper and a librarian walks to one spot and takes a run of neighbouring boxes. Ask which papers mentioned your grandfather and they would have to open everything. That is the **wide-column** room.

A detective's wall has photographs joined by strings. To find who is connected to a suspect, you follow strings from photo to photo. You never search the whole wall. That is the **graph** room.

A weather station's logbook gets a line every hour, always at the end. Old pages are summarised into monthly averages and then thrown away. That is the **time-series** room.

The comparison is weak about size. None of these rooms is one room: the shelves and the logbook can be spread over many machines. The strings are much harder to spread, as you will see.

## Wide-column databases

### The model

A **wide-column database** stores rows in **partitions**. The primary key has two parts:

- The **partition key** decides which machines hold the partition.
- The **clustering key** decides the order of rows inside the partition.

These are the partition key and sort key of the last chapter. Apache Cassandra is a widely used example. Its design [took distribution and replication from Amazon's Dynamo and its data and storage model from Google's Bigtable](https://cassandra.apache.org/doc/latest/cassandra/architecture/overview.html).

Within a partition the rows are kept sorted, so "the newest 50" or "everything between 10:00 and 11:00" is one seek and a short read. Across partitions there is no useful order and there are no joins. You design one table for each query, and write the same message into several tables if it must be found several ways.

The name confuses people. A **column-oriented** database, used for analytics, stores each column separately on disk so that a sum over one column of a billion rows reads little else. A wide-column store keeps the values of a row together and is built for reading a slice of one partition. They are different tools. [Real-time analytics](https://sanoy24.github.io/system-design-academy-site/design-analytics/) uses the other one.

### See it in Cassandra

Start one node with a small memory limit, and wait a minute or two until the shell connects:

```bash
docker run -d --name wc-cass -e MAX_HEAP_SIZE=1G \
  -e HEAP_NEWSIZE=200M cassandra:5
docker exec -it wc-cass cqlsh
```

The language, CQL, looks like SQL. These were run on Cassandra 5.0.9. A table of chat messages:

```cql
CREATE KEYSPACE chat WITH replication =
  {'class': 'SimpleStrategy', 'replication_factor': 1};
USE chat;
CREATE TABLE messages (
  room    text,
  day     date,
  sent_at timestamp,
  sender  text,
  body    text,
  PRIMARY KEY ((room, day), sent_at)
) WITH CLUSTERING ORDER BY (sent_at DESC);
INSERT INTO messages (room, day, sent_at, sender, body) VALUES
('lunch', '2026-12-24', '2026-12-24 12:00:00+0000', 'amina', 'soup?');
INSERT INTO messages (room, day, sent_at, sender, body) VALUES
('lunch', '2026-12-25', '2026-12-25 11:58:00+0000', 'bilal', 'pizza');
INSERT INTO messages (room, day, sent_at, sender, body) VALUES
('lunch', '2026-12-25', '2026-12-25 12:01:00+0000', 'amina', 'yes');
INSERT INTO messages (room, day, sent_at, sender, body) VALUES
('lunch', '2026-12-25', '2026-12-25 12:00:00+0000', 'carla', 'ok');
```

In `PRIMARY KEY ((room, day), sent_at)`, the inner brackets hold the partition key, and `sent_at` is the clustering key. The keyspace line asks for one copy of each partition. A real cluster would ask for three, and how copies agree is [quorums](https://sanoy24.github.io/system-design-academy-site/quorums/index.md), in Part 5.

```cql
SELECT sent_at, sender, body FROM messages
  WHERE room = 'lunch' AND day = '2026-12-25' LIMIT 2;
```

```text
 sent_at                         | sender | body
---------------------------------+--------+------
 2026-12-25 12:01:00.000000+0000 |  amina |  yes
 2026-12-25 12:00:00.000000+0000 |  carla |   ok
```

The rows were inserted in a different order and come back newest first, because that is how they are stored. Now ask two questions the key was not designed for:

```cql
SELECT body FROM messages WHERE sender = 'amina';
SELECT body FROM messages WHERE room = 'lunch';
```

Both are refused, each with this message (wrapped here):

```text
InvalidRequest: ... "Cannot execute this query as it might involve
data filtering and thus may have unpredictable performance. If you
want to execute this query despite the performance unpredictability,
use ALLOW FILTERING"
```

The first names no partition. The second names only half of the partition key, and the hash needs all of it. Cassandra [refuses by default](https://cassandra.apache.org/doc/latest/cassandra/developing/cql/dml.html) rather than quietly read everything. `ALLOW FILTERING` is rarely the right answer. A new table is.

Now one more insert, from another user at the same instant as Carla:

```cql
INSERT INTO messages (room, day, sent_at, sender, body) VALUES
('lunch', '2026-12-25', '2026-12-25 12:00:00+0000', 'dawit', 'hi');
SELECT sent_at, sender, body FROM messages
  WHERE room = 'lunch' AND day = '2026-12-25';
```

```text
 sent_at                         | sender | body
---------------------------------+--------+-------
 2026-12-25 12:01:00.000000+0000 |  amina |   yes
 2026-12-25 12:00:00.000000+0000 |  dawit |    hi
 2026-12-25 11:58:00.000000+0000 |  bilal | pizza
```

**Carla's message is gone, and no error was raised.** An `INSERT` here means [create or overwrite](https://cassandra.apache.org/doc/latest/cassandra/developing/cql/dml.html), and two rows with the same full primary key are one row. A clustering key must be unique. Use a `timeuuid` type, which is a time plus enough extra bits to be unique, or add a message id as a second clustering column.

### Large partitions and time bucketing

Why is `day` in the key? Without it, one room's whole history would be one partition, on one set of machines, growing for ever. A partition has a hard limit of [2 billion cells](https://cassandra.apache.org/doc/latest/cassandra/developing/data-modeling/data-modeling_refining.html), and the documentation says trouble usually starts well before that.

Adding a time unit to the partition key is called **time bucketing**. It bounds each partition. The cost: "the last 50 messages" of a quiet room may need today's bucket, then yesterday's, then older ones. So choose the bucket by the write rate. Take an example busy room with 2 messages a second at 200 bytes each:

| Bucket | Messages | Size |
|---|---|---|
| Month (30 days) | 5,184,000 | about 1 GB |
| Day | 172,800 | about 35 MB |
| Hour | 7,200 | about 1.4 MB |

A day is reasonable here. For a room with ten messages a day it would mean many nearly empty buckets to search. One rule rarely fits all rooms, and some designs record which buckets have data.

A bucket does not cure a [hot partition](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md): all of today's writes for the room still go to the same machines.

### Writes, and the LSM engine underneath

Cassandra uses an [LSM tree](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md). A write is [appended to a commit log, put in a memtable](https://cassandra.apache.org/doc/latest/cassandra/architecture/storage-engine.html) in memory, and later flushed to an immutable sorted file, an SSTable. Compaction merges the files. That is why writes are cheap and sustained write rates are high: nothing is updated in place. It is also why a read may have to combine several files.

### Tombstones

A file is never edited, so a delete is a new record that says "this is gone": a **tombstone**. Reads must step over tombstones until compaction removes them. Here is what that costs. Create a table used as a queue of jobs:

```cql
CREATE TABLE queue (q text, id int, job text, PRIMARY KEY (q, id));
```

This short Python program prints 1,000 inserts, then deletes for the first 990, as if the jobs had been done:

```python
insert = "INSERT INTO queue (q, id, job) VALUES"
print("USE chat;")
for i in range(1, 1001):
    print(f"{insert} ('mail', {i}, 'send');")
for i in range(1, 991):
    print(f"DELETE FROM queue WHERE q = 'mail' AND id = {i};")
```

Save it as `jobs.py`, run it into the shell, and ask for the next job with tracing on:

```bash
python jobs.py | docker exec -i wc-cass cqlsh
docker exec -it wc-cass cqlsh -k chat
```

```cql
TRACING ON;
SELECT id, job FROM queue WHERE q = 'mail' LIMIT 1;
```

The answer is job 991. Among the lines of the trace is this one:

```text
Read 1 live rows and 990 tombstone cells
```

To find one row, the server walked past 990 dead ones. With the defaults in Cassandra 5.0, a query [logs a warning above 1,000 tombstones and fails above 100,000](https://raw.githubusercontent.com/apache/cassandra/cassandra-5.0/conf/cassandra.yaml). A queue is therefore one of the worst uses of this kind of store.

Tombstones cannot be dropped at once. A copy on a machine that was down during the delete still holds the old row. If everyone else had forgotten the deletion, that old row would [come back to life](https://cassandra.apache.org/doc/latest/cassandra/managing/operating/compaction/tombstones.html). So a tombstone is kept for a grace period, `gc_grace_seconds`, ten days by default, and removed by a later compaction.

Remove the server with `docker rm -f wc-cass`.

### When it wins, and when not

It wins when the write rate or the data is far beyond one machine, the queries are few and known, and each reads a slice of one partition: messages, activity feeds, event histories, per-device logs. It has no single primary, so with several copies of each partition it can be set to keep accepting writes while a machine is down.

**PostgreSQL is enough** when one primary can take the writes. A table with an index on `(room_id, sent_at)` answers "latest 50" quickly at very large sizes, and [partitioning by time](https://www.postgresql.org/docs/current/ddl-partitioning.html) makes old data cheap to remove. You keep joins, transactions and any query you like.

## Graph databases

### Nodes and edges

A **graph** is a set of **nodes** (things) joined by **edges** (connections). A **graph database** stores both directly. In the common [property graph model](https://neo4j.com/docs/getting-started/appendix/graphdb-concepts/), a node can have labels and properties, such as `Person {name: "Amina"}`, and an edge has a type, a direction and properties of its own, such as `FOLLOWS {since: 2025}`.

A **traversal** starts at some nodes and follows edges outward: friends, then friends of friends. The query language describes a shape to find. In Cypher, the language of Neo4j:

```text
MATCH (a:Person {id: 1})-[:FOLLOWS*1..3]->(b) RETURN DISTINCT b
```

It reads: start at person 1, follow between one and three `FOLLOWS` edges forward, and return each node reached, once.

### The same thing in SQL

A graph fits in two tables, or here in one table of edges:

```sql
CREATE TABLE follows (src int, dst int, PRIMARY KEY (src, dst));
SELECT setseed(0.42);
INSERT INTO follows
SELECT p, 1 + floor(random() * 100000)::int
FROM generate_series(1, 100000) AS p, generate_series(1, 20) AS n
ON CONFLICT DO NOTHING;
ANALYZE follows;
```

That gives 100,000 people who each follow about 20 others at random: 1,999,821 edges after duplicates are dropped. A **recursive query** walks it:

```sql
WITH RECURSIVE reach(person, depth) AS (
    SELECT 1, 0
  UNION
    SELECT f.dst, r.depth + 1
    FROM reach r JOIN follows f ON f.src = r.person
    WHERE r.depth < 3
)
SELECT count(DISTINCT person) FROM reach;
```

Step by step, as [PostgreSQL evaluates it](https://www.postgresql.org/docs/current/queries-with.html):

1. Start with one row: person 1 at depth 0.
2. Join the newest rows to `follows`, giving the people one step further.
3. `UNION` drops rows already seen. Keep the rest.
4. Repeat from step 2 until no new rows appear. The `WHERE` stops it at depth 3.

With cycles in a graph, the depth limit matters. A person reached at depth 2 and again at depth 3 gives two different rows, so `UNION` alone does not stop a walk without a limit.

### Index-free adjacency

In the table, each step looks up a person's edges in an index on `src`. A B-tree lookup is short, but its cost grows slowly with the size of the table, and it is paid at every step.

Neo4j describes its own storage as **index-free adjacency**: each node holds direct references to its neighbouring edges, so [following one needs no index lookup](https://neo4j.com/blog/cypher-and-gql/native-vs-non-native-graph-technology/). The cost of a step depends on how many edges that node has, not on how big the graph is. An index is still used to find the starting node.

### A measured comparison

The same edges were loaded into Neo4j 5.26, and both databases counted the distinct people within 1 to 4 steps of person 1, including the start. Each query ran several times on one laptop and the table shows a typical time after warming up, as reported by the server. PostgreSQL 18.4 used the query above, Neo4j the pattern shown earlier with `*0..n` and `count(DISTINCT b)`.

| Steps | People reached | PostgreSQL | Neo4j |
|---|---|---|---|
| 1 | 21 | about 1 ms | about 5 ms |
| 2 | 421 | about 15 ms | about 5 ms |
| 3 | 8,095 | about 130 ms | about 14 ms |
| 4 | 80,120 | about 1,500 ms | about 180 ms |

At one step PostgreSQL was faster: the whole job is one short index lookup, and Neo4j's time there is mostly fixed overhead for each query. From two steps on Neo4j was ahead, by about eight to ten times at three and four steps. Part of that comes from the storage, and part from the plan: Neo4j's `PROFILE` showed a pruning breadth-first expansion, which does not revisit people, while the SQL query keeps a row for each person at each depth.

Do not read these as a verdict on the two products. It is one shape of graph, one query, default settings and a single user. What it does show is the thing that matters for design: **the work grows with the number of edges followed, roughly twenty times per step here, in any database.** A graph engine can make each step cheaper. It cannot make the fourth step small.

### Supernodes

A **supernode** is a node with a huge number of edges: a celebrity with 10 million followers, a country that every user "lives in". A traversal that passes through one has to consider all of its edges, and the frontier explodes. The defences are in the model and the query: do not turn a common attribute into a node, separate edge types, filter edges early, limit the depth, and treat the biggest nodes specially.

### Why graphs are hard to shard

Every other store in this chapter splits cleanly because a query stays inside one partition. A traversal does not. Wherever you cut the graph, edges cross the cut, and following one means a network call. A read from memory takes about 100 nanoseconds, and a round trip inside a data center about 500 microseconds: [thousands of times more](https://sanoy24.github.io/system-design-academy-site/inside-a-server/index.md). Finding a split with few crossing edges is a hard problem, and the best split changes as the graph does. So graph databases are often scaled up, with [replicas](https://sanoy24.github.io/system-design-academy-site/replication/index.md) for reads, and distributed graph systems pay for the crossings.

### When it wins, and when not

It wins when the questions are about **paths**: of unknown length, over several kinds of connection, where the pattern is what you are looking for. Fraud rings, access permissions that are inherited through groups, dependency analysis, routes and recommendations. Cypher also states these far more briefly than SQL does.

**PostgreSQL is enough** when the depth is small and fixed (friends, or friends of friends), the graph is one part of a larger relational system, or the walk is a simple tree such as categories or a management chain. A second database that must be kept in step has a real price. For follower lists at social-network size, the usual need is one step, which is a key lookup, not a graph problem.

## Time-series databases

### The shape of the data

A **time series** is a sequence of measurements of one thing over time. In a **time-series database**, each point has a time, a value, and a few **labels** (also called tags) that say what was measured:

```text
temperature{site="a", machine="7"}  2026-12-25 12:00:00  21.5
```

The workload is unusual, and that is the opportunity:

- Almost all writes are new points, near "now". Updates are rare.
- Reads ask for a time range, usually recent, usually as averages or maximums.
- Old data loses value, and is deleted in bulk.

### Chunks by time

The data is cut into **chunks**, each holding one stretch of time, such as a day. Writes go to the newest chunk, whose indexes stay small and in memory. A query for last week opens only last week's chunks. Deleting old data means deleting whole chunks, which is nearly free compared with deleting rows one by one and cleaning up afterwards.

### Compression

Points arrive in order, at regular intervals, with values that change slowly. That is easy to compress. Take timestamps. Storing each in 8 bytes wastes space when they are 10 seconds apart. Store the difference, `10, 10, 10, 10`, and then the difference of the differences, `0, 0, 0`. This is **delta-of-delta** encoding. A zero can be written in one bit.

Facebook's in-memory time-series store, Gorilla, [used this scheme](https://www.vldb.org/pvldb/vol8/p1816-teller.pdf): one bit for zero, then longer codes for larger changes. Its authors report that about 96% of their timestamps fitted in a single bit. Values were compressed by a second method, and points shrank from 16 bytes to 1.37 bytes on average.

This program counts the bits for one day of timestamps, in four patterns. Save it as `gorilla.py`:

```python
import random


def bits_for(change):
    """Bits to store one delta of delta, in the Gorilla scheme."""
    if change == 0:
        return 1
    if -63 <= change <= 64:
        return 2 + 7            # the marker "10", then 7 bits
    if -255 <= change <= 256:
        return 3 + 9
    if -2047 <= change <= 2048:
        return 4 + 12
    return 4 + 32


def compressed_bits(times):
    total = 64 + 14             # first time, then first difference
    previous = times[1] - times[0]
    for before, now in zip(times[1:], times[2:]):
        delta = now - before
        total += bits_for(delta - previous)
        previous = delta
    return total


def report(label, times):
    bits = compressed_bits(times)
    print(f"{label:<22}{bits / len(times):>7.2f} bits each, "
          f"{len(times) * 64 / bits:>5.1f} times smaller")


random.seed(1)
start = 1_798_200_000           # seconds since 1970
exact = [start + 10 * i for i in range(8640)]      # one day
now_and_then = [t + (random.random() < 0.05) for t in exact]
jitter = [t + random.randint(-2, 2) for t in exact]
irregular = sorted(random.sample(range(start, start + 86400), 8640))

report("exactly every 10 s", exact)
report("1 in 20 is 1 s late", now_and_then)
report("always a bit early/late", jitter)
report("random moments", irregular)
```

```text
exactly every 10 s       1.01 bits each,  63.4 times smaller
1 in 20 is 1 s late      2.20 bits each,  29.1 times smaller
always a bit early/late   8.13 bits each,   7.9 times smaller
random moments           8.58 bits each,   7.5 times smaller
```

Regularity is everything. A clock that is exact gets 63 times smaller. Small constant jitter loses most of that, because every change is now non-zero and costs 9 bits.

### Retention and downsampling

**Retention** says how long data is kept. **Downsampling** replaces old detail with summaries: keep raw points for a week, one-minute summaries for three months, hourly ones for two years. (Example numbers.)

Summaries need care. The average of hourly averages is wrong when the hours have different numbers of points, so store the **sum and the count** and divide at the end. Keep the minimum and maximum too, or a short spike disappears. A percentile, such as p99, cannot be worked out from other percentiles: keep the raw data or a histogram.

PostgreSQL can show all three ideas. This table is partitioned by day, filled with 100 sensors reporting every 10 seconds for two days, and then summarised by hour:

```sql
CREATE TABLE reading (
  sensor int         NOT NULL,
  at     timestamptz NOT NULL,
  value  real        NOT NULL
) PARTITION BY RANGE (at);
CREATE TABLE reading_dec24 PARTITION OF reading
  FOR VALUES FROM ('2026-12-24+00') TO ('2026-12-25+00');
CREATE TABLE reading_dec25 PARTITION OF reading
  FOR VALUES FROM ('2026-12-25+00') TO ('2026-12-26+00');
INSERT INTO reading
SELECT s, t, 20 + s % 5 + random()
FROM generate_series(1, 100) AS s,
     generate_series('2026-12-24 00:00+00'::timestamptz,
                     '2026-12-25 23:59:50+00', '10 seconds') AS t;

CREATE TABLE reading_hourly AS
SELECT sensor, date_trunc('hour', at, 'UTC') AS hour,
       count(*) AS n, sum(value) AS total,
       min(value) AS low, max(value) AS high
FROM reading GROUP BY sensor, hour;

SELECT (SELECT count(*) FROM reading) AS raw_rows,
       (SELECT pg_size_pretty(sum(pg_total_relation_size(inhrelid)))
          FROM pg_inherits
         WHERE inhparent = 'reading'::regclass) AS raw_size,
       (SELECT count(*) FROM reading_hourly) AS hourly_rows,
       pg_size_pretty(pg_total_relation_size('reading_hourly'))
         AS hourly_size;
```

```text
 raw_rows | raw_size | hourly_rows | hourly_size
----------+----------+-------------+-------------
  1728000 | 86 MB    |        4800 | 512 kB
```

The raw rows cost about 52 bytes each, against Gorilla's 1.37 bytes a point, though the two hold different things and the table has no index at all. The summary is 1/360 as many rows. Retention is then one statement, [much faster than deleting rows](https://www.postgresql.org/docs/current/ddl-partitioning.html):

```sql
DROP TABLE reading_dec24;
```

On this laptop it took well under a tenth of a second for 864,000 rows. A real system creates the next partition ahead of time and drops old ones on a schedule, and both jobs need monitoring: a missing partition makes inserts fail.

### High cardinality

**Cardinality** here is the number of different series, one for each distinct combination of label values. A time-series database keeps an index entry, and usually memory, for every series. Count an example metric for web requests:

- 4 methods × 6 statuses × 50 paths × 20 servers = **24,000** series. Fine.
- Add a `user_id` label with 100,000 users: up to **2.4 billion** series.

Each series then holds very few points, so compression stops working, and the index outgrows memory. The Prometheus monitoring system's guidance is direct: [do not use labels for unbounded values](https://prometheus.io/docs/practices/naming/) such as user IDs or email addresses. Put those in logs or in a database built to scan them.

### When it wins, and when not

It wins at high, steady ingest of measurements, where compression decides the storage bill, and where time functions, retention and downsampling should be built in: infrastructure monitoring, sensors, market prices. [Metrics](https://sanoy24.github.io/system-design-academy-site/observability/index.md) are the most common case.

**PostgreSQL is enough** at modest rates, as above, especially when the readings must be joined to customers or devices. TimescaleDB is an [extension that adds time partitioning and compression](https://github.com/timescale/timescaledb) to PostgreSQL, a middle way before a separate system.

## Choosing among the three

| Question | If yes, consider |
|---|---|
| Huge writes, read by key in time order? | Wide-column |
| Questions about paths of any length? | Graph |
| Numbers over time, summarised and expired? | Time-series |
| None of these strongly? | Stay relational |

Each specialised store is another system to back up, upgrade, secure and monitor, with data that must be fed to it and can drift from the source. Use one when a measured need, not a resemblance, calls for it.

## In real systems

**Discord** [described](https://discord.com/blog/how-discord-stores-trillions-of-messages) keeping messages in Cassandra with the channel and a time bucket as the partition key. They later moved those messages to ScyllaDB, a Cassandra-compatible database, after trouble that included hot partitions and compaction falling behind.

**Meta** built a system called [TAO](https://files.usenix.org/s3fs-public/cdn/atc13-bronson.pdf) to serve its social graph. It offers objects and associations (nodes and edges) through its own cache, and keeps the data in MySQL: a reminder that a graph *model* does not require a graph *database*.

**Gorilla**, above, [holds the most recent 26 hours of monitoring data in memory](https://www.vldb.org/pvldb/vol8/p1816-teller.pdf), as a write-through cache in front of a slower disk-based store, because queries on recent data had to be fast.

## Common mistakes

**Modelling Cassandra like SQL.** Normalised tables need joins that do not exist.

**Unbounded partitions.** It works in testing and fails a year later.

**Deleting as a way of life.** Queues and constantly expiring rows pile up tombstones.

**Buying a graph database for one-step questions.** "Who does this user follow?" is an indexed lookup.

**Identifiers as metric labels.** One innocent `request_id` creates a series per request.

**Averaging averages.** Keep sums and counts.

## Exercises

### 1. A second query

The chat must also show "my recent messages" for a sender. Design the table.

<details><summary>Solution</summary>

A second table, written together with the first:

```cql
CREATE TABLE messages_by_sender (
  sender  text,
  month   text,
  sent_at timeuuid,
  room    text,
  body    text,
  PRIMARY KEY ((sender, month), sent_at)
) WITH CLUSTERING ORDER BY (sent_at DESC);
```

A month is a reasonable bucket for one person, who writes far less than a whole room. `timeuuid` avoids the overwrite you saw. The program now writes twice, and must cope when one write succeeds and the other fails, for example by retrying both. Create the `timeuuid` once and reuse it, so that a repeated insert changes nothing.

</details>

### 2. Choose a bucket

A sensor sends one reading of 50 bytes per second. You want partitions under about 100 MB (an example target). Which bucket?

<details><summary>Solution</summary>

One day is 86,400 readings × 50 bytes = 4.3 MB. A week is about 30 MB, a month of 30 days about 130 MB. A week fits, and a day is also fine and makes retention finer. Since queries usually ask for a few hours, a day is a good choice.

</details>

### 3. Growth of a walk

Each person follows 200 others. Roughly how many edges might a three-step walk follow? What does that tell you?

<details><summary>Solution</summary>

Up to 200 + 200² + 200³ = 200 + 40,000 + 8,000,000, about 8 million, less for people reached twice. Far too much for a web request in any database. Compute suggestions ahead of time, limit the edges taken at each step, or use two steps.

</details>

### 4. Spoil the compression

Suppose the times are in milliseconds, one reading every 10 seconds, with up to 0.2 seconds of jitter. In `gorilla.py`, use `10_000 * i` in the line that builds `exact`, and `randint(-200, 200)` for `jitter`. Predict the "bits each" for that line, then run it.

<details><summary>Solution</summary>

A run of this change gave **13.11 bits** each, 4.9 times smaller, against 8.13 bits before. A change between gaps can now be several hundred, so many points need the 12-bit or 16-bit codes. Coarser timestamps, or code ranges designed for the unit, help. Choose the time unit that your questions really need.

</details>

### 5. Feed the specialist

Your orders are in PostgreSQL and you add a graph database for fraud checks. What must you now build and watch?

<details><summary>Solution</summary>

A way to carry changes across (from a change stream or a job), a way to load history, handling for deletions, a measure of how far behind the graph is, and a check that compares the two. PostgreSQL stays the source of truth, so the graph can be rebuilt from it. Decide what a fraud check does when the graph is stale or down.

</details>

## Check your understanding

```quiz
? In `PRIMARY KEY ((room, day), sent_at)`, what does `sent_at` do?
- Chooses the machine that stores the row :: That is the work of the partition key, the part in inner brackets.
+ Orders rows within a partition :: Right. It is the clustering key, and it is part of the row's identity.
- Creates a global index over time :: Order exists only inside each partition.
- Expires old rows :: Expiry is a separate setting, a time to live.
@ wide-column keys

? Two inserts have the same room, day and `sent_at`. What happens in Cassandra?
% Scenario
- The second is rejected as a duplicate key :: That is how a relational primary key behaves. An insert here is an upsert.
- Both rows are kept, in arrival order :: The full primary key identifies one row.
+ The later one overwrites, with no error :: Yes. Make the clustering key unique, for instance with a timeuuid.
- The bodies are joined together :: Values are replaced, never combined.
! What does the full primary key identify?
@ wide-column keys

? A job queue built on a wide-column table gets slower all day, though it never holds more than 50 waiting jobs. Why?
% Debugging
- The partition key has too few values to spread load :: Spreading load does not explain getting slower with so few rows.
- Compaction deletes rows that are still needed :: Compaction removes only superseded data.
- The clustering order is reversed :: Order does not make a read grow through the day.
+ Reads walk past dead rows :: Right. Deletes add tombstones, which reads must pass until compaction can drop them.
! What does a delete write?
@ tombstones

? Why does Cassandra keep a tombstone for days before removing it?
+ So a missed delete cannot undo itself :: Yes. A copy that missed it must hear of it before the marker goes, or the row comes back.
- So that a user can undo the delete :: There is no undo through tombstones.
- So that backups can be taken :: Backups do not depend on it.
- Because compaction can only run weekly :: Compaction runs continually. The wait is deliberate.
@ tombstones

? What do index-free adjacency's direct references improve?
- Finding the first node by its name :: The start is normally found through an index.
- Making a traversal cost the same at any depth :: The number of edges still multiplies at each step.
+ The cost of following each step :: Right. It depends on the edges of the node you are on, not on the size of the graph.
- Splitting the graph over machines :: References across machines are network calls. Sharding stays hard.
@ graph storage

? A product needs "people you follow" on each page. The data is in PostgreSQL. A colleague proposes a graph database. What do you answer?
% Architecture analysis
- Agree, because follow relations are a graph :: Much data can be drawn as a graph. The question is what the queries do.
+ One indexed lookup is enough here :: Yes. Revisit if path questions of real depth appear.
- Agree, because SQL cannot join a table to itself :: It can, and recursive queries go further.
- Refuse, because graph databases cannot store followers :: They store them well. The issue is need and cost.
@ when a graph

? A dashboard shows the average of hourly averages for a day. One hour had only 3 readings, the rest 360. What is wrong?
% Debugging
- Nothing, since each hour is one hour long :: Equal durations do not mean equal numbers of readings.
- Hourly data cannot be averaged at all :: It can, if sums and counts are kept.
- The maximum of the hourly values should have been shown instead :: That answers a different question.
+ The thin hour counts as much as a full one :: Right. Keep sum and count, then divide the total sum by the total count.
@ downsampling

? Which new label is most dangerous on a metric?
+ A label holding the ID of each request :: Yes. Every request makes a new series with one point.
- A label for the HTTP status class, with five values :: That multiplies the series by at most five.
- A label for the region, with three values :: A small, fixed set is safe.
- A label for the build version during a rollout :: It grows slowly and old values stop arriving, though it is worth watching.
@ cardinality

? Why do regular timestamps compress so well under delta-of-delta?
- The dates share the same first characters as text :: Times are stored as numbers, not text.
- Old timestamps are thrown away once newer ones arrive :: Nothing is lost. The times can be rebuilt exactly.
+ Equal gaps make the change between gaps zero, which takes one bit :: Right. Jitter makes changes non-zero and costs more bits.
- Only every tenth point is stored :: That would be downsampling, which loses data.
@ compression

? A team wants to store 50 million sensor readings a day and also edit customer records linked to the sensors. Sketch a design and give one reason it may be simpler than it sounds.
% Design challenge
! Work out the average rate per second first.
= 50 million a day is about **580 writes a second** on average. That is within reach of one PostgreSQL server in many cases, so a good first design is one database: ordinary tables for customers and sensors, and a readings table **partitioned by time**, with hourly summaries and old partitions dropped. It may be simpler because joins and backups stay in one place. Test with realistic peaks, and move readings to a time-series system only if measurements show a need.
@ choosing
```

## Summary

- A **wide-column** store splits data by **partition key** and sorts it by **clustering key**. You design tables from queries. **Bucket** to bound partitions, keep clustering keys unique, and fear **tombstones**.
- A **graph** database stores connections directly and makes each step cheap. The number of steps still multiplies. **Supernodes** and sharding are the hard parts.
- A **time-series** database uses time **chunks**, **delta-of-delta** and value compression, **retention** and **downsampling**. **High cardinality** is its enemy.
- PostgreSQL handles modest versions of all three.

You have now met five kinds of database besides the relational one, and every one of them looks attractive on the page written about it. How do you choose, without choosing by fashion? The last chapter of this part gives a method: [choosing the right database](https://sanoy24.github.io/system-design-academy-site/choosing-a-database/index.md).

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can choose partition and clustering keys for a time-ordered query
I can size a time bucket with a short calculation
I can explain why deletes slow reads, and why tombstones must be kept
I can write a recursive query and say when it stops being enough
I can explain why graphs are hard to split across machines
I can explain delta-of-delta and why jitter hurts it
I can estimate the cardinality of a metric
I can argue for staying with PostgreSQL, and say what would change my mind
```
