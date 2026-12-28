# Message Ordering and Delivery in Practice

> Every place where a pipeline can break message order, how to process a partition in parallel safely, and exactly where Kafka transactions stop.

Source: https://sanoy24.github.io/system-design-academy-site/ordering-delivery/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> You rarely need everything in order, only what belongs together. Keep order for each key, and use version numbers where it can still break.

A customer places an order and cancels it ten seconds later. The order service sends two messages, "create order 7" and "cancel order 7", in that order. The warehouse receives the cancel first, finds no order 7, and ignores it. Then the create arrives, and the warehouse ships a parcel that nobody wants.

Nothing was lost, and nothing was duplicated. Each message was delivered exactly once. The only fault was their **order**, and nothing in the logs says "error".

A week later the order team renames the field `total` to `amount`. The new order service works, and its tests pass. The invoice service, deployed a month ago, starts to fail on every new message. This too is a delivery problem: the bytes arrived, and the meaning did not.

This chapter is about both, and about what "delivered" can honestly promise between them.

## What you will learn

By the end of this chapter you should be able to:

- Say which order a business needs, and what stronger order would cost.
- Find every place in a pipeline where order can break.
- Process one partition in parallel without breaking per-key order or losing records.
- State what each hop can lose or repeat, and set it up for the guarantee you want.
- Use Kafka transactions, and say exactly where they stop.
- Change a message format while old and new programs run side by side.

