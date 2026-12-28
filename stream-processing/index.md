# Data Pipelines and Stream Processing

> Batch or stream, event time or processing time, four kinds of windows, watermarks and checkpoints, and what "exactly once" really covers.

Source: https://sanoy24.github.io/system-design-academy-site/stream-processing/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> Wait longer, and the result is more complete. Answer sooner, and you must be ready to correct it.

A shop shows "sales in the last hour" on a screen. At first a job runs every night and adds up yesterday. The team wants it fresher, so the job runs every hour, then every minute. Now it takes longer than a minute. Then a phone that was offline in a tunnel delivers an order twenty minutes late, and yesterday's number is wrong. Then a server restarts and counts some orders twice.

The data never ends, arrives out of order, and the machines that process it fail. This chapter is about computing correct answers under those three conditions, and about knowing which answers cannot be exact.

## What you will learn

By the end of this chapter you should be able to:

- Choose between batch and stream processing, and arrange a pipeline so that it can be replayed.
- Separate event time from processing time, and assign events to four kinds of window.
- Explain watermarks, triggers and late data, and predict what a job emits.
- Explain checkpoints, and what "exactly once" covers and what it does not.
- Join streams and tables, and deal with backpressure and skew.
- Estimate distinct counts with HyperLogLog and frequencies with Count-Min.

