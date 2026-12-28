# Quorums and Leaderless Replication

> Leaderless replication step by step: what W + R > N guarantees and what it does not, sloppy quorums, hinted handoff, read repair and Merkle trees.

Source: https://sanoy24.github.io/system-design-academy-site/quorums/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> If reads and writes each ask more than half of the copies, they always meet in one. That helps a lot, but does not make the copies act like one.

Three machines hold a copy of your data. You write to all three and wait for all three to answer. Your data is very safe, and your service stops as soon as any one of them does.

So you wait for only one. Now writes are quick and hardly ever fail. But a reader who asks one of the other two may get yesterday's value, and you will never know.

What if you wait for two, and readers ask two? Any two of three machines have one in common. So a reader always meets at least one machine that has the newest write. One machine can be down, and nobody has to be the boss.

That is a **quorum**, and it is one of the most useful ideas in this part. It is also one of the most oversold. You will read in many places that this gives "strong consistency". In this chapter you will build it, see exactly what it gives, and then break it in three different ways.

## What you will learn

By the end of this chapter you should be able to:

- Explain leaderless replication, and what the numbers N, W and R control.
- Prove that W + R > N makes a read meet the latest confirmed write, and say why majorities are the usual choice.
- Show, step by step, histories in which W + R > N is true and the result is still not linearizable.
- Explain sloppy quorums and hinted handoff, and what they trade away.
- Say how read repair, hints and anti-entropy with Merkle trees bring copies together, and why you need all three.
- Explain how gossip spreads news, and what it cannot decide.

