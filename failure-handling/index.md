# Retries, Dead Letters and Backpressure

> Sort failures into transient and permanent, set up dead-letter queues in RabbitMQ, Kafka and SQS, redrive safely, and bound your queues.

Source: https://sanoy24.github.io/system-design-academy-site/failure-handling/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Retry what may pass, set aside what never will, and give every queue a limit.

A shop sends a confirmation email for every order. The workers take jobs from a queue, and all is well until the mail provider goes down for half a minute. Each job fails, goes straight back to the queue, fails again, and after five tries is given up. When the provider returns, hundreds of customers never hear from the shop. Nobody notices, because no user was waiting for an answer.

The code did exactly what it was told: "retry up to five times". The retries were over in a second.

In a direct call, an error returns to someone who can react. A consumer's error returns to **nobody**. You must decide in advance what happens to a message that fails, and what happens when messages arrive faster than you can handle them.

## What you will learn

By the end of this chapter you should be able to:

- Sort failures into transient, permanent and unknown, and treat each properly.
- Choose where to retry, and say what that does to order and to the messages behind.
- Set up dead-letter queues in RabbitMQ and by hand in Kafka, and know SQS's rules.
- Redrive dead letters safely.
- Bound a queue, decide what a full one does, and compute how long a backlog takes to drain.

