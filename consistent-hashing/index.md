# Consistent Hashing

> Why hash(key) % n fails when n changes, how a hash ring moves few keys when a node joins or leaves, and how virtual nodes even out the load.

Source: https://sanoy24.github.io/system-design-academy-site/consistent-hashing/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> When a server joins or leaves, only its own share of the keys should move, not nearly all of them.

A service keeps ten cache servers in front of its database. Each key is stored on the server numbered `hash(key) % 10`, and nineteen requests in twenty are answered from the cache. Traffic is growing, so on a busy afternoon someone adds an eleventh server.

Within seconds the database is on its knees. Nothing was deleted and no machine failed. But the formula is now `% 11`, and for about nine keys in ten it gives a different answer. The data is still in the cache. Everyone is looking for it in the wrong place.

Can you place keys on servers so that adding one server disturbs only the keys that the new server should take? And can you do it without a table that lists where every key lives?

## What you will learn

By the end of this chapter you should be able to:

- Show with numbers why `hash(key) % n` fails when `n` changes.
- Choose a hash function for placing data, and say why some are unusable.
- Trace a key around a hash ring, and say what moves when a node joins or leaves.
- Explain why a plain ring is uneven, and what virtual nodes and weights do about it.
- Place several copies of a key on distinct machines.
- Compare the ring with rendezvous hashing, jump hash and fixed slots.
- Say which problems consistent hashing leaves unsolved.

