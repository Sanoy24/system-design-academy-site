# Caching Patterns

> Four caching patterns drawn and compared: what write-behind can lose, whether to delete or update after a write, and surviving a dead cache.

Source: https://sanoy24.github.io/system-design-academy-site/caching-patterns/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Two questions define every pattern: who loads the data after a miss, and when does a write reach the database?

A shop adds a cache in front of its database. The product pages become fast, and everyone is pleased. A week later three complaints arrive. A price was changed and the page still shows the old one. The cache server was restarted at noon and the whole site stopped. And fifty orders that customers were told were "received" are not in the database at all.

No component was broken. Each complaint follows from a decision that was made without noticing: who loads data into the cache, when a write reaches the database, and what the code does when one of the two is missing. Those decisions have names. This chapter is about them.

## What you will learn

By the end of this chapter you should be able to:

- Draw and explain **cache-aside**, **read-through**, **write-through** and **write-behind**, and say what each does on a miss, on a write, and on a failure.
- Say exactly what write-behind can lose, and when.
- Choose between deleting and updating a cache entry after a write.
- Write a cache-aside program that keeps working when the cache is down.
- Protect the database from the load that arrives when the cache disappears.
- Design cache keys and values that survive a new release.

You need [why caching works](https://sanoy24.github.io/system-design-academy-site/caching-basics/index.md), [expiration and eviction](https://sanoy24.github.io/system-design-academy-site/eviction/index.md) and [Redis](https://sanoy24.github.io/system-design-academy-site/redis/index.md). A **cache** is a fast store holding copies of data whose real home is somewhere slower. That real home is called the **source of truth** here, and it is usually a database.

## Start with a desk drawer

An accountant keeps client files in an archive room down the hall. To save the walk, copies of the files in use sit in a desk drawer.

Who fetches a missing file? The accountant may walk to the archive, or an assistant may do it, so that the accountant only ever asks the drawer. When a figure changes, is the archive corrected at once, or is the change noted on the drawer copy and carried over on Friday? And if the drawer is stolen on Thursday, what is gone?

Those are the patterns. The comparison fails in one place: there is one accountant and one drawer. A real service has many copies of the program using the same cache at the same instant, and that causes problems a single desk never has. The [next chapter](https://sanoy24.github.io/system-design-academy-site/invalidation-consistency/index.md) is about them.

## Two questions define a pattern

1. **Who loads on a miss?** Either your application code, or the cache itself (or a library that looks like the cache).
2. **When does a write reach the source of truth?** Before the writer is told "done", or some time after.

Reading and writing are separate choices. A system may load with cache-aside and write with write-through.

## Cache-aside

In **cache-aside**, also called **look-aside** or **lazy loading**, the application talks to the cache and to the database itself. The cache knows nothing about the database.

```mermaid
sequenceDiagram
  participant A as Application
  participant C as Cache
  participant D as Database
  Note over A,D: read that misses
  A->>C: get product 42
  C-->>A: not found
  A->>D: select product 42
  D-->>A: the row
  A->>C: set product 42, with a TTL
  Note over A,D: write
  A->>D: update product 42, commit
  A->>C: delete product 42
```

1. The application asks the cache first. A **hit** ends here.
2. On a **miss**, the application queries the database.
3. It stores the result in the cache with a [TTL](https://sanoy24.github.io/system-design-academy-site/eviction/index.md), a time after which the entry disappears, and returns it.
4. To write, it changes the database, and only after the commit it **deletes** the cache entry. The next read misses and loads the new value.

**What goes wrong.**

- *The cache is down.* Reads can go to the database, if the code says so. It will not happen by itself: an unhandled connection error turns into an error page.
- *The database is down.* Hits still work until their TTL ends. Misses fail. Writes fail.
- *The delete fails after the commit.* The database has the new value and the cache keeps the old one until the TTL ends. The next chapter treats this.

Cache-aside is the common default because it needs nothing special from the cache, and only data that someone asked for takes up room. Microsoft's description of the [cache-aside pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/cache-aside) gives the same order of steps and warns that it does not guarantee consistency. Its cost is that loading logic sits in application code, and every place that reads or writes the data must follow the rules.

## Read-through

In **read-through**, the application only asks the cache. On a miss, the cache calls a **loader**, a function you wrote that knows how to fetch that key, stores the result, and returns it.

```mermaid
sequenceDiagram
  participant A as Application
  participant C as Cache layer
  participant D as Database
  A->>C: get product 42
  Note over C: not found
  C->>D: run the loader
  D-->>C: the row
  Note over C: store it
  C-->>A: the value
```

1. The application asks for a value and does not know whether it was stored.
2. The cache layer finds nothing and runs the loader.
3. It keeps the result and returns it.

The picture is almost cache-aside. The difference is **who owns the loading logic**. With read-through it is written once, inside the cache layer, and every caller gets it. The layer is also the one place where many requests for one missing key can be made to share a single load, which [distributed caching](https://sanoy24.github.io/system-design-academy-site/distributed-caching/index.md) builds.

A plain Redis or Memcached server does not call your database by itself. Read-through comes from a library inside your program, or from a caching product with a plug-in for loading. Oracle Coherence, for example, [calls a `CacheStore` you provide](https://docs.oracle.com/en/middleware/standalone/coherence/14.1.1.0/develop-applications/caching-data-sources.html).

**What goes wrong.** A loader that raises an error must not be cached as if it were a value. A "not found" answer needs its own decision, taken in the distributed caching chapter. And if the layer is a separate server and it is down, the application may have no code at all for reading the database, so reads fail.

## Write-through

In **write-through**, a write goes to the cache layer, which writes to the database **before** reporting success.

```mermaid
sequenceDiagram
  participant A as Application
  participant C as Cache layer
  participant D as Database
  A->>C: put product 42
  C->>D: update the row
  D-->>C: committed
  Note over C: store the new value
  C-->>A: done
```

1. The application writes to the layer, not to the database.
2. The layer writes to the database and waits for it.
3. Only then does it keep the new value and answer.

A read just after a write finds the new value in the cache. The price is that every write pays both costs, and data nobody will read is cached too. AWS's [guide to caching strategies](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/Strategies.html) calls that second problem cache churn and suggests a TTL.

**What goes wrong.** Two stores are being changed and there is no transaction covering both. If the database write fails, the layer must not keep the new value. If the database write succeeds and storing in the cache fails, the cache holds the old value: the layer should delete the entry, and if it cannot, only a TTL will help. A new, empty cache node holds nothing until something is written again, so write-through is normally combined with cache-aside or read-through for reads.

Some code calls "write the database, then set the cache" write-through. It is the same idea done by the application, with the same failure cases, and with a race between two writers that the next chapter shows.

## Write-behind

In **write-behind**, also called **write-back**, a write is put in the cache and answered at once. The database is updated later, by a background worker.

```mermaid
sequenceDiagram
  participant A as Application
  participant C as Cache layer
  participant D as Database
  A->>C: put count, 41
  C-->>A: done
  A->>C: put count, 42
  C-->>A: done
  Note over C: later, by a timer
  C->>D: write 42 once
  D-->>C: committed
```

1. The write is stored in the layer, which also marks it as **dirty**: newer than the database.
2. The application is told "done". The database has not heard of it.
3. Later a worker writes dirty entries in a batch. Two changes to one key become one database write.

The gain is real: writes are as fast as the cache, many updates to a hot key collapse into one, and a short database outage is hidden. The cost is that, until the flush, **the only copy of acknowledged data is in the cache**. The cache has become the source of truth for those seconds, and it was chosen for speed, not for keeping things.

### What can be lost

| What happens | What is lost |
|---|---|
| The process holding the buffer crashes | Every write not yet flushed |
| The buffer is in Redis and Redis restarts | What its [persistence](https://sanoy24.github.io/system-design-academy-site/redis/index.md) settings had not saved |
| A dirty entry is [evicted](https://sanoy24.github.io/system-design-academy-site/eviction/index.md) or expires | That write, silently |
| The database refuses the write later | That write; the caller was already told "done" |
| The flusher takes a batch, then crashes | The batch, unless it is removed only after commit |

A replica of the cache does not close the gap: Redis [replication is asynchronous by default](https://redis.io/docs/latest/operate/oss_and_stack/management/replication/), so the newest writes may not have reached the replica when the primary dies.

Three more things follow. The database may receive changes in a different order than they were made, so constraints between rows can fail. A retried flush may write twice, so each write must be safe to repeat, for example an insert that becomes an update if the row already exists, keyed by an identifier. And anyone who reads the database directly, such as a report, sees old data. Coherence's documentation lists these requirements, and says write-behind [makes the cache the system of record](https://docs.oracle.com/en/middleware/standalone/coherence/14.1.1.0/develop-applications/caching-data-sources.html) until the queue is written.

Use it for data you can afford to lose a little of, or rebuild: view counts, "last seen" times, metrics. Do not use it for orders or payments. If you need a fast acknowledgement *and* no loss, put the write in a durable log or queue, which is Part 6, not in a cache.

## Two more: write-around and refresh-ahead

**Write-around** means a write goes straight to the database and does not put the value in the cache. It suits data that is written often and read rarely, such as log entries. If an older copy may already be cached, the write must still delete it.

**Refresh-ahead** means the cache reloads a popular entry shortly **before** it expires, so no user waits for the reload. The Java library Caffeine does this with [`refreshAfterWrite`](https://github.com/ben-manes/caffeine/wiki/Refresh): when an eligible entry is asked for, the old value is returned at once and the new one is loaded in the background. It costs extra database work for entries that will never be asked for again.

## Delete or update on write?

After changing the database, cache-aside can either delete the entry or set the new value.

| | Delete | Update |
|---|---|---|
| Next read | Misses and loads | Hits |
| Unread keys | No work wasted | Cached for nothing |
| Repeating it | Harmless | Harmful if it is older |
| Value built from several rows | Simple: drop it | Writer must rebuild it |

Delete is the usual choice. Facebook's engineers wrote that they [delete rather than update because deletes are idempotent](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf): doing one twice has the same effect as doing it once. Updates from two writers can also reach the cache in the wrong order. Update when a miss is very expensive on a very busy key and you can order the updates, which the next chapter shows how to do.

## Cache down must not mean site down

A cache is an optimisation. Losing it should make the service slower, not broken. That needs three things in the code.

1. **A short timeout on every cache call.** A cache that hangs is worse than one that refuses. A hit usually takes about a millisecond, so waiting seconds for it makes no sense.
2. **Catch the error and treat it as a miss.** A failed `set` or `delete` is logged and counted, not shown to the user.
3. **Stop asking for a while** after failures, so that each request does not pay the timeout. This is a simple [circuit breaker](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md).

And then the second half of the sentence, which is easy to forget: **the database must survive it**. Take a service with 4,000 reads per second and a 95% hit ratio, as example numbers. The database sees the misses: 4,000 × 0.05 = **200** queries per second. Remove the cache and it sees **4,000**, twenty times more. If it was sized for a few hundred, falling back to it takes it down, and then the cache being down *does* mean the site is down.

So limit the fallback. Let only so many requests at once go to the database without the cache, and refuse the rest quickly, with a `503` or a page without that section. Refusing some users keeps the service alive for the others. You will run this below.

## Keys and values

### Keys

A key must contain **everything that changes the answer**. A useful shape:

```text
shop:v2:product:42:en:EUR
```

- `shop` is a namespace, so two services sharing a cache cannot collide.
- `v2` is the version of the value's format.
- `product:42` names the thing.
- `en:EUR` is language and currency, because the stored value depends on them.

Leaving out an input is how one user gets another's answer. If a result depends on the user, their permissions or their tenant (the customer account in a shared system), that must be in the key, or the result must not be cached.

Keep keys short, since each one takes memory. If a key is built from long input, such as a search query, tidy it first (trim, lower case, sort the parameters) and store a hash of it.

### Values

**Serialization** is turning an object into bytes and back. JSON is readable and works across languages. Binary formats such as Protocol Buffers are smaller. Do not use Python's `pickle` for a shared cache: its own documentation says it [is not secure](https://docs.python.org/3/library/pickle.html), because loading crafted bytes can run any code, so anyone who can write to the cache could take over the application.

Cache what you will actually read. A 200 KB object stored to show one name costs memory, network and parsing on every hit.

### Versioned keys

Suppose a release renames the field `price` to `price_cents`. During the release, old and new copies of the service run together. New code reading an old value fails, and old code reading a new value fails too.

Putting a **format version** in the key avoids it: old code reads `shop:v1:...` and new code reads `shop:v2:...`. Neither sees the other's values, and rolling back is safe. The old entries leave through their TTL. The cost is that the new version starts empty, so the database takes extra load during the release. A write must delete **both** versions while both kinds of code are running.

## Build it

Three programs, standard library only. They need a Redis server. With Docker:

```bash
docker run --rm -d --name cache-redis -p 127.0.0.1:6379:6379 redis:8
```

The programs use `127.0.0.1:6379`, or the address in the environment variable `REDIS_ADDR`.

### A very small Redis client

Redis speaks a simple protocol called [RESP](https://sanoy24.github.io/system-design-academy-site/redis/index.md). Real services use a client library, but this is enough to see what happens. It is a stricter version of the client in the Redis chapter: it closes the connection after any network error, so that a late reply can never be read as the answer to another command. The next chapters use it too. Work in a **new folder**, because the file name is the same. Save as `resp.py`:

```python
"""A tiny Redis client: one connection, one thread."""
import os
import socket

class Redis:
    def __init__(self, address=None, timeout=0.2):
        address = address or os.environ.get("REDIS_ADDR",
                                            "127.0.0.1:6379")
        host, port = address.rsplit(":", 1)
        self.address, self.timeout = (host, int(port)), timeout
        self.sock = self.reader = None

    def __call__(self, *args):
        try:
            if self.sock is None:
                self.sock = socket.create_connection(
                    self.address, timeout=self.timeout)
                self.reader = self.sock.makefile("rb")
            parts = [f"*{len(args)}\r\n".encode()]
            for arg in args:
                data = (arg if isinstance(arg, bytes)
                        else str(arg).encode())
                parts.append(b"$%d\r\n%s\r\n" % (len(data), data))
            self.sock.sendall(b"".join(parts))
            return self._read()
        except OSError:
            self.close()           # never reuse a connection in doubt
            raise

    def _read(self):
        line = self.reader.readline()
        if not line.endswith(b"\r\n"):
            raise ConnectionError("connection closed")
        kind, rest = line[:1], line[1:-2]
        if kind == b"+":
            return rest.decode()
        if kind == b":":
            return int(rest)
        if kind == b"$":
            size = int(rest)
            if size < 0:
                return None        # no such key
            return self.reader.read(size + 2)[:-2]
        if kind == b"*":
            size = int(rest)
            return None if size < 0 else [self._read()
                                          for _ in range(size)]
        raise RuntimeError(rest.decode())

    def close(self):
        if self.sock:
            self.reader.close()
            self.sock.close()
            self.sock = self.reader = None
```

### Cache-aside against a real database

The source of truth is SQLite, a real database that comes with Python. Save as `cache_aside.py`, beside `resp.py`:

```python
import json
import sqlite3
import time

from resp import Redis

db = sqlite3.connect(":memory:")
db.execute("CREATE TABLE product (id INTEGER PRIMARY KEY, "
           "name TEXT, price INTEGER)")
db.execute("INSERT INTO product VALUES (42, 'kettle', 30)")
db.commit()

class Products:
    def __init__(self, cache):
        self.cache, self.skip_until = cache, 0.0
        self.queries = self.cache_errors = 0

    def _try(self, *command):
        """A cache command that is never allowed to break a request."""
        if time.monotonic() < self.skip_until:
            return None
        try:
            return self.cache(*command)
        except (OSError, RuntimeError):
            self.cache_errors += 1
            self.skip_until = time.monotonic() + 5     # leave it alone
            return None

    def key(self, number):
        return f"shop:v1:product:{number}"

    def get(self, number):
        stored = self._try("GET", self.key(number))
        if stored is not None:
            return "cache", json.loads(stored)
        self.queries += 1
        row = db.execute("SELECT name, price FROM product WHERE id=?",
                         (number,)).fetchone()
        if row is None:
            return "database", None
        value = {"name": row[0], "price": row[1]}
        self._try("SET", self.key(number), json.dumps(value), "EX", 60)
        return "database", value

    def set_price(self, number, price):
        with db:                                        # commits here
            db.execute("UPDATE product SET price=? WHERE id=?",
                       (price, number))
        self._try("DEL", self.key(number))              # then delete

def show(shop, label):
    source, value = shop.get(42)
    print(f"{label:<20}{source:<10}{value['price']}")

shop = Products(Redis())
shop.cache("DEL", shop.key(42))                 # start empty
print("step                from      price")
show(shop, "first read")
show(shop, "second read")
shop.set_price(42, 25)
show(shop, "after the change")
show(shop, "again")
shop.cache("DEL", shop.key(42))

broken = Products(Redis("127.0.0.1:1", timeout=0.2))  # nothing there
for label in ("cache down", "cache still down"):
    show(broken, label)
print("cache errors:", broken.cache_errors,
      " database queries:", broken.queries)
```

```text
step                from      price
first read          database  30
second read         cache     30
after the change    database  25
again               cache     25
cache down          database  25
cache still down    database  25
cache errors: 1  database queries: 2
```

- The first read missed and filled the cache. The second did not touch the database.
- The write deleted the entry, so the next read loaded the new price.
- With no cache at all, the program still answered. It met **one** error and then stopped trying for 5 seconds, so only the first request paid for the failure.
- `skip_until` is a very crude breaker, and `_try` also swallows a failed `DEL`. That keeps the request working, and leaves a stale entry behind: the next chapter's subject.

### What write-behind loses

This program runs a child process that accepts 100 orders, buffers them in memory, and writes them to the database 40 at a time. Then it is killed. Save as `write_behind.py`:

```python
import os
import sqlite3
import subprocess
import sys

FILE = "orders.db"

def worker():
    db = sqlite3.connect(FILE)
    buffer, accepted = [], 0

    def flush():
        for order in buffer:
            try:
                db.execute("INSERT INTO orders VALUES (?, ?)", order)
            except sqlite3.IntegrityError as error:
                print(f"order {order[0]} refused later: {error}")
        db.commit()
        buffer.clear()

    for number in range(1, 101):
        quantity = 0 if number == 7 else 1
        buffer.append((number, quantity))
        accepted += 1            # the customer is told "received"
        if len(buffer) == 40:
            flush()
    print("orders accepted:", accepted, flush=True)
    os._exit(1)                  # the process dies: no last flush

if sys.argv[1:] == ["worker"]:
    worker()
else:
    if os.path.exists(FILE):
        os.remove(FILE)
    db = sqlite3.connect(FILE)
    db.execute("CREATE TABLE orders (id INTEGER PRIMARY KEY, "
               "quantity INTEGER CHECK (quantity > 0))")
    db.commit()
    subprocess.run([sys.executable, __file__, "worker"])
    saved = db.execute("SELECT count(*) FROM orders").fetchone()[0]
    print("orders in the database:", saved)
    db.close()
    os.remove(FILE)
```

```text
order 7 refused later: CHECK constraint failed: quantity > 0
orders accepted: 100
orders in the database: 79
```

**100 customers were told their order was received, and 79 orders exist.** Twenty were still in the buffer when the process died. One was refused by the database long after its customer had gone. Nothing logged the twenty, because the only thing that knew of them was gone.

A smaller batch or a timer makes the window shorter. It does not close it.

### When the database cannot take the load

Here 50 requests arrive while the cache is down, and each needs the database. A **semaphore**, a counter of free places, lets 10 through at a time. Save as `fallback.py`:

```python
import threading

PLACES, REQUESTS = 10, 50
places = threading.Semaphore(PLACES)
tried = threading.Semaphore(0)       # counts requests that decided
finish = threading.Event()           # holds the slow queries open
served, refused, lock = [], [], threading.Lock()

def handle(number):
    if not places.acquire(blocking=False):
        with lock:
            refused.append(number)     # answer 503 at once
        tried.release()
        return
    try:
        tried.release()
        finish.wait()                  # the database query
        with lock:
            served.append(number)
    finally:
        places.release()

threads = [threading.Thread(target=handle, args=(n,))
           for n in range(REQUESTS)]
for thread in threads:
    thread.start()
for _ in threads:
    tried.acquire()                    # wait until all have decided
finish.set()
for thread in threads:
    thread.join()
print(f"served {len(served)}, refused {len(refused)}")
```

```text
served 10, refused 40
```

The `tried` and `finish` objects only make the demonstration repeatable: every query is held open until all 50 requests have arrived. In a real service the places are freed as queries end, and more requests get through. What matters is that the database **never has more than 10** of these queries at once, however many requests arrive.

## Worked example: choosing for one shop

Four kinds of data, with example numbers.

**Product details.** Read 2,000 times a second, changed a few times a day, a few seconds of old data is fine. Cache-aside with a TTL of 10 minutes and delete on write. With a 99% hit ratio the database sees 2,000 × 0.01 = **20** queries per second.

**Product view counts.** 500 increments a second, mostly on a few popular products. Losing a few seconds of counts is acceptable. Write-behind: increment in Redis, flush every 5 seconds. Each flush covers 2,500 views. If they fall on 200 products, that is **40** database writes per second in place of 500. The most that a lost cache takes with it is what is waiting, about 2,500 views, if the flusher is keeping up.

**Stock level at checkout.** Must be right, or two people buy the last kettle. Do not cache it for the decision: read and change it in a database [transaction](https://sanoy24.github.io/system-design-academy-site/transactions/index.md). The page may show a cached "in stock" label, since checkout checks again.

**Orders.** Written to the database before the customer is told anything. No cache in the write path.

The point of the exercise is that **one service uses several patterns**, chosen per kind of data.

## Trade-offs

| Pattern | Good at | Pays with | Suits |
|---|---|---|---|
| Cache-aside | Simple, only asked-for data | Logic in every caller | Most read-heavy data |
| Read-through | Loading written once | Needs a layer that loads | Many callers, one rule |
| Write-through | Fresh after writes | Slower writes, unused data cached | Read soon after writing |
| Write-behind | Fast writes, fewer of them | Can lose acknowledged data | Counters, metrics |
| Write-around | No churn from writes | First read misses | Written often, read rarely |
| Refresh-ahead | No wait on popular keys | Extra loads | Very hot, expensive keys |

Sometimes the right choice is **no cache**: the data changes about as often as it is read, every read is different, or a wrong value costs more than a slow one. An [index](https://sanoy24.github.io/system-design-academy-site/indexing/index.md) or a better query may be all that is needed.

## In real systems

**Facebook** described using memcached as a [demand-filled look-aside cache](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf): a read asks the cache, falls back to the database and fills the cache; a write goes to the database and then deletes the key.

**AWS** documents lazy loading and write-through for its ElastiCache service, and points out that with lazy loading a [failed node is not fatal](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/Strategies.html), though latency rises while its replacement fills.

**Your operating system** does write-behind: a file write returns once the data is in the [page cache](https://sanoy24.github.io/system-design-academy-site/inside-a-server/index.md), and reaches the disk later. That is why databases call [fsync](https://sanoy24.github.io/system-design-academy-site/inside-a-server/index.md) before they promise that something is saved.

## Common mistakes

**No plan for a cache error.** The first restart of the cache becomes an outage.

**A long or missing timeout on cache calls.** A slow cache then slows every request by that much.

**Deleting the entry before writing the database.** A reader in between loads the old value and stores it again.

**Updating the cache instead of deleting** without any ordering. The older of two updates can arrive last and stay.

**No TTL.** Every missed delete then lives for ever. A TTL is the backstop for all the mistakes you have not found yet.

**Write-behind for data that matters.** The loss is silent, and appears as a support ticket weeks later.

**Keys without a version, language or user.** Wrong answers after a release, or one person's data shown to another.

## Exercises

### 1. Name the pattern

For each, name the pattern: (a) your code checks Redis, then PostgreSQL, then stores the result; (b) your code calls `cache.get(id)`, and a function you registered fetches the row on a miss; (c) a score is written to Redis and copied to the database each minute; (d) an import job writes a million rows to the database and nothing to the cache.

<details><summary>Solution</summary>

(a) Cache-aside. (b) Read-through. (c) Write-behind: ask what happens to the last minute if Redis restarts. (d) Write-around. If any of those rows were cached before, the job must delete those entries.

</details>

### 2. The fallback number

A service has 6,000 reads per second and a hit ratio of 90%. The database can handle 1,500 queries per second. How many queries does it see now? What happens if the cache is lost, and what should the code do?

<details><summary>Solution</summary>

Now: 6,000 × 0.10 = **600** per second. Without the cache: **6,000**, four times the capacity. The code must cap the fallback so that the database gets at most about what it can handle, serve roughly a quarter of the reads that way, and refuse or degrade the rest quickly. Writes should be protected too, so reads must not use the whole capacity. Also reduce the chance of losing the whole cache at once, by spreading it over several nodes.

</details>

### 3. Break the order

In `cache_aside.py`, move the `DEL` in `set_price` before the database update. Run it. Does the output change? Explain what that tells you about testing.

<details><summary>Solution</summary>

The output is identical, because nothing reads between the delete and the update in a single-threaded program. The program is now wrong all the same: a concurrent reader in that gap would load the old price and cache it for 60 seconds. Ordering bugs between concurrent operations do not show in a test that runs one thing at a time. The next chapter forces the interleaving on purpose.

</details>

### 4. Make write-behind lose less

Change `write_behind.py` to flush every 10 orders. Predict both numbers, then run it. Then describe a design that loses nothing and still answers without waiting for the `orders` table.

<details><summary>Solution</summary>

With a batch of 10, all 100 orders are in flushed batches, so 99 rows are saved and order 7 is still refused. That the loss fell to zero is luck: it was 100 orders, a multiple of 10. In general up to 9 are lost.

To lose nothing, the answer must wait until the order is on **durable** storage somewhere: append it to a durable queue or log, confirm, then process it into the table with a repeat-safe consumer (Part 6). Validate the quantity **before** accepting, so that the later step has no reason to refuse. At that point the queue is a source of truth, not a cache.

</details>

### 5. Design a key

A search page shows results that depend on the query text, the page number, the user's country, and whether the user is a paying member. Design the key.

<details><summary>Solution</summary>

For example `shop:v1:search:{country}:{member}:{page}:{hash of the tidied query}`. Tidy the query first (trim, lower case, collapse spaces) only if the search itself treats those as equal. Hash it to bound the length, using a cryptographic hash so that two queries cannot be made to share a key. Put *membership*, not the user's id, in the key: that way all members share entries. If results ever depend on the individual user, this key is wrong.

</details>

## Check your understanding

```quiz
? In cache-aside, who reads the database after a miss?
- The cache server, using the connection it holds :: In cache-aside the cache knows nothing about the database. That describes read-through.
+ The application, which then stores the result :: Yes. The application owns both the loading and the storing.
- A background worker that watches for misses :: No worker is involved. The request that missed does the work.
- The database pushes the row to the cache :: Nothing pushes. The application pulls.
@ cache-aside

? A write-behind cache acknowledges 1,000 writes, flushes 900, and the cache server loses power. It has no persistence. What happened?
% Scenario
- The 100 writes are retried by the database :: The database never received them, so it has nothing to retry.
- The clients receive errors for the 100 writes :: Those clients were already told the writes succeeded.
+ 100 acknowledged writes are gone :: Right. Their only copy was in the lost cache.
- All 1,000 are gone, since a transaction spans them :: The 900 that were committed to the database stay there.
@ write-behind

? Why is deleting a cache entry after a write usually preferred to setting the new value?
+ A repeated or late delete cannot put old data back :: Yes. Deleting twice is harmless, while a late update can overwrite a newer one.
- A delete guarantees that the cache is never stale :: It does not. A reader can still store an old value around the delete, as the next chapter shows.
- A delete is the only command that works when the cache is down :: No command works then.
- A delete makes the next read faster :: The next read misses and is slower.
@ delete versus update

? The cache becomes unreachable and every request now takes 2 seconds longer, though the database is fine. What is the most likely cause?
% Debugging
- The database has to warm up :: The stem says the database is fine, and a warm-up would not give a fixed delay.
- The entries have all expired :: Expiry gives misses, which cost a database query, not a fixed 2 seconds.
- Delete-on-write is being retried :: That would affect writes, not every request.
+ Each request waits out a 2 s timeout on the cache call :: Right. Use a short timeout, and stop calling for a while after failures.
! What does a request do before it gives up on the cache?
@ failure handling

? A service has 10,000 reads per second and a 98% hit ratio. About how many database queries per second appear if the whole cache is lost and every read falls through?
- About 200, as before :: 200 is the load with the cache working.
- About 500, two and a half times more :: The hit ratio only says how many were saved. All of them now reach the database.
+ About 10,000, fifty times more :: Yes. 2% of reads reached it before, and now all do.
- About 9,800 :: 9,800 is what the cache used to answer. The database gets those on top of its 200.
@ failure handling

? A release changes the format of a cached value while old and new servers run side by side. What keeps them from reading each other's entries?
- A shorter TTL :: A mismatched value can still be read within the TTL.
+ A format version in the key :: Yes. Each version of the code reads and writes its own keys.
- Deleting the cache before the release :: Old servers refill it with the old format while new ones are reading.
- Using a binary format :: The format still changed. Binary does not make old readers understand it.
@ versioned keys

? Which data is the worst fit for write-behind?
- A count of page views :: Losing a few views is usually acceptable.
- The time a user was last online :: The next activity rewrites it.
- Sensor readings used for a rough graph :: A small gap in a graph is usually acceptable.
+ A confirmed money transfer :: Right. The user was told it happened, so it must be durable before that answer.
@ write-behind

? Your service caches a rendered "my orders" page under `page:orders`. What is wrong?
% Architecture analysis
+ The key leaves out the user, so people see others' orders :: Yes. Everything that changes the answer must be in the key.
- The page is too large to cache :: Nothing says so, and size is not the main danger here.
- Rendered pages cannot be stored in a cache :: They can. The key is the problem.
- The key has no TTL in its name :: A TTL is set on the entry, not written into the key.
@ keys

? Your database is updated by cache-aside code. The `DEL` after a commit fails because the cache connection dropped. What is the state now, and what limits the damage?
= The database holds the new value and the cache may still hold the **old** one, and will serve it to readers. The write itself succeeded, so it should not be reported as failed. The **TTL** limits how long the old value can live. To do better, retry the delete or drive deletes from the database's change log, which the next chapter covers.
@ cache-aside
```

## Summary

- Two questions define a pattern: who loads on a miss, and when a write reaches the source of truth.
- **Cache-aside** puts both jobs in your code. **Read-through** moves loading into the cache layer. **Write-through** writes both before answering. **Write-behind** answers first and can lose acknowledged data.
- After a write, **delete** rather than update, and commit to the database first.
- A cache failure must be caught, with a short timeout, and the fallback load on the database must be **limited**.
- Keys carry every input that changes the answer, and a format version.

One thing was waved away again and again in this chapter: "the old value stays until the TTL ends". How old can a cached value be? Why can deleting after every write still leave wrong data behind? That is [cache invalidation and consistency](https://sanoy24.github.io/system-design-academy-site/invalidation-consistency/index.md), next.

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can draw cache-aside, read-through, write-through and write-behind
I can say for each what happens on a miss, a write, and a failure
I can list what write-behind can lose
I can explain why deleting is safer than updating
I can write cache-aside code that survives the cache being down
I can calculate the database load when a cache disappears
I can design a key and a value format that survive a release
I ran the three programs and can explain their output
```
