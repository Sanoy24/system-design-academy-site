# Multi-Region Replication, Conflicts and CRDTs

> Estimate how often multi-region writes conflict, see what last write wins loses, and test whether a merge rule survives late and repeated messages.

Source: https://sanoy24.github.io/system-design-academy-site/conflicts-crdts/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> Accept writes everywhere, and nobody waits for another region. But two people can change the same thing, and somebody has to settle it.

A shop runs in two regions, east and west. Each has a full copy of the data and accepts writes. The cable between them breaks for a minute. In the east, someone sets the price of a lamp to 25. In the west, someone sets it to 18.

The cable is repaired and the two databases exchange their changes. You look at the price. In the east it is now 18. In the west it is now 25.

Nothing crashed and no error reached a user. Each side did what it was told: it applied the change that came from the other. The two copies have simply swapped values, and they will stay different until somebody notices. Later in this chapter you will make PostgreSQL do exactly this.

As soon as two places accept writes for the same data, somebody has to decide what happens when they disagree. This chapter is about making that decision on purpose.

## What you will learn

By the end of this chapter you should be able to:

- Choose how regions send changes to each other, and explain why a change needs to carry its origin.
- Estimate how often conflicts happen from the write rate and the replication delay.
- Name four kinds of conflict, and say which of them a database can and cannot see.
- Say what last write wins loses, and choose a better rule for a given field.
- Test whether a merge rule is safe when messages are late, repeated or out of order.
- Build a counter, a set and a text that merge by themselves, and say what they cannot promise.
- Keep a limit such as "never sell more than ten" without asking the other region on each sale.