You need [partitioning and sharding](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md). [Load balancers](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md#hashing) raised this problem and left the answer to this chapter.

## Start with a round table

Imagine guests seated round a large table and dishes arriving at random places on its rim. The rule is: each dish belongs to the first guest clockwise from where it lands. Nobody needs a list.

A new guest sits down between two others. The only dishes that change owner are those lying just before the new seat, and they all go to the newcomer. When a guest leaves, their dishes pass to the next person along. Everyone else carries on eating.

Keep in mind one flaw that is easy to see at a table. If the guests sit unevenly, the one with the widest empty space on their anticlockwise side gets far more food than the rest.

## The problem with mod N

A **node** here is any server that holds a share of the data: a cache, a shard, a storage machine. The simplest placement rule is `node = hash(key) % n`, where `%` gives the remainder after division. It is fast, needs no table, and spreads keys evenly. Its fault is that `n` is part of the answer.

A key stays put only when `h % n` equals `h % (n + 1)`. Going from 10 to 11 nodes, that happens for about one key in eleven. Measured on 100,000 keys in [the previous chapter](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md#resharding):

| Change | Keys moved by mod N | Needed for balance |
|---|---|---|
| 2 to 3 nodes | 66.7% | 33.3% |
| 4 to 5 nodes | 80.2% | 20% |
| 10 to 11 nodes | 90.9% | 9.1% |
| 20 to 21 nodes | 95.3% | 4.8% |

The last column is the least that could move: the new node must get its share, and nothing else needs to go anywhere. For a cache, every moved key is a **miss**, a request that falls through to the database. For a shard, every moved key is data to copy across the network.

What we want has a name. **Consistent hashing** is a placement method in which changing the number of nodes moves only about `1/n` of the keys, and moves them only to or from the node that changed. It was described by [Karger and colleagues](https://www.cs.princeton.edu/courses/archive/fall09/cos518/papers/chash.pdf) for spreading web caches.

## The hash function first

A **hash function** turns any input, here a key, into a number of fixed size. For placing data it needs three properties:

- **The same everywhere.** Every process, on every machine, in every language your system uses, must get the same number for the same key, today and next year. Otherwise two clients look in two places.
- **Well spread.** Similar keys such as `user:1` and `user:2` must land far apart.
- **Fast.** It runs on every request.

### Why not Python's `hash()`

Run the same line twice:

```bash
python -c "print(hash('user:42'))"
python -c "print(hash('user:42'))"
```

```text
1188610026797051436
-4822608659464708363
```

Your numbers will differ from these, and from each other. Python [salts the hashes of strings and bytes with a random value chosen when the process starts](https://docs.python.org/3/reference/datamodel.html#object.__hash__), as a protection against attackers who craft colliding keys. It is correct for dictionaries and useless for placement: restart the program and every key moves. Other languages have the same trap in other forms, so use a function whose definition is fixed.

### Cryptographic or not

A **cryptographic** hash, such as SHA-256 or BLAKE2, is built so that nobody can find inputs with a chosen output. A **non-cryptographic** hash, such as [FNV](https://www.rfc-editor.org/rfc/rfc9923.html), MurmurHash or xxHash, is built only to be quick and well spread.

For placement, either works. A non-cryptographic function is cheaper. A cryptographic one is in the standard library of most languages, which makes it easy to agree on. If strangers choose your keys, remember that an unkeyed, simple hash lets them aim many keys at one node. MD5 and SHA-1 have [known collision weaknesses](https://docs.python.org/3/library/hashlib.html), so never rely on them for security, although you will meet MD5 in older placement code. The programs here use BLAKE2 from Python's `hashlib`, cut to 8 bytes.

## The ring

Take the hash function's whole output range, say 0 to 2⁶⁴ − 1, and bend it into a circle, so that after the largest number comes 0. This is the **hash ring**.

1. Hash each node's name. That gives the node a position on the ring.
2. Hash a key. That gives the key a position.
3. The key belongs to the first node at or after it, going clockwise.

A small example with a ring of 0 to 99. Nodes A, B and C hash to 10, 45 and 80.

```mermaid
flowchart TB
  A["A at 10<br/>owns 81 to 10"] -->|clockwise| B["B at 45<br/>owns 11 to 45"]
  B --> C["C at 80<br/>owns 46 to 80"]
  C -->|past 99, back to 0| A
```

1. A key at 30 moves clockwise and meets B at 45. B owns it.
2. A key at 45 is at B's own position. B owns it.
3. A key at 90 passes 99, wraps to 0 and meets A at 10. A owns it.
4. Each node therefore owns the **arc** that ends at its position.

### Adding and removing

Add node D at position 30. D takes the keys from 11 to 30, which belonged to B. The keys from 31 to 45 stay with B, and A and C are not involved at all.

Remove C. Its arc, 46 to 80, joins the next node clockwise, A. No other key moves.

That is the whole idea. A node's arrival or departure changes one arc.

### Finding the owner quickly

Keep the node positions in a sorted list and do a **binary search** for the first position at or after the key's. With a thousand positions that is about ten comparisons. No list of keys exists anywhere: any client that knows the node names and the hash function computes the same answer.

## Uneven arcs and virtual nodes

The ring has the table's flaw. Hashing ten names does not give ten evenly spaced positions. Random points on a circle leave some gaps much wider than others, and with one position each, the unluckiest node can get several times its share while another gets almost nothing.

It is worse when a node leaves: its entire arc goes to **one** neighbour, which now carries double and may fail too.

The fix is to give each node many positions, called **virtual nodes** (or tokens). Node `cache-3` is hashed as `cache-3#0`, `cache-3#1` and so on. Each physical node then owns many small arcs scattered round the ring. Some are long and some short, and they average out. Here are the results for ten nodes and 100,000 keys, from the program below:

| Points per node | Fullest node | Emptiest node |
|---|---|---|
| 1 | 3.15 × fair | 0.05 × fair |
| 10 | 1.58 × fair | 0.59 × fair |
| 100 | 1.20 × fair | 0.82 × fair |
| 1,000 | 1.06 × fair | 0.95 × fair |

A fair share is 10,000 keys. With one point each, one server holds 31,500 keys and another 500. With 100, the worst is 20% over. More points keep helping, but slowly: the spread shrinks roughly with the square root of the number of points, so ten times the points narrows it about three times.

The price of virtual nodes:

- **Memory and time.** 1,000 nodes with 1,000 points each is a million entries in every client, to be rebuilt when membership changes.
- **More neighbours.** Each node shares data with many others. That spreads recovery work nicely. In a system that keeps copies, it also means that more combinations of two or three failed machines lose some range completely.

Removing a node shows the benefit. With one point, all of `cache-3`'s keys go to 1 node. With 100 points, they go to 9, each taking a little.

Real systems choose different numbers. Amazon's [Dynamo paper](https://www.allthingsdistributed.com/2007/10/amazons_dynamo.html) uses "virtual nodes" for these reasons, and Apache Cassandra's [`num_tokens` setting defaults to 16](https://cassandra.apache.org/doc/latest/cassandra/managing/configuration/cass_yaml_file.html), with smarter token choice available to keep so few points balanced.

### Weights

Machines are not always equal. Give a node with twice the capacity **twice as many points**, and it receives about twice the keys. This is its **weight**. With weights 1, 2 and 4 and 200 points per unit, the program below measured shares of 13.3%, 31.5% and 55.3%, where the exact ratio would be 14.3, 28.6 and 57.1. Weights steer the share of **keys**, which is only the share of **load** if keys are equally busy.

## Copies on distinct machines

Stores that [replicate](https://sanoy24.github.io/system-design-academy-site/replication/index.md) keep each key on several nodes. On a ring, the natural rule is: walk clockwise from the key and take the next nodes you meet. With virtual nodes there is a catch. Two of the next three **points** may belong to the same machine, and then "three copies" are really two.

So walk on, and **skip any node already chosen**, until you have the number of **distinct physical** nodes you need. In the program's output, the three points after `user:2` belong to `cache-6`, `cache-2`, `cache-2`, and the copies go to `cache-6`, `cache-2`, `cache-8`. Dynamo calls the resulting list the key's **preference list** and builds it in this way.

Distinct machines may still share a rack or a power supply. Production systems extend the skipping rule to racks or zones. How many copies must answer a read or a write is the subject of [quorums](https://sanoy24.github.io/system-design-academy-site/quorums/index.md).

## Watch it work

The ring below starts with four nodes, one point each. The bars show each node's share of 10,000 keys, and the dots are 40 sample keys.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/consistent-hashing/*

1. Before touching anything, compare the four bars. The fair share is 25%.
2. Press **Add node**. Compare the percentage moved on the ring with the percentage mod N would have moved. Which dots changed colour?
3. Press **Remove node**. Where did the removed node's keys go?
4. Choose **10**, then **100** points per node, and watch the bars.

With one point each, the loads differ widely and one node may hold more than half. A new node takes keys from one neighbour only. With more points the bars even out, and a new node takes a little from every other. Mod N moves about 80% in this range each time.

## Build it

### The ring

Save as `ring.py`:

```python
import bisect
import hashlib

def h(text):
    digest = hashlib.blake2b(text.encode(), digest_size=8).digest()
    return int.from_bytes(digest, "big")

class Ring:
    def __init__(self, weights, vnodes=100):
        self.weights = dict(weights)         # node -> weight
        self.points = sorted(
            (h(f"{node}#{i}"), node)
            for node, weight in self.weights.items()
            for i in range(vnodes * weight))
        self.hashes = [p for p, _ in self.points]

    def nodes_for(self, key, copies=1):
        """The first `copies` nodes clockwise from the key."""
        start = bisect.bisect_left(self.hashes, h(key))
        found = []
        for i in range(len(self.points)):
            node = self.points[(start + i) % len(self.points)][1]
            if node not in found:
                found.append(node)
                if len(found) == copies:
                    break
        return found

    def owner(self, key):
        return self.nodes_for(key)[0]

KEYS = [f"user:{i}" for i in range(100_000)]
TEN = {f"cache-{i}": 1 for i in range(10)}

def place(ring):
    return [ring.owner(k) for k in KEYS]

def share_moved(a, b):
    return sum(x != y for x, y in zip(a, b)) / len(KEYS)

def mod_place(n):
    return [h(k) % n for k in KEYS]

eleven = {**TEN, "cache-10": 1}
before, after = place(Ring(TEN)), place(Ring(eleven))
print("10 to 11 nodes, keys moved")
mod_moved = share_moved(mod_place(10), mod_place(11))
print(f"  hash mod N: {mod_moved:.1%}")
print(f"  ring:       {share_moved(before, after):.1%}")
print("  ring keys that moved between old nodes:",
      sum(a != b and b != "cache-10" for a, b in zip(before, after)))

print()
print("points per node   fullest   emptiest   (1.00 is a fair share)")
for vnodes in (1, 10, 100, 1000):
    owners = place(Ring(TEN, vnodes))
    loads = [owners.count(node) / (len(KEYS) / 10) for node in TEN]
    print(f"{vnodes:>15}{max(loads):>10.2f}{min(loads):>11.2f}")

print()
weighted = place(Ring({"small": 1, "medium": 2, "large": 4}, 200))
for node in ("small", "medium", "large"):
    share = weighted.count(node) / len(KEYS)
    print(f"{node:<8}{share:.1%}")

print()
ring = Ring(TEN)
print("three copies of user:42:", ring.nodes_for("user:42", 3))
start = bisect.bisect_left(ring.hashes, h("user:2"))
print("next three points for user:2:",
      [ring.points[(start + i) % 1000][1] for i in range(3)])
print("three copies of user:2:  ", ring.nodes_for("user:2", 3))

# Removing one node: who takes its keys?
for vnodes in (1, 100):
    full = place(Ring(TEN, vnodes))
    without = {n: w for n, w in TEN.items() if n != "cache-3"}
    rest = place(Ring(without, vnodes))
    heirs = {b for a, b in zip(full, rest) if a == "cache-3"}
    print(f"{vnodes:>3} points: cache-3's keys go to"
          f" {len(heirs)} nodes")
```

```text
10 to 11 nodes, keys moved
  hash mod N: 90.9%
  ring:       11.5%
  ring keys that moved between old nodes: 0

points per node   fullest   emptiest   (1.00 is a fair share)
              1      3.15       0.05
             10      1.58       0.59
            100      1.20       0.82
           1000      1.06       0.95

small   13.3%
medium  31.5%
large   55.3%

three copies of user:42: ['cache-0', 'cache-2', 'cache-8']
next three points for user:2: ['cache-6', 'cache-2', 'cache-2']
three copies of user:2:   ['cache-6', 'cache-2', 'cache-8']
  1 points: cache-3's keys go to 1 nodes
100 points: cache-3's keys go to 9 nodes
```

Reading the output:

- Mod N moved 90.9% of the keys. The ring moved 11.5%, close to the ideal 9.1%, and **none** between two old nodes. It is not exactly 9.1% because the new node's arcs are random too.
- `bisect_left` is the binary search. The `% len(self.points)` wraps past the last point back to the first.
- `nodes_for` builds the list of distinct nodes by skipping repeats.
- The points are built once. A node change builds a new `Ring`, which is safer than editing one that other threads are reading.

This program keeps no data. It only answers "who owns this key", which is all that consistent hashing does.

## Other ways to get the same property

### Rendezvous hashing

For each key, give **every** node a score, the hash of node name and key together, and pick the highest. This is **rendezvous hashing**, or highest random weight, a name you will find in [network standards](https://www.rfc-editor.org/rfc/rfc8584.html). Adding a node moves only the keys for which the newcomer now scores highest. Removing one moves only its keys, each to its second-highest, so they spread over all the others. For several copies, take the top three scores. It needs no ring and no virtual nodes. Each lookup costs one hash per node, which is fine for tens of nodes and poor for thousands.

### Jump consistent hash

[Lamping and Veach](https://arxiv.org/abs/1406.2294) published a function of a few lines that turns a key and a bucket count into a bucket number, using no memory at all, with a very even spread. Its limit, which the authors state, is that buckets must be numbered in sequence: you can add or remove **at the end**, not take out bucket 3 of 10. That suits numbered shards, each with its own replicas, and not a cache pool where any machine may die.

Save as `others.py`:

```python
import hashlib

def h(text):
    digest = hashlib.blake2b(text.encode(), digest_size=8).digest()
    return int.from_bytes(digest, "big")

def rendezvous(key, nodes):
    return max(nodes, key=lambda node: h(f"{node}|{key}"))

def jump(key, buckets):
    """Jump consistent hash (Lamping and Veach)."""
    b, j = -1, 0
    while j < buckets:
        b = j
        key = (key * 2862933555777941757 + 1) % 2 ** 64
        j = int((b + 1) * ((1 << 31) / ((key >> 33) + 1)))
    return b

KEYS = [f"user:{i}" for i in range(100_000)]
TEN = [f"cache-{i}" for i in range(10)]

def report(name, before, after):
    moved = sum(a != b for a, b in zip(before, after)) / len(KEYS)
    fair = len(KEYS) / 10
    loads = [before.count(x) / fair for x in set(before)]
    print(f"{name:<12}{moved:>8.1%}{max(loads):>10.2f}"
          f"{min(loads):>10.2f}")

print("              moved   fullest  emptiest")
report("rendezvous", [rendezvous(k, TEN) for k in KEYS],
       [rendezvous(k, TEN + ["cache-10"]) for k in KEYS])
report("jump hash", [jump(h(k), 10) for k in KEYS],
       [jump(h(k), 11) for k in KEYS])
```

```text
              moved   fullest  emptiest
rendezvous      9.2%      1.02      0.99
jump hash       9.1%      1.01      0.99
```

Both move about 9%, the ideal, and both are within 2% of even, without any tuning.

### Fixed slots

Instead of computing the owner from node names, hash into a **fixed number of slots** and keep a small map from slot to node. This is the [logical shards](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md#resharding) of the last chapter. [Redis Cluster](https://redis.io/docs/latest/operate/oss_and_stack/reference/cluster-spec/) uses 16,384 slots: `CRC16(key) mod 16384`. To add a node, some slots are reassigned to it and their keys are moved, one slot at a time. If a key contains `{...}`, only the part inside the braces is hashed, so that related keys share a slot. Save as `slots.py`:

```python
def crc16(data):
    """CRC16/XMODEM, the one Redis Cluster uses."""
    crc = 0
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            crc = (crc << 1) ^ (0x1021 if crc & 0x8000 else 0)
            crc &= 0xFFFF
    return crc

def slot(key):
    start = key.find("{")
    if start >= 0:
        end = key.find("}", start + 1)
        if end > start + 1:            # a non-empty {...} hash tag
            key = key[start + 1:end]
    return crc16(key.encode()) % 16384

for key in ("user:42", "user:43",
            "{user:42}:cart", "{user:42}:orders"):
    print(f"{key:<18}slot {slot(key)}")
```

```text
user:42           slot 15880
user:43           slot 11817
{user:42}:cart    slot 15880
{user:42}:orders  slot 15880
```

Three keys with the tag `{user:42}` land in the slot of `user:42`, so an operation that needs them together can have them on one node. A tag used too widely puts too much in one slot.

The mod in `CRC16 mod 16384` is harmless, because 16,384 never changes. What changes is the map.

### Choosing

| Method | State each client holds | Good fit |
|---|---|---|
| Ring with virtual nodes | Many points per node | Caches, leaderless stores |
| Rendezvous | Just the node list | Few nodes, several choices |
| Jump hash | The node count | Numbered shards |
| Fixed slots | A slot-to-node map | Stores that move data deliberately |

A slot map is a [directory](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md#sharding-strategies): you decide exactly what moves and when, at the price of keeping the map right. The ring and its relatives need no map, at the price of taking the placement the mathematics gives you.

## What it does not solve

**Hot keys.** Consistent hashing spreads **keys**, not requests. If one key receives a tenth of all traffic, its node receives a tenth of all traffic, however many virtual nodes there are. Remedies are copying that key to several nodes, or caching it in the application. A variant called **consistent hashing with bounded loads** passes keys on when a node is too full. It belongs to [hot partitions and hot keys](https://sanoy24.github.io/system-design-academy-site/hot-spots/index.md).

**Moving the data.** The method says which keys **should** move. It does not move them. In a cache you can let them miss and refill. In a database you must copy them, keep serving while you do, and switch, as in [the live move](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md#resharding). Until the copy finishes, the new owner is asked for data it does not have.

**Disagreement about membership.** Every client computes the owner from **its own** list of nodes. If one client has heard about the new node and another has not, they send the same key to different machines. For a cache this means an extra miss, and also a danger: an old copy stays behind on the previous owner, and if the node list changes back, it is served again. For a database two owners may both accept writes. The list must be distributed by something all clients trust, usually with a version number, and nodes should refuse requests for ranges they do not own. Agreeing on the list is a [distributed systems](https://sanoy24.github.io/system-design-academy-site/distributed-challenges/index.md) problem.

**Range queries.** Neighbouring keys are scattered, so "all orders from 100 to 200" asks every node.

**Failure detection.** The ring does not know that a node is dead. Something else must notice and change the list. Removing a node that was only slow makes its keys move twice.

## Worked example: growing a cache

A service receives 20,000 lookups a second. Ten cache nodes answer 95% of them, so the database sees 1,000 queries a second and can handle 4,000. You add an eleventh node.

**With mod N**, about 91% of keys change place and miss. Only the other 9% still hit at 95%, so the hit rate falls to about 0.09 × 0.95 = 8.6%. The database is asked for about **18,300** queries a second, four and a half times its limit. It slows, lookups time out, the cache cannot refill, and the outage feeds itself.

**With a ring**, about 9% of keys move, all to the new node. The hit rate falls to about 0.91 × 0.95 = 86%, and the database sees about **2,700** queries a second. It survives, and the number falls as the new node fills.

**Still check two things.** Is 2,700 below the limit on your worst hour? It was here, with little room. And with 100 points per node, the fullest node can be 20% above average, so size each node's memory for that, not for the average. Adding nodes at a quiet time, one at a time, costs nothing and removes most of the risk.

The numbers are examples, and the hit rate assumes all keys are equally popular. [Distributed caching](https://sanoy24.github.io/system-design-academy-site/distributed-caching/index.md) returns to what happens when many requests miss on the same key at once.

## In real systems

**Dynamo**, described by Amazon in 2007, places data on a ring with virtual nodes, gives stronger machines more of them, and replicates along the preference list. Cassandra documents the same [ring and virtual node design](https://cassandra.apache.org/doc/latest/cassandra/architecture/dynamo.html).

**Redis Cluster** uses fixed slots, as above. Its replication between nodes is asynchronous, so a failover can [lose acknowledged writes](https://redis.io/docs/latest/operate/oss_and_stack/reference/cluster-spec/), just as in [replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md#failover).

**Load balancers** use it to keep a connection or a user on the same backend while backends come and go, as in Google's [Maglev](https://research.google/pubs/maglev-a-fast-and-reliable-software-network-load-balancer/).

## Common mistakes

**Using a per-process hash.** It works in tests with one process and fails with two.

**One point per node.** The ring is then badly uneven.

**Copies on the next points without skipping.** Two "replicas" on one machine.

**Expecting it to fix a hot key.** One key, one node.

**Changing the hash function or the point naming later.** `node#3` and `node-3` are different positions. A change moves nearly everything, so treat the scheme as part of your data format, and make every client library agree on it.

**Forgetting that data must move.** The ring changes in a millisecond. A terabyte does not.

**Using it when you have a fixed map already.** If a coordinator tracks which node holds which shard, a ring may add nothing.

## Exercises

### 1. Trace a ring

A ring of 0 to 99 has nodes P at 20, Q at 50 and R at 90. Who owns keys at 5, 50, 51 and 95? Add S at 70: which keys move? Then remove Q: where do its keys go?

<details><summary>Solution</summary>

5 → P, 50 → Q, 51 → R, 95 → P (wrapping). S at 70 takes keys 51 to 70 from R; no others move. Removing Q sends its arc, 21 to 50, to the next node clockwise, which is now S.

</details>

### 2. Count the movement

A cluster of 49 nodes gets one more. About what fraction of keys moves with mod N, and with consistent hashing?

<details><summary>Solution</summary>

Mod N: about 49/50 = **98%**. Consistent hashing: about 1/50 = **2%**, all of it to the new node. The bigger the cluster, the worse mod N compares.

</details>

### 3. Unequal machines

You have two machines with 32 GB and one with 64 GB. Using the `Ring` class, how would you place keys, and how would you check it?

<details><summary>Solution</summary>

```python
ring = Ring({"a": 1, "b": 1, "big": 2}, 200)
keys = [f"user:{i}" for i in range(100_000)]
owners = [ring.owner(k) for k in keys]
for node in ("a", "b", "big"):
    print(node, owners.count(node) / len(keys))
```

The expected shares are about 25%, 25% and 50%, within a few percent. Check real memory and request rates too, since equal numbers of keys need not be equal bytes or load.

</details>

### 4. Break the hash

Change `h` in `ring.py` to `return hash(text) % 2**64` and run it twice. What changes, and why would the single-process results still look reasonable?

<details><summary>Solution</summary>

The load and share figures, and the lists of copies, differ on each run, because every run has a new salt. Within one run everything is consistent, so balance and movement look fine. The fault appears only between processes: two application servers would disagree on where `user:42` is.

</details>

### 5. Two views of the ring

Client 1 knows nodes A, B, C. Client 2 also knows D. Both use the ring as a cache. Describe how a user could see a value older than one they saw before.

<details><summary>Solution</summary>

Take a key that D owns in Client 2's view and B owns in Client 1's. Client 2 writes a new value: it updates the database and D. Client 1 still reads B, which holds the old value, so the same user, served by a different application server, sees the old value after having seen the new one. The same happens if D is removed and keys return to B, which never heard of the change. Short expiry times limit the damage; versioned membership and refusing requests for ranges a node does not own prevent most of it. [Cache consistency](https://sanoy24.github.io/system-design-academy-site/invalidation-consistency/index.md) goes further.

</details>

## Check your understanding

```quiz
? Why does `hash(key) % n` move so many keys when `n` grows by one?
- The hash of each key changes when a node is added :: The hash of a key depends only on the key.
+ Most remainders change :: Yes. A key stays only if both remainders happen to match.
- The new node takes all the keys from the old ones :: It takes only its share; the rest are shuffled among the old nodes.
- The keys are rehashed in alphabetical order :: Order plays no part.
@ mod N

? On a ring, one node is added. Which keys move?
- About half of all keys, spread over all nodes :: That would be nearly as bad as mod N.
- Only the keys of the node with the largest name :: Position on the ring matters, not the name's order.
+ Only keys on the arcs the new node takes over :: Right. They move to it, and nothing moves between old nodes.
- None until the keys are written again :: Ownership changes at once, even if data is copied later.
@ the ring

? A service uses Python's `hash()` to pick a cache node. It works on one server and hit rates collapse with three. Why?
% Debugging
+ Each process salts string hashes :: Yes. Use a function with a fixed definition.
- `hash()` is too slow for three servers :: It is very fast.
- `hash()` returns negative numbers, which have no node :: Python's `%` still gives a valid index.
- Three is an odd number of nodes :: The node count has no such effect.
! Is the number the same in another process?
@ hash functions

? What do virtual nodes mainly achieve?
- They make each lookup faster :: More points make the search slightly longer.
- They remove the need to copy data when nodes change :: Keys still move and must be copied.
- They protect against a key that everyone requests :: One key still lands on one node.
+ Each node owns many small arcs, so loads even out and a departure is shared :: Right.
@ virtual nodes

? Three copies are wanted, and the next three points clockwise belong to X, X and Y. Where should the copies go?
- X, X and Y, as the ring says :: Two copies on one machine protect against nothing extra.
+ X, Y and the next different node clockwise :: Yes. Skip repeats until there are three distinct machines.
- All three on X, the first owner :: One failure would lose all of them.
- X and Y only, since two machines are enough :: The requirement was three copies.
@ replicas

? You must remove any one of 20 cache nodes when it fails. Why is jump hash a poor choice?
- It spreads keys very unevenly :: Its spread is very even.
- It needs a large table in memory :: It needs none.
+ Its buckets are numbered in sequence, so you can only take from the end :: Right. Removing one in the middle renumbers the others.
- It moves every key when a bucket is added :: It moves only about the new bucket's share.
@ alternatives

? A cache hit rate is 90% and the database is at half capacity. Adding one node to nine with mod N changes what?
% Scenario
! What fraction of keys changes node?
- Nothing much, since the data is still cached :: It is cached on nodes that are no longer asked.
- The hit rate falls to about 81% :: That would be if only a tenth of the keys moved.
+ Most keys miss, and database load rises several times over :: Yes. About nine in ten move, so load goes far past capacity.
- Only the new node receives requests :: Requests go to all ten.
@ mod N

? One product key receives 30% of all requests. What will 1,000 virtual nodes per server do for it?
% Architecture analysis
- Spread its requests evenly over the servers :: A key has one position and so one owner.
+ Nothing: the key still has one owner :: Right. Copy or cache that key.
- Halve its load by moving it between points :: Points do not rotate requests.
- Make it worse by creating more arcs :: The number of arcs does not change one key's traffic.
! Where is one key on the ring?
@ hot keys

? Why can two clients with different node lists be dangerous for a database that uses a ring?
= They compute **different owners** for the same key, so writes can be accepted in two places and reads can miss them. The list needs one trusted source with a version, and a node should refuse keys it does not own.
@ membership

? Design placement for a store of 30 servers in 3 zones, keeping 3 copies, where servers differ in size.
% Design challenge
! What must the walk round the ring skip?
= A ring with **virtual nodes**, their number set by each server's **weight**. For the copies, walk clockwise and skip servers already chosen **and zones already used**, giving one copy per zone. Distribute a versioned member list, and copy ranges to new owners before they serve reads.
@ design
```

## Summary

- `hash(key) % n` moves most keys when `n` changes. **Consistent hashing** moves about the share of the node that changed.
- Use a hash that is the **same in every process**, well spread and fast. Python's `hash()` is not.
- On a **ring**, a key belongs to the next node clockwise. Joining or leaving changes only that node's arcs.
- **Virtual nodes** even out the arcs, share a departed node's load and give weights. Copies must go to **distinct** machines.
- **Rendezvous** hashing, **jump** hash and **fixed slots** reach the same goal with different costs.
- It does not cure hot keys, move data, settle disagreements about membership or help range queries.

You can now spread data over many machines and keep it there as they come and go. Every store so far has been a table of rows that you can join and query in any way. Many systems built to be spread like this give some of that up: you may fetch a value only by its key, or a whole document at once. What you gain and what you lose is the subject of [NoSQL, key-value and document stores](https://sanoy24.github.io/system-design-academy-site/key-value-document/index.md), next.

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can estimate how many keys mod N moves, and compare it with the ideal
I can say why a per-process hash cannot place data
I can trace keys on a ring and predict what a join or leave moves
I can explain what virtual nodes and weights do, with rough numbers
I can choose distinct nodes for several copies of a key
I can compare the ring, rendezvous, jump hash and fixed slots
I can name what consistent hashing does not solve
I ran the programs and can explain their output
```
