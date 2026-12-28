# Database Indexing

> Predict when a database will use an index, order the columns of a composite index, build covering and partial indexes, and measure the cost on writes.

Source: https://sanoy24.github.io/system-design-academy-site/indexing/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> An index makes some reads fast by skipping most of the table. Every write pays for it.

A page that lists a customer's orders appeared instantly when the shop opened. Two years later it is slow, and at busy times it times out. No code changed. There are now a million orders, and to find one customer's 50 the database reads every one of the million.

Someone adds one line, `CREATE INDEX`, and the page is fast again. Encouraged, the team adds indexes on every column "to be safe". A month later the nightly import takes five times as long and the disk is filling up. Neither outcome was bad luck. Both follow from what an index is.

## What you will learn

By the end of this chapter you should be able to:

- Say what an index is, and predict when the database will use one.
- Order the columns of a composite index for a given query.
- Build covering, partial, unique and expression indexes, and know what each is for.
- Explain clustered and secondary indexes.
- State and measure what each index costs on writes.
- Find indexes that are missing, unused or unusable.

You need [storage engines](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md), for pages, the heap and B+trees, and [relational databases and SQL](https://sanoy24.github.io/system-design-academy-site/relational-sql/index.md), for queries and keys.

## Start with the back of a book

To find every mention of "latency" in a 900-page textbook, you can read all 900 pages. Or you can turn to the index at the back: an alphabetical list of terms, each with page numbers. You find "latency" in seconds and visit only those pages.

Three things about it are true of database indexes too. It is **separate** from the text and takes space. It must be **updated** whenever the text changes. And it helps only with questions that match how it is sorted: it will not find "words ending in -ency".

The comparison is weak in one way. A printed index is made once. A database index is rewritten while people read it.

## What an index is

An **index** is a separate structure, stored beside a table, that maps values of one or more columns to the rows that have them, in an order that makes searching quick. The default kind is the B+tree of the last chapter. Its entries are kept sorted by the indexed value, and each points to a row in the heap.

The primary key and every `UNIQUE` constraint already have one: the database creates it to check uniqueness. Everything else is your choice.

### One query, before and after

The examples use a table of a million orders from 20,000 customers, 50 each, built by the script under Build it. It occupies 8,334 pages. To see what a query touched, put `EXPLAIN (ANALYZE, BUFFERS)` in front of it. It runs the query and reports what happened. Only two things matter in this chapter: the **kind of scan**, and **Buffers**, the number of pages touched (`hit` means found in memory, `read` means fetched). The rest of a plan is taught in [query optimization](https://sanoy24.github.io/system-design-academy-site/query-optimization/index.md). Settings were chosen to keep the output short.

Without an index on `customer_id`:

```text
SELECT * FROM orders WHERE customer_id = 42;

 Seq Scan on orders (actual rows=50.00 loops=1)
   Filter: (customer_id = 42)
   Rows Removed by Filter: 999950
   Buffers: shared hit=8334
```

It read all 8,334 pages and threw away 999,950 rows. After `CREATE INDEX orders_customer ON orders (customer_id)`:

```text
 Bitmap Heap Scan on orders (actual rows=50.00 loops=1)
   Recheck Cond: (customer_id = 42)
   Heap Blocks: exact=50
   Buffers: shared hit=53 read=3
   ->  Bitmap Index Scan on orders_customer (actual rows=50.00 loops=1)
         Index Cond: (customer_id = 42)
```

About 56 pages: a few in the index, then 50 heap pages, one for each row, because this customer's orders are scattered through the table. (A **bitmap** scan first collects the row addresses from the index and then visits the heap pages in physical order, so no page is read twice.)

## Selectivity: when an index helps

The **selectivity** of a condition is the fraction of rows that match it. "A highly selective condition" matches very few. An index pays off when it lets the database skip most pages. Following an index is a random read per page, while a scan reads pages in order, so beyond some fraction of the table, reading everything is cheaper.

With an index on `status`, where 99% of orders are `'shipped'` and 1% `'pending'`:

```text
SELECT count(total_cents) FROM orders WHERE status = 'shipped';

 Seq Scan on orders (actual rows=990000.00 loops=1)
   Filter: (status = 'shipped'::text)
   Buffers: shared hit=8334
```

The database ignored the index, correctly. For `'pending'` it used it:

```text
 Index Scan using orders_status on orders (actual rows=10000.00 loops=1)
   Index Cond: (status = 'pending'::text)
   Buffers: shared hit=8334 read=11
```

Look closely. It matched only 1% of rows and still touched **every table page**. In this data every 100th order is pending, and a page holds about 120 rows, so each page has at least one. The index saved the work of testing a million rows, but saved no pages at all.

Compare a condition on one day. It matches 1,440 rows, and they were inserted one after another, so they sit on neighbouring pages: that query touched **8** buffers, as you will see below. **What counts is how many pages hold the matching rows**, not only how many rows match. The planner, the part that chooses, keeps statistics about both, which [query optimization](https://sanoy24.github.io/system-design-academy-site/query-optimization/index.md) explains. On a small table it will scan even with a perfect index, because reading a few pages is cheaper than anything else.

## Composite indexes

A **composite index** covers several columns. Its entries are sorted by the first column, then by the second among equal firsts, and so on, like names sorted by surname and then first name. An index on `(customer_id, created_at)`:

```text
customer 41, 2025-03-02
customer 41, 2026-01-17
customer 42, 2025-01-09    <- all of customer 42 is together,
customer 42, 2025-05-30       already in date order
customer 42, 2026-02-11
customer 43, 2025-02-20
```

All the entries for customer 42 are adjacent and in date order. All the entries for 20 February are spread through the whole index.

### The leftmost prefix

So the index serves a condition on `customer_id`, or on `customer_id` and then `created_at`. These are its **leftmost prefixes**. The PostgreSQL manual [states the rule](https://www.postgresql.org/docs/18/indexes-multicolumn.html): equality conditions on leading columns, plus a range condition on the first column without equality, limit the part of the index that is read. A condition on `created_at` alone gives no starting point:

```text
SELECT * FROM orders
WHERE created_at >= '2025-03-01' AND created_at < '2025-03-01 01:00';

 Seq Scan on orders (actual rows=60.00 loops=1)
   Rows Removed by Filter: 999940
   Buffers: shared hit=8334
```

The rule has one softening. PostgreSQL 18 can **skip scan**: when the leading column has very few distinct values, it searches once for each of them. With an index on `(status, created_at)`, where `status` has two values, the same query gives:

```text
 Index Only Scan using orders_status_created on orders
   Index Searches: 5
   Buffers: shared hit=9 read=9
```

A handful of searches instead of a full scan. With 20,000 customers as the leading column it would be useless. Treat it as a bonus, not as a reason to order columns carelessly.

### Choosing the order

For a query with several conditions:

1. **Equality columns first.** `customer_id = ?` narrows to one contiguous block.
2. **Then the sort or range column.** Within the block, rows are already in that order.
3. **Columns after a range** can filter inside the index but do not narrow where it starts and ends.

"Most selective column first" is often repeated and is not the rule. What matters is which columns are compared with `=`, which with a range, and what other queries should share the index. An index on `(customer_id, created_at)` also serves queries on `customer_id` alone, so a separate index on `customer_id` is redundant.

### The orders page, done properly

[The API chapter](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md#paging-through-long-lists) and [SQL paging](https://sanoy24.github.io/system-design-academy-site/relational-sql/index.md#keyset-paging-revisited) wanted the newest 20 orders of a customer, then the next 20. The index for it:

```text
CREATE INDEX orders_by_customer
  ON orders (customer_id, created_at DESC, id DESC);
```

With only the single-column index, the database fetched all 50 of the customer's rows, sorted them and kept 20: **56 buffers**. With the composite index:

```text
SELECT * FROM orders WHERE customer_id = 42
ORDER BY created_at DESC, id DESC LIMIT 20;

 Limit (actual rows=20.00 loops=1)
   Buffers: shared hit=23
   ->  Index Scan using orders_by_customer on orders (actual rows=20.00 loops=1)
         Index Cond: (customer_id = 42)
```

No sort step. It jumped to the first entry for customer 42, read 20, and stopped: **23 buffers**. The 20th row had `created_at = '2026-02-25 00:39:00'` and `id = 604839`, so the next page is:

```text
SELECT * FROM orders WHERE customer_id = 42
  AND (created_at, id) < ('2026-02-25 00:39:00', 604839)
ORDER BY created_at DESC, id DESC LIMIT 20;

 Limit (actual rows=20.00 loops=1)
   Buffers: shared hit=23
   ->  Index Scan using orders_by_customer on orders (actual rows=20.00 loops=1)
         Index Cond: ((customer_id = 42) AND (ROW(created_at, id) < ROW(...)))
```

(The `ROW(...)` values are shortened here.) The second page costs **23** again, and so would the hundredth, for a customer with that many orders. The same page by `OFFSET 20` read 40 rows and **43** buffers, and that cost grows with every page. Keyset paging is fast **because of this index**.

An index can be [read backwards](https://www.postgresql.org/docs/18/indexes-ordering.html), so `(customer_id, created_at, id)` would serve this query too. `DESC` in the definition matters when a query mixes directions, such as ascending by one column and descending by another.

## Covering indexes and index-only scans

An ordinary index finds the row's address, and the database then reads the heap. If the index already contains every column the query needs, it may skip the heap. Such an index **covers** the query, and the plan says **Index Only Scan**.

```text
CREATE INDEX orders_covering
  ON orders (customer_id, created_at) INCLUDE (total_cents);
```

`INCLUDE` stores `total_cents` in the leaf entries without making it part of the sort key.

```text
SELECT created_at, total_cents FROM orders WHERE customer_id = 42;

 Index Only Scan using orders_covering on orders (actual rows=50.00 loops=1)
   Index Cond: (customer_id = 42)
   Heap Fetches: 0
   Buffers: shared hit=1 read=3
```

Four pages instead of more than fifty.

There is a condition. In PostgreSQL the index does not record whether a row version is visible to your query. It [checks a small visibility map](https://www.postgresql.org/docs/18/indexes-index-only-scans.html) that marks heap pages where everything is visible to everyone, and reads the heap for other pages. After updating this customer's 50 orders, the same query showed:

```text
   Heap Fetches: 100
   Buffers: shared hit=104
```

It was back in the heap, checking old and new versions. A `VACUUM`, the maintenance that PostgreSQL also runs automatically, marked the pages again, and `Heap Fetches` returned to 0. So covering indexes work best on data that changes rarely, and vacuum must keep up. Why old versions exist at all is [MVCC](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md).

Do not put many wide columns into an index to cover one query. The index grows, holds fewer entries per page, and every update of those columns must change it.

## Other kinds of index

### Partial

A **partial index** contains only the rows that match a condition:

```text
CREATE INDEX orders_pending
  ON orders (created_at) WHERE status = 'pending';
```

On this table the full index on `status` took 6,792 KB and the partial one **240 KB**, because it holds 1% of the rows. It serves "oldest pending orders" directly, and shipped orders never touch it on insert. The query's condition must imply the index's condition.

### Unique

A **unique index** refuses duplicate values, and is how `UNIQUE` is implemented. Combined with a condition, it states rules that a plain constraint cannot: "a library copy has at most one open loan" (see the exercises).

### Expression

This query has an index on `email` and cannot use it:

```text
SELECT id FROM users WHERE lower(email) = 'user42@example.com';

 Seq Scan on users (actual rows=1.00 loops=1)
   Rows Removed by Filter: 99999
```

The index is sorted by `email`, not by `lower(email)`. An **expression index** sorts by the result of the expression:

```text
CREATE UNIQUE INDEX users_lower_email ON users (lower(email));

 Index Scan using users_lower_email on users (actual rows=1.00 loops=1)
   Index Cond: (lower(email) = 'user42@example.com'::text)
```

Being unique, it also rejects `USER42@example.com` when `User42@Example.com` exists. The expression is [computed on writes](https://www.postgresql.org/docs/18/indexes-expressional.html), not during searches.

The same trap has a common form with dates. `WHERE created_at::date = '2025-03-01'` scanned all 8,334 pages, although `created_at` was indexed. Rewritten as a range on the bare column, it used **8** buffers:

```text
WHERE created_at >= '2025-03-01' AND created_at < '2025-03-02'
```

### Hash

A **hash index** stores a hash, a fixed-size number computed from the value. PostgreSQL's [hash indexes](https://www.postgresql.org/docs/18/hash-index.html) support only `=`, a single column, and no uniqueness. No ranges and no ordering. Because they store 4 bytes per entry whatever the value, they can be much smaller than a B-tree for long values such as URLs. For short emails there was no gain here: 4,112 KB against 3,992 KB. Use a B-tree unless a measurement says otherwise.

Text search (`LIKE '%word%'`), arrays, JSON and geometry need other index types, introduced in [storage engines](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md) and [search infrastructure](https://sanoy24.github.io/system-design-academy-site/search/index.md). A pattern that begins with a wildcard cannot use an ordinary B-tree, since there is no prefix to search for.

## Clustered and secondary indexes

In PostgreSQL the table is a heap, and every index, including the primary key, is separate and points into it. PostgreSQL's `CLUSTER` command can reorder the heap to match an index, but [only once](https://www.postgresql.org/docs/18/sql-cluster.html): later writes do not keep the order.

In InnoDB (MySQL and MariaDB) the table itself **is** a B+tree ordered by the primary key. That is a **clustered index**: the leaf entry is the whole row. Every other index is a **secondary index**, whose entries [hold the primary key](https://mariadb.com/kb/en/building-the-best-index-for-a-given-select/), not a physical address. SQLite calls its version of the idea [`WITHOUT ROWID`](https://www.sqlite.org/withoutrowid.html).

```mermaid
flowchart TB
  Q["Find by email<br/>(InnoDB)"] --> S["Secondary index<br/>email → primary key"]
  S --> P["Clustered index<br/>primary key → whole row"]
  P --> R["Row"]
```

1. Search the secondary index for the email, and get the primary key.
2. Search the clustered index for that key.
3. The leaf holds the row.

Consequences for InnoDB follow from the picture. Lookups and ranges by primary key are very fast. A lookup through a secondary index walks two trees, unless the index covers the query. Every secondary index stores a copy of the primary key, so a long key such as a 36-character UUID string makes **all** indexes bigger. And inserts in random key order split pages of the table itself.

## The write cost of indexes

Every index is one more structure to change. To measure it, the same 200,000 rows were inserted into two tables with identical columns: one with only its primary key, one with five further indexes.

| | Primary key only | Five more indexes |
|---|---|---|
| Insert time (3 runs) | 0.96 to 1.1 s | 5.3 to 5.7 s |
| Log written | 39 MB | 120 MB |
| Index size | 4.4 MB | 35 MB |
| Table size | 21 MB | 21 MB |

The inserts took about five times as long, wrote three times as much [write-ahead log](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md#the-write-ahead-log), and the indexes came to be **larger than the data**. Times depend on the machine and were measured in a container on a laptop. The direction does not.

Each insert adds an entry to every index (except partial indexes whose condition it fails). Each entry may split a page. The pages compete for space in the buffer pool with data that queries need. Backups, replicas and maintenance all carry the extra bytes.

### Updates and HOT

In PostgreSQL an `UPDATE` writes a **new version** of the row. Normally every index then needs an entry pointing at the new version, even indexes on columns that did not change. **HOT** (heap-only tuple) updates avoid that. They are possible [when no indexed column changes and the page has room](https://www.postgresql.org/docs/18/storage-hot.html) for the new version. (BRIN indexes are an exception to the first condition.)

On a table with an index on `last_seen`, with pages left 20% free (`fillfactor = 80`), two updates of 5,000 rows each gave:

```text
UPDATE profile SET visits = visits + 1 WHERE id % 20 = 0;
 n_tup_upd | n_tup_hot_upd
      5000 |          5000

UPDATE profile SET last_seen = 1 WHERE id % 20 = 1;
 n_tup_upd | n_tup_hot_upd
     10000 |          5000
```

The counters are running totals. All 5,000 updates of the unindexed column were HOT. **None** of the updates of the indexed column were. So one index on a frequently changed column, such as `last_seen` or `updated_at`, can multiply the cost of the most common write in a system.

## Managing indexes

**Creating one on a live table.** A plain `CREATE INDEX` [blocks writes](https://www.postgresql.org/docs/18/sql-createindex.html) until it finishes, which on a large table can be minutes. `CREATE INDEX CONCURRENTLY` does not, but takes longer, cannot run inside a transaction, and if it fails leaves an **invalid** index that is ignored by queries yet still updated. Drop it and try again.

**Foreign keys.** PostgreSQL does not index the referencing column for you. Without an index on `orders.customer_id`, joining from a customer, or deleting one, scans all orders.

**Finding unused indexes.** The view `pg_stat_user_indexes` counts scans of each index in [`idx_scan`](https://www.postgresql.org/docs/18/monitoring-stats.html). A large index with zero scans is a candidate for removal. Check first that it does not enforce uniqueness, that the counters cover a long enough period (a monthly report runs monthly), and the replicas, which keep their own counts.

**Test with real data.** The manual [warns](https://www.postgresql.org/docs/18/indexes-examine.html) that very small test sets mislead, and to run `ANALYZE` so the planner has statistics.

## Build it

### With SQLite, in one program

SQLite names what it does: `SCAN` means read everything, `SEARCH` means use an index. Save as `lite.py`. It builds a million rows in memory, which takes a few seconds:

```python
import sqlite3
import time

db = sqlite3.connect(":memory:")
db.execute("""CREATE TABLE orders (
  id INTEGER PRIMARY KEY, customer_id INTEGER, created_at INTEGER,
  status TEXT, total INTEGER)""")
db.executemany(
    "INSERT INTO orders VALUES (?, ?, ?, ?, ?)",
    ((i, i * 7919 % 20000 + 1, i,
      "pending" if i % 100 == 0 else "shipped", i % 500)
     for i in range(1, 1_000_001)))

QUERY = ("SELECT created_at, total FROM orders "
         "WHERE customer_id = ? ORDER BY created_at DESC LIMIT 20")

def measure(label):
    plan = db.execute("EXPLAIN QUERY PLAN " + QUERY, (42,)).fetchall()
    start = time.perf_counter()
    for customer in range(1, 21):
        db.execute(QUERY, (customer,)).fetchall()
    each = (time.perf_counter() - start) / 20 * 1000
    print(f"{label}: {each:.3f} ms per query")
    for row in plan:
        print("   ", row[3])

measure("no index")
db.execute("CREATE INDEX by_customer ON orders (customer_id)")
measure("one column")
db.execute("DROP INDEX by_customer")
db.execute("CREATE INDEX by_time ON orders (customer_id, created_at)")
measure("two columns")
db.execute("DROP INDEX by_time")
db.execute("CREATE INDEX covering "
           "ON orders (customer_id, created_at, total)")
measure("covering")
```

One run:

```text
no index: 70.914 ms per query
    SCAN orders
    USE TEMP B-TREE FOR ORDER BY
one column: 0.188 ms per query
    SEARCH orders USING INDEX by_customer (customer_id=?)
    USE TEMP B-TREE FOR ORDER BY
two columns: 0.069 ms per query
    SEARCH orders USING INDEX by_time (customer_id=?)
covering: 0.041 ms per query
    SEARCH orders USING COVERING INDEX covering (customer_id=?)
```

Timings vary, especially the small ones. The plan lines are the point. The first index ends the full scan but still sorts (`TEMP B-TREE`). The second removes the sort. The third also avoids the table. (Times are for data already in memory. From disk the gaps are larger.)

### With PostgreSQL

With [Docker](https://docs.docker.com/reference/cli/docker/container/run/) installed:

```bash
docker run --name idx -e POSTGRES_PASSWORD=learn -d postgres:18
docker exec -it idx psql -U postgres
```

Paste this to create the table used above:

```text
CREATE TABLE orders (
  id          bigint PRIMARY KEY,
  customer_id bigint NOT NULL,
  status      text NOT NULL,
  created_at  timestamp NOT NULL,
  total_cents int NOT NULL
);
INSERT INTO orders
SELECT g,
       (g::bigint * 7919) % 20000 + 1,
       CASE WHEN g % 100 = 0 THEN 'pending' ELSE 'shipped' END,
       timestamp '2025-01-01' + g * interval '1 minute',
       (g * 37) % 10000 + 100
FROM generate_series(1, 1000000) AS g;
VACUUM ANALYZE orders;
SET max_parallel_workers_per_gather = 0;
```

Then put `EXPLAIN (ANALYZE, BUFFERS)` before any query above, create the indexes one at a time, and compare. Your page counts should be close to the ones shown, not necessarily equal, since caching and the order of your experiments change them. The last line stops the database splitting a scan between processes, to keep plans simple. `docker rm -f idx` removes everything.

## Worked example: indexes for a support inbox

A support system has 10 million tickets of 500 customers (companies). Each company sees only its own. Three queries dominate. All figures are examples.

1. Open tickets of a company, newest first, 25 per page. 200 per second.
2. One ticket by its number. 100 per second.
3. A monthly report of all tickets created last month. Once a month.

Writes: 20 new tickets and 300 updates per second, most of them setting `last_activity_at`. About 5% of tickets are open.

**Query 2** uses the primary key. Nothing to add.

**Query 1:** equality on `company_id`, a fixed condition on status, sorted by creation. A partial composite index fits:

```text
CREATE INDEX ON ticket (company_id, created_at DESC, id DESC)
WHERE status = 'open';
```

It holds about 5% of the rows, 500,000 entries. At roughly 40 bytes an entry that is around 20 MB, small enough to stay in memory. A page of 25 costs a few index pages and up to 25 heap pages: at 200 per second, about 5,000 buffer visits.

**Query 3:** no index. It reads about 1/24 of a two-year table, once a month. An index used twelve times a year would be maintained 20 times a second. Run it on a replica or accept the scan.

**The update load.** The product team also wants "sort by last activity". An index on `(company_id, last_activity_at)` would stop most of the 300 updates per second from being HOT, each then writing new entries into **every** index of the table. Before agreeing, ask whether open tickets can be sorted in the application: a company has 1,000 open tickets on average (500,000 ÷ 500), a small set to fetch through the partial index and sort. If some companies have 100,000, the answer changes, and the index may be worth its price.

Each index was justified by a query, its rate, and what it costs the writes.

## Trade-offs

| Choice | Buys | Costs |
|---|---|---|
| Add an index | Faster reads that match it | Slower writes, space, maintenance |
| Composite instead of two single | One ordered path, serves a prefix | Useless for the second column alone (mostly) |
| Covering | No heap reads | A larger index; needs a current visibility map |
| Partial | Small and cheap | Serves only its condition |
| Clustered table | Fast primary key ranges | Secondary lookups walk two trees |

Databases can sometimes combine two single-column indexes, using both and intersecting the results. That is flexible for ad hoc filters, but usually worse than one composite index for a fixed, frequent query.

## In real systems

**Every PostgreSQL primary key and unique constraint is a B-tree index**, so most tables start with at least one before you choose anything.

**MariaDB and MySQL users on InnoDB** choose the clustered order by choosing the primary key. MariaDB's guide to [building the best index](https://mariadb.com/kb/en/building-the-best-index-for-a-given-select/) gives the same order of reasoning as above: equality columns first, then a range or the sort.

**SQLite** documents how to read its [query plans](https://www.sqlite.org/eqp.html), and warns that the format is for people and may change between releases.

## Common mistakes

**Indexing every column.** Writes pay for indexes that nothing reads.

**Wrong column order**, such as `(created_at, customer_id)` for a per-customer list.

**Keeping redundant indexes.** `(a)` beside `(a, b)` is usually waste.

**Wrapping the column in a function or cast** in `WHERE`.

**Expecting an index to help a condition that matches most rows.**

**Forgetting foreign key columns.**

**Running `CREATE INDEX` on a busy table at peak time.**

**Never looking again.** Queries change, and yesterday's index becomes dead weight.

## Exercises

### 1. Order the columns

Write an index for: `WHERE tenant_id = ? AND status = ? AND created_at > ? ORDER BY created_at LIMIT 50`.

<details><summary>Solution</summary>

`(tenant_id, status, created_at)`, or the two equality columns in the other order. Equality columns first, then the range column, which is also the sort, so no sort step is needed and the scan can stop after 50. `(tenant_id, created_at, status)` would have to read and discard entries with other statuses. Between `tenant_id` and `status` first, choose the one that other queries filter on alone, usually the tenant.

</details>

### 2. Which queries use it?

Given an index on `(a, b, c)`, which of these can use it to narrow the search? (1) `a = 1`; (2) `b = 2`; (3) `a = 1 AND c = 3`; (4) `a = 1 AND b > 2 AND c = 3`; (5) `a > 1 AND b = 2`.

<details><summary>Solution</summary>

- (1) Yes.
- (2) Not by prefix. A skip scan may, if `a` has few values.
- (3) By `a` only; `c` filters within that range of entries (and a skip over `b` may help if `b` has few values).
- (4) By `a` and `b`; `c` comes after a range, so it filters without narrowing the range.
- (5) By `a` only as a range; `b` cannot narrow it, though it can be checked in the index.

</details>

### 3. An index that does nothing

A query matches 1% of a table through an index, yet touches as many pages as a full scan. Explain, and name one change to the data or the index that would help.

<details><summary>Solution</summary>

The matching rows are spread so evenly that nearly every page holds one, as with `status = 'pending'` above. Help: a **covering** index, so the heap need not be read; or physically grouping the rows (a clustered key, a one-time `CLUSTER`, or a separate table for pending items). Raising selectivity by adding a more selective condition to the query and index also works.

</details>

### 4. One open loan

In the library from [the SQL exercises](https://sanoy24.github.io/system-design-academy-site/relational-sql/index.md#exercises), a copy may be lent many times but have at most one loan that is not returned. Write the index, and test it with SQLite.

<details><summary>Solution</summary>

```python
import sqlite3

db = sqlite3.connect(":memory:")
db.execute("CREATE TABLE loan (id INTEGER PRIMARY KEY,"
           " copy_id INTEGER NOT NULL, returned_at TEXT)")
db.execute("CREATE UNIQUE INDEX one_open_loan ON loan (copy_id)"
           " WHERE returned_at IS NULL")
for returned in ["2026-01-09", None, None]:
    try:
        db.execute("INSERT INTO loan (copy_id, returned_at) "
                   "VALUES (7, ?)", (returned,))
        print("accepted", returned)
    except sqlite3.IntegrityError as error:
        print("refused:", error)
```

It prints `accepted 2026-01-09`, `accepted None`, then `refused: UNIQUE constraint failed: loan.copy_id`. A returned loan is not in the index, so it does not block. This also holds when two requests arrive at once, which a check in the application would not.

</details>

### 5. The slow heartbeat

A table of 5 million devices has eight indexes. Each device updates `last_seen` every 30 seconds, and `last_seen` is indexed. Estimate the index writes per second and propose a fix.

<details><summary>Solution</summary>

5,000,000 ÷ 30 ≈ **167,000 updates a second**. None can be HOT, because an indexed column changes, so each may add an entry to all eight indexes: over 1.3 million index writes a second, plus the log and cleanup.

Ask what the index on `last_seen` is for. To find devices that went silent, a periodic scan may be enough. Otherwise move `last_seen` to a narrow table of its own with only its primary key (updates become HOT), or keep it in an in-memory store and write it to the database less often.

</details>

## Check your understanding

```quiz
? An index exists on `(customer_id, created_at)`. Which query can it serve least well?
- `WHERE customer_id = 7` :: That is the leading column, so the entries are adjacent.
- `WHERE customer_id = 7 AND created_at > '2026-01-01'` :: Equality then range is the ideal shape for it.
+ `WHERE created_at > '2026-01-01'` :: Right. Without the leading column there is no single place to start.
- `WHERE customer_id = 7 ORDER BY created_at` :: The rows are already in this order inside the index.
! How are the entries sorted?
@ composite indexes

? A column `is_active` is true for 97% of rows. A query selects the active ones, and the database ignores the index on it. Why?
% Debugging
- A column with only two possible values, such as a Boolean, cannot be indexed :: It can. The question is whether using it helps.
+ Reading nearly the whole table through an index costs more than scanning it :: Yes. A scan reads pages in order, once each.
- The index has to be rebuilt after each change before the planner will use it :: A healthy index needs no rebuild to be considered.
- The planner only uses indexes for text values :: It uses them for any type with a suitable index.
@ selectivity

? What makes an index-only scan possible in PostgreSQL to skip the heap completely?
- The index is a hash index on the primary key :: Hash indexes do not return the column values.
+ Its columns suffice and pages are all-visible :: Right. Otherwise the heap must be checked.
- The query uses `SELECT *` and the table is small enough to fit in memory :: `SELECT *` usually needs columns the index does not have.
- The table has no other indexes :: Other indexes have no effect on this.
! Where is visibility information stored?
@ covering indexes

? `created_at` is indexed, but `WHERE created_at::date = '2026-03-01'` scans the whole table. What should change?
% Scenario
- Add a second identical index on `created_at` :: It is sorted the same way and helps no more than the first.
- Increase the buffer pool so the index fits :: The index is not being considered for this condition at all.
+ Compare the bare column with a range for that day :: Yes. The index is sorted by the column's value, not by the cast of it.
- Use `LIKE '2026-03-01%'` on the column :: That converts the value to text, which the index is not sorted by either.
@ expression indexes

? A team adds an index on `updated_at`, which changes on every update, to a busy PostgreSQL table. What should they expect?
% Architecture analysis
+ Updates lose the HOT optimisation, so every index gets new entries :: Yes. The write cost rises for all indexes, not only the new one.
- Only the new index is affected, so the added cost is one small write on each update :: Without HOT, a new row version needs entries in every index.
- Updates become faster since rows can be found by time :: Updates find their row by their own condition. They now have more to write.
- Reads of other columns become slower because of locks :: An index on one column does not lock readers of others.
! What does HOT require?
@ write cost

? In InnoDB, why does a very long primary key make other indexes larger?
- Every secondary index is sorted by the primary key before its own columns :: They are sorted by their own columns.
+ Each secondary index entry carries the primary key :: Right. That is how it finds the row in the clustered index.
- The primary key is compressed into each page header :: Page headers do not hold keys per row.
- InnoDB keeps a second copy of each row for every index :: Secondary entries hold the key, not the row.
@ clustered indexes

? A support page lists open tickets for a company, newest first. 5% of tickets are open. Design the index and say why.
% Design challenge
! Which column is compared with `=`? What gives the order?
! Do closed tickets need to be in it at all?
= A **partial composite index** on `(company_id, created_at DESC)` **`WHERE status = 'open'`**. The company is the equality column, so its tickets are adjacent; creation time gives the order, so no sort is needed and `LIMIT` stops early; and the condition keeps closed tickets out, so it is about a twentieth of the size and closed tickets cost nothing to keep in it.
@ partial indexes

? Before dropping an index that shows zero scans, which check matters most?
- Whether its name follows the naming convention :: A name has no effect on behaviour.
- Whether the table has more than a million rows :: Size does not tell you whether the index is needed.
+ Whether it enforces uniqueness, and how long the counters cover :: Right. A constraint works with no scans, and a rare job may not have run yet.
- Whether it was created concurrently :: How it was built does not matter once it is valid.
@ managing indexes
```

## Summary

- An **index** is a sorted structure from values to rows. It helps when it lets the database skip most **pages**, which depends on **selectivity** and on where the matching rows are.
- A **composite index** is sorted column by column: put equality columns first, then the range or sort. It serves its **leftmost prefixes**.
- A **covering** index allows **index-only scans**. **Partial**, **unique**, **expression** and **hash** indexes each solve a narrower problem.
- A **clustered** index is the table itself in key order; **secondary** indexes point into it.
- Every index slows writes and takes space. An index on a changing column can cost every index its cheap updates.

You can give the database the right structures. It still decides how to use them, and sometimes decides badly. Reading its decisions, and seeing why one query quietly becomes a thousand, is [query execution and optimization](https://sanoy24.github.io/system-design-academy-site/query-optimization/index.md).

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can predict whether an index will be used from the condition and the data
I can order the columns of a composite index for a query and explain the order
I can design an index that serves keyset paging
I can say what an index-only scan needs
I can choose between a plain, partial, unique and expression index
I can explain the difference between clustered and secondary indexes
I can justify or reject an index using read rates and write costs
I ran the examples and can read the scan type and buffer count
```
