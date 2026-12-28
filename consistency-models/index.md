# Consistency Models

> Strong, causal and eventual consistency defined exactly, with timelines to check. Linearizable against serializable, and the session guarantees.

Source: https://sanoy24.github.io/system-design-academy-site/consistency-models/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> "Consistent" is not one promise but many. For each operation, ask what breaks when an answer is old.

Ana uploads a photo and phones Ben: "Look at my page!" Ben opens it. There is no photo. He reloads, and there it is. He reloads once more, and it is gone.

Every machine in this story works as designed. The photo is stored safely on one server and is on its way to two others. Ben's three requests went to three different copies.

Is this a bug? You cannot say until you know **what the system promised**. Some systems promise that Ben will see the photo on the first try. Some promise only that he will see it one day. Both kinds are called "consistent" by the people who sell them. This chapter gives you the exact words, so that you can ask for what you need and recognise what you are getting.

## What you will learn

By the end of this chapter you should be able to:

- Explain what a consistency model is, and check a small history against one.
- Define **linearizability**, and find a violation in a timeline.
- Separate linearizable from **serializable**, and give an example of each without the other.
- Say what **causal consistency** and the four **session guarantees** add to eventual consistency.
- State exactly what **eventual consistency** promises, and what it does not.
- Choose a model for each operation of an application, and defend the cost.