You need [CAP and PACELC](https://sanoy24.github.io/system-design-academy-site/cap-pacelc/index.md) and [consistent hashing](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md), where each key got a **preference list**: the nodes that should hold its copies.

## Three relatives and a door code

A family has a holiday house with a code on the door. Three relatives, Rosa, Sam and Tom, each keep the code in a notebook with the date it was set. Nobody is in charge.

When you change the code, you phone until **two** of them have written it down. When you need the code, you phone until **two** have told you what they have, and you believe the newer date.

It works because two calls and two calls, among three people, must hit one person twice. It works when one of them is on holiday. And without the dates it would be useless: you would hear two different codes, and not know which to believe.

Now think of the trouble. You reach Rosa, and then your phone dies. Does the family have the new code or the old one? Or you and your sister change the code on the same afternoon. Or Tom's calendar is wrong. The rule "two and two" helps in none of these cases. Keep them in mind; all three come back.

## No leader

In [replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md) one node was the primary. All writes went through it, and it put them in order. The price is failover: when the primary is gone, nobody can write until a new one is chosen.

In **leaderless replication** any replica accepts reads and writes. Usually the client sends its request to some node, which acts as the **coordinator** for this one request. It passes the request to the replicas of the key, collects answers, and replies to the client.

```mermaid
flowchart TB
  C["Client<br/>write, W = 2"] --> K["Coordinator<br/>any node"]
  K -->|sent to all three| R1["Replica 1<br/>ok"]
  K --> R2["Replica 2<br/>ok"]
  K --> R3["Replica 3<br/>no answer"]
```

1. The client picks any node. The next request may use another one.
2. The coordinator sends the write to **all** replicas of the key.
3. It waits until **W** of them have confirmed. Here two are enough, and the client gets "ok".
4. Replica 3 may be slow, cut off or dead. The write counts all the same. Replica 3 now misses something, and must get it later.

There is no failover, because there is nothing to fail over. In return, nobody puts the writes in order. Two clients may write at the same moment through two coordinators, and the replicas may receive the two writes in different orders. So each write carries a **version**, and each replica keeps the higher one.

Three numbers describe the arrangement:

- **N**: how many replicas a key has. This is not the number of machines in the cluster, which can be hundreds.
- **W**: how many must confirm a write before the client is told "ok".
- **R**: how many must answer a read. The coordinator returns the newest version among the answers.

A **quorum** is a set of nodes big enough to act for the whole group. How big is "big enough"?

## Why W + R > N

A write was confirmed by W nodes. A read asks R nodes. If the two groups had no node in common, they would need W + R different nodes. But there are only N. So if **W + R > N**, at least one node is in both, and it has the write. The number of shared nodes is at least W + R − N.

This program tries every possible pair of groups. Save it as `overlap.py`:

```python
from itertools import combinations

def overlap(n, w, r):
    """Smallest number of nodes shared by a write and a read set."""
    return min(len(set(a) & set(b))
               for a in combinations(range(n), w)
               for b in combinations(range(n), r))

print("N  W  R   W+R>N   shared   down: write / read still works")
for n, w, r in ((3, 2, 2), (3, 1, 1), (3, 3, 1), (3, 1, 3),
                (3, 1, 2), (4, 3, 2), (5, 3, 3), (5, 2, 2)):
    print(f"{n}  {w}  {r}   {'yes' if w + r > n else 'no':<5}"
          f"{overlap(n, w, r):>6}{n - w:>12} / {n - r}")
```

```text
N  W  R   W+R>N   shared   down: write / read still works
3  2  2   yes       1           1 / 1
3  1  1   no        0           2 / 2
3  3  1   yes       1           0 / 2
3  1  3   yes       1           2 / 0
3  1  2   no        0           2 / 1
4  3  2   yes       1           1 / 2
5  3  3   yes       1           2 / 2
5  2  2   no        0           3 / 3
```

*Shared* is the worst case over all pairs. The last column says how many replicas may be down while writes, or reads, still succeed.

- **3, 2, 2** always shares a node, and survives one failure for both kinds. This is the most common choice, and Amazon's Dynamo paper calls it [the common configuration](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf) of its instances.
- **3, 3, 1** and **3, 1, 3** share a node as well. One makes reads cheap and writes fragile, the other does the opposite.
- **3, 1, 1** is the quickest, and may share nothing. A read can miss a write that was confirmed long ago.
- **4, 3, 2** is worth a look. With four replicas, a safe pair such as W = 3 and R = 2 lets only one node fail for writes, the same as with three replicas. An even number costs more and brings little. This is why you see 3 and 5 everywhere.

### Majorities

A **majority** is more than half: 2 of 3, 3 of 5. If W and R are both majorities, then W + R > N. Something else is true as well: **any two writes overlap**. That needs W > N ÷ 2.

This matters. With N = 3, W = 1, R = 3, reads always find the latest confirmed write. But two clients can each write to a different node, at the same time, and *both* get "ok" although no node has seen both. With majorities, at least one node sees both, and can notice.

"Two majorities always share a node" is a small fact with a long career. You used it to stop [split brain](https://sanoy24.github.io/system-design-academy-site/distributed-challenges/index.md#network-partitions), and it carries the whole of [consensus](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md).

### What it does for latency

The coordinator usually sends to all N and waits for the fastest W. So W = 2 of 3 means that the *slowest* replica does not matter. Suppose that each replica is slow in 1% of requests, independently. The chance that a write is slow:

| W | Slow when | Chance |
|---|---|---|
| 1 | all three are slow | 0.0001% |
| 2 | at least two are slow | 0.03% |
| 3 | any one is slow | 2.97% |

Waiting for all copies makes the rare case common. Waiting for a majority hides it. Real machines are not fully independent, since they share networks and software, so expect less than this. The direction is right.

## What W + R > N does not give you

The rule compares *sets of nodes*. [Linearizability](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md#linearizability-as-if-there-were-one-copy) is about *time*: operations that overlap, fail halfway, or depend on clocks. Here are three histories with N = 3, W = 2, R = 2. Save this as `quorum.py`:

```python
N = 3

class Store:
    def __init__(self):
        self.copies = [(0, "old")] * N      # (timestamp, value)

    def put(self, item, nodes):
        for i in nodes:                 # the newest timestamp wins
            self.copies[i] = max(self.copies[i], item)

    def read(self, nodes, write_back=False):
        newest = max(self.copies[i] for i in nodes)
        if write_back:                  # finish what others began
            self.put(newest, nodes)
        return newest[1]

print("1. two reads during one write (W = 2, R = 2)")
for write_back in (False, True):
    s = Store()
    s.put((1, "new"), [0])              # the write has reached node 0
    first = s.read([0, 1], write_back)
    second = s.read([1, 2], write_back)
    s.put((1, "new"), [1])              # now it is confirmed
    print(f"   write back {write_back!s:<5}: {first}, then {second}")

print("2. a write that failed")
s = Store()
s.put((1, "failed"), [0])       # one of three: an error
print("   read from 1 and 2:", s.read([1, 2]))
print("   read from 0 and 1:", s.read([0, 1]))

print("3. a clock that is behind")
s = Store()
s.put((1005, "Ana"), [0, 1])            # her server's clock is fast
s.put((1002, "Ben"), [1, 2])            # later, and also confirmed
print("   read from 1 and 2:", s.read([1, 2]))
```

```text
1. two reads during one write (W = 2, R = 2)
   write back False: new, then old
   write back True : new, then new
2. a write that failed
   read from 1 and 2: old
   read from 0 and 1: failed
3. a clock that is behind
   read from 1 and 2: Ana
```

### 1. A write in progress

```mermaid
sequenceDiagram
  participant A as Node 0
  participant B as Node 1
  participant C as Node 2
  Note over A,C: all copies hold "old"
  Note over A: writer: "new" arrives here
  Note over A,B: read 1 asks 0 and 1: "new"
  Note over B,C: read 2 asks 1 and 2: "old"
  Note over B: writer: "new" arrives here,<br/>write confirmed
```

1. A client writes "new". The message has reached node 0. The one to node 1 is still on its way.
2. Read 1 asks nodes 0 and 1. The newest version is "new". The read ends.
3. Read 2 starts **after** read 1 has ended. It asks nodes 1 and 2, and both still hold "old".
4. The write reaches node 1, and is confirmed.

Both reads asked two nodes. The write waited for two. The arithmetic was respected, and yet the value went from new to old. You know from [consistency models](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md) that no single copy could have done this.

The cure is in the second line of the output. Before read 1 returns "new", it **writes "new" back** to a quorum. Now nobody can miss it. In effect, the reader finishes the writer's work. A classic paper by Attiya, Bar-Noy and Dolev [proved](https://groups.csail.mit.edu/tds/papers/Attiya/TM-423.pdf) that with majorities, one writer, and reads that write back, you get a linearizable value without any leader. Several writers work too, if each first asks a majority for the current version and then chooses a higher one. The price is a second round trip.

### 2. A write that failed

A write reaches one node, and the other two do not answer. The client gets an error. What is the value now?

It is **undecided**. A read of nodes 1 and 2 says "old". A read of nodes 0 and 1 says "failed", the value that the client was told did not succeed. If a later read repairs the copies, the "failed" write spreads and becomes permanent.

Nobody rolls back. There is no transaction around the three nodes, and the one that accepted the write does not know that the others didn't. So an error from a quorum write is the *unknown* outcome from [timeouts](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#a-timeout-is-not-an-answer) once more. Write the same value again until it is confirmed, and make the operation safe to repeat.

### 3. A clock that is behind

How does a replica know which version is newer? In many stores by a **timestamp**, and the higher one wins. That is **last write wins** (LWW). The name promises too much. It should be "highest timestamp wins".

In the program, Ana writes first, through a server whose clock runs fast. Ben writes later, through a server with a lower time. His write is confirmed by two nodes. Then a read from exactly these two nodes returns Ana's value. Ben's write was **confirmed and lost**, with no failure and no concurrency at all. The two machines disagreed by 3 on what time it was.

Even with perfect clocks, LWW drops one of two concurrent writes in silence. That is fine for "last seen online". It is not fine for a shopping cart.

The better way is to notice that neither write knew of the other, **keep both**, and let the application merge them. For that you need versions that show who had seen what, called *version vectors*. How they work, and why clocks disagree, is the subject of [time, clocks and ordering](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md).

### So what do you have?

With W + R > N, and no failures or overlapping operations, a read returns the latest confirmed write. That is useful, and much better than reading one random copy. It is not a lock, not a transaction, and not safe for "read, then decide, then write". Even with the write-back, a quorum register gives you reads and writes only. A [compare-and-set](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md#where-you-need-it) needs [consensus](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md).

## Build it: cut a real cluster in two

Now with a real database. Apache Cassandra is a [wide-column store](https://sanoy24.github.io/system-design-academy-site/specialized-databases/index.md) without a leader. You choose W and R for each request, as a **consistency level**: `ONE`, `QUORUM` (a majority) or `ALL`.

You need about 4 GB of free memory. Start the nodes one after another. Each takes a minute or two.

```bash
docker network create cass-net
docker run -d --name cass1 --hostname cass1 --network cass-net \
  -e CASSANDRA_SEEDS=cass1 -e MAX_HEAP_SIZE=512M \
  -e HEAP_NEWSIZE=128M cassandra:5
```

Wait until `docker exec cass1 cqlsh -e "SHOW VERSION"` answers. Then run the second command again with `cass2` as name and hostname, wait in the same way, and then with `cass3`. (`CASSANDRA_SEEDS` stays `cass1`: it is the node that newcomers ask first.) At the end this shows three lines that begin with `UN`, for *up* and *normal*:

```bash
docker exec cass1 nodetool status
```

Create a table with three copies of each row, and a seat:

```bash
docker exec cass1 cqlsh -e "
  CREATE KEYSPACE shop WITH replication =
    {'class': 'SimpleStrategy', 'replication_factor': 3};
  CREATE TABLE shop.seat (id text PRIMARY KEY, holder text);
  CONSISTENCY QUORUM;
  INSERT INTO shop.seat (id, holder) VALUES ('12A', 'free');"
```

### The partition

Unplug the third node from the network. Then wait until `nodetool status` on `cass1` shows it as `DN`, *down*, which takes some seconds:

```bash
docker network disconnect cass-net cass3
```

On the majority side, sell the seat to Ben:

```bash
docker exec cass1 cqlsh -e "CONSISTENCY QUORUM;
  UPDATE shop.seat SET holder = 'Ben' WHERE id = '12A';
  SELECT * FROM shop.seat;"
```

```text
Consistency level set to QUORUM.

 id  | holder
-----+--------
 12A |    Ben
```

Now ask the lonely node, first with `QUORUM`, then with `ONE`:

```bash
docker exec cass3 cqlsh -e "CONSISTENCY QUORUM;
  SELECT * FROM shop.seat;"
docker exec cass3 cqlsh -e "CONSISTENCY ONE;
  SELECT * FROM shop.seat;"
```

The first gives an error that contains this:

```text
Cannot achieve consistency level QUORUM
'required_replicas': 2, 'alive_replicas': 1
```

The second gives an answer, and it is out of date:

```text
 id  | holder
-----+--------
 12A |   free
```

This is [CAP](https://sanoy24.github.io/system-design-academy-site/cap-pacelc/index.md) on your own computer. **One database, one node, one minute: with `QUORUM` it refuses, with `ONE` it answers and is wrong.** Is Cassandra "AP"? The question has no answer without the consistency level.

### Losing a confirmed write

The clerk at the cut-off node believes that the seat is free, and sells it to Ana with `ONE`:

```bash
docker exec cass3 cqlsh -e "CONSISTENCY ONE;
  UPDATE shop.seat SET holder = 'Ana' WHERE id = '12A';"
docker network connect cass-net cass3
```

Give the nodes half a minute to find each other. Then ask with a quorum:

```bash
docker exec cass1 cqlsh -e "CONSISTENCY QUORUM;
  SELECT holder, writetime(holder) FROM shop.seat;"
```

```text
 holder | writetime(holder)
--------+-------------------
    Ana |  1798202865173253
```

(Your number will differ. It is the time of the write in microseconds.)

Ben's sale was confirmed by a **majority**, and it is gone. Ana's was accepted by one isolated node, a few seconds later. The higher timestamp won. There was no error and no log entry.

The lesson: a quorum protects a value only if **every writer** uses it. One program somewhere that writes with `ONE` is enough to undo it. And a plain write never checks what it replaces. To sell a seat, use a conditional write (`UPDATE ... IF holder = 'free'`), which Cassandra runs through a consensus protocol, [with linearizable consistency](https://cassandra.apache.org/doc/latest/cassandra/architecture/guarantees.html), at a higher price.

Leave the cluster running for the next section.

## How the copies come together again

After the reconnection, node 3 had Ben's write to receive, and the others had Ana's. Who told them? A leaderless store needs ways to spread what some replica missed. There are three, and each covers a gap that the others leave.

### Hinted handoff

When a replica does not answer a write, the coordinator stores a **hint**: "this write is for node 3". When node 3 is back, the hint is delivered. This is **hinted handoff**, and it is what repaired your cluster a moment ago.

It is quick and cheap, and it has limits. If the coordinator dies, its hints die with it. And hints are not kept for ever: Cassandra collects them for a node for [3 hours by default](https://cassandra.apache.org/doc/latest/cassandra/managing/operating/hints.html). A node that was away for a day misses 21 hours of writes. The documentation calls hints "best effort".

### Read repair

A read with R > 1 compares several copies. If one is old, the coordinator sends it the newest version. This is **read repair**. To see it, switch hints off and cut node 3 off again:

```bash
docker exec cass1 nodetool disablehandoff
docker exec cass2 nodetool disablehandoff
docker exec cass3 nodetool disablehandoff
docker network disconnect cass-net cass3
```

When it is shown as `DN`, write two new seats, and reconnect:

```bash
docker exec cass1 cqlsh -e "CONSISTENCY QUORUM;
  INSERT INTO shop.seat (id, holder) VALUES ('12B', 'Cleo');
  INSERT INTO shop.seat (id, holder) VALUES ('12C', 'Dan');"
docker network connect cass-net cass3
```

Once all three are `UN` again, read **one** of the two seats from all copies:

```bash
docker exec cass1 cqlsh -e "CONSISTENCY ALL;
  SELECT * FROM shop.seat WHERE id = '12B';"
```

What does node 3 hold now? With `ONE` the coordinator may ask any replica, so cut node 3 off once more. Then it can only ask itself:

```bash
docker network disconnect cass-net cass3
```

```bash
docker exec cass3 cqlsh -e "CONSISTENCY ONE;
  SELECT * FROM shop.seat WHERE id = '12B';
  SELECT * FROM shop.seat WHERE id = '12C';"
docker network connect cass-net cass3
```

```text
 id  | holder
-----+--------
 12B |   Cleo

(1 rows)

 id | holder
----+--------

(0 rows)
```

Nobody ever sent Cleo's row to node 3 as a write. The read of all copies repaired it. Dan's row was not read, and is still missing.

Cassandra finishes this repair *before* it answers the client, by default. Its documentation gives the reason: ["monotonic quorum reads"](https://cassandra.apache.org/doc/latest/cassandra/managing/operating/read_repair.html), so that of two successive quorum reads the second never returns something older. It is the write-back from `quorum.py`, in production.

The limit is clear: read repair fixes only what is **read**. If nobody asks for Dan's row until the other two copies are lost, it is gone.

### Anti-entropy and Merkle trees

So something must compare *everything* from time to time. That is **anti-entropy repair**. How do two nodes compare a billion rows without sending them?

They compare hashes. A [hash](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md#the-hash-function-first) is a short fingerprint of data. One hash of the whole table would say *whether* there is a difference, not *where*. A hash of each row would say where, and there would be a billion of them. A **Merkle tree** gives both:

```mermaid
flowchart TB
  R["Root<br/>hash of both below"] --> A["Rows 1 to 4<br/>same on both nodes"]
  R --> B["Rows 5 to 8<br/>differs"]
  B --> C["Rows 5 and 6<br/>differs"]
  B --> D["Rows 7 and 8<br/>same"]
```

1. Each leaf is the hash of a row. Each node above is the hash of its two children.
2. Two replicas compare their roots. If they are equal, all the data is equal, and they are done after one comparison.
3. If not, they compare the children, and go down **only where the hashes differ**. "Rows 1 to 4" is equal, so nobody looks further there.
4. At the bottom are the rows to exchange.

Save this as `merkle.py`:

```python
import hashlib

def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()[:16]

def build(rows):
    """levels[0] is the root, the last level has one hash per row."""
    levels = [[digest(f"{key}={value}") for key, value in rows]]
    while len(levels[0]) > 1:
        below = levels[0]
        levels.insert(0, [digest(below[i] + below[i + 1])
                          for i in range(0, len(below), 2)])
    return levels

def compare(mine, theirs):
    """Walk down only where the hashes differ."""
    suspects, compared = [0], 0
    for level in range(len(mine)):
        compared += len(suspects)
        suspects = [i for i in suspects
                    if mine[level][i] != theirs[level][i]]
        if level < len(mine) - 1:
            suspects = [c for i in suspects for c in (2*i, 2*i + 1)]
    return suspects, compared

rows = [(f"user{i}", i) for i in range(2 ** 16)]
print("rows   differing   hashes compared")
for broken in ([], [40000], [5, 40000, 60001]):
    other = list(rows)
    for i in broken:
        other[i] = (rows[i][0], "stale")
    found, compared = compare(build(rows), build(other))
    assert found == broken
    print(f"{len(rows)} {len(found):>7}{compared:>15}")
```

```text
rows   differing   hashes compared
65536       0              1
65536       1             33
65536       3             91
```

Finding one bad row among 65,536 took 33 comparisons: the root, and two hashes on each of the 16 levels below. Three bad rows took 91. The number grows with the *depth* of the tree and the number of differences, hardly with the amount of data.

What is not free is building the tree, because every row must be read. Real systems use one leaf for a range of rows, so a single difference makes them send the whole range. In Cassandra the operator starts this repair, or a scheduler does. When all nodes are `UN`, run it, and node 3 receives everything it lacks, Dan's row included:

```bash
docker exec cass3 nodetool repair --full shop
docker rm -f cass1 cass2 cass3
docker network rm cass-net
```

### Deleted rows that come back

A delete is dangerous without a leader. Suppose node 3 is away while you delete a row on nodes 1 and 2. When it returns, it has the row and the others have nothing. Did node 3 miss a delete, or did the others miss an insert?

So a delete is stored as a write, a [tombstone](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md), with its own timestamp. It wins against the old value. But tombstones take space, and one day they must be removed. If that happens before node 3 has heard of the delete, the old row spreads again, and the deleted data **returns from the dead**.

Cassandra keeps tombstones for [ten days by default](https://cassandra.apache.org/doc/latest/cassandra/managing/operating/compaction/tombstones.html). Its documentation therefore advises repairing [every node at least once every seven days](https://cassandra.apache.org/doc/latest/cassandra/managing/operating/repair.html). A node that was away longer than the ten days must not be switched on again as it is. Empty it and let it copy its data from the others.

| Mechanism | Fixes | Misses |
|---|---|---|
| Hinted handoff | Writes during a short absence | Long absences; hints lost with their coordinator |
| Read repair | Data that is read with R > 1 | Data that nobody reads |
| Anti-entropy | Everything, some day | Costs disk reads and network; must be scheduled |

Together they are what makes "eventually" in *eventual consistency* come true. It does not happen by itself.

## Sloppy quorums

With N = 3 and W = 2, a key cannot be written when two of its three replicas cannot be reached, even if a hundred other nodes are healthy. Dynamo's designers did not accept that. A customer must always be able to add to the cart.

Their answer is the **sloppy quorum**: use the first N *healthy* nodes on the ring, not the first N nodes. If A is down, the write goes to D, together with a hint that it belongs to A. D counts towards W.

What does that do to the arithmetic? Suppose the key belongs to A, B and C.

1. A and B are cut off from the client's coordinator. The write goes to C and D. W = 2 is reached: "ok".
2. Another client can reach A and B, and not C. It reads from A and B. R = 2 is reached. Neither has the write.

W + R = 4 > 3, and the two groups share **no node**, because they were chosen from four nodes and not three. A sloppy quorum is a promise about *durability*: two machines have your data. It says little about what a read finds. It is a sensible choice, but it is not a quorum in the sense of the proof.

A **strict** quorum counts only the nodes on the key's own list. In Cassandra, hints do not help to reach `QUORUM`. Only the level `ANY`, which exists just for writes, is [satisfied by a stored hint](https://cassandra.apache.org/doc/latest/cassandra/architecture/dynamo.html).

## Gossip: how nodes hear the news

All of this needs shared knowledge: which nodes exist, which keys they own, and who seems to be down. There is no leader to ask. In **gossip**, each node regularly picks a random other node, and the two exchange what they know. News travels like a rumour.

Save this as `gossip.py`. One node knows something new. In every round, each living node contacts one random node:

```python
import random

def rounds(n, dead, rng):
    """Rounds until every living node knows the news."""
    alive = list(range(dead, n))
    knows = {alive[0]}
    count = 0
    while len(knows) < len(alive):
        count += 1
        for node in alive:              # each calls one random node
            other = rng.randrange(n)
            if other >= dead and (node in knows or other in knows):
                knows |= {node, other}  # they swap what they know
    return count

rng = random.Random(1)
print("nodes   all alive   20% dead   (average rounds of 20 runs)")
for n in (10, 100, 1000, 10000):
    result = [sum(rounds(n, dead, rng) for _ in range(20)) / 20
              for dead in (0, n // 5)]
    print(f"{n:>5}{result[0]:>12.1f}{result[1]:>11.1f}")
```

```text
nodes   all alive   20% dead   (average rounds of 20 runs)
   10         2.6        3.2
  100         4.6        5.7
 1000         6.5        8.2
10000         8.1       10.9
```

- From 10 nodes to 10,000, the size grows a thousand times, and the rounds only from about 3 to 8. While few nodes know, their number multiplies in each round.
- With a fifth of the nodes dead, it takes a little longer and still works. There is no special node whose loss stops it.
- Each node sends one message per round, whatever the size of the cluster. Compare that with everyone sending heartbeats to everyone.

(In this program the nodes act one after another within a round, so news can make several hops in one. With truly simultaneous rounds the numbers are somewhat higher, and grow in the same way.)

Cassandra gossips [every second](https://cassandra.apache.org/doc/latest/cassandra/architecture/dynamo.html). Its nodes exchange heartbeat counters this way, and **each node decides for itself** who is down. The decision is not passed on.

### What gossip cannot do

Gossip makes knowledge spread. It does not make nodes *agree*. At any moment some have heard and others have not, and nobody knows when everyone has. It is eventual consistency, applied to the cluster itself.

That brings back a warning from [consistent hashing](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md#what-it-does-not-solve): **disagreement about membership**. If one coordinator thinks that a key belongs to A, B and C, and another has heard of a new node and thinks B, C and D, their majorities can be {A, B} and {C, D}. No node in common, and again W + R > N was true in each head.

So a node that is *silent* and a node that has *left* must be treated differently:

- **Silent** is a local opinion. It may change routing and create hints. It must not move data.
- **Joining or leaving** changes who owns what. Dynamo and Cassandra want an [explicit command](https://cassandra.apache.org/doc/latest/cassandra/architecture/dynamo.html) for it, one change at a time. Systems that need more certainty let a small consensus group decide on numbered member lists.

## Worked example: choosing N, W and R

A shop stores carts: 10,000 reads and 1,000 writes per second, on three nodes, N = 3. Each node is down or unreachable 1% of the time, independently. (Example numbers.)

**Load.** Every write goes to all three nodes, whatever W is: 1,000 writes per second on each. A read goes to R nodes. With R = 2 each node handles 2 × 10,000 ÷ 3 = 6,667 reads per second. With R = 1 it is 3,333.

**Availability.** For W = 2 or R = 2, at least two of three must be up. The chance of failure is 3 × 0.01² × 0.99 + 0.01³ = 0.0298%, or about 157 minutes a year. With W = 3 it is 1 − 0.99³ = 2.97%, about 260 hours a year. With W = 1 it is 0.0001%.

**What can go wrong for a cart?**

- *W = 1, R = 1.* The customer adds an item and does not see it. And if the one node that has the write burns down, the item is lost.
- *W = 2, R = 2.* The customer sees the item. Every read costs twice the work. Two tabs that change the cart at the same moment: with LWW on the whole cart, one change vanishes.
- *W = 2, R = 1.* Durable, cheap to read, sometimes stale.

**Decision.** W = 2, R = 2, and **do not store the cart as one value**. Store each item as its own row. Then two concurrent changes touch different rows, and nothing needs merging. The [data model](https://sanoy24.github.io/system-design-academy-site/key-value-document/index.md) removed a conflict that no choice of W and R could.

At checkout, "is it in stock?" is another kind of question. It needs a conditional write, and not a quorum read.

## Trade-offs

| | Leader and followers | Leaderless quorum |
|---|---|---|
| Loss of a node | Failover, seconds without writes | No interruption while W and R can be met |
| Order of writes | One log, one order | None; versions decide, conflicts are possible |
| Slow node | A slow leader slows everything | Hidden, if it is not needed for the quorum |
| Rules such as "only if free" | Easy at the leader | Needs an extra protocol |

Choose leaderless when writes must always succeed, conflicts are rare or can be merged, and access is by key. Choose a leader when the order matters, when you need constraints and transactions, or when the team does not want to reason about conflicts. For most business data that means a leader.

## In real systems

**Dynamo**, which Amazon described in 2007, brought these techniques together: consistent hashing, sloppy quorums, hinted handoff, Merkle trees and gossip. In one 24-hour measurement of the shopping cart, [99.94% of requests saw exactly one version](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf). The authors found that additional versions came from many concurrent writers, usually automated programs, and not from failures.

**DynamoDB is not Dynamo.** The cloud service with the similar name works differently: each partition has three replicas and an [elected leader](https://www.usenix.org/system/files/atc22-elhemali.pdf), chosen with a consensus protocol. Only the leader accepts writes, and it confirms them after a quorum has stored the log record. So quorums live on *inside* leader-based systems. There the leader provides the order, and the majority provides safety.

**Cassandra** took much of its design from Dynamo, but resolves conflicts by [last write wins for each column](https://cassandra.apache.org/doc/latest/cassandra/architecture/dynamo.html), and its documentation says plainly that correctness depends on synchronised clocks. For several data centers it offers `LOCAL_QUORUM`: a majority among the replicas in the coordinator's data center. That avoids a long trip, and promises the latest write only within that data center.

**How stale is R = W = 1 in practice?** Researchers [measured and modelled it](http://www.bailis.org/papers/pbs-vldb2012.pdf) with latencies from production systems. In one, 99.9% of reads were consistent 45.5 ms after a write with spinning disks, and 1.85 ms after with solid-state drives. So weak settings are often nearly fresh. "Often" and "nearly" are the words to weigh.

## Common mistakes

**"W + R > N, so it is strongly consistent."** It guarantees overlap with confirmed writes. Concurrent operations, failed writes, clocks and sloppy quorums break the rest.

**Reading `QUORUM`, writing `ONE`.** With N = 3 that is 2 + 1 = 3, and not more than 3. Both sides must take part.

**Treating a failed quorum write as "not written".** It may appear later. Repeat it until it is confirmed.

**Building a counter or a lock from quorum reads and writes.** Two clients read 41 and both write 42.

**Never running repair.** Everything seems fine until a deleted customer returns.

**Ignoring clocks.** With last write wins, a server whose clock is a minute ahead wins every conflict for a minute.

## Exercises

### 1. Do they overlap?

For each, say whether a read must meet the latest confirmed write, and how many replicas may be down for writes and for reads: (a) N = 5, W = 3, R = 3; (b) N = 5, W = 4, R = 1; (c) N = 5, W = 4, R = 2; (d) N = 3, W = 1, R = 3. For which can two confirmed writes miss each other?

<details><summary>Solution</summary>

- (a) 6 > 5: yes. Two down for writes, two for reads.
- (b) 5 is not more than 5: no. One for writes, four for reads.
- (c) 6 > 5: yes. One for writes, three for reads.
- (d) 4 > 3: yes. Two for writes, none for reads.

Two writes miss each other when W is not more than half of N. Only in (d): two clients can write to two different nodes, and both hear "ok".

</details>

### 2. Two data centers

A key has three replicas in Paris and three in Osaka, so N = 6. All clients use `LOCAL_QUORUM`, 2 of the 3 near them. A user writes in Paris and then reads in Osaka. What is promised? What would a `QUORUM` over all six need, and what happens if the link between the cities breaks?

<details><summary>Solution</summary>

Nothing is promised about the read. The write waited for two nodes in Paris, the read asks two in Osaka, and these sets share nothing: 2 + 2 is not more than 6. The write was *sent* to Osaka and usually arrives soon.

A `QUORUM` of six is **four** nodes. So at least one node in the other city must answer each request, which costs a trip across the world each time. If the link breaks, neither city can reach four. With two equal halves, **both sides stop**. A third location with at least one replica breaks the tie.

Many teams use `LOCAL_QUORUM` and keep each user in one city.

</details>

### 3. Lose another write

In `quorum.py`, case 3 loses a confirmed write because of clocks. Add a case 4 in which two clients write with *the same* timestamp. Which value wins, and why is it a problem if replicas decide differently?

<details><summary>Solution</summary>

```python
print("4. the same timestamp")
s = Store()
s.put((1000, "Ana"), [0, 1])
s.put((1000, "Ben"), [1, 2])
print("  ", s.copies)
```

It prints `[(1000, 'Ana'), (1000, 'Ben'), (1000, 'Ben')]`. Python compares the pairs, finds the times equal, and takes the greater *value*. That is arbitrary, but **every replica makes the same choice**, whatever order the writes arrive in. So the copies converge.

If each replica kept "the one that came first", node 0 and node 2 could disagree for ever, even after exchanging everything. A rule for conflicts must be the same everywhere and must not depend on the order of arrival. It need not be fair.

</details>

### 4. Repair arithmetic

A node holds 2³⁰ rows (about a billion). How many hash comparisons find one wrong row with a full Merkle tree? Real trees are smaller. If a tree has 2¹⁵ leaves, how many rows does one leaf cover, and what is sent for one wrong row of 1 KB?

<details><summary>Solution</summary>

Full tree: 1 + 2 × 30 = **61** comparisons. `merkle.py` with 2¹⁶ rows gave 1 + 2 × 16 = 33, the same rule.

With 2¹⁵ leaves, each covers 2³⁰ ÷ 2¹⁵ = 2¹⁵ = **32,768 rows**. The comparison takes 1 + 2 × 15 = 31 steps, but it only says that *something* in the leaf differs. The nodes exchange the whole range, about 32 MB, to fix 1 KB. More leaves mean less sent, and more memory for the tree. Comparing smaller key ranges one by one gives finer detail without a bigger tree.

</details>

### 5. Design the settings

A leaderless store with N = 3 will hold: (a) sensor readings, 200,000 per second, never changed; (b) user profiles; (c) one-time discount codes that must be used once. Choose W and R for each, or reject the store.

<details><summary>Solution</summary>

- **(a) Sensor readings.** W = 1, R = 1. They are never changed, so there are no conflicts and no stale versions, only rows that are not there yet. If losing a few readings with a dying node is not acceptable, use W = 2. The load is the same.
- **(b) Profiles.** W = 2, R = 2, so that users normally see their own changes. Store each field in its own column, so that changing the name and the photo at the same time does not lose one of them.
- **(c) Discount codes.** No choice of W and R works. "Read: unused. Write: used" can be done by two people at once, even with W = R = 3. Use the store's conditional write, which runs a consensus protocol, or keep the codes in a relational database with a unique constraint.

</details>

## Check your understanding

```quiz
? Why does W + R > N mean that a read meets the latest confirmed write?
- The coordinator always asks the nodes that took part in the write :: It does not know which nodes these were.
+ Two groups that large must share a node :: Right. Without a shared node they would need more than N nodes.
- All N nodes have stored the write before it is confirmed :: Only W of them have confirmed it.
- Every replica checks with a majority before it answers :: A replica answers from its own copy.
@ quorum overlap

? N = 3, W = 2, R = 2. A read returns the new value, and a later read returns the old one. How is this possible?
- One of the reads must have asked only a single node :: Both asked two. The arithmetic was respected.
- The clocks of the replicas differ :: Clocks can cause other problems. This one happens with perfect versions.
- The write was rolled back between the two reads :: Quorum writes are not rolled back.
+ The write was still in progress :: Yes. It had reached one node. The first read asked that node, and the second did not.
! How many nodes had the new value when the first read ran?
@ limits of quorums

? A write with W = 2 returns an error because only one replica answered. What should the client assume?
+ The value may or may not appear in later reads :: Right. One replica has it, and a repair may spread it.
- Nothing was stored, so the old value remains :: The replica that answered has stored it.
- The store will delete the write from the replica that has it :: There is no rollback.
- The write will certainly be completed by a hint :: It may be, but nobody promises that.
@ limits of quorums

? Ben's write was confirmed with `QUORUM`. Later his value is gone, replaced by one that was written with `ONE` on an isolated node. Why?
% Debugging
- The isolated node had the higher priority in the ring :: The ring decides who stores a key, not whose value wins.
- `QUORUM` protects a value only for as long as the partition lasts :: It never protects against newer writes at all.
+ The other write had the higher timestamp :: Yes. The store compares timestamps, and not how many nodes confirmed a write.
- Read repair chose the value that most replicas had :: Repair chooses the newest version. There is no vote on values.
@ last write wins

? What does a sloppy quorum give up?
- Durability, since fewer than W nodes store the write :: W nodes do store it, though not all of them are the usual ones.
- The ability to write while replicas are down :: That is exactly what it gains.
- The order of writes, which a strict quorum provides :: A strict quorum gives no order either.
+ The guaranteed overlap between writes and reads :: Right. The nodes come from a larger group, so the two sets can miss each other.
@ sloppy quorum

? Hinted handoff and read repair are both on. Why is anti-entropy repair still needed?
+ Rows that nobody reads can stay wrong after a hint is lost :: Yes. Only a full comparison finds these.
- It is needed to elect a new coordinator after a failure :: Any node can coordinate. There is no election.
- Without it, `QUORUM` reads would not be able to answer :: They answer without it.
- It is the only one of the three that uses timestamps :: All of them compare versions in the same way.
@ repair

? Two replicas compare Merkle trees, and the roots are equal. What do they do next?
- Compare the leaves, to be sure :: Equal roots already mean equal data, except for a practically impossible hash collision.
- Exchange the tombstones, which the tree cannot contain :: Tombstones are data, and are covered by the hashes.
+ Nothing, they are done :: Right. The root depends on every row below it.
- Compare their children, since the root is only a summary :: They would go down only if the roots differed.
@ Merkle trees

? A cluster spreads its member list by gossip. During a change, two coordinators have different lists for the same key. What can happen, and how do you limit it?
% Architecture analysis
! What does the proof of W + R > N assume about N?
= The proof assumes that both sides choose from **the same N nodes**. With lists {A, B, C} and {B, C, D}, one may use {A, B} and the other {C, D}: no shared node, so reads can miss confirmed writes, and two writes can miss each other.

Limits: change the membership only by **explicit command** and one node at a time; do not treat a silent node as having left; let a new node copy its data before it counts for reads; give the list a version, and have nodes refuse requests made with an old one. Where that is not enough, a small consensus group decides on the list.
@ gossip and membership

? You need "each username belongs to one user" in a store with N = 3. A colleague suggests: read with R = 3, and if the name is free, write with W = 3. Is it correct?
% Design challenge
= No. Two clients can both read "free" from all three nodes, and then both write. Even W = R = N does not join the read and the write into **one atomic step**. With last write wins, one user silently loses the name. It is also fragile, because one node that is down stops all registrations.

You need a linearizable compare-and-set: the store's conditional insert ("if not exists"), which uses consensus, or a unique constraint in a database with a leader.
@ limits of quorums
```

## Summary

- **Leaderless** stores let any replica accept writes. **N** copies, **W** confirmations, **R** answers.
- **W + R > N** makes a read share a node with every confirmed write. **Majorities** also make any two writes share one.
- That is not linearizability. A write in progress, a failed write, a wrong clock, or a sloppy quorum gives results that no single copy would. Reads that **write back** repair the first; "check, then write" needs consensus.
- **Last write wins** means that the highest timestamp wins. It can drop a confirmed write in silence.
- Copies converge through **hinted handoff**, **read repair** and **anti-entropy** with **Merkle trees**. Repair more often than tombstones expire.
- **Gossip** spreads knowledge quickly and without a leader. It does not create agreement.

Three times in this chapter the trouble came down to one question: *which of these two came first?* Timestamps gave an answer, and it was wrong. Is there a better way to say "before" when every machine has its own clock, and to notice when neither came first? That is the subject of [time, clocks and ordering](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md).

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can explain N, W and R, and prove that W + R > N forces a shared node
I can say why two majorities always overlap, and why even numbers of replicas bring little
I can give a history with W + R > N that is not linearizable, step by step
I can explain why a confirmed write can be lost under last write wins
I can compare hinted handoff, read repair and anti-entropy, and say what each one misses
I can explain how a Merkle tree finds one wrong row with few comparisons
I can say what gossip is good for and why it cannot settle a disagreement
I ran the programs and cut the cluster, and can explain what each consistency level did
```
