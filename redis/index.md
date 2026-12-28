# Redis Fundamentals

> How a client talks to Redis, why one slow command delays everybody, how to choose a data structure, and what each persistence mode can lose.

Source: https://sanoy24.github.io/system-design-academy-site/redis/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> One thread runs the commands, and the data lives in memory. Nearly everything that Redis does well or badly follows from these two.

A shop keeps its sessions in Redis. It is fast, it has worked for a year, and nobody thinks about it. One evening a developer types a single command to find some keys, and for a moment every page on the site freezes. On another day the server restarts, and every customer is signed out.

Neither is a bug in Redis. Both follow from two decisions at the centre of its design: one thread does the work, and the data lives in memory. Once you understand those two, you can predict most of what Redis does well and what it does badly. What would you expect it to lose if someone pulled its plug right now?

## What you will learn

**Redis** is a server that keeps data in memory, organised by key, and lets clients work on it with commands. It is used as a cache, a session store, a counter service, a queue and more.

By the end you should be able to:

- Say how a client talks to Redis, and write a small client yourself.
- Explain why one slow command delays everybody.
- Choose a data structure for a task, and know the cost of its commands.
- Group commands with pipelining, transactions and scripts, and say what each guarantees.
- Configure memory limits and eviction.
- Say exactly what can be lost with each persistence setting, and test it.
- Describe replication, Sentinel and Cluster in outline, and secure a server.

