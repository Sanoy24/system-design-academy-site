# Expiration and Eviction

> Expiration and eviction kept apart. LRU, LFU and FIFO by hand, the traffic that defeats each, and how an LRU cache runs in constant time.

Source: https://sanoy24.github.io/system-design-academy-site/eviction/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> A cache is only as good as what it keeps. Expiry removes what is too old, eviction removes something to make room.

A team adds a cache with room for 100,000 products and the database grows quiet. Weeks later, a nightly job starts reading every product once to build a report. Each morning the site is slow for half an hour, although the job finished before dawn and the cache is full.

The cache is full of the wrong things. The report touched every product once, and each one pushed out something that customers wanted. Nothing broke. The cache did exactly what it was told about what to keep. So what should it have been told?

## What you will learn

A copy leaves a cache for one of two reasons: it is **too old to trust**, or there is **no room** for it. This chapter is about both decisions.

By the end you should be able to:

- Tell expiration from eviction, and choose a time to live.
- Explain lazy and active expiration, and why many copies expiring together is dangerous.
- Apply LRU, LFU and FIFO by hand, and say which traffic defeats each.
- Explain how LRU works in constant time with a hash map and a linked list.
- Describe how real systems approximate these policies.
- Compare policies by replaying a trace, with the unreachable best as a yardstick.

