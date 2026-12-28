# Query Execution and Optimization

> Follow a query through parser, planner and executor, read a query plan, compare scans and joins, and find the step that costs the time.

Source: https://sanoy24.github.io/system-design-academy-site/query-optimization/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> You say what you want, and the database guesses how to get it. When a query is slow, compare its guesses with what really happened.

A report page took 40 ms when the shop had a thousand orders. With half a million it takes four seconds. Nobody changed the code. In another team, a query that had been fast for a year became slow on a Tuesday morning, with the same table, the same index and the same SQL.

An SQL statement says *what* you want. It does not say how to get it. Which table to read first, whether to use an index, how to match rows from two tables: the database decides all of that, each time, by guessing. This chapter is about how it guesses, how to read what it decided, and what to do when the guess is wrong, including the case where the database is innocent and your program is asking five hundred times for something it could ask once.

## What you will learn

By the end of this chapter you should be able to:

- Describe the path of a query through the parser, planner and executor.
- Read a plan from `EXPLAIN` and `EXPLAIN ANALYZE`, and find the line that costs the time.
- Work out a planner's cost and row estimate by hand, and explain why an estimate can be badly wrong.
- Say when each kind of table scan and each join method is the cheapest.
- Recognise a sort or hash that spilled to disk.
- Find the N+1 query pattern in application code and remove it in two different ways.

