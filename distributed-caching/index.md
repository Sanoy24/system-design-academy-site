# Distributed Caching and Its Failure Modes

> Stop a cache stampede with single flight, locks and early refresh. Handle penetration, avalanches, hot keys and the loss of a cache server.

Source: https://sanoy24.github.io/system-design-academy-site/distributed-caching/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> A cache is most dangerous when it misses. Make sure that a thousand misses do not become a thousand queries.

At nine in the evening a television programme mentions a shop's kettle. Thousands of people open the same page. The page is cached, so this should be easy. At that moment the cached entry expires. Every one of those requests misses, and every one of them asks the database the same question. The database slows. Slow queries mean the entry is not refilled, so still more requests miss.

Nothing was broken and the cache had a 99% hit ratio a second earlier. A cache does not only fail by going down. It can fail by being empty at the wrong moment, by being asked for things that do not exist, or by holding one key that everyone wants.

This chapter is about caches shared by many machines, and about those failures.

## What you will learn

By the end of this chapter you should be able to:

- Choose between an in-process cache and a shared remote one, and say how keys are spread over several cache servers.
- Work out what the database receives when a cache server is lost.
- Explain a **stampede** and stop it with single flight, locks, early refresh and stale values.
- Explain **cache penetration**, and use negative caching and **Bloom filters**, including their mathematics.
- Recognise avalanches, hot keys, big values and cold starts.
- Size a cache cluster.

