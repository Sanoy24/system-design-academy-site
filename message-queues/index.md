# Message Queues and RabbitMQ

> How a broker shares work between consumers and takes it back: acknowledgements, prefetch, exchanges and bindings, pub/sub, and surviving a restart.

Source: https://sanoy24.github.io/system-design-academy-site/message-queues/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> A message leaves the queue only when a worker says it is done. If the worker dies first, somebody else gets it.

A shop keeps the emails it must send in a database table, and one worker program sends them. Then a sale starts, and the team runs four workers. Some customers receive the same email three times.

They make each worker mark a row as "taken" before it starts. Then a worker is killed during a deployment, and its rows stay taken for ever. Then the analytics team wants every order too, but a row the email worker has finished with is gone.

A **message broker** is built for this: it takes messages from programs, keeps them, and gives them to the programs that do the work. What does it promise, and where do the promises end? This chapter uses **RabbitMQ**.

## What you will learn

By the end of this chapter you should be able to:

- Explain how a broker shares work between consumers and takes it back when one dies
- Choose between automatic and manual acknowledgement, and set a prefetch with a reason
- Calculate how fast a backlog grows and how long it takes to drain
- Route messages with exchanges and bindings, and build both work queues and publish and subscribe
- Say what must be true for a message to survive a restart
- Watch a queue, and recognise when a broker is not worth running