You need [why caching works](https://sanoy24.github.io/system-design-academy-site/caching-basics/index.md), [expiration and eviction](https://sanoy24.github.io/system-design-academy-site/eviction/index.md) and [key-value and document stores](https://sanoy24.github.io/system-design-academy-site/key-value-document/index.md), where you first ran Redis.

## Start with a counter clerk

Picture a records office with one clerk and everything on the desk in front of them. You hand over a slip: "add one to card 42". The clerk does it at once and hands back the answer. Because there is only one clerk, two slips are never handled at the same moment, so two people adding one can never get in each other's way. Nothing needs locking.

The same fact is the weakness. If someone hands over a slip that says "read me every card", the whole queue waits. And if the office catches fire, whatever was only on the desk is gone.

The comparison is weak in one way: this clerk handles a simple slip so fast that the time you wait is mostly the walk to the counter. That walk is the network.

## Run it

With Docker installed, start a server. It is published only to your own machine, on port 47130 in place of the usual 6379: some programs of this chapter empty their database, and must never find a Redis that you already use.

```bash
docker run -d --name redis-lab -p 127.0.0.1:47130:6379 redis:8
docker exec -it redis-lab redis-cli
```

The sessions and measurements in this chapter were made with Redis 8.12. In the sessions shown here, type what follows `>`. When you have finished the chapter, remove the server with `docker rm -f -v redis-lab`.

## How a client talks to it

Redis listens on TCP port 6379 by default. Client and server speak [**RESP**](https://redis.io/docs/latest/develop/reference/protocol-spec/), the Redis serialization protocol. It is simple enough to read. A command is sent as an array of strings:

```text
*3\r\n          an array of 3 items
$3\r\nSET\r\n   a string of 3 bytes
$4\r\nname\r\n
$6\r\nKettle\r\n
```

Each reply begins with a character that says what it is: `+` a short status such as `OK`, `-` an error, `:` an integer, `$` a string of a given length, and `*` an array. Because strings carry their length, a value can contain any bytes, including line breaks.

That is enough to write a client with the standard library. Save as `resp.py`; the later programs import it:

```python
import os
import socket

PORT = int(os.environ.get("REDIS_PORT", "47130"))

def encode(*args):
    """A command is an array of byte strings."""
    parts = [b"*%d\r\n" % len(args)]
    for arg in args:
        data = str(arg).encode()
        parts.append(b"$%d\r\n%s\r\n" % (len(data), data))
    return b"".join(parts)

class Redis:
    def __init__(self, port=PORT):
        self.sock = socket.create_connection(("127.0.0.1", port), 10)
        self.replies = self.sock.makefile("rb")

    def read(self):
        line = self.replies.readline()
        if not line.endswith(b"\r\n"):
            raise ConnectionError("server closed the connection")
        kind, rest = line[:1], line[1:-2]
        if kind == b"+":                        # simple string
            return rest.decode()
        if kind == b"-":                        # error
            return RuntimeError(rest.decode())
        if kind == b":":                        # integer
            return int(rest)
        if kind == b"$":                        # bulk string
            if rest == b"-1":
                return None
            return self.replies.read(int(rest) + 2)[:-2]
        if kind == b"*":                        # array
            if rest == b"-1":
                return None
            return [self.read() for _ in range(int(rest))]
        raise ValueError(f"unknown reply type {kind!r}")

    def call(self, *args):
        self.sock.sendall(encode(*args))
        reply = self.read()
        if isinstance(reply, RuntimeError):
            raise reply
        return reply

    def pipeline(self, commands):
        """Sends everything, then reads one reply for each command."""
        self.sock.sendall(b"".join(encode(*c) for c in commands))
        return [self.read() for _ in commands]

    def close(self):
        self.replies.close()
        self.sock.close()

if __name__ == "__main__":
    r = Redis()
    print(encode("SET", "name", "Kettle"))
    print(r.call("SET", "name", "Kettle"))
    print(r.call("GET", "name"))
    print(r.call("GET", "nothing"))
    print(r.call("INCR", "visits"))
    try:
        r.call("INCR", "name")
    except RuntimeError as error:
        print("error:", error)
    r.call("DEL", "name", "visits")
    r.close()
```

```text
b'*3\r\n$3\r\nSET\r\n$4\r\nname\r\n$6\r\nKettle\r\n'
OK
b'Kettle'
None
1
error: ERR value is not an integer or out of range
```

The client is for learning. A real library also reconnects, pools [connections](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md) and handles the newer version of the protocol, RESP3. Note one thing it shows: after a timeout you must close the connection, or the next command could read the late reply to the previous one.

## One thread does the work

A single main thread takes commands from all connections and [runs them one at a time](https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/latency/). It does not wait on any one client: it uses an [event loop](https://sanoy24.github.io/system-design-academy-site/inside-a-server/index.md) that serves whichever connection has something ready.

```mermaid
flowchart TB
  A["Client connections"] --> Q["Commands waiting"]
  Q --> M["Main thread<br/>runs one command at a time"]
  M --> D[("Data in memory")]
```

1. Many connections send commands.
2. The main thread takes the next one, runs it fully against the data, and writes the reply.
3. Only then does it start the next.

Some work happens elsewhere: background threads do slow disk and clean-up jobs, and child processes write snapshots. Redis can also use extra **I/O threads** to read, parse and write network data ([`io-threads`](https://github.com/redis/redis/blob/8.12/redis.conf), 1 by default, meaning none). These speed up moving bytes. Your commands still run on the main thread.

Two consequences follow.

**Each command is atomic.** Nothing else runs in the middle of it, so `INCR` from a thousand clients adds exactly a thousand. There is no [lost update](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md) within one command. Between two commands, other clients can do anything.

**A slow command delays everyone.** A command that walks over a million items makes every other client wait, including ones that only wanted to read one small key.

### See one command block the rest

The next program loads a million keys, then runs a search while a second connection sends `PING` again and again, and records the longest wait. `KEYS` returns every key matching a pattern in one command. `SCAN` walks the keys in small steps and gives back a **cursor** to continue from. Save as `blocking.py`, and run it only against your practice server, since it empties the database:

```python
import threading
import time
from resp import Redis

r = Redis()
r.call("FLUSHDB")                        # empties this database!
for i in range(0, 1_000_000, 10_000):
    pairs = [x for n in range(i, i + 10_000) for x in (f"k:{n}", n)]
    r.call("MSET", *pairs)

def slowest_ping(work):
    """Runs work() while a second connection sends PING in a loop."""
    other, done, worst = Redis(), threading.Event(), [0.0]

    def pinger():
        while not done.is_set():
            start = time.perf_counter()
            other.call("PING")
            worst[0] = max(worst[0], time.perf_counter() - start)

    thread = threading.Thread(target=pinger)
    thread.start()
    time.sleep(0.2)
    work()
    time.sleep(0.2)
    done.set()
    thread.join()
    other.close()
    return worst[0] * 1000

def keys():
    r.call("KEYS", "session:*")          # looks at every key at once

def scan():
    cursor = "0"
    while True:
        cursor, _ = r.call("SCAN", cursor, "MATCH", "session:*",
                           "COUNT", 1000)
        if cursor == b"0":
            break
        cursor = cursor.decode()

for name, work in (("KEYS", keys), ("SCAN", scan)):
    start = time.perf_counter()
    work()
    took = (time.perf_counter() - start) * 1000
    print(f"{name}: took {took:.0f} ms, "
          f"slowest PING meanwhile {slowest_ping(work):.1f} ms")
r.call("FLUSHDB")
r.close()
```

One run on a Windows 11 laptop with Redis in Docker. Your numbers will differ:

```text
KEYS: took 167 ms, slowest PING meanwhile 144.0 ms
SCAN: took 2082 ms, slowest PING meanwhile 11.0 ms
```

`SCAN` took **far longer** in total, about a thousand round trips, and was far kinder: the longest wait was 11 ms. `KEYS` finished sooner and held up every other client for nearly its whole run. The Redis documentation [warns against `KEYS` in production](https://redis.io/docs/latest/commands/keys/) for this reason. With ten times the keys, the pause is roughly ten times longer.

`SCAN` has [limited guarantees](https://redis.io/docs/latest/commands/scan/). A key that exists for the whole walk is returned at least once, possibly more than once. A key added or deleted during the walk may or may not appear. A step may return nothing and still not be the last: only cursor `0` means done.

```text
> MSET product:1 a product:2 b product:3 c user:1 d
OK
> SCAN 0 MATCH product:* COUNT 100
1) "0"
2) 1) "product:1"
   2) "product:3"
   3) "product:2"
```

`KEYS` is one of several commands whose cost grows with the data: reading a whole huge set, deleting a huge list, sorting. The rule is to know the cost of what you send.

## Data structures

The value at a key has a **type**, and each type has its own commands. This is what separates Redis from a store that only gets and puts: the work happens next to the data, in one command. In the costs below, O(1) means the same at any size, O(log n) grows very slowly, and O(n) grows in step with the number of items.

### Strings

A **string** is a sequence of bytes, [up to 512 MB](https://redis.io/docs/latest/develop/data-types/strings/): text, JSON, a serialized object or a number. Use it for cached values and counters.

```text
> SET page:home "<h1>Hi</h1>" EX 60
OK
> GET page:home
"<h1>Hi</h1>"
> INCR views:42
(integer) 1
> INCRBY views:42 10
(integer) 11
> SET views:42 hello
OK
> INCR views:42
(error) ERR value is not an integer or out of range
```

Most string commands are O(1), though copying a large value still takes time in proportion to its size.

### Hashes

A **hash** is a set of field and value pairs under one key: a small record. Use it when you read or change single fields.

```text
> HSET product:42 name Kettle price 30 stock 12
(integer) 3
> HGET product:42 price
"30"
> HINCRBY product:42 stock -1
(integer) 11
> HGETALL product:42
1) "name"
2) "Kettle"
3) "price"
4) "30"
5) "stock"
6) "11"
> GET product:42
(error) WRONGTYPE Operation against a key holding the wrong kind of value
```

Single-field commands [are O(1)](https://redis.io/docs/latest/develop/data-types/hashes/); `HGETALL` is O(n) in the number of fields. The last line shows that a command for one type is refused on another.

### Lists

A **list** keeps strings in order and is fast at both ends. Use it for a simple queue, or for "the last ten things".

```text
> RPUSH jobs email:1 email:2 email:3
(integer) 3
> LPOP jobs
"email:1"
> LRANGE jobs 0 -1
1) "email:2"
2) "email:3"
> LPUSH recent:7 sku-1
(integer) 1
> LPUSH recent:7 sku-2 sku-3
(integer) 3
> LTRIM recent:7 0 1
OK
> LRANGE recent:7 0 -1
1) "sku-3"
2) "sku-2"
```

`RPUSH` adds on the right and `LPOP` takes from the left, so the oldest job comes out first. `LTRIM` keeps only the newest two views. Work at either end [is O(1)](https://redis.io/docs/latest/develop/data-types/lists/); reaching into the middle is O(n). A job taken with `LPOP` is gone: if the worker crashes, so is the job.

### Sets

A **set** holds distinct strings, with no order. Use it for tags, or "who has already voted".

```text
> SADD tags:post:1 redis cache
(integer) 2
> SADD tags:post:1 cache
(integer) 0
> SISMEMBER tags:post:1 cache
(integer) 1
> SCARD tags:post:1
(integer) 2
> SADD tags:post:2 cache python
(integer) 2
> SINTER tags:post:1 tags:post:2
1) "cache"
```

Adding, removing and testing membership [are O(1)](https://redis.io/docs/latest/develop/data-types/sets/). Returning all members, or intersecting large sets, is O(n) or worse, and can stall the server.

### Sorted sets

A **sorted set** holds distinct members, each with a number called its **score**, kept in order of score. Use it for leaderboards, priority queues and "items by time".

```text
> ZADD scores 120 ana 95 ben 180 caro
(integer) 3
> ZINCRBY scores 40 ben
"135"
> ZRANGE scores 0 1 REV WITHSCORES
1) "caro"
2) "180"
3) "ben"
4) "135"
> ZREVRANK scores ana
(integer) 2
> ZRANGE scores 100 150 BYSCORE
1) "ana"
2) "ben"
```

`ZRANGE ... REV` gives the top two. `ZREVRANK` gives ana's position, counting from 0, so third. It is built from a [skip list and a hash table](https://redis.io/docs/latest/develop/data-types/sorted-sets/): most operations are O(log n), and returning m members adds O(m). Doing "rank of this player among ten million" in a relational table usually means counting rows; here it is one cheap command.

### Streams

A **stream** is an append-only log of entries, each with an ID and some fields. Readers can be grouped so that each entry goes to one reader in the group, which then acknowledges it.

```text
> XADD orders 1000-0 user 7 total 30
"1000-0"
> XADD orders 1001-0 user 9 total 12
"1001-0"
> XGROUP CREATE orders billing 0
OK
> XREADGROUP GROUP billing worker-a COUNT 1 STREAMS orders >
1) 1) "orders"
   2) 1) 1) "1000-0"
         2) 1) "user"
            2) "7"
            3) "total"
            4) "30"
> XPENDING orders billing
1) (integer) 1
2) "1000-0"
3) "1000-0"
4) 1) 1) "worker-a"
      2) "1"
> XACK orders billing 1000-0
(integer) 1
```

`XPENDING` shows that worker-a has one entry it has not yet acknowledged, so it can be handed to another worker if worker-a dies. That is the difference from a list. IDs are normally written `*` to let the server assign them from its clock; fixed ones are used here so that the output repeats. Adding [is O(1)](https://redis.io/docs/latest/develop/data-types/streams/). Queues and logs are the subject of [message queues](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md).

### HyperLogLog and bitmaps

```text
> PFADD visitors:mon u1 u2 u3 u1
(integer) 1
> PFCOUNT visitors:mon
(integer) 3
> SETBIT active:2026-12-25 7 1
(integer) 0
> SETBIT active:2026-12-25 1000 1
(integer) 0
> BITCOUNT active:2026-12-25
(integer) 2
> STRLEN active:2026-12-25
(integer) 126
```

A **HyperLogLog** estimates how many **distinct** items it has seen, using [at most 12 KB, with a standard error of 0.81%](https://redis.io/docs/latest/develop/data-types/probabilistic/hyperloglogs/). A set would give the exact count and grow with every visitor. It cannot tell you who the visitors were.

A **bitmap** is a string used as a row of bits, one per numbered item: here, one per user id. Setting bit 1000 made the string 126 bytes long, enough to reach that bit. It is very compact for dense ids and wasteful for sparse ones, since one user with id 4,000,000,000 forces about 500 MB.

## Keys, big keys and hot keys

Redis has no tables. Structure comes from the key name, usually `type:id` or `type:id:part`, such as `cart:7` or `views:42`. Put in the key everything the value depends on, and keep names readable but short, since each is held in memory.

A **big key** is one value with a great many items or bytes: a set of ten million members, a 50 MB string. It causes slow commands, uneven memory and long pauses when deleted. `DEL` frees it on the main thread; [`UNLINK`](https://redis.io/docs/latest/commands/unlink/) removes the key at once and frees the memory in the background. `redis-cli --bigkeys` and `--memkeys` [search for large keys](https://redis.io/docs/latest/develop/tools/cli/). Split big values: one set per day, or per hundred ids.

A **hot key** is one that receives a large share of all requests. One thread serves it, so adding machines does not help by itself. [Distributed caching](https://sanoy24.github.io/system-design-academy-site/distributed-caching/index.md) deals with that.

Small values of a type are stored compactly, and Redis switches layout as they grow. `OBJECT ENCODING` shows it: a small hash is a `listpack`, and becomes a `hashtable` once it has many fields or a value longer than 64 bytes (the default limit).

## Expiry

Any key can have a [TTL](https://sanoy24.github.io/system-design-academy-site/eviction/index.md).

```text
> SET session:9 data EX 1800
OK
> SET session:9 data2
OK
> TTL session:9
(integer) -1
> SET session:9 data3 EX 1800
OK
> SET session:9 data4 KEEPTTL
OK
> TTL session:9
(integer) 1799
> PERSIST session:9
(integer) 1
> TTL session:9
(integer) -1
> TTL nothing
(integer) -2
```

`TTL` answers `-1` for a key with no expiry and `-2` for no such key. A plain `SET` **removes** the TTL, and `KEEPTTL` keeps it. Commands that change part of a value, such as `HSET` or `INCR`, [leave the TTL alone](https://redis.io/docs/latest/commands/expire/).

Expired keys are removed lazily on access and by a background sample, as the last chapter described. Since version 7.4, single hash fields can expire too:

```text
> HSET cart:7 sku-1 2 sku-2 1
(integer) 2
> HEXPIRE cart:7 600 FIELDS 1 sku-1
1) (integer) 1
> HTTL cart:7 FIELDS 2 sku-1 sku-2
1) (integer) 600
2) (integer) -1
```

The expiry of a whole key and of [hash fields](https://redis.io/docs/latest/commands/hexpire/) are separate settings.

## Doing several things

### Pipelining

Each command normally costs a round trip: send, wait, receive. [**Pipelining**](https://redis.io/docs/latest/develop/using-commands/pipelining/) sends many commands without waiting and reads all the replies afterwards. Save as `pipeline.py`:

```python
import time
from resp import Redis

r = Redis()
commands = [("SET", f"bench:{i}", i) for i in range(10_000)]

start = time.perf_counter()
for command in commands:
    r.call(*command)                     # wait for each reply
one_by_one = time.perf_counter() - start

start = time.perf_counter()
for i in range(0, len(commands), 1000):
    r.pipeline(commands[i:i + 1000])     # 1,000 per round trip
batched = time.perf_counter() - start

print(f"one by one: {one_by_one:.2f} s")
print(f"pipelined:  {batched:.2f} s")
r.pipeline([("DEL", *[c[1] for c in commands])])
r.close()
```

```text
one by one: 15.57 s
pipelined:  0.08 s
```

That run went through Docker Desktop's port forwarding, where a round trip was about 1.5 ms, so 10,000 of them took 15 seconds. On a faster path the gap is smaller, but the reason is the same: you were paying for waiting, not for work. Send batches of a reasonable size, because the server holds the replies in memory until you read them. A pipeline is **not** atomic: other clients' commands can run between yours.

### Transactions

`MULTI` starts collecting commands and `EXEC` [runs them together](https://redis.io/docs/latest/develop/using-commands/transactions/), with no other client in between.

```text
> SET name Kettle
OK
> SET stock 3
OK
> MULTI
OK
> INCR name
QUEUED
> DECR stock
QUEUED
> EXEC
1) (error) ERR value is not an integer or out of range
2) (integer) 2
```

Read the last two lines carefully. The first command failed, and the second **still ran**. A Redis transaction has no rollback: it is not the all-or-nothing [transaction of a database](https://sanoy24.github.io/system-design-academy-site/transactions/index.md). To act only if a key has not changed since you read it, add `WATCH`, shown in [the key-value chapter](https://sanoy24.github.io/system-design-academy-site/key-value-document/index.md).

### Scripts

A short program in Lua can be [sent to the server and run there](https://redis.io/docs/latest/develop/programmability/eval-intro/). It can read, decide and write, and nothing else runs meanwhile. This one counts requests and starts a 60 second window on the first:

```text
> EVAL "local n = redis.call('INCR', KEYS[1]) if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end return n" 1 rate:ip:9 60
(integer) 1
> TTL rate:ip:9
(integer) 59
```

`1` says that one key follows; it becomes `KEYS[1]`, and `60` becomes `ARGV[1]`. Done as two separate commands, a client that crashed between them would leave a counter that never expires. The cost is the usual one: while a script runs, everybody waits, so keep scripts short. A script that errors part way does not undo its earlier writes either.

## Memory and eviction

By default a 64-bit Redis has [**no memory limit**](https://redis.io/docs/latest/develop/reference/eviction/). Set `maxmemory`, leaving room for the rest of the machine. When a write would go beyond it, the **maxmemory policy** decides:

| Policy | What is evicted |
|---|---|
| `noeviction` (default) | Nothing; writes that need memory fail |
| `allkeys-lru`, `allkeys-lfu` | Any key, by recency or frequency |
| `volatile-lru`, `volatile-lfu` | Only keys with a TTL |
| `volatile-ttl` | Keys with a TTL, shortest remaining first |
| `allkeys-random`, `volatile-random` | Random keys |

The `volatile` policies behave like `noeviction` if no key has a TTL. There are also `lrm` variants, newer in Redis 8, ordered by last modification. LRU and LFU are [approximated by sampling](https://sanoy24.github.io/system-design-academy-site/eviction/index.md). Save as `memory.py`, again for the practice server only:

```python
from resp import Redis

r = Redis()
r.call("FLUSHDB")

def info(section, name):
    text = r.call("INFO", section).decode()
    return int(text.split(name + ":")[1].split()[0])

r.call("CONFIG", "SET", "maxmemory-policy", "noeviction")
limit = info("memory", "used_memory") + 5_000_000
r.call("CONFIG", "SET", "maxmemory", limit)
value = "x" * 10_000

written = 0
try:
    while True:
        r.call("SET", f"item:{written}", value)
        written += 1
except RuntimeError as error:
    print(f"noeviction: {written} writes, then: {error}")
print("reading still works:", len(r.call("GET", "item:0")), "bytes")

r.call("CONFIG", "SET", "maxmemory-policy", "allkeys-lru")
before = info("stats", "evicted_keys")
for i in range(1000):
    r.call("SET", f"new:{i}", value)
print(f"allkeys-lru: 1000 more writes accepted, "
      f"{info('stats', 'evicted_keys') - before} keys evicted, "
      f"{r.call('DBSIZE')} keys held")

r.call("CONFIG", "SET", "maxmemory", 0)
r.call("CONFIG", "SET", "maxmemory-policy", "noeviction")
r.call("FLUSHDB")
r.close()
```

```text
noeviction: 487 writes, then: OOM command not allowed when used memory > 'maxmemory'.
reading still works: 10000 bytes
allkeys-lru: 1000 more writes accepted, 1000 keys evicted, 487 keys held
```

The exact counts vary with the version and platform. With `noeviction`, the application starts getting errors. With `allkeys-lru`, writes succeed and older keys quietly vanish.

For a **cache**, use an `allkeys` policy. For data you must not lose, use `noeviction` and alert well before the limit. Mixing the two in one server is risky; run two.

## Persistence: what survives

Data is in memory. **Persistence** writes it to disk so that a restart can bring it back. There are [two mechanisms](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/).

### RDB snapshots

An **RDB** file is a compact picture of all the data at one moment. It is written when you run `BGSAVE`, and automatically at **save points**: by default after 3600 seconds if at least 1 key changed, after 300 seconds if 100 changed, or after 60 seconds if 10,000 changed. Everything written after the last snapshot is lost in a crash.

To take the snapshot without stopping work, Redis **forks**: the operating system creates a child process that sees the same memory. The child writes the file while the parent goes on serving. Memory pages are shared until one side changes them; then that page is copied. This is **copy-on-write**. It has two costs:

- The fork itself pauses the main thread, longer for a bigger dataset. Redis's measurements show about [9 to 13 ms per GB](https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/latency/) on physical machines and a good virtual machine, and far more on some virtualisation.
- While the child runs, every page the parent changes exists twice. Under heavy writes, plan for much more memory than the data alone.

### AOF

The **append-only file** (AOF) records every command that changes data. On restart Redis replays it. It is off by default. Redis rewrites it in the background from time to time, so it does not grow for ever.

Writing to a file is not the same as reaching the disk: the operating system holds it in memory for a while, until [`fsync`](https://sanoy24.github.io/system-design-academy-site/inside-a-server/index.md) forces it out. The `appendfsync` setting chooses when:

| appendfsync | fsync happens | Lost if the machine loses power |
|---|---|---|
| `always` | Before replying | Essentially nothing confirmed |
| `everysec` (default) | About once a second | About a second of writes |
| `no` | When the system chooses | Much more, often tens of seconds |

`always` is much slower. With `everysec`, a slow disk can delay the write itself for up to two seconds, so read "one second" as typical, not as a promise. These guarantees also depend on the disk honouring `fsync`.

### Test it by killing it

The program below starts a throwaway server for each case, writes 1,000 orders, waits for every `OK`, then stops the server and counts what returns. `docker kill` ends the process at once; `docker stop` asks it to shut down. Save as `crash.py`:

```python
import os
import subprocess
import time
from resp import Redis

PORT = int(os.environ.get("CRASH_PORT", "6390"))
NAME = os.environ.get("CRASH_NAME", "redis-crash")

def docker(*args):
    subprocess.run(["docker", *args], check=True,
                   stdout=subprocess.DEVNULL)

def connect():
    """Waits until the server answers, loading included."""
    for _ in range(100):
        try:
            r = Redis(PORT)
            r.call("PING")
            return r
        except (OSError, RuntimeError):
            time.sleep(0.2)
    raise SystemExit("Redis did not start")

def write(r, first, last):
    for i in range(first, last):
        r.call("SET", f"order:{i}", "paid")     # each one gets OK

def trial(label, options, stop, snapshot=False):
    docker("run", "-d", "--name", NAME, "-p", f"127.0.0.1:{PORT}:6379",
           "redis:8", "redis-server", *options)
    try:
        r = connect()
        write(r, 0, 500)
        if snapshot:
            r.call("BGSAVE")
            while b"rdb_bgsave_in_progress:1" in r.call(
                    "INFO", "persistence"):
                time.sleep(0.05)
        write(r, 500, 1000)
        r.close()
        docker(stop, NAME)
        docker("start", NAME)
        r = connect()
        print(f"{label:<34}{r.call('DBSIZE'):>5} of 1000")
        r.close()
    finally:
        docker("rm", "-f", "-v", NAME)

trial("defaults, killed", [], "kill")
trial("defaults, snapshot at 500, killed", [], "kill", snapshot=True)
trial("defaults, stopped cleanly", [], "stop")
trial("AOF everysec, killed", ["--appendonly", "yes"], "kill")
trial("no persistence, stopped cleanly", ["--save", ""], "stop")
```

```text
defaults, killed                      0 of 1000
defaults, snapshot at 500, killed   500 of 1000
defaults, stopped cleanly          1000 of 1000
AOF everysec, killed               1000 of 1000
no persistence, stopped cleanly       0 of 1000
```

Every one of these 1,000 writes had been confirmed with `OK`.

1. **Defaults, killed: everything is lost.** No save point had been reached.
2. **With a snapshot halfway**, exactly the first 500 return.
3. **A clean stop** saves first, because save points are configured ([`SHUTDOWN`](https://redis.io/docs/latest/commands/shutdown/), also used on a normal termination signal). Testing only with clean restarts hides the risk.
4. **AOF survives the kill.** The commands had already been handed to the operating system, which was still running.
5. **No persistence** starts empty, which is fine for a pure cache that can be refilled, if the [origin can bear it](https://sanoy24.github.io/system-design-academy-site/caching-basics/index.md).

Be careful about what line 4 proves. Killing a process does **not** test `fsync`. Only a crash of the machine or a power cut loses what sits in the operating system's memory, and this program cannot imitate that.

Many setups use both RDB, for backups and fast restarts, and AOF, to lose less. Neither protects against a lost disk or a mistaken `FLUSHALL` copied to replicas. Keep backups elsewhere.

## More than one server

This is an outline; [database replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md) and [partitioning](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md) hold the ideas.

- **Replication.** Replicas copy a primary and can serve reads. It is [**asynchronous**](https://redis.io/docs/latest/operate/oss_and_stack/management/replication/) by default, so a replica can be behind, and a write confirmed by the primary can be lost in a failover. `WAIT` makes a client wait for replicas to acknowledge; it narrows the window and does not make Redis strongly consistent.
- **Sentinel** processes watch a primary and [promote a replica](https://redis.io/docs/latest/operate/oss_and_stack/management/sentinel/) if it fails. Run at least three, on machines that fail independently.
- **Redis Cluster** [splits keys over several primaries](https://redis.io/docs/latest/operate/oss_and_stack/management/scaling/) using 16,384 **hash slots**: each key hashes to a slot, and each node owns some slots. This is not the hash ring of [consistent hashing](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md), though it also moves only part of the data when nodes change. A command, transaction or script with several keys needs them all in one slot. A **hash tag** arranges that: in `user:{123}:cart`, only `123` is hashed. Cluster does not promise strong consistency either.

## Securing it

Redis is [designed for trusted clients on trusted networks](https://redis.io/docs/latest/operate/oss_and_stack/management/security/). Never expose it to the internet. Someone who can send it commands can read, change or erase everything.

- Listen only on private addresses, and use a firewall.
- Require authentication, and use **ACL** users that may run only the commands and touch only the keys they need.
- Use TLS where the network is not trusted; without it, passwords and data travel in clear.
- Do not rely on defaults. Redis has a protected mode, but in the `redis:8` image used here, `CONFIG GET protected-mode` returns `no`. That is why the command above publishes the port only on `127.0.0.1`.

## Licence and Valkey

Since version 8, Redis Open Source is [offered under a choice of three licences](https://redis.io/legal/licenses/): RSALv2, SSPLv1 or AGPLv3, of which AGPLv3 is an open source licence. In 2024, after an earlier licence change, the Linux Foundation announced [**Valkey**](https://www.linuxfoundation.org/press/linux-foundation-launches-open-source-valkey-community), a fork continuing from Redis 7.2.4 under the BSD licence. The two share their basics and have since developed separately, so check the documentation of the one you run.

## Beside the database, not instead of it

[Choosing a database](https://sanoy24.github.io/system-design-academy-site/choosing-a-database/index.md) said Redis usually sits beside a relational database. You can now say why. All data must fit in memory. There are no joins and no ad-hoc queries: you find things by key. A transaction does not roll back. And a confirmed write may be lost, depending on settings you have just tested.

So the common arrangement is: the database holds the truth, and Redis holds copies, sessions, counters, rankings and short-lived state, where speed matters and loss is bearable or repairable. It can be run as a primary store, with AOF, replicas and care, but choose that on purpose.

## Worked example: sizing a session store

2,000,000 users are signed in at peak. A session is about 1 KB and lasts 30 minutes of inactivity. There are 20,000 requests per second, each reading the session once.

**Memory.** 2,000,000 × 1 KB ≈ 2 GB of values. Keys and internal structures add to it: measure with `MEMORY USAGE session:1` on a real example. Suppose that gives 1.3 KB per session, about 2.6 GB. A snapshot under write load may need much more for copied pages, so an 8 GB machine with `maxmemory` around 4 GB leaves a sensible margin.

**Load.** Each request reads the session and renews its TTL (`GETEX session:abc EX 1800` does both). That is 20,000 small commands per second. Check with a load test on your own hardware that one server carries it with room to spare.

**Policy.** `noeviction` and an alert, or `volatile-lru` if signing out the idlest users is better than failing new sign-ins. Decide which, do not find out.

**Failure.** With a replica and Sentinel, a failed primary is replaced, and the last moment of sign-ins may be lost: those users sign in again. That is acceptable for sessions. It would not be for payments, which belong in the database.

## Trade-offs

| Choice | Gain | Cost |
|---|---|---|
| One command thread | Atomic commands, simple behaviour | One slow command delays all |
| Data in memory | Very fast | Size limit and cost; loss on crash |
| RDB only | Compact, fast restarts | Lose minutes |
| AOF `everysec` | Lose about a second | Bigger files, more disk work |
| AOF `always` | Lose almost nothing | Much slower writes |
| Cluster | More memory and throughput | Multi-key limits, more to run |

## In real systems

**Stack Overflow** described in 2019 [how it caches](https://nickcraver.com/blog/2019/08/06/stack-overflow-how-we-do-app-caching/): a copy in each web server's memory first, then Redis, shared by all of them. To remove a value early, a server publishes a message on a Redis channel that every server listens to, and each drops its local copy. The same post tells of a small coding mistake that stopped most keys from being kept locally, so that every read went to Redis over the network.

**OpenAI** used Redis Cluster to hold user information, so as not to ask its database on every request. In March 2023 some ChatGPT users [saw the titles of other people's conversations](https://openai.com/index/march-20-chatgpt-outage/). The cause was in a client library, not in the server. A request could be cancelled after it was sent and before its reply was read. The connection went back to the pool with that reply still waiting in it, and the next, unrelated request read it as its own.

You can see how in `resp.py`. RESP replies carry no request number: the client trusts that the next reply belongs to the oldest unanswered command. So a connection with an unread reply must be closed, never reused. One of OpenAI's fixes is worth copying too: check that the data returned by the cache belongs to the user who asked.

## Common mistakes

**`KEYS` in production.** Use `SCAN`, or keep an index set of the keys you will need.

**No `maxmemory`, or the default policy on a cache.** The first grows until the system kills it; the second turns a full cache into write errors.

**Assuming `OK` means saved.** It means applied in memory.

**Plain `SET` on a key with a TTL.** The expiry is gone.

**Treating `MULTI` as a database transaction.** Errors do not roll back.

**One huge key.** It blocks, and in a cluster it cannot be split.

**A new connection per command.** Reuse connections, and pipeline.

**Exposed to the internet without a password.**

## Exercises

### 1. Pick the structure

Which type for each: (a) the ten latest searches of a user; (b) unique visitors per day, where 1% error is fine; (c) a game leaderboard; (d) whether an email address has already been sent a code; (e) work that must not be lost if a worker dies?

<details><summary>Solution</summary>

- (a) A **list**, with `LPUSH` then `LTRIM 0 9`.
- (b) A **HyperLogLog** per day.
- (c) A **sorted set**.
- (d) A **string** per address with a TTL, set with `NX`, so that the check and the write are one step. A set would not let each entry expire by itself.
- (e) A **stream** with a consumer group, so unacknowledged entries can be claimed again. Remember that persistence settings still apply.

</details>

### 2. Count the round trips

A page needs 40 keys, the round trip is 1 ms, and each command takes 2 µs to run. Compare one-by-one, pipelined and `MGET`.

<details><summary>Solution</summary>

One by one: 40 × (1 ms + 0.002 ms) ≈ **40 ms**. Pipelined: one round trip plus 40 × 2 µs ≈ **1.1 ms**. `MGET` with 40 keys: also one round trip, and atomic. In a cluster, `MGET` needs all the keys in one slot.

</details>

### 3. Change the crash test

Predict, then add to `crash.py`: a server with `--appendonly yes --appendfsync no`, killed.

<details><summary>Solution</summary>

```python
trial("AOF no fsync, killed",
      ["--appendonly", "yes", "--appendfsync", "no"], "kill")
```

You should get **1000 of 1000**, the same as `everysec`: the data had reached the operating system, and only the process died. The settings differ only when the machine itself fails.

</details>

### 4. Find the flaw

A limiter runs `INCR rate:user` and then, if the result is 1, `EXPIRE rate:user 60` as separate commands. What can go wrong?

<details><summary>Solution</summary>

If the client crashes, or the connection fails, between the two, the key has no expiry. The count rises for ever and the user is blocked permanently. Do both atomically with a script, as shown above, or with `MULTI` using `SET rate:user 0 NX EX 60` followed by `INCR`.

</details>

## Check your understanding

```quiz
? A `SMEMBERS` on a set with five million members runs. What do other clients experience?
% Scenario
- Nothing, because reads run in parallel on other threads :: Commands run one at a time on the main thread. I/O threads only move bytes.
+ Their commands wait until it finishes :: Right. One command runs at a time, so a long one delays all of them.
- Only clients using the same set wait :: There are no per-key locks to limit the delay.
- An error saying the server is busy, returned at once :: They are queued. Nothing answers them meanwhile.
@ single thread

? Why is `INCR` safe when a hundred clients call it on one key?
- Each client locks the key before changing it :: The client takes no lock.
- Redis merges concurrent increments later :: Nothing is merged. Each runs in turn.
+ Each command runs completely before the next begins :: Yes. The read and the write inside it cannot be interrupted.
- The protocol numbers the requests :: Numbering would not stop two updates overlapping.
@ atomic commands

? Inside `MULTI`, the second of three commands fails when `EXEC` runs. What happens?
+ The other two still take effect :: Right. There is no rollback for errors during execution.
- All three are undone, as in a database transaction :: Redis does not undo commands already run.
- The third is skipped and the first is kept :: Execution continues after the error.
- The whole block is retried automatically :: Nothing is retried.
@ transactions

? A cache server has `maxmemory` set and the default policy. It fills up. What happens?
% Debugging
- The least recently used keys are removed :: That needs an LRU policy to be chosen.
- Keys with the shortest TTL go first :: That is `volatile-ttl`.
- The server restarts to free memory :: It keeps running.
+ Writes that need memory start to fail :: Yes. The default is `noeviction`.
@ maxmemory policy

? Redis runs with its default settings. It accepts 50 writes in ten seconds and the process is killed. What returns on restart?
% Scenario
! Which save points had been reached?
+ Only what was in the last snapshot, so perhaps none of the 50 :: Right. No save point was reached and AOF is off by default.
- All 50, since each received `OK` :: `OK` means applied in memory.
- All but the last second of writes :: That describes AOF with `everysec`, which is off by default.
- All 50, replayed from the append-only file :: There is no append-only file unless you turn it on.
@ persistence

? With AOF and `appendfsync everysec`, you kill the Redis process and lose nothing. What has this test shown?
- That no write can be lost on a power cut :: A power cut also loses the operating system's memory.
+ Only that writes had reached the operating system :: Yes. A machine failure can still lose what had not been synced to disk.
- That every write was fsynced before its reply :: That is `always`.
- That the snapshot was up to date :: The recovery came from the append-only file.
@ fsync

? A pipeline of 1,000 commands is sent. Which statement is true?
- No other client's command can run between them :: That is what a transaction or script gives.
- The commands run at the same time on several threads :: They run one after another on one thread.
+ It saves round trips but is not atomic :: Right. Others' commands may be interleaved.
- It is faster because Redis skips the replies :: There is still one reply per command.
@ pipelining

? Which structure fits "show a player's rank among millions, updated often"?
- A list ordered by the application :: Finding a position or moving an entry is O(n).
- A hash of player to score :: It can fetch one score but cannot rank without reading everything.
- A HyperLogLog :: It only estimates how many distinct items there are.
+ A sorted set :: Yes. Score updates and rank lookups are both O(log n).
@ data structures

? A command in Redis Cluster uses keys `cart:{42}` and `user:{42}` and works, while `cart:42` and `user:42` fails. Why?
+ The tag makes only `42` be hashed, so both keys share a slot :: Right. Multi-key commands need one slot.
- Braces turn off sharding for those keys :: The keys are still placed by hash.
- Keys without braces are stored on replicas only :: Braces have nothing to do with replicas.
- The braces make the two keys one value :: They remain two separate keys.
@ cluster

? A team wants Redis to be the only store for customer orders. What would you ask, and what would you advise?
% Design challenge
! What can be lost, and what queries are needed?
= Ask how much loss is acceptable (usually none for orders), how the data will be queried (reports and joins do not fit key lookup), and whether it fits in memory. By default Redis confirms a write before it is safely on disk. Replication is asynchronous, so a failover can lose confirmed writes. Transactions do not roll back. Advise keeping orders in a **relational database** and using Redis beside it for copies and short-lived state.
@ choosing Redis
```

## Summary

- Clients speak **RESP** over TCP. One main thread runs commands one at a time: each is atomic, and a slow one delays everyone.
- Choose the **type** for the work: string, hash, list, set, sorted set, stream, HyperLogLog, bitmap. Know the cost of each command.
- **Pipelining** saves round trips. `MULTI` and scripts isolate, without rollback.
- Set **`maxmemory`** and a **policy** on purpose.
- **RDB** loses everything since the last snapshot; **AOF** `everysec` about a second on power loss. A killed process is not a dead machine.
- Replication is asynchronous. Keep the truth in a database unless you have decided otherwise.

You have a fast shared place for copies. But who puts the copy there, the application or the cache? And what happens on a write: change the database first, the cache first, or both at once? Each answer fails differently. That is [caching patterns](https://sanoy24.github.io/system-design-academy-site/caching-patterns/index.md), next.

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can explain what RESP sends for a command and write a minimal client
I can say why a slow command delays all clients and use SCAN instead of KEYS
I can choose a data type for a task and state the cost of its commands
I can say what pipelining, MULTI and Lua scripts each guarantee
I can configure maxmemory and pick an eviction policy
I can say what each persistence setting can lose, and what a kill test does not show
I can outline replication, Sentinel and Cluster
I can list the steps to secure a server
I ran the programs and can explain their output
```
