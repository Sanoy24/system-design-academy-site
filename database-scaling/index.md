# Finding and Fixing Database Bottlenecks

> Find which statements use the time, fix slow reads and writes cheapest first, size connection pools for a fleet, and change a schema online.

Source: https://sanoy24.github.io/system-design-academy-site/database-scaling/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Measure before you buy. One statement can bring more than a larger server.

An online shop's database is at its limit, and [load shedding](https://sanoy24.github.io/system-design-academy-site/async-overload/index.md) has started refusing requests. The team is discussing a bigger server, a read replica and sharding.

On a laptop, a smaller version of that database answered about 100 queries a second. After one statement that took about a second to run, it answered about 8,600. No bigger server, no replica, no sharding.

The [previous chapter](https://sanoy24.github.io/system-design-academy-site/async-overload/index.md) treated the database's capacity as fixed. It is not. Before refusing work, ask why each query takes as long as it does, and what would move the limit.

## What you will learn

By the end of this chapter you should be able to:

- Find out which statements use the database's time, and what sessions are waiting for.
- Choose a fix for slow reads or slow writes, cheapest first, and know when to stop.
- Size connection pools for a whole fleet, and say what a transaction pooler breaks.
- Explain how one `ALTER TABLE` can stop every query on a table, and prevent it.
- Change a schema on a live table in steps that survive a crash.

You should know [connection pools and timeouts](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md), [autoscaling](https://sanoy24.github.io/system-design-academy-site/stateless-scaling/index.md), [choosing a database](https://sanoy24.github.io/system-design-academy-site/choosing-a-database/index.md) and [caching patterns](https://sanoy24.github.io/system-design-academy-site/caching-patterns/index.md). The programs use PostgreSQL 18 in Docker.

## A kitchen with one oven

A restaurant is slow. The owner can hire cooks, or first stand in the doorway and watch. Watching shows that most cooks are queuing for the oven, because one popular dish is baked from raw each time. Hiring more cooks makes the queue longer. Preparing that dish in advance empties it.

A database is that kitchen. Connections are cooks, and the processor, disk and locks are the ovens and sinks. Adding connections when they are all waiting for the same thing adds only waiting.

The comparison is weak in one way. An owner sees the queue at a glance; a database answers only when asked.

## Find the bottleneck first

The **bottleneck** is the one resource that limits how much gets done. Improving anything else changes nothing. Do not guess. Ask the database four questions, in this order.

1. **Where does the total time go?** The [`pg_stat_statements`](https://www.postgresql.org/docs/18/pgstatstatements.html) extension adds up, for each shape of query, how often it ran and for how long. Constants are replaced by placeholders, so `WHERE id = 1` and `WHERE id = 2` count together. It must be loaded at server start.
2. **What are sessions waiting for now?** The view `pg_stat_activity` has a row for each session, with a [**wait event**](https://www.postgresql.org/docs/18/monitoring-stats.html) when the session is waiting for something. An active session with no wait event is running, or ready to run, on a processor.
3. **Why is that statement expensive?** [`EXPLAIN (ANALYZE, BUFFERS)`](https://sanoy24.github.io/system-design-academy-site/query-optimization/index.md#reading-a-plan) runs it and shows the plan, the rows and the pages touched. It really executes the statement, so be careful with writes.
4. **What happened when nobody was looking?** The **slow query log** records statements over a threshold. [`log_min_duration_statement`](https://www.postgresql.org/docs/18/runtime-config-logging.html) is off by default. `log_lock_waits`, which reports long waits for locks, is off by default in 18 and [on by default from PostgreSQL 19](https://www.postgresql.org/docs/19/release-19.html).

Rank by **total** time, not by the slowest query. A 2 second report that runs once an hour costs 2 seconds. A 20 ms query that runs 100 times a second costs 2 seconds of work **every second**.

| Bottleneck | What you see | First things to try |
|---|---|---|
| Processor | Active sessions with no wait event | Fewer rows read per query, fewer queries |
| Disk reads | `IO:DataFileRead`, many pages `read` | Indexes, more memory, less data |
| Commits | `IO:WalSync`, `LWLock:WALWrite` | Fewer commits, faster disk |
| Locks | `Lock:...` | Shorter transactions, less contention |
| Connections | Callers wait for a pool, database not busy | Find what holds connections, then size |
| Network | Fast in the database, slow in the app | Fewer round trips, smaller results |

One look at `pg_stat_activity` is one photograph. Take many and count.

## Build it: find and fix one

Start a database with the statistics extension loaded, and a second container for the connection pooler used later. The second shares the first one's network.

```bash
docker run -d --name dbs-pg -e POSTGRES_PASSWORD=learn postgres:18 \
  -c shared_preload_libraries=pg_stat_statements
docker run -d --name dbs-pgb --network container:dbs-pg \
  postgres:18 sleep infinity
docker exec dbs-pgb bash -c \
  "apt-get update && apt-get install -y pgbouncer"
```

Wait a few seconds for the database to start. The programs run `psql` and `pgbench`, the load tool that comes with PostgreSQL, inside these containers. If you use other names, set the variables `PG` and `PGB`. Remove both later with `docker rm -f -v dbs-pgb dbs-pg`. Timings depend on your machine and vary between runs. The numbers here come from a container on a 14 processor laptop.

`find.py` creates 500,000 orders with no index on `customer_id`. Eight clients then send 300 order list queries for every one report. It asks, adds an index, and asks again.

```python
import os
import subprocess
import time

PG = os.environ.get("PG", "dbs-pg")      # your container's name


def run(*command, text=None):
    done = subprocess.run(["docker", "exec", "-i", PG, *command],
                          input=text, capture_output=True, text=True)
    if done.returncode:
        raise SystemExit(done.stderr)
    return done.stdout.rstrip()


def sql(statement, db="shop"):
    return run("psql", "-U", "postgres", "-d", db, "-X", "-q",
               "-At", "-F", " | ", "-v", "ON_ERROR_STOP=1",
               text=statement)


def load(seconds=8):
    """8 clients. 300 order lists for every report."""
    out = run("pgbench", "-U", "postgres", "-n", "-c", "8", "-j", "4",
              "-T", str(seconds), "-f", "/tmp/list.sql@300",
              "-f", "/tmp/report.sql@1", "shop")
    return float(out.split("tps = ")[1].split()[0])


sql("DROP DATABASE IF EXISTS shop WITH (FORCE)", db="postgres")
sql("CREATE DATABASE shop", db="postgres")
sql("""
CREATE EXTENSION pg_stat_statements;
CREATE TABLE orders (id bigserial PRIMARY KEY, customer_id int,
                     total int, note text);
INSERT INTO orders (customer_id, total, note)
  SELECT 1 + (i::bigint * 7919) % 20000, i % 500, repeat('x', 80)
  FROM generate_series(1, 500000) i;
VACUUM ANALYZE orders;
""")
for name, query in (
        ("list", r"""\set c random(1, 20000)
SELECT id, total FROM orders WHERE customer_id = :c
  ORDER BY id DESC LIMIT 10;
"""),
        ("report", """SELECT total, count(*), max(note) FROM orders
  GROUP BY total ORDER BY count(*) DESC, total LIMIT 3;
""")):
    run("sh", "-c", f"cat > /tmp/{name}.sql", text=query)

plan = """EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, TIMING OFF)
SELECT id, total FROM orders WHERE customer_id = 4242
ORDER BY id DESC LIMIT 10"""


def measure(title):
    sql("SELECT pg_stat_statements_reset()")
    worker = subprocess.Popen(
        ["docker", "exec", PG, "sh", "-c",
         "sleep 4; psql -U postgres -At -F ' ' -c \"SELECT "
         "coalesce(wait_event_type, 'running'), count(*) "
         "FROM pg_stat_activity WHERE datname = 'shop' "
         "AND state = 'active' AND pid <> pg_backend_pid() "
         "GROUP BY 1 ORDER BY 2 DESC\""],
        stdout=subprocess.PIPE, text=True)
    tps = load()
    waits = worker.communicate()[0].split("\n")
    print(f"--- {title}: {tps:.0f} queries per second")
    print("active sessions at one moment:",
          ", ".join(filter(None, waits)))
    print("calls | mean ms | total s | query")
    print(sql("""
      SELECT calls, round(mean_exec_time::numeric, 1),
             round((total_exec_time / 1000)::numeric, 1),
             left(query, 34)
      FROM pg_stat_statements
      WHERE query LIKE 'SELECT%FROM orders%'
      ORDER BY total_exec_time DESC"""))
    for line in sql(plan).split("\n"):
        if line.startswith("Planning"):
            break
        print(line.split(" (actual")[0])


measure("before")
started = time.time()
sql("CREATE INDEX CONCURRENTLY orders_customer "
    "ON orders (customer_id, id DESC)")
print(f"--- index built in {time.time() - started:.1f} s")
measure("after")
```

One run. The times vary between runs:

```text
--- before: 118 queries per second
active sessions at one moment: running 8, IPC 6
calls | mean ms | total s | query
952 | 66.3 | 63.1 | SELECT id, total FROM orders WHERE
3 | 148.6 | 0.4 | SELECT total, count(*), max(note)
Limit
  Buffers: shared hit=8098
  ->  Gather Merge
        Workers Planned: 2
        Workers Launched: 2
        Buffers: shared hit=8098
        ->  Parallel Index Scan Backward using orders_pkey on orders
              Filter: (customer_id = 4242)
              Rows Removed by Filter: 141033
              Index Searches: 1
              Buffers: shared hit=8098
--- index built in 0.5 s
--- after: 8715 queries per second
active sessions at one moment: running 8, Client 1
calls | mean ms | total s | query
245 | 152.1 | 37.3 | SELECT total, count(*), max(note) 
71227 | 0.1 | 3.6 | SELECT id, total FROM orders WHERE
Limit
  Buffers: shared hit=13
  ->  Index Scan using orders_customer on orders
        Index Cond: (customer_id = 4242)
        Index Searches: 1
        Buffers: shared hit=13
```

What it shows:

1. **Total time names the culprit.** The report is the slowest query, but the order list used 63 seconds against 0.4. (Eight clients for 8 seconds is about 64 seconds of waiting in all.)
2. **Sessions were running, not waiting on disk.** Every page was already in memory (`hit`). `IPC` is parallel workers passing rows to each other.
3. **The plan shows why.** It says `Index Scan`, which sounds healthy. It walks the whole primary key from the newest order, throwing away about 420,000 rows to find ten. An index being used does not make it the right one.
4. **The fix cuts about 8,100 pages to 13.** That is stable from run to run, unlike the times.
5. **The bottleneck moved.** The report now uses the most time, 37 seconds, because it runs far more often once the list is out of its way. That is the next thing to look at. Or stop, if the goal is met.

Choosing columns and their order is in [indexing](https://sanoy24.github.io/system-design-academy-site/indexing/index.md#composite-indexes).

## Faster reads

In order of rising cost:

**Fix the query and its index.** As above. See [query optimization](https://sanoy24.github.io/system-design-academy-site/query-optimization/index.md).

**Ask fewer questions.** The [N+1 problem](https://sanoy24.github.io/system-design-academy-site/query-optimization/index.md#the-n-1-problem) runs one query per item of a list. Each is fast, so the slow query log misses it, but `calls` in `pg_stat_statements` does not.

**Page by key, not by offset.** `OFFSET 100000` still [computes the 100,000 rows it skips](https://www.postgresql.org/docs/18/queries-limit.html). [Keyset pagination](https://sanoy24.github.io/system-design-academy-site/relational-sql/index.md#keyset-paging-revisited) asks for the rows after the last one seen, so page 5,000 costs about the same as page 1. It cannot jump to an arbitrary page number.

**Cache.** A result that is read often and may be slightly old need not reach the database. The patterns and their failure cases are in [caching patterns](https://sanoy24.github.io/system-design-academy-site/caching-patterns/index.md). A cache that hides 90% of reads also means that losing it multiplies the load by ten.

**Precompute.** Keep a summary table, updated as orders arrive, or a materialized view that you refresh on a schedule. The report then reads hundreds of rows, not half a million. The price is staleness and work on every write or refresh. A plain `REFRESH` locks out readers; [`CONCURRENTLY`](https://www.postgresql.org/docs/18/sql-refreshmaterializedview.html) does not, and needs a unique index.

**Add read replicas.** They share the reads, not the writes. A replica is behind by some amount, so a user may not see what they just saved. [Replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md#replication-lag) shows the lag and the ways round it.

## Faster writes

Every transaction that changes data must by default reach the [write-ahead log](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md#the-write-ahead-log) on disk before `COMMIT` returns. That forced write, a **flush**, is often what limits small writes.

`writes.py` inserts 3,000 rows four ways and counts the flushes.

```python
import os
import subprocess
import time

PG = os.environ.get("PG", "dbs-pg")


def sql(statements, db="writes"):
    done = subprocess.run(
        ["docker", "exec", "-i", PG, "psql",
         "-U", "postgres", "-d", db, "-X", "-q", "-At",
         "-v", "ON_ERROR_STOP=1"],
        input=statements, capture_output=True, text=True)
    if done.returncode:
        raise SystemExit(done.stderr)
    return done.stdout.strip()


def flushes():
    """Times the write-ahead log has been forced to disk."""
    return int(sql("SELECT pg_stat_force_next_flush(); "
                   "SELECT sum(fsyncs) FROM pg_stat_io "
                   "WHERE object = 'wal'").split()[-1])


sql("DROP DATABASE IF EXISTS writes WITH (FORCE)", db="postgres")
sql("CREATE DATABASE writes", db="postgres")
sql("CREATE TABLE event (id int, body text)")

N = 3000
one = [f"INSERT INTO event VALUES ({i}, 'clicked');"
       for i in range(N)]
rows = ",".join(f"({i}, 'clicked')" for i in range(N))
cases = (
    ("one commit per row", "\n".join(one)),
    ("one transaction", "BEGIN;\n" + "\n".join(one) + "\nCOMMIT;"),
    ("one INSERT, 3000 rows", f"INSERT INTO event VALUES {rows};"),
    ("per row, sync commit off",
     "SET synchronous_commit = off;\n" + "\n".join(one)),
)
print(f"{'3,000 rows':26}{'seconds':>8}{'log flushes':>13}")
for name, script in cases:
    before = flushes()
    started = time.perf_counter()
    sql(script)
    seconds = time.perf_counter() - started
    time.sleep(1)                       # let statistics arrive
    print(f"{name:26}{seconds:>8.2f}{flushes() - before:>13}")
```

One run. The seconds vary between runs, and the flush counts may differ by a few:

```text
3,000 rows                 seconds  log flushes
one commit per row            2.34         3000
one transaction               0.32            2
one INSERT, 3000 rows         0.17            2
per row, sync commit off      0.36            3
```

One client committing row by row forced the log 3,000 times. The options, in order of preference:

- **Batch.** Many rows in one statement or one transaction need one flush. One statement also saves round trips. The batch succeeds or fails as a whole, and a very large transaction [holds its row locks](https://sanoy24.github.io/system-design-academy-site/transactions/index.md) longer.
- **Let commits share.** With many clients, one flush makes several waiting transactions durable. This [group commit](https://sanoy24.github.io/system-design-academy-site/transactions/index.md) happens by itself.
- **Turn off `synchronous_commit` for data you can lose.** Commit returns before the flush. A crash can [lose the last moments of commits](https://www.postgresql.org/docs/18/runtime-config-wal.html), though it does not corrupt the database. Set it for one transaction, never for payments.

Then make each row cheaper.

- **Drop indexes nobody uses.** Each one is another write. In [indexing](https://sanoy24.github.io/system-design-academy-site/indexing/index.md#the-write-cost-of-indexes), five extra indexes made inserts about five times slower.
- **Keep updates HOT.** When no indexed column changes and the page has room, PostgreSQL can skip the index writes. This is a [**HOT update**](https://www.postgresql.org/docs/18/storage-hot.html). Lowering the table's `fillfactor` leaves room, at the price of a bigger table. An index on a frequently updated column removes the benefit.
- **Partition data that expires.** Removing a month with `DELETE` leaves dead rows to vacuum. [Dropping that month's partition](https://www.postgresql.org/docs/18/ddl-partitioning.html) is far faster and avoids it.
- **Move work out.** Write the order now; update counters and search indexes [later](https://sanoy24.github.io/system-design-academy-site/async-overload/index.md).

The last step is [sharding](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md): several primaries, each with part of the data. It can multiply write capacity, and it takes away cheap joins and transactions across shards. A few very [busy rows or keys](https://sanoy24.github.io/system-design-academy-site/hot-spots/index.md) can defeat it.

## Connections

### More is not faster

Each PostgreSQL connection is served by its own process, and `max_connections` is [typically 100 by default](https://www.postgresql.org/docs/18/runtime-config-connection.html).

`poolsize.py` keeps 4, 16, 32 and 90 connections busy without pause, first with small reads and then with small update transactions.

```python
import os
import subprocess

PG = os.environ.get("PG", "dbs-pg")


def run(*command, text=None):
    done = subprocess.run(["docker", "exec", "-i", PG, *command],
                          input=text, capture_output=True, text=True)
    if done.returncode:
        raise SystemExit(done.stderr)
    return done.stdout.strip()


def sql(statement, db="bench"):
    return run("psql", "-U", "postgres", "-d", db, "-X", "-q", "-At",
               "-F", " ", text=statement)


def start(script, clients, seconds=5):
    return subprocess.Popen(
        ["docker", "exec", PG, "pgbench", "-U", "postgres", "-n",
         "-c", str(clients), "-j", "8", "-T", str(seconds),
         "-f", f"/tmp/{script}.sql", "bench"],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)


def result(process):
    out, err = process.communicate()
    if process.returncode:
        raise SystemExit(err)
    number = lambda label: float(out.split(label)[1].split()[0])
    return number("tps = "), number("latency average = ")


sql("DROP DATABASE IF EXISTS bench WITH (FORCE)", db="postgres")
sql("CREATE DATABASE bench", db="postgres")
run("pgbench", "-U", "postgres", "-i", "-s", "10", "-q", "bench")
for name, body in (
        ("read", r"""\set a random(1, 999000)
SELECT sum(abalance) FROM pgbench_accounts
  WHERE aid BETWEEN :a AND :a + 999;
"""),
        ("write", r"""\set a random(1, 1000000)
\set b random(1, 10)
BEGIN;
UPDATE pgbench_accounts SET abalance = abalance + 1 WHERE aid = :a;
UPDATE pgbench_branches SET bbalance = bbalance + 1 WHERE bid = :b;
COMMIT;
""")):
    run("sh", "-c", f"cat > /tmp/{name}.sql", text=body)

print("connections   reads/s      ms   writes/s      ms")
for clients in (4, 16, 32, 90):
    reads, read_ms = result(start("read", clients))
    writer = start("write", clients)
    if clients == 90:
        waits = sql("""SELECT pg_sleep(3);
            SELECT coalesce(wait_event_type || ':' || wait_event,
                            'running'), count(*)
            FROM pg_stat_activity
            WHERE datname = 'bench' AND state = 'active'
              AND pid <> pg_backend_pid()
            GROUP BY 1 ORDER BY 2 DESC LIMIT 4""")
    writes, write_ms = result(writer)
    print(f"{clients:>11}{reads:>10.0f}{read_ms:>8.1f}"
          f"{writes:>11.0f}{write_ms:>8.1f}")
print("what 90 writers were doing at one moment:")
print(waits.strip())
```

One run. All these numbers vary, the writes widely:

```text
connections   reads/s      ms   writes/s      ms
          4      7612     0.5       1403     2.9
         16     16678     1.0       2533     6.3
         32     17094     1.9       3082    10.4
         90     12768     7.0       2339    38.5
what 90 writers were doing at one moment:
Lock:transactionid 71
Lock:tuple 8
LWLock:WALWrite 7
Client:ClientRead 1
```

- **Reads** rise up to 16 connections and then stop rising. In 13 of 16 runs on this machine, 90 connections finished **fewer** reads than 16, usually by 10 to 30%. Other work on the machine can reverse that, as it did in the other three. In every run, each read took several times longer.
- **Writes** swung too much between runs to rank 16, 32 and 90. What held in every run is that each transaction took longer with 90 than with 16.
- **The waits explain the writes.** Most of the 90 were waiting for another transaction to finish, because all of them update one of only 10 branch rows. More connections are more people at the same locks.

So a pool of 16 can serve 90 callers as well as 90 connections, and often better. A caller waits briefly for a connection, instead of competing inside the database. The HikariCP maintainers quote a [starting point from the PostgreSQL project](https://github.com/brettwooldridge/HikariCP/wiki/About-Pool-Sizing), about `(core_count * 2) + effective_spindle_count`, and say it has not been analyzed for SSDs. Treat it as a first guess and measure around it. Here it gives about 29, and the reads peaked between 16 and 32.

### Size for the fleet, not for one server

The database sees the **sum** of all pools:

**connections = servers × pool size per server + workers + tools**

Take the fleet from [stateless scaling](https://sanoy24.github.io/system-design-academy-site/stateless-scaling/index.md): 97 ordinary connections, 30 reserved for workers and jobs, 67 left, and at most 30 servers during a deployment. A pool of 2 gives 60. That fits, and leaves each server almost no room. When a query slows from 10 ms to 100 ms, 2 connections serve only 20 requests a second.

First hold connections for less time: faster queries, and no transaction left open during a call to another service. If that is not enough, put a shared pool in front of the database.

### A connection pooler

[**PgBouncer**](https://www.pgbouncer.org/features.html) is a small proxy. Programs connect to it as if it were PostgreSQL, and it lends them a few real server connections. What matters is when it takes one back.

| Mode | Server connection returns | Cost |
|---|---|---|
| Session (default) | When the client disconnects | Little sharing among long-lived clients |
| Transaction | When a transaction ends | Session features break |
| Statement | After each statement | Multi-statement transactions are refused |

**Transaction mode** is the one that lets hundreds of clients share a few connections. The catch is that two transactions from one client may run on different server connections, and one server connection serves many clients. `pooler.py` shows what follows. It starts PgBouncer in transaction mode with only 2 server connections.

```python
import os
import subprocess
import time

PG = os.environ.get("PG", "dbs-pg")       # the database
PGB = os.environ.get("PGB", "dbs-pgb")    # PgBouncer, same network


def run(container, script, user="root", check=True):
    done = subprocess.run(              # bytes: no CRLF on Windows
        ["docker", "exec", "-i", "-u", user, container, "bash"],
        input=script.encode(), capture_output=True)
    if check and done.returncode:
        raise SystemExit((done.stdout + done.stderr).decode())
    return done.stdout.decode().strip()


def start_pgbouncer(pool_size):
    run(PGB, f"""
mkdir -p /tmp/p && cd /tmp/p
[ -f pid ] && kill $(cat pid) 2>/dev/null; sleep 1
echo '"postgres" ""' > users.txt
cat > pgb.ini <<END
[databases]
pooled = host=127.0.0.1 port=5432 dbname=pooled
[pgbouncer]
listen_addr = 127.0.0.1
listen_port = 6432
unix_socket_dir =
auth_type = trust
auth_file = /tmp/p/users.txt
pool_mode = transaction
default_pool_size = {pool_size}
max_client_conn = 1000
logfile = /tmp/p/log
pidfile = /tmp/p/pid
END
chown -R postgres /tmp/p
su postgres -c 'pgbouncer -d /tmp/p/pgb.ini'
sleep 1
""")


class Client:
    """One psql session through PgBouncer, kept open."""

    def __init__(self):
        self.process = subprocess.Popen(
            ["docker", "exec", "-i", PG, "sh", "-c",
             "psql -h 127.0.0.1 -p 6432 -U postgres -d pooled "
             "-X -q -At 2>&1"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE)

    def __call__(self, statement):
        self.process.stdin.write(f"{statement}\n\\echo .\n".encode())
        self.process.stdin.flush()
        lines = []
        for line in iter(self.process.stdout.readline, b".\n"):
            lines.append(line.decode().strip())
        return " ".join(filter(None, lines))

    def close(self):
        self.process.stdin.close()
        self.process.wait()


run(PG, "psql -U postgres -qc 'DROP DATABASE IF EXISTS pooled WITH "
        "(FORCE)' -c 'CREATE DATABASE pooled'")
start_pgbouncer(pool_size=2)
a, b = Client(), Client()

print("1. SET outside a transaction")
a("SET work_mem = '64MB';")
print("   A's server:", a("SELECT pg_backend_pid();") ==
      b("SELECT pg_backend_pid();") and "also used by B" or "?")
b("BEGIN;")                              # B now holds that server
print("   A asks for its work_mem:", a("SHOW work_mem;"))
print("   B asks for its work_mem:", b("SHOW work_mem;"))
b("COMMIT;")

print("2. a session advisory lock")
print("   A locks 42:", a("SELECT pg_try_advisory_lock(42);"))
print("   B locks 42:", b("SELECT pg_try_advisory_lock(42);"))

print("3. PREPARE written in SQL")
a("PREPARE q AS SELECT 1;")
print("   B:", b("PREPARE q AS SELECT 2;"))

print("4. a prepared statement sent through the protocol")
a("SELECT 'found it' \\parse s1")
first = a("SELECT pg_backend_pid();")
b("BEGIN;")
second = a("SELECT pg_backend_pid();")
print("   A moved to another server:", first != second)
print("   A runs s1 there:", a("\\bind_named s1 \\g"))
b("COMMIT;")
a.close()
b.close()

print("5. 300 clients, 5 seconds of small reads")
bench = ("pgbench -U postgres -n -S -j 8 -T 5 ")
run(PG, "pgbench -U postgres -i -s 10 -q pooled 2>&1")
direct = run(PG, bench + "-c 300 pooled 2>&1", check=False)
print("   direct:", "refused, too many clients"
      if "too many clients" in direct else direct)
start_pgbouncer(pool_size=16)
via = "-h 127.0.0.1 -p 6432"
for label, clients, where in (("16 direct", 16, ""),
                              ("16 pooled", 16, via),
                              ("300 pooled", 300, via)):
    out = run(PG, f"{bench}-c {clients} {where} pooled 2>&1")
    tps = float(out.split("tps = ")[1].split()[0])
    ms = float(out.split("latency average = ")[1].split()[0])
    print(f"   {label:11}{tps:>7.0f} queries/s{ms:>7.1f} ms")
run(PGB, "kill $(cat /tmp/p/pid)")
```

One run. The last three lines vary between runs:

```text
1. SET outside a transaction
   A's server: also used by B
   A asks for its work_mem: 4MB
   B asks for its work_mem: 64MB
2. a session advisory lock
   A locks 42: t
   B locks 42: t
3. PREPARE written in SQL
   B: ERROR:  prepared statement "q" already exists
4. a prepared statement sent through the protocol
   A moved to another server: True
   A runs s1 there: found it
5. 300 clients, 5 seconds of small reads
   direct: refused, too many clients
   16 direct    73592 queries/s    0.2 ms
   16 pooled    18069 queries/s    0.9 ms
   300 pooled   17638 queries/s   17.0 ms
```

1. **A lost its setting and B received it.** No error was raised. A tenant ID or timeout set this way can apply to another user's query. Use `SET LOCAL` inside a transaction.
2. **Both hold the same exclusive lock.** The lock belongs to the server session, which both used. Use `pg_advisory_xact_lock`, which ends with the transaction.
3. **SQL `PREPARE` collides**, because the statement stays on a connection that others reuse.
4. **Protocol-level prepared statements work.** Most drivers prepare this way. PgBouncer records them and prepares them on whichever server connection it uses. Support arrived in [version 1.21 and has been on by default since 1.24](https://www.pgbouncer.org/changelog.html), through [`max_prepared_statements`](https://www.pgbouncer.org/config.html), now 200. Old advice to disable prepared statements dates from before this.
5. **The pooler admits 300 clients and costs speed.** For these tiny reads it was several times slower than a direct connection. [PgBouncer uses one processor core per instance](https://www.pgbouncer.org/config.html), and here every query passes through it. For slower queries the share is much smaller, and large setups run several instances.

PgBouncer's own [feature table](https://www.pgbouncer.org/features.html) also lists `LISTEN`, cursors declared `WITH HOLD`, and temporary tables that outlive a transaction as unusable in transaction mode.

A pooler does not create capacity. When all server connections are busy, clients queue, and after [`query_wait_timeout`](https://www.pgbouncer.org/config.html), 120 seconds by default, they are disconnected. Set it far lower for requests that a person is waiting on. It is also one more thing on the path of every query, so it needs a spare and monitoring.

## An order of steps

1. **Measure**, and write down the goal, such as 95% of order pages under 200 ms. Without a goal there is no place to stop.
2. **Fix queries and indexes.** Cheap, and often the largest gain.
3. **Change how the application uses the database**: a right-sized pool, batches, a cache, precomputed results.
4. **Buy a bigger machine.** It needs no code change. It has a ceiling and costs more at the top.
5. **Add replicas** if reads are the limit and some staleness is acceptable.
6. **Split the data** when writes or size exceed one machine: first separate tables or services, then shards.

After each step, measure again. **Stop when the goal is met with room to grow.** The order is a default: if a disk is plainly full, replace it today.

## Changing the schema without downtime

### The lock queue

Most forms of `ALTER TABLE` take an [`ACCESS EXCLUSIVE` lock](https://www.postgresql.org/docs/18/sql-altertable.html), which conflicts even with a plain `SELECT`. Often the change itself takes milliseconds. The danger is the wait to get the lock.

```mermaid
sequenceDiagram
  participant R as Report
  participant A as ALTER TABLE
  participant U as User query
  R->>R: holds a weak lock for minutes
  A->>A: wants an exclusive lock, waits
  U->>U: wants a weak lock, waits behind A
```

The user query is compatible with the report. It is still made to wait, because it arrived after the `ALTER`. [Isolation and locking](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md#table-locks-and-the-queue-behind-them) introduced this. `lockqueue.py` measures it, then tries the remedy: give the change a short `lock_timeout`, and retry.

```python
import os
import subprocess
import time

PG = os.environ.get("PG", "dbs-pg")


def psql(statement, db="locks"):
    return subprocess.Popen(
        ["docker", "exec", "-i", PG, "psql",
         "-U", "postgres", "-d", db, "-X", "-q", "-At",
         "-v", "ON_ERROR_STOP=1", "-c", statement],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)


def sql(statement, db="locks"):
    process = psql(statement, db)
    out, err = process.communicate()
    if process.returncode:
        raise RuntimeError(err.strip())
    return out.strip()


def read_time():
    """How long the server took over a one-row read, in seconds."""
    return float(sql(
        "SELECT set_config('lab.t', clock_timestamp()::text, false); "
        "SELECT count(*) FROM ticket WHERE id = 1; "
        "SELECT extract(epoch FROM clock_timestamp() - "
        "current_setting('lab.t')::timestamptz)").split()[-1])


def long_report(seconds):
    process = psql(f"BEGIN; SELECT count(*) FROM ticket; "
                   f"SELECT pg_sleep({seconds}); COMMIT")
    while sql("SELECT count(*) FROM pg_stat_activity "
              "WHERE wait_event = 'PgSleep'") != "1":
        time.sleep(0.1)
    return process


sql("DROP DATABASE IF EXISTS locks WITH (FORCE)", db="postgres")
sql("CREATE DATABASE locks", db="postgres")
sql("CREATE TABLE ticket (id int PRIMARY KEY, title text); "
    "INSERT INTO ticket VALUES (1, 'printer on fire')")

print("1. a plain ALTER TABLE behind a long report")
report = long_report(6)
alter = psql("ALTER TABLE ticket ADD COLUMN priority int")
time.sleep(1)
print(sql("""
    SELECT CASE WHEN query LIKE 'ALTER%'
                THEN 'ALTER' ELSE 'report' END,
           wait_event_type || ':' || wait_event
    FROM pg_stat_activity
    WHERE datname = 'locks' AND pid <> pg_backend_pid()
    ORDER BY query_start"""))
waited = read_time()
print(f"a one-row read took {waited:.1f} s")
alter.communicate()
report.communicate()

print("2. the same with lock_timeout and retries")
report = long_report(6)
slowest, reads, attempt = 0.0, 0, 0
while True:
    attempt += 1
    alter = psql("SET lock_timeout = '300ms'; "
                 "ALTER TABLE ticket ADD COLUMN owner text")
    time.sleep(0.1)                    # arrive while the ALTER waits
    slowest = max(slowest, read_time())
    reads += 1
    error = alter.communicate()[1]
    if alter.returncode == 0:
        break
    if "lock timeout" not in error:
        raise SystemExit(error)
    time.sleep(0.7)
report.communicate()
print(f"ALTER succeeded on attempt {attempt}")
print(f"slowest of {reads} reads: {slowest:.2f} s")
```

One run. The times and the number of attempts vary with the machine:

```text
1. a plain ALTER TABLE behind a long report
report|Timeout:PgSleep
ALTER|Lock:relation
a one-row read took 4.4 s
2. the same with lock_timeout and retries
ALTER succeeded on attempt 6
slowest of 6 reads: 0.22 s
```

Without the limit, a read of one row waited for the rest of the report. With it, no read waited much longer than the 300 ms limit. The change still went through, as soon as the report ended. GitLab's migration helpers do this, with [several short attempts so that other statements can proceed](https://docs.gitlab.com/development/migration_style_guide/).

`lock_timeout` is [off by default](https://www.postgresql.org/docs/18/runtime-config-client.html). It limits the wait for a lock, not the time the change holds it. And if a report runs for hours, every attempt fails, so alarm on that and schedule around it.

### Safe recipes

| Change | Risk | Safer way |
|---|---|---|
| Create an index | Blocks writes while it builds | `CREATE INDEX CONCURRENTLY` |
| Column with a volatile default | Rewrites the table | Add it empty, then backfill |
| `NOT NULL`, `CHECK`, foreign key | Scans while locked | Add `NOT VALID`, then `VALIDATE` |
| Change a column's type | Often rewrites table and indexes | New column, expand and contract |
| Rename or drop a column | Running code still uses it | Expand and contract |

The facts behind the table:

- A plain `CREATE INDEX` blocks writes. [`CONCURRENTLY`](https://www.postgresql.org/docs/18/sql-createindex.html) does not, but scans twice, waits for older transactions, takes longer, and cannot run inside a transaction block. If it fails, it **leaves an invalid index** that still costs writes. Drop it and try again.
- A column with a constant default is [stored as metadata](https://www.postgresql.org/docs/18/sql-altertable.html), so existing rows are not touched. A volatile one, such as a random ID, needs a value for each row.
- `NOT VALID` skips checking old rows, while new writes are checked at once. `VALIDATE CONSTRAINT` then checks the old rows under a `SHARE UPDATE EXCLUSIVE` lock, which lets reads and writes continue. Adding the constraint still needs a brief stronger lock, so keep the `lock_timeout`. `NOT VALID` for not-null constraints is new in 18; earlier versions use a `CHECK (col IS NOT NULL)` constraint for the same purpose.

### Expand and contract

Old and new code run at the same time during every deployment, so a change must work with both. **Expand and contract** does it in stages:

1. **Expand**: add the new column or table. Nothing reads it.
2. **Keep it in step**: new writes fill both, by a trigger or by the application.
3. **Backfill**: fill the old rows in small batches.
4. **Verify**, then move reads to the new form.
5. **Stop writing** the old form, and much later **contract**: remove it.

Each stage can be rolled back until the last. [The strangler pattern](https://sanoy24.github.io/system-design-academy-site/strangler/index.md#moving-the-data) does the same between systems. `migrate.py` runs the stages while another program keeps updating the table, and breaks the backfill on purpose.

```python
import os
import subprocess

PG = os.environ.get("PG", "dbs-pg")


def docker(*command, text=None):
    return subprocess.run(["docker", "exec", "-i", PG, *command],
                          input=text, capture_output=True, text=True)


def sql(statement, db="migrate"):
    done = docker("psql", "-U", "postgres", "-d", db, "-X", "-q",
                  "-At", "-v", "ON_ERROR_STOP=1", text=statement)
    if done.returncode:
        first = done.stderr.strip().split("\n")[0]
        return first.split("ERROR:  ")[-1]
    return done.stdout.strip()


def file_of():
    return sql("SELECT pg_relation_filenode('payment')")


sql("DROP DATABASE IF EXISTS migrate WITH (FORCE)", db="postgres")
sql("CREATE DATABASE migrate", db="postgres")
sql("""
CREATE TABLE payment (id bigserial PRIMARY KEY, ref text,
                      amount numeric(10,2) NOT NULL);
INSERT INTO payment (ref, amount)
  SELECT 'R' || (i % 199999), (i % 9000) / 100.0
  FROM generate_series(1, 200000) i;
""")

print("1. which new columns rewrite the table?")
for label, column in (
        ("constant default", "status text DEFAULT 'new'"),
        ("volatile default", "token uuid DEFAULT gen_random_uuid()")):
    before = file_of()
    sql(f"ALTER TABLE payment ADD COLUMN {column}")
    print(f"   {label}: rewritten = {file_of() != before}")

print("2. a unique index, built without blocking writes")
print("  ", sql("CREATE UNIQUE INDEX CONCURRENTLY payment_ref "
                "ON payment (ref)"))
invalid = ("SELECT coalesce(string_agg("
           "indexrelid::regclass::text, ','), 'none') "
           "FROM pg_index WHERE NOT indisvalid")
print("   invalid indexes left behind:", sql(invalid))
sql("DROP INDEX CONCURRENTLY payment_ref")
print("   after DROP INDEX CONCURRENTLY:", sql(invalid))

print("3. expand: amount (numeric) gets a twin, amount_cents")
sql("""
SET lock_timeout = '2s';
ALTER TABLE payment ADD COLUMN amount_cents bigint;
CREATE FUNCTION fill_cents() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.amount_cents := round(NEW.amount * 100);
  RETURN NEW;
END $$;
CREATE TRIGGER fill_cents BEFORE INSERT OR UPDATE ON payment
  FOR EACH ROW EXECUTE FUNCTION fill_cents();
CREATE TABLE backfill (last_id bigint NOT NULL);
INSERT INTO backfill VALUES (0);
""")

docker("sh", "-c", "cat > /tmp/pay.sql",
       text="""\\set id random(1, 200000)
UPDATE payment SET amount = amount + 0.01 WHERE id = :id;
""")
writer = subprocess.Popen(
    ["docker", "exec", PG, "pgbench", "-U", "postgres", "-n",
     "-c", "4", "-T", "12", "-R", "200", "-f", "/tmp/pay.sql",
     "migrate"],
    stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

BATCH = """
BEGIN;
SET LOCAL lock_timeout = '2s';
WITH step AS (
  UPDATE backfill SET last_id = last_id + 5000
  RETURNING last_id - 5000 AS low, last_id AS high)
UPDATE payment SET amount_cents = round(amount * 100)
  FROM step
  WHERE id > low AND id <= high AND amount_cents IS NULL;
{crash}
COMMIT;
"""


def backfill(batches, crash_at=None):
    for n in range(1, batches + 1):
        error = sql(BATCH.format(
            crash="SELECT 1 / 0;" if n == crash_at else ""))
        if error:
            return f"batch {n} failed: {error}"
    return "done"


print("   first run:", backfill(40, crash_at=15))
print("   saved position:", sql("SELECT last_id FROM backfill"))
print("   second run:", backfill(40 - 14))
out = writer.communicate()[0]
updates = int(out.split("actually processed: ")[1].split()[0])
print("   the application kept writing meanwhile:", updates > 1000)
wrong = ("SELECT count(*) FROM payment WHERE amount_cents "
         "IS DISTINCT FROM round(amount * 100)")
print("   rows where the two columns disagree:", sql(wrong))

print("4. require the column without a long exclusive lock")
sql("SET lock_timeout = '2s'; "
    "ALTER TABLE payment ADD CONSTRAINT cents_present "
    "NOT NULL amount_cents NOT VALID")
sql("ALTER TABLE payment VALIDATE CONSTRAINT cents_present")
print("   validated:", sql("SELECT convalidated FROM pg_constraint "
                          "WHERE conname = 'cents_present'"))
```

```text
1. which new columns rewrite the table?
   constant default: rewritten = False
   volatile default: rewritten = True
2. a unique index, built without blocking writes
   could not create unique index "payment_ref"
   invalid indexes left behind: payment_ref
   after DROP INDEX CONCURRENTLY: none
3. expand: amount (numeric) gets a twin, amount_cents
   first run: batch 15 failed: division by zero
   saved position: 70000
   second run: done
   the application kept writing meanwhile: True
   rows where the two columns disagree: 0
4. require the column without a long exclusive lock
   validated: t
```

The backfill is safe for three reasons:

- **The position moves in the same transaction as the rows.** A failure in batch 15 rolled both back, so the second run began exactly there. Saving the position separately would skip rows after a crash.
- **The trigger was in place before the backfill began.** Rows written during the backfill are already right, and it never needs to chase them.
- **Each batch is small.** Row locks are held briefly, and replicas and vacuum keep up. In production, pause between batches and watch replica lag.

## Worked example: a shop at its limit

These figures are examples. `pg_stat_statements` over one busy hour shows:

| Statement | Calls a second | Mean | Database seconds each second |
|---|---|---|---|
| Customer's order list | 200 | 40 ms | **8.0** |
| Update "last seen" | 1,000 | 0.5 ms | 0.5 |
| Sales report | 1 a minute | 20 s | 0.33 |

The machine has 8 cores, so 8.8 busy seconds every second means it has no room, if the time is processor time. Wait events confirm that: most sessions have none.

1. **The order list comes first**, although the report is 500 times slower. Its plan filters a large scan, and an index on `(customer_id, id DESC)` fixes it. If it falls to 0.5 ms, it needs 200 × 0.0005 = 0.1 seconds a second.
2. **Measure again.** "Last seen" is now the largest. It updates an indexed column, so no update is HOT. Dropping that index, if nothing needs it, or writing at most once a minute per user removes most of the cost.
3. **The report** is last. It can read from a replica or a summary table.
4. **Stop.** Sharding was never needed.

Then connections: web servers may use 67. At 1,200 requests a second, each holding a connection for 10 ms, 12 are busy on average. Thirty servers with a pool of 2 allow 60, but one server with a burst gets only 2 while others sit unused. So the team runs two PgBouncer instances in transaction mode with a pool of 25 each, 50 server connections in all. Each web server may open 10 client connections to each instance, so each instance must accept 300, and its `max_client_conn`, [100 by default](https://www.pgbouncer.org/config.html), has to be raised. Before switching, they search the code for `SET`, advisory locks and `LISTEN`.

The last task adds a `currency` column that must not be null. A constant default, `DEFAULT 'EUR'`, adds it without a rewrite, under a `lock_timeout` with retries. No backfill is needed.

## Trade-offs

| Remedy | Gains | Costs |
|---|---|---|
| Index | Far fewer pages per read | Slower writes, more storage |
| Precomputed result | Cheap reads | Staleness, upkeep |
| Read replica | More read capacity | Lag, another server |
| Batching | Fewer flushes and round trips | Delay, all fail together |
| Pooler, transaction mode | Many clients, few connections | Session features, an extra hop |
| Sharding | Write capacity and size | Cross-shard work, much operation |

**When none of this is needed.** A database far below its limits needs only monitoring. Still set a `lock_timeout` on schema changes: that lesson does not depend on size.

## In real systems

**Figma** described a single database near its limit, with [upwards of 65% processor use at peaks](https://www.figma.com/blog/how-figma-scaled-to-multiple-databases/). They moved to a larger machine, added read replicas and PgBouncer to limit connections, and then **vertically partitioned**: moved groups of tables to databases of their own, before any horizontal sharding.

**Stripe** described its [online migrations](https://stripe.com/blog/online-migrations) as four phases of dual writing: write to old and new, move the reads, move the writes, then remove the old data. It is expand and contract at large scale.

**GitLab** publishes [rules for database migrations](https://docs.gitlab.com/development/migration_style_guide/): lock retries, concurrent index helpers and time limits.

## Common mistakes

**Raising `max_connections` or pool sizes when requests time out.** If the database is slow, more connections add waiting to it.

**Using session state through a transaction pooler.** It fails without an error, and only under concurrency, so tests with one user pass.

**Running a migration with no `lock_timeout`.** It takes milliseconds on a test database that has no long transactions, and stops production.

## Exercises

### 1. Rank the work

A statement runs 50 times a second at 30 ms. Another runs twice a second at 400 ms. A third runs once an hour and takes 5 minutes. Order them by the database time they use.

<details><summary>Solution</summary>

Per second: 50 × 0.03 = 1.5, then 2 × 0.4 = 0.8, then 300 / 3,600 = 0.083. The fastest statement is the most expensive in total. The third may still matter for another reason: a 5 minute transaction can block schema changes and delay vacuum.

</details>

### 2. Lose the position

In `migrate.py`, remove `BEGIN` and `COMMIT` from `BATCH`, move the position update in front as a statement of its own, and keep the crash between it and the row update. What happens?

<details><summary>Solution</summary>

The position advances to 75,000 but batch 15's rows are not filled. The second run starts after them and reports success. The check then finds almost 5,000 disagreeing rows, all null. (The few that the application happened to update were filled by the trigger.) `VALIDATE CONSTRAINT` fails, so `validated` is `f`. A verify step is not optional.

</details>

### 3. Size the fleet

A database allows 97 ordinary connections and 17 are needed by jobs. A service autoscales up to 25 servers and deploys by starting up to 5 extra. Each server handles 80 requests a second, holding a connection for 25 ms. Choose a pool size, or another design.

<details><summary>Solution</summary>

Each server keeps 80 × 0.025 = 2 connections busy on average. With 30 servers and 80 connections, a direct pool is 2, which is exactly the average and leaves nothing for bursts. Either shorten the hold time or use a transaction pooler. The fleet needs 25 × 2 = 50 busy server connections on average, so a pooler with, for example, 70 server connections gives headroom, while each server may open 10 client connections to it. Whether the database can run 50 queries at once must be measured: with 8 cores it is doubtful, so the hold time probably has to fall anyway.

</details>

### 4. Plan a type change

A busy table's `id` is a 4 byte integer and will run out. Outline the change to `bigint`.

<details><summary>Solution</summary>

Changing the type in place rewrites the table and indexes under an exclusive lock. Instead: add `id_new`, fill it for new rows with a trigger, backfill in batches, build a unique index concurrently, add not-null as `NOT VALID` and validate it, then swap the columns, sequence default and primary key in one short transaction under `lock_timeout`. Foreign keys that point at `id` need the same treatment, which is usually the larger job.

</details>

## Check your understanding

```quiz
? Query A takes 3 seconds and runs twice an hour. Query B takes 15 ms and runs 100 times a second. Which do you examine first?
% Scenario
- A, because it is 200 times slower :: It uses 6 seconds of database time in an hour.
+ B, because it uses far more time in total :: Yes. It keeps the database busy 1.5 seconds of every second.
- Neither, until users complain :: B is already using a large share of the machine.
- Both at once, in one change :: Two changes at once hide which one helped.
@ finding bottlenecks

? Under load, most active sessions show `Lock:transactionid`. What is likely to help?
% Debugging
- More connections :: They would join the same queue.
- A read replica :: These sessions wait to write the same rows.
+ Shorter transactions on fewer shared rows :: Yes. The wait is for another transaction to finish.
- A larger cache :: Nothing here is waiting for a read from disk.
@ wait events

? A service pauses 30 seconds during a migration that adds a nullable column. The change normally takes 5 ms. Why?
% Debugging
- Adding a column rewrites the table :: A nullable column with no default is a metadata change.
+ The ALTER waited for a lock and others queued behind it :: Yes. A long transaction held a weak lock, and everything lined up behind the waiting change.
- The new column made queries choose bad plans :: The pause ends when the change completes, so it was waiting.
- Autovacuum ran at the same moment by chance :: It would not explain every query on one table stopping.
@ lock queue

? An application sets `SET app.tenant = '7'` after connecting, through PgBouncer in transaction mode. What can happen?
% Scenario
- PgBouncer rejects the statement :: It passes it through without complaint.
- Every later query keeps tenant 7 :: Later transactions may use a different server connection.
+ Another client's query runs with tenant 7 :: Yes. The setting stays on the server connection, which others share.
- The setting is copied to all server connections :: PgBouncer does not copy it.
@ PgBouncer

? A `CREATE INDEX CONCURRENTLY` failed halfway. What is left?
- Nothing, it is rolled back like other statements :: It runs in several transactions, so it cannot roll back as one.
+ An invalid index that must be dropped :: Yes. It is not used by queries and still costs writes.
- A partial index covering the rows read so far :: It is not usable for any rows.
- A lock held until the server restarts :: The session's locks are released.
@ concurrent index

? Which change is most likely to raise write capacity for an event logger that inserts one row per transaction and may lose the last second of data?
- Add a read replica :: Replicas do not take writes.
- Add an index on the timestamp :: That adds work to each insert.
+ Insert in batches :: Yes. Many rows then share one flush and one round trip.
- Raise `max_connections` :: More sessions do not reduce the work per row.
@ batching

? Why can a pool of 16 connections finish more reads per second than 90?
= Only so many queries can use the processors at once. Beyond that, more connections add switching and contention inside the database without adding capacity, so each query takes longer and total throughput stays level or falls. With a smaller pool the extra callers wait in the pool, which costs less. The right size depends on the machine and workload and has to be measured.
! What do the extra connections do while they wait?
@ pool sizing

? You must add a `NOT NULL` foreign key column to a 500 million row table without downtime. Describe your steps.
% Design challenge
= Add the column as nullable with a lock_timeout and retries. Deploy code that writes it for new rows, or add a trigger. Backfill old rows in small batches that save their position in the same transaction, pausing for replica lag. Build any index concurrently. Add the foreign key and the not-null constraint as NOT VALID, then VALIDATE each in a separate step. Check the result, then deploy code that reads the column. Know how to stop and resume at every stage.
! Separate the steps that need a strong lock from those that scan.
@ online schema changes
```

## Summary

- Measure first. **Total time** per statement, **wait events**, and `EXPLAIN (ANALYZE, BUFFERS)` show what limits you. Fixing it moves the bottleneck.
- Reads: queries and indexes, then fewer round trips, caching, precomputing and replicas. Writes: batching, cheaper rows, partitioning, and sharding last.
- More connections do not mean more work done. Size **all** pools together against the database.
- A **transaction pooler** shares connections and breaks session state, sometimes silently.
- A waiting `ALTER TABLE` blocks everyone behind it. Use **`lock_timeout`** with retries, concurrent index builds, `NOT VALID` then `VALIDATE`, and **expand and contract** with resumable backfills.

So far the database has been in one place. A user on another continent pays for the distance on every round trip, and a whole region can fail. [Geographic distribution and multi-region](https://sanoy24.github.io/system-design-academy-site/multi-region/index.md) takes up what changes when the system must be in more than one place.

## Mastery checklist

```checklist
I can rank statements by total time and explain why that matters
I can tell from wait events whether processors, disk or locks limit me
I can choose a read or write remedy and say what it costs
I can work out the total connections a fleet may open
I can say what breaks under transaction pooling, and the fix for each
I can show how a waiting ALTER TABLE blocks reads, and prevent it
I can build an index and add a constraint without blocking writes
I can write a backfill that resumes correctly after a crash
```