You need [asynchronous communication](https://sanoy24.github.io/system-design-academy-site/async-communication/index.md), which explains why services send messages at all, and [delivery and idempotency](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md), which explains why a message can arrive twice.

## A restaurant kitchen

A waiter clips a ticket to the rail above the kitchen counter and goes back to the tables. Several cooks take tickets from the rail. Each ticket goes to **one** cook, or two people would make the same soup. A cook keeps the ticket beside the stove and throws it away only when the plate is out. A cook who has to leave puts it back for someone else. If tickets arrive faster than cooks finish them, the rail fills up, and a longer rail cooks nothing.

The comparison is weak in two ways. A kitchen can see that a cook has fainted, while a broker sees only a network connection. And a cook can see a half made soup, while a second consumer often cannot tell whether the first already sent the email.

## The broker and the queue

A **message** is a piece of data with a few labels attached. A **producer** (also called a publisher) is a program that sends messages. A **consumer** is a program that receives and handles them. A **queue** is an ordered list of messages that the broker keeps, with a name. Messages join at the back and leave from the front.

```mermaid
flowchart TB
  P["Producer"] --> E["Exchange"]
  E --> Q["Queue"]
  Q --> A["Consumer A"]
  Q --> B["Consumer B"]
```

1. The producer **publishes** a message to an **exchange**, the part of the broker that decides which queues get it.
2. The exchange puts it into the queue, and the producer can forget about it.
3. The broker **pushes** messages to the consumers that have **subscribed** to the queue. They do not keep asking.
4. When several consumers subscribe to one queue, each message goes to **one of them**, in turn. These are **competing consumers**, and the queue is a **work queue**.

So the shop's workers need no "taken" marks. To handle more, start another.

Order is only partly kept. A queue hands messages out [in the order they were added, but several consumers can change the order in which they finish](https://www.rabbitmq.com/docs/queues) ([ordering and delivery](https://sanoy24.github.io/system-design-academy-site/ordering-delivery/index.md)). `basic.get`, which asks for one message at a time, is **polling**, and RabbitMQ calls it [highly inefficient compared with long lived consumers](https://www.rabbitmq.com/docs/consumers).

## The life of a message

The broker cannot know that the work is done unless it is told. So a delivered message is not removed at once.

```mermaid
stateDiagram-v2
  [*] --> Ready: published
  Ready --> Unacked: delivered
  Unacked --> Gone: ack
  Unacked --> Ready: requeue or close
  Unacked --> Gone: reject, no requeue
  Gone --> [*]
```

1. A new message is **ready**: it waits in the queue for a consumer.
2. The broker delivers it, and it becomes **unacked** (short for unacknowledged). It belongs to one consumer. The broker still keeps it.
3. The consumer does the work and sends an **acknowledgement**, or **ack**. Only now does the broker delete the message.
4. If the consumer's channel or connection closes first, the broker [puts every unacked message back in the queue](https://www.rabbitmq.com/docs/confirms). It is ready again for someone else.

The message now carries a **redelivered** flag, which says that [it was delivered before and then requeued](https://www.rabbitmq.com/docs/consumers). The flag does **not** say the work was done. The first consumer may have sent the email and died before its ack, or died before it started. Your handler must be [idempotent](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md): handling a message twice must have the same effect as handling it once.

Every delivery has a number, the **delivery tag**, which you send back to say which message you mean. A tag [is valid only on the channel that received it](https://www.rabbitmq.com/docs/confirms) (a channel is a session inside a connection, explained below). Acknowledging a tag twice, or one the channel never received, is an error: the broker [closes the channel](https://www.rabbitmq.com/docs/confirms) with `PRECONDITION_FAILED - unknown delivery tag`.

### Automatic or manual acknowledgement

| Mode | The broker forgets a message | If the consumer dies |
|---|---|---|
| Automatic | When it sends it | The message is lost |
| Manual, ack after the work | When the ack arrives | It is delivered again |

Automatic mode is [the fastest](https://www.rabbitmq.com/docs/confirms), and it is [at-most-once](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md): no duplicates, possible loss. It suits data you can afford to lose, such as a temperature reading that will be replaced in a second. Manual acknowledgement after the work is at-least-once, for anything that matters.

A trap lies between them: manual mode with the ack sent **before** the work costs as much as manual and protects as little as automatic.

### Saying no

A consumer that cannot handle a message can say so. `basic.reject` refuses one message. `basic.nack` is a RabbitMQ extension that does the same and [can refuse several at once](https://www.rabbitmq.com/docs/confirms). Both take a `requeue` setting.

- `requeue=False` removes the message from the queue. It is thrown away, or sent to a **dead-letter queue** if one is set up ([how that works](https://sanoy24.github.io/system-design-academy-site/failure-handling/index.md)).
- `requeue=True` puts it back. It returns to [its old position if possible, or else closer to the head of the queue](https://www.rabbitmq.com/docs/confirms). It does not go to the back.

That position matters. A **poison message** is one that fails every time, for example because its data breaks the code. Requeued, it is next in line again. It blocks what is behind it, or bounces between consumers in a [requeue/redelivery loop](https://www.rabbitmq.com/docs/confirms). A classic queue, the default type, [has no built-in handling for it](https://www.rabbitmq.com/docs/quorum-queues). A quorum queue (explained below) has a **delivery limit**, [20 by default](https://www.rabbitmq.com/docs/quorum-queues), after which the message is dead-lettered or dropped.

There is a surprise in the current version. In a quorum queue a requeue with `basic.reject` [counts towards the limit, and one with `basic.nack` does not](https://www.rabbitmq.com/docs/quorum-queues). A closed connection counts too. So the same poison message stops after a few tries or loops for ever, depending on which of two similar methods your code calls. The program `poison.py` below shows it.

### The consumer that never answers

A consumer may stay connected and never ack, because of an endless loop. A quorum queue takes the message back after a **delivery acknowledgement timeout**, [30 minutes by default](https://www.rabbitmq.com/docs/consumers). From RabbitMQ 4.3 this [applies only to quorum queues](https://www.rabbitmq.com/docs/consumers): a classic queue waits as long as the consumer stays connected.

## Prefetch: how much each consumer holds

The broker pushes. How many messages may it push to one consumer before an ack comes back? That limit is the **prefetch** count, set with `basic.qos`. In AMQP 0-9-1, [zero means no limit](https://www.rabbitmq.com/docs/confirms).

Without a limit, the broker deals messages out in turns as fast as it can, and they wait inside the consumers. With one consumer four times slower than the other, each gets half. The fast one finishes and sits idle while messages wait inside the slow one. A new third consumer gets none of them, because they are no longer ready.

With prefetch 1, a consumer gets its next message only after it acks. The fast consumer asks more often and so does more.

So why not always 1? Because every message then costs a **round trip**: the ack travels to the broker and the next message travels back, and the consumer waits meanwhile. Say the work takes 2 ms and the round trip 4 ms (example figures).

- Prefetch 1: one message every 6 ms, about **167** a second. The consumer is idle two thirds of the time.
- Prefetch 3: the next message is already there when the work ends, so up to **500** a second.

A consumer needs about `1 + round trip / work time` messages to stay busy, here 1 + 4 / 2 = 3. Add a little for unevenness, and measure.

| Situation | Prefetch | Why |
|---|---|---|
| Long jobs, seconds or more | 1 | The round trip is nothing beside the job |
| Very short jobs, fast handler | Tens to hundreds | Round trips would dominate |
| Uneven consumers | Small | Keeps work where it can be done |

RabbitMQ's documentation says values [from 100 to 300 usually give the best throughput, and 1 is the most conservative](https://www.rabbitmq.com/docs/confirms). It is a range for short jobs: a high prefetch means more to redeliver and more memory in the consumer.

Two limits. Prefetch has **no effect with automatic acknowledgement**, because there are no acks to count. And set it for each consumer: the older per channel setting is [deprecated and off by default from RabbitMQ 4.3](https://www.rabbitmq.com/docs/consumer-prefetch).

## When the queue grows

The number of messages that are waiting is the **backlog**, or queue depth. Two numbers decide what it does.

- The **arrival rate**: messages published each second.
- The **capacity**: the most the consumers can finish each second. With `n` consumers that each take `s` seconds per message, one at a time, it is `n / s`.

If arrivals are below capacity, the backlog stays near zero. If they are above it, the backlog grows by the difference, every second, for as long as that lasts.

Take 4 consumers that each need 200 ms per message. The capacity is 4 / 0.2 = **20** a second. Normal traffic is 15 a second, so the queue is nearly empty. Then a sale brings 50 a second for 10 minutes.

- Growth during the sale: 50 − 20 = 30 a second, so after 600 s the backlog is **18,000**.
- The last message to arrive in the sale waits about 18,000 / 20 = **900 s**, or 15 minutes.
- After the sale, arrivals are 15 again. The queue drains at only 20 − 15 = 5 a second. That takes 18,000 / 5 = **3,600 s**, a full hour.

A 10 minute sale left the queue behind for 70 minutes. Drain time depends on the **spare** capacity, not the total.

With 4 more consumers from the end of the sale, spare capacity is 40 − 15 = 25, and the backlog is gone in 720 s, or 12 minutes. This works only if the consumers are the real limit. If they all wait for one slow database, eight finish no more than four did.

**A queue does not add capacity.** It turns "refused now" into "done later", a gain only if later is still useful. A password reset email 15 minutes late has often failed already. [Latency and throughput](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md) explains why waiting grows sharply near full use, and [retries and backpressure](https://sanoy24.github.io/system-design-academy-site/failure-handling/index.md) what to do when a backlog must not grow.

## Exchanges, bindings and routing keys

An exchange is a small router, and it is why producers need not know who listens.

A **binding** is a rule that connects an exchange to a queue. Each message is published with a **routing key**, a short text such as `order.paid`. The exchange compares the key with its bindings.

| Exchange type | Sends a copy to queues whose binding |
|---|---|
| Direct | has a binding key exactly equal to the routing key |
| Topic | has a pattern that matches the routing key |
| Fanout | exists at all (the key is ignored) |
| Headers | [matches the headers](https://www.rabbitmq.com/docs/exchanges), not the key |

In a **topic** pattern, words are separated by dots. `*` [stands for exactly one word and `#` for zero or more](https://www.rabbitmq.com/docs/exchanges). So `order.*` matches `order.paid` but not `order.paid.eu`, and `order.#` matches both, and also plain `order`. **Fanout** exchanges [copy every message to every bound queue](https://www.rabbitmq.com/docs/exchanges).

There is one special exchange, the **default exchange**, whose name is the empty string. It [always exists, and every queue is bound to it under the queue's own name](https://www.rabbitmq.com/docs/exchanges). Publishing to it with the key `emails` puts the message into the queue `emails`. An exchange is still doing the routing.

```mermaid
flowchart TB
  P["Order service"] --> X["Topic exchange: orders"]
  X -->|"order.paid"| B["Queue: billing"]
  X -->|"order.#"| A["Queue: audit"]
```

1. The order service publishes `order.paid` to the exchange `orders`.
2. The key equals the first binding and matches `order.#`, so **both** queues get their own copy.
3. `order.cancelled` matches only the second, so only audit gets it.
4. A third queue can be bound next month without changing the order service.

### A message that goes nowhere

If no binding matches, the message is **unroutable**. By default the broker [throws it away, or passes it to an alternate exchange if one is configured](https://www.rabbitmq.com/docs/publishers) (a second exchange that catches what the first could not place). A typing mistake in a routing key can therefore lose every message without any error.

To be told, publish with the **mandatory** flag. The broker then [sends an unroutable message back to the publisher](https://www.rabbitmq.com/docs/publishers), which needs a handler for returned messages.

Do not confuse this with **publisher confirms**, the broker's answer to the producer (below). For an unroutable message the broker [still sends a confirm](https://www.rabbitmq.com/docs/confirms), after the returned message if `mandatory` is set. A confirm does not mean that any queue has the message.

## Work queues and publish and subscribe

The two patterns differ in one thing: how many queues there are.

- **Work queue**: one queue, many consumers. Each message is handled **once**, by whichever is free. Used to share a job: resize these images.
- **Publish and subscribe** (**pub/sub**): one queue **for each subscriber**, all bound to the same exchange. Each subscriber gets **every** message. Used to announce a fact: an order was paid.

They combine. The billing service has one queue and three consumer processes. Billing receives every order event, and the three processes share them.

A subscriber is one of two kinds, and the difference decides what happens while it is away.

- A **durable subscriber** has a queue with a fixed name that stays when the program stops. Messages collect in it, and the program reads them when it returns. Email, billing and audit need this.
- A **temporary subscriber** has a queue that belongs to its connection. The client asks for an **exclusive** queue with an empty name, the broker invents a name, and the queue is deleted when the connection closes. A live dashboard needs this.

The second kind **misses** everything published while it was away, and nothing tells it so. An exchange stores nothing: it copies into the queues bound at that moment. If a new or returning subscriber must see the past, it needs a queue that was already there, or a log that keeps history ([Kafka](https://sanoy24.github.io/system-design-academy-site/kafka/index.md)). [Real-time delivery](https://sanoy24.github.io/system-design-academy-site/realtime/index.md) warned of the same in relays.

## Surviving a restart

A broker stops, for an upgrade or a crash. For a message to be there afterwards, three things must be true.

| Requirement | What it protects | Set by |
|---|---|---|
| The queue is **durable** | The queue itself | Declaring it `durable=True` |
| The message is **persistent** | The message on disk | Publishing with delivery mode 2 |
| The broker **confirmed** it | Your knowledge that it is safe | Publisher confirms |

A durable queue does **not** make its messages persistent. In a durable classic queue, [messages published as transient are discarded during recovery](https://www.rabbitmq.com/docs/queues).

**Publisher confirms** are the acknowledgement in the other direction. The producer turns them on for a channel, and the broker answers each publish with `basic.ack`, or with `basic.nack` if it failed. For a persistent message in a durable queue, the ack [is sent after the message is written to disk](https://www.rabbitmq.com/docs/confirms). Without confirms, a node [can lose persistent messages if it fails before writing them](https://www.rabbitmq.com/docs/confirms), and the producer never learns of it.

If the connection breaks before the confirm arrives, the producer does not know whether the message was stored. It has to publish again, and so there may be two copies. This is the same [unknown outcome](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md) as for any network call.

Declare your exchanges durable too, or they are gone after a restart. Transient queues that are not exclusive, once common, are [deprecated and cannot be declared by default from RabbitMQ 4.3](https://www.rabbitmq.com/docs/queues). Use a durable queue, or an exclusive one.

### Classic and quorum queues

A lost disk, or a machine that stays down, needs copies on more than one machine.

A **classic queue** is [the default type](https://www.rabbitmq.com/docs/classic-queues) and is not replicated: it lives on one node of a cluster. A **quorum queue** keeps copies on several nodes and agrees on their content with [the Raft consensus algorithm](https://www.rabbitmq.com/docs/quorum-queues) ([Raft](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md)). It confirms once [a majority of its copies has accepted it](https://www.rabbitmq.com/docs/confirms), and it [persists every message, whatever the delivery mode](https://www.rabbitmq.com/docs/quorum-queues).

With the usual three copies, one node can fail. With one node, as in this chapter's programs, a quorum queue has one copy and **no** replication. The documentation says quorum queues [are not for temporary queues, the lowest latency, or very long backlogs](https://www.rabbitmq.com/docs/quorum-queues). "Mirrored" classic queues, found in older advice, [were removed in RabbitMQ 4.0](https://www.rabbitmq.com/docs/quorum-queues).

## Connections and channels

A **connection** is one TCP connection to the broker, with a login. Opening it costs round trips, so keep it open. A **channel** is a lightweight session inside it. Many channels [share one TCP connection](https://www.rabbitmq.com/docs/channels), and publishing, consuming and acknowledging all happen on a channel.

- A common arrangement is [a channel for each thread or process](https://www.rabbitmq.com/docs/channels).
- A protocol error, such as a wrong delivery tag or [a queue declared again with different settings](https://www.rabbitmq.com/docs/queues), closes the **channel**. Its unacked messages are requeued.
- Channels that are opened and never closed [in time exhaust the broker](https://www.rabbitmq.com/docs/channels).
- Both sides send small **heartbeat** messages to notice a dead peer. [After two missed heartbeats](https://www.rabbitmq.com/docs/heartbeats) the peer is considered unreachable and the connection is closed, and unacked messages return to their queues.

Client libraries differ in what they allow between threads. This chapter uses `pika.Connection` from pika 1.5, which [is safe to use from several threads](https://pika.readthedocs.io/en/stable/faq.html). Most examples on the internet use `BlockingConnection`, which is not, and which [is deprecated and will be removed in Pika 2.0](https://pika.github.io/pika/latest/modules/adapters/blocking/). With it, a long job also stalls the heartbeats, so the broker may close the connection in the middle of the job.

## How the broker protects itself

A broker can run out of memory or disk. RabbitMQ raises an **alarm** when memory passes a threshold, [by default 60% of available RAM](https://www.rabbitmq.com/docs/memory), or free disk falls below a limit, [by default 50 MB](https://www.rabbitmq.com/docs/disk-alarms), which is very small for production. Then it [blocks connections that publish](https://www.rabbitmq.com/docs/alarms), while connections that only consume [keep receiving](https://www.rabbitmq.com/docs/alarms), so that queues can drain.

To a producer this looks like a broker that stopped answering. If the producer is a web server, request threads pile up behind hanging publishes. Limit how long a publish may wait.

A queue can also have a **length limit**, in messages or bytes. When it is full, the broker [drops or dead-letters the oldest messages](https://www.rabbitmq.com/docs/maxlength) by default. With the `reject-publish` setting it [refuses the newest ones and tells the publisher with a `basic.nack`](https://www.rabbitmq.com/docs/maxlength), if confirms are on. Choose deliberately which data you would rather lose.

## Watching a queue

A queue hides trouble: producers succeed while consumers fail. Watch four numbers for each queue.

| Number | What it tells you | Alarm when |
|---|---|---|
| Ready (depth) | Work not started | It keeps growing |
| Age of the oldest message | How late you are | It passes what users accept |
| Unacked | Work in progress | It stays high, nothing finishes |
| Consumers | Who is listening | It is zero |

Age is often the best: a depth of 10,000 is seconds at one rate and hours at another. Watch dead-letter queues too. RabbitMQ has a **management** web interface, and its documentation recommends [Prometheus and Grafana](https://www.rabbitmq.com/docs/monitoring) for long term monitoring.

## Watch the queue work

This visualizer models a classic queue with publisher confirms. The network takes no time in it, so you see only queueing and acknowledgements.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/message-queues/*

Predict, then try. **Reset** between items, and use **Step**, not Play, to follow one story.

1. **Look at: Backlog**, Consumers 1, **Start stream** (2 messages a second, 1 s of work). What does ready do? Then try 2 and 3 consumers. (With one, it grows and the stream stops at 30 unfinished. With more, it stays 0.)
2. **Crashes**, **Send 10**, **Crash** C1. Which messages return? (1 and 3, marked redelivered. C2 finishes all 10.)
3. **Crashes**, **Crash after work** on C1, **Send 10**. (One message is done twice.)
4. **Crashes**, **Acknowledge: On delivery**, **Send 10**, **Crash** C1. (5 are lost.)
5. **Prefetch**, No limit, **Send 10**. (5 each, and fast C1 is soon idle.) With prefetch 1? (8 and 2.)
6. **Pub/sub**, One queue, **Send 1**: one consumer gets it. With **Fanout**, both get a copy.

## Build it

### Routing in plain Python

This needs no broker. `route.py` implements direct, topic and fanout routing:

```python
def topic_match(pattern, key):
    """'*' is exactly one word, '#' is zero or more words."""
    p, k = pattern.split("."), key.split(".")

    def match(i, j):
        if i == len(p):
            return j == len(k)
        if p[i] == "#":
            return any(match(i + 1, n) for n in range(j, len(k) + 1))
        if j < len(k) and p[i] in ("*", k[j]):
            return match(i + 1, j + 1)
        return False

    return match(0, 0)


def route(kind, bindings, key):
    """bindings is a list of (queue name, binding key)."""
    queues = []
    for queue, binding in bindings:
        hit = (kind == "fanout"
               or (kind == "direct" and binding == key)
               or (kind == "topic" and topic_match(binding, key)))
        if hit and queue not in queues:
            queues.append(queue)
    return queues


BINDINGS = [
    ("billing", "order.paid"),
    ("warehouse", "order.*"),
    ("audit", "order.#"),
    ("eu-report", "*.*.eu"),
]

for key in ("order.paid", "order.paid.eu", "user.created"):
    print(f"key {key!r}")
    for kind in ("direct", "topic"):
        found = ", ".join(route(kind, BINDINGS, key)) or "nobody"
        print(f"   {kind:6} -> {found}")
```

```text
key 'order.paid'
   direct -> billing
   topic  -> billing, warehouse, audit
key 'order.paid.eu'
   direct -> nobody
   topic  -> audit, eu-report
key 'user.created'
   direct -> nobody
   topic  -> nobody
```

`nobody` is not an error: the message would be dropped in silence.

### Start a broker

You need Docker and Python 3.10 or newer. Start RabbitMQ 4, listening only on your own computer:

```bash
docker run -d --name rabbit -p 127.0.0.1:5672:5672 \
  -p 127.0.0.1:15672:15672 rabbitmq:4-management
```

Port 5672 is for your programs. Port 15672 is the management page: open `http://127.0.0.1:15672` and log in as `guest` with password `guest`. Never put a broker with that password on a network. Give it half a minute to start.

Then make a virtual environment and install the client:

```bash
python -m venv venv
source venv/bin/activate          # macOS and Linux
# venv\Scripts\activate           # Windows
python -m pip install "pika>=1.5,<2"
```

All programs below share one helper file. Save it as `rabbit.py` in the same folder:

```python
"""Helpers for the programs of this chapter."""
import queue

import pika

PARAMS = pika.ConnectionParameters("127.0.0.1")   # guest/guest, 5672


def connect():
    return pika.Connection(PARAMS)       # safe to use from threads


class Publisher:
    """A channel with publisher confirms, one message at a time."""

    def __init__(self, conn):
        self.channel = conn.channel()
        self.answers = queue.Queue()
        self.returned = []
        self.channel.confirm_delivery(self.answers.put)
        self.channel.add_on_return_callback(
            lambda *args: self.returned.append(args))

    def publish(self, exchange, key, body, **options):
        before = len(self.returned)
        self.channel.basic_publish(exchange, key, body, **options)
        answer = self.answers.get(timeout=10).method
        if isinstance(answer, pika.spec.Basic.Nack):
            raise RuntimeError("the broker refused the message")
        if len(self.returned) > before:
            return "returned"
        return "confirmed"


def subscribe(channel, name, prefetch):
    """Start a consumer. Its deliveries collect in a local queue."""
    inbox = queue.Queue()
    channel.basic_qos(prefetch_count=prefetch)
    channel.basic_consume(
        name, lambda ch, method, props, body:
        inbox.put((method, body.decode())))
    return inbox


def ready(channel, name):
    """How many messages wait in the queue."""
    reply = channel.queue_declare(name, passive=True)
    return reply.method.message_count
```

`Publisher.publish` waits for an answer after every message, which is simple and slow. Real producers send many and match the answers as they arrive. Python's `queue` module only passes values between threads.

### A consumer dies

`crash.py` publishes three persistent messages. Consumer A takes one and dies without an ack. Then B takes over.

```python
import pika

from rabbit import Publisher, connect, ready, subscribe

QUEUE = "lesson.crash"

conn = connect()
publisher = Publisher(conn)
ch = publisher.channel
ch.queue_delete(QUEUE)
ch.queue_declare(QUEUE, durable=True)
persistent = pika.BasicProperties(delivery_mode=2)
for n in (1, 2, 3):
    publisher.publish("", QUEUE, f"email {n}", properties=persistent)
print("published 3, the broker confirmed each one")


def show(who, method, body):
    print(f"{who} got {body!r}, tag {method.delivery_tag}, "
          f"redelivered={method.redelivered}")


a = connect()
method, body = subscribe(a.channel(), QUEUE, 1).get(timeout=5)
show("A", method, body)
print("A dies before it sends the ack")
a.close()                        # no ack was sent

channel = conn.channel()
inbox = subscribe(channel, QUEUE, 1)
for _ in range(3):
    method, body = inbox.get(timeout=5)
    show("B", method, body)
    channel.basic_ack(method.delivery_tag)
print("ready now:", ready(ch, QUEUE))
channel.close()
ch.queue_delete(QUEUE)
conn.close()
```

```text
published 3, the broker confirmed each one
A got 'email 1', tag 1, redelivered=False
A dies before it sends the ack
B got 'email 1', tag 1, redelivered=True
B got 'email 2', tag 2, redelivered=False
B got 'email 3', tag 3, redelivered=False
ready now: 0
```

Email 1 came back ahead of 2 and 3, and only it has the flag. Both consumers saw "tag 1", because a tag counts deliveries on one channel and is not an ID of the message. Put your own ID in the message for [deduplication](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md#the-inbox-remember-what-you-have-handled).

### Prefetch, measured

`prefetch.py` runs a fast and a slow consumer on one queue, first without a limit and then with prefetch 1. `time.sleep` stands for the work.

```python
import queue
import time

from rabbit import Publisher, connect

QUEUE = "lesson.prefetch"
WORK = {"fast": 0.10, "slow": 0.46}      # seconds for one message
TOTAL = 10


def run(prefetch):
    conn = connect()
    publisher = Publisher(conn)
    publisher.channel.queue_delete(QUEUE)
    publisher.channel.queue_declare(QUEUE, durable=True)

    got = {name: [] for name in WORK}
    finished = queue.Queue()

    def consumer(name):
        def handle(channel, method, props, body):
            got[name].append(int(body))
            time.sleep(WORK[name])                   # "the work"
            channel.basic_ack(method.delivery_tag)
            finished.put(name)

        channel = conn.channel()   # each channel has its own thread
        if prefetch:
            channel.basic_qos(prefetch_count=prefetch)
        channel.basic_consume(QUEUE, handle)

    for name in WORK:              # fast subscribes first
        consumer(name)

    start = time.perf_counter()
    for n in range(1, TOTAL + 1):
        publisher.publish("", QUEUE, str(n))
    for _ in range(TOTAL):
        finished.get(timeout=30)
    elapsed = time.perf_counter() - start

    print(f"prefetch {prefetch or 'no limit'}")
    for name, items in got.items():
        print(f"   {name}: {len(items):2} messages {items}")
    print(f"   all done after {elapsed:.1f} s")
    publisher.channel.queue_delete(QUEUE)
    conn.close()


run(0)
run(1)
```

One run. The times vary a little with the machine:

```text
prefetch no limit
   fast:  5 messages [1, 3, 5, 7, 9]
   slow:  5 messages [2, 4, 6, 8, 10]
   all done after 2.3 s
prefetch 1
   fast:  8 messages [1, 3, 4, 5, 6, 8, 9, 10]
   slow:  2 messages [2, 7]
   all done after 0.9 s
```

Without a limit, the broker dealt the messages like cards, and the job ended when the slow consumer had done five, 5 × 0.46 = 2.3 s. With prefetch 1 the fast one took eight. Same code, one setting.

### A poison message

`poison.py` publishes a broken order and then a good one. The handler rejects the broken one with requeue every time. It stops after eight deliveries.

```python
import queue

from rabbit import Publisher, connect, subscribe

conn = connect()
publisher = Publisher(conn)

for kind in ("classic", "quorum"):
    name = f"lesson.poison.{kind}"
    publisher.channel.queue_delete(name)
    args = {"x-queue-type": kind}
    if kind == "quorum":
        args["x-delivery-limit"] = 3      # the default is 20
    publisher.channel.queue_declare(
        name, durable=True, arguments=args)
    publisher.publish("", name, "broken order")
    publisher.publish("", name, "good order")

    channel = conn.channel()
    inbox = subscribe(channel, name, 1)
    seen = []
    while len(seen) < 8:
        try:
            method, body = inbox.get(timeout=2)
        except queue.Empty:
            break
        seen.append(body.split()[0])
        if body == "broken order":        # the handler always fails
            channel.basic_reject(method.delivery_tag, requeue=True)
        else:
            channel.basic_ack(method.delivery_tag)
    print(f"{kind:8}", " ".join(seen))
    channel.close()
    publisher.channel.queue_delete(name)
conn.close()
```

```text
classic  broken broken broken broken broken broken broken broken
quorum   broken broken broken broken good
```

In the classic queue the good order is **never** delivered, because the broken one returns to the head each time. The quorum queue gave it four tries (the first and three returns), removed it, and delivered the good one. With no dead-letter queue here, the broken order is gone.

### Publish and subscribe

`pubsub.py` has two durable subscribers, `email` for paid orders and `audit` for all orders, and one temporary "live screen". The screen is switched off for a while.

```python
import time

from rabbit import Publisher, connect, ready

EXCHANGE = "lesson.orders"
conn = connect()
publisher = Publisher(conn)
ch = publisher.channel
for name in ("lesson.email", "lesson.audit"):
    ch.queue_delete(name)
ch.exchange_delete(EXCHANGE)
ch.exchange_declare(EXCHANGE, exchange_type="topic", durable=True)

# Durable subscribers: a named queue that outlives the program.
for name, key in (("lesson.email", "order.paid"),
                  ("lesson.audit", "order.#")):
    ch.queue_declare(name, durable=True)
    ch.queue_bind(name, EXCHANGE, routing_key=key)


def live_screen():
    """A temporary subscriber: its queue dies with its connection."""
    screen = connect()
    channel = screen.channel()
    queue = channel.queue_declare("", exclusive=True).method.queue
    channel.queue_bind(queue, EXCHANGE, routing_key="order.#")
    return screen, channel, queue


def publish(key, mandatory=True):
    result = publisher.publish(
        EXCHANGE, key, key, mandatory=mandatory)
    print(f"published {key!r}: {result}")


screen, channel, queue = live_screen()
publish("order.created")
print("   the screen has", ready(channel, queue))
screen.close()                       # the screen is switched off
time.sleep(1)                        # let the broker remove its queue

publish("order.paid")
screen, channel, queue = live_screen()   # and on again
publish("order.shipped")
print("   the screen has", ready(channel, queue))
screen.close()
time.sleep(1)

for name in ("lesson.email", "lesson.audit"):
    print(f"{name} holds {ready(ch, name)}")

publish("payment.failed")                    # nothing is bound
publish("payment.failed", mandatory=False)

for name in ("lesson.email", "lesson.audit"):
    ch.queue_delete(name)
ch.exchange_delete(EXCHANGE)
conn.close()
```

```text
published 'order.created': confirmed
   the screen has 1
published 'order.paid': confirmed
published 'order.shipped': confirmed
   the screen has 1
lesson.email holds 1
lesson.audit holds 3
published 'payment.failed': returned
published 'payment.failed': confirmed
```

The screen was off during `order.paid`, and afterwards held only `order.shipped`. The audit queue had no consumer and still holds all three. With `mandatory`, the unroutable message is returned. Without it the broker says "confirmed" and throws it away.

The `sleep` lets the broker finish deleting the screen's queue. A publish that lands during a deletion may get a `nack`, which a producer must handle.

### What survives a restart

`restart.py` publishes one message into each of three durable queues, restarts the broker, and counts. It runs `docker restart rabbit`; if your container has another name, set the variable `RABBIT_CONTAINER`.

```python
import os
import subprocess
import time

import pika

from rabbit import Publisher, connect, ready

CONTAINER = os.environ.get("RABBIT_CONTAINER", "rabbit")
CASES = [  # queue, type, delivery mode (1 transient, 2 persistent)
    ("lesson.restart.a", "classic", 2),
    ("lesson.restart.b", "classic", 1),
    ("lesson.restart.c", "quorum", 1),
]


def connect_again(seconds=60):
    end = time.monotonic() + seconds
    while True:
        try:
            return connect()
        except Exception:              # the broker is still starting
            if time.monotonic() > end:
                raise
            time.sleep(1)


conn = connect()
publisher = Publisher(conn)
for name, kind, mode in CASES:
    publisher.channel.queue_delete(name)
    publisher.channel.queue_declare(
        name, durable=True, arguments={"x-queue-type": kind})
    props = pika.BasicProperties(delivery_mode=mode)
    publisher.publish("", name, "order 17", properties=props)
print("3 messages published and confirmed")
conn.close()

print("restarting the broker...")
subprocess.run(["docker", "restart", CONTAINER], check=True,
               capture_output=True)
conn = connect_again()
channel = conn.channel()
for name, kind, mode in CASES:
    word = "persistent" if mode == 2 else "transient"
    print(f"durable {kind} queue, {word} message: "
          f"{ready(channel, name)} left")
    channel.queue_delete(name)
conn.close()
```

```text
3 messages published and confirmed
restarting the broker...
durable classic queue, persistent message: 1 left
durable classic queue, transient message: 0 left
durable quorum queue, transient message: 1 left
```

All three were confirmed, and one is gone. For a transient message, a confirm only means that the broker has it now.

### Watching from outside

This lists each queue's counts. The programs delete their queues, so comment out a `queue_delete` first:

```bash
docker exec rabbit rabbitmqctl list_queues \
  name messages_ready messages_unacknowledged consumers
```

Message age needs a timestamp set by the publisher. When you are done, remove the broker with `docker rm -f -v rabbit`.

### Now build a broker

Writing a small broker, one tested step at a time, shows why one behaves this way.

*Lab for this chapter: https://sanoy24.github.io/system-design-academy-site/lab/message-queue/index.md*

## Worked example

A photo site lets users upload pictures. For each upload it must create thumbnails (small copies), scan the file for malware, and update a search index. Take these as example numbers: 30 uploads a second at the daily peak, thumbnails 0.4 s, scan 1.5 s, index 0.05 s.

**Topology.** The upload service publishes `photo.uploaded`, with the photo's ID and address, to a topic exchange. The picture stays in [object storage](https://sanoy24.github.io/system-design-academy-site/object-storage/index.md), because brokers are for small messages. Three durable queues are bound: `thumbs`, `scan` and `index`. A later face detection service adds a fourth, and the upload service does not change.

**Consumers needed.** Capacity is `n / s`, so `n` must exceed `rate × s`.

| Queue | rate × s | Consumers | Spare per second |
|---|---|---|---|
| thumbs | 30 × 0.4 = 12 | 18 | 45 − 30 = 15 |
| scan | 30 × 1.5 = 45 | 60 | 40 − 30 = 10 |
| index | 30 × 0.05 = 1.5 | 3 | 60 − 30 = 30 |

The extra consumers drain a backlog. If the scanner stops for 5 minutes at peak, the backlog is 30 × 300 = 9,000. With 10 spare a second it drains in 900 s, or 15 minutes. With exactly 45 consumers it would **never** drain while the peak lasts, and every new photo would wait about 5 minutes (9,000 / 30 = 300 s).

**Prefetch.** Scans take 1.5 s, so a round trip of a few milliseconds does not matter: prefetch 1. Index writes take 50 ms. With a 2 ms round trip, `1 + 2 / 50` is barely above 1, so a prefetch of 2 is plenty.

**Safety.** Confirms, persistent messages, and quorum queues on three nodes, because a lost event means a photo that is never scanned. A delivery limit and a dead-letter queue stop a corrupt file from looping. Thumbnails are named after the photo ID, so doing the work twice overwrites the same file, with no inbox needed.

**The gap that remains.** The upload service saves to its database and then publishes, and can die between the two. Fixing that takes the [transactional outbox](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md).

**Alarms.** Age of the oldest message on `scan` over 5 minutes, anything in a dead-letter queue, no consumers on any queue.

## Trade-offs

A broker gives you buffering, work sharing and fan-out. It costs a server to run and monitor, a second place where data lives, repeated deliveries, and results that arrive later.

**Do without one** when the caller needs the answer now, or the volume is small. A database table polled with `SELECT ... FOR UPDATE SKIP LOCKED` ([row locks](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md)) is often enough, and the job is saved in the same transaction as the data. Move to a broker when several services need the same messages, polling load hurts, or you need routing and flow control.

| Tool | Delivery | Good at | Pays with |
|---|---|---|---|
| RabbitMQ queue | Pushed, acked | Work queues, flexible routing | You run it |
| Amazon SQS | Polled, visibility timeout | No servers to run | No routing by itself |
| Redis pub/sub | Pushed, no ack | Fast live notices | Loses messages |
| Redis streams | Read and ack | History, consumer groups | Limited by memory |

**Amazon SQS** is a queue run as a service. Your consumer asks for messages, and with **long polling** can wait [up to 20 seconds](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-short-and-long-polling.html) for one. No state is tied to a connection. A received message is hidden for the **visibility timeout**, [30 seconds by default](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-visibility-timeout.html), and unless the consumer deletes it, it [becomes visible again](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-visibility-timeout.html). So a job longer than the timeout runs twice unless the consumer extends it. For pub/sub, an Amazon SNS topic [sends a copy to each subscribed SQS queue](https://docs.aws.amazon.com/sns/latest/dg/sns-sqs-as-subscriber.html).

**Redis pub/sub** has no queue. It is [at-most-once](https://redis.io/docs/latest/develop/pubsub/): a subscriber that is disconnected loses the message for ever. That suits a live hint, not an order. **Redis streams** store entries, and their [consumer groups give each entry to a different consumer](https://redis.io/docs/latest/develop/data-types/streams/), with acknowledgements ([Redis](https://sanoy24.github.io/system-design-academy-site/redis/index.md)).

A log keeps messages after they are read, so a new consumer can replay them ([event streaming](https://sanoy24.github.io/system-design-academy-site/kafka/index.md)).

## In real systems

**Indeed** described a job application pipeline on RabbitMQ handling [more than 1.5 million applications a day, and the delay queue it built](https://engineering.indeedblog.com/blog/2017/06/delaying-messages/). Failed messages return to the head of a queue, and serious trouble starts when such messages outnumber the consumer threads: everything behind them backs up. A delay queue sets a failed message aside and brings it back later.

**Celery**, a popular Python task queue, can use RabbitMQ. By default its workers [acknowledge a task just before running it](https://docs.celeryq.dev/en/stable/userguide/tasks.html), so that a task which already started is never run again. That is at-most-once: a worker that dies in the middle loses the task. The `acks_late` option moves the ack to after the task, for tasks safe to repeat. Check this default in every task library you adopt.

**OpenStack**, software for private clouds, puts [a broker, RabbitMQ by default, between the parts of its compute service Nova](https://docs.openstack.org/nova/latest/reference/rpc.html), both for one way messages and for [request and reply](https://sanoy24.github.io/system-design-academy-site/async-communication/index.md).

## Common mistakes

**Acknowledging on delivery, or before the work.** A crash loses what the consumer held.

**Unlimited prefetch.** A slow consumer collects messages that idle ones cannot take.

**Requeueing every failure.** A poison message returns to the head again and again.

**Trusting a durable queue or a confirm alone.** Data can be lost, or never reach a queue.

**Adding a queue to fix a permanent overload.** It grows until an alarm blocks producers.

**Watching only the servers.** The broker is healthy while the oldest message is days old.

## Exercises

### 1. Size the drain

Messages arrive at 80 a second. Each consumer needs 100 ms per message. There are 10 consumers. The consumers are down for 3 minutes. How long until the backlog is gone? How many consumers would empty it in 2 minutes?

<details><summary>Solution</summary>

The backlog is 80 × 180 = 14,400. Capacity is 10 / 0.1 = 100 a second, so spare capacity is 20, and draining takes 14,400 / 20 = **720 s**, 12 minutes.

To drain in 120 s you need spare capacity of 14,400 / 120 = 120 a second, so a capacity of 200: **20 consumers**. This assumes the database behind them can take 200 operations a second. Check that before you scale.

</details>

### 2. Nack instead of reject

In `poison.py`, replace `basic_reject` with `channel.basic_nack(method.delivery_tag, requeue=True)`. Predict both lines, then run it.

<details><summary>Solution</summary>

Both lines show `broken` eight times, and `good` never arrives. The quorum queue [does not count a nack towards the delivery limit](https://www.rabbitmq.com/docs/quorum-queues), so the protection is off. Use `basic_reject`, or `requeue=False` with a dead-letter queue, for a message that has failed.

</details>

### 3. A queue for a new subscriber

The `screen` in `pubsub.py` missed `order.paid`. The product team now wants the screen to show, when it starts, what happened while it was off, for up to an hour. Change the design. What does a queue give you, and what not?

<details><summary>Solution</summary>

Give the screen a durable queue with a fixed name, so messages collect while it is off, with a [time to live](https://www.rabbitmq.com/docs/ttl) of one hour and a length limit.

This serves **one** known screen. A second needs its own queue, or the two would share the messages. A screen added later starts with nothing. If any new screen must load the last hour, read it from a database or a log.

</details>

### 4. Design a notification service

A shop must send email, SMS and push notifications for order events. The SMS provider accepts 5 requests a second. Some emails matter more than marketing. Sketch exchanges, queues and consumer settings.

<details><summary>Solution</summary>

One topic exchange `events`. A durable queue per kind (`email.transactional`, `email.marketing`, `sms`, `push`), so that a slow SMS provider cannot delay email, and a campaign of a million messages does not stand in front of password resets.

For SMS, consumers beyond 5 requests a second do not help: [limit the rate](https://sanoy24.github.io/system-design-academy-site/rate-limiting/index.md) in the consumer, keep prefetch small and alarm on message age. Give login codes a time to live, because a late one is useless. Use manual acks, a delivery limit and a dead-letter queue. Pass a message ID to the provider if it accepts one, or redelivery texts a customer twice.

</details>

## Check your understanding

```quiz
? A consumer receives a message with redelivered set to true. What does that tell you?
- The work was completed once before :: The flag says nothing about the work. The first consumer may have died before starting.
+ It was delivered before and requeued :: Yes. The work may or may not have happened.
- The producer published it twice :: A second publish is a separate message, with the flag off.
- It will now be dead-lettered :: Only a delivery limit or a rejection does that.
@ redelivery

? A durable classic queue holds messages published with delivery mode 1. The broker restarts. What happens?
% Scenario
- Queue and messages both return :: Durability covers the queue. Each message needs to be persistent itself.
- Queue and messages both disappear :: A durable queue is recovered.
+ The queue returns, empty of those messages :: Yes. Transient messages are discarded during recovery.
- The broker refuses to restart until they are read :: Restarts do not wait for consumers.
@ durability

? A producer with publisher confirms gets an ack, although no queue is bound for the routing key. Why?
+ A confirm does not promise that any queue got it :: Right. An unroutable message is confirmed, and `mandatory` returns it.
- The message waits in the exchange :: An exchange stores nothing.
- The broker has a bug :: This is documented behaviour.
- It went to the default exchange instead :: A publish goes only to the exchange you name.
@ confirms

? Ten consumers each take 5 s per message, with prefetch left unlimited. One consumer is restarted and finds itself idle while 200 messages are unfinished. Why?
% Debugging
- The broker only sends messages to the oldest consumers :: Consumers take turns, whatever their age.
+ The messages are already unacked inside the others :: Yes. Only ready messages can go to a new consumer. A small prefetch keeps them ready.
- A restarted consumer must wait for the queue to be declared again :: A durable queue is still there and can be consumed at once.
- Unacked messages move to the newest consumer only after 30 minutes :: A timeout does not rebalance healthy consumers, and classic queues have none.
@ prefetch

? Consumers handle 100 messages a second at most. Arrivals are 90 a second. A 10 minute stop left 54,000 messages. About how long to drain?
- About 9 minutes :: That is 54,000 divided by 100, which forgets the new arrivals.
- About 10 minutes, the length of the stop :: Drain time depends on spare capacity, not on the stop length.
+ About 90 minutes :: Yes. Spare capacity is 10 a second, so 54,000 / 10 = 5,400 s.
- It never drains :: It would never drain only if arrivals reached 100 a second.
@ backlog

? Three services must each receive every order event. Each runs two processes. What topology?
% Design challenge
- One queue with six consumers :: Each event would reach only one of the six processes.
+ One queue per service, two consumers on each :: Yes. Every queue gets a copy, and each pair shares its own.
- One queue per process, six in all :: Then each service would handle every event twice.
- One direct exchange and no queues :: An exchange cannot hold messages for anyone.
@ pub-sub

? A message that crashes the handler blocks a classic queue: it comes back at once, every time. What is the best fix?
% Debugging
- Add more consumers :: They would all take turns failing on it.
- Raise the prefetch so that later messages pass :: It may let some pass, but the bad one keeps looping.
+ Reject it without requeue into a dead-letter queue :: Yes. The queue moves on and the message is kept for inspection.
- Switch to automatic acknowledgement for this queue :: The loop ends, and so does the safety of every other message.
@ poison messages

? Explain why a queue between a fast producer and a slow consumer helps with a short burst and not with a lasting overload.
= In a burst the arrival rate is above capacity only for a while. The queue holds the extra messages, and spare capacity drains them afterwards, so the cost is delay. In a lasting overload arrivals stay above capacity, the backlog grows without end, there is no spare capacity to drain it, and waiting grows until a limit or an alarm stops the producers. The queue never adds capacity.
! Think about what drains the backlog.
@ capacity
```

## Summary

- A **broker** keeps messages in **queues** and pushes them to **consumers**. Consumers of one queue **compete**.
- A delivered message is **unacked** until **acked**. A closed connection returns it, marked **redelivered**.
- **Prefetch** is 1 for long jobs, more when the round trip would dominate.
- A **backlog** grows by arrivals minus capacity and drains only with **spare** capacity.
- **Exchanges** route by **bindings**. One shared queue is a work queue, one queue per subscriber is **pub/sub**.
- A restart needs a **durable** queue, **persistent** messages and **confirms**. A lost node needs **quorum queues**.
- Watch depth, **age**, unacked and consumers.

A queue deletes a message once it is handled. What if a new service needs last month's orders? [Event streaming and Apache Kafka](https://sanoy24.github.io/system-design-academy-site/kafka/index.md) takes that up.

## Mastery checklist

```checklist
I can describe the states of a message and what moves it between them.
I can choose an acknowledgement mode and say what a crash then loses or repeats.
I can choose a prefetch value and justify it with work time and round trip time.
I can calculate the growth and drain time of a backlog, and the consumers needed.
I can design exchanges, bindings and queues for work sharing and for pub/sub.
I can list what must be true for a message to survive a restart and a lost node.
I can handle a poison message without blocking the queue.
I can name the numbers to watch and say when not to use a broker.
```