You should already know [Kafka](https://sanoy24.github.io/system-design-academy-site/kafka/index.md) (partitions, groups, offsets) and [delivery guarantees and idempotency](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md).

## Letters from a traveller

A friend on a long journey sends you a postcard every week. They can arrive out of order, because each travels on its own. If your friend numbers them, you notice that number 4 has not come yet, and you can wait before reading number 5. A card can also arrive twice if your friend, unsure that it was posted, sends a copy. The number tells you to throw the copy away.

And if your friend starts writing in another language, the cards still arrive, and you cannot read them.

That is the whole chapter: numbers for order, numbers for duplicates, and an agreed language. The comparison breaks in one way. A person can guess what an odd card means. A program does exactly what its code says with whatever it parses.

## Which order do you need?

**Total order** means every reader sees all messages in one single sequence. **Per-key order** means messages with the same key (one order, one account, one device) are seen in sequence, and messages with different keys may be seen in any order.

Almost every business rule is per key. "Create before cancel" concerns order 7 only. Whether order 7 was created before or after order 9 rarely matters. [Time and clocks](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md) showed why even defining one global sequence across machines is hard.

Total order is expensive because one sequence has one writing point and one reading point. In Kafka it means **one partition**, so one consumer per group, and throughput stops at what one of them can do. Per-key order lets you have as many parallel lanes as you have keys.

So ask: *which things must be handled one after the other?* The answer is the key.

| Rule | Order needed per | Poor choice |
|---|---|---|
| Cancel follows create | Order ID | Random ID per message |
| Balance never goes below zero | Account ID | Transaction ID |
| Latest sensor value wins | Device ID | Factory ID, too coarse |

A key that is too fine loses the order. A key that is too coarse puts unrelated work in one lane and can create a [hot partition](https://sanoy24.github.io/system-design-academy-site/kafka/index.md). A rule that spans two keys, such as a transfer between two accounts, cannot be solved by ordering alone. Put both changes in one message, or use the database's [transactions](https://sanoy24.github.io/system-design-academy-site/transactions/index.md).

## Where order breaks

A broker that keeps order is one link in a chain. Every other link can lose it.

```mermaid
flowchart TB
  A[Producers] --> B[Broker]
  B --> C[Consumer]
  C --> D[Database]
```

1. Producers send. Two producers, or two threads, have no agreed order between them.
2. The broker appends in the order in which messages **arrive** at it.
3. The consumer receives in that order, but may hand work to several threads.
4. The effects reach the database in the order in which the work **finishes**.

| Where | What happens | Remedy |
|---|---|---|
| Several producers | Arrival order differs from event order | One writer per key, or versions |
| Retries with requests in flight | A later batch lands before a retried one | Idempotent producer |
| No key, or partition count changed | One entity spreads over partitions | Key by entity, plan partitions |
| Parallel work in a consumer | Finishing order differs | One lane per key |
| Failed message sent to a retry queue | Later messages pass it | Hold the key, or versions |
| Rebalance or crash | Old messages are handled again | Idempotency and version checks |

Two rows need a closer look.

**Retries in flight.** A producer may send several requests before the first is answered. Suppose batch 1 fails and batch 2 succeeds. Retrying batch 1 puts it after batch 2. Kafka's documentation says that with more than one request [in flight, retries and no idempotence, records can be reordered](https://kafka.apache.org/44/configuration/producer-configs/). With the **idempotent producer** on, each record carries a sequence number, the broker refuses gaps, and order is kept with up to 5 requests in flight.

The settings depend on the client. The Java producer has [idempotence on and 5 requests in flight by default](https://kafka.apache.org/44/configuration/producer-configs/). librdkafka, used by the Python client, has [idempotence **off** and up to 1,000,000 requests in flight](https://github.com/confluentinc/librdkafka/blob/v2.16.0/CONFIGURATION.md). There, set `enable.idempotence=true`. In Java, note that a conflicting setting such as `acks=1` [silently turns idempotence off](https://kafka.apache.org/44/configuration/producer-configs/) unless you asked for it explicitly.

**Several producers.** Two API servers handle "create" and "cancel". Even with the same key, the broker sees whichever request arrives first. A broker cannot restore an order it never saw. Let the database that owns the order assign a **version number** as it applies each change, and put the number in the message. [Outbox and sagas](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md) shows how to publish changes in commit order.

## Parallel work that keeps per-key order

A consumer that handles one record at a time keeps order and is slow. If each record calls a service that takes 50 ms, one partition manages 20 records per second.

Handing records to a pool of threads is faster, and breaks two things.

- **Order.** "Cancel" may finish before "create".
- **Commits.** Record 12 may finish while record 10 is still running. Committing 13 then claims that 10 is done. If the process dies, record 10 is never handled.

The fix has two parts. First, give every key its own **lane**: a queue served by one worker at a time. Records of one key run in sequence, and different keys run in parallel. A simple version hashes the key to one of N workers.

Second, commit only past an **unbroken run** of finished records. If 0, 1 and 3 are finished and 2 is not, the safe commit position is 2, the **lowest unfinished offset**. After a crash, 3 will be done again. That is acceptable, because you already make handlers [idempotent](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md).

One slow record then holds the commit position back while later records finish. Lag looks large and a restart repeats a lot. Limit how far ahead the consumer may run.

The Kafka consumer [is not thread-safe](https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/consumer/KafkaConsumer.html). One thread polls and commits, and others do the work. While workers are behind, it should [`pause` the partition](https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/consumer/KafkaConsumer.html) and keep calling `poll`, so that it is [not thrown out of the group](https://sanoy24.github.io/system-design-academy-site/kafka/index.md). On a **rebalance**, finish or abandon the work of a revoked partition before the new owner starts, or both will run it.

## Gaps and late messages

When order can break before the broker, the consumer can check it, if each message carries a per-entity **sequence number**: 1, 2, 3.

- A number lower than expected is old or a duplicate. Ignore it.
- The expected number is applied, along with any held successors.
- A higher number means a **gap**. Hold the message and wait.

The hard question is how long to wait. A missing message may be slow, or lost for ever. Set a limit, then raise an alert or fetch the current state from the source. Held messages must be stored durably if you have already acknowledged them.

If messages carry **full state** ("order 7 is now cancelled, version 3") instead of changes ("cancel"), you need no holding: apply a message only if its version is higher than the stored one. This [version check](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md#idempotent-is-not-the-same-as-safe-to-reorder) is often the cheapest answer. It does not fit when every intermediate step has its own effect, such as sending one email per status.

## Queues that keep groups in order

A RabbitMQ queue delivers in the order of arrival, but its documentation says that [priorities, and redelivery with several active consumers, change the order consumers see](https://www.rabbitmq.com/docs/queues).

**Single active consumer** (the queue argument `x-single-active-consumer`) lets [only one of the registered consumers receive at a time](https://www.rabbitmq.com/docs/consumers), and another takes over if it dies. You keep a standby and give up parallelism.

Requeueing still needs thought. A quorum queue keeps returned messages in a separate returns queue and [requeues them in the order they were returned](https://www.rabbitmq.com/docs/quorum-queues). With a prefetch above 1, later messages are already at the consumer when you reject an earlier one, so it is handled after them.

To get parallel lanes, use the [consistent hash exchange](https://github.com/rabbitmq/rabbitmq-server/blob/main/deps/rabbitmq_consistent_hash_exchange/README.md) plugin: it sends each routing key to one of several queues. Give each queue a single active consumer. You have built partitions. As with partitions, changing the set of queues moves some keys.

**Amazon SQS FIFO** has this built in. Every message carries a **message group ID**, and messages of one group [are processed one at a time, in strict order](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/using-messagegroupid-property.html). While messages of a group are in flight, you [cannot receive more from that group](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/FIFO-queues-understanding-logic.html) until they are deleted or become visible again. One receive call can return several messages of a group, so handle that batch in sequence. The group ID is your key, and a failing message holds up its group.

## Delivery, hop by hop

[At-most-once, at-least-once and exactly-once effect](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md) are claims about a whole path. Check each hop.

| Hop | Can lose | Can repeat |
|---|---|---|
| Application to producer library | Crash before the buffer is sent | Application sends again |
| Producer to broker | `acks` too weak, send given up | Retry after a lost reply |
| Inside the broker | Too few replicas | Rarely an issue |
| Broker to consumer | Commit before work | Commit after work, then crash |
| Consumer to database | Error swallowed | Redelivery without deduplication |

The settings for the two basic guarantees are these.

| Setting | At most once | At least once |
|---|---|---|
| Producer `acks` | `0` | `all` |
| Producer retries | Off | On |
| Consumer commit | Before the work | After the work |

Kafka's design page describes the same pair: [disable retries and commit first](https://kafka.apache.org/44/design/design/) for at most once, at least once otherwise. With librdkafka, "after the work" also means [turning off the automatic offset store](https://sanoy24.github.io/system-design-academy-site/kafka/index.md).

A send that fails after all retries has an **unknown** result, not a negative one. Retries stop at [`delivery.timeout.ms`, 2 minutes by default](https://kafka.apache.org/44/configuration/producer-configs/) in Java. Check every delivery report, and decide what to do: retry from durable storage, or alert. Records sent after the failed one may already be stored, so sending it again now puts it behind them.

### What the idempotent producer does not remove

The broker drops a repeat that the **library** makes. The guarantee holds [within a single session](https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/producer/KafkaProducer.html). It does not remove:

- your program calling `send` twice for one business event,
- a restarted producer sending again what the old one had sent,
- two instances publishing the same event.

For these, put an ID in the message that comes from the business event, and [deduplicate at the consumer](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md).

## Transactions: read, compute, write

A common job reads a topic, computes, and writes another topic. It has two writes: the results, and the input offset. A crash between them repeats or loses work. A **Kafka transaction** makes both atomic.

```mermaid
sequenceDiagram
  participant C as Consumer
  participant P as Producer
  participant K as Kafka
  C->>K: poll input records
  P->>K: begin, send results
  P->>K: send input offsets
  P->>K: commit
```

1. The producer is given a fixed `transactional.id` and registers it.
2. It begins a transaction and writes the results to the output topic.
3. It adds the consumer's input offsets to the **same** transaction.
4. It commits. Results and offsets become valid together, or an abort discards both.

The offsets [live in an internal topic](https://kafka.apache.org/44/design/design/), which is why they can join the transaction. After an abort, your program must itself move the consumer back to the committed offset. Aborted records stay in the log, marked as aborted.

The reader decides whether to see them. With `isolation.level=read_committed`, a consumer [gets only committed transactional records, and only up to the **last stable offset**](https://kafka.apache.org/44/configuration/consumer-configs/): the point before the first transaction that is still open. So one stuck transaction delays **everything** behind it, including ordinary records. A transaction left open is aborted after [`transaction.timeout.ms`, 60 seconds by default](https://kafka.apache.org/44/configuration/producer-configs/).

Check the default of your client. The Java consumer defaults to [`read_uncommitted`](https://kafka.apache.org/44/configuration/consumer-configs/). librdkafka defaults to [`read_committed`](https://github.com/confluentinc/librdkafka/blob/v2.16.0/CONFIGURATION.md).

**Fencing.** Suppose a process stalls, is presumed dead, and a replacement starts. The old one may wake up and continue to write. The replacement uses the same `transactional.id`, and registering it [fences off](https://github.com/confluentinc/librdkafka/blob/v2.16.0/CONFIGURATION.md) the older instance, whose next commit fails. It is the same idea as a [fencing token](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md).

### Where this stops

A transaction covers **records and offsets inside Kafka**. An email, an HTTP call or a row in your database is not part of it. If the transaction aborts and the batch runs again, the email is sent again. "Exactly once" in Kafka means that the results [in Kafka](https://kafka.apache.org/44/design/design/) appear once.

### When the effect is in your database

Then let the database hold the position. Store the offset in the same database transaction as the effect:

```sql
BEGIN;
UPDATE stock SET count = count - 1 WHERE item = 'chair';
INSERT INTO progress (topic, part, next_offset)
VALUES ('orders', 2, 118)
ON CONFLICT (topic, part) DO UPDATE SET next_offset = 118;
COMMIT;
```

On startup, or when assigned a partition, read `next_offset` and `seek` there. Now the effect and the position cannot disagree. This is the [position committed with the effect](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md) pattern. It works only when all effects of a record live in that one database.

For an outside service, send an [idempotency key](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md) derived from the record, and accept that without the other side's help the call can happen twice.

## Changing the format

Producers and consumers are deployed at different times, and a log keeps messages for days. So at any moment, new code reads old data, and old code reads new data.

A **schema** describes the fields and types of a message. Changing it safely is **schema evolution**. Three terms describe a change:

- **Backward compatible**: code with the new schema can read data written with the old one.
- **Forward compatible**: code with the old schema can read data written with the new one.
- **Full**: both.

Which one you need follows from who is upgraded first. With backward compatibility, [upgrade all consumers before producers send the new form](https://docs.confluent.io/platform/current/schema-registry/fundamentals/schema-evolution.html). With forward compatibility, upgrade producers first. With full, any order.

Remember the data that is already there. During a **replay**, a consumer reads records as old as the [retention](https://sanoy24.github.io/system-design-academy-site/kafka/index.md). For a compacted topic, a key that never changes can be years old. A format is retired only when no record in it can be read again.

### Safe and unsafe changes

The exact rules depend on the format. These hold for readers that match fields by name, as Avro does.

| Change | Backward | Forward |
|---|---|---|
| Add a field with a default | Yes | Yes |
| Add a field without a default | No | Yes |
| Remove a required field | Yes | No |
| Remove a field that had a default | Yes | Yes |
| Rename a field | No | No |

In Avro, a reader that expects a field the writer did not send uses [the default, and fails if there is none](https://avro.apache.org/docs/1.12.0/specification/). A writer's extra field is ignored.

**Enums** are a trap. A new value such as `REFUNDED` reaches an old reader that has never heard of it. Avro then fails [unless the reader's enum has a default](https://avro.apache.org/docs/1.12.0/specification/). Protobuf [keeps the unrecognised value](https://protobuf.dev/programming-guides/proto3/), and your `switch` statement may do the wrong thing. Write a branch for "unknown".

**Unknown fields** matter when a service reads a message, changes it and writes it on. If it drops what it does not know, data disappears in the middle of the pipeline. Protobuf [keeps unknown fields](https://protobuf.dev/programming-guides/proto3/) when it parses and writes binary messages. Code that copies fields one by one into a new object loses them.

**Renaming** is done in three releases, called **expand and contract**:

1. Add `amount` and keep `total`. Producers write both.
2. Move every consumer to `amount`, falling back to `total` for old records.
3. When no readable record lacks `amount`, stop writing `total`.

**Changes of meaning** pass every check. If `amount` was in euros and becomes cents, the type is still an integer. No tool sees it, and invoices are 100 times too large. Treat a change of unit or meaning as a new field with a new name.

### The three common formats

| Format | On the wire | Evolution rule |
|---|---|---|
| Avro | No field names; needs the writer's schema | Names and defaults |
| Protobuf | Field numbers | Never reuse a number |
| JSON with JSON Schema | Field names as text | Depends on how strict |

In Protobuf, the [field number is the identity](https://sanoy24.github.io/system-design-academy-site/rpc-graphql/index.md), so renaming is safe on the wire, though code and JSON output still change. A removed field's number must be [marked `reserved` and never reused](https://protobuf.dev/programming-guides/proto3/).

JSON Schema [allows additional properties by default](https://json-schema.org/understanding-json-schema/reference/object). Setting `additionalProperties: false` catches typing mistakes, and also makes old consumers reject every new field.

### A schema registry

A **schema registry** is a service that stores the versions of each schema, checks a new one against earlier ones, and refuses an incompatible one. Messages then carry a [small schema ID rather than the schema](https://docs.confluent.io/platform/current/schema-registry/index.html).

In Confluent Schema Registry, the [default mode is `BACKWARD`, which compares only with the **latest** version](https://docs.confluent.io/platform/current/schema-registry/fundamentals/schema-evolution.html). `BACKWARD_TRANSITIVE` compares with all of them, which is what you want if consumers may rewind to old data. Confluent's documentation recommends it for Protobuf.

A registry checks shape, not meaning. It also checks only what goes through it.

## Build it

The first three programs need only the standard library.

### Lanes and the safe commit

Save this as `parallel.py`. It simulates three workers on one partition, with made-up handling times.

```python
import heapq

# One partition. Each record: (offset, key, event, handling time)
LOG = [
    (0, "A", "create", 9),
    (1, "B", "create", 2),
    (2, "A", "cancel", 1),
    (3, "C", "create", 3),
    (4, "B", "pay", 2),
    (5, "C", "pay", 1),
]


def run(workers, lane):
    """Simulate workers. lane(record) picks the worker."""
    free = [0] * workers
    done = []
    for rec in LOG:
        w = lane(rec)
        if w is None:                 # any worker: the first free one
            w = free.index(min(free))
        free[w] += rec[3]
        heapq.heappush(done, (free[w], rec[0], rec))
    return [heapq.heappop(done) for _ in range(len(done))]


def report(title, finished):
    print(title)
    order = [f"{r[1]}:{r[2]}" for _, _, r in finished]
    print("  finished:", " ".join(order))
    complete, commit = set(), 0
    unsafe = []
    for t, offset, _ in finished:
        complete.add(offset)
        while commit in complete:     # only past an unbroken run
            commit += 1
        unsafe.append((t, max(complete) + 1, commit))
    t, highest, safe = unsafe[1]
    print(f"  at t={t}: highest finished + 1 = {highest}, "
          f"safe commit = {safe}")


report("any free worker", run(3, lambda r: None))
report("one lane per key", run(3, lambda r: "ABC".index(r[1])))
```

```text
any free worker
  finished: A:cancel B:create C:create B:pay C:pay A:create
  at t=2: highest finished + 1 = 3, safe commit = 0
one lane per key
  finished: B:create C:create B:pay C:pay A:create A:cancel
  at t=3: highest finished + 1 = 4, safe commit = 0
```

With any free worker, order A is cancelled before it exists. With lanes, B and C finish first and each key is in sequence. In both runs, record 0 is still running early on, so nothing may be committed, although later records are done.

### Holding back a gap

Save this as `resequence.py`.

```python
class Reader:
    """Applies events of each order strictly by sequence number."""

    def __init__(self, patience):
        self.patience = patience      # how long to wait for a gap
        self.next = {}                # order -> expected number
        self.held = {}                # order -> {number: (event, t)}

    def receive(self, now, order, number, event):
        expected = self.next.setdefault(order, 1)
        if number < expected:
            return f"old or duplicate, ignore {event}"
        self.held.setdefault(order, {})[number] = (event, now)
        applied = []
        while self.next[order] in self.held[order]:
            applied.append(self.held[order].pop(self.next[order])[0])
            self.next[order] += 1
        if applied:
            return "apply " + ", ".join(applied)
        return f"hold {event}, waiting for {self.next[order]}"

    def stuck(self, now):
        return [f"order {o}: number {self.next[o]} missing"
                for o, h in self.held.items()
                if h and now - min(t for _, t in h.values())
                > self.patience]


r = Reader(patience=30)
arrivals = [
    (0, 7, 1, "create"),
    (1, 7, 3, "ship"),
    (2, 7, 2, "pay"),
    (3, 7, 2, "pay"),
    (4, 8, 2, "pay"),
]
for now, order, number, event in arrivals:
    print(f"t={now:<3} order {order} #{number}:",
          r.receive(now, order, number, event))
print("t=10 ", r.stuck(10) or "nothing stuck")
print("t=60 ", r.stuck(60) or "nothing stuck")
```

```text
t=0   order 7 #1: apply create
t=1   order 7 #3: hold ship, waiting for 2
t=2   order 7 #2: apply pay, ship
t=3   order 7 #2: old or duplicate, ignore pay
t=4   order 8 #2: hold pay, waiting for 1
t=10  nothing stuck
t=60  ['order 8: number 1 missing']
```

Order 8 never gets its first message. Without the `stuck` check, it would wait silently for ever. A real version must keep `next` and `held` in a database, updated in the same transaction as the effects.

### Transactions on a real broker

Save this as `txn.py`. It needs `confluent-kafka` and the one-broker container from [the Kafka chapter](https://sanoy24.github.io/system-design-academy-site/kafka/index.md#build-it):

```bash
docker run -d --name kafka -p 127.0.0.1:9092:9092 \
  apache/kafka:4.4.0
```

A "mailer" reads three payments and writes receipts `r1` to `r3`.

```python
import uuid
from confluent_kafka import (Consumer, KafkaException, Producer,
                             TopicPartition)
from confluent_kafka.admin import AdminClient, NewTopic

SERVER = {"bootstrap.servers": "localhost:9092",
          "broker.address.family": "v4"}   # the port is IPv4 only
tag = uuid.uuid4().hex[:6]
SRC, OUT = f"pay-{tag}", f"receipts-{tag}"
admin = AdminClient(SERVER)
for f in admin.create_topics([NewTopic(SRC, 1, 1),
                              NewTopic(OUT, 1, 1)]).values():
    f.result()

plain = Producer(SERVER)
for i in (1, 2, 3):
    plain.produce(SRC, value=str(i))
plain.flush()


def read(isolation):
    c = Consumer({**SERVER, "group.id": uuid.uuid4().hex,
                  "isolation.level": isolation,
                  "enable.partition.eof": True})
    c.assign([TopicPartition(OUT, 0, 0)])
    values = []
    while (m := c.poll(5)) is not None and not m.error():
        values.append(m.value().decode())
    c.close()
    return values


def show(title):
    print(title)
    for level in ("read_uncommitted", "read_committed"):
        print(f"  {level:16}", " ".join(read(level)) or "(nothing)")


def transactional():
    p = Producer({**SERVER, "transactional.id": f"receipts-{tag}"})
    p.init_transactions(10)
    return p


source = Consumer({**SERVER, "group.id": f"mailer-{tag}",
                   "auto.offset.reset": "earliest",
                   "enable.auto.commit": False})
source.subscribe([SRC])


def process(p, fail):
    batch = []
    while len(batch) < 3:
        m = source.poll(1)
        if m is not None and not m.error():
            batch.append(m)
    p.begin_transaction()
    for m in batch:
        p.produce(OUT, value="r" + m.value().decode())
    p.send_offsets_to_transaction(
        source.position(source.assignment()),
        source.consumer_group_metadata())
    p.flush()
    if fail:
        p.abort_transaction()
        source.seek(TopicPartition(SRC, 0, 0))  # rewind ourselves
    else:
        p.commit_transaction()


def committed():
    tp = source.committed([TopicPartition(SRC, 0)], timeout=10)[0]
    return tp.offset if tp.offset >= 0 else "none"


first = transactional()
process(first, fail=True)
show("after an aborted transaction")
print("  committed input offset:", committed())

process(first, fail=False)
show("after the retry commits")
print("  committed input offset:", committed())

first.begin_transaction()
first.produce(OUT, value="open")
first.flush()
plain.produce(OUT, value="plain")
plain.flush()
show("while a transaction is open")

second = transactional()  # same transactional.id: a replacement
try:
    first.commit_transaction()
except KafkaException as e:
    print("old producer:", e.args[0].name())
show("after the replacement started")
source.close()
admin.delete_topics([SRC, OUT])
```

It takes about half a minute. The library also logs warnings to the error stream:

```text
after an aborted transaction
  read_uncommitted r1 r2 r3
  read_committed   (nothing)
  committed input offset: none
after the retry commits
  read_uncommitted r1 r2 r3 r1 r2 r3
  read_committed   r1 r2 r3
  committed input offset: 3
while a transaction is open
  read_uncommitted r1 r2 r3 r1 r2 r3 open plain
  read_committed   r1 r2 r3
old producer: _FENCED
after the replacement started
  read_uncommitted r1 r2 r3 r1 r2 r3 open plain
  read_committed   r1 r2 r3 plain
```

Four things happen. The aborted receipts are still in the log, and only `read_committed` hides them. The abort left the input offset unchanged. `plain` is an ordinary record, yet a `read_committed` reader could not see it while the transaction before it was open. And the replacement both fenced the old producer and ended its open transaction.

### Which changes are safe?

Save this as `evolve.py`. It applies a small subset of Avro's rules. Each schema maps a field name to a type and a default.

```python
NO_DEFAULT = object()


def can_read(reader, writer):
    """Can code with schema `reader` read data written with `writer`?
    A small subset of Avro's rules: fields are matched by name."""
    problems = []
    for name, (kind, default) in reader.items():
        if name not in writer:
            if default is NO_DEFAULT:
                problems.append(f"no value for '{name}'")
        elif writer[name][0] != kind:
            if (writer[name][0], kind) != ("int", "long"):
                problems.append(f"type of '{name}' changed")
    return problems


def check(old_versions, new, transitive=False):
    olds = old_versions if transitive else old_versions[-1:]
    backward = [p for o in olds for p in can_read(new, o)]
    forward = [p for o in olds for p in can_read(o, new)]
    return backward, forward


def word(problems):
    return "yes" if not problems else "NO: " + problems[0]


v1 = {"id": ("int", NO_DEFAULT), "total": ("int", NO_DEFAULT),
      "note": ("string", "")}
changes = {
    "add 'coupon' with default": {**v1, "coupon": ("string", "")},
    "add 'coupon', no default":
        {**v1, "coupon": ("string", NO_DEFAULT)},
    "remove 'total' (required)":
        {k: v for k, v in v1.items() if k != "total"},
    "remove 'note' (has default)":
        {k: v for k, v in v1.items() if k != "note"},
    "rename 'total' to 'sum'":
        {"id": v1["id"], "sum": v1["total"], "note": v1["note"]},
    "widen 'total' int to long":
        {**v1, "total": ("long", NO_DEFAULT)},
}
for title, new in changes.items():
    backward, forward = check([v1], new)
    print(title)
    print(f"  new code reads old data: {word(backward)}")
    print(f"  old code reads new data: {word(forward)}")

print("\nthree versions")
a = {"id": ("int", NO_DEFAULT), "currency": ("string", "EUR")}
b = {"id": ("int", NO_DEFAULT)}
c = {"id": ("int", NO_DEFAULT), "currency": ("int", 978)}
for name, transitive in [("latest only", False), ("all", True)]:
    backward, _ = check([a, b], c, transitive)
    print(f"  compare with {name}: {word(backward)}")
```

```text
add 'coupon' with default
  new code reads old data: yes
  old code reads new data: yes
add 'coupon', no default
  new code reads old data: NO: no value for 'coupon'
  old code reads new data: yes
remove 'total' (required)
  new code reads old data: yes
  old code reads new data: NO: no value for 'total'
remove 'note' (has default)
  new code reads old data: yes
  old code reads new data: yes
rename 'total' to 'sum'
  new code reads old data: NO: no value for 'sum'
  old code reads new data: NO: no value for 'total'
widen 'total' int to long
  new code reads old data: yes
  old code reads new data: NO: type of 'total' changed

three versions
  compare with latest only: yes
  compare with all: NO: type of 'currency' changed
```

The last case shows why transitive checking exists. Version `c` reads version `b` well. It cannot read records written with version `a`, which may still be in the log.

## Worked example

**Task.** An order service publishes events. A warehouse service and an email service consume them. The team wants to add partial cancellation.

**Order needed.** Per order. Key: order ID. Topic with a partition count chosen for growth.

**Producer.** `acks=all`, `enable.idempotence=true` (stated, because one service is in Python). Each event has `event_id`, `order_id`, and `version`, assigned by the order database.

**Warehouse.** Its effect is in its own database. It keeps the last version applied per order, and applies an event only if the version is the next one. A gap is held, and alerted after 5 minutes (an example figure). The version and the stock change are written in one transaction.

**Email.** Its effect is outside. It records `event_id` before and after calling the provider, sends the ID as an idempotency key if the provider takes one, and accepts a rare duplicate. Order matters little: a late "shipped" email after "cancelled" is avoided by checking the order's current status before sending.

**Speed.** The warehouse needs 40 ms per event and receives 200 per second at peak (examples). That is 8 seconds of work per second, so at least 8 lanes. Twelve partitions with one thread each gives room. Lanes inside a consumer would also work, at the price of the commit bookkeeping.

**Format change.** Add `cancelled_items` with an empty list as default. Old consumers ignore it, and here that is **dangerous**: an old warehouse would treat a partial cancellation as nothing, or as a full one. The change is compatible in shape and not in meaning. So upgrade the warehouse first, then let the order service use the field.

## Trade-offs

| Choice | You gain | You pay with |
|---|---|---|
| One partition | Total order | No parallelism |
| Lanes in a consumer | Speed with per-key order | Commit and rebalance logic |
| Version checks | Any arrival order is safe | A version per entity |
| Kafka transactions | Atomic results and offsets | Latency, Kafka only |
| Schema registry | Bad shapes refused early | A service to run |

**When you need none of this.** If handlers are commutative (adding to a set, recording a reading with its own timestamp), order does not matter. If messages are only hints ("something changed, go and fetch"), lateness and duplicates are harmless. If one team deploys producer and consumer together and no data is kept, a registry is more ceremony than help. Prefer a design that does not depend on order over one that defends it everywhere.

## In real systems

**Stripe** sends events to your web server and states that it [does not guarantee their order](https://docs.stripe.com/webhooks), may send the same event more than once, and retries for up to three days. It advises recording processed event IDs, and fetching missing objects from its API.

**Shopify** likewise [does not guarantee order, even within one topic](https://shopify.dev/docs/apps/build/webhooks): an update can arrive before the create. It suggests ordering by the timestamps it sends, ignoring duplicates, and running a **reconciliation** job, because delivery is not guaranteed either.

**Amazon SQS FIFO** removes a repeated send with the same deduplication ID [within a 5-minute interval](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/FIFO-queues-exactly-once-processing.html). A producer that retries after six minutes creates a second message.

## Common mistakes

**Assuming a FIFO broker means FIFO processing.** Parallel consumers finish in any order.

**Committing the highest finished offset.** An unfinished earlier record is silently skipped.

**Trusting timestamps from several machines for order.** [Clocks disagree](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md). Use a version from the owner of the data.

**Believing "exactly once" covers the email.** It covers Kafka records and offsets.

**Renaming a field in one release.** Both directions break.

**Reusing a removed Protobuf field number.** Old data is decoded as the new field.

## Exercises

### 1. Find the break

A producer has no key. A consumer group of 4 reads 4 partitions, one record at a time. A customer's "create" and "cancel" still swap. Why, and what is the smallest change?

<details><summary>Solution</summary>

Without a key, the two records may go to different partitions, read by different consumers at different speeds. Send with the order ID as the key. Both then go to one partition. Also check the producer: with librdkafka defaults, retries can reorder, so switch idempotence on.

</details>

### 2. Change the lanes

In `parallel.py`, what happens with two workers and the lane `lambda r: "ABC".index(r[1]) % 2`? Predict the finishing order.

<details><summary>Solution</summary>

A and C share worker 0, and B has worker 1. Worker 0 runs `A:create` (ends at 9), `A:cancel` (10), `C:create` (13), `C:pay` (14). Worker 1 finishes `B:create` at 2 and `B:pay` at 4. The order is `B:create B:pay A:create A:cancel C:create C:pay`. Per-key order holds, but C waits behind A's slow record although it is unrelated. More lanes reduce this.

</details>

### 3. A gap that never fills

In `resequence.py`, what should the service do when `stuck` reports order 8? Give two options and a risk of each.

<details><summary>Solution</summary>

Fetch the current state of order 8 from its owner, store its version as the new position and drop held events up to it. The risk: effects that belonged to the skipped steps, such as an email, never happen. Or park the order and alert a person, who finds the lost message. The risk: the order stays blocked until someone acts. Skipping silently is the one option to avoid.

</details>

### 4. Plan a change

A field `price` (integer, euros) must become `price_cents`. The topic keeps 30 days. Three consumers belong to other teams. Write the steps.

<details><summary>Solution</summary>

Add `price_cents` with a default meaning "absent" and keep writing `price`. Producers fill both. Ask each team to read `price_cents` and fall back to `price * 100`. Wait until all three have released. Then wait until every record without `price_cents` has passed the 30-day retention, or keep the fallback. Only then stop writing `price`. If the registry checks only the latest version, also verify the final schema against the oldest one still in the log.

</details>

## Check your understanding

```quiz
? A consumer hands records of one partition to 10 threads and commits the highest offset that has finished. What can happen after a crash?
- Some records are processed twice, but none can ever be lost :: The commit can pass unfinished records, so some are lost.
+ Earlier unfinished ones are lost :: Yes. The commit claimed they were done.
- Nothing at all, because Kafka tracks each single record :: A consumer group stores only one offset per partition.
- The partition is read from the start :: A committed offset exists, so reading resumes there.
@ commits

? A Python producer uses librdkafka defaults with a key. Two events of one order are sometimes stored in the wrong order. What is the likely cause?
% Debugging
- Kafka keys never preserve the order of records :: One key goes to one partition, which keeps its order.
+ Retries with requests in flight :: Yes. Idempotence is off and many requests may be in flight.
- The consumer reads with read_committed isolation :: That filters records and never reorders them.
- The partition is compacted :: Compaction removes records and never reorders them.
@ producer

? Which duplicate does the idempotent producer remove?
+ The library's own retry :: Yes. The broker sees a sequence number it already has.
- An order that the user submits twice in a row :: Those are two sends with two sequence numbers.
- A resend by the application after a restart :: A new session has a new producer identity.
- The same event published by two services :: Each producer is numbered separately.
@ idempotence

? A read_committed consumer stops receiving new records, although producers are writing ordinary, non-transactional ones. What should you suspect?
% Scenario
- The topic has lost one of its replicas :: That would affect producers with acks=all, and is not tied to isolation.
+ A transaction still open :: Yes. The last stable offset does not pass it.
- The records were aborted :: Records outside a transaction cannot be aborted.
- The group has too many consumers :: Idle members would not stop the active ones.
@ transactions

? A service reads a topic, updates its own SQL database and must not apply a record twice. What is the sound design?
% Design challenge
- Wrap the whole thing in Kafka transactions :: They do not include rows in your database.
- Commit the offset before the update :: A crash then loses the update.
+ Keep the offset in that database :: Yes. Effect and position change together.
- Set isolation.level to read_committed :: This controls what is read, not what you write twice.
@ offsets

? Under backward compatibility, what do you upgrade first?
+ Consumers :: Yes. New consumers can read old data, so they can go first.
- Producers :: Old consumers are not promised to read the new form.
- The registry :: It stores schemas and reads no messages.
- Nothing matters if fields have types :: Types do not say which side can read the other's data.
@ compatibility

? A new required field with no default is added to an Avro schema. Which statement is true?
- New consumers can read all old records :: Old records have no value for the field and there is no default.
+ Old readers still work :: Yes. They ignore the extra field.
- It is fully compatible :: The backward direction fails.
- Nobody can read anything :: Readers ignore fields they do not know.
@ compatibility

? A Protobuf field number 4 was deleted. Later someone adds a new field with number 4. What happens to old records?
- The parser rejects them with a clear error :: Numbers carry no history, so the parser cannot know.
+ It may be misread :: Yes. That is why the number should be reserved.
- Old records are upgraded automatically :: Stored bytes are never rewritten.
- Only the field name matters on the wire :: The wire carries numbers, not names.
@ protobuf

? Explain why an SQS FIFO queue, or a Kafka partition, can keep order and still let one bad message cause an outage for a customer.
% Short answer
= Order per group or partition means later messages wait for earlier ones. A message that always fails holds back every later message of that group (in SQS) or partition (in Kafka, if you do not skip it). You must choose between stopping and skipping, with a plan for the skipped message.
! What must happen before the next message of the same key?
@ ordering
```

## Summary

- Ask for **per-key order**, not total order. The key names what must be sequential.
- Order breaks at producers, retries, partition changes, parallel work and redelivery. **Version numbers** make a consumer immune.
- Parallel processing needs **lanes per key** and a commit at the **lowest unfinished offset**.
- The **idempotent producer** removes the library's own retries only.
- **Kafka transactions** join results and offsets, inside Kafka only. Outside, store the position with the effect or use an idempotency key.
- **Backward** compatibility means consumers first, **forward** means producers first. Meaning changes pass every checker.

All of this assumed that handling eventually succeeds. What if a record fails every time, a dependency is down for an hour, or messages arrive faster than you can handle them? [Retries, dead letters and backpressure](https://sanoy24.github.io/system-design-academy-site/failure-handling/index.md) takes that up.

## Mastery checklist

```checklist
I can name the key that gives the order a business rule needs
I can list the places where order can break between producer and database
I can process a partition in parallel and say which offset is safe to commit
I can set producer and consumer for at-most-once or at-least-once, per client
I can say what a Kafka transaction covers and what read_committed delays
I can tell whether a schema change is backward or forward compatible
I can rename a field safely while old records are still readable
I can spot a change of meaning that no compatibility check will catch
```
