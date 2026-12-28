# Why Caching Works

> What a cache saves and what it costs: hits and misses, average latency, why the load on the origin follows the miss ratio, and what a cache cannot help.

Source: https://sanoy24.github.io/system-design-academy-site/caching-basics/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> A cache saves time and work by keeping a copy. The price is that the copy can be old.

An online shop shows the same kettle to thousands of people each minute. For every one of them, a server asks the database for the kettle's name, price and picture address. The database finds the row, checks it, sends it back, and then does the same again a few milliseconds later. The answer has not changed since this morning.

Why ask a question again when you already know the answer? And if you do keep the answer, how do you know it is still true? The first question is easy and pays off at once. The second is the price you pay, and four chapters of this course are about paying it well.

## What you will learn

A **cache** is a small, fast place that keeps copies of data, so that the slow place does not have to be asked every time. The slow place that holds the real data is the **origin**: a database, another service, a disk, or a calculation.

By the end of this chapter you should be able to:

- Explain what a cache saves, and what it costs.
- Tell a hit from a miss, and compute a hit ratio and an average latency.
- Predict the load on the origin, and explain why it follows the miss ratio.
- Say which access patterns a cache helps, using locality and the working set.
- Build an in-process cache, and name what it loses and where it disagrees with itself.
- Decide when not to cache.