You need [Kafka](https://sanoy24.github.io/system-design-academy-site/kafka/index.md), [time and clocks](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md) and [object storage](https://sanoy24.github.io/system-design-academy-site/object-storage/index.md).

## Counting votes as envelopes arrive

Votes arrive by post. Each envelope has the date it was posted. You want a total for each day of posting. Today's envelopes include some posted three days ago. When may you announce Monday's total? Never with certainty, since one envelope may still be on its way. So you pick a rule: announce when the post office says nothing older than Monday is likely to come, and publish a correction if one does.

That rule is a watermark with late data. The comparison is weak in one way: here the counter does not crash and lose the tally halfway.

## Batch, streams and pipelines

A **batch** job takes a finished set of input, such as yesterday's files, and produces an output. It can sort and re-read, and if it fails you run it again. A **stream processor** takes input with no end and updates its output as records arrive. This is also what people mean by **real-time processing** of data: results within seconds of the event, not a guaranteed deadline. Freshness improves from hours to seconds, and you take on state, time and failure inside a program that never stops.

A **data pipeline** is the chain that moves data from where it is made to where it is used. Two shapes are common. **ETL** (extract, transform, load) transforms data before loading it into the destination. **ELT** loads it first and transforms it inside the destination, which keeps the original available.

Whichever you use, **keep the raw input**, unchanged, usually in [object storage](https://sanoy24.github.io/system-design-academy-site/object-storage/index.md). Code has bugs. With the raw data you can fix the code and compute again. One common naming is [bronze for raw data, silver for cleaned and validated data, and gold for refined, aggregated data](https://docs.databricks.com/aws/en/lakehouse/medallion).

```mermaid
flowchart LR
  S["Sources"] --> L[("Log")]
  L --> R[("Raw store")]
  L --> P["Stream job"]
  P --> O[("Results")]
```

Sources, often [change data capture](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md#change-data-capture) from databases or events from applications, write to a log such as Kafka. One consumer copies everything to the raw store. Another, the stream job, keeps results up to date.

### Lambda and Kappa

The **Lambda architecture** runs both: a batch layer that recomputes correct results from all raw data, and a fast layer for the newest data, merged at query time. Its cost is two programs that must give the same answer. Jay Kreps argued for what he called [**Kappa**: keep the log, and to reprocess, run a second copy of the stream job from the beginning into a new output, then switch over](https://www.oreilly.com/radar/questioning-the-lambda-architecture/). One code path, as long as the log, or an archive the job can read, reaches back far enough.

## Event time and processing time

**Event time** is when something happened, stamped where it happened. **Processing time** is when your job handles it. The gap is usually small and sometimes hours: an offline phone, a stalled partition, or a backlog after an outage.

Grouping by processing time is easy and needs no waiting, but the result depends on how fast the job ran. Replaying a week in an hour would put a week into one hour. Grouping by event time gives the same answer on every run, over the same data, provided late data is handled the same way. Its price is that you must decide how long to wait. Event timestamps come from [clocks that can be wrong](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md), so reject or flag times far in the future.

## Windows

A sum over an endless stream never finishes, so it is cut into **windows**.

| Window | Shape | Question it answers |
|---|---|---|
| **Tumbling** | Fixed size, no overlap | Sales per minute |
| **Hopping** | Fixed size, starts every step | Last 10 minutes, every minute |
| **Sliding** | Fixed span, set by the events | Any 5 attempts within 1 minute? |
| **Session** | Ends after a gap of silence | One visit to a site |

A tumbling window puts each event in one window. A hopping window of 10 minutes that starts every minute puts each event in 10, which costs 10 times the updates unless the engine shares partial sums. Session windows have no fixed start or end, and a late event can **merge** two sessions into one.

Names differ. In Flink, ["sliding" means fixed windows with a slide](https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/datastream/operators/windows/), which Kafka Streams calls [hopping; its own sliding windows follow the record timestamps](https://kafka.apache.org/43/streams/developer-guide/dsl-api/). Check the definition, not the word.

## Watermarks

When may the window 12:00 to 12:01 be called complete? A **watermark** is a marker in the stream that says: event time has reached *T*, and no more events older than *T* are **expected**. When it passes the end of a window, the window can report.

This is a sharper use of the word than the [settled-before boundary of reconciliation](https://sanoy24.github.io/system-design-academy-site/cross-service-consistency/index.md), though the idea is the same: a line behind which things should be complete.

A watermark is usually a guess. The common rule is **bounded out-of-orderness**: [the largest timestamp seen so far, minus a fixed bound](https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/datastream/event-time/generating_watermarks/). A small bound gives fast results and more late events. A large one gives slow results and fewer.

An operator with several inputs, such as several partitions, takes the **minimum** of their watermarks, because it can only be as complete as the slowest one. So one silent partition freezes the watermark, and every window waits for ever, with no error. Frameworks let you mark an input **idle** after a time without records, so that it is left out; Flink calls this [`withIdleness`](https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/datastream/event-time/generating_watermarks/). The risk is the reverse: when the partition wakes, its records may be late.

### Triggers and late data

A **trigger** decides when a window emits. In Apache Beam the default is to [emit when the watermark passes the end of the window](https://beam.apache.org/documentation/programming-guide/). You can also emit early, to show a running value, and again for late records.

A record behind the watermark is **late**. Three choices exist:

1. **Drop it**, and count how many you drop.
2. **Accept it for a while.** **Allowed lateness** keeps the window's state after the first result, and a late record produces an updated result.
3. **Send it aside** to a separate output, and repair by a batch job.

Defaults differ, so read them. In Flink, [allowed lateness is 0 by default, so late elements are dropped, and a side output can collect them](https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/datastream/operators/windows/). In Kafka Streams, [`ofSizeWithNoGrace` gives a grace period of zero, and `ofSizeAndGrace` sets one](https://kafka.apache.org/43/javadoc/org/apache/kafka/streams/kstream/TimeWindows.html). Kafka Streams also [emits updates continuously unless you suppress them until the window closes](https://kafka.apache.org/43/streams/developer-guide/dsl-api/).

When a window emits twice, the consumer must understand what the second value means. An **accumulating** result [contains everything so far, a **discarding** one only what is new](https://beam.apache.org/documentation/programming-guide/). Replacing is right for the first, adding for the second. If a later stage has already added the old value to another total, it needs a **retraction**: if the old value was 16 and the new one is 23, take away 16, then add 23. The idea that results over unbounded data may be refined or retracted is central to the [Dataflow model](https://research.google/pubs/the-dataflow-model-a-practical-approach-to-balancing-correctness-latency-and-cost-in-massive-scale-unbounded-out-of-order-data-processing/).

## State, checkpoints and recovery

Counting per window and per key needs memory: the **state**. It is kept next to the processing, partitioned by key, so that no network call is needed per record. It must survive a crash, together with the input position that matches it.

Kafka Streams [backs each local store with a **changelog topic**, and rebuilds a lost store by replaying it](https://kafka.apache.org/43/streams/architecture/). The changelog is compacted. Standby copies shorten recovery and are [off by default](https://kafka.apache.org/43/streams/developer-guide/config-streams/).

Flink takes **checkpoints**: consistent snapshots of all operators' state and the source positions. Stopping everything to take one would pause the job. Instead the sources insert a **barrier** into the stream, which flows with the records. This follows the idea of the [Chandy-Lamport snapshot algorithm](https://nightlies.apache.org/flink/flink-docs-stable/docs/concepts/stateful-stream-processing/): record a consistent cut while the system keeps running.

```mermaid
flowchart LR
  A["Source 1"] --> J["Join operator"]
  B["Source 2"] --> J
  J --> K["Sink"]
```

1. The checkpoint coordinator asks each source to note its position and emit barrier *n*.
2. An operator with two inputs receives barrier *n* on one first. In an **aligned** checkpoint it holds back that input until the barrier arrives on the other.
3. Now its state reflects exactly the records before the barrier on both inputs. It saves the state and passes the barrier on.
4. When every operator has saved, checkpoint *n* is complete.

After a crash, all operators load the last complete checkpoint and the sources **rewind** to its positions. So the source must be replayable.

Under [backpressure](https://sanoy24.github.io/system-design-academy-site/async-overload/index.md) barriers move slowly and alignment waits. **Unaligned checkpoints** let barriers overtake buffered records and [store those records as part of the checkpoint](https://nightlies.apache.org/flink/flink-docs-stable/docs/ops/state/checkpointing_under_backpressure/). Checkpoints then finish sooner, but write more to storage, and the page lists limitations such as no concurrent unaligned checkpoints. In Flink, [checkpointing is off until you enable it; the mode then defaults to exactly-once and aligned](https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/datastream/fault-tolerance/checkpointing/).

### What exactly once covers

After recovery, records since the checkpoint are **processed again**. "Exactly once" means that each record's effect on the **framework's state** appears once. It does not mean your code ran once. An email sent from inside an operator is sent again.

For output, the sink has to cooperate:

- **Idempotent writes.** Write results under a key that does not change on replay, such as `(window, product)`, so a repeat overwrites. The computation must be deterministic, and readers may see values from before the failure for a while.
- **Transactions.** Write output in a transaction that commits only when the checkpoint is complete, a [two-phase commit](https://sanoy24.github.io/system-design-academy-site/atomic-commit/index.md). Flink does this for Kafka, and [the commit must be repeatable after a recovery](https://flink.apache.org/2018/02/28/an-overview-of-end-to-end-exactly-once-processing-in-apache-flink-with-apache-kafka-too/). Consumers must read only committed data, and they see results only once per checkpoint.

Kafka Streams [defaults to `at_least_once`, and with `exactly_once_v2` the default commit interval changes from 30 seconds to 100 ms](https://kafka.apache.org/43/streams/developer-guide/config-streams/). That setting puts state changes, output and input offsets into [Kafka transactions](https://sanoy24.github.io/system-design-academy-site/kafka/index.md). That covers Kafka in and Kafka out, not a call to another system. The general rule is the [exactly-once effect](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md#what-exactly-once-can-mean).

## Joins

**Stream-stream join.** Match clicks with orders that follow within 30 minutes. Each side must be **buffered in state** until no partner can arrive. So the join needs a time bound, or the state grows without limit. The watermark says when a record can be thrown away, and when an outer join may report "no partner".

**Stream-table join.** Add the customer's country to each order. The table is kept in local state, fed by its change stream. In Kafka Streams [each stream record looks up the table, and a table update by itself emits nothing](https://kafka.apache.org/43/streams/developer-guide/dsl-api/). The catch is time: a replay may join an old order with **today's** country. If history matters, use a versioned table looked up by the event's time, or put the value into the event when it is made.

Both joins need the two inputs **partitioned by the same key, into the same number of partitions**, so matching records reach the same task. Otherwise the job must **repartition**: write the records again, keyed differently, through the network and often a new topic. A small table can instead be copied to every task.

## Backpressure and skew

If one stage is slower than the input, buffers fill and the slowness passes backwards to the source. That is **backpressure**, and it is healthy: the backlog waits in the log, not in memory. Watch [consumer lag](https://sanoy24.github.io/system-design-academy-site/kafka/index.md) and the age of the watermark. A job that only ever falls behind will lose data when the log's retention passes.

**Skew** means one key has far more records than others. All of them go to one task, and adding machines does not help. For sums and counts, add a random suffix to the hot key, aggregate the parts, then combine them in a second stage. That is [splitting a hot counter](https://sanoy24.github.io/system-design-academy-site/hot-spots/index.md#split-a-write-hot-counter) again.

### Replay and backfill

**Replay** runs a job again over old input to fix a bug. **Backfill** computes a new result for the past. Both are safe only if the job uses event time, does not depend on the clock or on live lookups, and writes to a new or keyed output. Turn off side effects. Run the new version beside the old, compare, then switch, as for a [projection rebuild](https://sanoy24.github.io/system-design-academy-site/event-sourcing-cqrs/index.md). Limit the speed, so that a backfill does not starve live work.

## Approximate counting

"How many different users today?" needs a set of every user. "How often did each item appear?" needs a counter for every item. **Sketches** answer in a small fixed memory, with a known kind of error.

### HyperLogLog

Hash each item to a random-looking number. In random bits, a run of 20 zeros at the start is rare: seeing one suggests about a million different items. Repeats hash the same, so they change nothing.

One longest run is far too noisy. **HyperLogLog** uses the first bits of the hash to pick one of `m` **registers**, keeps the longest run for each, and combines them with a harmonic mean, which limits the effect of lucky outliers. Its typical relative error is [about 1.04 / √m](https://algo.inria.fr/flajolet/Publications/FlFuGaMe07.pdf). Two sketches merge by taking the larger value in each register, which gives the sketch of the union. So you can keep one per hour and merge 24 for a day. It cannot list the items or remove one. [Redis offers it](https://sanoy24.github.io/system-design-academy-site/redis/index.md#hyperloglog-and-bitmaps), using [up to 12 KB with a standard error of 0.81%](https://redis.io/docs/latest/develop/data-types/probabilistic/hyperloglogs/).

### Count-Min sketch

A **Count-Min sketch** is a grid of `d` rows of `w` counters, with a different hash for each row. To count an item, add 1 to one counter in each row. To estimate, take the **minimum** of its `d` counters. Other items that share a counter can only add to it, so the estimate is **never below the truth**, as long as counts are only added.

With `w = e/ε` and `d = ln(1/δ)`, rounded up, the estimate exceeds the truth by [at most ε times the total count, with probability at least 1 − δ](https://dsf.berkeley.edu/cs286/papers/countmin-latin2004.pdf). The bound is relative to the **whole stream**, so it is good for heavy items and useless for rare ones. To find the top items, pair it with a small list, or use [Space-Saving](https://sanoy24.github.io/system-design-academy-site/hot-spots/index.md#the-space-saving-algorithm).

## Build it

### 1. Windows, watermarks and late data

Save this as `windows.py`. Two partitions, windows of 10 seconds, a watermark bound of 4 and an allowed lateness of 10. Arrival and event times are written into the data.

```python
SIZE, OUT_OF_ORDER, LATENESS = 10, 4, 10      # seconds

# (arrival time, input, event time, amount) for two partitions
EVENTS = [
    (2, "A", 1, 5), (3, "B", 2, 1), (8, "A", 7, 5),
    (12, "B", 11, 2), (13, "A", 9, 5), (15, "A", 14, 5),
    (17, "B", 16, 2), (19, "B", 8, 7), (26, "A", 24, 5),
    (27, "B", 25, 2), (33, "B", 31, 2), (34, "A", 3, 9),
]

def by_processing_time():
    totals = {}
    for arrival, _, _, amount in EVENTS:
        start = arrival // SIZE * SIZE
        totals[start] = totals.get(start, 0) + amount
    return totals

def by_event_time():
    newest = {"A": 0, "B": 0}       # largest event time per input
    totals, emitted, dropped = {}, set(), []
    watermark = 0
    for arrival, source, time, amount in EVENTS:
        start = time // SIZE * SIZE
        end = start + SIZE
        if watermark >= end + LATENESS:
            dropped.append((time, amount))
        else:
            totals[start] = totals.get(start, 0) + amount
            if start in emitted:
                print(f"  t={arrival:<3} late {time}: window {start}"
                      f" corrected to {totals[start]}")
        newest[source] = max(newest[source], time)
        watermark = min(newest.values()) - OUT_OF_ORDER
        for s in sorted(totals):
            if s not in emitted and watermark >= s + SIZE:
                emitted.add(s)
                print(f"  t={arrival:<3} watermark {watermark}:"
                      f" window {s} emits {totals[s]}")
    return totals, dropped

print("by processing time:", by_processing_time())
print("by event time:")
totals, dropped = by_event_time()
print("state at the end:", dict(sorted(totals.items())))
print("dropped as too late:", dropped)

def sessions(times, gap):
    groups = []
    for t in sorted(times):
        if groups and t - groups[-1][-1] < gap:
            groups[-1].append(t)
        else:
            groups.append([t])
    return groups

def hopping(t, size, slide):
    first = (t - size) // slide * slide + slide
    starts = range(first, t + 1, slide)
    return [(s, s + size) for s in starts if s >= 0]

print("\nsessions, gap 5:", sessions([1, 2, 4, 12, 13, 30], 5))
print("hopping 10 every 5, event at 17:", hopping(17, 10, 5))
```

```text
by processing time: {0: 11, 10: 21, 20: 7, 30: 11}
by event time:
  t=17  watermark 10: window 0 emits 16
  t=19  late 8: window 0 corrected to 23
  t=27  watermark 20: window 10 emits 9
state at the end: {0: 23, 10: 9, 20: 7, 30: 2}
dropped as too late: [(3, 9)]

sessions, gap 5: [[1, 2, 4], [12, 13], [30]]
hopping 10 every 5, event at 17: [(10, 20), (15, 25)]
```

Grouping by arrival and by event time give different totals from the same events. Window 0 was first reported as 16 and later corrected to 23. The last event, 31 seconds old on arrival, came after its window's state had gone, and 9 units are missing from the final figure. Windows 20 and 30 never reported: partition A's newest time is 24, so the watermark stays at 20.

### 2. Crash between every two writes

Save this as `checkpoint.py`. Every change to `Disk` is atomic, and a crash can happen before any of them. The program tries every pair of crash points, including crashes during recovery, and restarts until the job finishes.

```python
import itertools

EVENTS = ["a", "b", "a", "c", "a", "b", "c", "a", "b"]
TRUTH = {"a": 4, "b": 3, "c": 2}
EVERY = 3                                  # checkpoint every 3 events

class Crash(Exception):
    pass

class Disk(dict):
    """Survives crashes. Every change is one atomic write."""
    def __init__(self, crash_at):
        super().__init__(offset=0, counts={}, rows=[], staged={},
                         table={})
        self.writes, self.crash_at = 0, crash_at

    def write(self, **changes):
        self.writes += 1
        if self.writes in self.crash_at:   # dies before this write
            raise Crash
        self.update(changes)

def run(disk, design):
    """One process life: load the checkpoint, work to the end."""
    offset, counts = disk["offset"], dict(disk["counts"])
    if design == "two-phase sink":
        commit(disk)                       # finish what was decided
    while offset < len(EVENTS):
        for key in EVENTS[offset:offset + EVERY]:
            counts[key] = counts.get(key, 0) + 1
        offset = min(offset + EVERY, len(EVENTS))
        state = dict(counts)
        rows = sorted(state.items())
        if design == "offset, then state":
            disk.write(offset=offset)
            disk.write(counts=state)
            disk.write(table=state)
        elif design == "state, then offset":
            disk.write(counts=state)
            disk.write(offset=offset)
            disk.write(table=state)
        elif design == "checkpoint, append sink":
            disk.write(rows=disk["rows"] + [(offset, rows)])
            disk.write(offset=offset, counts=state)
        elif design == "checkpoint, upsert sink":
            disk.write(table=state)        # same key, same value
            disk.write(offset=offset, counts=state)
        else:                              # two-phase sink
            disk.write(staged={offset: rows})          # invisible
            disk.write(offset=offset, counts=state)    # decision
            commit(disk)

def commit(disk):
    """Publish staged rows covered by the checkpoint. Repeatable."""
    for at, rows in disk["staged"].items():
        if at <= disk["offset"] and at not in dict(disk["rows"]):
            disk.write(rows=disk["rows"] + [(at, rows)])

def correct(disk, design):
    if "two-phase" in design or "append" in design:
        published = [at for at, _ in disk["rows"]]
        return (published == [3, 6, 9]
                and dict(disk["rows"][-1][1]) == TRUTH)
    return disk["table"] == TRUTH

DESIGNS = ["offset, then state", "state, then offset",
           "checkpoint, append sink", "checkpoint, upsert sink",
           "two-phase sink"]
print(f"{'design':<24} {'runs':>5} {'wrong':>6}")
for design in DESIGNS:
    clean = Disk(crash_at=())
    run(clean, design)
    points = range(1, clean.writes + 4)
    runs = wrong = 0
    for crash_at in itertools.combinations(points, 2):
        disk = Disk(crash_at)              # up to two crashes
        while True:
            try:
                run(disk, design)
                break
            except Crash:
                pass
        runs += 1
        wrong += not correct(disk, design)
    print(f"{design:<24} {runs:>5} {wrong:>6}")
```

```text
design                    runs  wrong
offset, then state          66     38
state, then offset          66     37
checkpoint, append sink     36     21
checkpoint, upsert sink     36      0
two-phase sink              66      0
```

Saving position and state separately is wrong in both orders: one loses events, the other counts them twice. An atomic checkpoint alone does not protect an output that **appends**. With an upsert under a stable key, or with staged output committed after the checkpoint, no tried crash gave a wrong result. That is evidence about this small model, in which single writes are atomic and replay is deterministic.

### 3. Sketches, measured

Save this as `sketches.py`. It takes several seconds.

```python
import hashlib
import math
import random

def h64(item, seed=0):
    data = f"{seed}:{item}".encode()
    digest = hashlib.blake2b(data, digest_size=8).digest()
    return int.from_bytes(digest)

P = 12
M = 1 << P                                   # 4096 registers

def hll_add(regs, item):
    x = h64(item)
    index = x >> (64 - P)                    # first 12 bits
    rest = x & ((1 << (64 - P)) - 1)         # other 52 bits
    zeros = (64 - P) - rest.bit_length()
    regs[index] = max(regs[index], zeros + 1)

def hll_count(regs):
    estimate = 0.7213 / (1 + 1.079 / M) * M * M / sum(
        2.0 ** -r for r in regs)
    empty = regs.count(0)
    if estimate <= 2.5 * M and empty:        # small counts
        return M * math.log(M / empty)
    return estimate

print(f"HyperLogLog, {M} registers, expected error"
      f" about {1.04 / math.sqrt(M):.1%}")
regs, added = bytearray(M), 0
for n in (100, 10_000, 100_000, 1_000_000):
    for i in range(added, n):
        hll_add(regs, f"user{i}")
    added = n
    est = hll_count(regs)
    print(f"  distinct {n:>9,}  estimate {est:>11,.0f}"
          f"  error {est / n - 1:+.2%}")
a, b = bytearray(M), bytearray(M)
for i in range(60_000):
    hll_add(a, i)
for i in range(40_000, 100_000):
    hll_add(b, i)
union = hll_count(bytearray(map(max, a, b)))
print(f"  merged 60,000 and 60,000 with overlap: {union:,.0f}")

W, D = 272, 5                                # e/0.01 and ln(1/0.01)
random.seed(5)
items = range(20_000)
weights = [1 / (i + 1) for i in items]          # a few very common
stream = random.choices(items, weights, k=200_000)
table = [[0] * W for _ in range(D)]
true = {}
for item in stream:
    true[item] = true.get(item, 0) + 1
    for row in range(D):
        table[row][h64(item, row) % W] += 1

def estimate(item):
    return min(table[r][h64(item, r) % W] for r in range(D))

errors = {i: estimate(i) - n for i, n in true.items()}
bound = math.e / W * len(stream)
print(f"\nCount-Min, {W} x {D} = {W * D} counters,"
      f" {len(true):,} different items")
low = sum(e < 0 for e in errors.values())
print("  estimates below the truth:", low)
print(f"  bound {bound:,.0f}; items over it:"
      f" {sum(e > bound for e in errors.values())}")
for rank in (0, 9, 999, 9999):
    n = true.get(rank, 0)
    print(f"  item of rank {rank + 1:>6,}: true {n:>6,}"
          f"  estimate {estimate(rank):>6,}")
```

```text
HyperLogLog, 4096 registers, expected error about 1.6%
  distinct       100  estimate         101  error +1.24%
  distinct    10,000  estimate       9,870  error -1.30%
  distinct   100,000  estimate      98,758  error -1.24%
  distinct 1,000,000  estimate     983,513  error -1.65%
  merged 60,000 and 60,000 with overlap: 99,355

Count-Min, 272 x 5 = 1360 counters, 16,846 different items
  estimates below the truth: 0
  bound 1,999; items over it: 0
  item of rank      1: true 19,135  estimate 19,389
  item of rank     10: true  1,886  estimate  2,291
  item of rank  1,000: true     25  estimate    266
  item of rank 10,000: true      2  estimate    260
```

HyperLogLog used 4,096 registers from 100 items to a million, and stayed near its expected error. Count-Min used 1,360 counters for 16,846 different items. No estimate was low, and the top item is close. The item of rank 10,000 appeared twice and is estimated at 260: inside the bound, and useless. Real hashes and data give other errors.

## Worked example

An online shop wants: revenue per category per minute on a dashboard, "unique visitors today", and an end-of-day report for finance. Example load: 5,000 events a second at peak, 1 KB each.

**Volume.** 5,000 KB a second is 5 MB a second. Even if that peak lasted all day, it would be 432 GB. Keep 7 days in the log (about 3 TB before replication and compression) and everything in object storage.

**Dashboard.** Tumbling windows of 1 minute by event time. Measure the delay of real events first. Suppose 99% arrive within 5 s and almost all within 2 minutes. Set the watermark bound to 5 s and allowed lateness to 2 minutes. A first figure appears about 5 s after the minute ends, later plus processing, and may be updated. Write with an upsert on `(minute, category)`.

**Hot category.** One sale category gets half the traffic, 2,500 events a second. If one task handles 2,000 a second (an example), split the key into 4 parts, about 625 each, and combine per minute.

**Visitors.** One HyperLogLog per hour, merged for the day. A dashboard can accept about 1% error. Do not use it for billing.

**Finance.** A nightly batch job over the raw data, after a cut-off that both sides agree. It is exact, includes the very late events, and checks the stream figures. This is Lambda's shape, but the two answer different questions, and each result has one definition.

**State.** Roughly 3 open minutes × 200 categories is 600 sums: tiny. A 30-minute join of clicks and orders would hold up to 5,000 × 1,800 = 9 million records, about 9 GB, spread over tasks and checkpointed.

## Trade-offs

| Choice | Gains | Pays | Suits |
|---|---|---|---|
| Batch | Simple, exact, rerunnable | Hours of delay | Reports, billing |
| Stream | Seconds of delay | State, operations, lateness | Alerts, dashboards |
| Small watermark bound | Fast results | More late data | Indicators |
| Large watermark bound | More complete | Slower, more state | Figures acted upon |
| Sketch | Fixed small memory | Error, no item list | Large cardinality |

You do not need a stream processor if a query on the database answers in time, or if hourly results are fresh enough. A consumer that updates a table with [idempotent writes](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md) covers many cases without windows or checkpoints.

## In real systems

**Apache Flink** runs long-lived operators with local state, watermarks in the stream, barrier checkpoints and transactional sinks, as described above.

**Kafka Streams** is a library inside your own program. Its state is backed by compacted changelog topics, its parallelism follows partitions, and exactly-once is a setting that uses Kafka transactions.

**Cloudflare** described in 2018 how [Kafka consumers in Go turned 6 million HTTP log records a second into totals per partition, customer zone and minute](https://blog.cloudflare.com/http-analytics-for-6m-requests-per-second-using-clickhouse/). Scheduled jobs rolled those up into zone totals per minute, then per hour, day and month. The one PostgreSQL server that held the totals was a single point of failure. A redesign on Flink did not keep up with the rate per partition in their tests, and they moved the aggregation into ClickHouse, a column-oriented database. A stream processor is one of several places to do this work.

**Reddit** counts the views of each post with [one HyperLogLog per post, fed by consumers of a Kafka stream](https://www.sambuz.com/doc/counting-is-hard-probabilistically-counting-views-at-ppt-presentation-295051). Its engineer's slides compare 12 MB for the exact ids of about 1.5 million users with at most 12 KB for the sketch. They add two lessons. Inserting is idempotent, so events can be processed again safely. And to count a returning user again after a while, the item inserted is the user together with a shortened timestamp.

**Google** described the [Dataflow model](https://research.google/pubs/the-dataflow-model-a-practical-approach-to-balancing-correctness-latency-and-cost-in-massive-scale-unbounded-out-of-order-data-processing/), which treats correctness, latency and cost as choices. **Apache Beam** offers that style of API, with windows, triggers and accumulation modes, over several engines.

**Redis** provides HyperLogLog, and a [Count-Min sketch that can overcount and whose small counts should be treated as noise](https://redis.io/docs/latest/develop/data-types/probabilistic/count-min-sketch/).

## Common mistakes

**Windowing by processing time without saying so.** Every backlog or replay changes the numbers.

**An idle partition with no idleness setting.** Results stop, and nothing fails.

**Not counting dropped late records.** Totals are quietly low.

**Believing "exactly once" covers any side effect.** Emails and payments are repeated on recovery.

**Saving the offset and the state separately.** A crash between them loses or doubles data.

**A join with no time bound.** State grows until the job dies.

**Keeping no raw data.** A bug in the logic becomes permanent.

**Using a sketch for money.** A small relative error of a large sum is still money.

## Exercises

### 1. Predict a watermark

A single input has events with times 3, 9, 6, 15, 11 in that order and a bound of 5. Give the watermark after each. When does window 0 to 10 report?

<details><summary>Solution</summary>

The newest times are 3, 9, 9, 15, 15, so the watermarks are −2, 4, 4, 10, 10. Window 0 to 10 reports after the fourth event, when the watermark reaches 10. The fifth event, 11, is older than the newest but not behind the watermark, and belongs to window 10 to 20.

</details>

### 2. Move the bound

In `windows.py`, set `OUT_OF_ORDER` to 12. Which lines change?

<details><summary>Solution</summary>

The watermark is 8 lower than before. Window 0 is now reported only when both partitions have passed 22, at t=27, and by then the late event 8 has arrived, so it reports 23 once with no correction. The last event, time 3, arrives with watermark 12, below 20, so it is accepted and window 0 is corrected to 32. Window 10 no longer reports at all, because the watermark ends at 12. Results are later and more complete.

</details>

### 3. Break the two-phase sink

In `commit`, remove the test `at not in dict(disk["rows"])`. Predict what the program reports.

<details><summary>Solution</summary>

`staged` still holds the last batch after it is published, so a recovery publishes it again. The program reports 21 wrong runs of 66 for the two-phase design: those with a crash after a publication. A run without crashes still passes, which is why the fault would slip through ordinary tests. A commit that may be repeated must be idempotent.

</details>

### 4. Design

Alert when one card is used 5 times within 1 minute. Which window, key and lateness would you choose?

<details><summary>Solution</summary>

Key by card. A tumbling window misses 3 uses at the end of one minute and 2 at the start of the next, so use a sliding window of 1 minute. An alert is wanted now, so use a short watermark bound and emit early, on the fifth event. A late event may complete a pattern minutes afterwards; decide whether a late alert still has value, and keep state for that long. Make the alert idempotent with a key made from the card and the first event, so replay does not alert again.

</details>

## Check your understanding

```quiz
? A job sums sales per hour by processing time. It was down for 3 hours and then caught up. What do the figures show?
% Scenario
- Correct hours, only delayed :: That would be true with event time.
+ A false spike after the restart :: Yes. Hours of sales are counted in the hour they were processed.
- Nothing, because the data was lost :: The log kept it.
- Each sale twice :: Being behind does not duplicate records.
@ event time

? All windows stopped emitting. The job is healthy and records arrive on 7 of 8 partitions. What is the likely cause?
% Debugging
+ One quiet partition holds the watermark :: Yes. The minimum over inputs cannot move.
- The allowed lateness is zero :: That drops late records. It does not stop windows.
- A checkpoint is too large :: That slows the job and shows in checkpoint metrics.
- The keys are skewed :: A hot key slows one task, but its watermark still advances.
@ watermarks

? Why does a larger watermark bound improve completeness?
% Mechanism
= The watermark trails the newest event time by more, so windows wait longer and fewer events arrive behind it. The price is later results and more state held open.
! What moves later?
@ watermarks

? In an aligned checkpoint, why does a two-input operator hold back the input whose barrier arrived first?
% Mechanism
- To keep records in global time order :: Barriers do not sort records.
+ So the snapshot holds nothing from after the barrier :: Yes. Otherwise a replay would apply those records a second time.
- To give the other source more bandwidth :: Its purpose is consistency, not fairness.
- Because the sink cannot accept two inputs :: The sink plays no part in alignment.
@ checkpoints

? A Flink job with exactly-once checkpoints calls a payment API from an operator. It recovers from a crash. What can happen?
% Failure
- Nothing, the guarantee covers it :: It covers the framework's state, not the outside world.
+ Some payments are requested again :: Yes. Records since the checkpoint are reprocessed. The API needs an idempotency key.
- Payments since the checkpoint are lost :: The source rewinds, so they are processed again, not skipped.
- The job refuses to restart :: It restarts normally and cannot know about the call.
@ exactly once

? A Count-Min sketch says an item appeared 260 times. What is certain, if counts were only added?
% Judgement
+ It appeared at most 260 times :: Yes. Collisions only add, so the truth is this or lower.
- It appeared about 260 times :: A rare item can be far below its estimate.
- It appeared at least 260 times :: The error is in the opposite direction.
- It is among the most frequent items :: A rare item can share counters with heavy ones.
@ count-min

? You keep one HyperLogLog per hour. How do you get the day's distinct users?
% Design
- Add the 24 estimates :: A user active in three hours is counted three times.
- Average the 24 and multiply by 24 :: That also counts returning users repeatedly.
+ Merge the sketches, then estimate :: Yes. Taking the maximum per register gives the sketch of the union.
- It cannot be done without the raw ids :: Merging is exactly what the structure allows.
@ HyperLogLog

? A replay of last month's orders gives different revenue per country than the first run. The job joins orders with the customer table. Why?
% Debugging
- The replay ran faster :: Speed does not matter to an event-time job by itself.
+ The join reads today's customer rows :: Yes. Customers who moved are now counted elsewhere. Version the table or store the value in the event.
- Watermarks are random :: They follow from the data, though late data handling can differ.
- Repartitioning changes the sums :: Moving records between tasks does not change totals.
@ joins

? What does Kappa remove compared with Lambda?
% Judgement
- The need to keep input data :: Kappa depends on keeping it, to replay.
+ The second implementation of the logic :: Yes. Reprocessing runs the same stream code over old input.
- All late events :: Lateness comes from the sources, not from the architecture.
- The need for state :: The single job still keeps state.
@ architecture
```

## Summary

- A **stream processor** computes over input that never ends. Keep the **raw data** so that you can **replay**.
- **Event time** gives repeatable results. **Windows** cut the stream, and a **watermark** estimates completeness.
- **Late data** is dropped, merged into an update, or set aside. Count it.
- **Checkpoints** save state and positions together. Barriers make the cut without stopping the job.
- **Exactly once** covers state. Outputs need **idempotent** or **transactional** sinks.
- Joins need **time bounds** and co-partitioning. Skewed keys need splitting.
- **HyperLogLog** counts distinct items; **Count-Min** bounds frequencies from above.

The pieces so far, APIs, storage, queues, search and streams, have each been studied on their own. Design problems need several at once. One that leans on this chapter is [a real-time analytics platform](https://sanoy24.github.io/system-design-academy-site/design-analytics/).

## Mastery checklist

```checklist
I can say when a batch job is enough.
I can assign events to tumbling, hopping, sliding and session windows.
I can compute a watermark and predict which events are late.
I can explain barrier alignment and why sources must be replayable.
I can state what exactly once covers, and protect a sink.
I can spot a join or key that will make state or load grow.
I can choose between an exact count and a sketch, and name its error.
```
