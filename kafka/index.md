# Event Streaming and Apache Kafka

> Topics, partitions, offsets, keys and consumer groups. Choose acks and replication, commit offsets at the right time, and read consumer lag.

Source: https://sanoy24.github.io/system-design-academy-site/kafka/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Reading removes nothing. Kafka is a log, and each reader keeps its own place in it, so a new one can start from the beginning.

A shop takes orders for a month. The order service puts one message per order on a queue, and the warehouse takes it from there. Then the company decides to add a fraud check, and the fraud team asks a fair question: can we train it on last month's orders?

With a queue the answer is no. Each message was delivered, acknowledged and deleted, which is what [a queue](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md) is for. The order database may hold the data, but not the sequence of things that happened.

Now picture a different broker. It writes each order to the end of a file and keeps it for weeks, whether anyone has read it or not. Each reader remembers how far it has got. The fraud check starts at the beginning, the warehouse continues from a minute ago, and neither disturbs the other. That is **event streaming**, and Apache Kafka is the best known system built for it.

The idea is simple. Its consequences are not.

## What you will learn

By the end of this chapter you should be able to:

- Explain topics, partitions, offsets and keys, and predict where a record goes.
- Choose `acks`, `min.insync.replicas` and a replication factor.
- Explain consumer groups, rebalances and the limit on parallelism.
- Decide when to commit, read consumer lag and replay data.
- Choose retention or compaction, and a partition count.

You should already know [message queues](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md), [partitioning](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md) and replicated logs from [consensus and Raft](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md).

## A bank statement, not an in-tray

An office **in-tray** holds letters to answer. You take one, deal with it and throw it away. An empty tray means the work is done. That is a queue.

A **bank statement** is different. Each payment is a new numbered line, and lines are never edited. You and your accountant read the same statement, each with your own bookmark: "checked up to line 214". Reading removes nothing, and to check again you move the bookmark back.

Kafka is the statement. The lines are **records**, the line numbers are **offsets**, and the bookmarks are **committed offsets**.

It breaks in two places. Kafka does tear out old lines, by rules you set. And a busy topic is several lists with no common order.

## Events, topics and partitions

An **event** records that something happened: order 1041 was placed, a card was declined. Kafka's documentation says an event is [also called a record or a message](https://kafka.apache.org/44/getting-started/introduction/), and has a key, a value, a timestamp and optional headers.

