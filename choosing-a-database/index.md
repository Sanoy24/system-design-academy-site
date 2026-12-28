# Choosing the Right Database

> Turn a product description into workload questions, compare candidates against must-haves, and benchmark a choice without fooling yourself.

Source: https://sanoy24.github.io/system-design-academy-site/choosing-a-database/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Start with a relational database, and leave it only when a measurement or a calculation says so.

A team is starting a new product. In the first meeting one person suggests a document database, because the data "is basically JSON". Another wants a wide-column store, "because we will be big". A third read that graph databases are the future of social features. A fourth says to use PostgreSQL and go home.

The fourth person may well be right. But "because it is what we know" is only one reason, and it can be outweighed. What would let these four settle the question with something better than taste? And how would they notice, two years later, that the answer had stopped being right?

## What you will learn

By the end of this chapter you should be able to:

- Turn a product description into workload questions, access patterns and size estimates.
- Say why a relational database is a sound default, and name the signs that it is the wrong one.
- Compare candidates with must-haves and weighted scores, and test how fragile the result is.
- Test a choice with a small benchmark without fooling yourself.
- Explain what **polyglot persistence** costs, and why writing to two stores is hard.
- Plan a move from one database to another.

You need the rest of this part, above all [specialised databases](https://sanoy24.github.io/system-design-academy-site/specialized-databases/index.md) and [query optimisation](https://sanoy24.github.io/system-design-academy-site/query-optimization/index.md), and the habits of [weighing trade-offs](https://sanoy24.github.io/system-design-academy-site/trade-offs/index.md).

## Choosing a vehicle

Someone who asks "what is the best vehicle?" cannot be answered. A bicycle, a van and a train are each best for something. A sensible buyer asks what must be carried, how far, how often, on which roads, who will drive, and what they can afford to keep running. Most households buy an ordinary car, because it does nearly everything well enough. A removals firm should not.

The comparison is weak in one way. You can sell a car and buy another in a week. Moving a database that holds years of data, while people are using it, can take a team many months. So the choice deserves more care than its first day seems to need.

## A method in eight questions

Answer these on paper before naming any product. Each answer removes candidates or raises the price of one.

**1. What is the data's shape?** Entities with many links between them (orders, customers, stock)? Self-contained objects with varying fields? Long ordered streams? A web of connections walked to unknown depth? Large files? (Large files belong in [object storage](https://sanoy24.github.io/system-design-academy-site/object-storage/index.md), with only their details in the database.)

**2. What are the access patterns?** List the queries and writes, with how often each runs and how fast it must be. This is the single most useful page you can write. Mark which queries are certain and which are likely to appear later. A young product has many unknown questions.

**3. What must be correct?** Which facts must change together, in one [transaction](https://sanoy24.github.io/system-design-academy-site/transactions/index.md)? Which rules must never be broken, such as "stock is not negative" or "one booking per seat"? Where may a reader see old data, and for how long? Money and bookings are strict. A view counter is not.

**4. How big, and how fast?** Rows, bytes, reads a second and writes a second, now and in two or three years, at the peak and not only on average.

**5. What must survive?** How much recent data may be lost in a failure, and how long may the service be down? These drive [replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md) and [backups](https://sanoy24.github.io/system-design-academy-site/disaster-recovery/index.md). Must data stay in a particular country?

**6. Who will run it?** Backups that are restored and tested, upgrades, monitoring, security, and someone who can act at night. A managed service takes over part of this, not all: you still design the schema and read the query plans.

**7. What does the team know?** A familiar database run well usually beats a better-suited one run badly.

**8. What does it cost?** Machines or service fees, storage including every replica and backup, and people's time, which is often the largest part and the one left out of spreadsheets.

### Estimate before you argue

Three short calculations show how much numbers can settle. All inputs are examples.

**A shop.** At a peak of 200 orders a second with 4 rows each, it writes 800 rows a second. 40 million orders came to 31 GB in [the key-value chapter](https://sanoy24.github.io/system-design-academy-site/key-value-document/index.md#numbers-for-the-worked-example). One well-run relational server is very likely enough.

**A chat service.** 500,000 daily users send 40 messages each: 20 million messages a day, about 230 a second on average and perhaps 700 at the peak. At 500 bytes a message with its indexes, that is 10 GB a day, or 3.65 TB a year, before copies. The write rate is modest. The **size** is the problem.

**Sensor readings.** 10,000 sensors report every 5 seconds: 2,000 points a second, 172.8 million a day. At the 52 bytes a row measured in [the time-series section](https://sanoy24.github.io/system-design-academy-site/specialized-databases/index.md#time-series-databases), without any index, that is 9 GB a day and about 810 GB for 90 days. At an assumed 2 bytes a point with compression, it would be 31 GB.

In each case one line of arithmetic points at what needs attention: nothing special, storage size, and storage cost.

## Start with a relational default

For a new system whose needs are not extreme, begin with a relational database. The reasons are practical:

- It answers questions you have not thought of yet, with joins and new indexes.
- Transactions and constraints keep data correct without code of your own.
- One server with replicas carries a large load, and it can be [partitioned](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md) later.
- It can hold documents in [`jsonb` columns](https://sanoy24.github.io/system-design-academy-site/key-value-document/index.md#the-middle-way-jsonb-in-postgresql), and handle modest queues, search and time series.
- Tools, hosting and experienced people are easy to find.

A default is a starting point, not a conclusion. These are signs that it is wrong, at least for part of the system:

| Sign | What may fit better |
|---|---|
| Writes exceed what one primary can take | A partitioned store, or distributed SQL |
| Data outgrows one machine, and queries name one key | Key-value, document or wide-column |
| Mostly long-range scans and sums over history | A column-oriented analytics store |
| Numbers arriving constantly, expired in bulk | A time-series database |
| Deep path questions are central to the product | A graph database |
| Sub-millisecond reads of hot data | An in-memory cache in front |

Each sign should be **measured or calculated**, not imagined. "We might get big" is not a sign. And two of these have answers that keep SQL: [distributed SQL databases](https://sanoy24.github.io/system-design-academy-site/distributed-sql/index.md) spread a relational database over machines, at the price of slower cross-machine operations, and [Redis](https://sanoy24.github.io/system-design-academy-site/redis/index.md) usually sits beside a relational database rather than replacing it.

### A decision path

```mermaid
flowchart TB
  A["List queries, rules and estimates"] --> B{"Fits one primary with room to grow?"}
  B -->|yes| C{"One part with a measured problem?"}
  C -->|no| R["Relational only"]
  C -->|yes| S["Relational, plus one specialised store"]
  B -->|no| D{"Do the main queries name one key?"}
  D -->|yes| K["Partitioned store, or sharded relational"]
  D -->|no| E["Distributed SQL, or an analytics store"]
```

1. Start from the list of queries, rules and estimates, not from product names.
2. Ask whether one primary, with replicas, can hold the data and take the writes for the next few years.
3. If it can, use a relational database. Add a second store only for a part with a measured problem.
4. If it cannot, ask whether nearly every main query names one key, such as a user or a room.
5. If it does, the data splits cleanly: a key-value, document or wide-column store, or a relational database [sharded](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md) by that key.
6. If it does not, you need something that runs queries across machines: distributed SQL for transactions, an analytics store for large scans.

A diagram this small cannot decide for you. It puts the questions in a useful order.

## Scoring candidates

When two or three candidates remain, compare them in two stages.

**First, must-haves.** Write the conditions a candidate has to meet, such as "an order and its stock change in one transaction" or "offered as a managed service in our region". A candidate that fails one is out. No score can buy it back.

**Second, weighted scores.** Give each quality a weight out of 100, score each candidate from 1 to 5, multiply and add. [Trade-offs](https://sanoy24.github.io/system-design-academy-site/trade-offs/index.md) warned that the totals are only the guesses you put in. Use them to show where people disagree.

The same five qualities and weights are used for all three systems below, so that you can compare. In real work, set weights for each system.

### The shop

Candidates: PostgreSQL, or a document store.

| Quality (weight) | PostgreSQL | Document store |
|---|---|---|
| Fit with queries (30) | 5 | 3 |
| Correctness needs (20) | 5 | 3 |
| Room to grow (20) | 4 | 5 |
| Running it, skills (20) | 5 | 3 |
| Cost (10) | 5 | 3 |
| **Total** | **480** | **340** |

The reasons matter more than the digits. The shop has unplanned questions and rules across orders, stock and payments. The document store wins only on room to grow, which the estimate says the shop will not need. Clear result: PostgreSQL.

### The sensor readings

Candidates: partitioned PostgreSQL, or a time-series database.

| Quality (weight) | PostgreSQL | Time-series DB |
|---|---|---|
| Fit with queries (30) | 3 | 5 |
| Correctness needs (20) | 5 | 4 |
| Room to grow (20) | 2 | 5 |
| Running it, skills (20) | 4 | 3 |
| Cost (10) | 2 | 4 |
| **Total** | **330** | **430** |

Built-in compression, retention and downsampling fit the job, and 810 GB against 31 GB is a large gap, though the second figure rests on an assumption that must be tested. A sensible plan: time-series storage for readings, with customers and device records staying relational. An extension such as TimescaleDB, which [adds time partitioning and compression to PostgreSQL](https://github.com/timescale/timescaledb), would be a third candidate worth scoring.

### The chat messages

Candidates: partitioned PostgreSQL, or a wide-column store.

| Quality (weight) | PostgreSQL | Wide-column |
|---|---|---|
| Fit with queries (30) | 4 | 5 |
| Correctness needs (20) | 5 | 3 |
| Room to grow (20) | 2 | 5 |
| Running it, skills (20) | 4 | 2 |
| Cost (10) | 3 | 3 |
| **Total** | **370** | **380** |

This is a tie. A difference of 10 in 500 is well inside the error of the guesses. Test that by changing a judgement: suppose the team is very small, so running it matters more. Move 10 points of weight from "room to grow" to "running it", and the totals become **390 against 350**. The winner changes. That tells you where the real decision lies: whether the team can operate a cluster, and how soon the data outgrows one machine. Go and find out those two things.

Always try this. If a small, fair change of weights flips the result, say so in the [decision record](https://sanoy24.github.io/system-design-academy-site/trade-offs/index.md#writing-it-down).

## Test with a small benchmark

A **benchmark** is a measurement of a system under a chosen workload. Before committing, load realistic data into the main candidates and run the queries from your list. A day of testing can expose a wrong assumption that a week of discussion will not.

It can also mislead. This program uses SQLite, which comes with Python, to show the most common trap. It runs the query "last 5 orders of a customer" on a small and a large table, with and without an index. Save it as `bench.py`:

```python
import random
import sqlite3
import time

QUERY = ("SELECT id, total FROM orders WHERE customer = ? "
         "ORDER BY id DESC LIMIT 5")


def build(rows):
    db = sqlite3.connect(":memory:")
    db.execute("CREATE TABLE orders (id INTEGER PRIMARY KEY,"
               " customer INTEGER, total INTEGER)")
    customers = rows // 20
    db.executemany(
        "INSERT INTO orders (customer, total) VALUES (?, ?)",
        ((random.randrange(customers), random.randrange(500))
         for _ in range(rows)))
    db.commit()
    return db, customers


def measure(db, customers, runs):
    times = []
    for _ in range(runs):
        customer = random.randrange(customers)
        start = time.perf_counter()
        db.execute(QUERY, (customer,)).fetchall()
        times.append((time.perf_counter() - start) * 1000)
    times.sort()
    return times[runs // 2], times[runs * 99 // 100]


random.seed(1)
print(f"{'rows':>9} {'index':<6}{'p50 ms':>8}{'p99 ms':>8}")
for rows in (1_000, 1_000_000):
    db, customers = build(rows)
    for index in ("no", "yes"):
        if index == "yes":
            db.execute("CREATE INDEX by_customer ON orders(customer)")
        measure(db, customers, 20)              # warm up
        p50, p99 = measure(db, customers, 200)
        print(f"{rows:>9} {index:<6}{p50:>8.3f}{p99:>8.3f}")
```

One run on a laptop. Your times will differ, and the small p99 values jump from run to run:

```text
     rows index   p50 ms  p99 ms
     1000 no       0.009   0.358
     1000 yes      0.005   0.042
  1000000 no       6.806  24.348
  1000000 yes      0.007   0.025
```

At 1,000 rows, every version looks instant. A test at that size would report that the index hardly matters. At a million rows the typical query without it is about a thousand times slower than with it. **Test at the size you expect to have, not the size you have.**

### The other traps

- **Data that fits in memory** when production's will not. Disk reads change everything.
- **Evenly spread keys.** Real traffic has popular users and hot rows, which cause lock waits and [hot partitions](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md).
- **One client.** Contention, locking and connection limits appear only with many.
- **Reads only.** Writes compete for disk and locks, and background work such as vacuum or compaction starts only after a while.
- **Too short.** The PostgreSQL manual says of its own benchmark tool to [never believe a test that runs for only a few seconds](https://www.postgresql.org/docs/current/pgbench.html), and to run it several times. The program above is a quick demonstration, not such a test.
- **Averages.** Report [percentiles](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md), and the error count.
- **Unequal safety.** One system forcing every write to disk and another not is not a comparison. Check durability and replication settings.
- **Untuned newcomer.** You know how to tune your own database and not the other one.

Also test what is not speed: restore a backup, kill the primary, add a column, add an index to a large table. These are the days that hurt.

## Polyglot persistence

Using several kinds of database in one system, each for what it does well, is called **polyglot persistence**. [Martin Fowler's note](https://martinfowler.com/bliki/PolyglotPersistence.html) on the idea expects large organisations to end up with a variety, and says plainly that it costs complexity: each store is another interface to learn and another thing to tune.

A typical shop might look like this: PostgreSQL for orders, Redis for sessions, a search engine for the product search, and a warehouse for reports. Each addition brings:

- another system to back up, upgrade, secure, monitor and be woken by;
- data in two places, which can differ;
- no transaction and no join across them;
- more ways to fail: what does the page do when search is down?

### One source of truth

For every fact, name **one** store that is right when they disagree. The others are **derived**: a cache, a search index, a report table. A derived store should be rebuildable from the source. If you can delete it and build it again, a bug in it is an inconvenience. If you cannot, it is a second source of truth, and you have to protect it like one.

### The dual-write problem

The obvious way to fill a second store is for the program to write to both. This is a **dual write**, and it breaks in ways that testing rarely shows. The program below imitates a database and a search index with two dictionaries, and controls the order of events exactly. Save it as `dual.py`:

```python
database, search = {}, {}


def save(name, price):
    """One request: write the database, then the search index."""
    database[name] = price
    yield                       # anything can happen here
    search[name] = price


def run(*steps):
    for request in steps:
        next(request, None)


def show(title):
    agree = "agree" if database == search else "DISAGREE"
    print(f"{title:<26}database={database['kettle']} "
          f"search={search.get('kettle')}  {agree}")


a = save("kettle", 30)
run(a, a)
show("one request")

b = save("kettle", 25)
run(b)                          # then the program crashes
show("crash between writes")

c, d = save("kettle", 40), save("kettle", 45)
run(c, d, d, c)                 # c's second write arrives last
show("two requests at once")

versions = {}


def apply(name, price, version):
    """Take a change only if it is newer than what we have."""
    if version > versions.get(name, 0):
        search[name], versions[name] = price, version


database["kettle"] = 50
apply("kettle", 50, 7)
apply("kettle", 45, 6)          # an older change arrives late
show("versioned changes")
```

`yield` pauses a request between its two writes, so the program can choose what happens next.

```text
one request               database=30 search=30  agree
crash between writes      database=25 search=30  DISAGREE
two requests at once      database=45 search=40  DISAGREE
versioned changes         database=50 search=50  agree
```

- **A crash between the writes** leaves the second store behind. Nothing remembers that work is owed.
- **Two requests at once** can reach the two stores in different orders. Both succeeded, and the stores disagree for ever.
- **Versions** fix the ordering problem, but not the lost change.

Swapping the order of the writes moves the problem. Retrying helps only if the program is still alive to retry. No transaction covers both stores in the ordinary case.

The usual cure is to **write once**, to the source of truth, and let the other stores follow from a record of what changed:

- With a **transactional outbox**, the program saves the data and a message saying "this changed" in one database transaction. A separate process delivers the messages. [Outbox and sagas](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md) teaches it.
- With **change data capture** (CDC), a tool reads the database's own log of changes and passes them on. PostgreSQL provides [logical decoding](https://www.postgresql.org/docs/current/logicaldecoding-explanation.html), which turns its write-ahead log into a stream of row changes.

Both deliver **later**, so the derived store lags, and both may deliver a change **more than once**, so applying it must be safe to repeat, as `apply` is. Watch the lag, and run a periodic check that compares the stores.

## Migrating away later

A choice that fits today can stop fitting. A move is possible if you prepare a little and do it in steps.

**Prepare now.** Keep database access behind a few functions or a module, not scattered through the code. Give records identifiers that do not depend on one product. Keep the list of access patterns up to date.

**Move in steps,** each of which can be undone:

1. Start sending every new change to the new store, through capture or an outbox.
2. Copy the old data (the **backfill**), without overwriting newer changes: versions again.
3. Compare the two stores until the differences are explained and gone.
4. Send some reads to both and compare the answers, returning the old one. These are **shadow reads**.
5. Move reads to the new store, a few users first.
6. Move writes, keeping the old store updated so that you can go back.
7. After a safe period, switch the old one off.

[Schema changes without downtime](https://sanoy24.github.io/system-design-academy-site/database-scaling/index.md) use the same pattern on a smaller scale. The expensive part is rarely the copying. It is the queries, transactions and reports that quietly relied on the old system.

## Trade-offs

| Choice | You gain | You give up |
|---|---|---|
| One relational database | Simplicity, correctness, any query | Easy spreading of writes |
| A partitioned store | Capacity that grows with machines | Unplanned queries, joins |
| A specialised store beside it | One job done very well | Simplicity, a single copy |
| Managed service | Less operating work | Control, and money |

## In real systems

**Figma** had months of headroom left on one PostgreSQL deployment when it needed to split its data. Its engineers [looked at other databases](https://www.figma.com/blog/how-figmas-databases-team-lived-to-tell-the-scale/), including several distributed SQL and NoSQL options, and chose to shard PostgreSQL themselves. Their reasons were the ones in this chapter: the risk and time of a migration, the expertise they already had, and a relational data model that NoSQL interfaces did not serve.

**Discord** went the other way with its messages. It kept them in Cassandra, partitioned by channel and time, and later [moved them to ScyllaDB](https://discord.com/blog/how-discord-stores-trillions-of-messages), checking the new store against the old by comparing reads.

**Amazon** built [Dynamo](https://www.allthingsdistributed.com/2007/10/amazons_dynamo.html) after finding that many services only needed access by primary key.

The same method gave different answers, because the workloads, teams and deadlines differed. Copying another company's choice without its reasons is copying only the cost.

## Common mistakes

**Choosing the product first** and inventing the reasons after.

**Designing for a scale that will not come.** You pay the complexity every day from the start.

**Ignoring the scale that will.** A write rate or size you can calculate today should not surprise you next year.

**Counting only speed.** Backups, upgrades and recovery decide how good your nights are.

**Trusting a vendor's benchmark,** which measures their workload, tuned by them.

**Dual writes with no repair.** The stores drift and nobody knows.

**A cache that became the only copy.** Check what you would lose if it were emptied.

**Never revisiting.** Write down which measurement would reopen the decision.

## Exercises

### 1. Must-have or score?

For a ticket-booking system, sort these: (a) no seat sold twice; (b) pleasant query language; (c) data stays in the country, by law; (d) low cost.

<details><summary>Solution</summary>

(a) and (c) are **must-haves**: failing either rules a candidate out. (b) and (d) are **scored**. Cost can become a must-have if there is a hard budget, so write the number down if there is one.

</details>

### 2. Estimate

A service logs 2,000 events a second on average, 300 bytes each, kept for 30 days, with three copies. How much storage? Which database would you examine first?

<details><summary>Solution</summary>

2,000 × 86,400 = 172.8 million events a day. × 300 bytes = 51.84 GB a day. × 30 = about 1.56 TB, × 3 copies = about **4.7 TB**, before indexes and compression. The data is append-only, read by time and expired in bulk, so a time-series or column-oriented store is worth examining, with partitioned PostgreSQL as the plain alternative. What the queries ask decides between them.

</details>

### 3. Re-score

In the chat table, the team hires two people who have run a wide-column cluster for years. Raise that score from 2 to 4. What happens?

<details><summary>Solution</summary>

Running it is weighted 20, so the total rises by 2 × 20 = 40, to **420** against PostgreSQL's 370. With the changed weights (running it at 30, room to grow at 10), it is 350 + 2 × 30 = 410 against 390: still ahead, narrowly. People's skills are part of the design.

</details>

### 4. Fool the benchmark

In `bench.py`, change `customers = rows // 20` to `customers = 5`. Predict the indexed query's time on a million rows, then run it.

<details><summary>Solution</summary>

Each customer now has about 200,000 orders. SQLite can still follow the index for that customer backwards by row id and stop after 5, so the indexed query stays fast. The query **without** an index becomes fast too: it reads the table backwards and finds 5 matching rows almost at once. A test with unrealistic data would tell you the index is not needed. The shape of the data, not only its size, decides the plan.

</details>

### 5. Break the fix

In `dual.py`, delete the line `apply("kettle", 50, 7)`, as if that change had been lost on the way. What does the output show, and what does it prove?

<details><summary>Solution</summary>

The last line shows `database=50 search=45  DISAGREE`. Version 6 is newer than what the index held, so it is applied, and the change to 50 never arrives. Versions protect against **old** changes, not **missing** ones. You also need delivery that retries until it succeeds (an outbox or CDC) and a check that compares.

</details>

## Check your understanding

```quiz
? A founder expects "millions of users one day" and wants a wide-column store on day one. What is the best reply?
% Scenario
- Agree, since changing later is impossible :: Changing later is costly but possible, and building for an unknown future has its own cost.
+ Estimate the load and list the queries first :: Right. Without those, the choice rests on a hope. A relational start keeps unplanned queries cheap.
- Refuse, because wide-column stores are only for very large companies :: The measure is the workload, not the size of the company.
- Use both, to be ready for either case :: Two databases double the running work before there is any user.
@ choosing

? Which is a must-have rather than a scored quality?
- The team finds the query language pleasant :: That is a preference to score.
+ Payment and order change atomically :: Yes. A candidate that cannot do it is out, whatever else it offers.
- Lower monthly cost than the other candidate :: Cost is usually weighed, unless there is a fixed limit.
- Good documentation and a large community around it :: Useful, and a matter of degree.
@ scoring

? Two candidates score 370 and 380. A small change of weights reverses them. What should you do?
- Pick the one with 380, since the method said so :: The gap is smaller than the error in the guesses.
- Add more qualities until one wins clearly :: Adding criteria to get a result only hides the uncertainty.
- Choose the newer product, since newer usually improves :: Age says nothing about fit.
+ Find out the facts the result turns on :: Right. Measure or learn those, then decide, and record the reason.
@ scoring

? A benchmark on 1,000 rows shows no difference with or without an index. What does it show about production with 50 million rows?
% Debugging
- The index is unnecessary and only slows writes :: At that size a full read is slow. The test could not see it.
+ Very little, since the test was far too small :: Yes. Test at the size and shape you expect.
- Both will be 50,000 times slower :: A B-tree index grows very slowly with size, while a full read grows in step.
- SQLite cannot be used to measure anything :: It can show the effect. The mistake was the data size.
! What does a full read of a tiny table cost?
@ benchmarks

? A comparison shows database B writing five times faster than database A. A writes to disk before confirming, and B does not. What is wrong?
% Architecture analysis
+ They promise different things, so the figures do not compare :: Right. Set the same durability on both, then measure.
- Nothing, speed is speed :: B may lose confirmed writes in a crash.
- A should also be tested with a smaller table :: Table size is not the unfairness here.
- The load generator must be on the same machine as the database :: That often makes the generator compete with the database.
@ benchmarks

? What makes a search index a safe second store?
- It is written by the same program as the database :: That is a dual write, which can leave it wrong.
- It has its own backups :: Useful, but it does not say which copy is right.
+ It can be rebuilt from the source of truth :: Yes. Then an error in it can be repaired by building it again.
- It is faster than the database at searching :: Speed is why it exists, not what makes it safe.
@ source of truth

? A program writes the database, then the search index. It crashes between them. What happens next, with no other measure?
- The database rolls back its change, since the second write failed :: The first write was committed on its own.
- The search index notices and fetches the change :: It has no way to know that a change happened.
- A retry of the second write runs on its own when the program restarts :: A restarted program does not remember what it had not recorded.
+ The stores stay different until something compares or rewrites them :: Right. Nothing recorded that work was owed.
! Where would the memory of the second write be?
@ dual writes

? What does an outbox or change data capture give you?
- One transaction that spans both databases :: The second store is updated later, outside the transaction.
- Both stores showing the new value at the same instant, always :: There is a lag, which you should measure.
+ A record of changes that is delivered until it arrives :: Yes. Because it may arrive twice, applying it must be safe to repeat.
- Exactly one delivery of every change :: Redelivery happens after crashes and timeouts.
@ dual writes

? During a migration, why compare reads from both stores before switching?
- To double the read capacity early :: Reading both adds load and serves no extra users.
+ To find wrong answers while users still get the old ones :: Right. Differences can be fixed with nothing at risk.
- Because the old store must be emptied first :: It is kept so that you can go back.
- To make the new store's cache unnecessary :: Warming is a side effect, not the reason.
@ migration

? Your team must choose a database for a library's catalogue, loans and members. Outline how you would decide, and what you expect.
% Design challenge
! How many loans a day could one library make?
= A sound outline: list the queries (search the catalogue, find a member's loans, what is overdue), the rules (**one copy cannot be lent twice**; a loan and the copy's status change together), and an estimate (even thousands of loans a day is far below one write a second on average). Must-haves: transactions and backups that restore. The expected result is **one relational database**, perhaps with its own text search, because nothing measured calls for more. Say what would reopen it, such as search quality that the database cannot reach.
@ choosing
```

## Summary

Choose from **shape, access patterns, correctness, size and rate, survival, operations, skill and cost**. Estimate before arguing. Start **relational** unless a measurement or calculation says otherwise. Apply **must-haves**, then weighted scores, and see whether a small change flips them. Benchmark at realistic size and shape. **Polyglot persistence** buys special strengths with real costs: keep one **source of truth**, avoid bare **dual writes**, and prefer an outbox or **change data capture**. Migrate in reversible steps.

That closes Part 3. You began with [tables and SQL](https://sanoy24.github.io/system-design-academy-site/relational-sql/index.md), then went underneath to [storage engines](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md), [indexes](https://sanoy24.github.io/system-design-academy-site/indexing/index.md) and [query plans](https://sanoy24.github.io/system-design-academy-site/query-optimization/index.md). You saw how data stays correct with [transactions](https://sanoy24.github.io/system-design-academy-site/transactions/index.md) and [isolation](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md), how it is copied with [replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md) and split with [partitioning](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md) and [consistent hashing](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md), and what other shapes of database offer: [key-value and document](https://sanoy24.github.io/system-design-academy-site/key-value-document/index.md), [wide-column, graph and time-series](https://sanoy24.github.io/system-design-academy-site/specialized-databases/index.md).

Yet the cheapest query is the one you never send to the database. Many systems answer most reads from a copy held close by and fast. That raises its own questions: what to keep, for how long, and what happens when it is wrong. Part 4 starts with [why caching works](https://sanoy24.github.io/system-design-academy-site/caching-basics/index.md).

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can turn a product description into queries, rules and estimates
I can give the reasons for a relational default, and the signs against it
I can separate must-haves from scored qualities and test the result
I can name the ways a benchmark misleads
I can say which store is the source of truth and how the others follow
I can show two ways a dual write goes wrong
I can outline a migration whose steps can be undone
I can say which measurement would make me revisit a choice
```