You need [why caching works](https://sanoy24.github.io/system-design-academy-site/caching-basics/index.md): hit ratio, miss ratio and the working set.

## Start with a fridge

A kitchen has a fridge of limited size. Food leaves it for two different reasons. Milk has a date on it, and after that date you throw it out even if there is plenty of room. And when the shopping arrives and the shelves are full, something has to go, even if it is still good.

The first is expiration. The second is eviction. For the second you need a rule: throw out what has been there longest, what you have not touched for longest, or what you rarely use.

The comparison breaks in one place. You can smell milk that has turned. A cache cannot tell whether its copy is still right; it can only look at how old it is.

## Two different removals

| | Expiration | Eviction |
|---|---|---|
| Question | Is the copy too old? | Which copy must make room? |
| Triggered by | Time | A full cache |
| Set by | A time to live | A policy such as LRU |
| Protects | Freshness | Memory |

A cache usually has both. A copy can expire in a cache that is nearly empty, and a copy written a second ago can be evicted from a cache that is full. If your hit ratio is low, find out which of the two is removing your keys, because the cures are different: a longer TTL for one, more memory or a better policy for the other.

## Time to live

A **time to live** (TTL) is the period for which a copy may be used. A copy stored at 12:00:00 with a TTL of 60 seconds is **expired** from 12:01:00.

The TTL limits how **stale** an answer can be. If a price changes right after being cached, readers see the old price for up to one TTL. That is the whole guarantee, and it is a useful one: it needs no message from whoever changed the data. It also covers mistakes. If your code forgets to remove a copy after a write, the TTL removes it in the end.

One detail matters. An **absolute** TTL counts from when the copy was stored. A **sliding** TTL starts again on every read. A sliding TTL suits sessions, which should end after a period of inactivity. It is wrong for cached data: a popular key is read constantly, so it would never expire and could stay stale for ever.

### Lazy and active expiration

When a copy's time is up, who removes it?

- **Lazy expiration:** nobody watches the clock. When a request asks for the key, the cache checks the time, and if the copy is expired it removes it and reports a miss. It is simple and costs nothing until the key is touched. But a key that is never asked for again stays in memory, taking room from live ones.
- **Active expiration:** the cache also works in the background, looking for expired copies and removing them, whether or not anyone asks.

Redis, for example, [does both](https://redis.io/docs/latest/commands/expire/): a key is removed when a client tries to read it after its time, and periodically Redis tests a few keys at random among those that have a TTL and deletes the expired ones. Its [configuration file](https://github.com/redis/redis/blob/8.12/redis.conf) says the default effort tries to keep expired keys below ten percent of the keys in memory. So an expired key is never returned, but its memory may be freed a little later.

Checking a sample is a trade. Looking at every key with a TTL would free memory at once and spend much processor time doing it.

### Many copies, one moment

Suppose a cache is warmed after a restart: 10,000 popular keys, all loaded in the same second, all with a TTL of 300 seconds. Five minutes later they all expire in the same second, and 10,000 misses reach the database together. It happens again five minutes after that.

**Jitter** is a small random amount added to or taken from each TTL, so that copies stored together do not expire together. (You met jitter for [retries](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md); the idea is the same.) The program below counts the reloads of 10,000 busy keys in each second of an hour. Save as `jitter.py`:

```python
import random
from collections import Counter

KEYS, TTL, HOUR = 10_000, 300, 3600

def reloads(spread, seed=1):
    """Keys all filled at time 0 and in constant demand, so each is
    reloaded as soon as it expires. Returns reloads in each second."""
    rng = random.Random(seed)
    per_second = Counter()
    for _ in range(KEYS):
        time = 0
        while True:
            time += rng.randint(TTL - spread, TTL + spread)
            if time >= HOUR:
                break
            per_second[time] += 1
    return per_second

print(f"{'jitter':<8}{'total':>8}"
      f"{'busiest second':>16}{'last 5 min':>12}")
for spread in (0, 3, 30):
    count = reloads(spread)
    late = max(count[t] for t in range(HOUR - 300, HOUR))
    print(f"{spread:>3} s   {sum(count.values()):>8}"
          f"{max(count.values()):>16}{late:>12}")
```

With Python 3.13 and the fixed seed it prints:

```text
jitter     total  busiest second  last 5 min
  0 s     110000           10000       10000
  3 s     114755            1473         574
 30 s     114941             195          87
```

The `jitter` column is the amount added or taken away: 30 s means each TTL is between 270 and 330 seconds. The last column is the busiest second in the final five minutes.

The **total** work is about the same in all three rows (it differs a little because some keys fit one more reload into the hour). What changes is the **peak**. Without jitter the database is idle for five minutes and then receives 10,000 queries at once, for ever. With 10% jitter, the worst second of the hour has 195, and by the end it has 87. The average is about 33 (10,000 keys ÷ 300 s), and each cycle spreads the keys further.

Jitter spreads **different** keys. It does not help when thousands of requests want the **same** expired key at once. That is a stampede, and [distributed caching](https://sanoy24.github.io/system-design-academy-site/distributed-caching/index.md) deals with it.

### Choosing a TTL

There is no correct number, only a trade you can reason about.

1. **How stale may the answer be?** Ask what happens when a user sees an old value. A product description can be an hour old. A price perhaps a minute. A permission that has been taken away, perhaps not at all.
2. **What load can the origin take?** A key in constant demand is reloaded about once per TTL. With 50,000 active keys and a TTL of 60 s, that is about 830 queries per second from expiry alone. At 600 s it is 83.
3. **How often does the data change?** A TTL far shorter than the time between changes mostly reloads identical values.
4. **Measure.** Watch the hit ratio and the number of expirations, then adjust.

If the data must change at once, a TTL alone is not enough. The writer must remove or update the copy, which is harder than it looks: see [cache invalidation](https://sanoy24.github.io/system-design-academy-site/invalidation-consistency/index.md).

Amazon's engineers also describe [two limits](https://aws.amazon.com/builders-library/caching-challenges-and-strategies/): a **soft TTL**, after which the client tries to refresh the value, and a later **hard TTL**, until which it may keep using the old value if the origin does not answer. The staleness rule bends for a short time so that an outage of the origin does not become an outage of the service.

## Choosing a victim

When the cache is full and a new copy arrives, one must go. The rule is the **eviction policy**, and the chosen copy is the **victim**. A policy is a guess about the future from the past.

- **FIFO** (first in, first out) evicts the copy **stored** longest ago. Reads change nothing.
- **LRU** (least recently used) evicts the copy **used** longest ago. It bets on temporal locality.
- **LFU** (least frequently used) evicts the copy used the **fewest times**. It bets that popular things stay popular.
- **Random** evicts any copy. It needs no bookkeeping at all, and does better than you might expect.

### By hand

The cache holds 3 entries. The requests are A B C A D A B C D. In each row you see whether the request hit, and if not, what was dropped.

| Request | FIFO | LRU | LFU |
|---|---|---|---|
| A, B, C | three misses | three misses | three misses |
| A | hit | hit | hit |
| D | miss, drop A | miss, drop B | miss, drop B |
| A | miss, drop B | **hit** | **hit** |
| B | miss, drop C | miss, drop C | miss, drop C |
| C | miss, drop D | miss, drop D | miss, drop D |
| D | miss, drop A | miss, drop A | miss, drop B |
| Hits | 1 of 9 | 2 of 9 | 2 of 9 |

Look at the first request for D. FIFO threw out A because A arrived first, although A had just been used. LRU remembered the use. Now look at the last request: LRU dropped A, which had been used three times, because it was quiet for a moment. LFU kept A and dropped B.

LFU also needs a tie rule. Here, among copies with equally few uses, the one used longest ago goes. LFU here counts uses only while the copy is in the cache, so a copy that returns starts again at 1.

### See them differ

Run the simulation from the last chapter again, now changing the policy.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/eviction/*

Say what you expect before you run each line. Changing a setting starts again. Keep TTL off.

1. Set **Slots** to 3, leave the policy on LRU, and press **A**, **B**, **C**, **A**, **D**. Which keys remain? *(A, C and D. B was used longest ago.)*
2. Switch to **FIFO** and press the same keys. *(B, C and D. A was stored first, and reading it did not save it.)*
3. Set **Slots** to 4 and **Pattern** to Scan, which mixes reads of two popular keys with one pass over six others, then repeats. Press **Run 40** under each policy. *(LRU 8 hits, FIFO 8, LFU 14.)*
4. Set **Pattern** to Shift: two keys are popular for 12 reads, and then three different ones. Press **Run 40** under each. *(LRU 35, FIFO 35, LFU only 10.)*

Step 3 shows LFU protecting popular keys. Step 4 shows the price: the old favourites keep their high counts, and the new ones take turns being thrown out.

### What defeats each policy

**Scan pollution** is what happened to the report job in the opening. A **scan** reads many items once each. Under LRU, each one becomes the most recently used and pushes out something useful, and then is never read again. A table export, a search engine crawling every page or a backup can do this.

**Loops** slightly larger than the cache defeat LRU and FIFO completely. The textbook [Operating Systems: Three Easy Pieces](https://pages.cs.wisc.edu/~remzi/OSTEP/vm-beyondphys-policy.pdf) gives the case: with room for 49 pages, looping over 50 gives a 0% hit ratio, and random eviction does better.

**Old popularity** defeats plain LFU. A key read a million times last week keeps its count after everyone has lost interest. Practical LFU therefore **ages** the counts, reducing them over time.

## LRU in constant time

A program that evicts must find the victim quickly. The obvious LRU stores a "last used" time with each entry and searches all entries for the oldest. With a million entries, every eviction looks at a million of them.

The usual design takes the same small number of steps at any size, written **O(1)**. It combines two structures:

- A **hash map** (a `dict` in Python) from key to a node. It finds an entry at once.
- A **doubly linked list** of those nodes, ordered by last use. Each node holds a pointer to the one before it and the one after it.

```mermaid
flowchart LR
  C["C<br/>newest"] <--> A["A"] <--> B["B<br/>oldest, next victim"]
```

Suppose A is read.

1. The map finds A's node without searching the list.
2. A is taken out: C's "next" is set to B, and B's "previous" to C. Because the node knows both neighbours, no search is needed. This is why the list is **doubly** linked.
3. A is put in at the newest end, by changing the pointers around that position. The order is now A, C, B.

Now D arrives and the cache is full. The victim is whatever sits at the oldest end, B. It is unlinked and removed from the map, and D goes in at the newest end. The order is D, A, C.

FIFO is the same structure where step 2 and 3 are never done. LFU can also be O(1), by keeping one such list for each use count and remembering the lowest count in use.

The Python version of [`lru_cache` in the standard library source](https://github.com/python/cpython/blob/3.13/Lib/functools.py) is built this way: a dictionary plus a circular doubly linked list, with a lock around the pointer changes. (CPython normally runs an equivalent written in C.) The lock is needed because **a read changes the list**. That is a real cost: with many processor cores, threads queue for the lock even when they only want to read.

Now build it. In this lab you write a `Cache` class with a capacity, a TTL with lazy expiry and a clock you can fake in tests, O(1) LRU and then LFU, statistics, thread safety, and a comparison on three kinds of traffic.

*Lab for this chapter: https://sanoy24.github.io/system-design-academy-site/lab/cache-eviction/index.md*

## How real systems approximate

Exact LRU spends memory on two pointers per entry and needs a lock on every read. Large systems mostly use something cheaper that behaves almost as well.

### Sampled LRU

Redis does not keep a list. To evict, it [samples a few keys at random](https://redis.io/docs/latest/develop/reference/eviction/) and evicts the one among them that has been idle longest, keeping a pool of good candidates between rounds. The default sample is 5 (`maxmemory-samples`). A larger sample is closer to true LRU and costs more processor time.

Its LFU mode also approximates: it keeps a tiny **probabilistic counter** per key, which grows more slowly as it gets larger, and which **decays** as time passes, so old popularity fades.

### CLOCK

**CLOCK** gives each entry one "used" bit and arranges the entries in a circle with a hand pointing at one. A read just sets the bit: no list to reorder. To evict, look at the entry under the hand. If its bit is set, clear it and move on. If not, it is the victim. An entry that was used since the hand last passed gets a second chance.

PostgreSQL manages its [buffer pool](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md) with a [variation](https://github.com/postgres/postgres/blob/REL_18_STABLE/src/backend/storage/buffer/README) called clock sweep, using a small usage counter in place of one bit. It also defends against scans directly: a large sequential scan is given a small ring of buffers that it reuses, so that it cannot push everything else out.

### Admission

Eviction asks "who leaves?". **Admission** asks "should the newcomer come in at all?". A key seen once may not deserve the place of a key seen fifty times. Scans and one-off requests are then turned away at the door.

- **TinyLFU** keeps a compact, approximate record of how often keys have been requested recently, including keys not in the cache, and [admits a newcomer only if it is worth more than the victim](https://arxiv.org/abs/1512.00727). The Java library Caffeine uses [W-TinyLFU](https://github.com/ben-manes/caffeine/wiki/Efficiency): a small LRU area where every new key starts, then this admission test before the large main area.
- **S3-FIFO** uses only [three FIFO queues](https://s3fifo.com/): a small one (about 10% of the cache) for new objects, a main one for those that are reused, and a "ghost" queue that remembers the keys, not the values, of recent rejects. A hit only increases a two-bit counter, so reads need no lock and no reordering.

The lesson to take away is not the names. Recency and frequency each fail on some traffic, and strong modern policies combine them and filter out what is used only once.

## The best that is possible

Which policy could never be beaten? The one that evicts the entry **whose next use is furthest in the future**. This is **Belady's optimal algorithm**, often called MIN, and [it gives the fewest possible misses](https://pages.cs.wisc.edu/~remzi/OSTEP/vm-beyondphys-policy.pdf). It assumes every item has the same size and cost.

No running system can use it, since it must know the future. On a **trace**, a recorded list of requests, the future is known, so it serves as a yardstick: it tells you how much a better policy could still gain, and when only a bigger cache would help.

The program below replays four made-up traces with a cache of 100 entries. It searches every entry on each eviction, which is slow and fine for measuring. Save as `policies.py`:

```python
import random

def hit_ratio(trace, size, policy):
    cache = {}                # key -> [stored, last used, times used]
    # Where each key is asked for next, needed by "optimal" only.
    later, next_use = {}, [0] * len(trace)
    for i in range(len(trace) - 1, -1, -1):
        next_use[i] = later.get(trace[i], len(trace))
        later[trace[i]] = i
    upcoming, hits = {}, 0
    # The entry with the smallest rank is evicted.
    rank = {
        "fifo": lambda k: cache[k][0],
        "lru": lambda k: cache[k][1],
        "lfu": lambda k: (cache[k][2], cache[k][1]),
        "optimal": lambda k: -upcoming[k],     # needed furthest ahead
    }[policy]
    for now, key in enumerate(trace):
        if key in cache:
            hits += 1
            cache[key][1] = now
            cache[key][2] += 1
        else:
            if len(cache) >= size:
                del cache[min(cache, key=rank)]  # scans every entry
            cache[key] = [now, now, 1]
        upcoming[key] = next_use[now]
    return hits / len(trace)

def popular(rng, count, keys, first=0):
    weights = [1 / rank for rank in range(1, keys + 1)]
    return rng.choices(range(first, first + keys), weights, k=count)

rng = random.Random(7)
skewed = popular(rng, 20_000, 1000)
loop = list(range(110)) * 100                # 110 keys, over and over
scans, shifting = [], []
for n in range(10):                    # popular keys, then 200 others
    scans += popular(rng, 1800, 500) + list(range(5000 + n * 200,
                                                  5200 + n * 200))
    shifting += popular(rng, 2000, 500, first=n * 500)

print(f"{'trace':<10}{'fifo':>7}{'lru':>7}{'lfu':>7}{'optimal':>9}")
for name, trace in [("skewed", skewed), ("scans", scans),
                    ("loop", loop), ("shifting", shifting)]:
    row = [hit_ratio(trace, 100, p)
           for p in ("fifo", "lru", "lfu", "optimal")]
    print(f"{name:<10}" + "".join(f"{r:>7.1%}" for r in row[:3])
          + f"{row[3]:>9.1%}")
```

```text
trace        fifo    lru    lfu  optimal
skewed      52.3%  57.8%  64.9%    75.5%
scans       54.4%  59.0%  65.6%    74.1%
loop         0.0%   0.0%   0.0%    90.0%
shifting    60.3%  65.3%  25.8%    78.2%
```

Reading it:

- LRU beats FIFO on all three traces where either scores anything: remembering use pays.
- LFU wins while popularity is stable, and collapses when it shifts.
- On the loop all three real policies score nothing, although 90% was possible by keeping 99 keys still and letting the rest pass through. An admission policy can approach that.
- Even on the friendly trace, the best real policy is about 10 points below optimal.

These traces are invented. They show the behaviour of each policy, not what your service would get. **Replay your own traffic** before choosing.

## Worked example

A cache for product pages has room for 200,000 entries. Traffic is 3,000 reads per second, and in an hour about 150,000 different products are viewed.

**Does the working set fit?** Yes, 150,000 is under 200,000. In a normal hour eviction should be rare, and the policy hardly matters. Choose LRU and move on.

**TTL.** Prices may be 2 minutes old on a product page. Choose 120 s with ±10% jitter, so 108 to 132 s. If 30,000 products are in steady demand, expiry causes about 30,000 ÷ 120 = 250 reloads per second, which the database must handle all day.

**The nightly report** now reads all 2 million products. That is ten times the cache. Under plain LRU the whole cache is replaced, and the morning starts nearly cold: at 3,000 reads per second, even a few minutes at a low hit ratio is a heavy load.

Three remedies, cheapest first. The report should **not use the cache at all**: read the database directly, or a [replica](https://sanoy24.github.io/system-design-academy-site/replication/index.md). If it must go through the same code, let it read copies that exist but **not insert** on a miss. Or use a policy with admission or scan resistance, so that keys read once cannot push out keys read often.

The first remedy is the best, and needs no clever algorithm. Know your scans.

## Trade-offs

| Policy | Good at | Weak at |
|---|---|---|
| FIFO | Cheapest; reads change nothing | Evicts popular old entries |
| LRU | Follows changing interest | Scans and large loops |
| LFU | Stable popularity, scans | Shifts, unless counts age |
| Random | No bookkeeping, no worst-case pattern | Ignores all history |
| With admission | Scans and one-off keys | More machinery to understand |

| TTL | Short | Long |
|---|---|---|
| Staleness | Small | Large |
| Origin load | Higher | Lower |
| Forgotten invalidation | Fixed quickly | Visible for long |

## In real systems

**Redis** offers several [eviction policies](https://redis.io/docs/latest/develop/reference/eviction/) and expires keys both lazily and actively. Its settings are in [the next chapter](https://sanoy24.github.io/system-design-academy-site/redis/index.md).

**PostgreSQL** uses clock sweep for its buffers, with a separate small ring for large scans, so that one query cannot empty the cache for all the others.

**Caffeine**, a widely used Java cache library, and systems that have adopted **S3-FIFO**, show the move away from pure LRU towards policies with admission.

## Common mistakes

**No TTL because "we invalidate on writes".** One missed path, a script or a manual fix in the database, and the copy is wrong for ever.

**The same TTL for everything, loaded together.** Add jitter.

**A sliding TTL on cached data.** Popular keys never refresh.

**Confusing expired with evicted.** Raising the memory limit does not help when keys are expiring.

**Choosing LFU without ageing.** It looks excellent until the traffic changes.

**Blaming the policy when the cache is too small.** If the working set does not fit, no policy saves you. If it fits easily, any policy works.

**Letting batch jobs read through the cache.** They are scans.

## Exercises

### 1. Trace it

A cache of 3 entries, LRU. Requests: 1 2 3 4 1 2 5 1 2 3. Count the hits. Then do the same for FIFO.

<details><summary>Solution</summary>

LRU: 1, 2, 3 miss. 4 misses and drops 1. 1 misses and drops 2. 2 misses and drops 3. 5 misses and drops 4. 1 **hits**. 2 **hits**. 3 misses and drops 5. **2 hits.**

FIFO: the same until 5, which drops the oldest arrival, 4. Then 1 and 2 hit, and 3 misses. **2 hits** as well. On short sequences the policies often agree; differences come from longer patterns.

</details>

### 2. Which TTL

A service caches a user's permissions for 10 minutes. An administrator removes someone's access. What happens, and what would you change?

<details><summary>Solution</summary>

The person keeps access for up to 10 minutes: the full 10 if the entry was cached just before the change. With a local copy in each process, some servers refuse them while others still let them in. Decide how long that is acceptable, with whoever owns security. Options: a much shorter TTL; removing the cached entry when permissions change (and keeping a TTL as a safety net); or not caching the check for sensitive actions.

</details>

### 3. Expiry load

A cache holds 600,000 keys in constant demand with a TTL of 5 minutes. How many reloads per second does expiry cause? What happens to that number with ±15 s of jitter?

<details><summary>Solution</summary>

600,000 ÷ 300 = **2,000 per second** on average. Jitter does not change the average. It changes the **peak**: without it, keys loaded together stay together and can arrive as hundreds of thousands in one second.

</details>

### 4. Protect against the scan

In `policies.py`, add a policy of your own to beat LRU on the `scans` trace. One idea: evict entries used only once before any entry used twice or more, and among each group, the one used longest ago.

<details><summary>Solution</summary>

Add one line to `rank`:

```python
"once": lambda k: (cache[k][2] > 1, cache[k][1]),
```

and add `"once"` to the policies that are printed (the header too). Entries read once now leave first, so the scan cannot displace popular keys. In a run with Python 3.13 it scored 66.1% on `scans`, against 59.0% for LRU. On `shifting` it scored only 39.9%, against 65.3%, because old entries used twice stay ahead of every new one: the same weakness as LFU, in a smaller form. Real designs limit how long an entry stays protected.

</details>

## Check your understanding

```quiz
? A cache is far from full, yet a key that was there a minute ago is now a miss. Which is the likeliest cause?
+ Its time to live ran out :: Right. Expiration depends on time, not on space.
- LRU evicted it to make room :: Eviction happens when space is needed, and there is plenty.
- LFU evicted it because it was rarely used :: No policy needs a victim while there is room.
- A large scan by another job pushed it out of the cache :: A scan removes entries by filling the cache, which has not happened.
! What are the two ways a copy leaves a cache?
@ expiry and eviction

? A cache of 3 entries uses FIFO. After A, B, C, A, D, which entry has gone?
- B, the one used longest ago :: That is what LRU would do.
- C, the least used :: B and C were each used once, and FIFO does not count uses.
+ A, although it was just read :: Yes. FIFO looks only at when a copy was stored, and A was first.
- None, since A was a hit :: The hit did not add room, so D still needs a victim.
@ FIFO

? A search engine's crawler visits every page of a shop once. Afterwards, real customers see many misses. What is this?
% Scenario
- A stampede of requests for one key :: That is many requests for the same missing key at once.
+ Scan pollution :: Yes. Items read once pushed out items that are read often.
- Lazy expiration :: Expiry removes old copies. The problem here is which copies took their places.
- A thundering herd after a restart :: Nothing restarted.
@ scan pollution

? A news site uses LFU without ageing. Why might yesterday's front page still be cached while today's is missing?
+ Its use count is far higher than that of any new article :: Right. A new article starts at 1 and is the obvious victim, however hot it is now.
- LFU always evicts whichever entry arrived most recently :: It evicts the lowest count, which new entries happen to have.
- Yesterday's articles were used more recently :: LFU looks at counts, not recency.
- The entries never received a TTL, so LFU ignores them :: A TTL has no part in the choice of victim here.
@ LFU

? Why does an O(1) LRU need a doubly linked list rather than a singly linked one?
- To read the list from both ends at once :: One traversal direction would be enough for that.
- To keep the keys sorted :: The order is by time of use, not by key.
+ To remove a node from the middle without searching :: Yes. The node knows the neighbour before it, so both can be joined directly.
- To let two threads update the list safely :: A second pointer does nothing for safety. A lock or another design does.
@ LRU structure

? 10,000 keys are loaded in the same second, each with a TTL of exactly 60 s, and all are popular. What does the database see?
% Debugging
- A steady load of about 167 queries in every second of the minute :: That is the average. The expiries are not spread over the minute.
+ A burst of about 10,000 queries once a minute :: Right. They expire together and are reloaded together, again and again. Jitter breaks this.
- One query per minute, shared by all keys :: Each key needs its own reload.
- Nothing until the cache is full :: Expiry does not depend on fullness.
@ jitter

? A policy called optimal scores 75% on your trace, your LRU cache scores 58%. What does this tell you?
- The LRU cache has a bug, since a correct one would reach the same score :: A gap to optimal is normal, since optimal knows the future.
- You can reach 75% by switching to LFU :: No real policy is promised to reach the bound.
+ A better policy could gain at most 17 points at this size :: Yes. Beyond that, only a larger cache or different traffic helps.
- The cache is large enough :: The comparison is at one fixed size and says nothing about whether that size is right.
@ optimal replacement

? Redis is configured with LRU eviction. How does it choose a victim?
- It keeps every key in a linked list and takes the oldest :: That is exact LRU, which Redis avoids to save memory.
+ It samples a few keys and evicts the idlest among them :: Right. It is an approximation, with a pool of candidates and a configurable sample size.
- It evicts the key with the shortest TTL :: That is a different policy, `volatile-ttl`.
- It picks a random key and evicts it at once :: That is the random policy. LRU compares several before choosing.
@ approximation

? Explain the difference between lazy and active expiration, and what goes wrong with only the lazy kind.
= **Lazy** expiry checks the time when a key is requested, and removes it then. **Active** expiry searches in the background and removes expired entries whether or not anyone asks. With only the lazy kind, an entry that is never requested again stays in memory for ever, taking room, so that a full cache may evict a live entry while dead ones remain.
@ lazy and active expiry

? A nightly export reads all 5 million users through the same cache that serves the website. The morning is slow. Propose a fix and say why.
% Design challenge
! Does the export benefit from the cache at all?
= The export reads each user once, so it gains nothing from the cache and destroys what the website had in it (scan pollution). Best: the export reads the database or a replica **directly**. If it must use the same code path, make it **not insert** on a miss. A policy with admission or scan resistance is a further defence, but it is better not to create the problem.
@ scan pollution
```

## Summary

- **Expiration** removes a copy that is too old; **eviction** removes one to make room. Find out which is causing your misses.
- A **TTL** bounds staleness and repairs missed invalidations. Use **jitter** so that copies do not expire together.
- **Lazy** expiry checks on access; **active** expiry also sweeps in the background.
- **FIFO** ignores use, **LRU** follows recency and suffers from scans, **LFU** follows frequency and must age its counts.
- O(1) LRU is a hash map plus a doubly linked list. Real systems sample, use CLOCK, or add **admission**.
- **Belady's optimal** is the yardstick. Compare policies by replaying your own traffic.

So far the cache has been a structure inside one program. Shared by many programs, it becomes a server with its own data structures, its own memory limit and its own ways to lose data. The most used one is [Redis](https://sanoy24.github.io/system-design-academy-site/redis/index.md), next.

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can say whether a missing key was expired or evicted, and what to change in each case
I can choose a TTL and explain what staleness and load it implies
I can explain jitter, and lazy and active expiration
I can trace FIFO, LRU and LFU by hand on a short sequence
I can describe the traffic that defeats each policy
I can explain how a hash map and a doubly linked list give O(1) LRU
I can describe sampled LRU, CLOCK and admission
I finished the cache eviction lab
I ran both programs and can explain their output
```