You need [invalidation and consistency](https://sanoy24.github.io/system-design-academy-site/invalidation-consistency/index.md) and [consistent hashing](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md). A **miss** is a request the cache cannot answer, and the **hit ratio** is the share it can.

## Start with a single till

A shop assistant keeps the most asked-about prices in their head. With ten assistants, each learns separately, and a price change must reach all ten. So the shop puts one board on the wall that all of them read. Now there is one thing to update, but each look means a walk across the floor, and if the board falls down, ten people run to the office at once.

The comparison also shows the stampede. Wipe one line off the board at the busiest moment, and every assistant who needs it walks to the office for it, each unaware that nine others are doing the same.

## One cache per program, or one for all

An **in-process cache** lives in the memory of your program. A **remote** or **shared cache**, such as [Redis](https://sanoy24.github.io/system-design-academy-site/redis/index.md) or memcached, is a separate server that all copies of your program use over the network.

| | In-process | Shared |
|---|---|---|
| Read time | Under a microsecond or so | A network round trip |
| With 20 app servers | 20 separate copies | One copy |
| After a restart of the app | Empty | Still full |
| Invalidation | Must reach every server | One delete |

The in-process cache's hit ratio also suffers as you add servers, because each sees only part of the traffic and must warm up alone. Many systems use both: a tiny in-process cache with a short TTL in front of the shared one, for the few hottest keys.

A **distributed cache** is a shared cache spread over several servers, because the data or the traffic is too much for one.

## Spreading keys over servers

Each key has one home. Something must decide which. There are three places to put that decision.

```mermaid
flowchart TB
  A["Client-side<br/>the app picks the node"] --> N[("Cache nodes")]
  B["Proxy<br/>app talks to a proxy,<br/>the proxy picks"] --> N
  C["Cluster<br/>nodes know who owns<br/>what and redirect"] --> N
```

1. **Client-side sharding.** A library in your program hashes the key, usually with [consistent hashing](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md), and connects to that node. There is no extra hop. Every program needs the same node list and the same method, in every language you use.
2. **A proxy.** Programs talk to a proxy that forwards to the right node. Clients stay simple and connections to the cache nodes are pooled, at the price of a hop and another thing to run. Facebook's [mcrouter](https://github.com/facebook/mcrouter) does this for memcached, and [Envoy can proxy Redis](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/other_protocols/redis).
3. **A cluster.** The servers divide the keys among themselves. [Redis Cluster](https://redis.io/docs/latest/operate/oss_and_stack/reference/cluster-spec/) splits keys into 16,384 **hash slots**, and a node asked for a key it does not own answers with a `MOVED` redirection. A cluster-aware client remembers the map.

### Replicas, and losing a node

A cache node can have a **replica**, a second server that copies it and can take over. Redis replication is asynchronous, so a failover [can lose recent writes](https://redis.io/docs/latest/operate/oss_and_stack/reference/cluster-spec/), which for a cache mostly means a few misses, or an old value where an invalidation was lost.

Without a replica, a lost node takes its keys with it, and the database feels it. Example numbers: 200,000 reads per second, a 95% hit ratio, 4 nodes with keys spread evenly.

- Normally the database sees 200,000 × 0.05 = **10,000** queries per second.
- One node dies. A quarter of the reads, 50,000, now miss. The other three quarters miss as before: 150,000 × 0.05 = 7,500.
- The database sees **57,500**, almost six times normal.

That lasts until the keys are loaded somewhere else. Consistent hashing keeps the other nodes' keys in place, which is why only a quarter are affected. The options are replicas, spare nodes that temporarily take over for dead ones (Facebook calls theirs [Gutter](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf)), and a limit on database fallbacks as in [caching patterns](https://sanoy24.github.io/system-design-academy-site/caching-patterns/index.md).

## Stampedes

A **cache stampede**, also called a **thundering herd** or **dog-pile**, is many requests missing on the same key at once and all doing the same work to refill it.

The size is easy to estimate. If a key is asked for 1,000 times a second and rebuilding it takes 200 ms, then 1,000 × 0.2 = **200** requests arrive before the first rebuild finishes. All 200 query the database. If that makes the query take 2 seconds, 2,000 pile up.

It happens when a popular entry expires, is deleted by a write, or is lost with its node.

### Single flight

**Single flight**, or **request coalescing**, lets one request do the work while the others wait for its result. Inside one program it is a small table: key to "the load in progress". The Go project has a package for it, [`singleflight`](https://pkg.go.dev/golang.org/x/sync/singleflight).

With 20 app servers, each runs its own single flight, so up to 20 loads happen. That is often good enough: 20 queries, not 20,000.

### A lock across servers

To get down to one, the programs need a shared lock, and the cache can hold it:

```text
SET lock:price:42 <random token> NX PX 2000
```

`NX` means set only if the key does not exist, and `PX 2000` makes it vanish after 2,000 ms. The winner loads. The others wait a little and read the cache again. To release, the winner deletes the lock **only if it still holds its own token**, with a script, as the [Redis documentation](https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/) shows.

Its limits:

- If the load takes longer than the expiry, the lock vanishes and a second loader starts.
- If the holder dies, everyone waits until the expiry.
- A failover to a replica can lose the lock, so two holders are possible.

For a cache refill, the worst case of all three is an extra query or a delay, so this is acceptable. A lock that protects money needs more, a subject for [coordination and locks](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md). Waiting requests also need a deadline, and their polling is extra load on the cache.

Facebook's memcached handles this in the server: with [leases](https://sanoy24.github.io/system-design-academy-site/invalidation-consistency/index.md#leases), it hands out a refill token for a key [at most once every 10 seconds](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf) by default, and tells the other readers to wait briefly. They reported that for a set of herd-prone keys, the peak database query rate fell from 17,000 to 1,300 per second.

### Serve stale

Do the waiting requests need the *new* value? Often the old one will do for another second. Keep the entry longer than it is fresh: a **soft TTL** after which it should be refreshed, and a longer **hard TTL** after which it is gone. After the soft TTL, one request refreshes while everyone else gets the old value at once. No one queues.

This only works if the data may be a little old, and after an invalidation that *deletes* the entry there is nothing stale left to serve.

### Refresh before it expires

[Refresh-ahead](https://sanoy24.github.io/system-design-academy-site/caching-patterns/index.md#two-more-write-around-and-refresh-ahead) reloads popular entries early. **Probabilistic early expiration** does it without any coordination: each request that hits may decide to recompute, with a chance that rises as the expiry nears. The **XFetch** algorithm from [Vattani, Chierichetti and Lowenstein](https://cseweb.ucsd.edu/~avattani/papers/cache_stampede.pdf) stores how long the value took to compute, `delta`, and recomputes when:

```text
now - delta * beta * ln(rand()) >= expiry
```

`rand()` is a random number between 0 and 1, so `ln` of it is negative and the left side is a time somewhat **after** now. Each request pretends to be a little in the future. A slow value (large `delta`) is refreshed earlier. `beta` is 1 unless you want to lean earlier or later. You will measure it below.

## Jitter and avalanches

A **cache avalanche** is a large share of the cache disappearing at about the same time, so that the database receives the misses of thousands of keys together. The usual causes are entries written together with the same TTL, or a cache node restarting.

For the first cause the cure is **jitter**: add a random amount to each TTL. You met it in [expiration](https://sanoy24.github.io/system-design-academy-site/eviction/index.md). For the second it is replicas and limits on the fallback. A stampede is many requests for one key; an avalanche is many keys at once. They need different cures, and single flight does nothing for the second.

## Cache penetration

**Cache penetration** is requests for things that **do not exist**. Nothing is found in the cache, the database finds nothing either, nothing is stored, and the next identical request goes through again. It happens with deleted items that are still linked, and with attackers who request random identifiers on purpose.

First, validate. An identifier with the wrong shape should be refused before any lookup.

### Negative caching

Store the fact that the thing is absent: a special "not found" value with a **short** TTL. [DNS](https://sanoy24.github.io/system-design-academy-site/dns/index.md) does the same. Two cautions: when the item is created, delete the negative entry, or it stays "missing"; and it only helps when the **same** missing key returns. An attacker who invents a new key each time gets no benefit, and fills your cache with useless entries that push out good ones.

## Bloom filters

What you want is a way to ask "could this key exist?" without storing all the keys. A **Bloom filter** answers either **"definitely not"** or **"possibly"**. It never says "no" for something that was added. It sometimes says "possibly" for something that was not: a **false positive**.

### How it works

It is an array of `m` bits, all 0 at first, and `k` hash functions, each turning a key into a position in the array.

- **Add** a key: set the bits at its `k` positions to 1.
- **Test** a key: look at its `k` positions. If any is 0, the key was never added. If all are 1, it was *probably* added.

Take `m` = 16 and `k` = 3. Adding `ann` sets bits 2, 7 and 11. Adding `ben` sets 4, 7 and 14. Now test `cat`, whose positions are 1, 7 and 14: bit 1 is 0, so `cat` is definitely absent. Test `dan`, at 2, 4 and 14: all are 1, set by `ann` and `ben`, so the filter says "possibly" about a key it never saw. (The positions are invented for the example.)

### The false positive rate

After adding `n` keys, `k × n` positions have been set, with repeats. One particular bit is missed by one of them with probability `1 − 1/m`, so it is still 0 at the end with probability `(1 − 1/m)^(kn)`, close to `e^(−kn/m)`. A false positive needs all `k` tested bits to be 1:

**p ≈ (1 − e^(−kn/m))^k**

For given `m` and `n`, the best number of hash functions is **k = (m/n) × ln 2**. Too few and each test checks too little; too many and the array fills. Solving for the size needed for a target `p`:

**m = −n × ln p / (ln 2)²**

This treats the positions as independent, a close approximation. The derivation is in [Broder and Mitzenmacher's survey](https://www.eecs.harvard.edu/~michaelm/postscripts/im2005b.pdf).

| Target false positives | Bits per key | Hash functions |
|---|---|---|
| 1% | 9.6 | 7 |
| 0.1% | 14.4 | 10 |
| 0.01% | 19.2 | 14 |

These match the figures in the [Redis documentation](https://redis.io/docs/latest/develop/data-types/probabilistic/bloom-filter/). Note what is not in the table: the size of the keys. One million keys at 1% need about 9.59 million bits, about **1.2 MB**, whether the keys are 8 bytes or 800.

### No deletes, and no growing

You cannot remove a key by setting its bits to 0, because other keys share them, and they would then be reported absent. That would break the one promise the filter makes. The choices:

- Rebuild the filter from the database now and then.
- A **counting Bloom filter** keeps a small counter in place of each bit, at several times the memory.
- A **cuckoo filter**, a different structure, [supports deletion](https://redis.io/docs/latest/develop/data-types/probabilistic/cuckoo-filter/).

And a filter sized for `n` keys degrades fast beyond it, as the program below shows.

For penetration: put every existing identifier in the filter, check it first, and add new identifiers when they are created, **before** anyone can ask for them. A forgotten add means a real item is reported as missing, which is far worse than a wasted query. A deleted item stays in the filter and only costs a query.

The same idea is used inside [LSM storage engines](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md), where a filter for each file lets a read skip files that cannot hold the key. Redis includes Bloom filters, with `BF.ADD` and `BF.EXISTS`.

## Hot keys and big values

A **hot key** gets a large share of all requests. Sharding does not help: one key lives on one node, and adding nodes moves other keys away but not that one. Ways out:

- **Cache it in the application** for a second or two. With single flight in each, 20 servers then ask the shared cache about 20 times a second or less, however much traffic arrives.
- **Keep several copies** under different names, `price:42#1` to `price:42#8`, on different nodes. A read picks one at random. A write must delete all of them.
- **Read from replicas**, accepting that they lag.

To find hot keys, count at the client or use the server's tools. `redis-cli --hotkeys` [works only with an LFU eviction policy](https://redis.io/docs/latest/develop/tools/cli/), and Redis 8.6 added a [`HOTKEYS` command](https://redis.io/docs/latest/commands/hotkeys-start/) for tracking them.

A **big value** costs network time on every read and can delay other clients: Redis runs commands one at a time, so one large transfer or deletion holds up the rest. A 1 MB value read 1,000 times a second is 1 GB per second, which alone fills an 8 gigabit per second link. Split it into parts that are read separately, compress it, or keep only what is used. For deleting a large key, [`UNLINK`](https://redis.io/docs/latest/commands/unlink/) frees the memory in another thread. `redis-cli --bigkeys` and `--memkeys` find large ones.

## Cold start and warming

A **cold** cache is empty or nearly so: after a restart, a new deployment, or a new region. A **warm** cache holds the working set, the keys in current use. Sending full traffic to a cold cache is the same as having no cache.

- Bring traffic over gradually.
- **Warm** it first, by loading the keys you know are popular from yesterday's logs, at a limited rate, with jittered TTLs.
- Fill the new cache from a warm one. Facebook's [cold cluster warm-up](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf) does this, and needs extra care so that it does not copy stale values.
- Persistence or replicas let a restarted node come back with its data, which may be old.

## Build it

`stampede.py` needs `resp.py` from [caching patterns](https://sanoy24.github.io/system-design-academy-site/caching-patterns/index.md#a-very-small-redis-client) and a Redis server. Skip this if it is still running:

```bash
docker run --rm -d --name cache-redis -p 127.0.0.1:6379:6379 redis:8
```

### Four ways through a stampede

100 requests, standing for four app servers with 25 each, all miss on one key. The "database" takes 200 ms. Save as `stampede.py`:

```python
import threading
import time
import uuid
from concurrent.futures import Future

from resp import Redis

KEY, FRESH, LOCK = "st:price", "st:fresh", "st:lock"
REQUESTS, SERVERS = 100, 4
RELEASE = """
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
"""
queries, guard = 0, threading.Lock()

def load():                              # the slow database query
    global queries
    with guard:
        queries += 1
    time.sleep(0.2)
    return b"new"

class SingleFlight:
    def __init__(self):
        self.lock, self.calls = threading.Lock(), {}

    def do(self, key, work):
        with self.lock:
            call = self.calls.get(key)
            leader = call is None
            if leader:
                call = self.calls[key] = Future()
        if leader:
            try:
                call.set_result(work())
            except BaseException as error:
                call.set_exception(error)
            finally:
                with self.lock:
                    del self.calls[key]
        return call.result()

def fill(cache):
    value = load()
    cache("SET", KEY, value, "EX", 60)
    return value

def locked_fill(cache):
    token = uuid.uuid4().hex
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline:
        value = cache("GET", KEY)
        if value:
            return value
        if cache("SET", LOCK, token, "NX", "PX", 2000):
            try:                      # look again: just filled?
                return cache("GET", KEY) or fill(cache)
            finally:
                cache("EVAL", RELEASE, 1, LOCK, token)
        time.sleep(0.02)
    raise TimeoutError("gave up waiting")

def stale_read(cache):
    value = cache("GET", KEY)                     # old value
    token = uuid.uuid4().hex
    if not cache("SET", LOCK, token, "NX", "PX", 2000):
        return value                              # someone is on it
    try:
        fresh = fill(cache)
        cache("SET", FRESH, 1, "EX", 30)
        return fresh
    finally:
        cache("EVAL", RELEASE, 1, LOCK, token)

def run(label, strategy):
    global queries
    queries = 0
    admin = Redis(timeout=2)
    admin("DEL", KEY, FRESH, LOCK)
    if strategy == "stale":
        admin("SET", KEY, "old", "EX", 300)       # no FRESH: too old
    flights = [SingleFlight() for _ in range(SERVERS)]
    start = threading.Barrier(REQUESTS)
    results = []

    def request(number):
        cache = Redis(timeout=2)
        flight = flights[number % SERVERS]
        value = cache("GET", KEY)
        stale = strategy == "stale" and not cache("GET", FRESH)
        start.wait()              # everyone has looked, together
        began = time.perf_counter()
        if stale:
            value = stale_read(cache)
        elif not value:
            if strategy == "none":
                value = fill(cache)
            elif strategy == "single flight":
                value = flight.do(KEY, lambda: fill(cache))
            else:
                value = flight.do(KEY, lambda: locked_fill(cache))
        results.append((value, time.perf_counter() - began))
        cache.close()

    threads = [threading.Thread(target=request, args=(n,))
               for n in range(REQUESTS)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    old = sum(value == b"old" for value, _ in results)
    quick = sum(seconds < 0.1 for _, seconds in results)
    print(f"{label:<16}{queries:>8}{old:>6}{quick:>8}")
    admin("DEL", KEY, FRESH, LOCK)

print("protection       queries   old  <100ms")
run("none", "none")
run("single flight", "single flight")
run("plus a lock", "lock")
run("serve stale", "stale")
```

```text
protection       queries   old  <100ms
none                 100     0       0
single flight          4     0       0
plus a lock            1     0       0
serve stale            1    99      99
```

`<100ms` counts requests answered in under 100 ms. It depends on timing, so it may differ a little on a slow or busy machine, as may the query counts if a thread is held up for more than 200 ms.

- **No protection:** 100 identical queries.
- **Single flight:** one query for each "server", four in all.
- **Lock as well:** one. Note the second look at the cache after taking the lock: without it, a request that was slow to get the lock would load again.
- In the first three, **every request waited** for a load.
- **Serve stale:** one query, and 99 requests answered at once with the old value.

### Early expiration, simulated

A key is read once a millisecond, has a TTL of 10 seconds, and takes 200 ms to rebuild. This simulation uses a pretend clock. Save as `xfetch.py`:

```python
import math
import random

DELTA, TTL, SECONDS = 200, 10_000, 1000        # milliseconds

def simulate(beta):
    rng = random.Random(1)
    expiry, running = TTL, []          # running: finish times
    rebuilds = missed = refreshes = 0
    written, lead = 0, []              # written: last new round
    for now in range(SECONDS * 1000):         # one request per ms
        if running and running[0] == now:     # a rebuild finishes
            running.pop(0)
            if now - DELTA >= written:        # first of its round
                lead.append(expiry - now)
                refreshes += 1
                written = now
            expiry = now + TTL
        expired = now >= expiry
        missed += expired
        early = (beta > 0 and now - DELTA * beta *
                 math.log(1 - rng.random()) >= expiry)
        if expired or early:
            rebuilds += 1
            running.append(now + DELTA)
    return (rebuilds / refreshes, missed / refreshes,
            sum(lead) / len(lead))

print("beta   rebuilds   misses   fresh by (ms)")
for beta in (0, 0.5, 1, 2):
    rebuilds, misses, lead = simulate(beta)
    print(f"{beta:<6}{rebuilds:>9.1f}{misses:>9.1f}{lead:>14.0f}")
```

```text
beta   rebuilds   misses   fresh by (ms)
0         200.0    200.0          -200
0.5         7.9      0.0           319
1           2.7      0.0           963
2           1.6      0.0          2436
```

Each row is an average for one refresh of the value. `misses` counts requests that found the value expired. `fresh by` is how long before the old expiry the new value was ready; negative means after it.

- With `beta = 0`, plain expiry: **200** requests miss and all 200 rebuild. That is the stampede.
- With `beta = 1`, a refresh costs under **3** rebuilds, no request finds the value missing, and it is ready about a second early.
- A larger `beta` means fewer duplicate rebuilds, paid for by refreshing earlier, so more often.

No lock and no coordination were used. It needs steady traffic on the key: a key that is rarely read will simply expire before any request rolls an early refresh, and a rare key cannot stampede anyway.

### A Bloom filter, measured

Standard library only. It derives the `k` positions from two halves of one hash, a method that [Kirsch and Mitzenmacher](https://www.eecs.harvard.edu/~michaelm/postscripts/rsa2008.pdf) showed works as well as `k` separate hashes. Save as `bloom.py`:

```python
import hashlib
import math

class Bloom:
    def __init__(self, capacity, rate):
        self.m = math.ceil(-capacity * math.log(rate)
                           / math.log(2) ** 2)
        self.k = round(self.m / capacity * math.log(2))
        self.bits = bytearray((self.m + 7) // 8)

    def _places(self, key):
        digest = hashlib.sha256(key.encode()).digest()
        first = int.from_bytes(digest[:8], "big")
        step = int.from_bytes(digest[8:16], "big") | 1
        return [(first + i * step) % self.m for i in range(self.k)]

    def add(self, key):
        for place in self._places(key):
            self.bits[place // 8] |= 1 << (place % 8)

    def __contains__(self, key):
        return all(self.bits[p // 8] & (1 << (p % 8))
                   for p in self._places(key))

capacity, probes = 100_000, 100_000
bloom = Bloom(capacity, 0.01)
print(f"bits {bloom.m}, hashes {bloom.k}, "
      f"bytes {len(bloom.bits)}")
print("keys added   predicted   measured   missed")
added = 0
for total in (50_000, 100_000, 200_000, 300_000):
    for n in range(added, total):
        bloom.add(f"product:{n}")
    added = total
    predicted = (1 - math.exp(-bloom.k * total / bloom.m)) ** bloom.k
    wrong = sum(f"absent:{n}" in bloom for n in range(probes))
    missed = sum(f"product:{n}" not in bloom for n in range(total))
    print(f"{total:>10}{predicted:>12.4f}{wrong / probes:>11.4f}"
          f"{missed:>9}")
```

```text
bits 958506, hashes 7, bytes 119814
keys added   predicted   measured   missed
     50000      0.0003     0.0003        0
    100000      0.0100     0.0097        0
    200000      0.1575     0.1572        0
    300000      0.4360     0.4369        0
```

At the planned size the measured rate is 0.97%, very close to the formula. At three times the size it is 44%, and the filter is nearly useless. **Missed is always 0:** no added key is ever reported absent. And 100,000 identifiers take 120 KB.

Against 100,000 requests for invented keys, a filter at its planned size lets through about 1,000, and needs no entry for any of them. A negative cache would let through all 100,000 and store 100,000 useless entries.

## Worked example: sizing a cluster

A shop has 20 million products. Measurements show that 2 million cover almost all reads (the **working set**). All figures here are examples; measure yours.

**Memory.** A value of 1,024 bytes, a key of 40, and perhaps 100 bytes of the server's own bookkeeping: 1,164 bytes. 2,000,000 × 1,164 ≈ **2.33 GB**. Never plan to fill a server completely. At 75% full: about **3.1 GB**.

**Traffic.** 200,000 reads per second × 1,024 bytes ≈ 205 MB per second, about 1.6 gigabits, before protocol overhead.

**Nodes.** Memory alone fits one small server. Commands per second and the effect of losing a node decide. Take **4 primaries** (50,000 reads a second and under 1 GB each) and **4 replicas**, 8 servers.

**Failure.** Without replicas, one lost node sends the database 57,500 queries per second, as computed above, against 10,000 normally. If the database can take 20,000, replicas are not optional. Still cap the fallback, for the day a primary and its replica go together.

## Trade-offs

| Protection | Against | Price |
|---|---|---|
| Single flight | Stampede, within one server | Waiters share one failure |
| Shared lock | Stampede, across servers | Waiting, polling, lock limits |
| Serve stale | Waiting during refresh | Old data for a moment |
| Early expiration | The expiry cliff | Some early and repeat rebuilds |
| Jitter | Avalanche | Lifetimes less exact |
| Negative cache | Repeated absent keys | Entries to invalidate |
| Bloom filter | Invented keys | Upkeep, no deletes |

Do not add all of them by default. A key read ten times a minute cannot stampede. Start with jitter, single flight and a limit on database fallbacks, which are cheap, and add the rest where measurement shows a need.

## In real systems

**Facebook's memcache** paper describes [leases against herds, Gutter for failed servers, and warming a cold cluster](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf).

**Redis** provides Bloom and cuckoo filters, cluster hash slots, and `UNLINK` for large keys, documented at the links above.

**The Go project** publishes request coalescing as the [`singleflight`](https://pkg.go.dev/golang.org/x/sync/singleflight) package.

## Common mistakes

**Believing a high hit ratio means safety.** The 1% of misses can arrive all at once.

**The same TTL for everything loaded together.**

**A lock with no expiry**, so that one crash blocks a key for ever. Or releasing it without checking that it is yours.

**Not checking the cache again after taking the lock.**

**Negative entries with long TTLs**, so that a new item is "not found" for an hour.

**Forgetting to add new keys to the Bloom filter**, which hides real items.

**Adding nodes to cure a hot key.**

## Exercises

### 1. Size a stampede

A key is read 3,000 times a second, and rebuilding it takes 50 ms. There are 30 app servers. How many queries at expiry with no protection, with single flight, and with a lock as well?

<details><summary>Solution</summary>

No protection: 3,000 × 0.05 = **150**. Single flight: at most **30**, one per server, and fewer if not all servers get a request in the window. With a shared lock: **1**. The 150 assumes the queries do not slow each other down; if they do, more requests arrive before the first finishes.

</details>

### 2. Size a filter

You have 50 million user ids and want 0.1% false positives. How much memory, and how many hash functions?

<details><summary>Solution</summary>

m = −50,000,000 × ln 0.001 / (ln 2)² ≈ 50,000,000 × 14.38 = **718.9 million bits**, about **90 MB**. k = 14.38 × ln 2 ≈ **10**.

</details>

### 3. Break the lock

In `stampede.py`, make the lock expire after 50 ms (`"PX", 50`). Predict the number of queries in the "plus a lock" row, then run it.

<details><summary>Solution</summary>

The lock vanishes while the 200 ms load is still running, so another server takes it, finds the cache still empty and loads too. You will typically see 3 or 4 queries, close to single flight alone, since the waiting loader of each server gets its turn. A lock expiry must be longer than the slowest load you expect.

</details>

### 4. Which failure

Name the failure and a cure: (a) every midnight the database spikes; (b) queries for user ids that were never issued; (c) one Redis node at 100% processor while the others idle; (d) after a deployment the database is overloaded for ten minutes.

<details><summary>Solution</summary>

- (a) Avalanche: entries set together expire together, perhaps by a nightly job. Add jitter.
- (b) Penetration: validate the id, then a Bloom filter.
- (c) Hot key, or a very expensive command on a big value. Cache it in the app or split it.
- (d) Cold cache: warm it, or move traffic gradually. Check also whether a key version changed.

</details>

### 5. Trace XFetch

A value took 2 seconds to compute and expires in 3 seconds. With `beta = 1`, what is the chance that one request decides to recompute?

<details><summary>Solution</summary>

It recomputes when `-2 × ln(r) >= 3`, that is `ln(r) <= -1.5`, that is `r <= e^(−1.5)` ≈ **0.22**. At 10 seconds before expiry the chance is `e^(−5)` ≈ 0.7%.

</details>

## Check your understanding

```quiz
? A key read 2,000 times a second takes 100 ms to rebuild. About how many queries does one expiry cause without protection?
- 1, because the first miss fills the cache :: The fill takes 100 ms, and requests keep arriving meanwhile.
- 2,000, one for each request in that second :: Only those arriving before the first rebuild finishes miss.
+ About 200 :: Yes. 2,000 per second for 0.1 second.
- 20,000, since each request retries ten times :: Nothing in the question retries.
@ stampede

? With 25 app servers, what does in-process single flight achieve on its own?
+ At most 25 loads for one key at a time :: Yes. One per server.
- Exactly one load across the fleet :: Servers share no memory, so each runs its own.
- No loads, since followers wait :: Someone must still load, one on each server.
- Protection against many different keys expiring :: That is an avalanche, and single flight only merges the same key.
@ single flight

? A refill lock expires after 1 second, and the query now takes 4. What happens?
% Debugging
- Waiting requests are released with an error :: Lock expiry raises nothing in the waiters.
- The first query is cancelled by the expiry :: Expiry removes a key. It cannot stop a query.
- Nothing, because the holder renews it by itself :: A plain `SET` with `PX` is not renewed by anyone.
+ Further loaders start while the first is still running :: Right. The lock stopped meaning anything after 1 second.
@ locks

? What can a Bloom filter never do?
- Say that an absent key might be present :: That is a false positive, and it happens by design.
+ Say that an added key is definitely absent :: Right. All its bits were set and nothing ever clears them.
- Become less accurate as keys are added :: It does: more bits set means more false positives.
- Use less memory than the keys themselves :: It usually uses far less.
@ bloom filters

? An attacker requests millions of different random product ids. Why does negative caching fail here?
% Scenario
- Negative entries cannot have a TTL :: They can and should.
- The database never returns "not found" for random ids :: It does, at the cost of a query each time.
+ Each id is new, so its stored "not found" is never used again :: Yes, and the entries push useful data out.
- Negative caching works only for DNS :: It works for any repeated absent key.
@ penetration

? A filter sized for 1 million keys now holds 3 million. What is the result?
- Adding keys fails once it is full :: A Bloom filter has no full state. Bits can always be set.
- Some added keys are now reported absent :: Bits are never cleared, so this cannot happen.
- The memory grows to fit :: A basic filter has a fixed array.
+ False positives rise far above the target :: Right. In the measured program, from 1% to 44%.
@ bloom filters

? One product is so popular that its cache node is saturated. Which helps most?
+ Hold it in each app server for a second or two :: Yes. Most reads then never reach the shared cache.
- Add more cache nodes :: The key still lives on exactly one of them.
- Use a longer TTL :: The load is from hits, not from refills.
- Add a Bloom filter :: That rejects keys that do not exist. This one does.
@ hot keys

? Thousands of entries were loaded at deploy time with a 1-hour TTL. An hour later the database is flooded. What should change?
- Add single flight :: Each key is requested by few, so there is little to merge.
+ Add random jitter to the TTL :: Right. Expiries then spread over time.
- Use a Bloom filter :: The items exist, so the filter would pass them all.
- Make every TTL exactly 2 hours :: They still expire together, one hour later.
@ avalanche

? A design removes keys from a Bloom filter by clearing their bits when products are deleted. What is wrong?
% Architecture analysis
= Bits are **shared** between keys. Clearing them can make other, existing products test as **definitely absent**, so real pages return "not found". Either leave deleted keys in (they cost only a wasted query), rebuild the filter periodically, or use a counting Bloom or cuckoo filter.
@ bloom filters

? Each cache node holds a quarter of the keys, the hit ratio is 90%, and traffic is 40,000 reads per second. One node dies with no replica. About how many database queries per second now?
- 4,000 :: That is the normal load, before the failure.
- 10,000 :: That counts only the dead node's quarter and forgets the usual misses elsewhere.
+ 13,000 :: Yes. 10,000 from the lost quarter plus 10% of the other 30,000.
- 40,000 :: Only a quarter of the keys were lost.
@ node loss
```

## Summary

- A shared cache holds one copy for all servers. Keys are spread by the **client**, a **proxy** or a **cluster**. A lost node sends its share of reads to the database.
- A **stampede** is many misses on one key. **Single flight** limits it per server, a **lock** across servers, **stale values** remove the waiting, and **early expiration** refreshes before the cliff.
- An **avalanche** is many keys at once: use **jitter**, replicas and fallback limits.
- **Penetration** is requests for absent keys: validate, cache the absence briefly, or use a **Bloom filter**, which says "definitely not" or "possibly", sized by `m = −n ln p / (ln 2)²`, and cannot delete.
- **Hot keys** need copies, **big values** need splitting, **cold caches** need warming.

All of this caching sits beside your servers. Some of the best caches are far from them: in the user's browser and in buildings close to the user, where a request never reaches you at all. How you control them is [CDNs and multi-layer caching](https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/index.md), next.

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can say where the sharding decision lives in three designs
I can compute the database load after losing a cache node
I can estimate the size of a stampede and pick a protection
I can write single flight and a safe refill lock
I can tell a stampede, an avalanche and penetration apart
I can explain how a Bloom filter works and size one
I can handle a hot key and a big value
I ran the programs and can explain their output
```