You need [indexing](https://sanoy24.github.io/system-design-academy-site/indexing/index.md): selectivity, composite, covering and partial indexes. From [storage engines](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md) you need pages, the buffer pool (the database's page cache in memory) and the difference between sequential and random reads. Tables, joins and `GROUP BY` are in [relational databases and SQL](https://sanoy24.github.io/system-design-academy-site/relational-sql/index.md).

## Start with a delivery round

You give a driver a list of addresses and say "deliver these". You do not say which streets to take. A good driver looks at the list and at what they know about the town: how many parcels go to each district, which roads are slow. Then they pick a route *before* leaving.

The route is only as good as that knowledge. If the driver believes a district has two parcels and it has two thousand, they will take the bicycle. Nothing is wrong with their reasoning. The number they started from was wrong.

A database works the same way. It keeps a summary of your data, estimates how many rows each step will produce, prices several routes, and picks the cheapest. The comparison is weak in one place: a driver notices after ten streets that the plan is silly and changes it. A database normally does not. It runs the plan it chose to the end.

## What happens to a query

```mermaid
flowchart TB
  A["SQL text"] --> B["Parser<br/>checks and builds a tree"]
  B --> C["Rewriter<br/>expands views"]
  C --> D["Planner<br/>prices plans, picks one"]
  S[("Statistics about<br/>the data")] --> D
  D --> E["Executor<br/>runs the plan"]
  E --> R["Rows"]
```

1. The **parser** checks the grammar and turns the text into a tree. It then checks that the tables and columns exist and that the types fit.
2. A **rewriter** step changes the tree where rules require it. The usual case is replacing a view, which is a stored query, with its definition.
3. The **planner** (also called the **optimizer**) considers different ways to compute the same result and estimates the price of each. It uses **statistics**: stored summaries of the data.
4. The **executor** runs the cheapest plan and returns the rows.

A **query plan** is a tree of steps, called **nodes**. Rows flow from the bottom of the tree to the top. A node at the bottom reads a table or an index. A node above it filters, joins, sorts or counts what comes from below. Each node asks its children for one row (or a few) at a time, so a node such as `LIMIT` can stop the whole tree early.

The number of possible plans grows very fast with the number of joined tables. PostgreSQL searches nearly all of them for small queries, and switches to a [heuristic search](https://www.postgresql.org/docs/18/planner-optimizer.html) (rules of thumb that may miss the best plan) once a query has about [12 tables](https://www.postgresql.org/docs/18/runtime-config-query.html) by default.

## Build it: a database you can question

The plans in this chapter come from PostgreSQL 18. With Docker installed, this starts a throwaway server:

```bash
docker run --name sql-lab -e POSTGRES_PASSWORD=learn -d postgres:18
```

Wait a few seconds, then save this as `shop.sql`. It makes 20,000 customers and 500,000 orders. `generate_series` produces the numbers 1, 2, 3 and so on, and the rest is arithmetic to spread values around:

```sql
DROP TABLE IF EXISTS orders, customers;
CREATE TABLE customers (
  id      int PRIMARY KEY,
  name    text NOT NULL,
  city    text NOT NULL,
  country text NOT NULL
);
INSERT INTO customers
SELECT i, 'customer ' || i,
       (ARRAY['Lagos','Abuja','Nairobi','Mombasa','Accra',
              'Kumasi','Cairo','Giza','Dakar','Thies'])[1 + i % 10],
       (ARRAY['Nigeria','Nigeria','Kenya','Kenya','Ghana',
              'Ghana','Egypt','Egypt','Senegal','Senegal'])[1 + i % 10]
FROM generate_series(1, 20000) AS i;

CREATE TABLE orders (
  id          int PRIMARY KEY,
  customer_id int NOT NULL REFERENCES customers,
  status      text NOT NULL,
  total       int NOT NULL,
  created     date NOT NULL
);
INSERT INTO orders
SELECT i, 1 + (i * 7919::bigint) % 20000,
       CASE WHEN i % 100 = 0 THEN 'open' ELSE 'done' END,
       (i * 37) % 1000,
       date '2025-01-01' + (i / 1400)
FROM generate_series(1, 500000) AS i;
CREATE INDEX orders_customer ON orders (customer_id);
CREATE INDEX orders_created  ON orders (created);
VACUUM ANALYZE;
```

Load it and open a prompt:

```bash
docker cp shop.sql sql-lab:/shop.sql
docker exec sql-lab psql -U postgres -f /shop.sql
docker exec -it sql-lab psql -U postgres
```

(In Git Bash on Windows, write `//shop.sql` with two slashes.) Type the queries that follow at the `psql` prompt. When you are done, `docker rm -f sql-lab` deletes the server.

Your **estimates** should match the ones shown here or be very close. Your **times** will differ, and will change from run to run. That is normal.

## Reading a plan

Put `EXPLAIN` in front of a query and the database shows the plan **without running it**:

```sql
EXPLAIN SELECT * FROM orders WHERE total > 500;
```

```text
 Seq Scan on orders  (cost=0.00..9435.00 rows=248457 width=21)
   Filter: (total > 500)
```

- `Seq Scan on orders` is the node: read the whole table, page after page.
- `cost=0.00..9435.00` is the price in the planner's own units. The first number is the cost before the first row can come out. The second is the cost of producing all rows.
- `rows=248457` is how many rows the planner **expects** this node to return. It is an estimate from statistics, and may differ a little on your machine.
- `width=21` is the expected size of a row in bytes.
- `Filter` is a condition checked on each row after reading it.

`EXPLAIN ANALYZE` **runs the query** and prints what really happened beside what was expected:

```sql
EXPLAIN ANALYZE SELECT * FROM orders WHERE customer_id = 42;
```

```text
 Bitmap Heap Scan on orders  (cost=4.62..98.28 rows=25 width=21)
     (actual time=0.325..0.807 rows=25.00 loops=1)
   Recheck Cond: (customer_id = 42)
   Heap Blocks: exact=25
   Buffers: shared hit=25 read=3
   ->  Bitmap Index Scan on orders_customer
         (cost=0.00..4.61 rows=25 width=0)
         (actual time=0.282..0.283 rows=25.00 loops=1)
         Index Cond: (customer_id = 42)
         Index Searches: 1
         Buffers: shared read=3
 Planning Time: 0.112 ms
 Execution Time: 0.856 ms
```

(Long lines are wrapped here, and a few lines about planning are left out, as in the rest of the chapter.)

Read from the most indented line outwards. The index scan finds where customer 42's orders are. The heap scan above it fetches those pages from the table. `->` marks a child node.

- `actual time=0.325..0.807` is milliseconds to the first and last row.
- `rows=25.00` is the real count. Here the estimate, 25, was exact.
- `Buffers` counts pages: `hit` was already in the buffer pool, `read` had to be requested from the operating system. PostgreSQL 18 [includes this with `ANALYZE`](https://www.postgresql.org/docs/18/using-explain.html); older versions need `EXPLAIN (ANALYZE, BUFFERS)`.

Two traps catch almost everyone.

**`loops`.** When a node runs many times, its `actual time` and `rows` are [averages per run](https://www.postgresql.org/docs/18/using-explain.html). A line saying `0.029 ms, rows=25, loops=20000` cost 580 ms in total and returned 500,000 rows.

**`ANALYZE` executes.** `EXPLAIN ANALYZE DELETE ...` really deletes. To examine a change without keeping it, wrap it in a transaction and throw it away (the [next chapter](https://sanoy24.github.io/system-design-academy-site/transactions/index.md) explains these words):

```sql
BEGIN;
EXPLAIN ANALYZE UPDATE orders SET total = total
WHERE customer_id = 42;
ROLLBACK;
```

## How a plan is priced

The planner's **cost** is a sum of small prices. These are the [defaults](https://www.postgresql.org/docs/18/runtime-config-query.html):

| Setting | Default | Charged for |
|---|---|---|
| `seq_page_cost` | 1.0 | Each page read in order |
| `random_page_cost` | 4.0 | Each page read out of order |
| `cpu_tuple_cost` | 0.01 | Each row processed |
| `cpu_operator_cost` | 0.0025 | Each comparison or function call |

The unit is "the price of reading one page in order". It is not milliseconds. Costs are only for comparing plans for the same query on the same server.

You can check the arithmetic. The database records how big it believes each table is:

```sql
SELECT relpages, reltuples FROM pg_class
WHERE relname = 'orders';
```

```text
 relpages | reltuples
----------+-----------
     3185 |    500000
```

A sequential scan with one condition costs:

- 3,185 pages × 1.0 = 3,185
- 500,000 rows × 0.01 = 5,000
- 500,000 comparisons × 0.0025 = 1,250

Total **9,435**, exactly the number in the plan above. Without the `WHERE` it would be 8,185.

The default `random_page_cost` of 4 is a compromise. The documentation says real random access to durable storage is normally [much dearer than that](https://www.postgresql.org/docs/18/runtime-config-query.html), but many index reads are served from cache. If your whole database fits in memory, a lower value describes it better.

## Statistics and row estimates

Almost everything depends on one guess: **how many rows will come out of each node?** Predicting that number is called **cardinality estimation** (cardinality means "number of items").

The command `ANALYZE` (not the same as the option of `EXPLAIN`) reads a sample of each table and stores, per column, such things as the number of distinct values, the most common values with their frequencies, and a rough picture of how the rest are spread. You can read it:

```sql
SELECT attname, n_distinct, most_common_vals, most_common_freqs
FROM pg_stats
WHERE tablename = 'orders' AND attname = 'status';
```

```text
 attname | n_distinct | most_common_vals |    most_common_freqs
---------+------------+------------------+--------------------------
 status  |          2 | {done,open}      | {0.99016666,0.009833333}
```

For `status = 'open'` the planner multiplies 500,000 by 0.0098 and expects about 4,900 rows. The true number is 5,000. It is a sample, so your decimals will differ.

A background process called autovacuum runs `ANALYZE` for you when enough rows have changed: by default [50 rows plus 10% of the table](https://www.postgresql.org/docs/18/runtime-config-vacuum.html). On a table of 100 million rows that is ten million changes. Until then the planner works from old numbers. After a large load or delete, run `ANALYZE` yourself.

### When columns are not independent

For two conditions joined by `AND`, the planner [by default multiplies their fractions](https://www.postgresql.org/docs/18/planner-stats.html), as if they had nothing to do with each other. In our data, everyone in Lagos is in Nigeria.

```sql
EXPLAIN ANALYZE SELECT * FROM customers
WHERE city = 'Lagos' AND country = 'Nigeria';
```

```text
 Seq Scan on customers  (cost=0.00..454.00 rows=400 width=30)
     (actual time=0.016..2.110 rows=2000.00 loops=1)
   Filter: ((city = 'Lagos'::text) AND (country = 'Nigeria'::text))
   Rows Removed by Filter: 18000
```

Expected 400, got 2,000. The sum is 20,000 × 0.1 (one city in ten) × 0.2 (one country in five) = 400. The second condition removes nothing, but the planner does not know that. With four such conditions the estimate could be off by hundreds of times, and a method chosen for 3 rows would be applied to 3,000.

You can tell the database that the columns are related:

```sql
CREATE STATISTICS customers_place (dependencies)
  ON city, country FROM customers;
ANALYZE customers;
EXPLAIN SELECT * FROM customers
WHERE city = 'Lagos' AND country = 'Nigeria';
```

```text
 Seq Scan on customers  (cost=0.00..454.00 rows=2000 width=30)
   Filter: ((city = 'Lagos'::text) AND (country = 'Nigeria'::text))
```

This is the single most useful habit in reading plans: **compare estimated rows with actual rows**, from the bottom of the tree upwards. The first node where they differ by ten times or more is usually where the plan went wrong.

## Ways to read one table

The same question can be answered by different **scans**. Watch the planner change its mind on the `created` column as the share of rows grows:

```sql
EXPLAIN SELECT * FROM orders WHERE created = '2025-03-01';
EXPLAIN SELECT * FROM orders WHERE created < '2025-02-01';
EXPLAIN SELECT * FROM orders WHERE created > '2025-02-01';
```

```text
 Index Scan using orders_created on orders
     (cost=0.42..44.78 rows=1392 width=21)
 Index Scan using orders_created on orders
     (cost=0.42..1181.19 rows=42958 width=21)
 Seq Scan on orders  (cost=0.00..9435.00 rows=455650 width=21)
```

| Scan | What it does | Cheapest when |
|---|---|---|
| **Sequential** | Reads every page in order | A large share of rows is wanted, or the table is small |
| **Index** | Walks the index and fetches each row as it goes | Few rows, or rows wanted in index order |
| **Bitmap** | Collects all matching positions first, then reads those pages in order | A middling number of rows, scattered across the table |
| **Index-only** | Answers from the index alone | The index covers the query |

The **bitmap scan** you saw for customer 42 is the compromise. The index part builds a map of which pages hold matches. The heap part visits each of those pages once, in the order they lie on disk, and rechecks the condition where the map is not exact. It can also combine two indexes by merging their maps.

The `created` column is a special case worth noticing. Orders were inserted in date order, so rows with near dates sit on neighbouring pages. PostgreSQL measures this (the statistic is called `correlation`), and it makes an index scan on `created` much cheaper than one on a scattered column returning as many rows.

So "the database is not using my index" is often the correct decision. To read 91% of a table through an index would mean reading the index *and* almost every page, many of them repeatedly.

## Ways to join two tables

A join has to find, for each row on one side, the matching rows on the other. There are three methods.

**Nested loop.** For each row of the outer input, look through the inner input. Without an index that is rows × rows. With an index on the join column it is one short lookup per outer row, which is excellent when there are few outer rows.

**Hash join.** Read the smaller input into a hash table keyed by the join column, then read the larger one and look each row up. Each input is read once. It works only for equality, and nothing comes out until the hash table is built.

**Merge join.** If both inputs are sorted on the join column, walk down them side by side, like merging two sorted lists. It is attractive when an index already provides the order, or when the result must be sorted that way anyway.

You can write all three in a few lines. Save as `joins.py`:

```python
customers = [(c, f"customer {c}") for c in range(1, 1001)]
orders = [(o, 1 + o * 7 % 1000) for o in range(1, 5001)]

def nested_loop(left, right):
    out, steps = [], 0
    for cid, name in left:
        for oid, owner in right:
            steps += 1
            if owner == cid:
                out.append((name, oid))
    return out, steps

def hash_join(left, right):
    table, steps = {}, 0
    for cid, name in left:              # build on the smaller input
        table[cid] = name
        steps += 1
    out = []
    for oid, owner in right:            # probe with the larger one
        steps += 1
        if owner in table:
            out.append((table[owner], oid))
    return out, steps

def merge_join(left, right):
    """Both inputs sorted by customer id; left ids are unique."""
    out, steps, i, j = [], 0, 0, 0
    while i < len(left) and j < len(right):
        steps += 1
        (cid, name), (oid, owner) = left[i], right[j]
        if owner == cid:
            out.append((name, oid))
            j += 1
        elif owner < cid:
            j += 1
        else:
            i += 1
    return out, steps

by_owner = sorted(orders, key=lambda row: row[1])
expected = sorted(nested_loop(customers, orders)[0])
for label, result in [
    ("nested loop", nested_loop(customers, orders)),
    ("hash join", hash_join(customers, orders)),
    ("merge join", merge_join(customers, by_owner)),
]:
    rows, steps = result
    assert sorted(rows) == expected
    print(f"{label:<12}{len(rows):>6} rows{steps:>10,} steps")
```

```text
nested loop   5000 rows 5,000,000 steps
hash join     5000 rows     6,000 steps
merge join    5000 rows     5,999 steps
```

Same answer, and a difference of more than 800 times. The merge join's count leaves out the sorting it needed first, and a real nested loop would use an index where it could.

Now the database's choices. For one customer, a nested loop wins:

```sql
EXPLAIN ANALYZE SELECT c.name, o.total
FROM customers c JOIN orders o ON o.customer_id = c.id
WHERE c.id = 42;
```

```text
 Nested Loop  (cost=4.90..106.84 rows=25 width=18)
     (actual time=0.095..0.149 rows=25.00 loops=1)
   ->  Index Scan using customers_pkey on customers c
         (actual time=0.043..0.044 rows=1.00 loops=1)
   ->  Bitmap Heap Scan on orders o
         (actual time=0.046..0.093 rows=25.00 loops=1)
```

For totals per city, every order is needed, and the planner builds a hash table of the 20,000 customers:

```sql
EXPLAIN ANALYZE SELECT c.city, sum(o.total)
FROM customers c JOIN orders o ON o.customer_id = c.id
GROUP BY c.city;
```

```text
 Finalize GroupAggregate
   ->  Gather Merge  (Workers Launched: 2)
         ->  Sort
               ->  Partial HashAggregate
                     ->  Hash Join  (rows=166666.67 loops=3)
                           ->  Parallel Seq Scan on orders o
                           ->  Hash
                                 ->  Seq Scan on customers c
                                 Buckets: 32768  Batches: 1
                                 Memory Usage: 1116kB
 Execution Time: 153.167 ms
```

(Trimmed to the node names and the useful details.) Three processes share the work: each scans a third of `orders` and adds up its own part, and the top combines the parts. That is why the join shows 166,667 rows with `loops=3`.

To see what the planner saved you from, forbid the better methods for one session. The `enable_` settings are a [crude tool for investigating](https://www.postgresql.org/docs/18/runtime-config-query.html), not something to leave on:

```sql
SET enable_hashjoin = off;
SET enable_mergejoin = off;
SET enable_memoize = off;
EXPLAIN ANALYZE SELECT c.city, sum(o.total)
FROM customers c JOIN orders o ON o.customer_id = c.id
GROUP BY c.city;
RESET ALL;
```

The plan becomes a nested loop with `loops=20000` on the inner index scan. In one run it took 826 ms and touched 560,154 buffers, against 153 ms and 3,663 for the hash join. Part of the time gap is that this plan used one process instead of three. The buffer count is the fairer comparison.

(`enable_memoize` also had to go: **memoize** is an extra node that caches inner results of a nested loop for repeated keys.)

That is the classic disaster: the planner expects 5 outer rows, picks a nested loop, and 50,000 arrive.

## Sorting, hashing and spilling to disk

Sorting and hashing need memory. PostgreSQL gives each such node up to `work_mem`, [4 MB by default](https://www.postgresql.org/docs/18/runtime-config-resource.html) (hash nodes get twice that). If the data does not fit, the node **spills**: it writes pieces to temporary files and combines them afterwards.

```sql
EXPLAIN ANALYZE SELECT * FROM orders ORDER BY total;
SET work_mem = '64MB';
EXPLAIN ANALYZE SELECT * FROM orders ORDER BY total;
RESET work_mem;
EXPLAIN ANALYZE SELECT * FROM orders ORDER BY total LIMIT 10;
```

The line to look for in each:

```text
   Sort Method: external merge  Disk: 16656kB
   Sort Method: quicksort  Memory: 31820kB
   Sort Method: top-N heapsort  Memory: 25kB
```

- `external merge` means the sort spilled: 16 MB went to disk.
- With 64 MB it fitted in memory. It needed almost twice the disk figure, because rows are stored more compactly in the temporary file.
- With `LIMIT 10` the database keeps only the 10 best rows seen so far, in 25 kB, whatever the table size.

In one run of each, the in-memory sort was not faster than the spilling one, probably because the temporary files never left the operating system's cache. On a busy server with slow storage, spilling costs much more. Measure before raising settings.

A hash join spills too. It shows as `Batches` greater than 1, and `temp read` in the buffer counts.

Do not raise `work_mem` for the whole server without thought. The limit is **per node, per process**. A query with three sorts, run by 100 sessions, could take 300 times the setting. Set it for the one session or job that needs it.

## Parameters and cached plans

Applications send queries with parameters, which protects against [SQL injection](https://sanoy24.github.io/system-design-academy-site/relational-sql/index.md). A database can then plan the statement once and reuse the plan. But the best plan may depend on the value. Add an index on `status`, then ask:

```sql
CREATE INDEX orders_status ON orders (status);
ANALYZE orders;
PREPARE by_status(text) AS
  SELECT * FROM orders WHERE status = $1;
EXPLAIN EXECUTE by_status('open');
EXPLAIN EXECUTE by_status('done');
SET plan_cache_mode = force_generic_plan;
EXPLAIN EXECUTE by_status('open');
RESET plan_cache_mode;
DROP INDEX orders_status;
```

```text
 Index Scan using orders_status on orders
     (cost=0.42..573.74 rows=5000 width=21)
 Seq Scan on orders  (cost=0.00..9435.00 rows=495000 width=21)
 Index Scan using orders_status on orders
     (cost=0.42..7253.12 rows=250000 width=21)
     Index Cond: (status = $1)
```

The first two are **custom plans**, made for the value given: an index for the rare status, a full scan for the common one. The third is a **generic plan**, made without knowing the value. It can only assume an average one: two values, so half the table.

By default PostgreSQL uses custom plans for the [first five executions](https://www.postgresql.org/docs/18/sql-prepare.html), then switches to the generic plan if its estimated cost is not much higher than the average of those. So a statement can change behaviour on its sixth run. If a query is fast when you paste it with real values and slow from the application, this is one thing to check.

## The N+1 problem

The last cause of slow pages is one no plan will show you, because every query in it is fast.

A page lists 100 orders with each customer's name. The code loads the orders with one query, then, inside a loop, loads each customer. That is 1 + 100 = **101 queries**. This is the **N+1 problem**, which you met for [GraphQL resolvers](https://sanoy24.github.io/system-design-academy-site/rpc-graphql/index.md). Against a database it usually arrives through an **ORM** (object-relational mapper), a library that turns rows into objects. Writing `order.customer.name` looks like reading a field and may send a query. This is **lazy loading**, and it is the [default in SQLAlchemy](https://docs.sqlalchemy.org/en/20/orm/queryguide/relationships.html), for example.

Each query is cheap. The cost is the **round trip**: send, wait, receive. The next program uses SQLite, which runs inside your process and has no network, so it sleeps 1 ms per query to stand in for one. Save as `nplus1.py`:

```python
import sqlite3
import time

ROUND_TRIP = 0.001          # seconds: a stand-in for the network

db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE customer (id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE purchase (id INTEGER PRIMARY KEY,
                       customer_id INTEGER, total INTEGER);
""")
db.executemany("INSERT INTO customer VALUES (?, ?)",
               [(i, f"customer {i}") for i in range(1, 1001)])
db.executemany("INSERT INTO purchase VALUES (?, ?, ?)",
               [(i, 1 + i * 7 % 1000, i % 90)
                for i in range(1, 100_001)])

calls = 0

def query(sql, args=()):
    global calls
    calls += 1
    time.sleep(ROUND_TRIP)
    return db.execute(sql, args).fetchall()

PAGE = "SELECT id, customer_id, total FROM purchase " \
       "ORDER BY id DESC LIMIT ?"

def one_by_one(n):
    rows = []
    for pid, cid, total in query(PAGE, (n,)):
        [(name,)] = query(
            "SELECT name FROM customer WHERE id = ?", (cid,))
        rows.append((pid, name, total))
    return rows

def batched(n):
    page = query(PAGE, (n,))
    ids = sorted({cid for _, cid, _ in page})
    marks = ",".join("?" * len(ids))
    names = dict(query(
        f"SELECT id, name FROM customer WHERE id IN ({marks})", ids))
    return [(pid, names[cid], total) for pid, cid, total in page]

def joined(n):
    return query(
        "SELECT p.id, c.name, p.total FROM purchase p "
        "JOIN customer c ON c.id = p.customer_id "
        "ORDER BY p.id DESC LIMIT ?", (n,))

print(f"{'rows':>4}  {'strategy':<11}{'queries':>8}{'ms':>7}")
for n in (10, 100, 500):
    results = []
    for load in (one_by_one, batched, joined):
        calls = 0
        start = time.perf_counter()
        results.append(load(n))
        ms = (time.perf_counter() - start) * 1000
        print(f"{n:>4}  {load.__name__:<11}{calls:>8}{ms:>7.0f}")
    assert results[0] == results[1] == results[2]

plan = "EXPLAIN QUERY PLAN "
by_customer = "SELECT total FROM purchase WHERE customer_id = 7"
print(db.execute(plan + by_customer).fetchall()[0][3])
db.execute("CREATE INDEX purchase_customer ON purchase(customer_id)")
print(db.execute(plan + by_customer).fetchall()[0][3])
```

One run. The times vary with the machine and the operating system's sleep:

```text
rows  strategy    queries     ms
  10  one_by_one       11     17
  10  batched           2      4
  10  joined            1      2
 100  one_by_one      101    160
 100  batched           2      3
 100  joined            1      2
 500  one_by_one      501    823
 500  batched           2      7
 500  joined            1      3
SCAN purchase
SEARCH purchase USING INDEX purchase_customer (customer_id=?)
```

- One query per row grows with the page. In testing on a developer's machine with 10 rows, nobody notices. That is why this bug reaches production.
- **Batching** collects the ids and fetches them in one `IN` list (in PostgreSQL, `= ANY($1)` with an array). Two queries at any size.
- **Joining** asks once. One query at any size.
- The last two lines are SQLite's version of `EXPLAIN`: a scan of the whole table before the index, a search after it.

Join or batch? A join is simplest when each row has **one** related row. When it has many, a join repeats the parent's columns on every child line, and joining two child collections at once multiplies them: an order with 10 lines and 5 payments becomes 50 rows. Batching, one query per collection, avoids that. ORMs offer both: Django's [`select_related`](https://docs.djangoproject.com/en/stable/ref/models/querysets/) joins, and `prefetch_related` runs one extra query per relation.

To catch N+1, **count queries per request**, in logs or in a test that fails above a limit. SQLAlchemy can also be told to [raise an error](https://docs.sqlalchemy.org/en/20/orm/queryguide/relationships.html) on a lazy load.

## Worked example: the newest open orders

A support screen runs this, and someone reports that it is sometimes slow:

```sql
SELECT * FROM orders WHERE status = 'open'
ORDER BY created DESC LIMIT 20;
```

**Step 1: look, with real values.** `EXPLAIN ANALYZE` shows:

```text
 Limit  (actual time=0.119..0.618 rows=20.00 loops=1)
   Buffers: shared hit=29 read=3
   ->  Index Scan Backward using orders_created on orders
         Filter: (status = 'open'::text)
         Rows Removed by Filter: 1838
 Execution Time: 0.669 ms
```

It walks the date index from the newest end and throws away rows that are not open. One row in 100 is open, so 20 results cost about 2,000 rows. Fine today.

**Step 2: ask when it would be bad.** The plan relies on open rows turning up soon. Ask for a status with no rows:

```sql
EXPLAIN ANALYZE SELECT * FROM orders WHERE status = 'lost'
ORDER BY created DESC LIMIT 20;
```

This reads the whole table: `Rows Removed by Filter: 166667` in each of three processes, 3,185 buffers, about 29 ms. It grows with the table. A status that is rare, or concentrated in old rows, behaves almost the same.

**Step 3: give it an index that matches the question.** Only open orders matter here, so use a [partial index](https://sanoy24.github.io/system-design-academy-site/indexing/index.md) on the sort column:

```sql
CREATE INDEX orders_open ON orders (created)
WHERE status = 'open';
```

```text
 Limit  (actual time=0.045..0.069 rows=20.00 loops=1)
   Buffers: shared hit=13 read=2
   ->  Index Scan Backward using orders_open on orders
 Execution Time: 0.089 ms
```

15 pages touched instead of 32, nothing thrown away, and the cost stays near 20 rows however many finished orders pile up. It is small, since it holds 1% of rows.

**Step 4: state the price.** Every insert, and every change of status, now maintains one more index. For a screen used all day that is worth it. For a report run monthly it would not be.

The method is the point: measure with real values, find rows that are read and then thrown away, think about which values make it worse, change one thing, measure again.

## Trade-offs

| Approach | Gains | Costs |
|---|---|---|
| Add an index | Fewer pages read | Slower writes, more space |
| Rewrite the query | Free at write time | Harder to read; may stop helping as data changes |
| Extended statistics | Better estimates | Slower `ANALYZE`; you must know the columns |
| More `work_mem` | No spilling | Memory risk under concurrency |
| Precompute the result | Reading becomes trivial | Stale data and code to keep it fresh |

A few rewrites help often enough to remember. Compare the column itself, not a function of it: `created >= '2026-01-01'` can use an index on `created`, while `extract(year FROM created) = 2026` cannot. Ask only for the columns you need. Use [keyset pagination](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md) instead of a large `OFFSET`, which reads and discards every skipped row.

And sometimes the answer is that no plan will do. A total over two years of orders must read two years of orders. Precompute it, or move that work off the database that serves users, which [choosing a database](https://sanoy24.github.io/system-design-academy-site/choosing-a-database/index.md) returns to.

## In real systems

**PostgreSQL** ships [`pg_stat_statements`](https://www.postgresql.org/docs/18/pgstatstatements.html), which records for each statement shape (constants replaced by `$1`) how often it ran and its total time. It must be loaded at server start. Sort by **total** time: a 2 ms query run a million times matters more than a 2 s report run daily.

**MySQL** has `EXPLAIN`, and [`EXPLAIN ANALYZE`](https://dev.mysql.com/doc/refman/8.4/en/explain.html), which runs the statement and prints a tree with estimated and actual rows. Its manual describes [nested-loop joins](https://dev.mysql.com/doc/refman/8.4/en/nested-loop-joins.html) and [hash joins](https://dev.mysql.com/doc/refman/8.4/en/hash-joins.html), used for equality joins where no index applies; a join buffer that is too small spills to disk. It describes no merge join, so do not carry that expectation over from PostgreSQL.

**SQLite** [implements all joins as nested loops](https://sqlite.org/optoverview.html), so an index on the join column matters even more there.

## Common mistakes

**Tuning from the SQL text.** Guessing which part is slow is usually wrong. Run `EXPLAIN ANALYZE`.

**Testing on tiny data.** With 100 rows everything is a sequential scan and every method is instant.

**Reading `actual time` without `loops`.** The cheap-looking line with 20,000 loops is the expensive one.

**Running `EXPLAIN ANALYZE` on a `DELETE` in production.** It deletes.

**Forcing a plan permanently.** Turning off a join method hides a bad estimate and harms other queries. Fix the estimate or the index.

**An index for every slow query.** Each one slows writes, and many are never used.

**Fixing N+1 by caching each lookup.** The first load still sends N queries, and you now have stale data to worry about.

## Exercises

### 1. Price a scan

A table has 2,000 pages and 100,000 rows. Using the default settings, what is the cost of a sequential scan with no condition? With two conditions on each row?

<details><summary>Solution</summary>

No condition: 2,000 × 1.0 + 100,000 × 0.01 = **3,000**.

Two conditions: add 100,000 × 2 × 0.0025 = 500, giving **3,500**. (The real system may evaluate the second only when the first passes, but the planner charges for the comparisons in this simple way.)

</details>

### 2. Spot the bad node

A plan has these lines, from the bottom up: an index scan on `users` with `rows=3` estimated and `rows=42000` actual; above it a nested loop whose inner index scan shows `loops=42000`. What happened, and what would you do first?

<details><summary>Solution</summary>

The estimate at the scan is 14,000 times too small. Believing 3 rows would arrive, the planner chose a nested loop, which did 42,000 lookups instead.

Fix the estimate, not the join. Run `ANALYZE` on `users`. If the estimate stays wrong, look at the conditions: several related columns suggest extended statistics, and a function around a column can leave the planner guessing.

</details>

### 3. Count the queries

A page shows 30 blog posts, each with its author, its tags and its comment count. The code loads posts, then for each post runs one query for the author, one for the tags and one for the count. How many queries? Write the plan with as few as is sensible.

<details><summary>Solution</summary>

1 + 30 × 3 = **91**.

Better: **3** queries. One for posts joined to authors (one author per post). One for the tags of all 30 post ids. One for the counts: `SELECT post_id, count(*) FROM comment WHERE post_id = ANY($1) GROUP BY post_id`. Posts with no comments are missing from that result, so the code must default to 0.

</details>

### 4. Make the merge join general

`merge_join` assumes that customer ids are unique on the left. Predict what goes wrong if a customer appears twice, then test it.

<details><summary>Solution</summary>

After a match the code advances only the right side. When the right side moves past that id, the left pointer moves to the duplicate, but the matching right rows are already behind it. The duplicate gets no matches, so rows are missing.

A full merge join remembers where the block of equal keys began on the right and goes back to it for each left row with that key. Testing with `customers[:1] * 2 + customers[1:]` and comparing with `nested_loop` shows the missing rows.

</details>

### 5. Sixth time unlucky

A service says one endpoint is slow "after it has been up for a while", but only for your largest customer. The same SQL pasted into `psql` is fast. Give a likely explanation and two ways to check it.

<details><summary>Solution</summary>

The application uses a prepared statement. After five executions the server may switch to a generic plan, made for an average customer, which suits the largest one badly. Pasting the SQL with the real id gives a custom plan.

Check: `PREPARE` the statement in `psql` and `EXPLAIN EXECUTE` it with `plan_cache_mode` set to `force_generic_plan`, then `force_custom_plan`, and compare. If confirmed, force custom plans for that session or statement.

</details>

## Check your understanding

```quiz
? What is the difference between `EXPLAIN` and `EXPLAIN ANALYZE` in PostgreSQL?
- `EXPLAIN ANALYZE` first refreshes the table's statistics and then shows the improved plan :: That is the separate command `ANALYZE`. The option only reports on a run.
+ `EXPLAIN ANALYZE` runs the statement and reports actual rows and times :: Yes, so a `DELETE` examined this way really deletes unless you roll it back.
- `EXPLAIN ANALYZE` shows more plans, including the rejected ones :: Both show only the chosen plan.
- `EXPLAIN` runs the query but hides the rows :: Plain `EXPLAIN` does not run it at all.
@ reading plans

? A node shows `actual time=0.010..0.040 rows=2 loops=50000` (times in ms, last value 0.040). About how long did it take in total?
+ About 2 seconds :: Yes. 0.040 ms × 50,000 loops is 2,000 ms.
- 0.04 ms :: That is the average for one loop.
- About 0.05 ms, the two times added together :: The two times are first row and last row of one run, not parts to add.
- It cannot be known from a plan :: Times are averages per loop, so multiplying gives the total.
@ reading plans

? A query filters on `city = 'Lagos' AND country = 'Nigeria'`. The planner expects 400 rows and gets 2,000. Why?
- The table has not been analyzed since it was created :: Each single-column fraction was correct, so statistics existed.
- The index on the two columns is damaged :: There is no such index, and damage would not change an estimate.
- Comparisons on text columns are always estimated at one fifth of the table, whatever the data holds :: The fractions came from the stored statistics for each column.
+ It assumed the two conditions are independent and multiplied them :: Right. The city already decides the country, so the second condition removes nothing.
! Work out 20,000 × 1/10 × 1/5.
@ estimates

? A query returns 90% of a large table. There is an index on the filtered column, and the planner ignores it. What should you conclude?
- The index is damaged or bloated and must be rebuilt before the planner will trust it again :: Ignoring an index for most of a table is normal behaviour.
+ Reading the whole table in order is very likely cheaper here :: Yes. An index scan would read the index and nearly every page as well, out of order.
- The statistics are certainly stale :: That may happen, but this choice is what correct statistics would produce.
- The planner can never use an index for a range :: It did for the smaller ranges in the chapter.
@ scans

? Which join method suits joining two large tables on equality, with no useful index, when neither is sorted?
- Nested loop, since it has no set-up cost and can start returning rows at once :: Without an index it compares every pair.
- Merge join, since it needs no memory :: It would first have to sort both inputs, which needs memory or disk.
+ Hash join, which reads each input once :: Right. It builds a table from the smaller input and probes it with the larger.
- Index-only scan, which avoids the join :: That is a way of reading one table, not of joining two.
@ joins

? A sort reports `external merge  Disk: 16656kB`. What does this mean?
% Debugging
- The table has been moved to external storage, and reading it from there is the slow part :: The wording is about the sort method, not where the table lives.
- An index was used to supply the order :: Then there would be no sort node at all.
- The result was too large to send to the client :: Sending rows is separate from sorting them.
+ The sort did not fit in `work_mem` and used temporary files :: Yes. Sorted pieces were written out and then merged.
@ spilling

? A page is slow. The database's slow query log is empty, but each request sends 400 queries of 1 ms. What is the problem and the fix?
% Scenario
- Missing indexes, so add one for each query :: At 1 ms each, the queries are already served well.
- A bad join method on one of those queries, so turn off nested loops for the whole server :: No single query is slow, and these may not contain joins at all.
+ An N+1 pattern, so fetch related rows with a join or one batched query :: Right. The time is in 400 round trips, which only fewer queries can remove.
- Too little `work_mem`, so raise it :: Nothing suggests a sort or hash is spilling.
@ N+1

? Why can a prepared statement behave differently on its sixth execution from its first?
- The buffer pool is emptied after five uses :: Caching of pages has no such rule.
- The statistics are refreshed every five executions :: Statistics follow data changes, not the number of executions.
+ PostgreSQL may switch from custom plans to one generic plan :: Yes. The generic plan cannot use the actual value, which hurts when values differ greatly in frequency.
- After five runs the server converts the parameters to text, which stops indexes being used :: Parameter types are fixed when the statement is prepared.
@ plan caching

? An order list joins each order to its lines and also to its payments in one query, and totals come out too high. What happened, and how would you load the data instead?
% Design challenge
! How many result rows does an order with 3 lines and 2 payments produce?
= The two collections multiply each other: 3 lines and 2 payments give **6 rows**, so each line is counted twice and each payment three times. Load each collection with **its own query** for all the order ids (batching), or aggregate each in a subquery before joining.
@ N+1
```

## Summary

- A query is **parsed**, **planned** and **executed**. The plan is a tree; rows flow upwards.
- **`EXPLAIN`** shows the plan and estimates. **`EXPLAIN ANALYZE`** runs it and shows the truth. Multiply by **`loops`**.
- Cost is a priced sum of pages and rows. It compares plans; it is not time.
- The planner depends on **cardinality estimates** from statistics. Stale or correlated data mislead it.
- **Sequential, bitmap, index and index-only** scans each win at a different share of rows. **Nested loop, hash and merge** joins each win at different sizes.
- Sorts and hashes that exceed `work_mem` **spill**. A generic plan can suit the wrong value.
- **N+1** hides in application code. Count queries per request; join or batch.

So far every query has run alone, and every change has succeeded. Real systems have neither luxury. A payment takes money from one row and adds it to another, and the server can lose power between the two. The next chapter is about [transactions](https://sanoy24.github.io/system-design-academy-site/transactions/index.md): how a database makes several changes happen together or not at all, even through a crash.

## Mastery checklist

```checklist
I can read a plan from the bottom up and say what each node does
I can find the node where estimated and actual rows part ways
I can compute the cost of a sequential scan from pages and rows
I can say why an ignored index is sometimes the right choice
I can choose between nested loop, hash and merge join for given sizes and indexes
I can recognise spilling in a plan and say the risk of raising work_mem
I can find an N+1 pattern and fix it by joining or batching
I loaded the sample data and reproduced the plans
```
