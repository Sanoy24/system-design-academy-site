# Lab: Build a Cache with Eviction

> Write a cache in Python: a linked list, capacity, TTL, LRU, LFU, statistics and a lock, then compare the policies on traffic.

Source: https://sanoy24.github.io/system-design-academy-site/lab/cache-eviction/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-25.

## Objective

Build an in-process cache in Python. It will hold a limited number of entries, let them expire, choose what to throw away with three different policies, count what happens, and work when many threads use it. At the end you run the policies against three kinds of traffic and see that no policy wins every time.

## Prerequisites

- [Why caching works](https://sanoy24.github.io/system-design-academy-site/caching-basics/index.md): hit, miss, hit ratio and working set.
- [Expiration and eviction](https://sanoy24.github.io/system-design-academy-site/eviction/index.md): TTL, lazy expiry, LRU, LFU and FIFO. Read up to where it sends you here.
- You should be able to read and write Python classes and dictionaries. A **thread** is one line of execution inside a program. Several threads run at the same time and share the same variables. A **lock** lets only one thread at a time through a piece of code.

## The problem

A product page reads the same popular products again and again. You want to keep them in memory. But memory is limited, prices change, and several request threads run at once.

You are given a `Cache` class that keeps everything it is given, for ever. That is a memory leak with a friendly name. Your job is to turn it into a cache.

## What you need

Python 3.10 or newer and nothing else. No packages, no Docker, no network. On macOS and Linux, type `python3` if `python` is not found.

## The files

Press **Download the lab** at the top of the page and unpack the ZIP file. Open a terminal in the `cache-eviction` folder it contains.

| File | What it is |
|---|---|
| [cache.py](https://sanoy24.github.io/system-design-academy-site/labs/cache-eviction/cache.py) | Your starting point, with `TODO` comments. You edit only this file |
| [traces.py](https://sanoy24.github.io/system-design-academy-site/labs/cache-eviction/traces.py) | Makes three kinds of traffic |
| [compare.py](https://sanoy24.github.io/system-design-academy-site/labs/cache-eviction/compare.py) | Prints the hit ratio of each policy on each kind |
| [test_cache.py](https://sanoy24.github.io/system-design-academy-site/labs/cache-eviction/test_cache.py) | The tests, one group for each step |
| [solution/cache.py](https://sanoy24.github.io/system-design-academy-site/labs/cache-eviction/solution/cache.py) | One possible answer. Open it after you have tried |

## The initial version

```bash
python cache.py
```

```text
entries: 4
stored: a b c d
hit ratio: 0.00
```

The demo asks for room for 3 entries and stores 4. All 4 are there. Nothing was counted.

## How the code is arranged

- A `Node` is one entry: key, value, expiry time and use count. It also has `prev` and `next`, so that it can be a link in a list without any extra object.
- `Cache.data` is a dictionary from key to node. It finds an entry in one step, however many there are.
- A **policy** object (`FIFO`, `LRU` or `LFU`) keeps the order in which nodes should be thrown away. The cache tells it when a node is `added`, `used` or `removed`, and asks it for a `victim` when room is needed.
- `clock` is a function that returns the time in seconds. The tests pass in a fake one, so they can move time forward without waiting.

The aim is that `get`, `set` and `delete` take about the same time with 20 entries or 20 million. This is written **O(1)**. The dictionary gives you that for finding. The policy must give it too: any loop over all entries breaks it.

## Guided steps

Run all your tests with `python test_cache.py`. On the untouched starter all 33 fail. Run one group at a time while you work. To see the same tests pass against the answer, add `--solution`.

### Step 1: a doubly linked list

You need a list where you can remove any item from the middle at once. A Python list cannot do that: removing an item means searching for it, then moving everything after it.

In a **doubly linked list** each node points at the one before and the one after. To remove a node, you make its two neighbours point at each other. No search and no moving.

The list here is a ring closed by one empty node, `self.end`. The newest node sits just after it, and the oldest just before it. The empty node means you never have to ask "is this the first one?" or "is it the last one?".

Write `push_front`, `remove` and `back`.

```bash
python test_cache.py Step1LinkedList
```

**Expected behaviour:** after pushing a, b, c, the list reads c, b, a from the front, and `back()` is a.

### Step 2: a limit, first in first out

Refuse a capacity below 1. In `FIFO`, keep the nodes in your list, and return the oldest as the victim. In `Cache.set`, when the key is new and the cache is full, remove the victim **before** adding the new node. `_remove` takes a node out of both the dictionary and the policy.

Writing over an existing key needs no new room.

```bash
python test_cache.py Step2Capacity
```

**Expected behaviour:** `python cache.py` now shows 3 entries: b, c and d.

### Step 3: time to live

`set(key, value, ttl=10)` means the entry is good for 10 seconds from now. Store `self.clock() + ttl` in `node.expires_at`. An entry is expired when the clock has **reached** that time.

Use **lazy expiry**: nothing watches the clock. When `get` finds an expired node, it removes it and treats the request as a miss. `delete` must also say `False` for an expired entry.

Decide carefully what `set` does to an existing key. Here, the new call wins completely: a new `ttl` starts a new life, and no `ttl` means it never expires. Reading an entry does not give it more time. A `ttl` of 0 or less is a `ValueError`.

```bash
python test_cache.py Step3TTL
```

**Expected behaviour:** an entry that nobody asks for stays in memory after it expires. `len` still counts it.

### Step 4: least recently used

`LRU` is `FIFO` with one difference: when a node is used, it moves to the front. Write `LRU.used`. A read and an overwrite are both uses.

```bash
python test_cache.py Step4LRU
```

One test counts the lines of your code that run, and the comparisons between keys and between entries, with 20 entries and with 2000. If the work grows with the size, it fails. It does not measure time.

**Expected behaviour:** `python cache.py` shows a, c and d, because reading `a` saved it.

### Step 5: least frequently used

`LFU` throws away the entry with the fewest uses. When several are equal, it throws away the one used longest ago.

Searching every entry for the smallest count would be too slow. Instead keep **one linked list for each use count**: a list of entries used once, a list of entries used twice, and so on, in the dictionary `self.lists`. Keep in `self.lowest` the smallest count that has a list.

- `added`: the node has 1 use. So the lowest is now 1.
- `used`: move the node from its list to the next one up. If its old list is now empty, delete it, and if that was the lowest, the lowest goes up by one.
- `removed`: take the node out of its list, and delete the list if it is empty.
- `victim`: the oldest node in the lowest list.

After `removed`, `lowest` may point at a list that no longer exists. Think about why `victim` never sees that, then check your reasoning with the solution's comment.

```bash
python test_cache.py Step5LFU
```

**Expected behaviour:** with room for 2, after using `a` and `b` twice each, adding `c` removes `a`, not `c`.

### Step 6: statistics

Count `hits`, `misses`, `evictions` (removed to make room) and `expirations` (removed because the time was up). `hit_ratio` is hits divided by all gets, or 0 before the first get.

A stored value of `None` is a hit. So do not decide "miss" by looking at the value.

```bash
python test_cache.py Step6Statistics
```

**Expected behaviour:** `python cache.py` ends with `hit ratio: 0.50`.

### Step 7: thread safety

`get` changes the cache: it reorders lists, counts, and removes expired entries. Two threads doing that at once can leave a list with broken links. So `get`, `set` and `delete` must each hold `self.lock` for their whole body.

`self.lock` is a plain `threading.Lock`. A thread that already holds it and asks again waits for ever. So do not call `get`, `set` or `delete` from inside one of them. `_remove` takes no lock, which is why it is safe to call.

```bash
python test_cache.py Step7ThreadSafety
```

The test stops one thread in the middle of an operation and checks that other threads have to wait. It catches a missing lock. It cannot prove your code is safe: you still have to read it.

**Expected behaviour:** three tests pass, and nothing hangs.

### Step 8: compare the policies

Write `replay(cache, trace)`. A **trace** is a list of keys in the order they were asked for. For each one, `get` it. On a miss, `set` it, as if you had just loaded it from the database. Return the share that were hits.

```bash
python test_cache.py Step8Traces
python compare.py
```

**Expected behaviour:** this table, the same on every run. Each cache holds 100 entries.

```text
trace         fifo     lru     lfu
skewed       52.0%   57.6%   65.9%
scan         57.9%   60.4%   66.1%
shifting     60.7%   66.2%   17.8%
```

Read it row by row.

- **skewed:** a few keys are very popular and stay popular. Counting uses (LFU) finds them best.
- **scan:** a job now and then reads 300 keys once each. LRU and FIFO let those push out popular keys. LFU keeps the popular ones, because a key read once has the lowest count.
- **shifting:** what is popular changes six times. Plain LFU collapses: the old favourites have high counts that never fall, so the new favourites are the first to be thrown out.

These are made-up traces. They show how each policy behaves, not what your service would get. To choose a policy, replay a record of your own traffic.

## Test cases

| Group | It checks |
|---|---|
| Step1LinkedList | Order, removal from middle and ends, empty list |
| Step2Capacity | Limit kept, FIFO order, overwrite, delete frees room |
| Step3TTL | Exact expiry time, lazy removal, overwrite rules |
| Step4LRU | Reads and writes save entries, work stays flat |
| Step5LFU | Counts, ties, the new entry survives, work stays flat |
| Step6Statistics | All four counters, stored `None` |
| Step7ThreadSafety | Other threads wait while one is inside |
| Step8Traces | `replay`, and how the policies rank |

## Failure scenarios

Try each one. Say what you expect before you run it.

1. **Dead entries push out live ones.** Save this as `dead.py` beside your finished `cache.py`:

```python
from cache import Cache

now = [0]
cache = Cache(3, "lru", clock=lambda: now[0])
cache.set("live", 1)
cache.set("short1", 1, ttl=5)
cache.set("short2", 1, ttl=5)
now[0] = 100
cache.set("new", 1)
print(sorted(cache.data))
```

It prints `['new', 'short1', 'short2']`. The only good old entry was thrown away, and two expired ones stayed. Lazy expiry alone does this. Real caches also look for expired entries in the background: see [eviction](https://sanoy24.github.io/system-design-academy-site/eviction/index.md).

2. **No lock.** Remove the `with self.lock` lines and run your own program with 8 threads calling `get` and `set` in a loop. It may run correctly many times. Then it may raise `KeyError` or leave more entries than the capacity. Not seeing a failure proves nothing.
3. **The wrong size.** Change 100 in `compare.py` to 10, then to 1000. When does the choice of policy stop mattering?
4. **A miss under load.** Ten threads ask for the same missing key. Each gets a miss, so each would query the database. Your cache has no way to say "someone is already loading it". This is a **stampede**, taught in [distributed caching](https://sanoy24.github.io/system-design-academy-site/distributed-caching/index.md).

## Independent challenges

No steps and no solution. Write a test for each before you write the code.

1. **Active expiry.** Add `purge(limit)` that removes up to `limit` expired entries without scanning them all. A heap ordered by expiry time (`heapq`) helps. What happens to heap items whose key was overwritten?
2. **Expired first.** When room is needed, remove an expired entry before a live one. Run `dead.py` again.
3. **LFU that forgets.** Halve every count after each N requests. What happens to the `shifting` row, and to `skewed`?
4. **Admission.** When the cache is full, store a new key only if it has been asked for before recently. How do you remember that without keeping the values?
5. **One loader.** Add `get_or_load(key, load)` so that threads which miss on the same key at once call `load` only once. Loads of other keys must not wait, and a failed load must not block the key for ever.
6. **Size in bytes.** Limit the total size of the values, not their number. One large value may now push out many.

## What you learned

- A fast cache needs two structures: a dictionary to find, and linked lists to order.
- LRU and FIFO differ by one small method.
- LFU can also work in constant time, with one list for each count.
- Lazy expiry is simple, and it lets dead entries take up room.
- A read is a write inside a cache, so reads need the lock too.
- The best policy depends on the traffic. Measure with traffic like yours.

This cache is a teaching tool. It limits entries, not bytes, it has one lock for everything, and it lives in one process. For real Python programs, `functools.lru_cache` covers the simple cases, and a shared cache such as [Redis](https://sanoy24.github.io/system-design-academy-site/redis/index.md) covers many processes.