You should already know [timeouts, retries, backoff and jitter](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md), [message queues](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md) and [ordering and delivery](https://sanoy24.github.io/system-design-academy-site/ordering-delivery/index.md).

## A post office

A postman cannot deliver a parcel. If nobody is home, he tries again tomorrow. If the address does not exist, trying again is pointless, so the parcel goes to an office for undeliverable mail, with a note saying why. Someone looks at that shelf, finds the right address and sends the parcel again. And if parcels arrive faster than they can be delivered, the depot must refuse some or store them, and storage is not endless.

The comparison is weak in one way. A postman notices that the whole street is closed and stops trying. A program retries every parcel, one by one, unless you teach it to notice.

## Three kinds of failure

| Kind | Example | What to do |
|---|---|---|
| **Transient**: may work later | Timeout, `503`, broken connection | Retry, later |
| **Permanent**: will never work | Malformed data, `404` for the customer | Set aside at once |
| **Unknown**: you cannot tell | A bug, an unexpected exception | Retry a few times, then set aside |

Classify at the place that knows: the code that called the service. A validation error is permanent. A full disk is transient. Treating a permanent failure as transient wastes attempts. Treating a transient one as permanent throws away good work.

A timeout is the awkward case: [the action may have happened](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md). Retry only if repeating is safe, which the consumer makes true with [idempotency](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md).

A message that fails **every** time is a [poison message](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md). One kind also crashes the process. It never reaches your error handling, and only a count kept by the queue can stop it.

## Where to retry

A consumer has four places to put a retry.

| Way | Messages behind it | Order |
|---|---|---|
| **In place**: wait and call again | Blocked | Kept |
| **Requeue** to the same queue | Wait, or fail in turn | Can change |
| **Delay queue** or retry topic | Continue | Changed |
| **Pause** the consumer | Blocked, on purpose | Kept |

**In place** is right for a short wait. A long one stops all the work behind, and a broker may decide that the consumer is dead. In Kafka, sleeping past [`max.poll.interval.ms`](https://sanoy24.github.io/system-design-academy-site/kafka/index.md) removes the consumer from the group. In RabbitMQ a quorum queue has a [delivery acknowledgement timeout](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md).

**Requeue** with no delay is the loop from the opening. RabbitMQ puts the message back [near the head](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md), so it is tried again before the messages behind it, and burns all its attempts in moments.

**Delay** the retry instead. The message leaves the main flow and returns later, with [backoff and jitter](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md) so that a thousand failed messages do not return together. [How a delay is built](https://sanoy24.github.io/system-design-academy-site/failure-handling/index.md#how-a-delay-is-built) shows what each broker offers.

**Pause** when the failure is not about the message. If the mail service is down, every message will fail. Stop taking messages, test now and then with one, and resume when it works. No attempt is spent, and nothing is dead-lettered. This is a small form of a **circuit breaker**, which [Part 9](https://sanoy24.github.io/system-design-academy-site/containing-failure/index.md) treats properly.

```mermaid
flowchart TB
  F[Call failed] --> P{Permanent?}
  P -->|yes| D[Dead letter]
  P -->|no| W{Dependency down?}
  W -->|yes| S[Pause consuming]
  W -->|no| R[Retry later, limited]
```

1. A permanent failure goes to the dead letters at once.
2. If many messages fail in the same way, the dependency is the problem: pause.
3. Otherwise this one message was unlucky: retry it later, a limited number of times.

### How a delay is built

A queue hands out its oldest message. "Not before 10:05" is a different question, and each system answers it in its own way.

**RabbitMQ 4.3 and later** has [delayed retry](https://www.rabbitmq.com/docs/quorum-queues) in quorum queues: a returned message is held back for a time that grows with each attempt. The program `dlq.py` below uses it.

**Older RabbitMQ** needs a **waiting queue** that nobody consumes. Its messages have a time to live, and its dead letter exchange points back to the work queue, so a message that expires returns to work. There is a trap: an expired message is dead-lettered only [when it reaches the head of the queue](https://www.rabbitmq.com/docs/ttl). Put a message with a delay of 4 seconds in first and one of 1 second behind it, and **both** return after 4 seconds. Use one waiting queue for each delay.

**Amazon SQS** hides a received message for the visibility timeout. When the handler fails, set that timeout to the delay you want, with [`ChangeMessageVisibility`](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-visibility-timeout.html). The limit is 12 hours from the moment the message was received.

**Kafka** cannot hold one record back, so you build the delay from **retry topics**, one for each delay, for example 5 seconds, 1 minute and 10 minutes.

```mermaid
flowchart TB
  M[orders] -->|failed| A[retry after 5 s]
  A -->|failed again| B[retry after 1 min]
  B -->|failed again| D[dead-letter topic]
```

1. The main consumer fails on a record. It writes a copy to the first retry topic, with the attempt number and the time when it is due in the headers. It waits for the confirmation, and only then commits the original.
2. The retry consumer looks at the oldest record. If it is not due yet, it **pauses** the partition and keeps calling `poll`, so that it stays in the group.
3. When the record is due, it is handled. A new failure moves it to the next topic, and the last failure to the dead letters.

One topic has one delay, so its records become due in the order in which they were written, and looking at the first one is enough. With mixed delays in one topic, a record that is due would wait behind one that is not, as in the RabbitMQ trap.

A crash between the copy and the commit in step 1 leaves two copies, so the handler still has to be idempotent. And the record has left its partition: later records with the same key are handled before it.

## How many times, and for how long

Retries multiply. Suppose the client library tries a call 3 times, your handler tries the library 3 times, and the broker delivers the message 5 times. One message can cause 3 × 3 × 5 = **45** calls, all aimed at a service that is already struggling. This is [retry amplification](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md). Retry at one layer, and switch the others off or keep them very small. **Retry budgets** limit retries as a share of traffic, and are covered in [Part 9](https://sanoy24.github.io/system-design-academy-site/containing-failure/index.md).

Three kinds of limit, best used together:

- **Attempts.** Count them when the message is **delivered**, not when your code reports failure. A crash reports nothing.
- **Total time.** The attempts and delays must outlast the outages you want to survive. Five attempts with waits of 1, 2, 4 and 5 seconds cover only 12 seconds.
- **Age.** Some work expires. A login code that is 10 minutes old is useless, however few times it was tried.

## Dead letters

A **dead-letter queue** (DLQ) holds messages the system has given up on. It keeps them out of the way without losing them. It does not fix anything, and it is only useful if someone **watches** it.

### RabbitMQ

RabbitMQ republishes a dead message to a **dead letter exchange**. A message is [dead-lettered when](https://www.rabbitmq.com/docs/dlx) it is rejected without requeue, expires, is dropped because the queue is over its length limit, or passes a quorum queue's **delivery limit**.

```mermaid
flowchart LR
  Q[orders queue] -->|dead| X[Dead letter exchange]
  X --> D[orders.dead queue]
```

1. A consumer rejects with `requeue=False`, or a limit is reached.
2. The queue publishes the message to its configured exchange. Without one, the message is simply dropped.
3. The exchange routes it to the dead-letter queue. It carries an [`x-death` header](https://www.rabbitmq.com/docs/dlx) with the source queue, the reason and a count.

Set this with queue arguments, or with a **policy**: a rule stored in the broker that applies settings to every queue whose name matches a pattern. RabbitMQ's documentation [prefers policies](https://www.rabbitmq.com/docs/dlx), which can be changed without redeploying or declaring the queue again. The program below uses arguments so that everything is in one file.

Two warnings. First, plain dead-lettering is [not guaranteed to be safe](https://www.rabbitmq.com/docs/dlx): a message can be lost if the target cannot accept it. Quorum queues default to **at-most-once** dead-lettering. The [**at-least-once** strategy](https://www.rabbitmq.com/docs/quorum-queues) needs `dead-letter-strategy=at-least-once`, `overflow=reject-publish` (the default `drop-head` makes it fall back) and a dead letter exchange. It keeps the message in the source queue until the target has it, at some cost in memory.

Second, since RabbitMQ 4.0 a quorum queue has a [delivery limit of 20 by default](https://www.rabbitmq.com/docs/quorum-queues). With no dead letter exchange, a message over the limit is **dropped**. From 4.3, a `basic.nack` requeue [no longer counts towards it, while `basic.reject` does](https://www.rabbitmq.com/docs/quorum-queues).

### Amazon SQS

An SQS queue has a redrive policy that names a DLQ and a [`maxReceiveCount`](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-dead-letter-queues.html): after that many receives, the message moves. It counts receives, so a crashed worker uses one up.

Retention has a trap. In a **standard** queue, [expiry is counted from the message's original enqueue time](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-dead-letter-queues.html), even after the move. A message that spent 3 days in the source queue has 1 day left in a DLQ with 4 days of retention. Give the DLQ a longer retention than the source. (FIFO queues reset the time on the move.)

Amazon also advises [against a DLQ on a FIFO queue when the exact order must not break](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-dead-letter-queues.html).

### Kafka

An ordinary consumer group has **no dead-letter queue in the broker**. A record is not removed or moved. Your application writes a copy to a **dead-letter topic** and commits past the original. Frameworks do this for you: Kafka Connect can [send records that fail conversion, transformation or delivery to a DLQ topic](https://kafka.apache.org/44/kafka-connect/user-guide/) (`errors.tolerance=all`), and Kafka Streams [added dead-letter support in 4.2](https://kafka.apache.org/blog/2026/02/17/apache-kafka-4.2.0-release-announcement/). [Share groups](https://sanoy24.github.io/system-design-academy-site/kafka/index.md), in Kafka 4.4, [can have a broker-side dead-letter topic](https://kafka.apache.org/44/getting-started/upgrade/) if the feature level and group settings enable it.

Write the copy, wait until it is confirmed, **then** commit. The other order loses the record in a crash. This order can write it twice, which is harmless if whoever reads the dead letters ignores a second copy with the same original topic, partition and offset.

## Working the dead-letter queue

A dead letter is a task for a person. Store with it what that person needs:

- the original message, unchanged,
- where it came from (queue or topic, partition, offset),
- the error, the number of attempts and the times,
- the code version, so that a fixed bug can be told from a live one.

Alert on **new arrivals** and on the age of the oldest dead letter, not only on a large count. One dead payment matters.

Then: find the cause, repair it, and **redrive**, which means sending the message back to be processed.

- Repair first. Redriving into a broken dependency fills the DLQ again.
- Redrive slowly. Ten thousand messages at once are a new overload. SQS lets you [set the redrive rate](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-configure-dead-letter-queue-redrive.html).
- Expect old data. The message may be days old and another may have replaced it. Use [version checks](https://sanoy24.github.io/system-design-academy-site/ordering-delivery/index.md).
- Expect repeats. Deduplication records must [outlive the dead-letter queue](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md#how-long-to-remember), or a redrive performs the effect again.

In RabbitMQ, redriving is publishing and then acknowledging. In SQS, redriven messages are [new messages, mixed with fresh traffic](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-configure-dead-letter-queue-redrive.html).

## When order matters

Setting a message aside lets later ones pass it. If "create order 7" is dead-lettered, "ship order 7" now runs on an order that does not exist. You have three choices.

1. **Block.** Keep retrying and do not move on. Order holds, and one bad message stops its partition. Alert loudly.
2. **Block the key.** Set aside the failed message **and every later message with that key** until it is resolved. Other keys continue. You must store which keys are blocked.
3. **Skip.** Accept the gap, because the handler can cope: full-state messages with versions, for example.

For a ledger, block. For a search index that will be rebuilt anyway, skip.

**Blocking a key** needs two tables in the consumer's own database: `blocked`, with the blocked keys, and `parked`, with the records set aside.

1. A record of order 7 fails for good. In one transaction, add order 7 to `blocked` and the record to `parked`. Then commit the offset.
2. Before handling any record, look for its key in `blocked`. If it is there, add the record to `parked` and move on.
3. After the repair, handle the parked records of order 7 in their original order.
4. Remove order 7 from `blocked` only in a transaction that finds none of its records left in `parked`. That transaction and step 2 must lock the same row of `blocked`.

Without the lock in step 4, a record can be parked just after the check found nothing. The key is then open again, that record stays parked for ever, and later ones overtake it. A crash after the transaction in step 1 and before the offset commit brings the record a second time, so make topic, partition and offset the unique key of `parked`.

## Backpressure

Now suppose nothing fails, but messages arrive faster than they are handled. A queue [does not add capacity](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md). The backlog grows by arrivals minus capacity, and the oldest message waits longer and longer, until what you finally do is no longer useful.

**Backpressure** is a slow part telling the part before it to slow down. Its tools work at two places.

**At the consumer**, limit what is in hand. With push delivery, [prefetch](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md) caps unacknowledged messages. With pull, as in Kafka, you simply do not ask for more, and [`pause`](https://sanoy24.github.io/system-design-academy-site/ordering-delivery/index.md) a partition while workers are busy. Either way the backlog stays in the broker, where you can see it, rather than in process memory.

**At the producer**, the queue needs a limit and a plan for reaching it:

| Plan | Suits | Cost |
|---|---|---|
| **Refuse** the new message | Work the caller can retry or report | The caller must handle it |
| **Block** the producer | Internal batch pipelines | The stall travels upstream |
| **Drop** the oldest | Latest value wins, telemetry | Data is lost |

What a full buffer does differs:

- A **RabbitMQ** queue with a length limit [drops or dead-letters the oldest by default](https://www.rabbitmq.com/docs/maxlength). With `overflow=reject-publish` it refuses, and a publisher with confirms gets a `basic.nack`. When memory or disk runs low, RabbitMQ [blocks publishing connections](https://www.rabbitmq.com/docs/alarms).
- A **Kafka** topic does not push back on a slow consumer. The log grows until [retention](https://sanoy24.github.io/system-design-academy-site/kafka/index.md) deletes it, so consumer **lag** is your signal. The producer's own buffer can fill: the Java producer then [blocks `send` for up to `max.block.ms` and fails](https://kafka.apache.org/44/configuration/producer-configs/), and librdkafka [holds at most `queue.buffering.max.messages`](https://github.com/confluentinc/librdkafka/blob/v2.16.0/CONFIGURATION.md), 100,000 by default.

A refusal must reach someone. If an API stores a job in a full queue, answer `429` or `503` and say when to try again. Applying this across a whole system, and refusing work on purpose (**load shedding**), is [asynchronous processing and overload](https://sanoy24.github.io/system-design-academy-site/async-overload/index.md).

### How long should the queue be?

A queue limit is a decision about **waiting time**. A new message waits for everything in front of it, so:

```text
limit = capacity × longest wait that is still useful
```

With a capacity of 50 a second and results that are useless after 10 seconds, the limit is 50 × 10 = **500**. A larger queue holds only work that will be finished too late. Setting the limit by free disk space answers a different question.

`full_queue.py` compares four plans under an overload: 80 jobs arrive each second for a minute, then 20 a second for another minute. It is a simulation in whole seconds, so the numbers are the same every time.

```python
from collections import deque

CAPACITY = 50                      # jobs finished per second
USEFUL = 10                        # seconds until nobody wants it


def run(plan, limit=None):
    queue, upstream = deque(), deque()   # arrival time of each job
    useful = late = lost = longest = 0
    second = 0
    while second < 120 or queue or upstream:
        arriving = (80 if second < 60 else 20) if second < 120 else 0
        upstream.extend([second] * arriving)
        while upstream:
            if limit and len(queue) >= limit:
                if plan == "block":
                    break                # the rest waits upstream
                lost += 1
                if plan == "refuse":
                    upstream.popleft()   # the caller hears "no"
                    continue
                queue.popleft()          # drop the oldest
            queue.append(upstream.popleft())
        longest = max(longest, len(queue))
        second += 1
        for _ in range(min(CAPACITY, len(queue))):
            waited = second - queue.popleft()
            if waited <= USEFUL:
                useful += 1
            else:
                late += 1
    print(f"{plan:12} useful={useful:4} late={late:4} "
          f"lost={lost:4} longest queue={longest:4}")


run("no limit")
run("block", limit=500)
run("refuse", limit=500)
run("drop oldest", limit=500)
```

```text
no limit     useful=1590 late=4410 lost=   0 longest queue=1850
block        useful=1590 late=4410 lost=   0 longest queue= 500
refuse       useful=4650 late=   0 lost=1350 longest queue= 500
drop oldest  useful=4650 late=   0 lost=1350 longest queue= 500
```

1. **No limit** loses nothing, and finishes 4,410 of the 6,000 jobs too late. The workers are busy all the time, and most of what they produce is waste.
2. **Block** has a short queue and exactly the same result. The jobs now wait in front of the queue instead of inside it. Blocking helps only when the producer can really create less work, as a batch job that reads a file can. Customers do not arrive more slowly because a server is busy.
3. **Refuse** gives up 1,350 jobs, and every job it accepts is useful. The callers of the others hear "no" at once.
4. **Drop oldest** has the same totals, and different losers: jobs that had already waited in the queue disappear, and nobody is told unless you tell them.

So a limit does not reduce the useful work here. It almost triples it.

### After an outage

[Drain time](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md) is backlog divided by spare capacity. A limit bounds the backlog, and so the time to recover.

Amazon points out how much spare capacity a full recovery takes: after an hour of outage, recovering within another hour needs [double the system's capacity](https://aws.amazon.com/builders-library/avoiding-insurmountable-queue-backlogs/). With capacity just above the arrival rate, recovery takes days.

### When dropping is right

Dropping is right when the value dies with time or is replaced: a position update, a metric sample, a "user is typing" signal. Amazon describes [dropping very old messages with a time-to-live, and moving old traffic aside](https://aws.amazon.com/builders-library/avoiding-insurmountable-queue-backlogs/) so that fresh work goes first. It is wrong for money, orders and anything a user was told you accepted.

## Build it

### Three strategies against an outage

Save this as `outage.py`. It needs only the standard library. Jobs arrive for 60 seconds, the service is down from second 10 to 40, and a job may be tried 5 times.

```python
ARRIVALS, CAPACITY = 10, 20        # jobs and calls per second
DOWN = range(10, 40)               # seconds the service is down


def run(strategy, attempts):
    jobs, calls, dead, done = [], 0, 0, 0   # job: [ready_at, tries]
    pause_until, second, peak = 0, 0, 0
    while second < 60 or jobs:
        if second < 60:
            jobs += [[second, 0] for _ in range(ARRIVALS)]
        budget = CAPACITY
        while budget and second >= pause_until:
            job = next((j for j in jobs if j[0] <= second), None)
            if job is None:
                break
            budget -= 1
            calls += 1
            if second not in DOWN:
                jobs.remove(job)
                done += 1
                continue
            if strategy == "pause":          # not the job's fault
                pause_until = second + 5     # probe again later
                break
            job[1] += 1
            if job[1] == attempts:
                jobs.remove(job)
                dead += 1
            elif strategy == "backoff":
                job[0] = second + min(5, 2 ** (job[1] - 1))
        peak = max(peak, len(jobs))
        second += 1
    print(f"{strategy:8} calls={calls:4} done={done:3} "
          f"dead={dead:3} peak backlog={peak:3} "
          f"empty at t={second}")


run("at once", attempts=5)
run("backoff", attempts=5)
run("pause", attempts=5)
```

```text
at once  calls=1080 done=480 dead=120 peak backlog=180 empty at t=60
backoff  calls=1100 done=510 dead= 90 peak backlog=210 empty at t=61
pause    calls= 606 done=600 dead=  0 peak backlog=300 empty at t=65
```

Backoff helps a little, but its five attempts do not cover 30 seconds. Pausing loses nothing and makes about half the calls. Its price is the largest backlog. It is gone 25 seconds after the service returns, helped by arrivals stopping at second 60.

### Dead letters in RabbitMQ

Start a broker on a free port (8811 here):

```bash
docker run -d --name rabbit-dlq \
  -p 127.0.0.1:8811:5672 rabbitmq:4-management
```

Install `pika` 1.5 as in [message queues](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md), and save this as `dlq.py`. It needs RabbitMQ 4.3 or later for the delayed retry.

```python
import queue
import time
import pika

connection = pika.Connection(
    pika.ConnectionParameters("127.0.0.1", 8811))
ch = connection.channel()
answers = queue.Queue()
ch.confirm_delivery(answers.put)    # the broker answers a publish

for name in ("orders", "orders.dead", "small"):
    ch.queue_delete(name)
ch.queue_declare("orders.dead", durable=True,
                 arguments={"x-queue-type": "quorum"})
ch.queue_declare("orders", durable=True, arguments={
    "x-queue-type": "quorum",
    "x-dead-letter-exchange": "",          # the default exchange
    "x-dead-letter-routing-key": "orders.dead",
    "x-dead-letter-strategy": "at-least-once",
    "x-overflow": "reject-publish",        # needed for the above
    "x-delivery-limit": 2,
    "x-delayed-retry-type": "all",         # RabbitMQ 4.3 or later
    "x-delayed-retry-min": 1000,
    "x-delayed-retry-max": 10000,
})


def publish(name, body):
    """True if the broker took the message, False if it refused."""
    ch.basic_publish("", name, body)
    answer = answers.get(timeout=10).method
    return isinstance(answer, pika.spec.Basic.Ack)


def deliveries(name, seconds):
    """Yield what arrives from a queue during the next seconds."""
    channel, inbox = connection.channel(), queue.Queue()
    channel.basic_qos(prefetch_count=10)
    channel.basic_consume(name, lambda *message: inbox.put(message))
    end = time.monotonic() + seconds
    while (left := end - time.monotonic()) > 0:
        try:
            yield inbox.get(timeout=left)
        except queue.Empty:
            break
    channel.close()          # anything not acked goes back


def handle(body):
    if body == b"malformed":
        return "reject"              # permanent: never retry
    if body == b"service-down" and not fixed:
        return "requeue"             # transient: try later
    return "ack"


def work(seconds):
    start = time.monotonic()
    for channel, method, props, body in deliveries("orders", seconds):
        verdict = handle(body)
        after = time.monotonic() - start
        print(f"  {after:3.0f} s  {body.decode():12} {verdict}")
        tag = method.delivery_tag
        if verdict == "ack":
            channel.basic_ack(tag)
        else:
            channel.basic_reject(tag, requeue=verdict == "requeue")


fixed = False
for body in ("good", "malformed", "service-down"):
    publish("orders", body)
print("first run")
work(6)

print("the dead-letter queue, repaired and redriven")
fixed = True
for channel, method, props, body in deliveries("orders.dead", 2):
    why = props.headers["x-death"][0]
    print(f"  {body.decode():12} reason={why['reason']} "
          f"queue={why['queue']}")
    if body == b"service-down" and publish("orders", body):
        channel.basic_ack(method.delivery_tag)  # only once it is safe
work(2)
left = ch.queue_declare("orders.dead", passive=True)
print("still dead:", left.method.message_count)

print("a full queue")
ch.queue_declare("small", durable=True, arguments={
    "x-max-length": 2, "x-overflow": "reject-publish"})
for i in range(1, 5):
    taken = publish("small", f"job {i}")
    print(f"  job {i}: {'accepted' if taken else 'refused'}")

for name in ("orders", "orders.dead", "small"):
    ch.queue_delete(name)
connection.close()
```

The program takes about ten seconds. The times are rounded and can vary slightly:

```text
first run
    0 s  good         ack
    0 s  malformed    reject
    0 s  service-down requeue
    1 s  service-down requeue
    3 s  service-down requeue
the dead-letter queue, repaired and redriven
  malformed    reason=rejected queue=orders
  service-down reason=delivery_limit queue=orders
    0 s  service-down ack
still dead: 1
a full queue
  job 1: accepted
  job 2: accepted
  job 3: refused
  job 4: refused
```

The poison message went to the DLQ on its first delivery. The unlucky one was tried three times (the first delivery and 2 more), with delays of 1 and 2 seconds, then dead-lettered with a different reason. Once repaired, it was redriven: published again, and removed from the dead letters only after the broker had confirmed the new copy. A crash between the two leaves a duplicate and loses nothing. The malformed order is still there for a person to look at. And the full queue told the publisher which jobs it did not take.

Set `x-delayed-retry-max` too. In a run without it, every delay stayed at 1 second.

### Dead letters and retries in Kafka

Save this as `kafka_dlq.py`. It needs `confluent-kafka` and the broker from [the Kafka chapter](https://sanoy24.github.io/system-design-academy-site/kafka/index.md#build-it). All four records share a key, so their order matters.

```python
import time
import uuid
from confluent_kafka import Consumer, Producer, TopicPartition
from confluent_kafka.admin import AdminClient, NewTopic

SERVER = {"bootstrap.servers": "localhost:9092",
          "broker.address.family": "v4"}   # the port is IPv4 only
tag = uuid.uuid4().hex[:6]
JOBS, DEAD = f"jobs-{tag}", f"jobs-{tag}.dlq"
admin = AdminClient(SERVER)
for f in admin.create_topics([NewTopic(JOBS, 1, 1),
                              NewTopic(DEAD, 1, 1)]).values():
    f.result()

producer = Producer(SERVER)
for value in ("a", "malformed", "flaky", "b"):
    producer.produce(JOBS, key="order-7", value=value)
producer.flush()

consumer = Consumer({**SERVER, "group.id": f"worker-{tag}",
                     "auto.offset.reset": "earliest",
                     "enable.auto.commit": False})
consumer.subscribe([JOBS])
failures = {"flaky": 2}        # fails twice, then works


class Permanent(Exception):
    pass


class Transient(Exception):
    pass


def handle(value):
    if value == "malformed":
        raise Permanent("cannot parse")
    if failures.get(value, 0) > 0:
        failures[value] -= 1
        raise Transient("service unavailable")


def wait(seconds):
    """Wait without leaving the group: pause, but keep polling."""
    consumer.pause(consumer.assignment())
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        assert consumer.poll(0.05) is None  # nothing while paused
    consumer.resume(consumer.assignment())


attempts, handled = {}, 0
while handled < 4:
    msg = consumer.poll(1)
    if msg is None or msg.error():
        continue
    value, at = msg.value().decode(), msg.offset()
    attempts[at] = attempts.get(at, 0) + 1
    try:
        handle(value)
        print(f"offset {at} {value}: done")
    except Transient as e:
        if attempts[at] < 5:
            print(f"offset {at} {value}: {e}, wait and retry")
            consumer.seek(TopicPartition(JOBS, 0, at))  # read again
            wait(0.2 * 2 ** (attempts[at] - 1))
            continue
        raise                  # stop: a person has to look
    except Permanent as e:
        producer.produce(DEAD, key=msg.key(), value=msg.value(),
                         headers={"error": str(e), "topic": "jobs",
                                  "partition": str(msg.partition()),
                                  "offset": str(at)})
        producer.flush()       # stored before we commit past it
        print(f"offset {at} {value}: {e}, sent to dead letters")
    consumer.commit(message=msg, asynchronous=False)
    handled += 1
consumer.close()

reader = Consumer({**SERVER, "group.id": f"reader-{tag}"})
reader.assign([TopicPartition(DEAD, 0, 0)])
msg = None
while msg is None:
    msg = reader.poll(1)
print("dead letter:", msg.value().decode())
for name, data in msg.headers():
    print(f"  {name}: {data.decode()}")
reader.close()
admin.delete_topics([JOBS, DEAD])
```

```text
offset 0 a: done
offset 1 malformed: cannot parse, sent to dead letters
offset 2 flaky: service unavailable, wait and retry
offset 2 flaky: service unavailable, wait and retry
offset 2 flaky: done
offset 3 b: done
dead letter: malformed
  error: cannot parse
  topic: jobs
  partition: 0
  offset: 1
```

The two policies are visible. The permanent failure was set aside and the partition moved on. The transient one was retried **in place**: `b` waited, and order was kept. The attempt count lives in memory, so a restart forgets it. A real service stores it, or uses retry topics that carry it in a header. In production, also check the delivery result of the dead-letter write before committing.

When you finish, remove the RabbitMQ container with `docker rm -f rabbit-dlq`.

### A job queue of your own

The lab builds the worker side of a queue in SQLite: claims with leases and tokens, delayed retries with full jitter, a dead-letter state, idempotency keys and a bounded queue. It needs Python 3.12 or newer. In it, a claim counts as an attempt, a lease lasts 5 seconds, a job gets 5 attempts, at most 10 jobs may be waiting or running, and at most 3 running.

*Lab for this chapter: https://sanoy24.github.io/system-design-academy-site/lab/job-worker/index.md*

## Worked example

**Task.** An order service queues three jobs per order: charge a card, send an email, update a search index. Choose the failure policy for each.

**Charge a card.** A charge is not safe to repeat without an [idempotency key](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md), so send one. A declined card is permanent: tell the customer. A timeout is unknown: retry with the same key, or ask the provider for the status. Retry after about 1, 4, 16 and 64 seconds (example figures). Then dead-letter and alert a person, because money is involved.

**Send an email.** A refused address is permanent. A provider outage should pause the consumer. A receipt is still useful an hour later, so keep the message. Allow a long total time, for example delays up to 15 minutes over 6 hours.

**Update the search index.** The index can be rebuilt. Use full-state messages with versions, skip a failed one after a few attempts, and run a nightly repair job. If lag grows, only the newest version of each product matters.

**Limits.** 200 orders a second at peak, and each email consumer sends 40 a second (examples). Five consumers only break even. Ten give 400, so after a 10 minute provider outage the 120,000 waiting emails drain in 120,000 / (400 − 200) = 600 seconds. Bound the queue at, say, one hour of peak traffic (720,000), with `reject-publish`, so that a day-long outage shows up as errors at the producer rather than a full disk.

## Trade-offs

| Choice | You gain | You pay with |
|---|---|---|
| Retry at once | Fast recovery from blips | Burned attempts, more load |
| Delayed retry | Survives short outages | Order, more queues |
| Pause | No wasted attempts | Growing backlog |
| Dead-letter queue | Nothing lost, flow continues | Manual work |
| Bounded queue | Memory and delay stay limited | Refusals to handle |

**When you need none of this.** If the work can be recomputed later by a periodic job, a failed message can simply be dropped and counted. A reconciliation job that fixes whatever is missing is often more reliable than an elaborate retry chain.

## In real systems

**Uber** described [retry topics in Kafka](https://www.uber.com/us/en/blog/reliable-reprocessing/) with rising delays and a dead-letter topic at the end, so that a failing message does not block its batch. The article notes that order across topics is not kept.

**Slack**, whose full job queue stopped accepting work in [the outage described earlier](https://sanoy24.github.io/system-design-academy-site/async-communication/index.md), answered by [adding Kafka in front of Redis](https://slack.engineering/scaling-slacks-job-queue/): a durable buffer on disk that absorbs a backlog which memory cannot.

**Amazon** advises [separate queues per customer or workload, and setting aside old or excess traffic](https://aws.amazon.com/builders-library/avoiding-insurmountable-queue-backlogs/), so that one customer's flood does not delay everyone.

## Common mistakes

**Requeueing with no delay.** All attempts are spent during one blink of an outage.

**Retrying permanent errors.** They waste capacity and delay the alert.

**Retrying in every layer.** The counts multiply.

**A dead-letter queue nobody reads.** It is a slower way to lose data.

**Redriving everything at once, before the fix.** A new overload, and the same failures.

**Sleeping for minutes inside a Kafka handler.** The consumer is removed from the group and the record is given to another.

**No limit on a queue.** The failure moves to memory or disk, later and larger.

## Exercises

### 1. Classify

For a payment handler, classify: a connection reset, `400 invalid currency`, `429 too many requests`, a `KeyError` in your code, a read timeout.

<details><summary>Solution</summary>

Connection reset: transient, but the request may have been received, so use an idempotency key. `400`: permanent. `429`: transient, and slow down, honouring any `Retry-After`. `KeyError`: unknown, retry a few times, then dead-letter. A read timeout: unknown outcome, retry only with the same idempotency key or check the status first.

</details>

### 2. Outlast the outage

In `outage.py`, the backoff waits are 1, 2, 4, then 5 seconds. How many attempts are needed to lose nothing in the 30 second outage? Change the number and check.

<details><summary>Solution</summary>

A job that starts to fail at second 10 must still have an attempt at second 40 or later. The waits are 1 + 2 + 4 + 5 + 5 + 5 + 5 + 5 = 32 seconds after eight waits, so 9 attempts. With `run("backoff", attempts=8)` the waits total 27 seconds and 30 jobs die. With `attempts=10`, `dead` is 0.

</details>

### 3. Block or skip

A topic keyed by account carries "deposit" and "withdraw" records. One record cannot be parsed. What do you do?

<details><summary>Solution</summary>

Do not skip it and continue: a later withdrawal could be judged against a wrong balance. Block at least that account: record it as blocked, set its later records aside in order, and continue with other accounts. Alert at once. If the consumer cannot keep per-key state, stop the partition.

</details>

### 4. Design a limit

A thumbnail service gets 50 jobs a second on average and 500 in bursts of 2 minutes. Capacity is 120 a second. Choose the queue limit and what happens beyond it.

<details><summary>Solution</summary>

A burst adds (500 − 120) × 120 = 45,600 jobs. Afterwards spare capacity is 120 − 50 = 70 a second, so it drains in about 651 seconds, 11 minutes. A limit of about 60,000 holds one burst with some room. Beyond it, refuse new uploads' jobs with a clear answer, or accept the upload and create the thumbnail on first view. Alert on the age of the oldest job, for example above 15 minutes.

</details>

### 5. A more generous queue

In `full_queue.py`, someone raises the limit for `refuse` from 500 to 1,500, "to lose fewer jobs". Predict what happens to `useful`, `late` and `lost`. Then run it.

<details><summary>Solution</summary>

`useful` falls from 4,650 to 1,820, `late` rises from 0 to 3,830, and `lost` falls from 1,350 to 350.

Fewer jobs are refused, and far fewer are useful. A full queue of 1,500 means a wait of 1,500 / 50 = 30 seconds, three times what anybody accepts. The extra places were filled with work that was too late.

</details>

## Check your understanding

```quiz
? A mail provider is down. Every email job fails. What should the workers do?
% Scenario
- Requeue each job immediately :: This spends every attempt within moments.
- Dead-letter each job at once :: The failure is not in the messages and will end.
+ Stop consuming, and probe :: Yes. No attempt is used and the backlog waits in the queue.
- Add more workers :: They would all fail against the same provider.
@ retries

? A library retries a call 3 times, the handler retries 4 times and the queue delivers 5 times. What is the worst number of calls for one message?
- 12 :: That adds the numbers. Layers multiply.
+ 60 :: Yes. 3 × 4 × 5.
- 5 :: The inner layers also repeat the call on every delivery.
- 20 :: That leaves out the library's own tries.
@ amplification

? Why count attempts when a message is delivered rather than when the handler reports a failure?
+ A crash reports nothing :: Yes. A message that kills the worker would otherwise be retried for ever.
- It is cheaper to count early :: Cost is not the issue here.
- Brokers cannot count failures at all :: Some can count rejections, but a crash sends none.
- It keeps the messages in order :: Counting does not affect order.
@ poison messages

? A RabbitMQ quorum queue has no dead letter exchange. A message passes its delivery limit. What happens?
- It stays at the head for ever :: The limit exists to stop that.
- It moves to a built-in dead-letter queue :: There is none unless you configure it.
+ It is dropped :: Yes. Without an exchange there is nowhere to send it.
- The queue is closed :: One message does not close a queue.
@ dead letters

? A message waited 3 days in a standard SQS queue and then moved to a dead-letter queue with 4 days retention. How long is it kept there?
+ About 1 day :: Yes. Expiry counts from the original enqueue time.
- 4 days :: The timestamp is not reset in a standard queue.
- 7 days :: The two periods are not added.
- Until someone reads it :: Retention removes it regardless.
@ sqs

? A Kafka consumer sleeps 10 minutes in its handler before retrying. What happens with default settings?
% Debugging
- The broker holds the record and waits :: The group does not wait for ever.
- The record is moved to a dead-letter topic :: The broker has no such step for consumer groups.
+ It is removed from the group :: Yes. It did not call poll within max.poll.interval.ms.
- Its heartbeats stop, after 45 seconds :: Heartbeats continue from a background thread.
@ kafka

? Workers finish 200 jobs a second. A result is useless after 30 seconds. What is a sensible queue limit?
- As many jobs as the disk can hold :: Most of them would be finished long after anyone wanted them.
- 200 jobs, one second of work :: This refuses jobs that could still have been finished in time.
+ About 6,000 jobs :: Yes. 200 × 30 is the longest queue whose last job is still on time.
- No limit, with an alarm on the depth :: The alarm tells you about the waste and does not prevent it.
@ capacity

? Which failure should block rather than be skipped?
% Design challenge
- A failed click counter update :: A lost count is usually acceptable.
- A stale position update replaced by a newer one :: The newer value makes it useless.
+ A failed entry in an account ledger :: Yes. Later entries depend on it.
- A thumbnail that can be made again on view :: It can be recomputed at any time.
@ ordering

? After fixing a bug you redrive 100,000 dead letters. Name three risks and how to reduce each.
% Short answer
= Overload of the consumer or a dependency (redrive at a limited rate). Repeating effects that already happened (idempotency keys and deduplication records kept longer than the dead-letter queue). Applying old data over newer data (version checks). Also the same failure again if the fix is incomplete (redrive a few first).
! Think about speed, repeats and age.
@ redrive
```

## Summary

- Sort failures: **transient** retry later, **permanent** set aside, **unknown** retry a little.
- **Delay** retries, **pause** when the dependency is down, and retry at **one** layer.
- Limit by **attempts**, **time** and **age**. Count attempts at delivery.
- A **dead-letter queue** saves messages only if it is watched and redriven with care. Kafka consumer groups need you to build it.
- Where order matters, **block** the key rather than skip.
- **Backpressure** needs a bounded queue and a chosen behaviour when full. The limit is capacity times the longest useful wait.

Queues, logs, retries and dead letters are the parts. What does a system look like when services mostly react to each other's events instead of calling each other? [Event-driven architecture](https://sanoy24.github.io/system-design-academy-site/event-driven/index.md) takes that up.

## Mastery checklist

```checklist
I can classify a failure and choose retry, set aside or pause
I can say what each place to retry does to order and to waiting messages
I can compute how many calls stacked retries produce
I can build a delayed retry and say why each delay needs its own queue or topic
I can set up a dead letter exchange and read why a message died
I can build a dead-letter topic in Kafka with a safe commit order
I can redrive dead letters without overload, repeats or stale writes
I can compute a queue limit from capacity and useful waiting time, and choose what a full queue does
I can say when dropping a message is the right choice
```
