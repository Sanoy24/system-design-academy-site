# Delivery Guarantees and Idempotency

> At-most-once and at-least-once delivery, why exactly-once delivery cannot be guaranteed, and how idempotency keys make duplicate messages harmless.

Source: https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> You cannot guarantee that a message arrives exactly once. You can make sure that a second copy changes nothing.

A shop gives loyalty points for every order. The order service sends a message, and the points service reads it and adds 500 points. One night a server running the points service loses power. In the morning everything looks fine, except that customer 7 has 1,000 points.

Nothing was broken in the usual sense. The worker added the points, and died before it could say "I have handled this message". So the message was handed to another worker, which added the points again.

A programmer proposes a fix: say "handled" first, and add the points afterwards. The next power cut comes, and this time customer 12 has no points at all.

Both orders of the two steps are wrong. Is there a third way? And what can the words "exactly once" honestly mean?

## What you will learn

By the end of this chapter you should be able to:

- Tell from the order of two steps whether a program loses work or repeats it when it crashes.
- State the conditions behind "at least once", and find the places where duplicates are created.
- Explain why exactly-once delivery cannot be guaranteed, and why an exactly-once effect can.
- Make a message handler idempotent in several ways, and say why that does not protect it from messages that arrive in the wrong order.
- Claim a message key safely when two workers hold the same message.
- Choose who makes the key, how long to remember it, and what that costs in storage.
- Handle a crash in the middle of a call to another company.

