# Cache Invalidation and Consistency

> The interleavings that leave a cache stale, reproduced on purpose. TTLs, delete on write, change events, version checks and leases compared.

Source: https://sanoy24.github.io/system-design-academy-site/invalidation-consistency/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Commit first, then delete the copy. Even then a slow reader can put the old value back, so give every copy an end.

A shop changes the price of a kettle from 30 to 25. The code does everything the last chapter asked: it commits to the database, and then it deletes the cache entry. There is no error anywhere. Yet for the next ten minutes customers see 30, and the checkout charges 25.

The delete ran. It ran at the right moment. And still an old price went back into the cache **after** it. How is that possible, and what would make it impossible?

A cache holds a copy, and a copy can be **stale**: older than the source. This chapter is about removing stale copies, the races that defeat the obvious methods, and what a cache can honestly promise.

## What you will learn

By the end of this chapter you should be able to:

- Compare invalidation by TTL, by delete on write, by events from the database, and by versioned keys.
- Draw the interleavings that leave a cache stale, and reproduce them on purpose.
- Say why the order of commit and delete matters, and what a failed delete leaves behind.
- Apply version checks and leases, and say what each still cannot do.
- Handle replica lag and read-your-writes with a cache in front.
- State what consistency your cached system offers, in plain words.

You need [caching patterns](https://sanoy24.github.io/system-design-academy-site/caching-patterns/index.md), [replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md) and [isolation and locking](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md). The examples use cache-aside, where the application reads the cache, loads from the database on a miss, and deletes the entry after a write.

## Start with a printed price list

A shop prints a price list and pins it by the door. Prices live in the manager's book. You can keep the list right in several ways. Print a new one every morning, whatever happened. Or tear it down each time a price changes. Or have someone watch the book and replace the list after each entry. Or number each edition, and tell staff which number is current.

Now picture an assistant who copies the book by hand. They copy the old price, are called away, and the manager changes the price and tears down the old list. The assistant returns and pins up their copy. The list is wrong, everyone followed the rules, and nobody will tear it down again.

The comparison holds well. What it hides is speed: in software, thousands of assistants are copying at once, so a one-in-a-million accident happens every few minutes.

## Four ways to invalidate

**Invalidation** means making a cached copy unusable, so that the next read gets a fresh one.

### By time (TTL)

Give every entry a lifetime. No writer has to know the cache exists. The data may be wrong for up to the TTL, so the TTL is a product decision: how old may this be? A short TTL means fresher data and more misses.

Spread the lifetimes with [jitter](https://sanoy24.github.io/system-design-academy-site/eviction/index.md), a random extra, so that entries written together do not expire together.

### By delete on write

After changing the database, the writer deletes the entry. Changes show at once in the normal case. But **every** writer must remember, including scripts, admin tools and other services, and each must know every key that the change affects. A product's name may sit in the product entry, a category list and a search page.

### By events from the database

Instead of trusting each writer, watch the database. With **change data capture** (CDC), met in [choosing a database](https://sanoy24.github.io/system-design-academy-site/choosing-a-database/index.md), a program reads the database's log of committed changes and deletes the affected keys.

```mermaid
flowchart TB
  W["Any writer"] --> D[("Database")]
  D -->|change log| R["Invalidator"]
  R -->|delete keys| C["Cache"]
```

1. Any writer, including a person typing SQL, changes the database.
2. The committed change appears in the database's log.
3. The invalidator reads the log, works out the keys, and deletes them.
4. If it crashes, it resumes from its saved position.

Its strengths: no writer can forget, only committed changes are seen, and a failed delete can be retried until it works. Its costs: one more system to run, a delay between commit and delete, and a mapping from rows to keys. Changes may be delivered twice. PostgreSQL's documentation says that after a crash a logical replication slot [may send recent changes again](https://www.postgresql.org/docs/current/logicaldecoding-explanation.html), and Debezium, a widely used CDC tool, tells consumers to [expect duplicates](https://debezium.io/documentation/reference/stable/connectors/postgresql.html). Deletes do not mind.

Facebook built this: a daemon on each database read the committed statements and [broadcast the deletes](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf) to their caches, and it could replay them after a fault.

A related method is the [transactional outbox](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md): the application writes the change and an "invalidate these keys" message in one transaction.

### By versioned key

Never change an entry. Give the data a version, and put it in the key: `product:42:v7`. A change makes version 8, and readers who know that ask for `product:42:v8`. The old entry is never read again and leaves through eviction or TTL.

This removes the races below, with one catch: **how does the reader learn the current version?** If it asks the database every time, the cache saves only the expensive part of the query. If it caches the version number, that small entry now needs invalidating. It works very well where something fresh already carries the version, such as a page that names its own script files, as [CDN caching](https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/index.md) shows.

| Method | Stale for | Writers must cooperate |
|---|---|---|
| TTL only | Up to the TTL | No |
| Delete on write | Usually very briefly | Yes, every one |
| CDC events | The pipeline's delay | No |
| Versioned key | Not at all, with a fresh version | Yes, to raise the version |

These combine. A sensible system deletes on write or by CDC **and** sets a TTL, because the TTL catches whatever the other method missed.

## The race that survives delete on write

Here is the story from the top of the page. The reader is a request that only wants to show the price. The writer changes it.

```mermaid
sequenceDiagram
  participant R as Reader
  participant C as Cache
  participant D as Database
  participant W as Writer
  R->>C: get price
  C-->>R: miss
  R->>D: select price
  D-->>R: 30
  W->>D: update to 25, commit
  W->>C: delete price
  R->>C: set price 30
```

1. The reader misses and queries the database. It gets 30, which is right at that moment.
2. The reader is now slow: a pause, a busy processor, a slow network.
3. The writer commits 25 and deletes the entry. There is nothing to delete.
4. The reader stores 30. **The cache is now wrong, and nothing will correct it** until the TTL ends.

Call it a **late fill**. It needs an entry to be missing at the same time as a write happens, and a read that takes longer than the whole write. Each is uncommon. On a busy key that is deleted by every write, both are not.

Note that no database isolation level helps. The reader's query was correct. The mistake is made between two systems that share no transaction.

## Two writers, one cache

If writers **set** the new value instead of deleting, there is a second race.

1. Writer 1 commits 31.
2. Writer 2 commits 32. The database now holds 32.
3. Writer 2 sets 32 in the cache.
4. Writer 1, which was delayed, sets 31.

The cache holds the older value for good. This is one reason the last chapter preferred delete: two deletes in any order leave the same result.

## Before or after the commit?

**Delete, then commit** is wrong. Between the two, a reader can miss, read the old row (the new one is not committed yet) and store it. The window is as long as the whole transaction.

**Commit, then delete** is the right order. The race left is the late fill, which needs much worse luck.

But the delete can fail: the cache is unreachable, or the program stops just after the commit. Then the database is new and the cache is old. The write **did** happen, so reporting failure to the user would be a lie. You can:

- retry the delete, for example from a queue,
- record the intention in the same transaction (the outbox), or
- use CDC, which delivers it from the log,

and in every case keep a TTL, so that the worst case has an end.

Deleting **both** before and after the commit does no harm, but the second delete is the one that matters.

## Remedies for the late fill

### A short TTL

The stale entry lives at most one TTL from the moment it was stored. With a TTL of 30 seconds, a lost race costs 30 seconds of wrong data. Cheap, and enough for much data. It does not prevent anything.

### Compare and set, with versions

Give each row a version number that every update raises. Make the cache accept a value only if it is **not older** than what it has. The check and the write must be one atomic step. Redis runs a Lua script [atomically](https://redis.io/docs/latest/develop/programmability/eval-intro/), so no other command can come between. (From version 8.4, `SET` also has [conditions such as `IFEQ`](https://redis.io/docs/latest/commands/set/) for comparing a value.)

There is a trap. If the writer **deletes** the key, the version goes with it, and the late reader finds nothing to compare against. So the writer must leave a **tombstone**: an entry that holds the new version and no value. It needs a lifetime longer than the slowest possible read. If the tombstone is evicted to free memory, the protection goes with it.

### Leases

A **lease** is a token the cache gives to a reader that missed, meaning: you may fill this key. An invalidation removes the token. A fill is accepted only with a token that is still there.

```mermaid
sequenceDiagram
  participant R as Reader
  participant C as Cache
  participant W as Writer
  R->>C: get price
  C-->>R: miss, token 7
  Note over R: reads 30
  W->>C: invalidate price
  Note over C: token 7 is gone
  R->>C: set 30 with token 7
  C-->>R: refused
```

1. The reader misses and receives a token.
2. It reads the database.
3. A writer invalidates the key. The cache drops any value **and** the token.
4. The reader's fill carries a dead token and is refused. The next reader starts again and reads 25.

This comes from Facebook's paper [Scaling Memcache](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf), where the token is part of the memcached server. The same paper uses leases to slow down [stampedes](https://sanoy24.github.io/system-design-academy-site/distributed-caching/index.md). Redis has no such feature built in, but a script can do it, as below.

A real implementation gives a lease only if nobody else holds it, and a reader that gets none waits and reads again. The lease must be taken **before** the database is read.

Leases need no version column. They do need the writer's invalidation to arrive. If the writer's delete is lost, a lease protects nothing. They also trust what the reader loaded: a reader that takes its lease **after** the invalidation and then reads a lagging replica stores the old value with a valid token. A version check refuses that fill, because the tombstone holds the newer version.

### Delayed double delete

The writer deletes, waits a moment, and deletes again, to remove any late fill that landed in between. It is easy to add and needs no support from the cache.

It only **narrows** the window. The second delete must come after the slowest reader has finished its fill, and there is no such thing as a known slowest reader. A process paused for ten seconds beats a delay of one. And a delayed delete that lives only in the writer's memory is lost if the writer stops.

| Remedy | Stops the late fill | Cost |
|---|---|---|
| Short TTL | No, limits it | More misses |
| Version check | Yes, while the tombstone lives | A version column, a script |
| Lease | Yes, if the invalidation arrives | Tokens, a script |
| Double delete | Sometimes | A delayed second job |

## Replicas fill the cache with the past

Many systems send reads to a [replica](https://sanoy24.github.io/system-design-academy-site/replication/index.md), and a replica is usually a little behind. Now add a cache.

1. The writer commits 25 on the primary and deletes the cache entry.
2. A reader misses and queries a replica that has not applied the change. It gets 30.
3. The reader stores 30.

No unlucky pause is needed. It is enough that the next read arrives sooner than the change reaches the replica, which on a popular key is very likely. And the lag, a few milliseconds perhaps, has been turned into staleness for a whole TTL.

Ways out:

- **Fill from the primary** for data that must be fresh. The cache already removes most of the read load.
- **Invalidate from the replica's side:** delete the key when the replica has applied the change, for example by CDC that reads from it. With several replicas, wait for all that serve fills.
- **Remember recent writes.** The writer records "this key changed" for a few seconds, and a miss on such a key goes to the primary. Facebook used such [remote markers](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf) between regions, and noted that they reduce the chance of stale data but do not remove it.

## Read your own writes

A user changes their display name and reloads. Seeing the old name, they change it again, and file a bug. **Read-your-writes** means you always see your own changes, even if others see them a little later. A cache can break it through any race above. Options:

- After a write, let **that user's** reads go past the cache to the primary for a few seconds. A cookie or session field can carry "I wrote at this time".
- Return the new version number from the write. The client sends it with later reads, and the server rejects any cached copy with a lower version.
- Keep the user's own, freshly saved values in their session and show those.

A related surprise is going **backwards**: a user sees 25, then 30, because two requests reached two copies, such as two in-process caches. One shared cache, or keeping a user on one copy, avoids it.

## Copies left behind by a membership change

[Consistent hashing](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md) moves some keys when a cache node joins or leaves. The old copy is not moved and not deleted.

1. Node B holds key K with price 30.
2. Node D joins and now owns K. Writes delete K **on D only**.
3. The price becomes 25. D is filled correctly.
4. D is removed. K belongs to B again, and B still holds 30.

No race is involved. Deletes simply went elsewhere. The same happens while some clients have the new node list and others the old one. A TTL bounds the damage. Stronger measures are to empty a node's affected entries when it regains a range, to send deletes to both old and new owners during a change, and to give the node list a version so that a node can refuse requests made with an old one.

## What a cache can promise

Be precise, because "consistent" means several things, a subject that returns as [consistency models](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md).

A cache-aside system **can** promise:

- **Eventual agreement**, if every entry has a TTL: once writes stop, every copy becomes correct within about a TTL.
- **Bounded staleness**, in the simple case: a value is at most about one TTL old. Count from when it was *stored*, and add replica lag if fills come from replicas. An entry filled just before a write lives a full TTL after it.

It **cannot** promise, without real coordination between cache and database:

- That a read after a write returns the new value, for every reader.
- That two keys are from the same moment. A page may show a new order count beside an old order list.
- That a value once seen never goes back.

So sort your data. Anything a decision depends on, such as stock, balance or permission, is read from the database **inside the transaction** that acts on it. The cache serves what may be slightly old. A permission that was removed five minutes ago and is still cached is a security fault, not a display fault, so decide that TTL with care.

## Build it

These programs use the `resp.py` client from [caching patterns](https://sanoy24.github.io/system-design-academy-site/caching-patterns/index.md#a-very-small-redis-client) and need a Redis server. Skip this if it is still running from the last chapter:

```bash
docker run --rm -d --name cache-redis -p 127.0.0.1:6379:6379 redis:8
```

A race cannot be produced reliably by starting threads and hoping. So each client here is a **generator**, a Python function that pauses at every `yield`. The program chooses who takes the next step, and the interleaving is the same every time. The commands to Redis and SQLite are real.

### Reproducing the races

Save as `races.py`, beside `resp.py`:

```python
import sqlite3

from resp import Redis

cache = Redis()
db = sqlite3.connect(":memory:", isolation_level=None)  # autocommit
replica = sqlite3.connect(":memory:", isolation_level=None)
for store in (db, replica):
    store.execute("CREATE TABLE product "
                  "(price INTEGER, version INTEGER)")
    store.execute("INSERT INTO product VALUES (30, 1)")
KEY = "race:price"

def read(store):
    return store.execute("SELECT price FROM product").fetchone()[0]

def write(price):
    db.execute("UPDATE product SET price=?, version=version+1",
               (price,))

def reader(source=db):
    cache("GET", KEY)
    yield "reader: miss"
    price = read(source)
    yield f"reader: reads {price}"
    cache("SET", KEY, price, "EX", 60)
    yield f"reader: stores {price}"

def writer(price):                       # commit, then delete
    write(price)
    yield f"writer: commits {price}"
    cache("DEL", KEY)
    yield "writer: deletes the key"

def deleting_first(price):
    cache("DEL", KEY)
    yield "writer: deletes the key"
    write(price)
    yield f"writer: commits {price}"

def updating(name, price):
    write(price)
    yield f"{name}: commits {price}"
    cache("SET", KEY, price, "EX", 60)
    yield f"{name}: stores {price}"

def losing_the_delete(price):
    write(price)
    yield f"writer: commits {price}"
    try:
        Redis("127.0.0.1:1")("DEL", KEY)     # nothing listens there
    except OSError:
        yield "writer: the delete fails"

def reset():
    cache("DEL", KEY)
    for store in (db, replica):
        store.execute("UPDATE product SET price=30, version=1")

def play(title, order, **clients):
    print(title)
    for name in order.split():
        print("   ", next(clients[name]))
    held = cache("GET", KEY)
    held = held.decode() if held else "nothing"
    verdict = "ok" if held in ("nothing", str(read(db))) else "STALE"
    print(f"    database {read(db)}, cache {held}: {verdict}\n")

if __name__ == "__main__":
    reset()
    play("1. Late fill after the delete", "r r w w r",
         r=reader(), w=writer(25))
    reset()
    play("2. Two writers update the cache", "a b b a",
         a=updating("writer 1", 31), b=updating("writer 2", 32))
    reset()
    play("3. Delete before commit", "w r r r w",
         r=reader(), w=deleting_first(25))
    reset()
    cache("SET", KEY, 30, "EX", 60)
    play("4. The delete fails", "w w", w=losing_the_delete(25))
    reset()
    play("5. Fill from a lagging replica", "w w r r r",
         r=reader(replica), w=writer(25))
    cache("DEL", KEY)
```

```text
1. Late fill after the delete
    reader: miss
    reader: reads 30
    writer: commits 25
    writer: deletes the key
    reader: stores 30
    database 25, cache 30: STALE

2. Two writers update the cache
    writer 1: commits 31
    writer 2: commits 32
    writer 2: stores 32
    writer 1: stores 31
    database 32, cache 31: STALE

3. Delete before commit
    writer: deletes the key
    reader: miss
    reader: reads 30
    reader: stores 30
    writer: commits 25
    database 25, cache 30: STALE

4. The delete fails
    writer: commits 25
    writer: the delete fails
    database 25, cache 30: STALE

5. Fill from a lagging replica
    writer: commits 25
    writer: deletes the key
    reader: miss
    reader: reads 30
    reader: stores 30
    database 25, cache 30: STALE
```

Five different ways, one result. Note case 5: every step is in the natural order, with nobody delayed. The `replica` here is a second database that simply never receives the change, standing in for one that is behind.

### Trying the remedies

Now replay the late fill against three defences. Save as `remedies.py`, beside the other two:

```python
from races import (KEY, cache, db, play, read, reader, reset,
                   write)

LEASE = KEY + ":lease"
ENTRY = KEY + ":entry"           # a hash: version, and maybe a value

PUT_IF_NEWER = """
local old = redis.call('HGET', KEYS[1], 'version')
if old and tonumber(old) > tonumber(ARGV[1]) then return 0 end
redis.call('DEL', KEYS[1])
redis.call('HSET', KEYS[1], 'version', ARGV[1])
if ARGV[2] then redis.call('HSET', KEYS[1], 'value', ARGV[2]) end
redis.call('EXPIRE', KEYS[1], 60)
return 1
"""

FILL_IF_LEASED = """
if redis.call('GET', KEYS[2]) ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'EX', 60)
redis.call('DEL', KEYS[2])
return 1
"""

def row():
    return db.execute("SELECT price, version FROM product").fetchone()

def versioned_reader():
    cache("HGET", ENTRY, "value")
    yield "reader: miss"
    price, version = row()
    yield f"reader: reads {price}, version {version}"
    done = cache("EVAL", PUT_IF_NEWER, 1, ENTRY, version, price)
    yield f"reader: fill {'accepted' if done else 'refused'}"

def versioned_writer(price):
    write(price)
    version = row()[1]
    yield f"writer: commits {price}, version {version}"
    cache("EVAL", PUT_IF_NEWER, 1, ENTRY, version)     # tombstone
    yield f"writer: leaves a tombstone, version {version}"

def leased_reader():
    cache("GET", KEY)
    token = "token-7"                  # real code: a random value
    cache("SET", LEASE, token, "NX", "EX", 10)
    yield f"reader: miss, takes lease {token}"
    price = read(db)
    yield f"reader: reads {price}"
    done = cache("EVAL", FILL_IF_LEASED, 2, KEY, LEASE, token, price)
    yield f"reader: fill {'accepted' if done else 'refused'}"

def leased_writer(price):
    write(price)
    yield f"writer: commits {price}"
    cache("DEL", KEY, LEASE)
    yield "writer: deletes the key and the lease"

def double_delete(price):
    write(price)
    yield f"writer: commits {price}"
    cache("DEL", KEY)
    yield "writer: first delete"
    cache("DEL", KEY)
    yield "writer: second delete, after a pause"

reset()
cache("DEL", ENTRY, LEASE)
price, version = row()
print("Version check")
steps = {"r": versioned_reader(), "w": versioned_writer(25)}
for name in "rrwwr":
    print("   ", next(steps[name]))
print("    value in cache:", cache("HGET", ENTRY, "value"))
print()

reset()
play("Lease", "r r w w r", r=leased_reader(), w=leased_writer(25))

reset()
r, w = "r", "w"
play("Double delete, reader slower than the pause", "r r w w w r",
     r=reader(), w=double_delete(25))
cache("DEL", KEY, ENTRY, LEASE)
```

```text
Version check
    reader: miss
    reader: reads 30, version 1
    writer: commits 25, version 2
    writer: leaves a tombstone, version 2
    reader: fill refused
    value in cache: None

Lease
    reader: miss, takes lease token-7
    reader: reads 30
    writer: commits 25
    writer: deletes the key and the lease
    reader: fill refused
    database 25, cache nothing: ok

Double delete, reader slower than the pause
    reader: miss
    reader: reads 30
    writer: commits 25
    writer: first delete
    writer: second delete, after a pause
    reader: stores 30
    database 25, cache 30: STALE
```

- **Version check:** the fill carried version 1, and the tombstone said 2. Refused. The next reader reads 25 with version 2, which is not older, and is accepted.
- **Lease:** the writer removed the token, so the old fill had no right to land.
- **Double delete:** both deletes happened before the slow reader stored. Had the reader been a little faster, the second delete would have saved us. That is the whole problem: it depends on timing.

The token is fixed so the output repeats. Real code must use a fresh random value for every lease, or one reader could use another's. Both scripts name their keys in `KEYS`, which a Redis cluster needs, and the two keys of a lease would need the same [hash tag](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md) to live on one node.

## Worked example: how often does the late fill happen?

Example numbers for one popular product. It is read 500 times a second. It is written once a minute, for stock changes. After each delete, the next reads miss. A database query takes 5 ms, but 1 query in 1,000 takes 200 ms because of a pause.

A late fill needs a write to land while a fill is running. After a delete, about 500 × 0.005 = 2.5 reads arrive during one 5 ms query, so the entry is filled again almost at once. Then nothing happens until the next write, a minute later. Fills run for only about 5 ms in each minute, so with random timing the chance that a write lands inside one is around 0.005 ÷ 60, or 1 in 12,000 writes. At one write a minute, that is roughly once in eight days. A slow 200 ms fill widens the window forty times for that one query.

Now take the same key written 20 times a second, a write every 50 ms. Fills follow each delete and take 5 ms, so about one write in ten lands while one is running. Not every such overlap leaves a stale value, but many do, many times a minute. Each lasts until the next write deletes it, about 50 ms on average.

So the busy key is wrong **often but briefly**, and the quiet key is wrong **rarely but for a whole TTL**, because no further write comes to clear it. The second is the one that reaches support.

This is a rough estimate that assumes independent, random timing. Real pauses come in clusters and arrive with load, so do not rely on the rarity. Protect the data according to what a wrong value costs.

## In real systems

**Facebook** deletes after writing, drives deletes from database commit logs, uses [leases against stale sets](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf), and accepts that readers may briefly see slightly old data.

**Microsoft's** [cache-aside guidance](https://learn.microsoft.com/en-us/azure/architecture/patterns/cache-aside) says to update the store before removing the item, and states that the pattern does not guarantee consistency.

**Debezium** reads the change logs of several databases, so it can feed an invalidator without changing application code. It is described as giving [at-least-once delivery](https://debezium.io/documentation/reference/stable/connectors/postgresql.html) after faults.

## Common mistakes

**Deleting before the commit**, or inside the transaction, which is the same thing.

**Trusting delete on write alone.** Without a TTL, one lost race is permanent.

**Deleting when you meant to fence.** A version check with a plain delete has nothing to check.

**Filling from a replica** right after an invalidation.

**Forgetting other writers:** a migration, a support tool, a second service.

**Forgetting derived keys.** The product entry is deleted and the category page still shows the old price.

**Caching permissions or stock for the decision itself.**

**Testing only one request at a time**, which can never show a race.

## Exercises

### 1. Find the window

A writer does: begin, update, `DEL` the cache key, three more queries, commit. Explain the flaw and how long the window is.

<details><summary>Solution</summary>

The delete is before the commit. Any reader that misses between the `DEL` and the commit reads the old row, because the change is not yet visible, and stores it. The window is the time of the three queries plus the commit, which may be long, and longer if a lock is waited for. Move the delete after the commit.

</details>

### 2. Does the order of two deletes matter?

Two writers commit 31, then 32, and each deletes. Their deletes arrive in the opposite order. Is the cache stale? What if a reader filled between them?

<details><summary>Solution</summary>

No. Two deletes in either order leave no entry, so the next read loads 32. A reader that filled between them is also harmless: whatever it stored, the later delete removes it. The remaining danger is only the late fill: a read that saw old data and stores it after **all** the deletes.

</details>

### 3. Break the version check

In `remedies.py`, change `versioned_writer` to run `cache("DEL", ENTRY)` instead of leaving a tombstone. Predict the result.

<details><summary>Solution</summary>

The reader's fill is **accepted**, and the value in the cache is `b'30'`. With the key deleted there is no version to compare with, so any version is welcome. The check only works if the new version stays behind.

</details>

### 4. Choose a method

For each, pick a way to invalidate: (a) the site's logo file; (b) a user's permission list; (c) a "number of likes" figure; (d) a product catalogue also edited by a nightly SQL script.

<details><summary>Solution</summary>

- (a) A versioned name, such as a hash in the file name, with a very long TTL.
- (b) Delete on change plus a short TTL, or do not cache it where the decision is made. Ask how long a removed permission may still work.
- (c) A TTL alone. Nobody is harmed by a figure that is a minute old.
- (d) CDC, since it sees the script's changes too, with a TTL as the backstop. Delete on write in the application would miss the script.

</details>

### 5. State the promise

Your service caches order status for 30 seconds, fills from a replica with up to 2 seconds of lag, and deletes on write. Write one sentence you could honestly give the support team.

<details><summary>Solution</summary>

"An order's status on screen is normally current within a moment, but can be out of date by up to about half a minute (32 seconds in the worst expected case, more if the replica falls further behind); refresh after that, and trust the order system, not the page, for any decision." The point is to include the replica lag and to say that the bound depends on it.

</details>

## Check your understanding

```quiz
? A reader misses, reads the old price, then a writer commits and deletes the key, then the reader stores. What is the state?
+ The old price stays until the TTL ends or another write :: Yes. The delete already happened, so nothing is left to remove the old value.
- The cache is empty, because a delete always wins over an earlier read :: The delete ran before the store, so it removed nothing.
- The database rejects the reader's old value :: The reader writes to the cache. The database is not involved.
- The next read corrects it automatically :: The next read is a hit and returns the old value.
@ late fill

? Which order is right for a write in cache-aside?
- Delete the key, then commit :: A reader in between reloads the old row.
- Delete the key inside the transaction, before it ends :: The cache is not part of the transaction, so this is the same as deleting first.
+ Commit, then delete the key :: Yes. The remaining race needs a read that outlasts the whole write.
- Set the new value in the cache, then commit to the database :: If the commit fails, the cache holds a value that never existed.
@ commit and delete

? A writer's commit succeeds and the `DEL` then fails. What should the service do?
% Scenario
- Roll the transaction back :: A committed transaction cannot be rolled back.
- Tell the user the write failed :: It did not fail. The database has the new value.
- Ignore it, since the next read reloads the value :: The entry is still there, so the next read is a hit on the old value.
+ Report success and retry the delete :: Right. Retry, outbox or CDC, with a TTL as the limit.
@ failed delete

? Why does a version check need a tombstone, not a delete?
- A delete is slower than writing a tombstone :: Speed is not the issue.
+ After a delete there is no version to compare a late fill with :: Yes. The cache must remember that version 2 exists.
- Redis cannot delete a key inside a script, so it must overwrite :: It can. The program's script does.
- A tombstone makes the database faster :: It does not touch the database.
@ versions

? What does a lease stop?
- A writer that forgets to invalidate :: With no invalidation the token stays, and the old value is accepted.
- A replica from lagging :: A lease is a cache mechanism. It does not change replication.
+ A fill by a reader that was overtaken :: Right. The invalidation removes the token the fill needs.
- Two users from reading the same key :: Reads are not limited by it.
@ leases

? A team deletes on write, fills from read replicas, and sees old prices often right after changes. The most likely cause?
% Debugging
+ Refills read a lagging replica :: Yes. The next read is soon and the replica has not applied the change.
- The delete runs before the database is updated :: The stem does not say so, and replicas are the clearer cause.
- The TTL is too short :: A short TTL would make old values disappear sooner.
- Jitter on the TTL is too large :: Jitter changes when entries expire, not what is loaded.
@ replica lag

? What can a delete-on-write cache with a 60 s TTL honestly promise?
- Every read after a write returns the new value :: A late fill or lagging replica breaks this.
- All keys on a page are from the same instant :: Each entry is filled at its own time.
- A user never sees a newer value and then an older one :: Two caches or a late fill can do exactly that.
+ Old values last about a TTL at most :: Right, counted from when stored, plus the lag of their source.
@ promises

? A cache node is added and later removed. Why might a very old price appear?
- Consistent hashing copies old data to the new node :: Nothing is copied. The new node starts empty.
+ The first node kept a copy :: Yes, and it never saw the later deletes. Deletes went to the new owner while it existed.
- The database reverts when a node leaves :: Cache membership does not touch the database.
- Removing a node resets every TTL :: TTLs continue as before.
@ membership

? An admin screen changes prices with direct SQL, and the shop stays stale until the TTL ends. Which change fixes this for every future tool too?
% Design challenge
- A shorter TTL :: It shortens the delay and raises database load, without invalidating anything.
- A delayed double delete in the web service :: The web service never learns of the change.
+ Invalidate from the database log :: Right. It sees committed changes whoever made them.
- Telling the admin team to clear the cache :: People forget, and the next tool will not know.
@ invalidation methods

? Explain why delayed double delete does not make a cache correct.
= The second delete only removes values stored **before it runs**. A reader that read the old row can be delayed for any length of time (a long pause, a slow network) and store after the second delete. No delay is large enough in every case. The delay job can also be lost if the writer stops. It reduces how often the race wins; a version check or a lease removes it.
@ late fill
```

## Summary

- Invalidate by **TTL**, **delete on write**, **change data capture**, or **versioned keys**. Combine one with a TTL as the backstop.
- A **late fill** puts old data back after a delete. Two writers that set values can cross. Deleting before commit opens a wide window.
- **Commit, then delete**, and retry a failed delete from somewhere durable.
- **Version checks** with tombstones and **leases** stop late fills. A **double delete** only makes them rarer.
- Lagging **replicas** and cache **membership changes** leave stale data without any unlucky timing.
- A cache can promise staleness that is bounded and temporary, not that every read is current. Decide from data whose truth you read in the database.

So far the cache has been one box. Real caches are spread over many machines, and they fail in their own ways: a thousand requests miss at the same instant, or ask for keys that do not exist. That is [distributed caching and its failure modes](https://sanoy24.github.io/system-design-academy-site/distributed-caching/index.md), next.

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can compare the four ways to invalidate a cache entry
I can draw the late fill step by step and name what it needs
I can explain why the delete comes after the commit
I can say what a failed delete leaves and how to repair it
I can explain version checks, tombstones and leases, and their limits
I can explain how replicas and membership changes create stale entries
I can state what my cached system promises, and what it does not
I ran the two programs and can explain every case
```