It builds on [multi-region systems](https://sanoy24.github.io/system-design-academy-site/multi-region/index.md), [quorums](https://sanoy24.github.io/system-design-academy-site/quorums/index.md) and [version vectors](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md#version-vectors-which-copy-is-newer).

## Two paper shopping lists

Ana and Ben each carry a paper copy of the same shopping list. During the day both change their own copy. In the evening they put the two papers side by side and write one new list.

If one paper has "eggs" and the other does not, what happened? Perhaps Ana added eggs. Perhaps both had eggs and Ben cut them off with scissors. The papers look the same in both cases. But if Ben had **crossed out** the word instead, the line through "eggs" would tell the story.

Two ideas in this chapter are already here. To merge well, you need to know what each side had seen. And a removal must leave a trace, or it looks like something that was never there.

The comparison breaks in one way. Ana and Ben can talk about it. Computers need a rule fixed in advance, and every copy must reach the same answer alone.

## How the changes travel

**Multi-leader replication** means that several copies accept writes and send their changes to each other afterwards. [Multi-region systems](https://sanoy24.github.io/system-design-academy-site/multi-region/index.md#writes-accepted-everywhere) introduced it. With more than two regions, you choose who sends to whom. That arrangement is the **topology**.

```mermaid
flowchart TB
  H[Hub] <--> S1[East]
  H <--> S2[West]
  H <--> S3[South]
```

In a **star**, every region talks only to a hub, and the hub passes changes on. Few links, and one place whose failure stops all exchange.

```mermaid
flowchart LR
  A1[East] <--> A2[West]
  A2 <--> A3[South]
  A1 <--> A3
```

In **all-to-all**, every region sends to every other. No region is a relay, so one failure affects only itself.

| Topology | One-way streams for 5 regions | Hops at most | If one region fails |
|---|---|---|---|
| Star | 8 | 2 | Nothing, unless it is the hub |
| All-to-all | 20 | 1 | The others continue |

All-to-all is the usual choice for a handful of regions. The number of streams, n × (n − 1), is why nobody uses it for hundreds. It also has two traps.

### Trap 1: the echo

East sends a change to west. West applies it, which is a write in west. West sends its writes to east. East applies it, and so on for ever.

To stop this, each change carries its **origin**: the region where a user made it. A region forwards only what its own users wrote, or drops what it has already seen. In PostgreSQL you ask for the first of these. A subscription has a setting `origin`, and `none` means that the publisher sends [only changes that don't have an origin](https://www.postgresql.org/docs/18/sql-createsubscription.html), which are its own local writes. The default is `any`: send everything. Exercise 2 shows what the default does with two regions that feed each other.

### Trap 2: an effect before its cause

```mermaid
sequenceDiagram
  participant E as East
  participant W as West
  participant S as South
  E->>W: insert lamp, price 20
  W->>W: set price to 25
  W->>S: set price to 25
  Note over S: no lamp here yet, so skip it
  E->>S: insert lamp, price 20 (slow link)
  Note over S: price 20, for ever
```

1. East inserts a lamp. The change reaches west quickly. The link from east to south is slow.
2. A user in west sees the lamp and sets its price to 25.
3. West sends the update to south, where the lamp does not exist yet. Many systems skip an update of a missing row.
4. The insert arrives in south at last, with the old price. South never gets the update again.

Nobody wrote at the same time here. The update *knew* the insert, so there was no real conflict. South just heard the news in the wrong order. The cure is **causal delivery**: hold a change back until everything its author had seen has arrived. [Clocks and ordering](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md#showing-messages-in-causal-order) built it with vector clocks. A star has less of this trouble, because changes follow one path.

## Delay makes conflicts

Two writes **conflict** when neither author had seen the other's write and the two cannot both simply stand. So the window for a conflict is the time a change needs to reach the other side.

Take one record that is written `a` times per second in the east and `b` times per second in the west, with a delay of `d` seconds each way. A west write conflicts if an east write happened less than `d` before it or less than `d` after it. That gives about **2 × a × b × d** conflicting pairs per second. Three examples:

- 100,000 customer records, each changed once a day in each region, with a delay of 0.2 seconds: about 0.5 conflicts per day in total.
- One popular record, changed once a minute in each region, with the same delay: about 10 per day, all on that record.
- The 100,000 records again, but the link is down for 30 minutes. The chance that a given record is changed on both sides in that time is (1,800 / 86,400)², or 0.00043. That makes about 43 conflicts, all arriving at the moment the link comes back.

So conflicts are rare for data that belongs to one person, common for shared hot records, and they come **in a burst after an outage**. A test with a fast network and one user finds none of them.

## Finding a conflict

A copy receives a change for a row that it also changed. How does it know whether the author had seen the local change?

- **Send what the author saw.** A [version vector](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md#version-vectors-which-copy-is-newer) travels with every value. If neither vector covers the other, the writes were concurrent. This is exact, and costs some bytes per record.
- **Look at the last writer.** The database remembers which region wrote each row last, and when. If the row was last written by another origin, it may be a conflict. This is cheap, and it raises false alarms: two regions that take turns, each having seen the other's change, look the same.
- **Wait for a rule to break.** Two rows with the same unique email cannot both be stored. The constraint finds the conflict, at the worst moment: while applying a change that another region has already confirmed to its user.

### Four kinds

| Kind | Example | Difficulty |
|---|---|---|
| Update and update | Two prices for one lamp | Which value, or both? |
| Update and delete | One side edits what the other removes | Keep the edit or the delete? |
| Uniqueness | Two accounts take the same email | Two rows, both confirmed |
| Foreign key | An order arrives for a customer who was deleted | Two different tables, so no row disagrees |

The last two are about a **rule between rows**. Each write is correct alone, and no way of merging one row can repair them.

## Build it: four conflicts in PostgreSQL

Start two databases that can reach each other. You need Docker:

```bash
docker network create shop-net
docker run -d --name shop-east --network shop-net \
  -e POSTGRES_PASSWORD=pw postgres:18 \
  -c wal_level=logical -c track_commit_timestamp=on
docker run -d --name shop-west --network shop-net \
  -e POSTGRES_PASSWORD=pw postgres:18 \
  -c wal_level=logical -c track_commit_timestamp=on
```

`wal_level=logical` lets a server publish its changes as rows. `track_commit_timestamp` makes it remember when and from where each row was committed, which conflict detection needs.

Save this as `regions.py`. Each server publishes all its tables and subscribes to the other. The function `while_cut_off` pauses both subscriptions, writes on both sides, and lets them run again. That is our broken cable. It takes about half a minute to run.

```python
import subprocess
import time

def sql(region, *statements):
    command = ["docker", "exec", f"shop-{region}", "psql", "-U",
               "postgres", "-qAtX", "-v", "ON_ERROR_STOP=1"]
    for statement in statements:
        command += ["-c", statement]
    done = subprocess.run(command, capture_output=True, text=True)
    if done.returncode:
        raise SystemExit(done.stderr)
    return done.stdout.strip()

OTHER = {"east": "west", "west": "east"}
def both(*statements):
    for region in OTHER:
        sql(region, *statements)

def wait_until(test):
    for _ in range(100):
        if test():
            return
        time.sleep(0.2)
    raise SystemExit("gave up waiting")

def setup():
    for region in OTHER:      # clean up after an earlier run
        if sql(region, "SELECT 1 FROM pg_subscription"):
            sql(region, "DROP SUBSCRIPTION sub")
    both("DROP PUBLICATION IF EXISTS pub",
         "DROP TABLE IF EXISTS product, orders, customer, marker",
         "CREATE TABLE product (id int PRIMARY KEY, price int)",
         "CREATE TABLE customer (id int PRIMARY KEY,"
         " email text UNIQUE)",
         "CREATE TABLE orders (id int PRIMARY KEY,"
         " customer int REFERENCES customer)",
         "CREATE TABLE marker (id text PRIMARY KEY)",
         "INSERT INTO product VALUES (1, 20), (2, 30)",
         "INSERT INTO customer VALUES (7, 'ana@example.com')",
         "CREATE PUBLICATION pub FOR ALL TABLES")
    for region, other in OTHER.items():
        sql(region, "CREATE SUBSCRIPTION sub CONNECTION "
            f"'host=shop-{other} user=postgres password=pw' "
            "PUBLICATION pub WITH (origin = none, copy_data = false)")

WORKERS = ("SELECT count(*) FROM pg_stat_activity WHERE"
           " backend_type = 'logical replication apply worker'")
def while_cut_off(name, east, west, heals=True):
    """Both regions write before either has seen the other's write."""
    both("ALTER SUBSCRIPTION sub DISABLE")
    wait_until(lambda: all(sql(r, WORKERS) == "0" for r in OTHER))
    sql("east", east, f"INSERT INTO marker VALUES ('{name} east')")
    sql("west", west, f"INSERT INTO marker VALUES ('{name} west')")
    both("ALTER SUBSCRIPTION sub ENABLE")
    if heals:                  # each marker follows the write
        count = f"SELECT count(*) FROM marker WHERE id ~ '^{name}'"
        wait_until(lambda: all(sql(r, count) == "2" for r in OTHER))

def show(title, query):
    found = {r: sql(r, query).replace("\n", " ") for r in OTHER}
    print(title)
    for region, value in found.items():
        print(f"  {region}: {value or 'no row'}")

setup()
while_cut_off("price",
              "UPDATE product SET price = 25 WHERE id = 1",
              "UPDATE product SET price = 18 WHERE id = 1")
show("update and update: price of product 1",
     "SELECT price FROM product WHERE id = 1")

while_cut_off("gone",
              "UPDATE product SET price = 33 WHERE id = 2",
              "DELETE FROM product WHERE id = 2")
show("update and delete: price of product 2",
     "SELECT price FROM product WHERE id = 2")

while_cut_off("orphan",
              "INSERT INTO orders VALUES (500, 7)",
              "DELETE FROM customer WHERE id = 7")
show("foreign key: orders whose customer does not exist",
     "SELECT id FROM orders WHERE customer NOT IN"
     " (SELECT id FROM customer)")

while_cut_off("name",
              "INSERT INTO customer VALUES (8, 'ben@example.com')",
              "INSERT INTO customer VALUES (9, 'ben@example.com')",
              heals=False)
STATS = ("SELECT confl_insert_exists > 0"
         " FROM pg_stat_subscription_stats")
wait_until(lambda: all(sql(r, STATS) == "t" for r in OTHER))
sql("east", "INSERT INTO product VALUES (3, 40)")
time.sleep(6)                  # long enough for a retry
show("unique email: who is ben@example.com?",
     "SELECT id FROM customer WHERE email = 'ben@example.com'")
show("product 3, added in the east afterwards",
     "SELECT price FROM product WHERE id = 3")
show("conflicts that were counted",
     "SELECT format('%s updates over another origin, "
     "%s updates of a missing row', confl_update_origin_differs, "
     "confl_update_missing) FROM pg_stat_subscription_stats")
```

```text
update and update: price of product 1
  east: 18
  west: 25
update and delete: price of product 2
  east: no row
  west: no row
foreign key: orders whose customer does not exist
  east: 500
  west: 500
unique email: who is ben@example.com?
  east: 8
  west: 9
product 3, added in the east afterwards
  east: 40
  west: no row
conflicts that were counted
  east: 1 updates over another origin, 0 updates of a missing row
  west: 1 updates over another origin, 1 updates of a missing row
```

Read it in four parts.

1. **Update and update.** Each side applied the other's change, so the values swapped. PostgreSQL *saw* the conflict and counted it as `update_origin_differs`. But the documentation says that [the update is always applied regardless of the origin of the local row](https://www.postgresql.org/docs/18/logical-replication-conflicts.html). Detecting is not resolving. The two copies are now different and nothing will bring them together.
2. **Update and delete.** Both sides agree that product 2 is gone. The east's new price was thrown away: in the west there was no row to update, so the change was skipped. The west counted one such case.
3. **Foreign key.** Both regions hold order 500 for a customer who does not exist. `REFERENCES` did not help. Changes that arrive by replication are applied in a mode where [triggers and rules will not fire](https://www.postgresql.org/docs/18/logical-replication-architecture.html), and PostgreSQL checks foreign keys with triggers. Both copies agree, and both are wrong.
4. **Uniqueness.** This one is an error, and [a conflict that produces an error will stop the replication](https://www.postgresql.org/docs/18/logical-replication-conflicts.html) until a person resolves it. Look at product 3. It has nothing to do with the email address, yet it never reaches the west, because it waits behind the change that cannot be applied. One duplicate email has stopped all replication, in both directions.

This is not a fault of PostgreSQL. Its logical replication is built to copy changes from one owner to others. If you feed two of them into each other, the rules are your job, or that of an extension.

When you have finished with it, including exercise 2, remove everything with `docker rm -f shop-east shop-west` and `docker network rm shop-net`.

## Rules for settling it

### Avoid it

The best rule is to have no conflict. Give each record one region that may write it, as [home regions](https://sanoy24.github.io/system-design-academy-site/multi-region/index.md#active-active-with-a-home-region) do. Store facts that are only added, such as the payment of order 81, in place of one value that everybody edits. Make keys that cannot collide: random identifiers, or a number range for each region. MySQL has [two settings, `auto_increment_increment` and `auto_increment_offset`](https://dev.mysql.com/doc/refman/8.4/en/replication-options-source.html), for that purpose: with an increment of 2 and offsets 1 and 2, one server makes odd numbers and the other even ones.

### Last write wins

Give each write a timestamp and keep the latest. If two timestamps are equal, compare a second value, such as the name of the region, so that every copy picks the same winner. All copies agree in the end. That is its whole promise.

It is often called harmless, because the data "converges". But look at what it does to the losing write. Its author was told "saved", and it disappears without an error or a log line. And "last" is decided by [clocks that disagree](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md#when-a-timestamp-decides-who-wins), so the winner can be the older of the two.

It is also blunt about size. DynamoDB in its default mode applies the rule [to the entire item, not to individual attributes](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/global-tables-mrec.html). If the east changes a customer's phone number while the west changes the address, one of them is lost, although they never disagreed.

Last write wins is right when a newer value makes the older one worthless: a last-seen time, a sensor reading, a cache entry.

### Merge field by field

Keep a timestamp for each field in place of one for the row. The phone number and the address both survive. Two changes to the *same* field still fight.

The trap is fields that belong together. The east changes the address to Lyon with postcode 69001. The west corrects only the postcode of the old address in Berlin to 10117. Merged by field, the customer lives in Lyon with postcode 10117. Nobody ever wrote that. Treat such a group as one field.

### Keep both, and let the application decide

Store both values as [siblings](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md#version-vectors-which-copy-is-newer) and hand them to code that knows what they mean, or to the user: "This page was changed in two places. Which one do you want?" Nothing is lost. The cost is that every reader must be ready to find two values, and that a question to the user should be rare.

The application's merge must also be good. A union of two carts loses no addition, and it brings removed items back. The program for sets below shows why, and what to do about it.

## A merge that survives the network

Copies send their states to each other. The network delivers them late, twice, or in a different order at each copy. When is the result still the same everywhere? The merge must have three properties:

- **Commutative**: merging A into B gives the same as B into A. Then order does not matter.
- **Associative**: merging A and B first, or B and C first, gives the same. Then it does not matter which copies meet first.
- **Idempotent**: merging the same thing again changes nothing. Then repeated messages do no harm.

Try the laws on some simple rules:

| Rule | Late or reordered | Grouped differently | Repeated |
|---|---|---|---|
| Add the two numbers | Same | Same | **Wrong**: 5 and 5 give 10 |
| Take the average | Same | **Differs**: 0, 4, 8 give 5 or 3 | Same |
| Keep what arrives last | **Differs** at each copy | Same | Same |
| Keep the larger number | Same | Same | Same |
| Union of two sets | Same | Same | Same |

For the average, merging 0 and 4 first gives 2, and then 5 with the 8. Merging 4 and 8 first gives 6, and then 3 with the 0. "Keep what arrives last" is what our two PostgreSQL servers did: each side kept the *other's* value. The last two rows are safe, and they are the bricks of what follows.

In mathematics, values with such a merge form a **join semilattice**: a value can only move upwards, and the merge gives the lowest point that is above both.

A **CRDT**, a conflict-free replicated data type, is a data type built on such rules. Every copy accepts changes without asking anyone. Copies that have received the same changes have the same value. That promise is called **strong eventual consistency**: "eventual", since changes need time to arrive, and "strong", because nobody has to decide anything when they do.

### A counter

Two regions count views. If they send "the total is 8", neither the larger nor the later number is right. The trick is to remember **who counted what**.

A **G-counter** (grow-only) keeps one number for each replica. A replica raises only its own. The value is the sum, and the merge takes the larger number per replica. To allow decreases, a **PN-counter** holds two of them, one for the ups and one for the downs. Save this as `counters.py`:

```python
class Counter:
    """A PN-counter: one pair of growing totals for each replica."""

    def __init__(self, name):
        self.name, self.up, self.down = name, {}, {}

    def add(self, amount):
        side = self.up if amount > 0 else self.down
        side[self.name] = side.get(self.name, 0) + abs(amount)

    def value(self):
        return sum(self.up.values()) - sum(self.down.values())

    def state(self):
        return dict(self.up), dict(self.down)

    def merge(self, state):
        for mine, theirs in zip((self.up, self.down), state):
            for replica, total in theirs.items():
                mine[replica] = max(mine.get(replica, 0), total)

if __name__ == "__main__":
    east, west = Counter("east"), Counter("west")
    east.add(5)
    old = east.state()            # this message will be late
    east.add(3)
    east.add(-1)                  # this one will be sent twice
    west.add(10)

    for state in (east.state(), east.state(), old):
        west.merge(state)
        print("west merged a state from the east:", west.value())
    east.merge(west.state())
    print("both:", east.value(), west.value())

    # The operation-based way: send "+5", not the whole state.
    sent = [5, 3, -1]
    print("each operation once:   ", 10 + sum(sent))
    print("the first one twice:   ", 10 + sum(sent + sent[:1]))
```

```text
west merged a state from the east: 17
west merged a state from the east: 17
west merged a state from the east: 17
both: 17 17
each operation once:    17
the first one twice:    22
```

The second state arrives twice and an old one arrives late, and the west stays at 17. An old total is smaller, so `max` ignores it. Notice that the rule is *not* "take the larger value of the counter". Each replica's number has one writer, so there is never a conflict about it.

The last lines show the other way, and its weakness.

### Three ways to send changes

- **State-based**: send the whole state and merge it. It works over any network, as long as a state arrives sometimes. The cost is size: to add one item to a set of 10,000 you send all 10,000.
- **Operation-based**: send only the operation, "add 5". Messages are tiny. But the rule moves into the delivery: in general each operation must arrive at every replica, take effect **once**, and come **after** the operations its author had seen. The original paper assumes such a [reliable broadcast](https://inria.hal.science/inria-00555588/document). If your message broker delivers at least once, as [most do](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md), you must remove duplicates yourself, or you get 22 instead of 17.
- **Delta-based**: send only the part of the state that changed, and merge it like a state. The [paper on delta-state CRDTs](https://arxiv.org/abs/1603.01529) shows how to get small messages over unreliable networks. A repeated delta does no harm. A lost one must still be sent again, so replicas track what each neighbour has confirmed.

### A single value

An **LWW register** holds one value with a stamp and keeps the larger stamp: last write wins, as a data type. It is a real CRDT. That is a warning about the word "conflict-free": it promises that the copies *agree*, not that nothing was lost. The stamp can come from a wall clock, or from a [Lamport clock](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md), which never puts a write before one that its author had seen.

An **MV register** (multi-value) keeps every value that no other value has replaced, each with its version. It is the siblings idea as a data type. The application reads one or several values.

### A set, where removing is the hard part

A set that only grows, a **G-set**, merges by union. Removal is harder. Here are three designs, tested with the same story: remove milk while the other copy does nothing, then add it again, then remove it on one side while the other adds it.

- The **union set** deletes the element, leaves no trace, and merges by union.
- The **2P-set** (two-phase) keeps a second set of removed elements. An element that is in it is gone.
- The **OR-set** (observed-remove) gives every add a new, unique **tag**, such as (X, 3) for "the third add made at X". A remove deletes the tags that this copy *has observed*. An add that it has not seen has another tag, and survives.

When an element is in only one of the two copies, the OR-set must answer the question of the paper lists: was it added there, or removed here? So each copy keeps a version vector, `seen`: the highest tag number it has ever seen from each replica. If the other copy has seen the tag and does not hold it any more, it was removed. If it has not seen the tag, it is new. Save this as `orset.py`:

```python
import random

class UnionSet:
    """Keeps no trace of a removal."""
    def __init__(self, name):
        self.items = set()
    def add(self, x):
        self.items.add(x)
    def remove(self, x):
        self.items.discard(x)
    def merge(self, other):
        self.items |= other.items
    def value(self):
        return sorted(self.items)

class TwoPhaseSet(UnionSet):
    """Remembers every removed element for ever."""
    def __init__(self, name):
        self.items, self.removed = set(), set()
    def remove(self, x):
        self.removed.add(x)
    def merge(self, other):
        self.items |= other.items
        self.removed |= other.removed
    def value(self):
        return sorted(self.items - self.removed)

class ORSet:
    """An add makes a new tag. A remove takes the tags it sees."""
    def __init__(self, name):
        self.name, self.tags, self.seen = name, {}, {}
    def add(self, x):
        n = self.seen.get(self.name, 0) + 1
        self.seen[self.name] = n
        self.tags[x] = {(self.name, n)}      # replaces the old tags
    def remove(self, x):
        self.tags.pop(x, None)               # self.seen stays
    def merge(self, other):
        def unseen(tags, by):
            return {(r, n) for r, n in tags if n > by.seen.get(r, 0)}
        merged = {}
        for x in self.tags.keys() | other.tags.keys():
            mine = self.tags.get(x, set())
            theirs = other.tags.get(x, set())
            keep = (mine & theirs | unseen(mine, other)
                    | unseen(theirs, self))
            if keep:
                merged[x] = keep
        self.tags = merged
        for r, n in other.seen.items():
            self.seen[r] = max(self.seen.get(r, 0), n)
    def value(self):
        return sorted(self.tags)

def sync(a, b):
    a.merge(b)
    b.merge(a)

def story(kind):
    x, y = kind("X"), kind("Y")
    x.add("milk")
    sync(x, y)
    x.remove("milk")                         # Y does nothing
    sync(x, y)
    print(f"{kind.__name__:12} removed on X:             {x.value()}")
    x.add("milk")                            # wanted again
    sync(x, y)
    print(f"{'':12} added again:              {x.value()}")
    x.remove("milk")
    y.add("milk")                            # at the same time
    sync(x, y)
    print(f"{'':12} removed on X, added on Y: {x.value()}")
    assert x.value() == y.value()

def random_history(seed):
    """True if three replicas agree after any mix of merges."""
    rng = random.Random(seed)
    replicas = [ORSet(name) for name in "XYZ"]
    for _ in range(40):
        a, b = rng.sample(replicas, 2)
        action = rng.choice([a.add, a.remove, a.merge])
        action(b if action == a.merge else rng.choice("pqrs"))
    states = []
    for order in ([0, 1, 2, 0, 1], [2, 1, 0, 2, 1], [1, 0, 0, 2, 1]):
        fresh = ORSet("reader")              # merges in its own order
        for i in order:
            fresh.merge(replicas[i])
        states.append((fresh.tags, fresh.seen))
    return states[0] == states[1] == states[2]

if __name__ == "__main__":
    for kind in (UnionSet, TwoPhaseSet, ORSet):
        story(kind)
    agreed = sum(random_history(seed) for seed in range(5000))
    print(f"{agreed} of 5000 random histories end in agreement")
```

```text
UnionSet     removed on X:             ['milk']
             added again:              ['milk']
             removed on X, added on Y: ['milk']
TwoPhaseSet  removed on X:             []
             added again:              []
             removed on X, added on Y: []
ORSet        removed on X:             []
             added again:              ['milk']
             removed on X, added on Y: ['milk']
5000 of 5000 random histories end in agreement
```

1. **The union set** returns the milk that was removed. This is how a removed item comes back to a cart.
2. **The 2P-set** removes it, and can then never add it again. That suits things which end once, such as a cancelled ticket with its own identifier.
3. **The OR-set** gets the first two right. When a remove and an add happen at the same time, the add wins, because the remover had not seen the new tag. This is called **add-wins**, and it is a choice. Remove-wins sets exist as well.

The last line is a test. Three replicas do 40 random things each time, and then a new reader merges their states in three different orders, with repeats. In all 5,000 histories the three results are equal. When you write a CRDT, write this test first. It is necessary and not sufficient, as exercise 3 shows.

### Tombstones, and when they may go

Our 2P-set stores every element ever removed. Such a marker is a **tombstone**, and tombstones only accumulate. A list with 50 items on it and three years of shopping behind it could carry thousands.

The `seen` vector avoids that for the set above: one number for each replica in place of one mark for each removal. It works because a whole state travels at once, so that number 7 from X was seen also covers numbers 1 to 6. It has a limit too: if every browser tab is a new replica, the vector itself grows. And some types, such as text, need tombstones in any case.

A tombstone may be deleted when no message can still arrive that needs it. That is the case when **every** replica has seen the removal. An operation that everybody has seen, so that nothing concurrent with it can still arrive, is **causally stable**. To know this, replicas exchange what they have seen and take the minimum. Redis does it in its [Active-Active databases](https://redis.io/docs/latest/operate/rs/databases/active-active/develop/develop-for-aa/): the garbage collector removes a tombstone "when all instances in the Active-Active database have observed the deletion operation".

"Every replica" is a hard condition. One phone in a drawer holds back the cleaning for all. So real designs set a limit, for example 60 days. A device that was away longer may not merge its old state. It must send its own unsent changes as new operations and take a fresh copy. If you delete the tombstone and let the old phone merge anyway, the removed items come back, as in [quorum databases](https://sanoy24.github.io/system-design-academy-site/quorums/index.md#deleted-rows-that-come-back).

### Text

Two people type in the same sentence. Positions such as "insert at 5" are useless, because every insertion moves the positions after it. A **sequence CRDT** gives every *character* a permanent identity, for example a Lamport number and the name of the device, and says "insert after that character".

Take "Hello!". Ana types " Chen" after the o, and Ben types " Dana" after the same o while deleting the H.

1. Each new character names the one it follows, by its id. The id does not change when others type.
2. After the merge, two characters follow the o: the first of Ana's and the first of Ben's. A fixed rule, such as "the higher id comes first", puts them in the same order on every device.
3. The rest of each word follows its own first character, so the words stay whole: "ello Dana Chen!" on both screens.
4. The H is still stored, invisible, because someone may be inserting after it. It is a tombstone.

They agree, and the sentence may not be what anyone wanted. A CRDT promises the same text, not a sensible one. Some designs are worse: with certain ways of making identifiers, two words typed at the same place come out [mixed letter by letter](https://martin.kleppmann.com/papers/interleaving-papoc19.pdf). Storing several fields for each letter is also slow if done simply. Use a finished library, such as Yjs or Automerge.

## Ticked here, deleted there

The [chapter on consistency models](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md) left a question open. Ana deletes milk from a shared list while Ben, offline in the shop, ticks it as bought. What should happen?

The data type cannot answer that. The *product* must. There are two reasonable answers:

- **The delete wins.** Ana said it does not belong on the list.
- **The tick keeps the item.** Ben has the milk in his hand. The list should say so.

Both can be built from the parts above: an OR-set for the items and an LWW register for each tick. In the second version a tick also adds the item again, with a tag that the delete had not seen. Save this as `shopping.py`, next to `orset.py`:

```python
from orset import ORSet, sync

class ShoppingList:
    """Items in an OR-set, and a last-writer-wins tick for each."""
    def __init__(self, name, tick_keeps_item):
        self.name, self.items = name, ORSet(name)
        self.ticks, self.clock = {}, 0       # item: (stamp, ticked)
        self.tick_keeps_item = tick_keeps_item
    def add(self, item):
        self.items.add(item)
    def delete(self, item):
        self.items.remove(item)
    def tick(self, item):
        self.clock += 1                      # a Lamport clock
        self.ticks[item] = ((self.clock, self.name), True)
        if self.tick_keeps_item:
            self.items.add(item)             # a new tag
    def merge(self, other):
        self.items.merge(other.items)
        self.clock = max(self.clock, other.clock)
        for item, tick in other.ticks.items():
            self.ticks[item] = max(self.ticks.get(item, tick), tick)
    def value(self):
        return [("[x] " if self.ticks.get(i, (0, False))[1]
                 else "[ ] ") + i for i in self.items.value()]

for keeps in (False, True):
    ana, ben = (ShoppingList(n, keeps) for n in ("Ana", "Ben"))
    for item in ("bread", "milk"):
        ana.add(item)
    sync(ana, ben)
    ana.delete("milk")                       # both are offline
    ben.tick("milk")
    sync(ana, ben)
    print("a tick keeps the item:" if keeps else "a delete wins:")
    print("   together again:", ana.value())
    ana.add("milk")                          # a week later
    sync(ana, ben)
    print("   milk added again:", ana.value())
    assert ana.value() == ben.value()
```

```text
a delete wins:
   together again: ['[ ] bread']
   milk added again: ['[ ] bread', '[x] milk']
a tick keeps the item:
   together again: ['[ ] bread', '[x] milk']
   milk added again: ['[ ] bread', '[x] milk']
```

The two answers are the lines after "together again". Both phones agree each time, which the `assert` checks.

Now read the last line of the first part. A week later Ana puts milk on the list and it is **already ticked**. The set forgot the milk, and the register of ticks did not. Each part is a correct CRDT, and the combination has a bug. The cure is to give every list entry its own identifier, so that next week's milk is a new entry, or to store the tick inside the entry so that they leave together. Deciding what a "thing" is comes before choosing a data type.

## What a CRDT cannot do

A CRDT accepts every change at once, without asking. So it cannot keep a rule that depends on what others are doing at that moment:

- **A limit.** "The stock must not go below zero." Each region sees enough stock. Together they sell too much.
- **Uniqueness.** "One account for each email."
- **A choice of one.** "Exactly one person has the last seat."
- **A rule across objects.** "Every order has a customer." Each object converges, and the pair can still be wrong.

There is theory behind this. The [CALM theorem](https://arxiv.org/pdf/1901.01930) says that a problem can be solved consistently without coordination if and only if it is monotonic: new information only ever adds to the answer and never takes one back. Whether anyone has reported a page is monotonic. Whether nobody has taken a name is not, because one late message changes a yes into a no.

You then have three options. Ask, with one owner or [consensus](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md), and pay the delay. Allow the violation and repair it: apologise and refund. Or divide the limit in advance.

### Dividing a limit: escrow

If ten pairs may be sold, give five to each region. A region sells from its own share without asking. When it runs out, it asks another region for some of theirs. That is **escrow**, also called a quota, and the [bounded counter](https://arxiv.org/pdf/1503.09052) turns it into a CRDT. Save this as `quota.py`, next to `counters.py`:

```python
from counters import Counter

print("--- a PN-counter with a check on the local value")
regions = [Counter(name) for name in ("east", "west")]
regions[0].add(10)                       # ten pairs of shoes
regions[1].merge(regions[0].state())
for region in regions:                   # cut off from each other
    for _ in range(8):
        if region.value() > 0:
            region.add(-1)
regions[0].merge(regions[1].state())
print("stock after the merge:", regions[0].value())

class Quota:
    """Each region sells only from the share that it holds."""
    def __init__(self, name, shares):
        self.name, self.sold = name, {}
        self.moved = {("start", r): n for r, n in shares.items()}
    def share(self):
        got = sum(n for (_, to), n in self.moved.items()
                  if to == self.name)
        gave = sum(n for (by, _), n in self.moved.items()
                   if by == self.name)
        return got - gave - self.sold.get(self.name, 0)
    def sell(self):
        if self.share() < 1:
            return False
        self.sold[self.name] = self.sold.get(self.name, 0) + 1
        return True
    def give(self, to, n):
        if self.share() < n:
            return False
        pair = (self.name, to)
        self.moved[pair] = self.moved.get(pair, 0) + n
        return True
    def merge(self, other):
        for mine, theirs in ((self.sold, other.sold),
                             (self.moved, other.moved)):
            for key, n in theirs.items():
                mine[key] = max(mine.get(key, 0), n)

print("--- the same shoes with a quota for each region")
east = Quota("east", {"east": 5, "west": 5})
west = Quota("west", {"east": 5, "west": 5})
print("sold: east", sum(east.sell() for _ in range(8)),
      "west", sum(west.sell() for _ in range(2)))
print("west gives 2:", west.give("east", 2))
print("east before the message:", east.sell())
east.merge(west)
east.merge(west)                         # delivered twice
print("east after it, twice:", east.share())
print("sold: east", sum(east.sell() for _ in range(8)),
      "west", sum(west.sell() for _ in range(8)))
west.merge(east)
print("sold in all:", sum(west.sold.values()), "of 10")
```

```text
--- a PN-counter with a check on the local value
stock after the merge: -6
--- the same shoes with a quota for each region
sold: east 5 west 2
west gives 2: True
east before the message: False
east after it, twice: 2
sold: east 2 west 1
sold in all: 10 of 10
```

First part: each region checks the local value before every sale and refuses at zero. Together they sell 16 of 10 pairs. The check was correct and too old.

Second part: never more than ten. The reason is the whole design:

1. Every number has one writer. Only the west raises "sold in the west" and "moved from west to east".
2. So a region always knows its own sales and its own gifts exactly. The only thing it may not know yet is a gift *to* it.
3. Old information therefore makes a region believe it has **less** than it does. It refuses a sale that would have been fine, and never allows one that is not. The east's failed sale before the message arrives is that case.

The price is that a region can be out of stock while another has some, and that moving shares takes a round trip.

## Local-first applications

Go one step further: every phone and laptop is a replica. A **local-first** application reads and writes its own copy on the device and exchanges changes in the background. The [essay that named the idea](https://www.inkandswitch.com/essay/local-first/) lists seven ideals, among them "No spinners" and "The network is optional".

A server is usually still there, as a replica that is always switched on. It passes changes between devices that are never online at the same time, keeps a backup and checks who may read what. What becomes harder:

- **Old versions.** A phone that was off for a year speaks last year's format. Every version of the app must read, or refuse politely, what others wrote.
- **History grows.** A new device needs a snapshot, not every change since the start. A privacy request must remove data from old history too.
- **Taking access away.** You can stop sending new changes to a person. You cannot remove what is on their laptop.
- **Rules that need everyone.** A payment, a unique name or a last seat still goes to a server and needs a connection. Show such an action as waiting, not as done.

Good candidates are notes, lists, drawings and field work without coverage. Poor ones are ticket sales and banking.

## Worked example

The online shop will accept writes in two regions. Go through its data and decide for each kind.

**Product views.** Every region counts. A PN-counter is not even needed: a G-counter with one number per region. It stores two numbers per product, and no view is lost or counted twice.

**The cart.** One customer, sometimes two devices. An OR-set keyed by product, so removed items stay removed. The amount is the harder part. If the phone sets it from 1 to 2 and the laptop from 1 to 3, a counter would give 4, the sum of the changes, which nobody asked for. An LWW register gives 2 or 3, and the customer sees the amount before paying. Take the register.

**The price.** Staff in one office set it. Avoid the conflict: one region owns the catalogue and the other gets a copy. A price that is a second old in the west is acceptable, and the order stores the price that was shown.

**The email of an account.** Unique, so no merge can help. One region owns the list of addresses. Signing up costs one round trip across the ocean, 90 ms as an example, once in the life of a customer.

**The flash sale of 200 pairs.** Quotas: 100 for each region, with transfers of 20 when a share falls below 10. A sale takes a few milliseconds of local work. A region makes at most a handful of transfers during the whole sale. With one owner, every sale from the other region would cost the 90 ms.

**The state of an order.** Paid, sent, delivered, cancelled. "Paid" in one region and "cancelled" in the other must not be settled by a clock. The region where the order was placed owns it. Other regions send it requests.

Two of the six became CRDTs, one became quotas, and three were settled by naming an owner.

## Trade-offs

| Rule | What it keeps | What it costs | Suits |
|---|---|---|---|
| One owner | Every rule | A round trip for users far away | Prices, order states, unique names |
| Last write wins | One value | Losing writes vanish | Last-seen times, readings |
| Keep both | Everything | Readers handle several values | Documents, rare conflicts |
| CRDT | Every change it was designed for | Extra data, and no limits or uniqueness | Counters, sets, shared text, offline work |
| Quotas | A numeric limit | Uneven shares, transfers | Stock, seats, budgets |

**When you need none of this:** if one region takes the writes, there are no conflicts between regions. Most products can live with that for years. A second region that accepts writes for the same record should answer a real need, such as working while cut off, or writes that must be fast on two continents. Afterwards, each new field needs an answer to "and if both sides change it?"

## In real systems

**Amazon DynamoDB global tables** have two modes. The default, multi-Region eventual consistency, resolves concurrent changes by [the item version with the latest internal timestamp](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/global-tables-mrec.html). A condition on a write is checked against the local copy only, so creating a name only if it does not exist can succeed in two regions. The other mode, [multi-Region strong consistency](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/global-tables-mrsc.html), copies a change to a second region before it answers, checks conditions against the latest version, and can refuse with `ReplicatedWriteConflictException` if another region is changing the item. It uses exactly three regions and does not support transactions.

**Redis** offers CRDTs in its [Active-Active databases](https://redis.io/docs/latest/operate/rs/databases/active-active/). Sets [behave as OR-sets](https://redis.io/docs/latest/operate/rs/databases/active-active/develop/data-types/sets/), counters add up, and [plain strings use last write wins](https://redis.io/docs/latest/operate/rs/databases/active-active/develop/data-types/strings/) with the time of the operating system. This belongs to the commercial Redis Software and Redis Cloud. Redis says that the open source edition [does not include it](https://redis.io/compare/community-edition/).

**PostgreSQL** 18 detects and counts conflicts, as you saw, and leaves the resolving to you. Version 19 adds the detection of [`update_deleted`](https://www.postgresql.org/docs/19/logical-replication-conflicts.html), an update of a row that another origin has just deleted, if you turn on `retain_dead_tuples`. The update is still skipped. The commercial EDB Postgres Distributed adds rules, and uses [last update wins by default](https://www.enterprisedb.com/docs/pgd/latest/reference/conflict-management/conflicts/).

**Automerge** applies last write wins to a single field, but with a counter of operations rather than [a wall clock time](https://automerge.org/docs/reference/documents/conflicts/), and it keeps the losing values, which a program can ask for.

**Figma** decided differently. Its editor is [inspired by CRDTs, but doesn't use true ones](https://www.figma.com/blog/how-figmas-multiplayer-technology-works/): a central server puts the changes in order, and the last value sent to it for a property wins. If you have a server that everyone talks to, you can drop much of the machinery that exists for the case where nobody is in charge.

## Common mistakes

**Calling last write wins harmless.** The copies agree, so the dashboards are green. The lost writes appear as support tickets that nobody can reproduce.

**Connecting two databases to each other and calling it active-active.** Replication moves changes. Without rules you get swapped values, orphans, and a stream that stops at the first duplicate key.

**Sending operations through a channel that repeats them.** An operation-based counter then counts twice. Remove duplicates by operation number, or send states or deltas.

**Reusing a replica's identity.** Two devices restored from the same backup both create the tag (X, 8) for different things, and the merge treats them as one. Give a restored or copied device a new name.

**Deleting tombstones by age alone.** A device that stayed away longer brings the deleted items back. Refuse its old state and give it a fresh copy.

**Not measuring conflicts.** Count them by type, and log the losing value. Otherwise you will not know that they exist.

## Exercises

### 1. How many conflicts?

A document is edited 6 times a minute in Paris and 6 times a minute in Tokyo. A change needs 0.25 seconds to arrive. About how many conflicting pairs are there in an hour, if every edit writes the whole document? What changes if each edit touches one of 100 paragraphs at random, and each paragraph is stored alone?

<details><summary>Solution</summary>

Each side writes 0.1 times per second. 2 × 0.1 × 0.1 × 0.25 = 0.005 pairs per second, which is **18 per hour**.

With 100 paragraphs, two edits meet only if they touch the same one, a chance of 1 in 100. That gives 0.18 per hour, or about one every five and a half hours. Smaller units of conflict are the cheapest improvement, as long as the parts do not depend on each other.

</details>

### 2. Turn off the loop protection

In `regions.py`, `setup` creates the subscriptions with `origin = none`. Predict what one single price update will do if both sides use `origin = any`. Then try it by hand: drop both subscriptions, create them again with `origin = any`, update one price once in the east, and look at `n_tup_upd` in `pg_stat_user_tables` on both sides a few times. What does an insert do?

<details><summary>Solution</summary>

The update goes round for ever. In one run, a single `UPDATE` had become 27 updates on each side after five seconds, and about 45 after ten. Nobody changed anything any more.

An insert goes round only once. When it returns to the east, the row is already there, so it is an `insert_exists` conflict, and replication stops with an error. That is the better of the two failures, because someone will notice.

Run `regions.py` again afterwards. It drops the subscriptions and starts from the beginning.

</details>

### 3. Break the OR-set

In `orset.py`, change the line that computes `keep` to `keep = mine | theirs`. Predict which lines of the output change before you run it. Then undo it, and make the set remember nothing about its own tags: in `add`, always use `n = 1`. What fails?

<details><summary>Solution</summary>

With `mine | theirs` the removed milk comes back, as with the union set: the first line for `ORSet` shows `['milk']`. The other two lines look the same as before, and so does the last one: the 5,000 histories **still agree**. The union is a proper merge. It converges to the wrong answer. So a convergence test is necessary and not sufficient. You also need tests that say what the answer should be.

With `n = 1` for every add, a new tag looks like the old one. After milk was removed, `seen` already covers tag 1 of X, so the merge takes the new milk for an old one that was removed. The second line for `ORSet` becomes `[]`. Tags must never be used twice. That is why copying a device together with its identity is dangerous.

</details>

### 4. Seats for a webinar

A webinar has 500 seats. People register in three regions, and registration must keep working if a region is cut off. People also cancel. Design it, and say what a user may see that is not quite right.

<details><summary>Solution</summary>

Use quotas. Divide by expected demand, for example 250, 150 and 100, and keep the numbers as in `quota.py`. A registration takes one from the local share. A cancellation gives one back to the region that takes it: add a growing count of returned seats per region, which only that region writes. Identify registrations by user and event, so that a repeated request does not take a second seat.

When a share runs low, ask the region with the most left. If a region is cut off and its share is used up, it must say "full here, try again later", although seats are free elsewhere. That is the thing which is not quite right, and it is better than 520 people for 500 seats. No quota catches one person who registers in two regions during a cut. That is a uniqueness rule: find such pairs after the merge and cancel one.

</details>

## Check your understanding

```quiz
? Two PostgreSQL 18 servers subscribe to each other. Both update the same row while the link is down. What do you find after it is repaired?
% Scenario
- Both hold the update with the later timestamp :: Built-in logical replication does not compare timestamps to pick a winner. An extension may.
+ Each holds the other's value :: Yes. An incoming update is applied whatever wrote the row last, so the values swap.
- Replication has stopped with an error :: That happens for a violated unique constraint. An update of an existing row is applied.
- Both keep the value from before the cut :: Each had already committed its own update, and then the other's was applied on top.
@ conflict detection
? Four regions replicate all-to-all. Some updates in one region are "lost", but only for rows that were created seconds earlier. Nobody wrote at the same time. What is the likely cause?
% Debugging
- Clock skew makes the insert win over the update :: Nothing here is decided by a clock, and only fresh rows are affected.
+ The update overtook the insert on a faster path and was skipped :: Yes. The row did not exist yet. Causal delivery would hold the update back.
- The origin filter took the update for an echo of a local change and dropped it :: The filter drops a region's own changes on their way back. It does not depend on the age of a row.
- The link is saturated :: A full link delays all changes. It does not lose only the updates of new rows.
@ replication topologies
? A replica merges by adding the number it receives to its own. Which event gives a wrong total?
- Two states arrive in the opposite order :: Addition is commutative. The order of two additions makes no difference.
+ The same state is delivered a second time :: Yes. Addition is not idempotent, so a repeat is counted twice.
- A state arrives an hour late :: Late or early, it adds the same amount.
- Two other replicas merged with each other first :: Addition is associative, so the grouping alone does no harm. The repeat inside it would.
! Test the three laws one at a time.
@ merge laws
? Ben ticks an item offline while Ana deletes it. The list uses an OR-set, and a tick writes only to a separate register. What do both phones show after syncing?
- The item, ticked, because a tick is an add :: It is an add only if you write it that way. Here the tick does not touch the set.
- The item, not ticked :: The set has lost the item, so there is nothing to show.
- Two entries, one from each phone :: Nothing here keeps two versions. The set has one answer for each item.
+ No item, although the tick still exists out of sight :: Yes. If the same item is added later it can appear already ticked.
@ composing types
? A stock level is a PN-counter. Every region checks that the value is above zero before it sells. Why can the merged stock be negative?
% Debugging
- The merge counts some sales twice :: It takes the larger total per replica, so repeats do no harm.
+ Each check used a value that did not include the other's latest sales :: Yes. The merge is exact. The rule needed knowledge that the region did not have.
- The replicas have not converged yet, so the number will still move up to zero :: They have. They agree on a negative number.
- PN-counters allow no decreases below the starting value :: They allow any decrease. That is the point of the question.
@ limits and escrow
? With quotas, a region decides on information that may be old. Why does it still never oversell?
= Every number in the state has one writer. A region knows its own sales and the shares it gave away exactly, because it wrote them. The only thing it can be missing is a share that another region gave to it. So old information makes it think it has less than it really has. It may refuse a sale that was possible, but it never makes one that was not.
! Which numbers can be out of date, and in which direction?
@ limits and escrow
? A team wants to delete tombstones after 30 days. Phones may be offline for months. What must go with that rule?
+ A phone that was away longer must take a fresh copy, not merge its old one :: Yes. Its unsent changes can be sent as new operations. Its old state would bring deleted items back.
- The phones must synchronise their clocks before every merge, to the second :: The danger is what the phone has not heard, not what time it thinks it is.
- The tombstones must be moved to an archive :: An archive that the merge does not read does not help the merge.
- The server must refuse all deletes while a phone is offline :: Some phone is nearly always offline, so nobody could delete anything.
@ tombstones
? Your team proposes a second region that accepts all writes, "with CRDTs so that we do not need coordination". The product has accounts with unique names, a wallet, comments and likes. What is your answer?
% Design challenge
= Split the data. Comments (records that are only added, or an OR-set) and likes (a set of users, or a counter per region) can be accepted everywhere. A unique name and a wallet that must not go below zero are rules that no merge can protect. Give the names one owner, or use a database that agrees across regions, and pay a round trip at sign-up. Give each wallet a home region, or a quota for each region if it must work during a cut. Then ask whether the second writing region is needed at all, since a home region for each user covers most of this without conflicts.
@ choosing a rule
```

## Summary

- In **multi-leader replication** a change must carry its **origin**, or it goes round for ever. In all-to-all, an update can overtake the insert it depends on, unless delivery is **causal**.
- Conflicts grow with the write rates and with the **delay**: about 2 × a × b × d per second for one record. They come in a burst after an outage.
- Update and update, update and delete, **uniqueness** and **foreign keys** are different problems. The last two are rules between rows, and no merge of one row repairs them.
- **Last write wins** makes copies agree by dropping confirmed writes. Merging by field, keeping both, or having one owner lose less.
- A merge that is **commutative, associative and idempotent** gives the same result whatever the network does. **CRDTs** are data types with such merges: G-counter, PN-counter, registers, OR-set, sequences.
- State-based types work over any network. **Operation-based** ones need each operation once and in causal order.
- CRDTs promise agreement. They do not promise a sensible result, a limit or uniqueness. **Escrow** keeps a limit by dividing it in advance.

All the copies in this chapter hold the same tables. In a system of many services, the order, the payment and the stock are *different* data that must still fit together. No merge can bring them into line. How to notice that they do not fit, and how to repair it, is the subject of [data consistency across services](https://sanoy24.github.io/system-design-academy-site/cross-service-consistency/index.md).

## Mastery checklist

```checklist
I can compare a star with all-to-all and say what fails in each
I can explain why a change needs an origin, and what happens without one
I can estimate conflicts per day from write rates and delay
I can name four kinds of conflict and say which ones a merge cannot repair
I can explain what last write wins loses, and name data for which that is fine
I can test a merge rule for the three laws
I can explain how an OR-set tells a new element from a removed one
I can say what an operation-based CRDT needs from its network
I can keep a limit across regions with quotas, and explain why old information is safe there
```