A queue message is usually a request for work. An event is a fact, and its writer need not know who reads it ([event-driven architecture](https://sanoy24.github.io/system-design-academy-site/event-driven/index.md) builds on this). The **event stream** is the growing sequence of such facts.

- A **producer** writes records. A **consumer** reads them. A **broker** is a Kafka server, and a **cluster** is a set of brokers.
- A **topic** is a named stream, such as `orders`.
- A topic is divided into **partitions**. Each partition is an **append-only log**: new records go at the end, and existing ones are never changed.
- An **offset** is a record's position number inside its partition. The first is 0.

```mermaid
flowchart LR
  P[Producer] -->|key ann| P2[Partition 2]
  P -->|key bob| P0[Partition 0]
  P2 --> G[Billing group]
  P0 --> G
```

1. The producer chooses a partition, here from the key.
2. The broker appends the record there with the next offset.
3. Consumers **pull** records from an offset onward, so a slow one falls behind instead of being flooded. Nothing is removed.

Order holds **inside one partition only**. Kafka's design describes a topic as [a set of totally ordered partitions](https://kafka.apache.org/44/design/design/). Between partitions there is no order. Offset 5 in partition 0 and offset 5 in partition 2 say nothing about which happened first. [Ordering and delivery in practice](https://sanoy24.github.io/system-design-academy-site/ordering-delivery/index.md) takes this further.

To avoid asking in a tight loop, a fetch request can [wait at the broker until data arrives](https://kafka.apache.org/44/design/design/) (long polling).

### How a key picks a partition

The **key** is the part of a record that says which records belong together: a customer ID, an order ID, a sensor number. The producer hashes the key and takes the remainder by the number of partitions:

```text
partition = hash(key) mod partitions
```

The same key gives the same partition, so all of Ann's records stay in order. This is [hash partitioning](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md), done by the client.

Two details surprise people.

**The hash depends on the client library.** The Java producer uses [a hash called murmur2](https://github.com/apache/kafka/blob/4.4.0/clients/src/main/java/org/apache/kafka/clients/producer/internals/BuiltInPartitioner.java). The C library **librdkafka**, [used by Confluent's Python, Go and .NET clients](https://github.com/confluentinc/librdkafka/blob/v2.16.0/README.md), defaults to [`consistent_random`, a CRC32 hash](https://github.com/confluentinc/librdkafka/blob/v2.16.0/CONFIGURATION.md). So a Java and a Python service writing key `ann` can choose different partitions, and lose her order. The setting `partitioner=murmur2_random` makes librdkafka agree with Java. The table further down shows it.

**Records without a key do not take turns.** The Java producer [sticks to one partition until at least `batch.size` bytes have gone there](https://kafka.apache.org/44/configuration/producer-configs/), then switches. This is **sticky partitioning**, which makes larger batches than round robin. librdkafka [also sticks, for a short time](https://github.com/confluentinc/librdkafka/blob/v2.16.0/CONFIGURATION.md) (`sticky.partitioning.linger.ms`, 10 ms by default).

### Adding partitions moves keys

`hash(key) mod 3` and `hash(key) mod 4` are different numbers for most keys. When you add partitions, Kafka [does not move existing records](https://kafka.apache.org/44/operations/basic-kafka-operations/). Old records of a key stay where they are, and new ones may go elsewhere. Two consumers can then handle the old and new records of one customer at the same time, in either order.

Kafka does not support reducing the number of partitions, so choose with care.

## What happens on disk

Kafka keeps every record on disk, yet handles high volumes. Here is why.

**Sequential access.** A partition is stored as a directory of files called **segments**. Writes [always go to the last file, which is rolled over to a new one](https://kafka.apache.org/44/implementation/log/) at a set size. That one is the **active segment**. The others are **closed**. A segment is closed at [1 GiB or after 7 days](https://kafka.apache.org/44/configuration/topic-configs/) by default (`segment.bytes`, `segment.ms`).

Disks do this best. Kafka's design document gives an example with hard drives: [linear writes of about 600 MB/s against random writes of about 100 kB/s](https://kafka.apache.org/44/design/design/). To find offset 5,000,000, the broker picks the right segment and searches a small index. It does not scan the log.

**Batching.** The producer collects records for the same partition and sends them together. One network request and one disk write then carry many records. The setting `linger.ms` is how long the producer waits for company: [5 ms by default in the Java producer](https://kafka.apache.org/44/configuration/producer-configs/), and [5 ms in librdkafka](https://github.com/confluentinc/librdkafka/blob/v2.16.0/CONFIGURATION.md). A batch can be compressed as a whole, and [it stays compressed on the broker's disk and on the way to the consumer](https://kafka.apache.org/44/design/design/).

**The page cache.** The broker writes into the operating system's **page cache**, the memory that holds file data, and lets the operating system write it to disk later.

**Zero copy.** Files have the network format, so on Linux the broker can ask the kernel to [send bytes from the page cache straight to the network](https://kafka.apache.org/44/design/design/) (`sendfile`). Consumers that are nearly caught up are served from memory. With TLS encryption switched on, this shortcut [is not used](https://kafka.apache.org/44/design/design/).

The price: a record the broker has "written" may exist only in memory for a while. Forcing it to disk is called **flushing** (`fsync`), and Kafka by default does not force a flush per record. It [recommends replication for durability](https://kafka.apache.org/44/configuration/topic-configs/) instead.

## Copies: replicas, ISR and acks

"Stored" [means little](https://sanoy24.github.io/system-design-academy-site/async-communication/index.md) until a second disk has the record.

The **replication factor** is the number of copies of each partition, each on a different broker. One copy is the **leader** and takes all writes. The others are **followers**, which [fetch from the leader like consumers do](https://kafka.apache.org/44/design/design/) and append to their own logs. This is [leader-based replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md).

The **in-sync replicas**, or **ISR**, are the leader and the followers that are keeping up. A follower that [has not caught up with the leader for 30 seconds](https://kafka.apache.org/44/configuration/broker-configs/) (`replica.lag.time.max.ms`) is removed, and so is a broker that stops sending heartbeats to the **controller**. The controller is the part of the cluster that keeps track of brokers and chooses leaders. In Kafka 4 the cluster's metadata is held by Kafka's own [KRaft controllers](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md), and [ZooKeeper is gone](https://kafka.apache.org/44/getting-started/upgrade/).

A record is **committed** when [all replicas in the ISR have it](https://kafka.apache.org/44/design/design/). Consumers only ever receive committed records. With the current replication rules, which are [on by default in clusters created with 4.1 or later](https://kafka.apache.org/44/operations/eligible-leader-replicas/), the ISR must also have at least `min.insync.replicas` members, a setting explained below. (This is not the "committed offset" of a consumer, which comes later.)

The producer setting **`acks`** says how long to wait before calling a send successful:

| `acks` | The producer waits for | A leader crash just after |
|---|---|---|
| `0` | Nothing | Can lose the record, even unnoticed |
| `1` | The leader's own log | Loses it if no follower fetched it yet |
| `all` | Every replica now in the ISR | Keeps it, while one of them survives |

`all` is the [default of the Java producer](https://kafka.apache.org/44/configuration/producer-configs/) and [of librdkafka](https://github.com/confluentinc/librdkafka/blob/v2.16.0/CONFIGURATION.md). If two followers have dropped out, the ISR is just the leader, and `all` means one copy.

**`min.insync.replicas`** closes that gap. It is the smallest ISR with which the broker [accepts an `acks=all` write](https://kafka.apache.org/44/configuration/broker-configs/). Below it, the producer gets an error. The default is **1**, which adds no protection.

The usual choice for data that matters is replication factor 3, `min.insync.replicas=2` and `acks=all`. It tolerates one broker failure with writes still working. With two brokers gone, writes are refused instead of being accepted with one copy. That is a choice of safety over availability, as in [CAP](https://sanoy24.github.io/system-design-academy-site/cap-pacelc/index.md). Setting `min.insync.replicas=3` with three replicas would stop all writes whenever any one broker restarts.

Suppose two of three replicas have fallen behind, and then the leader stops. With a minimum of 1, the producer was told "success" and believes a payment is safe, on a single disk that has just stopped. With a minimum of 2, it got an error and can retry or report it.

The three settings only work together:

- `min.insync.replicas` does not make the broker refuse a producer with `acks=1`. That producer hears "success" from the leader alone, even when the ISR is too small. Under the current rules, consumers then [cannot read the record until the ISR has grown back](https://kafka.apache.org/44/operations/eligible-leader-replicas/).
- A minimum larger than the replication factor is silently reduced. Kafka 4.4 [uses the smaller of the two](https://github.com/apache/kafka/blob/4.4.0/core/src/main/scala/kafka/cluster/Partition.scala). On the one-broker container of this chapter, a topic with `min.insync.replicas=2` and one replica accepted `acks=all` writes without complaint. A replication factor of 1 gives you one copy, whatever else you set.

### When the leader dies

The controller [chooses a new leader from the ISR](https://kafka.apache.org/44/design/design/). If the ISR is empty, it looks at the **eligible leader replicas** (ELR). These have left the ISR, but [are still known to hold every committed record](https://kafka.apache.org/44/operations/eligible-leader-replicas/). That is safe because nothing is committed while the ISR is below the minimum. If no such replica is running either, the partition is **offline** until one returns, or [the last known leader does](https://kafka.apache.org/44/operations/eligible-leader-replicas/). The alternative, `unclean.leader.election.enable`, lets any out-of-date replica lead. It restores service and loses records. [It is `false` by default](https://kafka.apache.org/44/configuration/broker-configs/).

Kafka's guarantee is narrow: a committed message will not be lost ["as long as there is at least one in sync replica alive"](https://kafka.apache.org/44/design/design/). Because brokers do not flush each record, three replicas that lose power at the same moment can lose recent records. Put replicas in separate zones.

One more problem hides in the send itself. A producer that hears nothing resends, and the first attempt may have succeeded. The **idempotent producer** numbers its records so the broker [drops the repeats](https://kafka.apache.org/44/design/design/). It is [on by default in the Java producer](https://kafka.apache.org/44/configuration/producer-configs/) and [**off** by default in librdkafka](https://github.com/confluentinc/librdkafka/blob/v2.16.0/CONFIGURATION.md) (`enable.idempotence`). It does not cover your program sending an order twice, which needs [idempotent consumers](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md).

## Consumer groups

A **consumer group** is a set of consumers that share one name (`group.id`) and divide the work. Kafka gives [each partition to exactly one consumer in the group](https://kafka.apache.org/44/design/design/) at any time.

```mermaid
flowchart TB
  T[Topic with 3 partitions] --> A[Billing group: 2 consumers]
  T --> B[Email group: 1 consumer]
```

1. Inside billing, one consumer gets two partitions and the other one, like [competing consumers](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md).
2. Email reads the same partitions with its own offsets, like publish and subscribe.
3. With three billing consumers, each has one partition.
4. A fourth would be **idle** until another fails.

So **the partition count is the limit of a group's parallelism**. One consumer process can use threads internally, but then your code must keep the order per key and commit offsets safely itself.

One broker in the cluster, the **group coordinator**, tracks each group's members and offsets.

### Rebalancing

A **rebalance** moves partitions between members, when one joins, leaves or is declared dead, or partitions are added. A partition with no owner is not processed.

The older and still [default protocol of the Java consumer is `classic`](https://kafka.apache.org/44/configuration/consumer-configs/), and librdkafka's is too. In it, the clients themselves compute the assignment, using an **assignor**, a strategy such as:

- **Eager** assignors, such as `range`: every consumer [gives up all its partitions](https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/consumer/ConsumerPartitionAssignor.RebalanceProtocol.html), then receives a new set. The whole group pauses.
- **Cooperative** assignors, such as `cooperative-sticky`: consumers keep what they own and give up only the partitions that must move.

The Java default list is [`range` first, then `CooperativeStickyAssignor`](https://kafka.apache.org/44/configuration/consumer-configs/), so it behaves eagerly until you change it. librdkafka's default is [`range,roundrobin`](https://github.com/confluentinc/librdkafka/blob/v2.16.0/CONFIGURATION.md), both eager.

Kafka 4.0 made a new **consumer protocol** (KIP-848) generally available. The broker computes the assignment, and members change one step at a time, [without a global synchronization barrier](https://kafka.apache.org/44/operations/consumer-rebalance-protocol/). It is chosen per client with `group.protocol=consumer`. The documentation plans it as [the Java default in 5.0](https://kafka.apache.org/44/operations/consumer-rebalance-protocol/).

### Three ways to be declared dead

| Setting | What it detects | Default |
|---|---|---|
| `session.timeout.ms` | The process or network died: no heartbeats | 45 s |
| `heartbeat.interval.ms` | Not a detector: how often to send | 3 s |
| `max.poll.interval.ms` | Alive, but no longer calling `poll` to fetch | 5 min |

These are [Java's defaults](https://kafka.apache.org/44/configuration/consumer-configs/). librdkafka [also uses 45 s and 5 minutes](https://github.com/confluentinc/librdkafka/blob/v2.16.0/CONFIGURATION.md). Under the new protocol, the client may not set the first two. The broker sets them: [`group.consumer.session.timeout.ms` is 45 s and `group.consumer.heartbeat.interval.ms` is 5 s](https://kafka.apache.org/44/configuration/broker-configs/).

The third causes most trouble. One record in a batch calls a slow service. Heartbeats continue, but `poll` is not called for 5 minutes. The group moves the partitions to another consumer, which gets the same records and is just as slow, and lag grows. Fix it by taking fewer records at once (`max.poll.records`, [500 by default](https://kafka.apache.org/44/configuration/consumer-configs/) in Java), making the work faster, or raising the interval.

A removed consumer may still be working, so two processes handle the same records, [as with expired locks](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md).

A restart during a deployment also causes a rebalance. **Static membership** (`group.instance.id`) gives each instance a fixed identity, so a consumer that returns within the session timeout [causes no rebalance](https://kafka.apache.org/44/design/design/).

### Share groups, briefly

A **share group** gives queue behaviour on a Kafka topic. Its members [may share a partition and may outnumber the partitions](https://kafka.apache.org/44/design/design/). A fetched record is locked for 30 seconds by default, is acknowledged on its own, and delivery attempts are counted ([5 by default](https://kafka.apache.org/44/configuration/broker-configs/)). Share groups [became ready for production in Kafka 4.2](https://kafka.apache.org/blog/2026/02/17/apache-kafka-4.2.0-release-announcement/). They give up per-partition order, and your client library must support them.

## Offsets: where each group has got to

A queue's broker tracks every message's state. Kafka keeps much less: [one number per group and partition](https://kafka.apache.org/44/design/design/). So the group keeps the position, which answers the question from the [message queue lab](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md).

The **committed offset** is the position a group has saved. It is the offset of the **next** record to read. If records 0 to 3 are done, you commit 4. Commits are stored in [an internal compacted topic, `__consumer_offsets`](https://kafka.apache.org/44/implementation/distribution/).

A running consumer also keeps its next offset in memory. After a restart or a takeover, only the committed one is left.

If there is **no** committed offset (a new group), or the offset no longer exists, [`auto.offset.reset` decides](https://kafka.apache.org/44/configuration/consumer-configs/). Its default, `latest`, skips everything already in the log. `earliest` reads from the oldest record. It has no effect on a group that has a valid commit. Changing it on an old group replays nothing.

Committed offsets also expire. After a group has been empty for [7 days (`offsets.retention.minutes`)](https://kafka.apache.org/44/configuration/broker-configs/), its offsets are discarded. A monthly batch job can wake up as a "new" group, and with `latest` it silently skips the month.

### Commit before or after the work

A crash can happen between doing the work and saving the offset. The order of the two decides what you risk.

| Order | Crash in between | Name |
|---|---|---|
| Commit, then work | The record is never done | At most once |
| Work, then commit | The record is done again | At least once |

[Delivery guarantees](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md) explains these names. The practical rule is to commit after the work and make the work safe to repeat.

Now the trap. Committing is often automatic: [`enable.auto.commit` is `true` by default](https://kafka.apache.org/44/configuration/consumer-configs/), every 5 seconds. What that means depends on the library.

- The **Java consumer** commits during later calls such as `poll`. A loop that finishes every record before the next `poll` gets [at-least-once](https://kafka.apache.org/44/javadoc/org/apache/kafka/clients/consumer/KafkaConsumer.html). Hand records to another thread and poll again, and you can lose them.
- **librdkafka** marks a record's offset as ready to commit [when it hands the record to your program](https://github.com/confluentinc/librdkafka/blob/v2.16.0/INTRODUCTION.md), and commits from a background thread. A crash during the work can then **lose** the record.

The fix in librdkafka is to set `enable.auto.offset.store` to `false` and call `store_offsets` after the work. The background commit still runs, but only over finished records. The experiment below shows both.

### Lag

**Consumer lag** is how far a group is behind:

```text
lag = log end offset - committed offset      (per partition)
```

Lag of zero means caught up. A steady small lag is normal. A lag that **keeps growing** means records arrive faster than the group handles them, and the oldest unread records move towards deletion. Look at lag per partition: one partition far behind usually means a hot key or one stuck consumer, while all of them growing means too little capacity.

Lag in records is not lag in time. [Cloudflare alerts on lag measured as a time difference](https://blog.cloudflare.com/using-apache-kafka-to-process-1-trillion-messages/).

A backlog drains only with spare capacity, [as with queues](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md). If lag is 90,000 records, the group handles 500 per second and 350 still arrive each second, it needs 90,000 / 150 = **600 seconds**.

### Replay

Because reading removes nothing, a group can go back: after a bug fix, to fill a new database, or to start a new service on old data. With the group stopped, you [reset its offsets](https://kafka.apache.org/44/operations/basic-kafka-operations/) to the earliest, to a time or to a number.

Replay repeats your code's side effects. Replaying the orders topic through the email service sends every customer last month's emails. Replay into a new group when you can, and make the handlers [idempotent](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md).

Reading old records with new code needs **schema evolution**, covered in [ordering and delivery](https://sanoy24.github.io/system-design-academy-site/ordering-delivery/index.md).

## When data goes away

Each topic has a **cleanup policy**, `delete` or `compact` (or both).

### Retention by time and size

With `delete`, records are kept for [`retention.ms`, 7 days by default](https://kafka.apache.org/44/configuration/topic-configs/), and optionally up to `retention.bytes` per partition, which is unlimited by default. The broker-wide setting is [`log.retention.hours`, 168](https://kafka.apache.org/44/configuration/broker-configs/). Retention does **not** care whether anyone has read the data.

Deletion works on [whole segments](https://kafka.apache.org/44/implementation/log/). For time retention, a segment's **newest** record decides its age. So:

- A record can live well past 7 days, because younger records share its segment.
- A segment can only be deleted once closed. A quiet topic is rolled by age (`segment.ms`, or when retention itself [triggers a roll](https://kafka.apache.org/44/configuration/topic-configs/)).
- The broker checks [every 5 minutes](https://kafka.apache.org/44/configuration/broker-configs/), so nothing is deleted at an exact time.
- `retention.bytes` is **per partition**. 10 GB on 30 partitions allows 300 GB, before replication.

So retention is not an exact privacy deadline. A consumer that is behind by more than the retention loses records, and `auto.offset.reset` then decides where it jumps to.

### Compaction and tombstones

Some topics hold the **current state** of things: the latest address of each user. **Log compaction**, instead of deleting by age, [keeps at least the last known value for each key](https://kafka.apache.org/44/design/design/) in each partition. A background **cleaner** recopies closed segments and drops records that a later record with the same key has replaced.

To delete a key, send it with a null value. This record is a **tombstone**. It removes earlier values, and is itself [kept for `delete.retention.ms`, 24 hours by default](https://kafka.apache.org/44/design/design/).

What compaction does **not** promise:

- It does not leave exactly one record per key at any moment. The newest part of the log, including the whole active segment, has not been compacted yet.
- It runs when enough of the log is dirty, by default [half](https://kafka.apache.org/44/configuration/topic-configs/) (`min.cleanable.dirty.ratio`).
- Offsets never change and order is kept. Gaps appear where records were removed.
- A consumer that takes longer than `delete.retention.ms` to read from the start can [miss a tombstone](https://kafka.apache.org/44/design/design/), and keep a user who was deleted.

Records need keys for this. On a real broker, `u1=a, u2=b, u1=c, u3=d, u2=null`, then `u1=e` in a new segment, leaves `u1` twice and the tombstone in place.

## Watch it work

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/kafka/*

The simulation is simplified: classic protocol with the eager `range` assignor, its own key hash, 3 keyless records per partition in turn, a commit every 5 s and before a rebalance, a crash noticed after 4 s (45 s in Kafka), and retention of 7 days or a fast 20 s.

Predict each result before you try it. Press **Reset** between items, and compare what you see with your prediction. Use **Step**, not Play, when you want to follow one exact story.

1. In **Keys**, press **Send 6**. How many records does each partition get, what is the lag after the commit, and do the records disappear?
2. Then press **Add a partition** and send again. Which keys move, and what happens to the old records?
3. Choose one hot key, press **Start stream** and watch for 20 seconds. Which partition's lag climbs?
4. In **Group**, choose 4 consumers. What does C4 do?
5. With 2 consumers, press **Send 6** twice. **Crash C1** when it shows 2 done. How many records are processed twice? Now repeat with "After each record".
6. In **Replay**, press **Send 6**, then **Start Analytics**. With `latest`, what does it see? Press **Read again**.
7. Choose `earliest`. Press **Send 6**, **Start Analytics**, **Stop A1**, **Send 6**. Set retention to 20 s and wait until all records are removed. **Send 6**, then **Start A1**. What does it read? What would `latest` do?

## Build it

### A partitioned log in plain Python

Save this as `minilog.py`. It has segmented partitions, keys, group offsets, replay and retention. It needs no broker.

```python
import zlib

SEGMENT = 3  # records in one segment (tiny, to see it)


class Partition:
    def __init__(self):
        self.segments = [[]]  # the last one is the active segment
        self.end = 0          # offset of the next record

    def append(self, day, key, value):
        if len(self.segments[-1]) == SEGMENT:
            self.segments.append([])  # "roll" to a new segment
        self.segments[-1].append((self.end, day, key, value))
        self.end += 1

    def records(self, start=0):
        return [r for s in self.segments for r in s if r[0] >= start]

    def first(self):
        return next((r[0] for r in self.records()), self.end)

    def expire(self, today, keep_days):
        # whole closed segments only, judged by their newest record
        while (len(self.segments) > 1
               and today - self.segments[0][-1][1] > keep_days):
            self.segments.pop(0)


class Log:
    def __init__(self, partitions):
        self.parts = [Partition() for _ in range(partitions)]
        self.offsets = {}  # (group, partition) -> next offset

    def send(self, day, key, value):
        p = zlib.crc32(key.encode()) % len(self.parts)
        self.parts[p].append(day, key, value)
        return p

    def poll(self, group, p, limit=100):
        part = self.parts[p]
        at = self.offsets.get((group, p), part.first())
        return part.records(max(at, part.first()))[:limit]

    def commit(self, group, p, next_offset):
        self.offsets[group, p] = next_offset

    def lag(self, group):
        return [q.end - self.offsets.get((group, p), q.first())
                for p, q in enumerate(self.parts)]


log = Log(3)
orders = ["ann", "bob", "cat", "ann", "dan", "ann", "eve", "ann"]
for day, who in enumerate(orders, start=1):
    p = log.send(day, who, f"order {day}")
    print(f"day {day}: {who:3} -> partition {p}")

for p in range(3):  # billing handles everything and commits
    got = log.poll("billing", p)
    if got:
        log.commit("billing", p, got[-1][0] + 1)
print("billing lag:", log.lag("billing"))

print("\nemail crashes after handling, before committing")
p = 2
first = log.poll("email", p, limit=2)
print("  handled:", [r[3] for r in first])
again = log.poll("email", p, limit=2)  # a new process
print("  after restart:", [r[3] for r in again])

print("\nanalytics joins late and reads from the start")
for p in range(3):
    print(f"  p{p}:", [r[0] for r in log.poll("analytics", p)])

for part in log.parts:
    part.expire(today=14, keep_days=7)
print("\nafter retention (day 14, keep 7 days)")
for i, part in enumerate(log.parts):
    days = [r[1] for r in part.records()]
    print(f"  p{i}: first offset {part.first()}, "
          f"end {part.end}, days {days}")
```

```text
day 1: ann -> partition 0
day 2: bob -> partition 2
day 3: cat -> partition 1
day 4: ann -> partition 0
day 5: dan -> partition 2
day 6: ann -> partition 0
day 7: eve -> partition 0
day 8: ann -> partition 0
billing lag: [0, 0, 0]

email crashes after handling, before committing
  handled: ['order 2', 'order 5']
  after restart: ['order 2', 'order 5']

analytics joins late and reads from the start
  p0: [0, 1, 2, 3, 4]
  p1: [0]
  p2: [0, 1]

after retention (day 14, keep 7 days)
  p0: first offset 3, end 5, days [7, 8]
  p1: first offset 0, end 1, days [3]
  p2: first offset 0, end 2, days [2, 5]
```

Partition 0 got five of eight records, because `ann` is popular. The email group saw two orders twice. Analytics read everything billing had committed. And partitions 1 and 2 still hold records older than 7 days, because their only segment is active. Partition 0 lost a closed segment, so it now starts at offset 3.

### The same things on a real broker

Start a single Kafka broker. It takes a few seconds to be ready. It has no password, so the command makes it listen only on your own computer.

```bash
docker run -d --name kafka -p 127.0.0.1:9092:9092 \
  apache/kafka:4.4.0
```

The command-line tools are inside the container, in `/opt/kafka/bin`. (In Git Bash on Windows, put `MSYS_NO_PATHCONV=1` before the `docker exec` commands so that the path is not rewritten.) Create a topic with three partitions, send keyed records and read them as the group `billing`:

```bash
docker exec kafka /opt/kafka/bin/kafka-topics.sh \
  --bootstrap-server localhost:9092 \
  --create --topic orders --partitions 3

printf '%s\n' 'ann:order 1' 'bob:order 2' 'cat:order 3' \
  'ann:order 4' 'dan:order 5' 'ann:order 6' |
docker exec -i kafka /opt/kafka/bin/kafka-console-producer.sh \
  --bootstrap-server localhost:9092 --topic orders \
  --reader-property parse.key=true \
  --reader-property key.separator=:

docker exec kafka /opt/kafka/bin/kafka-console-consumer.sh \
  --bootstrap-server localhost:9092 --topic orders \
  --group billing --from-beginning --max-messages 6 \
  --formatter-property print.partition=true \
  --formatter-property print.offset=true \
  --formatter-property print.key=true
```

The consumer prints the following (the tool may also print a notice about the new protocol):

```text
Partition:0  Offset:0  bob  order 2
Partition:0  Offset:1  dan  order 5
Partition:2  Offset:0  ann  order 1
Partition:2  Offset:1  cat  order 3
Partition:2  Offset:2  ann  order 4
Partition:2  Offset:3  ann  order 6
```

Order 1 is printed after order 5. Order holds only inside a partition. Partition 1 got nothing: five names over three partitions need not spread evenly.

Now send three more records (`ann:order 7`, `bob:order 8`, `eve:order 9`) with the same producer command, and ask for the lag:

```bash
docker exec kafka /opt/kafka/bin/kafka-consumer-groups.sh \
  --bootstrap-server localhost:9092 --describe --group billing
```

The tool also prints consumer columns, cut here:

```text
Consumer group 'billing' has no active members.

GROUP    TOPIC   PARTITION  CURRENT-OFFSET  LOG-END-OFFSET  LAG
billing  orders  0          2               3               1
billing  orders  1          0               0               0
billing  orders  2          4               6               2
```

`CURRENT-OFFSET` is the committed offset: the next record to read. `LOG-END-OFFSET` is the offset the next new record will get. Their difference is the lag.

To replay, reset the group while no member is active. Without `--execute` the command only shows what it would do.

```bash
docker exec kafka /opt/kafka/bin/kafka-consumer-groups.sh \
  --bootstrap-server localhost:9092 --group billing \
  --topic orders --reset-offsets --to-earliest --execute
```

Run the consumer command again with `--max-messages 9`, and all nine records arrive again.

To see keys move, run `kafka-topics.sh` with `--alter --topic orders --partitions 4` and send `bob:order 10`. It arrives in partition 2, although orders 2 and 8 are in partition 0.

### Which partition, exactly?

This table applies each library's default hash to the same keys:

| Key | Java, 3 partitions | Java, 4 partitions | librdkafka, 3 partitions |
|---|---|---|---|
| `ann` | 2 | 2 | 0 |
| `bob` | 0 | 2 | 2 |
| `cat` | 2 | 1 | 1 |
| `dan` | 0 | 1 | 2 |
| `eve` | 2 | 0 | 0 |
| `fay` | 2 | 0 | 2 |

On the one-broker container, the Python client put these keys where the last column says, and with `partitioner=murmur2_random` where the Java column says. Same keys, same topic, two placements.

For a large set of keys, going from 3 to 4 partitions moves about three quarters of them. Doubling moves about half, because each old partition splits between itself and one new one. [Consistent hashing](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md) moves fewer, but these partitioners use `mod`.

The next program uses the `confluent-kafka` library (`pip install confluent-kafka`) and the broker above. In your own producers, note that `produce` only puts a record in a local buffer. A program that ignores the delivery report, or exits without `flush`, can lose records without any error.

### A crash between work and commit

Save this as `commit_crash.py`. A worker reads five jobs and dies in the middle of the third. A second worker in the same group then takes over. The session timeout is lowered to 6 s, [the smallest the broker allows by default](https://kafka.apache.org/44/configuration/broker-configs/), so that you do not wait 45 s.

```python
import os
import subprocess
import sys
import time
import uuid
from confluent_kafka import Consumer, Producer, TopicPartition
from confluent_kafka.admin import AdminClient, NewTopic

SERVER = {"bootstrap.servers": "localhost:9092",
          "broker.address.family": "v4"}   # the port is IPv4 only


def consumer(group, late):
    return Consumer({**SERVER, "group.id": group,
                     "auto.offset.reset": "earliest",
                     "auto.commit.interval.ms": 100,
                     "session.timeout.ms": 6000,
                     # late: we say when an offset may be committed
                     "enable.auto.offset.store": not late})


def worker(topic, group, late, crash_on):
    c = consumer(group, late)
    c.subscribe([topic])
    idle = time.monotonic() + 30
    while time.monotonic() < idle:
        msg = c.poll(0.5)
        if msg is None or msg.error():
            continue
        job = msg.value().decode()
        time.sleep(0.5)          # the work takes a while
        if job == crash_on:
            print(f"    crash during {job}", flush=True)
            os._exit(1)          # no close, no last commit
        print(f"    done {job}", flush=True)
        if late:
            c.store_offsets(msg)
        if job == "job-5":
            break
        idle = time.monotonic() + 5
    c.close()


def main():
    admin = AdminClient(SERVER)
    for late in (False, True):
        name = "crash-" + uuid.uuid4().hex[:6]
        admin.create_topics([NewTopic(name, 1, 1)])[name].result()
        p = Producer(SERVER)
        for i in range(1, 6):
            p.produce(name, value=f"job-{i}")
        p.flush()
        print("store offsets after the work" if late
              else "librdkafka defaults", flush=True)
        args = [sys.executable, __file__, name, name, str(int(late))]
        subprocess.run(args + ["job-3"])
        c = consumer(name, late)
        at = c.committed([TopicPartition(name, 0)], timeout=10)[0]
        c.close()
        print(f"    committed offset: {at.offset}; restarting",
              flush=True)
        subprocess.run(args + ["-"])
        admin.delete_topics([name])[name].result()


if __name__ == "__main__":
    if len(sys.argv) > 1:
        worker(sys.argv[1], sys.argv[2], sys.argv[3] == "1",
               sys.argv[4])
    else:
        main()
```

```text
librdkafka defaults
    done job-1
    done job-2
    crash during job-3
    committed offset: 3; restarting
    done job-4
    done job-5
store offsets after the work
    done job-1
    done job-2
    crash during job-3
    committed offset: 2; restarting
    done job-3
    done job-4
    done job-5
```

In the first run, `job-3` is at offset 2 and the committed offset is 3. The background thread committed it while the work was still going on. The job is **lost**, with no error anywhere. In the second run the committed offset is 2, so the new worker does `job-3` again. A crash after the work but before the next commit would run it twice: at least once.

### Three kinds of rebalance, measured

On the same broker, a script grew a group on a three-partition topic from 1 to 2 to 4 `confluent-kafka` consumers, and counted the partitions taken away from a member at each step:

| Protocol | 1 to 2 members | 2 to 4 members |
|---|---|---|
| Classic, `range` (eager) | 3 | 3 |
| Classic, `cooperative-sticky` | 1 | 1 |
| Consumer protocol (KIP-848) | 1 | 1 |

The eager group stopped all three partitions at each step to move one. The other two took away only what had to move. In every case one of the four members ended with nothing.

When you finish all exercises, `docker rm -f kafka` removes the broker.

## Worked example

**Task.** Design the order stream of a marketplace. These are example numbers: 1,000 order events per second on average, 3,000 at peak, 1 KB each. Three groups read them: warehouse, email and fraud. Events of one order must be handled in order.

**Key.** Order ID. The requirement is order per order, and many IDs spread well. With seller ID, a big seller would become a **hot partition**.

**Partitions.** A published [rule of thumb](https://www.confluent.io/blog/how-choose-number-topics-partitions-kafka-cluster/) is `max(t/p, t/c)`: target throughput `t`, throughput of one partition when producing `p`, and of one consumer `c`. Measure both. Assume that one partition takes 10 MB/s of writes, and that the slowest group, fraud, needs 5 ms per record, one at a time: 200 per second.

- Producing: 3 MB/s / 10 MB/s = 0.3 partitions.
- Consuming: 3,000 / 200 = **15** partitions.

The consumer decides. With room to double, choose **30** partitions. Fraud runs 15 consumers today, each with two partitions, and can grow to 30.

**Check the catch-up.** Fraud is down for one hour at average load: 1,000 × 3,600 = 3,600,000 records behind. With 30 consumers it handles 6,000 per second while 1,000 still arrive. The backlog drains in 3,600,000 / 5,000 = 720 seconds, **12 minutes**. With only 15 consumers it takes 3,600,000 / 2,000 = 1,800 seconds, half an hour. Seven days of retention leaves a wide margin.

**Disk.** 1,000 × 1 KB × 86,400 s = 86.4 GB a day, about 605 GB for 7 days, and about **1.8 TB** with three replicas, before compression. That is roughly 20 GB per partition copy.

**Durability.** Replication factor 3, `min.insync.replicas=2`, `acks=all`, idempotent producer switched on explicitly if the client is librdkafka. Check the delivery report of every send.

**Consumers.** Commit after the work. Make each handler idempotent with the event ID. A record that always fails must not block its partition for ever; [retries and dead letters](https://sanoy24.github.io/system-design-academy-site/failure-handling/index.md) covers what to do.

**What if one seller sends 30% of all events?** With the order ID as the key, nothing happens. With the seller ID, that partition gets 900 events per second at peak and its one consumer handles 200. **No number of partitions helps**, because one key lives in one partition. Choose a finer key, or split that key into several (`seller-42-0` to `seller-42-7`) and give up order across them. This is the [hot key problem](https://sanoy24.github.io/system-design-academy-site/distributed-caching/index.md#hot-keys-and-big-values) again.

The order service must still save the order **and** send the event, and can crash between the two. See [outbox and sagas](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md).

## Trade-offs

More partitions allow more consumers, but a broker failure [leaves more of them waiting for a new leader](https://www.confluent.io/blog/how-choose-number-topics-partitions-kafka-cluster/). Stronger `acks` settings cost latency and availability. Longer retention costs disk and keeps more personal data.

### Kafka or RabbitMQ

| Need | Better fit | Why |
|---|---|---|
| Tasks to share among many workers | Queue broker | Add workers freely, per-message ack |
| Routing by patterns and headers | RabbitMQ | Exchanges and bindings do it |
| Several readers, replay, history | Kafka | The log keeps records |
| Order per key at high volume | Kafka | Partitions |

The line is not sharp. RabbitMQ also has [streams, an append-only log that can be read repeatedly](https://www.rabbitmq.com/docs/streams), and Kafka has share groups. Choose by the main job, and by what your team can operate.

**When you need neither.** For an answer needed now, send a request. For a modest load of background jobs, a table in your database is often enough. Without replay or several readers, a simple queue is less to run than a Kafka cluster.

Nor is Kafka a database to query. Feed a store that is, as [event sourcing and CQRS](https://sanoy24.github.io/system-design-academy-site/event-sourcing-cqrs/index.md) describes. Computing over streams, with time windows, is [stream processing](https://sanoy24.github.io/system-design-academy-site/stream-processing/index.md).

## In real systems

**The New York Times** described a topic that [holds every published asset and keeps it for ever](https://www.confluent.io/blog/publishing-apache-kafka-new-york-times/), so a new service can build its own data store by reading from the start. It uses a **single partition**, because an article must never appear before the image it refers to. That gives total order and gives up parallelism. A second, partitioned topic serves consumers that need it.

**Cloudflare** wrote about [passing a trillion messages between services](https://blog.cloudflare.com/using-apache-kafka-to-process-1-trillion-messages/). Its account names partition skew as a real cause of falling behind, notes the limit of one consumer per partition, and advises estimating throughput before launch.

**Uber** built [Consumer Proxy](https://www.uber.com/us/en/blog/kafka-async-queuing-with-consumer-proxy/) for queue-like work on Kafka. One slow message blocks the rest of its partition (**head-of-line blocking**), and the partition count caps the number of workers. The proxy reads from Kafka and pushes single messages to many service instances, tracking acknowledgements itself and moving poison messages to a dead-letter topic.

## Common mistakes

**Keeping librdkafka's auto commit for work that matters.** The offset can be committed before the work is done.

**Choosing a key with few values.** A country code gives idle consumers.

**Adding partitions to a keyed topic without a plan.** Keys move, and with `latest`, consumers [can skip records sent to a new partition before they discover it](https://kafka.apache.org/44/operations/basic-kafka-operations/).

**Watching process health but not lag.** Every consumer can be running while the group falls behind until retention deletes unread records.

## Exercises

### 1. Which keys move?

Using the table of hashes above: with the Java hash, a topic goes from 3 to 4 partitions. Which of the six keys move? A consumer of partition 0 is 10 minutes behind when you do it. What can go wrong for `bob`?

<details><summary>Solution</summary>

`ann` stays in partition 2. The other five move: `bob` 0 to 2, `cat` 2 to 1, `dan` 0 to 1, `eve` 2 to 0, `fay` 2 to 0.

`bob` has old records waiting in partition 0, and new ones now arrive in partition 2. If partition 2 is not behind, another consumer handles the new records first. A later event, such as "order cancelled", can be processed before "order placed". To avoid it, stop producers, let consumers reach zero lag, then add partitions. Another way is to create a new topic and move over.

</details>

### 2. Break the guarantee

In `minilog.py`, change the email crash so that the group commits **before** handling. Predict the "after restart" line.

<details><summary>Solution</summary>

Add this line directly after `first = log.poll("email", p, limit=2)`:

```python
log.commit("email", p, first[-1][0] + 1)
```

The output becomes `after restart: []`. Partition 2 holds only two records, both committed. If the process died before handling them, they are never handled. That is at most once.

</details>

### 3. Predict compaction

A compacted topic holds, in one closed segment: `a=1`, `b=2`, `a=3`, `b=null`, `c=4`. The active segment holds `a=5`. What can a reader see after one cleaning? What about two days later with no new records?

<details><summary>Solution</summary>

After one cleaning: `a=3`, the tombstone for `b`, `c=4` and `a=5`. `a=3` stays because the cleaner did not look into the active segment. The tombstone stays for `delete.retention.ms`.

Two days later the answer is not guaranteed by time alone. The tombstone is eligible for removal, but cleaning happens only when the cleaner picks the log, which depends on new dirty data and segment rolling. `a=3` also stays until the active segment is closed and cleaned. "After a day it is gone" is not a safe promise.

</details>

### 4. Design a ride stream

50,000 cars each publish a position every 4 seconds. A live map needs the latest one. Billing needs every position of a ride, in order. One consumer handles 1,000 records per second. Choose topics, key, retention and partitions.

<details><summary>Solution</summary>

That is 12,500 records per second, so at least 13 partitions, say 30. Use one `positions` topic keyed by car ID, deleted by time after a few days, long enough to survive a billing outage. Billing and the map are separate groups. Compaction would destroy billing's data. A second, compacted `latest-position` topic lets a restarted map load state quickly.

</details>

## Check your understanding

```quiz
? A topic has replication factor 3 and min.insync.replicas=1. The producer uses acks=all. Two followers have fallen behind, and the producer gets "success" for a payment. How many copies are certain to exist?
% Scenario
+ One :: Yes. The ISR is only the leader, so all in-sync replicas means that one broker.
- Three :: acks=all waits for the replicas now in the ISR, not for every assigned replica.
- Two :: A majority rule is how Raft works. Kafka uses the ISR.
- None :: The leader has appended it to its own log, so one copy exists, though perhaps only in memory.
@ replication

? A group has 4 consumers and the topic has 3 partitions. The lag is growing. What is the effect of starting a fifth consumer?
- Lag falls, since the work is split five ways :: A partition has only one owner in the group.
+ Nothing: it joins and stays idle :: Yes. Three partitions can keep only three consumers busy.
- Kafka adds a partition for it :: Partitions change only when someone alters the topic.
- It copies the work of another consumer :: One group never gives a partition to two members.
@ consumer groups

? A librdkafka consumer uses the default settings. It takes a record, starts a 10-second job and crashes after 8 seconds. What most likely happens to the record?
% Debugging
- It is redelivered, because Kafka waits for an ack :: There is no per-record ack in a consumer group.
+ It is skipped by the next owner :: Yes. The offset was stored on delivery and auto commit probably saved it during the job.
- It moves to a dead-letter topic :: Consumer groups have no built-in dead-letter step.
- It stays locked until the job finishes :: Locks with a timeout belong to share groups, not consumer groups.
@ committed offset

? A new analytics service starts with a new group.id on a topic holding a week of data. It sees only records sent after it started. Why?
- Retention had deleted the week :: A week of data was stated to be in the topic.
+ auto.offset.reset is latest by default :: Yes. With no committed offset, the group starts at the end.
- Other groups had already consumed the records :: Reading by one group removes nothing for another.
- The old records were not yet committed :: Records that all in-sync replicas hold are committed and readable.
@ offsets

? A consumer is healthy and sending heartbeats, but the group keeps removing it. Its handler sometimes takes 8 minutes for one record. Which setting is involved?
- session.timeout.ms :: That one fires when heartbeats stop, and they have not.
+ max.poll.interval.ms :: Yes. It is 5 minutes by default, and poll was not called in time.
- auto.commit.interval.ms :: It controls how often offsets are saved, not membership.
- retention.ms :: It deletes old segments and does not affect membership.
@ rebalancing

? A topic uses compaction to hold each user's current email. A service reads it from the start and finds two records for one user. What does this mean?
- The cleaner is broken :: Compaction never promises a single record per key at all times.
- The keys were hashed differently :: That could split a key over partitions, but duplicates in one partition are also normal.
+ The newer one is not compacted yet :: Yes. Apply records in order and the last one wins.
- The first record is a tombstone :: A tombstone has a null value, not an old email.
@ compaction

? A team wants 20 workers to resize images. Order does not matter, one image can take a minute, and nobody replays. The topic has 4 partitions. What is a sound design?
% Design challenge
- Start 20 consumers in one consumer group :: Only four get work.
- Give each worker its own group :: Then every worker processes every image.
+ A work queue, or a share group :: Yes. Both let many workers take single messages and acknowledge each.
- Set one key for all images :: That sends everything to one partition and one worker.
@ choosing

? Explain why replaying a topic can be dangerous, and name two ways to make it safe.
% Short answer
= Replay runs the consumer's code again, including its effects outside Kafka, such as emails or charges. Safety comes from idempotent handlers (for example a unique event ID recorded with the effect) and from replaying into a new group or a separate output that has no external effects.
! Think about what the handler does besides reading.
@ replay
```

## Summary

- A **topic** is split into **partitions**, append-only logs. Order holds inside one. The **key**'s hash, which differs between libraries, picks it.
- Safety needs **replication factor**, **`acks=all`** and **`min.insync.replicas`** together.
- A **consumer group** gives each partition to one member, so partitions limit parallelism.
- The **committed offset** is the next to read. Commit after the work. **Lag** is end minus committed.
- **Retention** deletes whole segments. **Compaction** keeps at least the latest value per key.
- Reading removes nothing, so you can **replay**, with care for side effects.

But what order and which guarantees survive several topics, retries and failures, and how do record formats change while old records are still read? [Message ordering and delivery in practice](https://sanoy24.github.io/system-design-academy-site/ordering-delivery/index.md) takes that up.

## Mastery checklist

```checklist
I can explain how a key picks a partition, and what adding partitions does to it
I can say what acks, min.insync.replicas and replication factor protect against together
I can draw which consumer owns which partition as a group grows, and say who is idle
I can tell eager, cooperative and KIP-848 rebalances apart, and name what triggers one
I can show how commit timing loses or repeats records, including librdkafka's default
I can read committed offset, end offset and lag, and compute the drain time
I can predict what retention and compaction will and will not remove
I can choose a partition count with arithmetic and say when not to use Kafka
```
