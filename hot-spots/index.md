# Hot Partitions and Hot Keys

> How one popular key limits a whole cluster, how to find it, and how to relieve it with local caches, copies, key splitting and bounded loads.

Source: https://sanoy24.github.io/system-design-academy-site/hot-spots/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> One popular key can fill one machine while all the others are idle. More machines do not help until you copy or split that key.

A chat service has one server with hundreds of thousands of members. Someone posts an announcement that notifies everybody. In the next few seconds a huge number of people open the app and ask for the same message.

[Discord](https://discord.com/blog/how-discord-stores-trillions-of-messages) described this problem with the database that stored its messages. Lots of concurrent reads could overload the one partition holding a busy channel. Latency on that machine grew, other queries to the same machine suffered too, and the damage spread to users who had nothing to do with that channel.

The obvious reaction is to add machines. Often it changes nothing: the new machines take work away from the others, and the busy partition stays exactly as busy as before. This chapter is about why that happens, how to find the thing that is too popular, and what to do about it.

## What you will learn

By the end of this chapter you should be able to:

- Calculate how much a single popular key limits a whole cluster.
- Find hot partitions and hot keys with per-partition metrics and a small counting algorithm.
- Relieve a read-hot key with local caches, copies and request coalescing.
- Split a write-hot key, and say what splitting costs and when it is impossible.
- Explain consistent hashing with bounded loads, its guarantee and its price.
- Keep one very large customer from harming all the others.

You need [stateless scaling](https://sanoy24.github.io/system-design-academy-site/stateless-scaling/index.md), [distributed caching](https://sanoy24.github.io/system-design-academy-site/distributed-caching/index.md) and [partitioning and sharding](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md). It helps to have read [consistent hashing](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md).

## Start with one popular book

A town library has ten desks, and each desk looks after the books whose authors start with certain letters. This spreads the work well on a normal day.

Then one new novel becomes a sensation. Everyone queues at the desk for that author. Nine desks are quiet. Hiring ten more staff and giving them other letters does not shorten that queue at all.

What helps is something else: buy more copies of that one book and put them at several desks, keep a copy by the door so people need not queue, or let one person fetch the book once and read the first page aloud to everyone waiting.

The comparison fails for writing. If every reader must sign the same single register, more copies of the book do not help. You must split the register, and adding it up later becomes work of its own.

## Why more machines do not help

[Sharding](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md) divides data between machines by a **partition key**: all items with the same key live in the same **partition**. A **hot partition** is one that receives far more than its share of the work. A **hot key** is a single key that does. A hot key makes its partition hot, but a partition can also be hot without one, because it happens to hold several busy keys.

Hashing spreads **keys** evenly. It cannot spread the **requests for one key**, since every one of them hashes to the same place.

Put numbers on it. A cluster has `n` nodes, each able to serve `C` requests a second. One key receives a fraction `p` of all requests. Its node gets that share plus an equal part of the rest. With `T` requests in total, the node stays within capacity while:

```text
T x ( p + (1 - p) / n ) <= C
```

So the cluster can take at most `C / (p + (1 - p) / n)`. Take `C` = 10,000 and `p` = 0.2, meaning one key gets a fifth of the traffic.

| Nodes | With even keys | With one hot key |
|---|---|---|
| 5 | 50,000 | 27,777 |
| 10 | 100,000 | 35,714 |
| 20 | 200,000 | 41,666 |
| 100 | 1,000,000 | 48,076 |

The last column creeps towards `C / p` = 50,000 and never passes it. Going from 10 to 100 nodes costs ten times as much and buys 35% more. No autoscaling policy can fix this, which is why a [scaling loop](https://sanoy24.github.io/system-design-academy-site/stateless-scaling/index.md) must be told about limits that sit elsewhere.

### Three kinds of heat

The remedy depends on what is hot, so find out first.

| Kind | Example | Main remedies |
|---|---|---|
| Read-hot key | A viral post, a product on sale | Caches, copies, coalescing |
| Write-hot key | A like counter, stock of one item | Splitting, batching |
| Large tenant | One company with half the data | Isolation, a finer key |

A fourth cause is the key design itself: keys that only increase, such as a timestamp, sent to [range partitions](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md#sharding-strategies) put every new write on the last one. The fix there is a different key.

## Finding the hot spot

An average hides a hot partition. Eight partitions at 12% and a ninth at 100% average about 22%, which looks healthy. Watch each partition separately, and alert on the **busiest**, or on the ratio of the busiest to the average. The signs are one node with high processor use, throttled requests while the total is well under capacity, or one [Kafka partition](https://sanoy24.github.io/system-design-academy-site/kafka/index.md) with growing lag.

A hot partition tells you where. To act you also need **which key**. Counting every key is too costly when there are millions. Three cheaper ways:

- **Sample**: record one request in a hundred. A key that matters still shows up.
- **Ask the store**: Redis 8.6 added [`HOTKEYS START`](https://redis.io/docs/latest/commands/hotkeys-start/), which tracks keys by processor time or network bytes, with optional sampling.
- **Keep a small summary** of the most frequent keys, as below.

### The Space-Saving algorithm

The [Space-Saving algorithm](https://www.cs.ucsb.edu/sites/default/files/documents/2005-23.pdf) finds frequent keys in a stream with a fixed number of counters, say `m` of them.

1. If the key already has a counter, add one.
2. If not, and a counter is free, start it at one.
3. If all are in use, take the **smallest** counter, give it to the new key and add one. Remember the old value as the **possible overcount**.

The new key may really have been seen only once, so its number can be too high, but never too low. Two guarantees follow after `N` requests. The counters add up to `N`, so the smallest is at most `N / m`, and no estimate is too high by more than that. And any key with more than `N / m` real requests is certain to be in the table.

So with 100 counters you cannot miss a key with more than 1% of the traffic, whatever the number of distinct keys. Keys below that line may show up with large estimates that mean nothing, so read the guaranteed minimum (estimate minus overcount) as well. Run it over short windows, such as one minute, or yesterday's popular key will hide today's.

## Read-hot keys

Reads are the easier case, because a copy of a value can answer a read.

### Cache it close to the caller

An **in-process cache** in each application server answers without any network call. With 50 servers and a lifetime of one second, the shared cache sees at most about 50 reads a second for that key, whether users ask 500 or 500,000 times, provided each server also merges its own concurrent misses. The price is that users may see a value up to a second old, and different servers may disagree, as in [keeping caches correct](https://sanoy24.github.io/system-design-academy-site/invalidation-consistency/index.md). Cache only keys that are known to be hot or for which a second of staleness is harmless.

### Keep copies on several nodes

Store the value under `price:42#1` to `price:42#8`. A reader picks one at random, so each copy gets about an eighth. A write must update or delete **all eight**, and between the first and the last, readers can see both old and new values. Copies only help if they land on **different nodes**, which hashing does not promise. Read replicas of a database do the same job, with [replication lag](https://sanoy24.github.io/system-design-academy-site/replication/index.md).

Copies also protect you when a node dies. Facebook's engineers noted that in their caches [a single key can account for 20% of a server's requests](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf), so moving a dead server's keys onto the survivors risks overloading whichever one inherits the hot key, and then the next. A failure that moves a hot key moves the heat with it.

### Coalesce identical requests

[Single flight](https://sanoy24.github.io/system-design-academy-site/distributed-caching/index.md#single-flight), or **request coalescing**, lets one request fetch a value while others asking for the same value wait and share the answer. You met it as a cure for cache stampedes. It works for hot database rows too, but it only merges requests that **meet in the same process**. Spread over 30 servers, you still get up to 30 queries.

The fix is to route by key. Put a thin service between the application and the database, and send all requests for one key to the same instance of it, using [consistent hashing](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md) on the key.

```mermaid
flowchart LR
  A[App servers] --> R[Route by key]
  R --> D[Data service]
  D --> B[(Database)]
```

1. An application server asks for channel 17's latest messages.
2. The routing hashes the channel ID, so every server sends channel 17 to the same data service instance.
3. The instance starts one query. Requests that arrive while it runs wait for it.
4. The database sees one query, and all waiting requests get the result.

Discord built exactly this, with [data services that coalesce requests, routed by channel ID](https://discord.com/blog/how-discord-stores-trillions-of-messages). Note the trade: you have moved the hot key from the database to one instance of a service that does much cheaper work per request, and that you can give more memory and processor.

Coalescing has its own failure cases:

- **Shared failure.** If the one query fails, every waiter fails. If it hangs, every waiter hangs. Give the query a timeout.
- **Old answers.** A reader who arrives just after a write may join a query that started before it, and receive the old value. Where that matters, a write must mark the flight so that later readers start a new one.
- **Unbounded waiting.** Cap the number of waiters, and refuse the rest.
- **A new owner.** When the set of instances changes, two instances briefly serve one key. That costs an extra query, not correctness.

## Write-hot keys

A cache does not help a write. Ten thousand increments of one counter must all be recorded.

### Batch them first

Each application server can add up increments in memory and write the total once a second. With 50 servers, 5,000 increments a second become at most 50 writes. It is cheap and needs no change to the data. The price: the count is up to a second behind, and a server that crashes loses what it had not written. This is [write-behind](https://sanoy24.github.io/system-design-academy-site/caching-patterns/index.md), fine for likes and views, wrong for money.

### Split the key

**Key splitting**, also called **salting**, stores one logical value under several partition keys, so that writes spread over several partitions.

```mermaid
flowchart TB
  W[Increment likes of post 42] --> S[Pick a suffix from 0 to 7]
  S --> P[(Sub-counter likes 42 number 3)]
  R[Read the total] --> A[Read all 8 and add]
```

1. A write picks one of the sub-keys, for example `likes:42#3`, and increments only that.
2. Each sub-key hashes separately, so they can sit on different partitions.
3. A read fetches all of them and adds them up.

Writes got cheaper and reads got dearer: one read is now eight. Cache the sum for a second if it is read often, and remember that the eight reads can be as slow as the slowest, as in [scatter-gather](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md#scatter-gather).

How to choose the suffix matters.

| Suffix | How it is chosen | Good for | Problem |
|---|---|---|---|
| Random | A random number | Counters, logs | Cannot find one item again |
| Calculated | A hash of an ID in the request | Items you look up later | Skewed if the ID is |
| Placed | Sub-keys assigned to partitions | Guaranteed spread | You must keep a map |

Amazon's DynamoDB guidance describes [random and calculated suffixes](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/bp-partition-key-sharding.html). A calculated suffix solves a problem that a random one creates. If a user may like a post only once, use `hash(user_id) % 8`. The same user always reaches the same sub-key, so the uniqueness check still happens in one place.

Hashing sub-keys does **not** guarantee that they land on different partitions. The second program shows how often they collide.

**Changing the split safely.** Splitting a live key has an order. First, make every reader sum the old key **and** the new sub-keys. Only when all readers do that, move writers to the sub-keys. Writers first would hide writes from old readers. Undoing a split goes the other way round.

### What cannot be split

Splitting works when parts can be combined: counts, sums, sets and logs. It breaks when a rule needs to see the whole value.

- **Stock.** 1,000 tickets can be split into 10 buckets of 100, each refusing to go below zero with a [conditional update](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md). Nothing is oversold. But "sold out" now means all ten are empty, and a request for 3 tickets may fail although three buckets hold one each.
- **Order.** Events for one account that must be processed in order cannot go to different [partitions](https://sanoy24.github.io/system-design-academy-site/kafka/index.md) without losing the order.
- **Uniqueness and balances.** "This name is free" or "the balance covers this payment" needs one place that decides.

For these, make each operation cheaper, batch several into one transaction, or queue the requests and admit them at a rate the partition can take.

## Consistent hashing with bounded loads

[Consistent hashing](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md) places nodes and keys on a ring. A key belongs to the first node found going clockwise, and adding a node moves only the keys just before its points. [Virtual nodes](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md#uneven-arcs-and-virtual-nodes) even out the share of the ring each node owns. None of that looks at **load**: a node that holds a popular key simply gets all of its requests.

**Consistent hashing with bounded loads**, from [Mirrokni, Thorup and Zadimoghaddam](https://arxiv.org/abs/1608.01350), adds one rule. Each node has a **capacity**, a fixed multiple `c` of the average load, where `c` is greater than 1. A key that reaches a full node keeps walking clockwise until it finds one with room.

With `m` items (the paper says balls) and `n` nodes, no node holds more than:

```text
capacity = ceil( c x m / n )
```

Since `c` is above 1, the capacities add up to more than `m`, so there is always room somewhere.

A small example, for requests in progress. There are 3 nodes, 11 requests are being served, and `c` = 1.25. Node A has 5, B has 2 and C has 4. For the twelfth, capacity is `ceil(1.25 x 12 / 3)` = **5**. Its key points to node A, which is full. The walk moves on to B, and B takes it. As requests finish, A drops below its capacity and receives its own keys again.

**What is guaranteed.** The bound on the busiest node is strict, in the count of items. The price is extra movement. Write `c = 1 + e`. Compared with placement that has no capacities, the expected number of items moved when an item or a node is added or removed grows by a factor of order `1 / e²`, for `e` up to 1. For larger `c` the extra is small. These are [expected values](https://arxiv.org/abs/1608.01350) that assume random, independent hash functions, not a promise about your worst day. A tight `c` balances better and moves more; a loose one does the opposite.

**What is not guaranteed.** It counts items, not their cost, so ten expensive requests weigh the same as ten cheap ones. It also spreads a hot key over **the next nodes on the ring**, which is useful for a cache or a stateless worker, where any node can do the job after a miss. It is no use for a database partition, because the neighbouring node does not hold the data. And it works against coalescing, since one key no longer meets in one place.

In practice, [HAProxy's `hash-balance-factor`](https://docs.haproxy.org/3.2/configuration.html) applies it to concurrent requests. It is a percentage above 100: with 150, no server gets more than 1.5 times the average, and its documentation calls values from 125 to 200 reasonable. It is off by default. Envoy also offers a [`hash_balance_factor`](https://www.envoyproxy.io/docs/envoy/latest/api-v3/config/cluster/v3/cluster.proto), and load is unbounded unless you set it. The paper reports that [Vimeo found `c` = 1.25 satisfactory](https://arxiv.org/abs/1608.01350) for video streaming.

## Isolating a large tenant

In a service used by many companies, one **tenant** (one customer organisation) may be a thousand times bigger than the median. Its queries slow down its neighbours, the **noisy neighbour** problem.

- **A finer key.** Partition by `(tenant_id, user_id)` instead of `tenant_id`, so one tenant spreads over many partitions. Queries across that tenant then fan out.
- **A partition of its own.** With [directory or logical shards](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md#sharding-strategies) you can move one tenant alone. Citus, an extension that shards PostgreSQL, has [`isolate_tenant_to_new_shard`](https://docs.citusdata.com/en/stable/develop/api_udf.html) for this.
- **Quotas.** Limit what one tenant may ask per second, with [rate limiting](https://sanoy24.github.io/system-design-academy-site/rate-limiting/index.md).
- **Shuffle sharding.** Give each tenant its own small random set of workers.

The last deserves a picture. With 8 workers and ordinary sharding into 4 pairs, a tenant that crashes its pair takes down a quarter of all tenants. [Shuffle sharding](https://aws.amazon.com/builders-library/workload-isolation-using-shuffle-sharding/) gives each tenant any 2 of the 8. There are 28 such pairs, so only tenants with **exactly** the same pair lose everything, about 1 in 28. Those that share one worker survive if their requests retry on the other. It suits things any worker can do. It is harder for data, which would have to be on both chosen machines.

## Build it

### Find the hot key

Save this as `find_hot.py`. It makes 100,000 requests for 20,000 products whose popularity falls off gently, and then makes every eighth request ask for one "drop" product. It uses `md5` because Python's `hash()` of a string [changes between runs](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md#why-not-python-s-hash).

```python
import hashlib
import random
from collections import Counter

PARTITIONS, SLOTS = 8, 20
TOTAL = 100_000


def partition(key):
    digest = hashlib.md5(key.encode()).digest()
    return int.from_bytes(digest[:4], "big") % PARTITIONS


def space_saving(stream, slots):
    counts = {}  # key -> [count, possible overcount]
    for key in stream:
        if key in counts:
            counts[key][0] += 1
        elif len(counts) < slots:
            counts[key] = [1, 0]
        else:  # take over the smallest counter
            victim = min(counts, key=lambda k: counts[k][0])
            least = counts.pop(victim)[0]
            counts[key] = [least + 1, least]
    return counts


rng = random.Random(7)
products = [f"product:{i}" for i in range(20_000)]
weights = [1 / (i + 10) for i in range(len(products))]
stream = rng.choices(products, weights, k=TOTAL)
for i in range(0, TOTAL, 8):       # one request in 8 is a drop
    stream[i] = "product:drop"

load = Counter(partition(k) for k in stream)
print("requests per partition")
for p in range(PARTITIONS):
    print(f"  {p}: {load[p]:>6}  {load[p] / (TOTAL / 8):.2f}x")

exact = Counter(stream)
top = space_saving(stream, SLOTS)
print(f"distinct keys: {len(exact)}, counters kept: {len(top)}")
print(f"{'key':<14}{'estimate':>9}{'at least':>9}{'true':>7}")
best = sorted(top.items(), key=lambda kv: -kv[1][0])[:5]
for key, (count, over) in best:
    print(f"{key:<14}{count:>9}{count - over:>9}{exact[key]:>7}")
```

```text
requests per partition
  0:  11585  0.93x
  1:  10873  0.87x
  2:  22368  1.79x
  3:   9799  0.78x
  4:  13170  1.05x
  5:  10503  0.84x
  6:  10202  0.82x
  7:  11500  0.92x
distinct keys: 14187, counters kept: 20
key            estimate at least   true
product:drop      12500    12500  12500
product:3          4606        3    833
product:514        4606        1     29
product:6300       4606        1      3
product:43         4606        1    208
```

Partition 2 carries 1.79 times its share. Twenty counters, against 14,187 distinct keys, name the cause exactly. The other four rows are a warning: estimates of 4,606 with a guaranteed minimum of 1 or 3. They are leftovers of the takeover rule, all under the limit `N / m` = 5,000. Only trust what the minimum supports.

### Split a write-hot counter

Save this as `split_key.py`. One counter receives 4,000 writes a second. Each of 8 partitions accepts 1,000 and already has 300 of other work.

```python
import hashlib

PARTITIONS = 8
LIMIT = 1000       # writes per second one partition accepts
OTHER = 300        # other writes on each partition
HOT = 4000         # writes per second to one like counter
READS = 500        # reads per second of that counter


def hashed(i):
    name = f"likes:42#{i}".encode()
    digest = hashlib.md5(name).digest()
    return int.from_bytes(digest[:4], "big") % PARTITIONS


def placed(i):
    return i % PARTITIONS      # chosen by us, kept in a table


def run(pieces, where):
    load = [OTHER] * PARTITIONS
    for i in range(pieces):
        load[where(i)] += HOT / pieces
    refused = sum(max(0, x - LIMIT) for x in load)
    return max(load), refused


print(f"{'pieces':>6}{'placement':>11}{'busiest':>9}"
      f"{'refused':>9}{'read ops':>10}")
for pieces in (1, 4, 8, 16, 64):
    for name, where in (("hashed", hashed), ("chosen", placed)):
        top, refused = run(pieces, where)
        print(f"{pieces:>6}{name:>11}{top:>9.0f}{refused:>9.0f}"
              f"{pieces * READS:>10}")
```

```text
pieces  placement  busiest  refused  read ops
     1     hashed     4300     3300       500
     1     chosen     4300     3300       500
     4     hashed     2300     1900      2000
     4     chosen     1300     1200      2000
     8     hashed     1800      800      4000
     8     chosen      800        0      4000
    16     hashed     1050      100      8000
    16     chosen      800        0      8000
    64     hashed      925        0     32000
    64     chosen      800        0     32000
```

- **Four pieces are not enough.** 4,000 / 4 is already the whole limit, and there is other work.
- **Hashed pieces collide.** With 8 pieces, one partition gets several and others get none. It takes many more pieces to even out, and `busiest` is still higher.
- **Reads pay.** 64 pieces turn 500 reads a second into 32,000. That is why the number of pieces should be as small as works, and why the sum is usually cached.

The model ignores one thing: `HOT / pieces` assumes writes choose pieces evenly.

### Bound the loads

Save this as `bounded.py`. There are 10 cache nodes and 1,000 requests in progress, and every fifth request is for one viral post. It compares plain consistent hashing with three values of `c`, then adds an eleventh node.

```python
import bisect
import hashlib
import math
from collections import Counter

VNODES = 100


def point(text):
    return int.from_bytes(hashlib.md5(text.encode()).digest()[:8],
                          "big")


def make_ring(nodes):
    return sorted((point(f"{n}#{v}"), n)
                  for n in nodes for v in range(VNODES))


def walk(ring, key):
    start = bisect.bisect(ring, (point(key), ""))
    for step in range(len(ring)):
        yield ring[(start + step) % len(ring)][1]


def assign(requests, nodes, c):
    ring = make_ring(nodes)
    cap = math.inf
    if c:
        cap = math.ceil(c * len(requests) / len(nodes))
    load, placed = Counter(), []
    for key in requests:
        node = next(n for n in walk(ring, key) if load[n] < cap)
        load[node] += 1
        placed.append(node)
    return load, placed


nodes = [f"cache-{i}" for i in range(10)]
# 1,000 requests in progress; every fifth one is for a viral post
requests = ["post:viral" if i % 5 == 0 else f"user:{i % 400}"
            for i in range(1000)]

ring = make_ring(nodes)
home = [next(walk(ring, key)) for key in requests]

print(f"{'c':>5}{'busiest':>9}{'not at home':>13}"
      f"{'viral on':>10}{'moved':>7}")
for c in (None, 2.0, 1.25, 1.1):
    load, placed = assign(requests, nodes, c)
    away = sum(p != h for p, h in zip(placed, home))
    viral = {p for p, k in zip(placed, requests) if k == "post:viral"}
    after = assign(requests, nodes + ["cache-10"], c)[1]
    moved = sum(a != b for a, b in zip(placed, after))
    name = "none" if c is None else str(c)
    print(f"{name:>5}{max(load.values()):>9}{away:>13}"
          f"{len(viral):>10}{moved:>7}")
```

```text
    c  busiest  not at home  viral on  moved
 none      277            0         1     86
  2.0      200           77         2    102
 1.25      125          181         4    135
  1.1      110          233         5    163
```

The average is 100 requests a node. Without a bound, one node has 277, because it holds the viral post and its own share. `c` = 1.25 caps it at 125 and spreads the viral post over 4 nodes. The other columns are the bill. More requests are served away from their **home** node, the one plain hashing would choose, where the cache is warm. And adding a node moves more of them.

## Worked example: a flash sale

A shop announces a sale of one game console: 5,000 units at 12:00. The figures are examples. Expected at the peak: 60,000 views a second of that product page, 4,000 purchase attempts a second, and a database partition that handles 1,000 writes a second.

**1. The page.** It is read-hot, and the description can be a minute old. Put it in a [CDN](https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/index.md), so most views never reach the shop. Cache product data in each application server for one second: 40 servers send at most about 40 reads a second to the shared cache.

**2. The stock shown on the page.** "Only a few left" may be a second or two out of date. Serve it from a cached copy. The purchase checks the real number.

**3. The stock itself.** It is write-hot, and overselling is not acceptable. Split the 5,000 units into 16 buckets of 312 or 313 and **place** two on each of 8 partitions. Each bucket takes 4,000 / 16 = 250 attempts a second, so each partition takes 500. A buyer is sent to the bucket given by `hash(user_id) % 16`, so a retry goes to the same place and an [idempotency key](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md) still works.

**4. The end of the sale.** Buckets do not empty at the same moment. When a bucket is empty, try one second bucket, not all 16, or the last seconds multiply the load by 16. Choose the second one by hash too, so that a retry finds the purchase it may already have made there. Keep a cached list of empty buckets, and once all are empty, refuse at the edge without touching the database. After the sale, anyone who sees "sold out" while a few units remain in one bucket is a small unfairness you should decide on in advance.

**5. Protect the rest.** Put the sale on its own partitions and its own pool of servers, and limit attempts per user. If demand is far above what the partitions take, show a waiting page and admit buyers from a [queue](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md) at a steady rate.

**Left out.** Payment, reservation timeouts and fraud. The [e-commerce design](https://sanoy24.github.io/system-design-academy-site/design-ecommerce/) covers more of this.

## Trade-offs

| Remedy | Helps | Costs |
|---|---|---|
| In-process cache | Reads | Stale and differing answers |
| Copies of a key | Reads | Every write touches all copies |
| Coalescing by key | Reads | An extra service, shared failures |
| Batching writes | Writes | Delay, loss on crash |
| Splitting a key | Writes | Dearer reads, harder rules |
| Bounded loads | Caches, stateless work | Lower hit rate, more movement |
| Dedicated partition | Large tenants | Idle capacity, operations |

**Detect first, or split everything in advance?** Splitting every key by 8 multiplies every read by 8 to protect a handful. Splitting only known hot keys is cheaper, but someone must notice and act, and a key can become hot in seconds. A sale announced in advance can be prepared. A viral post cannot, so keep cheap general defences always on (coalescing, short local caches, quotas) and use expensive ones where measurement shows the need.

**Do nothing** if the busiest partition has room for the growth you expect. A hot spot is a problem of capacity, not of fairness.

## In real systems

**Discord** reported that [a busy channel could make a hot partition](https://discord.com/blog/how-discord-stores-trillions-of-messages) that affected latency across its Cassandra cluster. It added Rust data services that coalesce requests, routed by channel ID, and later moved to ScyllaDB. It said plainly that these layers reduced hot partitions and did not remove them.

**Facebook's** memcache paper describes [replicating a category of keys within a pool](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf) when clients fetch many keys at once, the whole set fits on one or two servers, and the request rate is far above what one server can do. It also used **leases**, tokens that let one client refill a missing key while others wait, which for a set of herd-prone keys cut the peak database query rate from 17,000 to 1,300 a second.

**Amazon DynamoDB** throttles a single partition above [3,000 read or 1,000 write units a second](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/burst-adaptive-capacity.html). Larger items use more units. Its **adaptive capacity** raises the share of busy partitions, within the table's total and the partition maximum. It cannot raise the limit for one item: for that the guidance is [write sharding](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/bp-partition-key-sharding.html).

**Amazon Route 53** assigns each customer domain [a shuffle shard of four virtual name servers out of 2,048](https://aws.amazon.com/builders-library/workload-isolation-using-shuffle-sharding/), so an attack on one domain does not take its neighbours with it.

## Common mistakes

**Adding nodes to fix a hot key.** The key stays on one node.

**Watching averages.** The cluster looks a quarter busy while one partition refuses requests.

**Choosing a low-variety partition key**, such as country or status. One value holds most of the rows.

**Splitting a key and forgetting a reader.** A report that still reads only the old key silently undercounts.

**Trusting hashed suffixes to spread.** A few pieces often land on the same partition.

**Coalescing without timeouts.** One stuck query holds hundreds of requests.

**Using bounded loads on data that lives on one node.** The overflow node has nothing to serve.

## Exercises

### 1. The ceiling

A cluster of 12 cache nodes, each serving 20,000 requests a second, has one key with 10% of all requests. What is the most traffic it can take? What if you double the nodes?

<details><summary>Solution</summary>

With 12 nodes: 20,000 / (0.1 + 0.9 / 12) = 20,000 / 0.175 = **114,285** a second. With 24: 20,000 / (0.1 + 0.9 / 24) = 20,000 / 0.1375 = **145,454**. Twice the machines buys 27%. The ceiling is 20,000 / 0.1 = 200,000.

</details>

### 2. More counters

In `find_hot.py`, change `SLOTS` to `1000`. Predict what happens to the guaranteed minimum of the other keys.

<details><summary>Solution</summary>

`N / m` falls from 5,000 to 100, so overcounts shrink to less than 100, and every key with more than 100 real requests is certain to be in the table. In this run the other rows of the top five now show the true counts exactly, with matching minimums. The price is fifty times the memory, still tiny next to 14,000 distinct keys.

</details>

### 3. How many pieces?

In `split_key.py`, set `HOT` to 6,000 and keep the placed scheme. Before running it, work out the smallest number of pieces that refuses nothing.

<details><summary>Solution</summary>

Each partition has 1,000 - 300 = 700 writes of room. 8 partitions have 5,600 in total, which is **less than 6,000**, so no number of pieces works: the whole cluster is too small. This is the case where splitting cannot help and you must batch, shed load or add partitions. With `HOT` = 5,000, eight placed pieces give 625 each, which fits.

</details>

### 4. A capacity

There are 5 nodes, 37 requests in progress and `c` = 1.2. What is the capacity for the next request? A node holds 9: may it take it?

<details><summary>Solution</summary>

With the new request `m` = 38. Capacity is `ceil(1.2 x 38 / 5)` = `ceil(9.12)` = **10**. A node with 9 may take it and then has 10, which is full.

</details>

### 5. Design a fix

A forum stores all posts of a thread in one partition and reads the thread on every page view. One thread gets 30,000 views and 200 new posts a second. Which part is hot, and what would you do?

<details><summary>Solution</summary>

Reads are the problem: 30,000 a second against 200 writes, which one partition can take. Serve the latest page from a cache with a lifetime of a second or two, coalesce misses by thread ID, and copy the key if one cache node cannot take it. Splitting the thread into sub-partitions would make every page view read several of them, which makes the hot side worse. If writes grew too, a split by time range would keep the latest page in one piece.

</details>

## Check your understanding

```quiz
? A cache cluster has one key with half of all requests. The team doubles the nodes. What happens to that key's node?
% Scenario
- Its load halves :: Only other keys move away. The hot key stays where it is.
+ It stays nearly as loaded :: Yes. It keeps every request for the hot key and sheds only part of the rest.
- It becomes idle :: The key still hashes to one place.
- Its load doubles :: New nodes never add requests for keys they do not own.
@ hot keys

? 8 partitions: seven run at 10% and one at 100%. A dashboard shows the average, about 21%. What should change?
% Debugging
- Raise the alert threshold :: The average is already far below any threshold.
+ Watch each partition separately :: Yes. The busiest one, or its ratio to the average, shows the problem.
- Add more partitions :: That may not move the hot key, and the average would look even lower.
- Average over a longer time :: A longer average hides peaks even more.
@ detecting hot spots

? Space-Saving with 50 counters has seen 1,000,000 requests. Which statement is certain?
% Calculation
- Every key shown is among the 50 most frequent :: Small keys can sit in the table with inflated estimates.
+ Any key with over 20,000 requests is in the table :: Yes. That is N / m = 1,000,000 / 50.
- Estimates are exact for the top ten :: Estimates can be too high, up to the overcount recorded.
- A key with 100 requests is absent :: It may be present, having taken over a small counter.
@ detecting hot spots

? A like counter gets 9,000 writes a second. It is split into 16 sub-counters and read 2,000 times a second. What is the new cost to plan for?
% Design
- Writes become slower by 16 times :: Each write touches one sub-counter only.
+ Up to 32,000 sub-counter reads a second :: Yes. Each read fetches 16, so cache the sum.
- The count becomes approximate :: Each increment is still recorded once.
- Sixteen copies of every write :: That is copying for reads. Splitting writes once.
@ key splitting

? A user may like a post only once. The counter is split into 8 pieces. How should a write choose a piece?
% Scenario
- At random, to spread load evenly :: A second like by the same user could land elsewhere and pass the check.
+ By a hash of the user ID :: Yes. The same user always reaches the same piece.
- By a hash of the post ID :: All likes of one post would reach one piece.
- In turn, piece after piece :: A retry would get the next piece and be counted again.
@ key splitting

? Thirty application servers use single flight for a hot database row. The database still gets about 30 identical queries at once. Why?
% Debugging
- Single flight does not work for database rows :: It works for any load that several callers share.
+ Each server merges only its own requests :: Yes. Route by key so that they meet in one place.
- The row is too large to share :: Size does not change how requests are merged.
- The timeout is too long :: A timeout bounds waiting and does not merge requests.
@ request coalescing

? There are 4 nodes, 19 requests in progress and c = 1.25. What is the capacity for the next request?
% Calculation
- 5 :: That is the plain average, 20 / 4, without the factor c.
+ 7 :: Yes. ceil(1.25 x 20 / 4) = ceil(6.25) = 7.
- 6 :: Capacity is rounded up, not down.
- 25 :: That is c times all requests, not divided by the nodes.
@ bounded loads

? Why is consistent hashing with bounded loads a poor fix for a hot key in a sharded database?
% Scenario
- It cannot work with virtual nodes :: It does, and the chapter's program uses them.
+ The overflow node lacks the data :: Yes. It suits caches and stateless workers, where any node can serve.
- It only limits writes :: It limits whatever items are counted, reads or writes.
- It needs a new hash function on every request :: The hash functions are fixed. Only the walk goes further.
@ bounded loads

? One tenant sends 40% of all queries and slows the others on its shard. Which step isolates it best?
% Design
- Add a read-through cache for everyone :: It may reduce load but the tenant still shares the shard.
+ Move it to a shard of its own :: Yes. Its load can no longer reach other tenants' data.
- Raise every tenant's quota :: That lets the large tenant send even more.
- Hash tenant IDs with a better function :: One tenant ID still hashes to one place.
@ tenant isolation

? A counter gets 20,000 increments a second and may be a few seconds behind. Propose a design and name what it risks.
% Design challenge
= Add up increments in each application server and write the total every second or so, which turns 20,000 writes into at most one per server per second. If that is still too many, split the counter into several pieces on different partitions and cache the sum. The risk is losing up to the last interval of counts when a server crashes, and readers seeing a number that is slightly old. This is acceptable for likes or views, not for money.
! Think about combining writes before splitting them.
@ write-hot keys
```

## Summary

- A **hot key** or **hot partition** takes far more than its share. One key with fraction `p` caps the cluster near `C / p`, however many nodes there are.
- Watch the **busiest** partition, and find the key with sampling or a **Space-Saving** summary.
- For hot reads use **local caches**, **copies** and **coalescing** routed by key.
- For hot writes **batch**, then **split the key**. Splitting makes reads dearer and cannot serve rules that need the whole value.
- **Bounded loads** cap each node at `ceil(c x m / n)`, by walking further on the ring, at the price of locality and movement.
- A large tenant needs a finer key, its own partition, quotas or **shuffle sharding**.

Several remedies above ended with "limit how fast one user or tenant may ask". That needs a rule that counts requests, decides quickly, and works across many servers at once. The next chapter is about [rate limiting](https://sanoy24.github.io/system-design-academy-site/rate-limiting/index.md).

## Mastery checklist

```checklist
I can calculate the throughput ceiling that one hot key puts on a cluster
I can explain why per-partition metrics are needed and find the hot key
I can choose a remedy for a read-hot key and say how stale it may be
I can split a write-hot key and choose the kind of suffix
I can say which data cannot be split and what to do instead
I can compute the capacity in consistent hashing with bounded loads
I can say when bounded loads helps and when it is useless
I can isolate a large tenant and explain shuffle sharding
```