You need [the unknown outcome](https://sanoy24.github.io/system-design-academy-site/distributed-challenges/index.md), [transactions](https://sanoy24.github.io/system-design-academy-site/transactions/index.md) and [safe and idempotent methods](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md). Idempotency keys for a single HTTP request are in [connections and timeouts](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#idempotency-keys).

## A note on the kitchen door

Two people share a flat and a cat. The rule is: feed the cat its dinner and its medicine, then tick the list on the kitchen door.

One evening you feed the cat, the telephone rings, and you forget the tick. Your flatmate sees no tick and gives a second dose of the cat's medicine. So you turn the rule round: tick first, then give it. Now the telephone rings after the tick, and the cat gets nothing.

There is a third arrangement. The medicine comes in a box with one compartment for each day. Whoever comes to give Tuesday's dose finds the compartment full or empty. Taking the pill **is** the record. No moment exists in which one has happened and the other has not. The comparison is weak in one way: you could ask your flatmate. A service that gets a message twice can only look at what it stored itself.

## Two steps and a crash

A **message** is a piece of data that one service sends to another to be handled. Often it passes through a **broker**, a server that stores messages and hands them out. The program that sends is the **producer**, the one that handles is the **consumer**. Brokers have [their own chapter](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md). Here you need two facts:

- When the consumer has dealt with a message, it sends an **acknowledgement** (an *ack*): "you can forget this one".
- If the broker gets no ack, it assumes that the consumer died, and hands the message out again. This is a **redelivery**.

The handler therefore has two steps: do the **effect** (add the points), and acknowledge. A crash can fall between them, in either order.

```mermaid
sequenceDiagram
  participant B as Broker
  participant C as Consumer
  participant D as Database
  Note over B,D: Acknowledge first
  B->>C: message m2
  C->>B: ack m2
  Note over C: crash
  Note over B,D: Effect first
  B->>C: message m2
  C->>D: add points
  Note over C: crash
  B->>C: message m2 again
  C->>D: add points again
```

1. **Acknowledge first.** The broker has forgotten `m2` when the worker dies. The points were never added, and nobody will ask for them again. The work is lost.
2. **Effect first.** The points are added when the worker dies. The broker has heard nothing, so it sends `m2` again. The work is done twice.

These two orders are the two basic **delivery guarantees**:

- **At-most-once**: a message is handled once or not at all. You acknowledge before the effect, or never resend.
- **At-least-once**: a message is handled once or more, never zero times, as long as certain conditions hold. You acknowledge after the effect, and resend until acknowledged.

Kafka's documentation describes [the same choice for its consumers](https://kafka.apache.org/41/design/design/): save your position and then process gives at-most-once, process and then save your position gives at-least-once.

A lost ack, or a worker so slow that the broker stops waiting, looks the same to the broker as a crash: silence.

### At least once, if

"At least once" has at least four conditions:

1. **The producer keeps sending until the broker confirms.** One that tries once and ignores an error gives at-most-once, whatever the broker does.
2. **The producer still knows what to send after its own crash.** If it saves the order, and dies before sending, no broker can help. Storing the intention with the order is the [transactional outbox](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md).
3. **The broker keeps the message on durable storage**, with [copies](https://sanoy24.github.io/system-design-academy-site/replication/index.md), until it is acknowledged.
4. **The consumer gets enough tries and time.** Amazon SQS keeps a message [for 4 days by default and 14 at most](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/quotas-messages.html). A bug that lasts five days loses messages in an "at-least-once" system.

Break any one, and you are back at "zero or more".

## Where duplicates come from

A repeat can be born in three places:

1. **At the producer.** The broker stored the message, but the confirmation was lost. The producer must resend, and now the broker holds two messages. The same happens one step earlier: a user presses the button twice, or the producer restarts and is not sure what it sent.
2. **At the broker.** Amazon explains that SQS standard queues store copies on several servers. If [one is unavailable when you delete a message](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/standard-queues-at-least-once-delivery.html), its copy can be delivered again, although your consumer did everything right.
3. **At the consumer.** The effect happened, the ack did not.

Removing duplicates in one place does nothing for the other two. A broker that filters the producer's resends still redelivers after a consumer crash. A perfect consumer that remembers the broker's message number is fooled by a producer that sent the same order as two messages, because they have two numbers.

One place can catch all three: **the consumer, at the moment of the effect, using a key that comes from the original intention**. That sentence is the plan for the rest of the chapter.

## What "exactly once" can mean

Could a cleverer protocol deliver each message exactly once?

The broker sent a message and hears nothing. Either the consumer never handled it, or it did and died before the ack. [The two cases look the same](https://sanoy24.github.io/system-design-academy-site/distributed-challenges/index.md#can-they-at-least-agree-that-a-message-arrived) from outside. If the broker sends again, the message may arrive twice. If it does not, the message may never arrive. There is no third action, so **exactly-once delivery cannot be guaranteed** when networks lose messages and machines crash.

But customer 7 does not care how often a message travelled. She wants 500 points. So ask instead how often the *effect* happens:

> exactly-once **effect** = at-least-once delivery + a repeat that changes nothing

This is also called **effectively once** or **exactly-once processing**. There are two ways to build it:

- **Deduplication.** Remember the keys of messages already handled, and skip those. The memory and the effect must be saved in one atomic step.
- **Commit the position with the effect.** If messages come from an ordered log and have numbers, store "I have handled everything up to 1,041" in the same transaction as the effect. After a crash, continue from the stored number.

Both turn two steps into one, like the pill box, and both need the effect and the record in **the same transactional store**. So ask of every exactly-once claim: *which store?*

### Reading the claims

**Kafka** [offers exactly-once semantics](https://kafka.apache.org/41/design/design/), and its documentation is careful about the scope:

| Step | Covered? |
|---|---|
| The producer library retries a send | Yes. The broker gives each producer an ID and drops repeated sequence numbers. [On by default since 3.0](https://kafka.apache.org/41/javadoc/org/apache/kafka/clients/producer/KafkaProducer.html) |
| Your application sends the same record again, or restarts and does so | No. The same page says that such re-sends "cannot be de-duplicated", and that the guarantee holds "within a single session" |
| Read from Kafka, compute, write to Kafka | Yes, with a transaction that holds the results and the reader's position. Consumers of the results must set `read_committed`; the default shows aborted records too |
| Write to a database, send an email | No, unless that system takes part, for example by storing the position with its data |

If a transaction is aborted, the program computes the same records again. The *processing* may run twice, and its *results* become visible once. An HTTP call inside that processing runs twice as well.

**Amazon SQS FIFO queues** [promise "exactly-once processing"](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/FIFO-queues-exactly-once-processing.html), and mean this: each message has a deduplication ID, and a second send with the same ID **within 5 minutes** does not add a message. After 5 minutes [it is treated as new](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/designing-for-outage-recovery-scenarios.html). The same page warns about the other end: if your consumer does not finish before the **visibility timeout** (the time for which a delivered message is hidden from others), another consumer may process the message too.

Both remove many duplicates cheaply. Neither can see your database, so neither removes the crash between your effect and your ack.

## Idempotency: a property of the effect

An operation is **idempotent** if doing it several times has the same intended effect as doing it once. The [HTTP specification](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2) uses this meaning and adds that "the response might differ". So a `DELETE` that answers 204 the first time and 404 the second is still idempotent: the order is gone after both. The server may also write two log lines. Idempotent is about the effect that was asked for, not about the answer or the traces.

Some effects have the property already, and others can be given it:

| Handler | Repeat | Why |
|---|---|---|
| `SET email = 'a@x.org'` | Harmless | The new value does not depend on the old one |
| `points = points + 500` | Harmful | Depends on the old value |
| `SET status = 'paid' WHERE status = 'pending'` | Harmless | The condition is false the second time |
| `INSERT` a payment with a unique `order_id` | Harmless, if the handler accepts the conflict | The table refuses a second one |

The last two need no memory of messages: the business data itself knows. Look for such a design first. It is simpler, and it never expires.

### Idempotent is not the same as safe to reorder

"Set the price to 5" can be repeated ten times. Now a second message sets the price to 9, and *then* a delayed copy of the first arrives. The price is 5 again. Each message was idempotent, and the result is wrong.

Repeats make this common, because a repeat is by nature a late message. In the program below, two messages, A (set 5) and B (set 9), are each delivered twice, in all six possible orders. Save as `late_repeat.py`:

```python
from itertools import permutations

# Two changes to one price: (id, version, price).
# Each message is delivered twice.
A, B = ("a", 1, 5), ("b", 2, 9)
ORDERS = sorted(set(permutations([A, A, B, B])))

def result(order, effect, remember=False, newer=False):
    price, version, seen = 0, 0, set()
    for id, v, value in order:
        if remember and id in seen:
            continue
        if newer and v <= version:
            continue
        seen.add(id)
        version = v
        price = price + value if effect == "add" else value
    return price

for name, wanted, options in (
        ("add", 14, {}),
        ("add, ids remembered", 14, {"remember": True}),
        ("set", 9, {}),
        ("set, ids remembered", 9, {"remember": True}),
        ("set if version is newer", 9, {"newer": True})):
    good = sum(result(o, name[:3], **options) == wanted
               for o in ORDERS)
    print(f"{name:25} right in {good} of {len(ORDERS)} orders")
```

```text
add                       right in 0 of 6 orders
add, ids remembered       right in 6 of 6 orders
set                       right in 3 of 6 orders
set, ids remembered       right in 3 of 6 orders
set if version is newer   right in 6 of 6 orders
```

- **`add`** is wrong every time. Remembering the IDs repairs it completely, because the order of additions does not matter.
- **`set`** is right only when the last copy to arrive is B.
- **`set`, with IDs remembered**, is still wrong in half the orders. This is the surprise. Deduplication makes each message count once. It does not say in which order.
- **A version number** repairs it. The owner of the price counts its changes and puts the number in the message. The receiver ignores anything that is not newer.

In SQL, the check and the change are one statement:

```sql
INSERT INTO price (product, cents, version) VALUES (3, 500, 1)
ON CONFLICT (product) DO UPDATE
   SET cents = excluded.cents, version = excluded.version
 WHERE price.version < excluded.version;
```

With version 2 already stored, PostgreSQL answers `INSERT 0 0`: nothing changed.

Two conditions apply. The version must come from one place that orders the changes, such as a counter in the product's row. [A clock on each machine will not do](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md). And each message must carry the **whole new state**. If it says only "4 more", skipping an older one loses it.

## The inbox: remember what you have handled

When no natural condition exists, store the key. An **inbox** (or *processed-messages table*) is a table in the consumer's own database with one row for each message handled.

```mermaid
flowchart TB
  M[Message with key k] --> T[Begin transaction]
  T --> I{Insert k in inbox:<br/>was it new?}
  I -- yes --> E[Do the effect]
  I -- no --> S[Skip the effect]
  E --> C[Commit]
  S --> C
  C --> A[Acknowledge]
```

1. Begin a transaction in the database that holds the points.
2. Insert the key. A unique constraint decides if it is new.
3. If it is new, do the effect in the same transaction. If not, do nothing.
4. Commit. Key and points become permanent together, or neither does.
5. Only now acknowledge. **A repeat is acknowledged too.** A handler that returns an error for a duplicate gets the same duplicate again, until the broker gives up on it.

This is [the idempotency key in one transaction](https://sanoy24.github.io/system-design-academy-site/transactions/index.md#the-idempotency-key-done-properly), with two differences. No caller waits for a saved reply, so the key alone is often enough. And if two services share an inbox table, its primary key must be `(consumer, message_key)`: each must handle the message once, and with `message_key` alone the faster one would block the other.

## Build it

### Crash at every moment

A list stands in for the broker. The worker dies once, while it handles `m2`, at each possible moment, for three handlers. Save as `crash_window.py`:

```python
import sqlite3

class Crash(Exception):
    pass

def credit(db, m):
    db.execute("INSERT INTO credit VALUES (?)", (m,))

def ack_first(waiting, db, m, step):
    step("before")
    waiting.remove(m)              # acknowledge
    step("between")
    with db:
        credit(db, m)
    step("after")

def effect_first(waiting, db, m, step):
    step("before")
    with db:
        credit(db, m)
    step("between")
    waiting.remove(m)
    step("after")

def effect_and_inbox(waiting, db, m, step):
    step("before")
    with db:                       # one transaction for both rows
        new = db.execute("INSERT OR IGNORE INTO inbox VALUES (?)",
                         (m,)).rowcount
        if new:
            credit(db, m)
    step("between")
    waiting.remove(m)
    step("after")

def run(handler, crash_at):
    db = sqlite3.connect(":memory:")
    db.execute("CREATE TABLE credit (message TEXT)")
    db.execute("CREATE TABLE inbox (message TEXT PRIMARY KEY)")
    waiting = ["m1", "m2", "m3"]   # the broker keeps these
    crashes = [crash_at]           # die once, while handling m2

    def step(moment):
        if m == "m2" and moment in crashes:
            crashes.remove(moment)
            raise Crash

    while waiting:
        m = waiting[0]
        try:
            handler(waiting, db, m, step)
        except Crash:
            pass                   # a new worker asks again
    return db.execute("SELECT COUNT(*) FROM credit "
                      "WHERE message = 'm2'").fetchone()[0]

print("Times m2 was credited, by moment of the crash")
print(f"{'':20}   before  between    after")
for handler in ack_first, effect_first, effect_and_inbox:
    counts = [run(handler, moment)
              for moment in ("before", "between", "after")]
    print(f"{handler.__name__:20}" +
          "".join(f"{n:9}" for n in counts))
```

```text
Times m2 was credited, by moment of the crash
                       before  between    after
ack_first                   1        0        1
effect_first                1        2        1
effect_and_inbox            1        1        1
```

The middle column is the whole story: **0, 2, 1**. As long as nothing fails, all three are correct, so an ordinary test finds no difference.

With the inbox, `m2` is still delivered twice. The second time, `INSERT OR IGNORE` reports zero new rows, and the credit is skipped. SQLite's `with db:` commits the block as one transaction, or undoes it if an exception leaves the block.

### Two workers, one message

A slow worker loses its message to a second one, and now two run at the same time. This is where a common inbox fails: look for the key, and insert it if it is not there. To see it, start PostgreSQL, unless the container from the database chapters still runs:

```bash
docker run --name sql-lab -e POSTGRES_PASSWORD=learn -d postgres:18
```

The program starts `psql` three times in that container. If yours has another name, put it in the environment variable `PG_CONTAINER`. Save as `two_workers.py`:

```python
import os
import subprocess
import threading
import time

BOX = os.environ.get("PG_CONTAINER", "sql-lab")

class Session:
    """One database connection, driven through psql."""
    def __init__(self):
        self.p = subprocess.Popen(
            ["docker", "exec", "-i", BOX, "psql", "-U", "postgres",
             "-qAt"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, text=True)

    def run(self, sql):
        self.p.stdin.write(sql + "\n\\echo END\n")
        self.p.stdin.flush()
        lines = []
        while (line := self.p.stdout.readline().strip()) != "END":
            lines.append(line)
        return " ".join(lines)

admin, a, b = Session(), Session(), Session()
admin.run("""
DROP TABLE IF EXISTS seen, inbox, credit;
CREATE TABLE seen (message text);               -- no constraint
CREATE TABLE inbox (message text PRIMARY KEY);
CREATE TABLE credit (message text, worker text);""")

def credits(m):
    return admin.run("SELECT count(*) || ' (' || string_agg(worker, "
                     f"', ') || ')' FROM credit WHERE message='{m}';")

print("1. Look first, insert later")
for name, s in (("A", a), ("B", b)):
    n = s.run("BEGIN; SELECT count(*) FROM seen WHERE message='m1';")
    print(f"   {name} looks for m1 and finds {n}")
for name, s in (("A", a), ("B", b)):
    s.run("INSERT INTO seen VALUES ('m1');"
          f"INSERT INTO credit VALUES ('m1', '{name}'); COMMIT;")
print("   credits:", credits("m1"))

def claim(s, m, name):
    row = s.run(f"BEGIN; INSERT INTO inbox VALUES ('{m}') "
                "ON CONFLICT DO NOTHING RETURNING 'claimed';")
    if row:
        s.run(f"INSERT INTO credit VALUES ('{m}', '{name}');")
    return row or "no row: already done"

def contest(m, finish):
    pid = a.run("SELECT pg_backend_pid();")
    print("   A:", claim(a, m, "A"), "(not committed yet)")

    def second():
        start = time.monotonic()
        answer = claim(b, m, "B")
        b.run("COMMIT;")
        print(f"   B: {answer}, after {time.monotonic()-start:.1f} s")

    t = threading.Thread(target=second)
    t.start()
    time.sleep(1)
    print("   B is waiting for:", admin.run(
        "SELECT wait_event_type || ' ' || wait_event FROM "
        "pg_stat_activity "
        f"WHERE {pid} = ANY(pg_blocking_pids(pid));"))
    time.sleep(1)
    finish(pid)
    t.join()
    print("   credits:", credits(m))

print("2. Claim in one step; A commits after 2 seconds")
contest("m2", lambda pid: a.run("COMMIT;"))
print("3. Claim in one step; A is killed after 2 seconds")
contest("m3", lambda pid: admin.run(
    f"SELECT pg_terminate_backend({pid});"))
admin.run("DROP TABLE seen, inbox, credit;")
```

One run. The times vary a little:

```text
1. Look first, insert later
   A looks for m1 and finds 0
   B looks for m1 and finds 0
   credits: 2 (A, B)
2. Claim in one step; A commits after 2 seconds
   A: claimed (not committed yet)
   B is waiting for: Lock transactionid
   B: no row: already done, after 2.0 s
   credits: 1 (A)
3. Claim in one step; A is killed after 2 seconds
   A: claimed (not committed yet)
   B is waiting for: Lock transactionid
   B: claimed, after 2.0 s
   credits: 1 (B)
```

**Part 1.** Both workers look before either has committed, both find nothing, and both add the credit. A transaction did not help: at PostgreSQL's default isolation level, neither can see the other's uncommitted row. This is the [write skew](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md) pattern, a decision based on something that is no longer true. The missing piece is a unique constraint on `seen`: with it, the second insert would fail and take its credit with it.

**Part 2.** The primary key makes the claim a single step. B's insert meets A's uncommitted row, and PostgreSQL cannot say yet if this is a duplicate. So B **waits for A's transaction to end**, although the statement says `DO NOTHING`. This is [PostgreSQL's rule for unique indexes](https://www.postgresql.org/docs/18/index-unique-checks.html). `Lock transactionid` is the server's name for waiting for another transaction. After A's commit, B's insert returns no row, and B skips.

**Part 3.** A dies. The server rolls its transaction back, A's row vanishes, and B's waiting insert succeeds. No timer and no cleaning job were needed: the claim lived only as long as the transaction that held it.

The wait makes the pattern safe, and has costs:

- B holds a connection while it waits. `SET lock_timeout = '2s'` limits this. If it expires, do **not** acknowledge: you do not know what A will do.
- Two workers that claim the same batch in a different order can each wait for the other. PostgreSQL then ends one with `deadlock detected`. Insert keys in sorted order.
- Under `REPEATABLE READ`, B does not get "no row" when A commits. PostgreSQL 18 answers with the error `could not serialize access due to concurrent update`. Retry the transaction.

## Who makes the key, and when

**The key is made once, by whoever first knows the intention, and is stored before the first attempt to send.** Every hop after that passes it on.

Four ways to get it wrong:

**A key made inside the retry loop.** Each attempt gets a new key, so each looks like a new intention.

**A key kept only in memory.** The producer sends, crashes, restarts, finds the unsent order and makes another key. Save the key with the order, or use the order's own ID.

**The broker's message ID.** It stays the same for redeliveries, which covers the broker and the consumer. But if the producer sends twice, the broker sees two messages and gives two IDs.

**A hash of the content.** Customer 7 buys one coffee at 10:01 and another at 10:03. Same customer, same product, same hash: the second real order disappears. Amazon describes [the same problem with launching servers](https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/), so its API takes a token from the caller. SQS's *content-based deduplication* is [a SHA-256 hash of the message body](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/FIFO-queues-exactly-once-processing.html), so it needs something unique in each body, such as an order ID. It fails the other way too: with a sending time in the body, a resend has a new hash.

A key **derived from the identity** of the intention is different, and often the best choice. `invoice:2026-11:customer-7` says that there is one November invoice for this customer. A job that runs twice makes the same key twice. Nothing has to be stored first, because the key can be computed again.

It also works for steps. If `order-8812` causes a charge and an email, name them `order-8812:charge` and `order-8812:email`. A repeat makes the same names, and each service downstream can recognise its own.

## When the effect is somewhere else

The inbox works because key and effect share a database. A charge at a payment company or an email does not. [A transaction cannot reach it](https://sanoy24.github.io/system-design-academy-site/transactions/index.md#where-a-transaction-cannot-reach). You are left with separate steps: commit a row that says *started*, make the call, commit *done*.

Now a worker finds a message whose row says *started*, and the worker that wrote it is gone. What does that row tell you?

1. The claim is committed *before* the call. Otherwise a crash leaves no trace that anything was tried.
2. A clear answer moves the row to *done* or *failed*. "Card declined" is an answer. A timeout is not, and leaves the row *started*.
3. If the worker disappears, the row stays *started*. The call may never have been made, may have succeeded, or may still be on its way. Your database cannot tell these apart.

There are four policies for the doubtful row. How many charges does each one make? The right number is 1:

| Policy | Died before the call | Died after the call | Call still on its way |
|---|---|---|---|
| Treat as done | **0** | 1 | 1 |
| Call again, no key | 1 | **2** | **2** |
| Look up, then call | 1 | 1 | **2** |
| Call again, same key | 1 | 1 | 1 |

- **Treat as done** is at-most-once, and **call again without a key** is at-least-once.
- **Look up, then call** asks the company, "do you have a charge with my reference `order-7:charge`?" It fails when the first call is still travelling: the lookup finds nothing, you call, and then the first one lands. Waiting before you look makes this rare, not impossible. A provider whose list lags behind has the same effect.
- **Call again with the same key** is right in all three, because the provider recognises the key at the moment of *its* effect.

So the first question to ask a supplier is "do you accept an idempotency key, and for how long do you remember it?" Stripe, for example, may remove keys [once they are at least 24 hours old](https://docs.stripe.com/api/idempotent_requests), and then treats the request as new. If your message comes back after three days, the key does not protect you. Look up first.

If the supplier supports neither keys nor lookups, no code on your side can be exactly-once. Three honest choices remain:

1. **Choose the less bad error.** A second "your parcel has shipped" email is better than none: call again. A second bank transfer is worse than a late one: stop, and ask a person.
2. **Reconcile.** Compare your records with the supplier's statement each day, and repair the differences. **Reconciliation** also finds bugs that no protocol prevents.
3. **Make the window small.** Nothing slow between the call and the two commits. This changes the odds, not the guarantee.

How does a second worker know that the first is dead and not slow? It [cannot know](https://sanoy24.github.io/system-design-academy-site/distributed-challenges/index.md#failure-detectors). It takes over after some time, in one conditional `UPDATE`, so that two rescuers do not both win. [Locks, leases and coordination](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md) does this properly. But it protects your row, not the outside world: a slow first worker may still make its call. The provider's key is needed even so.

## How long to remember

An inbox grows for ever unless you delete from it, and a key deleted too early lets a late repeat through. So: **keep keys longer than the longest time after which a copy can still arrive.** Add up the whole path:

- how long the producer retries, including after an outage of its own;
- how long the queue keeps a message;
- how long the **dead-letter queue** keeps it, where a broker puts messages that failed too often ([more here](https://sanoy24.github.io/system-design-academy-site/failure-handling/index.md)). People repair the bug and send them again, days later;
- any replay of old messages from an archive or a log, on purpose.

With a queue that keeps messages 4 days and a dead-letter queue that keeps them 14, the sum is 18 days, if the clock starts again when the message is moved. On SQS [it does for FIFO queues, and does not for standard queues](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-dead-letter-queues.html).

What does it cost? A PostgreSQL 18 table with a random UUID as primary key and a timestamp, measured with 2 million rows, used 92 bytes per message, 40 of them in the index. At an example rate of 500 messages a second:

| Keep keys for | Keys | Storage at 92 bytes |
|---|---|---|
| 5 minutes | 150,000 | 13.8 MB |
| 14 days | 604.8 million | 55.6 GB |

A broker can afford minutes. Your own database must do the rest.

Deleting has its own trap. To avoid removing 43 million rows a day one by one, people split the table into [partitions](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md) by day and drop the oldest. But PostgreSQL requires a unique constraint to [include the partition columns](https://www.postgresql.org/docs/18/ddl-partitioning.html). If you partition by *arrival* day, a copy that arrives after midnight is accepted as new. Use a date that is equal in every copy, such as the day of the order.

A **backup** is the last trap. If you restore last night's database, an inbox in the same database goes back too, so messages that you replay are applied again. That is correct, because their effects were undone. An inbox in Redis would say "already handled" for effects that no longer exist. Keep the key beside the effect.

### Remember one number instead

If each sender numbers its messages 1, 2, 3, the receiver can keep one number per sender: the last it handled. Ten thousand senders need ten thousand rows, however many messages they send.

This is the answer that [the Raft chapter promised](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md#failed-does-not-mean-did-not-happen). A client that hears nothing resends its command to the new leader. The state machine keeps, [in the words of the paper](https://raft.github.io/raft.pdf), "the latest serial number processed for each client, along with the associated response". If the number was executed, it answers with the saved response. Every replica builds this table from the same log, so it survives a change of leader. Kafka's idempotent producer uses the same idea, with a number per producer and partition.

The price is order. Suppose that a sender's messages 1, 2 and 3 carry orders A, B and C, and that 3 overtakes 2:

| Receiver | After 1, 3, then a late 2 |
|---|---|
| Remembers every order ID | A, C, B: each once |
| Keeps the last number | A, C. The late 2 looks like a repeat, and **B is lost** |
| Keeps the last number and refuses gaps | Refuses 3 until 2 has come: A, B, C |

The middle row is worse than a duplicate, because nobody is told. The last row is safe, but one lost message holds up those behind it.

Numbers also fail when the sender restarts with a new identity and counts from 1 again. If it sends order C once more, the receiver applies it twice. The sender must store its identity and last number durably, or the order's own ID must be checked at the effect.

If the messages come from one ordered log, the *log's* position does this job, and no sender has to count. The consumer stores it with the effect:

```sql
BEGIN;
UPDATE progress SET position = 1042
 WHERE reader = 'points' AND position = 1041;
-- one row changed: go on. No row changed: ROLLBACK, do nothing
INSERT INTO credit (customer, points) VALUES (7, 50);
COMMIT;
```

If message 1,042 comes twice, the second `UPDATE` finds no row with 1,041. It does not catch an order that is in the log twice.

## Worked example

A shop takes 1 million orders a day, about 12 a second on average. Each order is announced in one message with the key `order-<id>`, and five consumers read it. The queue keeps messages 4 days, the dead-letter queue 14. Take these as example numbers. What does each consumer need?

**Loyalty points.** An addition, in the service's own database. A repeat gives away money. Use an inbox, in the same transaction as the credit. Copies can arrive for 18 days, so keep keys 30 days: 30 million keys at 92 bytes are **2.8 GB**. That is cheap.

There is an even simpler design. If the service keeps one `credit` row per order anyway, a unique `order_id` in that table *is* the inbox, and it never expires.

**Card charge.** Outside the database, and a repeat hurts. Commit *started*, call the provider with the key `order-<id>:charge`, commit *done*. The provider remembers keys for 24 hours, but the dead-letter queue can return a message after two weeks. So the handler has a rule: if *started* is older than 20 hours, look the charge up, and do not call blindly.

**Confirmation email.** The mail company takes no key. A missing confirmation brings a call to support, a second one brings a shrug. So choose at-least-once: send, then record. If the time between sending and recording is 10 ms, about 12 × 0.01 = **0.12** emails are in the window at any moment. One worker crash a day gives about 44 repeated emails a year, in 365 million.

**Search index.** The product's stock changes with each order, and the message carries the new stock with a version number. Set it if the version is newer. No inbox. It handles both repeats and late arrivals.

**Live dashboard.** It shows orders per minute. If it misses a few during a crash, nobody acts differently. Acknowledge first, count in memory, and take the exact totals from the order database at night.

One message, five answers, and only one classic inbox. **The guarantee belongs to the effect, not to the queue.**

## Trade-offs

| Approach | Good at | Pays with | Suits |
|---|---|---|---|
| At-most-once | Simple, fast, never repeats | Loses work in a crash | Metrics, live positions |
| At-least-once, naturally idempotent effect | No memory of messages | Effect must allow it; order still matters | State changes, unique business rows |
| Version check | Repeats and late arrivals | One ordering source; whole state in each message | Copies, caches, search indexes |
| Inbox of keys | Any effect in one database | A write and an index entry per message; an expiry date | Money, stock, points |
| Last number or log position | Tiny memory | Ordered sending; blind to a repeat with a new number | Replicated logs, stream readers |
| Key passed to a provider | Effects outside your database | Depends on the provider's memory | Payments, orders at partners |

None of it is needed when a wrong count is acceptable, or when the work only computes something that can be computed again. And if both sides live in one database, you may not need a message at all: one transaction is simpler than any protocol in this chapter.

## In real systems

**Email** has had this problem from the start. [RFC 1047](https://www.rfc-editor.org/rfc/rfc1047.txt), from 1988, describes the moment when the receiving server has accepted a message, but the sender has not yet heard so. If the connection breaks there, the sender must send again, and the reader gets two copies.

**MQTT**, a protocol for small devices, lets the sender choose between [three levels](https://docs.oasis-open.org/mqtt/mqtt/v5.0/os/mqtt-v5.0-os.html): at most once, at least once, and exactly once. At the third, the receiver stores the packet's number, and a second pair of messages tells it when the number may be forgotten. The specification limits this to one sender and one receiver. The path from a device through the server to a reader has two such hops, and what the reader then does with the message is outside both.

**Amazon EC2** accepts a [client token](https://docs.aws.amazon.com/ec2/latest/devguide/ec2-api-idempotency.html) when you launch servers. An [article by an Amazon engineer](https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/) explains the choices: token and resources are recorded atomically, the same token with other parameters is an error, and a late repeat gets an equivalent answer even if the server has been terminated since.

## Common mistakes

**Trusting the words "exactly once".** The team turns on the broker's option and removes its own checks. The option covers the broker's store. The next crash after the database commit doubles a payment.

**Looking for the key, then inserting it.** It passes every test, since tests rarely run two copies together. Let a unique constraint decide.

**Acknowledging because "someone else has it".** Worker B sees a claim that is *started* and acknowledges its copy. If A then dies, the last copy is gone. Acknowledge a repeat only when the effect is **committed**.

**Returning an error for a duplicate.** The broker takes it as a failure and delivers again. In the end someone is called at night for work that succeeded.

**Saving a temporary failure as the result.** The database was busy, the handler stored "failed" under the key, and now every retry is answered with the old failure. Save final outcomes only.

## Exercises

### 1. Name the key

Give a good key for each, and say who makes it.

- (a) A monthly job that charges each customer a subscription fee.
- (b) A support employee presses "send a reminder". Pressing it again tomorrow should send another.
- (c) A thermometer sends its value every 10 seconds, and repeats when the network fails.

<details><summary>Solution</summary>

- (a) `subscription:<customer>:2026-11`, derived by the job. If the job runs twice or is restarted halfway, the keys are the same. A random key per run would charge everybody again.
- (b) A random value made by the page when the form opens, and replaced after success. A key derived from the customer and the text would block tomorrow's reminder. One derived from the day blocks a second one today, which may or may not be wanted: that is a question for the business.
- (c) `<device>:<number>`, with a counter that the device keeps across restarts, or `<device>:<time of measurement>`. The time must be that of the measurement, not of the sending. A hash of the value would merge all equal temperatures.

</details>

### 2. Break the inbox

In `crash_window.py`, change `effect_and_inbox` so that the inbox row is committed in one `with db:` block and the credit in a second one, with `step("between")` moved between the two blocks. Predict the row. Then try the other order: look for the key, credit, `step("between")`, then insert the key.

<details><summary>Solution</summary>

Key first gives `1 0 1`. After the crash the key is there and the credit is not, so the repeat is skipped and the points are lost. Credit first gives `1 2 1`. The key is missing after the crash, so the credit is done again.

Splitting the transaction turned the inbox into a second acknowledgement, with the same choice of errors.

</details>

### 3. The size of memory

A service handles 2,000 messages a second. The queue is a FIFO queue on SQS that keeps messages 4 days, with a dead-letter queue that keeps them 14. Use 92 bytes per key.

- (a) How many keys must the inbox hold, and how much storage is that?
- (b) Give two ways to need less storage without losing the guarantee.

<details><summary>Solution</summary>

- (a) The clock starts again in a FIFO dead-letter queue, so 4 + 14 = 18 days. 2,000 × 86,400 × 18 = **3.11 billion keys**, and at 92 bytes about **286 GB**.
- (b) Put a unique constraint on the business row, so that no separate key is stored. Or number the messages per sender and keep one number each, if they are sent in order. Or empty the dead-letter queue within 3 days: 7 days of keys are about 111 GB, but a rule must then forbid older replays.

</details>

### 4. Design challenge: paying drivers

Drivers are paid each evening by bank transfer: 20,000 transfers, one message each. The bank's API takes no idempotency key. It accepts a free text reference of 30 characters. A list of the day's transfers is available, but new ones appear in it up to 10 minutes late. Design the handler. A double payment is much worse than one that arrives the next morning.

<details><summary>Solution</summary>

1. **Key.** `pay:<driver>:<date>`, or a short code for it that fits the 30 characters. The payroll job creates one row per key with the amount, in one transaction, before any message is sent. The unique key means that a second run of the job adds nothing.
2. **Claim.** `UPDATE ... SET state = 'started', started_at = now() WHERE key = ... AND state = 'new'`, and commit. If no row changed, this is a repeat. Do not call the bank.
3. **Call**, with the key in the reference, and a timeout. A clear success gives *done*, a clear refusal gives *failed*. Anything else leaves *started*.
4. **Never call again automatically.** At-most-once towards the bank, because a double payment is the worse error.
5. **Resolve doubt.** A separate job takes rows that have been *started* for much more than 10 minutes, plus the longest time a call can be in flight: say one hour. It looks for the reference in the bank's list. Found: *done*. Not found: after the bank's day is closed, or after a person has checked, put it back to *new*.
6. **Reconcile** the next morning: every row against the bank's statement, both by reference and in total.

What remains is a transfer that lands after the check. The margin makes it rare, and the reconciliation finds it. Only a bank that rejects a repeated reference would close the gap.

</details>

## Check your understanding

```quiz
? A worker takes a message, commits the change to its database, and then acknowledges. It is killed between the last two steps. What happens?
% Scenario
- The message is lost, since the worker that held it is dead :: The broker still holds the message, because it was never acknowledged.
+ It is delivered again, and the change may be applied twice :: Yes. Effect first means at-least-once, unless the handler recognises the repeat.
- The database rolls the change back when the worker dies :: The change was already committed. Only open transactions are rolled back.
- The broker sees the commit and drops the message :: A broker knows nothing about your database. It knows only acknowledgements.
@ at-least-once

? A handler stores each message ID in Redis and then writes the payment to PostgreSQL. The team says this makes payments exactly-once. What is wrong?
% Debugging
- Redis is too slow to check an ID for every payment :: Speed is not the issue. A Redis lookup usually takes less time than the payment write.
+ A crash between the two writes loses the payment :: Yes. The ID is remembered and the repeat is skipped, although the payment was never written.
- Message IDs cannot be used as keys in Redis :: They can. The problem is that ID and payment are in two stores.
- PostgreSQL would reject the repeat, so Redis is unnecessary :: Only if the payment table has a suitable unique constraint, and that is not mentioned.
@ exactly-once effect

? Worker A runs `INSERT INTO inbox ... ON CONFLICT DO NOTHING` for key `m9` and has not committed. Worker B runs the same statement in PostgreSQL. What does B see?
+ Nothing yet: it waits until A's transaction ends :: Yes. Only then is it known whether the key exists. If A rolls back, B gets the row.
- It returns at once with no row, as `DO NOTHING` promises :: Whether there is a conflict depends on A's outcome.
- A unique violation error, straight away :: That comes from a plain insert, and also only after waiting for A.
- Success, so that both now hold the key :: The unique index makes two committed rows with one key impossible.
@ concurrent duplicates

? A `profile-changed` message sets a customer's address. The handler remembers message IDs, so each is applied once. Customers still sometimes end up with an old address. Why?
% Debugging
- The IDs expire too early, so that messages are applied twice :: Even with IDs kept for ever, this can happen without a single repeat.
- Setting an address is not idempotent :: It is. Repeating the same set changes nothing.
+ Messages can arrive in another order than they were sent :: Yes. The older one is applied last. Compare a version number, and apply only what is newer.
- The handler acknowledges after the effect :: That is the right order for not losing changes. It does not affect which address is newer.
@ reordering

? A producer computes its deduplication ID as a hash of customer, product and quantity. Which failure does this cause?
- Hash collisions will soon merge unrelated orders :: With a strong hash such as SHA-256, accidental collisions can be ignored.
- A resend by the producer gets a different ID :: The fields are equal, so the hash is equal. A sending time in the body would cause this.
- The broker cannot read the message any more :: The hash is sent beside the message. It does not replace it.
+ A customer who really orders the same thing twice gets it once :: Yes. Equal content does not mean the same intention. Use the ID of the order.
@ idempotency keys

? Your Kafka application reads a topic, calls a partner's HTTP API for each record, and writes the result to another topic, all inside a Kafka transaction. The transaction is aborted and the batch runs again. What is true?
% Scenario
+ The partner may be called twice for one record :: Yes. The transaction covers records and positions in Kafka. The HTTP call is outside it.
- The partner's changes are rolled back with the transaction :: Kafka has no way to undo something in another company's system.
- Nothing is repeated, because exactly-once semantics are on :: The computation runs again. Only its visible results in Kafka appear once.
- Readers of the output see both results, whatever they set :: Readers that use `read_committed` do not see records from the aborted transaction.
@ exactly-once effect

? A consumer finds that the key of a message is claimed as "started" by another worker, 3 seconds ago. The effect is a call to an outside company. What should it do with its copy of the message?
- Acknowledge it, since the other worker has the job :: If the other worker dies, no copy is left to bring the work back.
- Make the call at once, since the other worker may be dead :: After 3 seconds it is more likely to be alive, and then the call is made twice.
+ Leave it unacknowledged and look again later :: Yes. Acknowledge only when the row says that the work is finished. After a longer time, resolve the doubt.
- Delete the claim, and start from the beginning :: This throws away the only trace that a call may have been made.
@ in-progress state

? Your service must order goods from a supplier whose API accepts no key but offers a search by your reference. A row in your table has said "started" since a crash ten minutes ago. Explain how you decide what to do, and what risk is left.
% Design challenge
! What are the three things that may have happened to the call?
= The call was never made, or it succeeded, or it is still on its way. My database cannot tell which. I sent my own reference with the order, so I **search for it at the supplier**. If it is there, I mark the row as done. If not, I first wait longer than a call can be in flight and longer than the search lags behind, and then order again with the **same reference**. Only one worker may do this, by a conditional update of the row. The risk left is a call that arrives after my search, so I **reconcile** my orders with the supplier's list later. If a double order is much worse than a late one, I let a person decide. Only a key checked by the supplier would remove the risk.
@ in-progress state
```

## Summary

- The order of two steps decides what a crash does. **Acknowledge first** gives at-most-once and loses work. **Effect first** gives at-least-once and repeats it, provided that the sender keeps retrying and the message is stored durably.
- **Exactly-once delivery** cannot be guaranteed. An **exactly-once effect** can: at-least-once delivery, plus deduplication or a stored position that is committed in the same transaction as the effect.
- Duplicates come from the producer, the broker and the consumer. Only a check **at the effect**, with a key from the original intention, catches all of them. Broker features cover the broker's own store.
- **Idempotent** is about the effect, not the response, and does not mean safe to reorder. A **version number** handles late arrivals.
- Claim a key in one step, under a **unique constraint**. A second worker waits for the first, and takes over if it dies.
- Outside your database, pass a key to the provider. Without one, look up, **reconcile**, or choose the less bad error.
- Remember keys for longer than any copy can travel, dead-letter queues and replays included. A **last number per sender** needs little memory, but ordered sending.

You can now make a service that survives receiving the same message twice. That leaves an earlier question. Why send a message at all, when one service could simply call the other and wait for the answer? [Synchronous and asynchronous communication](https://sanoy24.github.io/system-design-academy-site/async-communication/index.md) compares the two, and shows what a system gains and gives up when the two sides no longer have to be awake at the same time.

## Mastery checklist

```checklist
I can say what a crash between effect and acknowledgement does, in both orders
I can list the conditions under which "at least once" really holds
I can explain why exactly-once delivery is impossible and an exactly-once effect is not
I can say what the exactly-once features of Kafka and SQS FIFO cover, and what lies outside
I can show an idempotent handler that goes wrong when messages are reordered, and repair it
I can claim a message key in PostgreSQL without a race, and explain what the second worker waits for
I can choose a key, say who makes it, and calculate how long and where to keep it
I can decide what to do with a row that says "started" when the worker is gone
```