You need [latency and throughput](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md), especially percentiles and utilization, and [query optimization](https://sanoy24.github.io/system-design-academy-site/query-optimization/index.md), since a cache is not a repair for a slow query that could simply be fixed.

## Start with a desk

A librarian at a help desk gets questions all day. The answers are in books on shelves in the basement, five minutes away. After the first few days the librarian notices that the same twenty books are wanted again and again, and keeps those on the desk. Now most questions take seconds.

The desk is small, so keeping a new book there means sending another one down. And if the library receives a new edition, the copy on the desk is out of date until someone swaps it. Those two problems, **what to keep** and **when a copy is wrong**, are the whole subject.

The comparison is weak in one way. A librarian would hear that a new edition had arrived. A cache usually hears nothing at all.

## Where the time goes

Some places are much slower to read than others. Reading from memory takes around a hundred nanoseconds, a random read from an SSD is more than a hundred times slower, and a round trip to another machine costs more again ([the numbers are in Inside a Server](https://sanoy24.github.io/system-design-academy-site/inside-a-server/index.md)). A database query adds parsing, planning, locks and perhaps disk reads on top of the trip.

So a cache can save you two different things:

- **Time.** The caller gets the answer sooner.
- **Work.** The origin is not asked, so it has capacity left for other things, or you can run a smaller one.

These are separate benefits, and they behave differently, as the arithmetic below shows. Caching is also not a new idea that you add at the end. You have already met caches: the [page cache](https://sanoy24.github.io/system-design-academy-site/inside-a-server/index.md) of the operating system, the [buffer pool](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md) of a database, [DNS resolvers](https://sanoy24.github.io/system-design-academy-site/dns/index.md) that remember answers, and [HTTP caching](https://sanoy24.github.io/system-design-academy-site/http/index.md) in browsers. Each keeps a copy closer to whoever asks.

## Hits and misses

When a program wants a value, it asks the cache first, using a **key**: a name for the thing, such as `product:42`.

- A **hit** means the cache has a copy. It returns it, and the origin hears nothing.
- A **miss** means it does not. The program asks the origin, uses the answer, and normally leaves a copy in the cache for next time.

```mermaid
sequenceDiagram
  participant A as App
  participant C as Cache
  participant D as Database
  A->>C: get product:42
  C-->>A: not here (miss)
  A->>D: SELECT ... WHERE id = 42
  D-->>A: the row
  A->>C: keep product:42
  A->>C: get product:42
  C-->>A: the row (hit)
```

1. The first request finds nothing. It has paid for the cache lookup **and** the database query, so a miss is slower than having no cache at all.
2. The program stores a copy.
3. The next request for the same key is answered by the cache alone.

This arrangement, where the program itself asks the cache and fills it, is called **cache-aside**. There are other arrangements, and they differ most in what happens on a write. [Caching patterns](https://sanoy24.github.io/system-design-academy-site/caching-patterns/index.md) covers them.

A copy is **stale** when the origin's value has changed and the copy has not. Nothing in the diagram would tell the cache that the price of product 42 changed. It goes on returning the old row until the copy is removed.

### A cache is allowed to forget

A cache has limited room, so it must sometimes throw a copy away to make space. That is **eviction**. It may also give each copy a **time to live** (TTL), after which the copy counts as gone. [Expiration and eviction](https://sanoy24.github.io/system-design-academy-site/eviction/index.md) covers both.

This gives the most important rule of this chapter. **A program must still give correct answers when the cache is empty.** Slower answers are acceptable. Wrong or missing ones are not. If losing the cache would lose data, you are not using it as a cache; you are using it as your database, and it needs to be run like one.

## Try it

The simulation below has eight keys, a cache with a few slots, and a database. Times are examples: a hit takes 1 ms, and a miss takes 51 ms, the cache lookup plus 50 ms for the database. One read is one second of the simulated clock.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/caching-basics/*

Before each step, **say what you expect**, then try it. Start with the settings as they are: evict by LRU, 4 slots, TTL off, pattern Popular. Press Reset if you have already played with it.

1. Press the key **A**. What happens, and how long does it take? *(A miss, 51 ms. The database has answered 1 query.)*
2. Press **A** again. *(A hit, 1 ms. 1 of 2 reads are hits, and the average is 26.0 ms.)*
3. Press **B**, **C**, **D** and then **A**. How many of these five are hits? *(Only the last. That makes 2 hits in 6 reads, and an average of 34.3 ms.)*
4. The cache is now full. Press **E**. Which key is thrown out? *(B. LRU removes the key used longest ago, and A was used more recently than B.)*
5. In the Database card, press **Change E**. Then press **E**. *(A hit that returns v1, the old value, although the database has v2. The query count stays at 5: nobody asked.)*
6. Set **TTL** to 10 s, which starts again. Press **A**, press **Change A**, press **A**: it is stale. Press **Wait 10 s**, then **A**. *(The copy has expired, so this is a miss, and you get v2.)*
7. Set **TTL** to Off and **Pattern** to Loop, which reads A, B, C, D, E round and round. Press **Run 40**. *(0 hits.)* Now set **Slots** to 5 and press **Run 40** again. *(35 hits, every read after the first five.)*

Step 7 is worth a second look. With room for four keys out of five, the cache was not 80% as useful as with room for five. It was useless, because it always threw out the key that was about to be wanted. Keep that in mind for the working set, below. Try the other patterns too; you will return to them in [the next chapter](https://sanoy24.github.io/system-design-academy-site/eviction/index.md).

## The arithmetic

### Hit ratio and average latency

The **hit ratio** is the share of reads that are hits. The **miss ratio** is the rest: 1 minus the hit ratio. With hit ratio h:

**average latency = h × hit time + (1 − h) × miss time**

The miss time includes the failed cache lookup. With the example times of 1 ms and 51 ms:

| Hit ratio | Average latency | Origin reads per 10,000 |
|---|---|---|
| 0% | 51 ms | 10,000 |
| 50% | 26 ms | 5,000 |
| 80% | 11 ms | 2,000 |
| 90% | 6 ms | 1,000 |
| 98% | 2 ms | 200 |
| 99% | 1.5 ms | 100 |

### Why the miss ratio matters

Read the last two rows. The hit ratio fell from 99% to 98%, which sounds like nothing. The average latency rose by half a millisecond. But the reads reaching the origin **doubled**, from 100 to 200 in every 10,000.

The origin never sees hits. It sees only misses, so its load is:

**origin load = request rate × miss ratio**

At 10,000 requests per second, 99% means the database gets 100 queries per second and 98% means 200. A database sized for the first number is now asked for twice as much. So watch and alert on the miss ratio, or on the queries reaching the origin, and do not be reassured that a dashboard still says "98%".

The same arithmetic runs in your favour: going from 90% to 95% halves the database's read load.

One warning about the formula. It assumes the two times are fixed. They are not. A database near saturation gets slower as load rises ([utilization and queueing](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md)), so a fall in hit ratio raises both the number of misses and the cost of each one.

### The average hides the slow requests

With a hit ratio of 90%, one request in ten takes 51 ms. The 95th percentile (p95) and the p99 are both 51 ms, no better than the 50 ms of having no cache at all. The average improved from 50 to 6 ms, and the slowest tenth of your users noticed nothing.

A percentile only improves once the misses become rarer than the part it looks at: here the p99 becomes fast only when the hit ratio is above 99%. A page that needs several cached items is worse off still. If it needs 10 independent reads, each hitting 90% of the time, all 10 hit only 0.9¹⁰ ≈ 35% of the time.

## Why caching works at all

If every request asked for something different, a cache would be no use: nothing kept would be wanted again. Caches work because real requests are lopsided. This tendency is called **locality**.

- **Temporal locality:** something used just now is likely to be used again soon. A user who opened their basket will probably open it again.
- **Spatial locality:** something near a thing just used is likely to be used soon. A database reads a whole page of rows, not one row, partly for this reason. An application can use it too, for example by loading all the fields of a product at once because the page will ask for them together.

### Popularity is skewed

Some things are far more popular than others. A few products get most of the views; most products get very few. A common model is a **Zipf-like** distribution, in which the item of popularity rank r is requested roughly in proportion to 1 divided by r raised to some power. A [study of web proxy traces](https://pages.cs.wisc.edu/~cao/papers/zipf-implications.html) found request popularity to be Zipf-like, with the exponent differing from one trace to another. Treat it as a useful picture, and measure your own traffic.

Skew is why a small cache can do a lot. The program below compares a skewed workload, where the product of rank r is asked for in proportion to 1/r, with a uniform one, where all 10,000 products are equally likely. It uses [`functools.lru_cache`](https://docs.python.org/3.13/library/functools.html#functools.lru_cache), Python's built-in cache for function results, which throws out the least recently used entry when full. Save as `locality.py`:

```python
import random
from functools import lru_cache

PRODUCTS, REQUESTS = 10_000, 100_000

def skewed(rng):
    # The product of rank r is asked for in proportion to 1/r.
    weights = [1 / rank for rank in range(1, PRODUCTS + 1)]
    return rng.choices(range(PRODUCTS), weights, k=REQUESTS)

def uniform(rng):
    return rng.choices(range(PRODUCTS), k=REQUESTS)

def hit_ratio(requests, size):
    @lru_cache(maxsize=size)
    def load(product):              # stands for a database query
        return f"product {product}"

    for product in requests:
        load(product)
    info = load.cache_info()
    return info.hits / (info.hits + info.misses)

workloads = [skewed(random.Random(1)), uniform(random.Random(1))]
print(f"{'entries':>8}{'skewed':>10}{'uniform':>10}")
for size in (10, 100, 1_000, 5_000, 10_000):
    row = "".join(f"{hit_ratio(w, size):>10.1%}" for w in workloads)
    print(f"{size:>8}{row}")
```

The seed is fixed, so it prints the same on each run with Python 3.13:

```text
 entries    skewed   uniform
      10     13.1%      0.1%
     100     39.1%      1.0%
    1000     67.3%     10.1%
    5000     87.4%     48.7%
   10000     91.4%     90.0%
```

Three lessons are in this table.

- With skew, room for **1%** of the products (100 entries) already gives 39% hits. Without skew it gives 1%.
- The gains shrink. Going from 100 to 1,000 entries adds 28 points; going from 5,000 to 10,000 adds only 4, at the cost of doubling the memory.
- Even with room for everything, the ratio is not 100%. The first request for each product must miss. These are sometimes called **cold misses**. Only asking for the same thing again pays.

### The working set

The **working set** is the set of different items a program is using over some stretch of time, say the last ten minutes. It is usually far smaller than all the data: a shop may have a million products and see 20,000 of them in an hour.

The working set tells you how big a cache must be. If the cache holds it, most reads hit. If the cache is much smaller, items are thrown out before they are asked for again, and in the worst case, the loop you tried above, nothing hits at all.

The working set also moves. News sites, sales and new releases change which items are hot. A cache size that was right in March may be wrong in December.

## In-memory caching inside your program

The simplest cache is a dictionary in your own process: an **in-process cache** (also called a local cache). There is no network and no serialization, so a hit costs about as much as a memory read. It needs no extra server.

The problems come from the same place as the speed. The cache belongs to one [process](https://sanoy24.github.io/system-design-academy-site/inside-a-server/index.md). The program below starts two worker processes that each keep their own dictionary, in front of a shared SQLite database. Save as `twoworkers.py`:

```python
import os
import sqlite3
import subprocess
import sys
import tempfile

def worker(path):
    cache = {}                     # lives and dies with this process
    db = sqlite3.connect(path)
    for line in sys.stdin:           # one product name per line
        name = line.strip()
        if name in cache:
            print(f"{cache[name]} (hit)", flush=True)
            continue
        query = "SELECT price FROM product WHERE name = ?"
        cache[name] = db.execute(query, (name,)).fetchone()[0]
        print(f"{cache[name]} (miss)", flush=True)

def start(path):
    command = [sys.executable, __file__, path]
    return subprocess.Popen(command, stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, text=True)

def ask(label, process, name="kettle"):
    process.stdin.write(name + "\n")
    process.stdin.flush()
    print(f"  {label}: {process.stdout.readline().strip()}")

def stop(process):
    process.stdin.close()
    process.wait()

def main():
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, "shop.db")
        db = sqlite3.connect(path, autocommit=True)
        db.execute("CREATE TABLE product (name TEXT, price INTEGER)")
        db.execute("INSERT INTO product VALUES ('kettle', 30)")

        one, two = start(path), start(path)
        print("First requests")
        ask("worker 1", one)
        ask("worker 1", one)
        print("The price changes to 25")
        db.execute("UPDATE product SET price = 25")
        ask("worker 1", one)
        ask("worker 2", two)
        print("Worker 1 restarts")
        stop(one)
        one = start(path)
        ask("worker 1", one)
        stop(one)
        stop(two)
        db.close()

if __name__ == "__main__":
    worker(sys.argv[1]) if len(sys.argv) > 1 else main()
```

```text
First requests
  worker 1: 30 (miss)
  worker 1: 30 (hit)
The price changes to 25
  worker 1: 30 (hit)
  worker 2: 25 (miss)
Worker 1 restarts
  worker 1: 25 (miss)
```

Three things happened that matter in a real service.

**Copies disagree.** After the change, worker 1 says 30 and worker 2 says 25. Behind a [load balancer](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md), one user who reloads the page can see the price jump back and forth.

**A restart loses everything.** The new worker 1 starts empty. Every deployment, crash and autoscaling event creates cold processes, and their misses go to the origin.

**The work is repeated.** Each process must miss on each popular key for itself. Suppose 20 processes, 1,000 popular keys and copies that live 60 seconds. If every process is asked for every one of those keys at least once a minute, the database answers 20 × 1,000 = 20,000 queries a minute, about 333 per second, to keep them fresh. One shared cache would need about 17 per second. And adding processes adds database load, which is the opposite of what you wanted from [horizontal scaling](https://sanoy24.github.io/system-design-academy-site/scalability/index.md).

### Bound the memory

A plain dictionary only grows. In a long-running server it takes more memory until the process is killed. Every cache needs a limit, in entries or, better, in bytes. As an example, a million entries of about 1 KB each are about 1 GB of data before the language's own overhead, and 20 processes each holding them use 20 GB.

`lru_cache` has a limit: `maxsize`, [128 unless you say otherwise](https://docs.python.org/3.13/library/functools.html#functools.lru_cache), and `maxsize=None` removes it. It is safe to call from several threads, though the documentation notes that the wrapped function can run more than once for the same key if a second thread calls before the first has finished. It has no time to live, so a copy can stay stale for as long as the process lives. It also returns the same object each time: if a caller changes a cached list, every later caller sees the change.

### A shared cache

The other choice is a cache that runs as its own server, such as [Redis](https://sanoy24.github.io/system-design-academy-site/redis/index.md) or memcached. All processes see one set of copies, they survive an application restart, and the memory is paid once. In exchange, a hit now costs a network round trip, values must be turned into bytes and back, and you have another system that can fail.

| | In-process | Shared server |
|---|---|---|
| Cost of a hit | A memory read | A network round trip |
| Copies | One per process | One |
| Application restart | Lost | Kept |
| New failure to handle | Little | Cache unreachable |

Many systems use both: a small local cache for the hottest keys in front of a shared one. [CDNs and multi-layer caching](https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/index.md) builds on that.

## Cold and warm caches

A **cold cache** is empty or nearly so. A **warm cache** holds the working set. Every cache starts cold, and it can become cold again at a bad moment: a restart, a new machine, a mistake that clears it, or a change of key format after a deployment, which makes every old entry unreachable.

The danger is arithmetic you have already done. A database that sees 1% of the traffic sees 100% of it when the cache is empty, a hundred times its normal load. If it cannot carry that, it slows or fails; requests time out before their answers can be cached; the cache stays cold; and [retries](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md) add more load. The system does not recover by itself.

Ways to prepare, from simple to heavy:

- **Warm it** before sending traffic, by loading the keys known to be popular.
- **Shift traffic gradually**, so the cache fills while the load is small.
- **Limit what reaches the origin**, rejecting or queueing the rest. Serving some users is better than serving none.
- **Test with the cache off**, or find out in production what your database can do alone.

When many requests miss on the same key at the same moment, they can all go to the origin together. This is a **stampede**, and [distributed caching](https://sanoy24.github.io/system-design-academy-site/distributed-caching/index.md) shows how to stop it.

## Worked example: a product page

A shop serves **2,000 product reads per second**. Its database can handle about **600** of these queries per second (an example figure that you would measure). A cache lookup takes 1 ms, a query 30 ms, so a miss costs 31 ms.

**Can it run without a cache?** No. 2,000 is more than three times 600.

**What hit ratio is needed?** The database must get at most 600 of 2,000, a miss ratio of 30%, so at least **70%** hits. Running a database at its limit means long queues, so aim for the database to stay at half: 300 queries per second, a miss ratio of 15%, **85%** hits.

**What does the user see at 85%?** 0.85 × 1 + 0.15 × 31 = **5.5 ms** on average. The p95 is still 31 ms.

**How big must the cache be?** Measure the working set. Say 20,000 different products are viewed in an hour, and most views go to a few thousand. With 2 KB per product, 20,000 entries are about 40 MB of values. Memory is not the problem here.

**What if the cache restarts?** 2,000 queries per second arrive at a database that can do 600. The other 1,400 per second pile up, over 80,000 in one minute. The design is not finished until it says what happens then: perhaps the application allows only 500 database queries at a time from this path and answers the rest with an error or a simpler page, while the cache refills.

**Is a stale price acceptable?** On the product page, perhaps for a minute. At checkout, no: read the price from the database there. One system can cache a value for one use and refuse to for another.

## When not to cache

A cache adds a second copy of the truth. That is worth it only when the gain is real.

- **Every request is different**, such as a search with free text and filters. The hit ratio will be near zero, and every request pays for a lookup on top of the query.
- **The data must be exactly current**: an account balance used to approve a payment, stock at the moment of sale. Read the origin, inside a [transaction](https://sanoy24.github.io/system-design-academy-site/transactions/index.md).
- **Writes are as common as reads.** Copies are thrown away before anyone uses them.
- **The origin is already fast enough and has room.** A lookup by primary key, answered from the database's memory, may need no cache for years. Measure first.
- **The real problem is a bad query.** A [missing index](https://sanoy24.github.io/system-design-academy-site/indexing/index.md) is better fixed than hidden. A cache would still send the slow query on every miss.

Amazon's engineers [advise](https://aws.amazon.com/builders-library/caching-challenges-and-strategies/) being sceptical of what a cache will bring, and describe services that grew "addicted" to theirs: the database was scaled down, and could no longer survive without the cache.

## Trade-offs

| Choice | You gain | You pay |
|---|---|---|
| Bigger cache | Higher hit ratio | Memory, with shrinking returns |
| Longer TTL | Fewer misses | Copies stay stale longer |
| In-process | Fastest hit, nothing to run | Copies differ, lost on restart |
| Shared server | One copy, survives deploys | Network trip, one more dependency |
| Caching at all | Speed and spare capacity | Staleness and cold-start risk |

## In real systems

**Facebook** described using memcache as a [demand-filled look-aside cache](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf), which is the cache-aside arrangement above, in front of its databases. The paper says users consume an order of magnitude more content than they create, so the load is mostly reads. It also describes the cold-cache problem: when a new cluster came online its hit ratio was very poor, so they let it fill from an already warm cluster instead of from the databases.

**Amazon's** article on [caching challenges](https://aws.amazon.com/builders-library/caching-challenges-and-strategies/) recommends monitoring hits, misses, cache size and the requests sent to the dependency, and load-testing the service with caching turned off to check that the protections really work.

**Python's** `lru_cache`, used above, is a complete small in-process cache in the standard library, with `cache_info()` to report hits and misses, and `cache_clear()` to empty it.

## Common mistakes

**Watching the hit ratio and not the origin's load.** A small fall in one is a large rise in the other.

**Judging by the average.** The misses are still there in the p99.

**A key that leaves something out.** If the answer depends on the user, the language or the currency, the key must too. A page cached under `page:basket` without the user's id shows one person's basket to another.

**No size limit.** The dictionary that was fine in testing takes the server down after a week.

**Depending on the cache to stay alive.** Plan for it empty, and for it unreachable.

**Treating the cache as storage.** Writing something only to the cache means losing it at the next eviction or restart.

**Caching errors by accident.** If a failed query returns an empty list and you keep it, the failure lasts as long as the copy.

## Exercises

### 1. Compute

A cache answers in 2 ms. The origin takes 80 ms. The hit ratio is 92% and the service handles 5,000 reads per second. What is the average latency, what load reaches the origin, and what changes if the ratio falls to 84%?

<details><summary>Solution</summary>

A miss costs 2 + 80 = 82 ms.

At 92%: 0.92 × 2 + 0.08 × 82 = 1.84 + 6.56 = **8.4 ms**, and the origin gets 5,000 × 0.08 = **400** per second.

At 84%: 0.84 × 2 + 0.16 × 82 = 1.68 + 13.12 = **14.8 ms**, and the origin gets 5,000 × 0.16 = **800** per second.

The hit ratio fell by 8 points, and the origin's load doubled.

</details>

### 2. Is it worth it

For each, say whether you would cache, and why: (a) a list of countries for a form; (b) search results for free-text queries; (c) the number of seats left, used to confirm a booking; (d) a user's profile shown on every page they visit.

<details><summary>Solution</summary>

- (a) Yes. It hardly ever changes and everybody asks for it. Even a local copy is fine.
- (b) Mostly no, since queries rarely repeat. If measurement shows that a few searches are very common, cache those only.
- (c) No for the confirmation: it must be exact, so check in the database. A slightly old number may be fine for the list of shows.
- (d) Yes, keyed by user id, and removed or given a short TTL when the user edits the profile, so that they see their own change.

</details>

### 3. Change the workload

In `locality.py`, predict what happens with weights `1 / rank ** 2` instead of `1 / rank`, then run it.

<details><summary>Solution</summary>

The skew is much stronger, so small caches do far better. With `weights = [1 / rank ** 2 ...]` in `skewed`, the first few products receive most requests: in a run with Python 3.13, the skewed column starts at 90.8% with only 10 entries and reaches 99.0% with 100. The uniform column does not change. **The more skewed the traffic, the smaller the cache you need.**

</details>

### 4. Give the workers a TTL

In `twoworkers.py`, make each cached price expire after 2 seconds, using `time.monotonic()`. Then add a pause of 3 seconds after the price change. What does worker 1 answer, and what has not been solved?

<details><summary>Solution</summary>

Store a pair and check the time:

```python
import time

entry = cache.get(name)
if entry and time.monotonic() < entry[1]:
    ...                        # hit: entry[0] is the price
else:
    ...                        # miss: read the database, then
    cache[name] = (price, time.monotonic() + 2)
```

After the pause, worker 1 misses and answers 25. Not solved: for up to 2 seconds after a change, workers still disagree, a restart still loses everything, and each process still loads each key itself. A TTL **bounds** staleness. It does not remove it.

</details>

## Check your understanding

```quiz
? A cache's hit ratio falls from 99% to 97%. The request rate is unchanged. What happens to the load on the database?
- It rises by about 2% :: The hit ratio fell by 2 points, but the database sees the misses, and those grew from 1 in 100 to 3 in 100.
+ It triples :: Yes. The miss ratio went from 1% to 3%, so three times as many reads arrive.
- It doubles :: That would be a miss ratio going from 1% to 2%.
- It stays nearly the same, since most requests still hit :: Most requests do, but the database never sees those.
! Compute the miss ratio before and after.
@ miss ratio

? A hit takes 1 ms, a miss 41 ms in total, and 90% of reads hit. What is the average latency?
+ 5 ms :: Yes. 0.9 × 1 + 0.1 × 41 = 0.9 + 4.1.
- 4.1 ms :: That counts only the misses' share and leaves out the hits.
- 21 ms :: That would be a hit ratio of one half.
- 37 ms :: That swaps the two shares.
@ average latency

? With a 95% hit ratio, what does the p99 latency show?
- The hit time, because nearly all requests are hits :: Only 95 in 100 are. The slowest 5 are misses.
- A mix of 95% of the hit time and 5% of the miss time :: That is an average. A percentile is the latency of one particular request in the sorted list.
+ A miss :: Right. Misses are 5% of requests, more than the slowest 1%, so the 99th percentile falls among them.
- Nothing useful, since percentiles ignore caches :: Percentiles describe whatever latencies occurred.
@ percentiles

? A job reads 1,000 rows one after another, then starts again. The cache holds 900 and evicts the least recently used. What hit ratio do you expect after the first pass?
% Scenario
- About 90%, since the cache holds 90% of the rows :: Which 90% matters. LRU keeps the rows just read, not the rows about to be read.
- About 10% :: No row survives long enough to be read again.
+ 0% :: Yes. Each row is thrown out before its turn comes round again. The working set is bigger than the cache.
- 50% :: There is no reason for half to survive.
! When is row 1 evicted, and when is it next wanted?
@ working set

? A service runs as 30 processes, each with its own in-process cache. After a user changes their name, some pages show the old one and some the new one. Why?
% Debugging
+ Each process keeps its own copy, and only some have refreshed theirs :: Right. Which name appears depends on which process serves the request.
- The database returns different names to different connections for hours :: A committed change is visible to new reads. The old value comes from the copies.
- The load balancer is caching the database rows :: It forwards requests. The copies described here are in the processes.
- The processes share a cache that is half updated :: They share nothing. That is exactly the problem.
@ local cache

? Which of these is the best reason not to add a cache?
- The data changes a few times a day :: Data that changes rarely is a good candidate.
- Some items are far more popular than others :: Skew is what makes a small cache effective.
- The database is near its limit :: That is a common reason to add one, with care about the cold start.
+ Almost every request asks for something no one has asked before :: Yes. Nothing kept is used again, so each request just pays for an extra lookup.
@ when not to cache

? A shared cache is restarted at the busiest hour. The database, which normally handles 2% of reads, stops responding, and the site stays down. What describes this?
% Scenario
- A stale read :: Staleness is an old value. Here there are no values at all.
- Spatial locality failing :: Nearby data has nothing to do with it.
+ A cold cache sent the whole load to an origin that could not carry it :: Right. That is 50 times its usual load, and failed requests cannot fill the cache again.
- An eviction policy problem :: Nothing was evicted by policy. The cache was emptied by the restart.
@ cold cache

? A page is cached under the key `dashboard`. It shows the signed-in user's orders. What is wrong?
% Debugging
! Which things does the content depend on?
= The key leaves out something the content depends on: **who is asking**. The first user to miss fills the entry with their orders, and every later user is shown them. This is a data leak, not only a bug. The key must include the user's id (and anything else that changes the output, such as language), or the personal part must not be cached.
@ cache keys

? A program must give correct answers even when its cache is empty. Why is that rule worth stating, and what breaks it?
= A cache may lose any entry at any time, by eviction, expiry, restart or failure. If the program only works when an entry is there, those normal events become errors or lost data. It is broken by writing data **only** to the cache, and, in a quieter way, by an origin that can no longer carry the traffic alone, so that an empty cache means an outage.
@ cache correctness
```

## Summary

- A **cache** keeps copies close to the asker to save **time** and to save the **origin** work. A **hit** is answered from the copy; a **miss** pays for the lookup and the origin.
- Average latency is h × hit time + (1 − h) × miss time. The origin's load follows the **miss ratio**, so 99% to 98% doubles it. Percentiles improve only when misses are rarer than the part they measure.
- Caches work because of **locality** and skewed popularity. A cache should hold the **working set**.
- An **in-process cache** is fastest, but each process has its own copy, a restart empties it, and it must be bounded.
- A copy can be **stale**. A **cold cache** can overwhelm the origin. Both are part of the design, not surprises.

You now know when to keep a copy. But the cache is small and the data changes, so two questions remain: when should a copy be thrown away because it is old, and which copy should go when there is no room? Those are [expiration and eviction](https://sanoy24.github.io/system-design-academy-site/eviction/index.md), next.

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can explain what a hit and a miss are, and why a miss costs more than no cache
I can compute average latency and origin load from a hit ratio
I can explain why the miss ratio decides the load on the origin
I can describe temporal and spatial locality and why skew makes small caches useful
I can estimate the cache size needed from a working set
I can list what an in-process cache loses and where its copies disagree
I can say what happens to my system when the cache is empty
I ran both programs and can explain their output
I can give three cases where caching is the wrong choice
```