You need [what makes a system distributed](https://sanoy24.github.io/system-design-academy-site/distributed-challenges/index.md) and [isolation and locking](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md). [Replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md#what-users-see) showed you replication lag, read-your-writes and monotonic reads. They return here as members of a larger family.

## Notice boards in a school

A school has one timetable, and a copy of it on four notice boards. When a lesson moves, the caretaker walks round and changes the boards one after another. What may the head teacher promise the students?

- "All boards always agree, as if there were only one." Then nobody may read any board while the caretaker is walking. Everyone waits.
- "If you have seen a change, you will not later see the old plan." Possible without waiting, if every student always uses the same board.
- "If the board says *moved again*, the first move is on the board too." The caretaker must carry the changes in the right order.
- "If the changes stop, all boards will agree in the end." This costs nothing. It also does not help the student who is standing there now.

Four promises, four prices. None of them says "consistent" or "not consistent". The comparison is weak in one point: the caretaker never disappears between two boards, and messages do.

## A contract about histories

A **consistency model** is a contract between a data store and the programs that use it. It says which results a read may return. If the store ever returns something outside the contract, the store is broken. If the result is inside the contract and your program cannot handle it, your program is broken.

To judge a result, you write down a **history**: every operation, with the time it started and the time its answer arrived. An operation is never a point. It lasts as long as the message travels and the server works.

```text
time  ------------------------------------------------------->
Ana      |------------- write 1 -------------|
Ben            |- read -|
Cleo                                             |- read -|
```

The value was 0 before. Look at the two readers:

- Ben's read **overlaps** Ana's write. Neither finished before the other began, so they are **concurrent**. Did the write take effect before the read or after it? Nobody can say, so both 0 and 1 are reasonable answers.
- Cleo's read began after Ana's write had finished. Does she have to see 1? That depends on the model. It is the most important question you can ask about one.

A model never describes how the store works inside. It speaks only of what clients can observe.

## Linearizability: as if there were one copy

**Linearizability** is the promise that a store with many copies behaves like a store with one copy, where each operation happens in an instant. More exactly, in the words of [Herlihy and Wing, who defined it](https://cs.brown.edu/~mph/HerlihyW90/p463-herlihy.pdf), each operation appears to take effect instantaneously *at some point between its invocation and its response*.

So for every operation you may choose one instant, anywhere between its start and its end. If you can choose them so that the results make sense for a single copy, the history is linearizable. If no choice works, it is not.

Three rules follow for a single value:

1. **A finished write is visible to everyone.** Any read that starts after the write has ended returns that value or a newer one, whoever asks and whichever copy answers.
2. **No going back, for anybody.** Once *one* read has returned the new value, every read that starts after it must return it too, even if the write is still in progress.
3. **During a write, a read may return the old or the new value.** Linearizable does not mean "the newest value at the moment the answer arrives". By the time you read the answer, it may be old.

Rule 2 surprises people. Look at this history:

```text
time  ------------------------------------------------------->
Ana      |----------------- write 1 -----------------|
Ben            |- read 1 -|
Cleo                          |- read 0 -|
```

The write is not finished, so you might expect that anything goes. But Ben saw 1. So the write's instant lies before the end of Ben's read. Cleo started after that, and she saw 0. No single copy could have done this. A store that updates its copies one at a time, and lets clients read any copy, produces exactly this history. It is why "I wrote to all copies before I confirmed" is not enough.

### What makes it valuable

With a linearizable store you can forget that there are copies. In particular, **messages outside the store work**. When Ana phones Ben, the store knows nothing of the call. Linearizability covers it anyway, because the promise is about real time: her upload finished, so his later read shows the photo.

It also composes: if every single object is linearizable, a history over all of them together is linearizable too. Many other models lack this property.

### Where you need it

- **Deciding a winner.** "The first to write this row is the primary." If two nodes can each read "nobody yet", you have two primaries.
- **Uniqueness.** One owner for a username, one buyer for a seat.
- **A signal that travels by another road.** A web server saves an image to a store and then puts a job in a queue: "resize image 7". The worker is quick, reads the image from another copy, and gets "not found", or worse, the previous version. The queue was faster than the replication.

Reading is not enough for the first two. "Read, find that it is free, then write" is two operations, and another client fits between them. You need one operation that checks and writes, such as [compare-and-set](https://sanoy24.github.io/system-design-academy-site/key-value-document/index.md). A store that offers a linearizable compare-and-set can be used to build locks, elections and unique names. It is harder to build than linearizable reads and writes alone, and needs [consensus](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md).

### What it costs

If all reads and writes go to one node that handles them one by one, linearizability is nearly free. The price appears when you want what copies are for:

- **Latency.** The nearest copy cannot answer alone, because it cannot know whether another copy has accepted something newer. Either the read or the write must wait for a conversation with other nodes.
- **Availability.** If that conversation is impossible, the node must refuse or wait. The next chapter, [CAP and PACELC](https://sanoy24.github.io/system-design-academy-site/cap-pacelc/index.md), is about this.

And "read from the primary" is not quite the solution it seems. A primary that was [frozen, or cut off](https://sanoy24.github.io/system-design-academy-site/distributed-challenges/index.md#build-it-slow-or-dead), may have been replaced without knowing it. It would answer from the past. To be linearizable, it must first make sure that it is still the primary.

## Build it: a checker

The definition can be turned into a program directly: try every order that respects real time, and see whether a single copy could have given these answers. Save this as `linear.py`:

```python
from collections import namedtuple

Op = namedtuple("Op", "who kind value start end")

def real_time(a, b):
    """a finished before b began, whoever the clients are"""
    return a.end < b.start

def same_client(a, b):
    """a came before b on one client; other clients do not count"""
    return a.who == b.who and a.end < b.start

def explain(todo, before, value=0):
    """Find one order that a single copy could have produced."""
    if not todo:
        return []
    for op in todo:
        if any(before(other, op) for other in todo):
            continue                    # something must come first
        if op.kind == "read" and op.value != value:
            continue                    # one copy would not say this
        rest = [other for other in todo if other is not op]
        after = op.value if op.kind == "write" else value
        order = explain(rest, before, after)
        if order is not None:
            return [op] + order
    return None

def text(op):
    return f"{op.who} {op.kind}s {op.value}"

def check(title, *history):
    print(title)
    for name, rule in (("linearizable", real_time),
                       ("sequential", same_client)):
        order = explain(list(history), rule)
        found = " -> ".join(map(text, order or []))
        print(f"  {name + ':':<14}", found or "no order fits")

check("1. old value during the write",
      Op("Ana", "write", 1, 0, 50), Op("Ben", "read", 0, 10, 20))
check("2. new value, then old, during the write",
      Op("Ana", "write", 1, 0, 50), Op("Ben", "read", 1, 10, 20),
      Op("Cleo", "read", 0, 30, 40))
check("3. old value after the write",
      Op("Ana", "write", 1, 0, 50), Op("Ben", "read", 0, 60, 70))
check("4. own write is missing",
      Op("Ana", "write", 1, 0, 50), Op("Ana", "read", 0, 60, 70))
```

How `explain` works:

- `todo` holds the operations not yet placed. The function picks one that may come next, places it, and calls itself with the rest.
- `before` is the rule that forbids an order. For linearizability it is `real_time`: if an operation finished before another began, it must come first.
- A write changes the value. A read is accepted only if it returned the current value.
- If a choice leads nowhere, the function goes back and tries another. `None` means that nothing worked.

```text
1. old value during the write
  linearizable:  Ben reads 0 -> Ana writes 1
  sequential:    Ben reads 0 -> Ana writes 1
2. new value, then old, during the write
  linearizable:  no order fits
  sequential:    Cleo reads 0 -> Ana writes 1 -> Ben reads 1
3. old value after the write
  linearizable:  no order fits
  sequential:    Ben reads 0 -> Ana writes 1
4. own write is missing
  linearizable:  no order fits
  sequential:    no order fits
```

- **History 1** is fine. The read is placed before the write, although it *started* later. They overlapped, so this is allowed.
- **History 2** is the surprise from above: no order fits.
- **History 3** is Ana and Ben on the telephone. The write was finished and Ben got the old value.
- **History 4** fails even the weaker rule.

The number of possible orders grows very fast, so this program is only for short histories. Serious testers use the same idea with better search. [Jepsen](https://jepsen.io/consistency/models), which tests databases by recording histories while it breaks the network, publishes a map of the models that you will find useful as a reference.

### Sequential consistency, the second line

The program also tested a weaker promise. **Sequential consistency** says that there is *one order* of all operations that everyone agrees on, and that each client's own operations appear in it in the order the client made them. It does not have to match real time between *different* clients.

So histories 2 and 3 pass. In history 3 the store may say: "in our order, Ben's read came first." Ben cannot prove anything from inside the store. Only the telephone call shows that it is false.

A follower that applies the primary's log in order, but late, gives its readers this kind of view: a correct past. It is worth knowing because it shows exactly what linearizability adds, which is **real time**.

## Linearizable is not serializable

These two words sound alike and are confused more than any others in this field. They answer different questions.

| | **Linearizable** | **Serializable** |
|---|---|---|
| About | Single operations on one object | Transactions over many objects |
| Promises | Each operation takes effect at one instant between start and end | The result equals *some* order of whole transactions, one after another |
| Real time | Must be respected | Says nothing about it |
| Comes from | Distributed systems | Databases, the I in [ACID](https://sanoy24.github.io/system-design-academy-site/transactions/index.md) |

**Linearizable, but not serializable.** Remember the [two doctors on call](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md#write-skew-and-serializable). At least one must stay on duty. Suppose each doctor's status is one object in a perfectly linearizable store.

1. Bo reads both statuses: both on call.
2. Cy reads both statuses: both on call.
3. Bo writes "off" to his own. Cy writes "off" to his own.

Every single read returned the newest value and every write was visible at once. Still nobody is on call. The rule spans two objects and several steps, and linearizability never promised anything about that.

**Serializable, but not linearizable.** Transaction T1 moves 100 from savings to checking, and commits. Afterwards you start T2, which only reads both accounts, and it shows the state *before* T1. Is that serializable? Yes: the order "T2, then T1" explains it perfectly. The total is right and no rule is broken. It is just not the present. A read-only transaction that runs on a consistent but old snapshot can behave like this.

If you want both, the name is **strict serializability**: transactions appear to run one at a time, in an order that respects real time. Google calls Spanner's version [external consistency](https://docs.cloud.google.com/spanner/docs/true-time-external-consistency). It is the strongest promise in common use.

A trap to know: etcd, a store for cluster settings, reads linearizably by default and offers a cheaper mode called [`serializable`](https://etcd.io/docs/v3.7/learning/api_guarantees/). Its documentation says that this mode **may return stale data**. If you know only the word from database isolation levels, you would expect the strongest option.

## Causal consistency: cause before effect

Linearizability puts *all* operations in one order. Is that necessary? Consider a chat:

1. Ana: "I lost my cat."
2. Ana: "Found him!"
3. Ben, who has read both: "Wonderful!"
4. Cleo, who has read none of them: "Lunch at noon?"

If some reader sees 1 and 3 without 2, Ben looks heartless. If the reader sees Cleo's message first or last, nobody cares.

**Causal consistency** promises this and no more: if one operation could have influenced another, everybody sees them in that order. Operations that could not have influenced each other may appear in different orders to different readers.

"Could have influenced" has three cases:

- The same client did one after the other.
- One client **read** what another wrote, and then did something.
- A chain of the two above.

It says *could have*. The store does not know whether Ben's message was really an answer. He had seen message 2 when he wrote message 3, and that is enough. The relation has a name, *happens-before*, and [time, clocks and ordering](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md) shows how a system can track it without trusting anybody's watch.

### Watch it hold back a message

The simplest method is to send with each message a list of the messages its writer had seen. A replica that lacks one of them **waits** before showing the message. Save this as `causal.py`:

```python
class Replica:
    def __init__(self, careful):
        self.careful = careful
        self.shown, self.waiting = [], []

    def receive(self, name, needs, text):
        self.waiting.append((name, needs, text))
        progress = True
        while progress:                 # one arrival may free others
            progress = False
            for message in list(self.waiting):
                have = {m[0] for m in self.shown}
                if not self.careful or set(message[1]) <= have:
                    self.waiting.remove(message)
                    self.shown.append(message)
                    progress = True

# name, the messages its writer had already seen, text
question = ("m1", [], "Ana:  I lost my cat")
news = ("m2", ["m1"], "Ana:  Found him!")
reply = ("m3", ["m1", "m2"], "Ben:  Wonderful!")
other = ("m4", [], "Cleo: Lunch at noon?")

for careful in (False, True):
    print("with dependencies" if careful else "as they arrive")
    replica = Replica(careful)
    for message in (question, reply, other, news):
        replica.receive(*message)
        print(f"  {message[0]} arrives, shown:",
              " ".join(m[0] for m in replica.shown))
```

The network delivers "Found him!" last:

```text
as they arrive
  m1 arrives, shown: m1
  m3 arrives, shown: m1 m3
  m4 arrives, shown: m1 m3 m4
  m2 arrives, shown: m1 m3 m4 m2
with dependencies
  m1 arrives, shown: m1
  m3 arrives, shown: m1
  m4 arrives, shown: m1 m4
  m2 arrives, shown: m1 m4 m2 m3
```

- Without dependencies, `m3` appears straight after `m1`: "I lost my cat." "Wonderful!"
- With them, `m3` is held back until `m2` is there. `m4` depends on nothing, so nobody waits for it.

A real system cannot carry a list of everything a user ever saw, so it compresses the information. How to do that is the subject of the clocks chapter.

### Why it is interesting

A replica can keep the causal promise **without asking any other replica at the time of the request**. It only delays showing what it has just received. So reads and writes stay local and quick, and they continue during a network partition, for clients that keep talking to the same replica. For geographically distant copies this is close to the best you can get without waiting, as the [COPS paper](https://www.cs.princeton.edu/~mfreed/docs/cops-sosp11.pdf) argued for data stores at large web companies.

Three limits:

- Causal order does **not** say who wins when two clients change the same thing at the same time. Those writes are concurrent, so each replica could keep a different one for ever. A useful store adds a rule that makes them converge. The COPS authors call the combination *causal+*.
- It cannot see messages outside the store. When Ana phones Ben, the store has no record of it. Ben may still see the old page.
- It gives no uniqueness. Two people can buy the same seat on two sides of the world, and neither purchase caused the other.

## Session guarantees

Often the only complaint that matters is "the site forgot what *I* just did". Four promises about the view of a single client, in one **session**, were [described in 1994](https://www.cs.cornell.edu/courses/cs734/2000FA/cached%20papers/SessionGuaranteesPDIS_1.html) by researchers at Xerox PARC:

| Guarantee | In one session | Without it |
|---|---|---|
| **Read your writes** | Reads show your earlier writes | You change your password, and the new one is refused |
| **Monotonic reads** | Reads never go back in time | A comment appears, and vanishes on reload |
| **Monotonic writes** | Your writes are applied everywhere in your order | "Create album" arrives after "add photo to album" |
| **Writes follow reads** | Your write is ordered after what you had read | Your answer reaches others before the question |

You know the first two from [replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md#what-users-see). The last two are about order on *other* replicas. They come for free when a single primary puts all writes into one log. They are easily lost when any replica accepts writes.

All four promises are weaker than causal consistency, which includes them.

### Two ways to provide them

- **Stick to one replica.** Simple. But if a session writes to a primary and reads from a follower, sticking does not help it to read its own writes. And when that replica fails, the session moves to another, and may go back in time.
- **Carry a token.** After each operation the client remembers how new the data was: a log position or a version number. It sends this with the next read. A replica that is not that far waits, passes the request on, or says no.

This simulation has a leader and three followers. A write reaches a follower after 5 to 400 ms. Each of 200 users reads and writes a profile, and half of the writes come from someone else. Save it as `sessions.py`:

```python
import random

LAG = (5, 400)                  # ms until a follower has a write
USERS, STEPS = 200, 200

class Follower:
    def __init__(self):
        self.log = [(0, 0)]     # (time it arrived, version)

    def version(self, now):
        return max(v for when, v in self.log if when <= now)

def run(policy, seed=1):
    rng = random.Random(seed)
    stale = own = backwards = to_leader = reads = 0
    for user in range(USERS):   # each user has a profile of their own
        leader, now, wrote, seen = 0, 0, 0, 0
        followers = [Follower() for _ in range(3)]
        home = followers[user % 3]
        for _ in range(STEPS):
            now += rng.randint(20, 300)
            if rng.random() < 0.2:                   # write
                leader += 1
                for f in followers:     # arrive in order
                    last = f.log[-1][0]
                    due = now + rng.randint(*LAG)
                    f.log.append((max(due, last), leader))
                if rng.random() < 0.5:  # half are by the user
                    wrote = leader      # the rest by someone else
                continue
            reads += 1
            sticky = policy == "sticky"
            chosen = home if sticky else rng.choice(followers)
            version = chosen.version(now)
            need = max(wrote, seen)
            if policy == "leader" or (policy == "token"
                                      and version < need):
                version = leader
                to_leader += 1
            stale += version < leader
            own += version < wrote
            backwards += version < seen
            seen = max(seen, version)
    print(f"{policy:<9}", *(f"{100 * n / reads:>10.1f}%"
          for n in (stale, own, backwards, to_leader)))

print("policy         stale   own lost  backwards  to leader")
for policy in ("any", "sticky", "token", "leader"):
    run(policy)
```

```text
policy         stale   own lost  backwards  to leader
any             17.2%        9.0%        1.2%        0.0%
sticky          17.6%        9.2%        0.0%        0.0%
token            7.5%        0.0%        0.0%        9.7%
leader           0.0%        0.0%        0.0%      100.0%
```

All numbers are shares of the reads. *Own lost* means that the user's own write was missing. *Backwards* means older than something they had already seen.

- **any** follower: one read in six is stale, and one in eleven misses the user's own write.
- **sticky** ends the going back, and does nothing for the rest. The users' own writes go to the leader, and "their" follower is as late as any other.
- **token** removes both user-visible problems. It sends only **9.7%** of the reads to the leader: those where the chosen follower was too far behind *for this user*. Reads are still stale at times (7.5%), but only about things that the user has no knowledge of.
- **leader** is never stale here, and the followers do no work.

The invented lag and habits decide the exact numbers. The pattern holds more widely: a token buys nearly all of what a user can notice, for a small part of the price.

Mind the word *session*. If Ana changes her password on her phone and then opens her laptop, that is a second session with no token, unless you store the token with her account.

## Eventual consistency

**Eventual consistency** promises: *if no new writes are made to an object, eventually all reads return the last written value*. That is close to [Werner Vogels' definition](https://www.allthingsdistributed.com/2008/12/eventually_consistent.html), written when he was explaining Amazon's choices. Another word for it is **convergence**.

Read it as a lawyer would:

- **"If no new writes are made."** For an object that changes all the time, the promise never comes into force.
- **"Eventually"** has no number. One second is allowed. One week is allowed. In the terms of the last chapter, this is a pure [liveness](https://sanoy24.github.io/system-design-academy-site/distributed-challenges/index.md#safety-and-liveness) property. It says nothing about what a read may return in the meantime.
- **"The last written value"** hides a decision. If two replicas accepted different writes at the same time, which is the last? Some rule must choose, and a value that a client was told is saved may disappear.

That sounds useless, yet much of the internet runs on it. DNS works this way, and so do [caches](https://sanoy24.github.io/system-design-academy-site/invalidation-consistency/index.md) with a lifetime. In practice the delay is usually short. But "usually short" is a **measurement**, not a promise. If your program is wrong when the delay is an hour, then it is wrong, because during a partition the delay *will* be an hour.

Two useful additions:

- **Bounded staleness** puts a number on it: a read is at most *t* seconds or *k* versions behind. It needs a plan for the case when the limit cannot be kept. Azure Cosmos DB, for example, [slows down writes](https://learn.microsoft.com/en-us/azure/cosmos-db/consistency-levels) until the lag is back within the limit.
- **A merge rule** that loses nothing, such as keeping both items when two baskets are combined. Data types designed for this are taught in [conflicts and CRDTs](https://sanoy24.github.io/system-design-academy-site/conflicts-crdts/index.md).

## "Strong" is not a precise word

**Strong consistency** usually means "linearizable, or something like it". But it is a label, and each source fills it differently. So look for the sentence that says what a read returns.

| Source | What it says | Watch for |
|---|---|---|
| [Amazon S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/Welcome.html) | Strong read-after-write for objects and listings | No atomic update across keys; settings of buckets are eventually consistent |
| [DynamoDB](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/HowItWorks.ReadConsistency.html) | A strongly consistent read reflects all prior successful writes | Not the default, costs twice as much, not available on global secondary indexes |
| [Azure Cosmos DB](https://learn.microsoft.com/en-us/azure/cosmos-db/consistency-levels) | Strong is linearizable, and is one of five levels | Writes wait for all regions |
| [Redis `WAIT`](https://redis.io/docs/latest/commands/wait/) | Waits for replicas, but "does not make Redis a strongly consistent store" | A confirmed write can still be lost in a failover |

Ask three questions of any claim. For *which operations*, and is it the default? For *one object or several*? And does it still hold *during a failover*?

## The family on one page

```mermaid
flowchart TB
  SS["Strict serializability"] --> S["Serializability<br/>transactions, any order"]
  SS --> L["Linearizability<br/>one object, real time"]
  L --> Q["Sequential<br/>one order for all"]
  Q --> C["Causal<br/>cause before effect"]
  C --> G["Session guarantees<br/>one client's view"]
```

An arrow means "implies": a store that keeps the upper promise also keeps the lower one.

1. At the top, strict serializability joins the two worlds: whole transactions, and real time.
2. To one side, serializability keeps the transactions and drops real time. To the other, linearizability keeps real time and drops the transactions.
3. Below it, each step removes more: real time between clients, then a single order for unrelated operations, then everything beyond one client's own view.

Eventual consistency is missing on purpose. It is a different *kind* of promise. The models in the drawing are safety properties: they limit what a read may return *now*. Eventual consistency says that things get better *later*. A store usually needs one of each, for example "causal, and all replicas converge".

## Worked example: one ticket shop, four promises

A shop sells concert tickets. The leader database is in Frankfurt, and a follower is in Virginia, typically 200 ms behind. A round trip between them takes 90 ms, and a local query 2 ms. These are example numbers. What should a customer in Virginia get?

| Operation | Share of requests | Needs |
|---|---|---|
| Browse concerts | 96% | Eventual, a few seconds old is fine |
| See my orders | 3% | Read your writes |
| Buy a seat | 1% | One winner per seat: a linearizable check-and-write |

**Option 1: everything linearizable, through Frankfurt.** Each request takes 90 + 2 = **92 ms**.

**Option 2: choose per operation.**

- Browsing reads the local follower: 2 ms.
- "My orders" carries a token. Suppose one in ten of these reads finds the follower too far behind and goes to Frankfurt: 0.9 × 2 + 0.1 × 92 = 11 ms on average.
- Buying goes to Frankfurt: 92 ms.

On average: 0.96 × 2 + 0.03 × 11 + 0.01 × 92 = 1.92 + 0.33 + 0.92 = about **3.2 ms**.

**What about a seat map that is 200 ms old?** The customer may click a seat that has just been sold. Is that a problem? Even a linearizable map would be old by the time the customer has looked at it. The *purchase* must be exact. The map only has to be good enough that such failures are rare. So say "sorry, just taken" politely, and keep the map on the cheap path.

The general method: list the operations, and for each one ask **what goes wrong if this answer is old, and who notices?**

## Trade-offs

| Model | Cost | A good fit |
|---|---|---|
| Strict serializability | Coordination for each transaction, retries | Money, stock, rules across several rows |
| Linearizability | A conversation between nodes for each operation; no answer without a majority | Locks, unique names, configuration, elections |
| Causal | Extra data with each message; some delay before showing | Chats, comments, shared documents |
| Session guarantees | A token, or sticking to a replica | Profiles, settings, "my orders" |
| Eventual | Your program must accept any old value, and lost updates in some stores | Counters of views, catalogues, DNS, caches |

Weaker is not automatically cheaper. The database does less, and the programmers do more. Every place that reads must handle old values, and some place must repair conflicts. A single database server in one place gives you a strong model without any of this, and is enough for many products.

## In real systems

**Facebook** measured what weaker consistency really does. For its social graph, a large store with caches in several regions, [the study from 2015](https://www.cs.princeton.edu/~wlloyd/papers/existential-sosp15.pdf) found that 0.0004% of reads of objects would have returned something different in a linearizable system. That is about 4 in a million. It shows that anomalies can be rare when replication is healthy. It does not show that they are harmless. The same paper lists bugs that developers wrote because the store could behave this way.

**Amazon S3** now gives [strong read-after-write consistency](https://aws.amazon.com/s3/consistency/) to all applications, and tells customers that they no longer need workarounds for the weaker behaviour of the past. If you find old advice on the internet to wait after writing to S3, this is why. Its documentation still says that two simultaneous writes to one key are settled by the latest timestamp, so a strong read does not protect you from overwriting a colleague.

**Azure Cosmos DB** documents the price of strength in numbers. With strong consistency over several regions, a write takes [two round trips between the two farthest regions, plus 10 ms](https://learn.microsoft.com/en-us/azure/cosmos-db/consistency-levels) at the 99th percentile. With regions 100 ms apart, that is about 210 ms for each write.

**MongoDB** offers causally consistent sessions. Its documentation is careful about the condition: all four session guarantees together, with durability, need [`majority` for both reads and writes](https://www.mongodb.com/docs/manual/core/causal-consistency-read-write-concerns/). With weaker settings you get some of them.

## Common mistakes

**Mixing up the two Cs.** The C in ACID means that your own rules hold after a transaction. The consistency in this chapter is about what copies show. The C in CAP is linearizability, and only that.

**Reading "eventual" as "within a second".** Ask for the bound. If there is none, test your program with a delay of an hour.

**Fixing "my own write is missing" by reading everything from the leader.** The followers become useless. A token or a version sends only the necessary reads there.

## Exercises

### 1. Judge a history

The value is 0 at the start. Ana writes 1 from t = 0 to 30. Ben writes 2 from t = 20 to 60. Cleo reads from 40 to 50 and gets 2. Dan reads from 55 to 70 and gets 1. Is it linearizable? Decide first, then check with `linear.py`.

<details><summary>Solution</summary>

No. Cleo's read ended at 50 and Dan's began at 55, so Dan comes after Cleo. Cleo saw 2, so Ben's write comes before her read. For Dan to see 1, Ana's write would have to come between Cleo's read and his. But Ana's write ended at 30, before Cleo even started.

```python
check("exercise 1",
      Op("Ana", "write", 1, 0, 30), Op("Ben", "write", 2, 20, 60),
      Op("Cleo", "read", 2, 40, 50), Op("Dan", "read", 1, 55, 70))
```

It prints `no order fits` for linearizable. The sequential line finds an order. If Ana's write had lasted until 60, the history would be linearizable: Ben, Cleo, Ana, Dan.

</details>

### 2. Name the promise

Which guarantee is broken? (a) You delete a message, reload, and it is back. (b) A shop's stock shows 5, then 4, then 5 with no delivery. (c) A forum shows "Thanks, that solved it" with no answer above it. (d) Two customers get a confirmation for the same seat.

<details><summary>Solution</summary>

- (a) Read your writes.
- (b) Monotonic reads.
- (c) Causal consistency. For the person who thanked, it is *writes follow reads*: their write should be ordered after the answer that they had read.
- (d) Not a question of what a read returns. Two writers both succeeded where only one may. It needs a linearizable compare-and-set, or a serializable transaction with a check.

</details>

### 3. Fix the photo worker

A web server saves an image in a replicated store, then sends "resize image 7" to a queue. A worker sometimes gets "not found", and once it resized the *previous* image. Give two fixes, and say why "wait one second before reading" is not one.

<details><summary>Solution</summary>

The queue carries a signal past the store, so the worker expects real-time order. The store does not promise it.

- Put the image's **version** (or a hash of its content) in the message. The worker reads until it finds that version, or asks another replica. It never uses an older one.
- Make the read **linearizable** if the store offers that, for this one operation.
- Or give every upload a **new name** and never overwrite. Then "previous version" cannot happen, and "not found" clearly means "not yet": try again.

Waiting one second assumes that replication always takes less. That is a timing assumption used for safety. It fails on the first bad day, and it makes every good day slower.

</details>

### 4. A better sticky

In `sessions.py`, add a policy `"wait"`. It works like `token`, but instead of going to the leader, the client waits until its chosen follower has caught up. What do you have to measure to compare the two?

<details><summary>Solution</summary>

In the loop, find the first arrival time of a version that is new enough:

```python
if policy == "wait" and version < need:
    ready = min(t for t, v in chosen.log if v >= need)
    waits.append(ready - now)
    version = need
```

Create `waits = []` at the start of `run`, and print the number of waits and their average and maximum at the end.

The leader sees no extra reads, and the user pays with time. With the seed in the program, 3,070 reads waited, 114 ms on average and 377 ms at most. That maximum exists only because the simulated lag has a limit. A real follower that is cut off would let the user wait for ever, so combine them: wait briefly, then go to the leader. The comparison needs both numbers: the load on the leader, and the delay at a high percentile.

</details>

### 5. Write the contract

A friend builds a shared shopping list for families. Phones work offline, and changes are sent when there is a connection. Which model can the app promise? Write it as two or three sentences for users, and name what cannot be promised.

<details><summary>Solution</summary>

A phone without a connection cannot ask anybody, so nothing that needs coordination is possible. Linearizability is out.

Possible: read your writes and monotonic reads on each phone (it has its own copy), causal order between family members, and convergence.

For users: "Your own changes appear at once and stay. Changes by others appear when both phones have been online. If two people change the list at the same time, we keep both changes."

Not possible: "No two people will buy the milk." Two phones that are offline cannot know of each other. If one person ticks an item while another deletes it, the app needs a merge rule, and you should decide it on purpose. [Conflicts and CRDTs](https://sanoy24.github.io/system-design-academy-site/conflicts-crdts/index.md) shows how.

</details>

## Check your understanding

```quiz
? A write finished at 10:00:00. At 10:00:05 another client reads from a different replica and gets the old value. Which models allow this?
- None, since the write was confirmed five seconds earlier :: Only models with a real-time rule forbid it.
- Only linearizability :: Linearizability is the model that forbids exactly this.
+ Sequential, causal and eventual consistency :: Right. None of them ties one client's reads to the real time of another client's writes.
- Only eventual consistency :: Causal and sequential consistency have no real-time rule between clients either.
! Which of the models mentions the clock on the wall?
@ linearizability

? While Ana's write of 1 is still running, Ben reads 1. Ben's read ends. Then Cleo starts a read and gets the old value 0. Is the history linearizable?
+ No, once Ben has seen 1 nobody may later see 0 :: Yes. Ben's answer proves that the write took effect before Cleo began.
- Yes, because reads during a write may return either value :: That holds for each read alone. Together, they must fit one order.
- Yes, since Ben and Cleo are different clients :: That argument works for session guarantees. Linearizability covers all clients.
- It cannot be decided until the write has finished :: The two reads already contradict each other for every possible end of the write.
@ linearizability

? A store is linearizable for every single key. A program reads two keys, decides, and writes one of them. Two copies of the program run together and break a rule about both keys. What was missing?
% Debugging
- Faster replication between the copies of each key :: Every read already returned the newest value.
- Read-your-writes for each of the two programs :: Neither program lost sight of its own writes.
- Causal consistency between the two keys :: The store already offers more than that on each key, and order alone does not stop two concurrent decisions.
+ A serializable transaction around the reads and the write :: Right. The rule spans several operations and objects, which is what serializability is about.
@ linearizable and serializable

? Which of these results is serializable but not strictly serializable?
- Two transactions each miss the other's write, and together they break a rule :: That is write skew. No serial order explains it.
+ A read-only transaction returns a complete but old state :: Yes. Placing it earlier in the order explains it, but real time is not respected.
- A transaction sees half of another transaction's changes :: No serial order allows that.
- Two transactions both sell the last item :: In any serial order, the second would see that it was sold.
@ linearizable and serializable

? Every user is always sent to the same follower. Writes go to the leader. Which problem remains?
- Reads that go back in time while the follower is healthy :: One follower only moves forward, so this is solved.
- Two readers of the same follower disagree about the order of writes :: They read one copy that applies one log.
+ Users may not see their own latest write :: Right. "Their" follower can be behind the leader. A token with the version solves it.
- The followers never converge :: They all apply the same log and converge when writes stop.
@ session guarantees

? What does eventual consistency promise about a read made one minute after a write?
- It returns the new value, unless a machine has failed :: No time limit is part of the promise, with or without failures.
- It returns a value at most one minute old :: That would be bounded staleness.
- It returns the new value if the same client asks again :: That would be a session guarantee.
+ Nothing at all about its value :: Yes. It only says that the copies agree some day after the writes stop.
@ eventual consistency

? A chat store is causally consistent. Which of these can still happen?
+ Two readers see two unrelated messages in different orders :: Right. Neither message influenced the other, so no order is promised.
- A reader sees an answer without the question its writer had read :: The question comes before the answer in causal order.
- A user posts twice, and another user sees the posts in reverse :: Operations of one client are causally ordered.
- A user reads their own message, reloads, and it is gone :: Causal consistency includes the session guarantees.
@ causal consistency

? A vendor says: "Our database is strongly consistent." Which questions do you ask before you build a lock service on it?
% Scenario
! Which operations, which objects, and on which day?
= For example: Is it the **default**, or a setting on each read? Does it mean **linearizable**: does a read that starts after a confirmed write always see it, for every client? Is there an **atomic compare-and-set**, since reading and then writing is a race? Does it cover **one key or several**? Does it hold **during a failover and a partition**, and what does a client see then: an error, a delay or an old value? Has anyone **tested** that, for example Jepsen?

For a lock you need linearizable compare-and-set at the least.
@ strong consistency

? Design the reads of a banking app: balance on the home screen, the balance check during a transfer, and the list of past transactions right after a transfer. Choose a model for each, with a reason.
% Design challenge
= **Home screen:** a slightly old balance is acceptable if it is labelled with a time. Add read-your-writes and monotonic reads, so that it does not jump back after the user's own transfer.

**Check during the transfer:** never from a replica. Checking and debiting must be one serializable transaction, or one conditional update, on the primary. Otherwise two transfers both see enough money.

**List after a transfer:** read-your-writes, with a token holding the version of the transfer. If the replica is too far behind, read from the primary.

Only the second needs strong coordination. The others mainly need the user's own view to make sense.
@ choosing a model
```

## Summary

- A **consistency model** is a contract that says which results a read may return, given a **history** of operations that take time and overlap.
- **Linearizability**: as if there were one copy, and each operation happened at an instant between its start and end. After a write ends, or after anyone has seen it, everyone sees it.
- **Serializability** is about transactions and allows any order. Linearizability is about single operations in real time. **Strict serializability** is both.
- **Causal consistency** shows causes before effects, and can be kept without asking other replicas. The four **session guarantees** make one client's view sensible, cheaply, with a token.
- **Eventual consistency** says that copies converge if writes stop. It has no time limit, and promises nothing about the next read.
- "Strong" is a label. Choose a model **per operation**, by asking what breaks when an answer is old.

You have seen that the strong models need a conversation between nodes, and the weak ones do not. So what happens when the network makes the conversation impossible? You may have heard the answer as a slogan: "consistency, availability, partition tolerance: pick two." The slogan is wrong in at least three ways. The theorem behind it is right, small and worth knowing exactly. That is [CAP and PACELC](https://sanoy24.github.io/system-design-academy-site/cap-pacelc/index.md).

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can draw a history with overlapping operations and say which pairs are concurrent
I can define linearizability and find a violation that happens while a write is still running
I can give a history that is linearizable but not serializable, and the reverse
I can explain what causal consistency orders and what it leaves open
I can name the four session guarantees and implement two of them with a token
I can state exactly what eventual consistency promises and what it does not
I can question a claim of "strong consistency" with three precise questions
I ran the three programs and can explain each line of their output
```
