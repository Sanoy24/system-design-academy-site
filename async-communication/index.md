# Synchronous and Asynchronous Communication

> What a chain of synchronous calls does to availability and latency, how one slow service spreads, and what a queue can and cannot absorb.

Source: https://sanoy24.github.io/system-design-academy-site/async-communication/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> With a queue you no longer wait for the other service, and no longer know at once how it went.

A customer presses "Place order". The order service saves the order, then calls the email service to send a receipt, and waits for the answer. For months this takes under a second.

Then the email provider has a bad afternoon and takes thirty seconds to answer. Checkout now shows a spinner, then an error. The stock is fine, the payment service is fine, the database is fine. The shop cannot sell because it cannot send a receipt. Some customers press the button again. Some receive a receipt for an order that the screen said had failed.

The previous chapter asked: why send a message at all, when one service could simply call the other and wait? Often it should just call. But a call ties the two services together in time. This chapter is about what that costs, and what a message buys and takes away.

## What you will learn

By the end of this chapter you should be able to:

- Tell synchronous from asynchronous communication, and both from non-blocking code.
- Work out the availability and latency of a chain of calls, and state the assumption behind the sum.
- Explain how one slow service uses up the threads of the services that call it.
- Predict what a queue does with a short burst, and with a lasting overload.
- Give a caller an answer when the work is not finished: a status address, a webhook, a push, or a reply message.
- Name what becomes harder once nobody waits for the result.
- Decide, for each interaction, whether to call or to send, and defend the choice.

You need [delivery and idempotency](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md). Timeouts and pools are in [connections and timeouts](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md), and availability arithmetic in [reliability basics](https://sanoy24.github.io/system-design-academy-site/reliability-basics/index.md#in-series-every-part-is-needed).

## A phone call and a note on the desk

You need a colleague to order new chairs.

You can **phone**. You both stop what you are doing. If she does not pick up, nothing happens and you must try again. If she does, you know at once whether it can be done: "that model is sold out".

Or you can leave a **note on her desk** and go back to work. It does not matter that she is at lunch. The note waits. But you do not know whether she can do it. If the model is sold out, she has to come and find you, and you may have told others that the chairs are coming.

The comparison is weak in two ways. A desk never loses a note, while a program that keeps messages in memory loses them when it stops. And a person reading a note can guess what you meant.

## Two ways to talk

In **synchronous communication**, the caller sends a request and cannot finish its own work until the other service has answered. An HTTP request and a [remote procedure call](https://sanoy24.github.io/system-design-academy-site/rpc-graphql/index.md) are the usual forms.

In **asynchronous communication**, the sender hands over a message and continues without waiting for the work to be done. The message is stored somewhere in between, and the receiver handles it when it can. The sender is the **producer**, the receiver is the **consumer**, and the server that usually holds the messages is a **broker**, as in [the previous chapter](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md).

```mermaid
sequenceDiagram
  participant O as Order service
  participant Q as Queue
  participant E as Email service
  O->>E: synchronous: send receipt
  E-->>O: sent (after 800 ms)
  O->>Q: asynchronous: send receipt
  Q-->>O: stored (after 5 ms)
  Q->>E: deliver when ready
  E-->>Q: done
```

1. In the first pair of arrows the order service asks the email service directly. It learns the real result, and it pays the full 800 ms (an example figure).
2. In the next pair it asks only the queue to keep the request. The reply means "I have it", not "it is done".
3. Later the queue passes the message on. The order service is no longer involved.
4. The consumer confirms, and only then is the message removed. That is the [acknowledgement](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md#two-steps-and-a-crash).

The key difference is **what the caller is waiting for**: the result of the work, or only a safe place for the request. Sending a message still involves a short synchronous step, the one that stores it. If that step fails, the producer knows nothing has been accepted.

Notice what has not changed. The email takes as long to send as before. Asynchronous communication does not make work faster. It makes the caller's wait shorter.

The transport does not decide the kind. A `POST` that returns `202` once the job is stored is asynchronous over HTTP. A service that puts a message on a queue and then stops until a reply arrives behaves synchronously over a broker.

### This is not async and await

The word "asynchronous" is used for two different things, and mixing them up causes real design mistakes.

**Non-blocking code** is about one program. With an [event loop](https://sanoy24.github.io/system-design-academy-site/inside-a-server/index.md#one-thread-many-clients-the-event-loop), a function that reaches `await` steps aside so that the same thread can serve others, and continues when the answer arrives.

```python
async def place_order(order):
    await save(order)
    await email_client.post("/send", order)   # still waits here
    return "ok"
```

This code is non-blocking and the communication is still synchronous. The thread is free, but **this request** does not finish until the email service answers. If that service is down, this order fails.

| | Caller waits for the result | Caller does not wait |
|---|---|---|
| **Blocking code** | Plain `urlopen` in a thread | Blocking call that only publishes |
| **Non-blocking code** | `await` on an HTTP call | `await` on a publish |

Rows are about one process's threads, columns about how two services depend on each other. This chapter is about the columns.

A tempting shortcut is to start the call in the background with `asyncio.create_task` or a new thread. The user no longer waits, but the request now lives only in that process's memory. A deploy or a crash loses it, and nothing records that it existed.

## What a call ties together

**Coupling** means how much one service depends on another: a change or a problem in one forces a change or a problem in the other. There are several kinds, and a message removes only some of them.

**Temporal coupling** is the dependence in time: both services must be running, reachable and fast enough at the same moment. A synchronous call has it by definition. With a durable queue between them, the consumer may be down for an hour while the producer keeps working.

These kinds of coupling remain after you add a queue:

| Coupling | What still ties the services |
|---|---|
| Format | The consumer must be able to read what the producer writes |
| Meaning | Both must agree what `amount: 12` or `status: closed` means |
| The need | Somebody still has to do the work, soon enough to matter |
| The broker | Both now depend on the machine in the middle |

Format deserves a warning. In a call, a wrong field gives the caller an error at once. With a queue, the producer is told "stored" and the consumer fails later, perhaps on thousands of messages written by a release from yesterday. Changing formats safely is a topic of [ordering and delivery](https://sanoy24.github.io/system-design-academy-site/ordering-delivery/index.md).

The need is the one most often forgotten. If payments are never processed, an order service that happily accepts orders is not "available" in any sense the customer cares about. A queue lets the producer survive an outage of the consumer. It does not make the outage harmless.

## A chain of calls

Services call services, which call others. Suppose checkout needs the order service, then inventory, payment and email, all called synchronously.

```mermaid
flowchart TB
  C["Customer"] --> O["Order service"]
  O --> I["Inventory"]
  O --> P["Payment"]
  O --> E["Email"]
```

1. The order service receives the request.
2. It calls inventory, payment and email, one after another.
3. Only then does it answer. A failure of any step is a failure of checkout.

### Availability multiplies

Assume each of the four is available 99.9% of the time (an example figure), and assume that they **fail independently**. Then all four are up together 0.999⁴ = **99.60%** of the time. In a 30 day month, one service at 99.9% is down for about 43 minutes. The chain is down for about 173 minutes.

Now send the email request through a queue. Email leaves the path, and the chain is 0.999³ = 99.70%, about 129 minutes, **if the queue never fails**. It does fail sometimes, and then it belongs in the product too. Moving a dependency behind a broker helps availability only when the broker is more reliable than the thing it hides.

The independence assumption matters. Services that share a database, a network or a bad release fail together. And slowness, covered below, is not counted at all. Real availability has to be measured.

### Latency adds

Calls made one after another add their times. Take example figures: 20 ms of the order service's own work, then inventory 30 ms, payment 300 ms, email 800 ms. The customer waits **1,150 ms**. If publishing a message takes 5 ms and replaces the email call, the wait is **355 ms**.

Calls that do not depend on each other can run in parallel, and then the wait is the slowest of them, not the sum. That needs no queue, but all of them must still succeed.

The tail gets worse too. Suppose each of four calls is slow on 1% of requests, independently. The chance that a request meets at least one slow call is 1 − 0.99⁴ = **3.9%**. See [tail latency](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md#tail-latency).

## How one slow service takes the others down

A service that is **down** often fails fast: the connection is refused and the caller gets an error. A service that is **slow** is worse, because the caller keeps waiting and holds something while it waits: a thread, a connection from a [pool](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#connection-pools), memory.

[Little's law](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md#little-s-law) says how many are held: requests per second multiplied by seconds each. Take a server with 200 threads receiving 100 requests per second (example figures).

1. The dependency answers in 0.05 s. Busy threads: 100 × 0.05 = **5**.
2. It slows to 5 s. Threads needed: 100 × 5 = **500**. There are 200.
3. The server can now finish only 200 ÷ 5 = **40** requests per second. The other 60 per second pile up.
4. Every thread is waiting on the slow service. Requests that do not need it at all cannot get a thread.
5. The callers of this server now see it as slow, and the same happens to them.

That is a **cascading failure**. [Timeouts](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#timeouts) limit how long each thread is held. A limit on how many threads may wait for one dependency, often called a **bulkhead** after the walls that divide a ship, keeps the rest free. Both are worth having even if you never add a queue.

With a queue, for work that can wait, the producer holds a thread only while it publishes. The slowness shows up as a growing queue, not as occupied threads upstream.

## What a buffer can and cannot do

The queue between the two is a **buffer**: it stores what has arrived and not yet been handled. The number waiting is the **queue depth**, or **backlog**.

Say the consumer handles 50 messages per second (an example figure).

**A short burst.** For 10 seconds, 200 arrive each second, then traffic falls to 20 per second. During the burst the backlog grows by 150 per second, to 1,500. Afterwards it shrinks by 50 − 20 = 30 per second and is gone 50 seconds later. Nothing was refused. The price is delay: the last message of the burst waits 1,500 ÷ 50 = 30 seconds.

**A lasting overload.** 60 arrive each second, for ever. The backlog grows by 10 each second: 36,000 after an hour, and a new message then waits 12 minutes. No size of queue fixes this. **A queue does not add capacity.** It only chooses to make work wait instead of failing.

So a queue needs a limit, and a plan for reaching it: refuse new messages, drop old ones, or slow the producer down. Telling the producer to slow down is **backpressure**, covered in [retries and backpressure](https://sanoy24.github.io/system-design-academy-site/failure-handling/index.md); refusing work on purpose is **load shedding**, in [asynchronous processing and overload](https://sanoy24.github.io/system-design-academy-site/async-overload/index.md). And you need an alarm on the **age of the oldest message**, which says in seconds how far behind you are.

To drain a backlog the consumer needs spare capacity. A consumer that was running at 95% of its capacity before an outage has 5% left for catching up, so one hour of missed work takes about 19 hours to clear. Adding consumers helps only if the thing they call, often a database, can take more load.

## The queue is something you now depend on

A queue does not remove the need for something to be up. It **moves** it: the producer no longer needs the consumer, and now needs the broker. A broker is a good thing to depend on only if it is built for that job, with its data [replicated](https://sanoy24.github.io/system-design-academy-site/replication/index.md) and watched.

Where the messages are kept decides what survives.

| Where | Survives a process restart | Survives loss of the machine |
|---|---|---|
| A list in the producer's memory | No | No |
| A file or database on its disk | Yes | No |
| A replicated broker | Yes | Yes, if configured to |

The last cell depends on settings. A broker that says "stored" before the message has reached a second disk can still lose it. Brokers and their settings are in [message queues](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md) and [Kafka](https://sanoy24.github.io/system-design-academy-site/kafka/index.md).

## Answering when the work is not finished

If the caller no longer waits for the result, how does it learn the result? First ask whether it needs to. A service that records page views needs nothing back. A customer who asked for a payment does.

### 202 Accepted and a status address

The server stores the job, and replies `202 Accepted` with the address of a status resource. [Work that takes too long](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md#work-that-takes-too-long) shows the exchange.

The status code promises very little. [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110#section-15.3.3) says that the request "might or might not eventually be acted upon". HTTP has no way to send a second status later. So check everything you can **before** answering, store the job durably, and give the status a final state for failure, with a reason.

### Four ways to hear the result

| Way | Who starts the message | Good for | Pays with |
|---|---|---|---|
| Polling | Caller asks again and again | Any client, simple | Delay and wasted requests |
| Webhook | Server calls the caller's URL | Server to server | Caller must run an endpoint |
| Push | Server sends on an open connection | A user watching a screen | Connections to hold |
| Reply message | Server publishes to a reply queue | Services sharing a broker | Matching replies to requests |

**Polling** and **push** are compared in [real-time communication](https://sanoy24.github.io/system-design-academy-site/realtime/index.md#short-polling).

A **webhook**, or callback, is an HTTP request in the other direction: you register a URL, and the service calls it when something happens. The sender retries. The receiver checks a signature so that strangers cannot fake events, stores the event, answers quickly, and expects duplicates and, often, the wrong order. Keep a status request too, for events that were lost or missed.

## Request and reply over messages

Sometimes a service wants an answer and still wants to send it through the broker. This is **request/reply**.

```mermaid
flowchart TB
  C["Caller"] -->|"request, ID 7"| RQ["Request queue"]
  RQ --> S["Server"]
  S -->|"reply, ID 7"| PQ["Reply queue"]
  PQ --> C
```

1. The caller creates a unique **correlation ID** and puts it in the request, together with the name of the queue where it wants the answer.
2. The server handles the request and publishes a reply to that queue, **copying the correlation ID**.
3. The caller reads its reply queue, looks up the ID among its pending requests, and continues that piece of work.

Replies may arrive in any order, which is why the ID is needed. The caller still needs a time limit, because a reply may never come. It must also cope with a reply that arrives after it gave up, or arrives twice. And the pending table must survive a restart if the work matters, or a reply will find nobody who remembers the question.

If the caller simply blocks until the reply arrives, you have rebuilt a synchronous call with more parts. The temporal coupling is back: the answer is needed now, so the server must be up now.

## Saving and sending are two steps

The order service has to do two things: save the order in its database, and publish a message. The database and the broker are separate systems with no shared transaction.

- **Save, then send.** A crash in between leaves an order for which no message is ever sent.
- **Send, then save.** If the save fails, others act on an order that does not exist.

Retrying in the same process does not help, because the crash took the process with it. This is the **dual write** problem. The usual answer is the **transactional outbox**: write the message into a table of your own database, in the same [transaction](https://sanoy24.github.io/system-design-academy-site/transactions/index.md) as the order, and have a separate process publish it. [Outbox and sagas](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md) teaches it.

## What the user sees

With a synchronous chain, the screen after checkout can say "done", because it is. With messages it says something like "order received, payment being processed". That is a change to the product, not only to the code.

- Show the real state. "Pending", "confirmed" and "failed" are three screens.
- Say how the user will hear: by email, a notification, or a page that updates.
- Decide what happens if "pending" lasts an hour. Somebody must notice.

The services also disagree for a while. The order exists in the order service before the reporting service knows about it. If updates keep being delivered and processed, the copies catch up. That is [eventual consistency](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md), and it has no time limit built in. A common surprise: a user creates something, the next page reads from the lagging service, and it is missing. Read from the service that owns the data, or show what the user just sent.

## What gets harder

**Errors with nobody waiting.** A synchronous error returns to someone who can react. A consumer's error returns to nobody. You must decide in advance whether to retry, set the message aside in a **dead-letter queue**, or record a failure and tell the user, and someone must watch that queue. See [retries, dead letters and backpressure](https://sanoy24.github.io/system-design-academy-site/failure-handling/index.md).

**Tracing.** With messages, one operation is split into pieces that run at different times. Put an ID for the whole operation in every message and log line.

**Testing.** A test must wait for an effect, with a time limit. Fixed sleeps make tests slow and unreliable. Duplicates and reordering need their own tests.

**Ordering.** Two messages sent in order can be handled in the other order, for example when two consumers work in parallel or one message is retried. "Cancel" can overtake "create". See [idempotent is not the same as safe to reorder](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md#idempotent-is-not-the-same-as-safe-to-reorder) and [ordering and delivery](https://sanoy24.github.io/system-design-academy-site/ordering-delivery/index.md).

**Duplicates.** A durable queue that retries will sometimes deliver twice. Every consumer needs [the inbox](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md#the-inbox-remember-what-you-have-handled) or another way to be idempotent.

**One more system.** The broker needs capacity planning, upgrades, security, monitoring and someone to call at night.

## How to decide

Decide for **each interaction**, not for a whole system.

```mermaid
flowchart TB
  A{"Need the result<br/>to answer now?"}
  A -->|yes| S["Call synchronously<br/>with a timeout"]
  A -->|no| B{"May the work<br/>happen later?"}
  B -->|no| S
  B -->|yes| Q["Send a message<br/>through a durable queue"]
```

1. **Does the answer to the user depend on the result?** "Is the password right?" "How much does this cost?" "Is there a seat?" Then call. A queue would only add delay and parts.
2. **If not, may the work happen later?** If doing it in ten minutes is as good as doing it now, send a message. If it is useless late, such as a fraud check before money leaves, it is part of the request.
3. **Can the business live with "accepted, but it may still fail"?** If a late failure needs an apology or a refund, plan that first.
4. **Is the work longer than a request can reasonably stay open?** Then you need a status address whatever the other answers are.
5. **Is there a real gain?** Name it: the caller survives the other's outage, bursts are smoothed, the user waits less, or new consumers can be added without changing the producer. If you cannot name one, call.

A call with a short timeout and a sensible fallback is often enough. If recommendations do not arrive in 100 ms, show the page without them. No queue can do that job, because the page needs them now or not at all.

## Build it

The programs need only Python 3.13. Put them in one folder, because one imports another. They use port 8330 and take a few seconds each.

### A direct call

An order service saves each order, then calls an email service over HTTP with a timeout of one second. The email service is healthy, then slow, then very slow, then stopped. Save this as `direct.py`:

```python
import json
import sqlite3
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

URL = "http://127.0.0.1:8330/send"


class EmailService:
    def __init__(self):
        self.delay, self.server, self.sent = 0.05, None, set()

    def start(self):
        service = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                size = int(self.headers["Content-Length"])
                order = json.loads(self.rfile.read(size))["order"]
                time.sleep(service.delay)        # "sending" the email
                service.sent.add(order)          # one email per order
                try:
                    self.send_response(200)
                    self.end_headers()
                except OSError:
                    pass                         # the caller has gone

            def log_message(self, *args):
                pass

        address = ("127.0.0.1", 8330)
        self.server = ThreadingHTTPServer(address, Handler)
        threading.Thread(target=self.server.serve_forever,
                         daemon=True).start()

    def stop(self):
        self.server.shutdown()
        self.server.server_close()


def send_email(order):
    body = json.dumps({"order": order}).encode()
    urllib.request.urlopen(URL, data=body, timeout=1.0).close()


def place_order(db, order):
    with db:                                     # commits the order
        db.execute("INSERT INTO orders VALUES (?)", (order,))
    try:
        send_email(order)                        # the user waits here
        return "ok"
    except OSError:                          # refused or timed out
        return "ERROR"


def main():
    db = sqlite3.connect(":memory:")
    db.execute("CREATE TABLE orders (id INTEGER PRIMARY KEY)")
    email = EmailService()
    email.start()
    cases = [("healthy, 50 ms", 0.05), ("slow, 800 ms", 0.8),
             ("very slow, 2 s", 2.0), ("stopped", None)]
    print(f"{'email service':<17}{'user waits':>11}  answer")
    for number, (name, delay) in enumerate(cases, start=1):
        if delay is None:
            email.stop()
        else:
            email.delay = delay
        start = time.perf_counter()
        answer = place_order(db, number)
        waited = time.perf_counter() - start
        print(f"{name:<17}{waited * 1000:>8.0f} ms  {answer}")
    time.sleep(1.5)                          # let slow work finish
    saved = db.execute("SELECT count(*) FROM orders").fetchone()[0]
    print(f"orders saved: {saved}")
    print(f"emails sent for orders: {sorted(email.sent)}")


if __name__ == "__main__":
    main()
```

The timings vary from machine to machine, and this is one run:

```text
email service     user waits  answer
healthy, 50 ms        124 ms  ok
slow, 800 ms          828 ms  ok
very slow, 2 s       1008 ms  ERROR
stopped              1015 ms  ERROR
orders saved: 4
emails sent for orders: [1, 2, 3]
```

Read it line by line.

1. The user waits for as long as the email service takes, up to the timeout.
2. All four orders were saved, but two customers were told "ERROR". They may order again.
3. Order 3 is in the list of sent emails. The caller gave up after one second, but the email service finished after two. This is the [unknown outcome](https://sanoy24.github.io/system-design-academy-site/distributed-challenges/index.md): a timeout does not say that nothing happened.
4. How long "stopped" takes depends on the operating system. In this run on Windows the one second timeout came before any refusal. Where a refused connection is reported at once, the wait is near zero.

### A slow neighbour

This program shows threads running out. A shop has 8 threads. Half of its requests are checkouts that wait for a stock service, and half are menu pages that need nothing. It runs three times: stock healthy, stock slow, and stock slow with at most 4 threads allowed to wait for it. Save this as `slow_neighbour.py`:

```python
import threading
import time
from concurrent.futures import ThreadPoolExecutor


def run(stock_seconds, limit=None):
    """A shop with 8 threads. Return the menu pages' waits and the
    number of checkouts refused at once."""
    slots = threading.Semaphore(limit) if limit else None
    menu_waits, refused = [], []

    def checkout():
        if slots and not slots.acquire(blocking=False):
            refused.append(1)          # "try again shortly"
            return
        time.sleep(stock_seconds)      # waiting for the stock service
        if slots:
            slots.release()

    def menu(arrived):
        time.sleep(0.005)              # needs no other service
        menu_waits.append(time.perf_counter() - arrived)

    with ThreadPoolExecutor(max_workers=8) as threads:
        for _ in range(40):        # 20 of each per second, for 2 s
            threads.submit(checkout)
            threads.submit(menu, time.perf_counter())
            time.sleep(0.05)
    menu_waits.sort()
    return menu_waits, len(refused)


cases = [("stock answers in 0.05 s", 0.05, None),
         ("stock answers in 2 s", 2.0, None),
         ("2 s, at most 4 threads for it", 2.0, 4)]
print(f"{'case':<31}{'menu p50':>9}{'worst':>8}{'refused':>9}")
for name, seconds, limit in cases:
    waits, refused = run(seconds, limit)
    middle = waits[len(waits) // 2] * 1000
    print(f"{name:<31}{middle:>6.0f} ms{waits[-1] * 1000:>5.0f} ms"
          f"{refused:>9}")
```

The times vary a little between runs:

```text
case                            menu p50   worst  refused
stock answers in 0.05 s             6 ms   10 ms        0
stock answers in 2 s             3244 ms 8039 ms        0
2 s, at most 4 threads for it       6 ms    8 ms       36
```

The menu never calls the stock service, yet its typical wait went from 6 ms to over 3 seconds, because checkouts held all 8 threads. With the limit the menu is healthy, and 36 of the 40 checkouts are refused at once. The limit cannot make the stock service answer. It decides **who** suffers.

### The same order service with a queue

Now the order service writes a job into a second SQLite file, `queue.db`, and answers. A **worker**, the consumer, reads jobs and calls the same email service. A job is marked done only after a successful call, so a failure leaves it to be tried again. Save this as `queued.py`:

```python
import os
import sqlite3
import threading
import time

from direct import EmailService, send_email


def open_db(path, table):
    db = sqlite3.connect(path, timeout=5)
    db.execute(f"CREATE TABLE IF NOT EXISTS {table}")
    return db


def orders_db():
    return open_db("orders.db", "orders (id INTEGER PRIMARY KEY)")


def queue_db():
    table = "jobs (order_id INTEGER, done INTEGER)"
    return open_db("queue.db", table)


def place_order(order, crash=False):
    start = time.perf_counter()
    with orders_db() as db:                      # first commit
        db.execute("INSERT INTO orders VALUES (?)", (order,))
    db.close()
    if crash:
        return None                          # the process dies here
    with queue_db() as q:                        # second commit
        q.execute("INSERT INTO jobs VALUES (?, 0)", (order,))
    q.close()
    return time.perf_counter() - start


def worker(stop):
    q = queue_db()
    while not stop.is_set():
        job = q.execute("SELECT rowid, order_id FROM jobs "
                        "WHERE done = 0 ORDER BY rowid").fetchone()
        if job is None:
            time.sleep(0.02)
            continue
        try:
            send_email(job[1])
        except OSError:
            time.sleep(0.2)                      # keep the job, retry
            continue
        with q:                              # done only after success
            q.execute("UPDATE jobs SET done = 1 WHERE rowid = ?",
                      (job[0],))
    q.close()


def waiting():
    q = queue_db()
    count = q.execute("SELECT count(*) FROM jobs "
                      "WHERE done = 0").fetchone()[0]
    q.close()
    return count


def start_worker():
    stop = threading.Event()
    thread = threading.Thread(target=worker, args=(stop,))
    thread.start()
    return stop, thread


def phase(name, first):
    waits = [place_order(n) for n in range(first, first + 5)]
    print(f"{name}: longest user wait {max(waits) * 1000:.0f} ms,"
          f" jobs waiting {waiting()}")


def drain(since):
    while waiting():
        time.sleep(0.02)
    print(f"   queue empty after {time.perf_counter() - since:.1f} s")


for path in ("orders.db", "queue.db"):
    if os.path.exists(path):
        os.remove(path)
email = EmailService()
email.start()
stop, thread = start_worker()

for name, first, delay in (("healthy", 1, 0.05), ("slow", 6, 0.8)):
    email.delay, began = delay, time.perf_counter()
    phase(name, first)
    drain(began)

email.stop()
phase("stopped", 11)
time.sleep(1.5)        # the worker tries, fails, tries again
stop.set()
thread.join()                                    # worker is gone too
print(f"   worker stopped, jobs still in queue.db: {waiting()}")

email.delay, began = 0.05, time.perf_counter()
email.start()
stop, thread = start_worker()
print("back: email service and a new worker started")
drain(began)

place_order(16, crash=True)
time.sleep(0.2)
stop.set()
thread.join()
email.stop()
db = orders_db()
saved = db.execute("SELECT count(*) FROM orders").fetchone()[0]
db.close()
print(f"after one crash: orders {saved}, emails {len(email.sent)}")
```

The times vary, and the number of waiting jobs can be one lower if the worker is quick:

```text
healthy: longest user wait 46 ms, jobs waiting 5
   queue empty after 0.4 s
slow: longest user wait 17 ms, jobs waiting 5
   queue empty after 4.2 s
stopped: longest user wait 28 ms, jobs waiting 5
   worker stopped, jobs still in queue.db: 5
back: email service and a new worker started
   queue empty after 0.4 s
after one crash: orders 16, emails 15
```

1. **The user's wait no longer follows the email service.** It is the time of two local commits, whether email is healthy, slow or stopped.
2. **The delay did not disappear.** In the slow phase the last receipt left about 4 seconds after the orders were placed: five jobs of 0.8 s, one at a time.
3. **A stopped consumer loses nothing here.** The jobs stayed in the file, even after the worker itself was stopped. A new worker finished them.
4. **The last line is the dual write.** The order service "crashed" after committing order 16 and before writing the job. There are 16 orders and 15 emails, and nothing will ever notice on its own.

Know the limits of this toy. With one worker, two can never take the same job, and a job that always fails blocks everything behind it. A worker that dies after the send and before the mark sends again, so the email service must remember order numbers, as this one does. And a local file is lost with its disk.

### A burst and an overload

This program is a simulation in whole seconds, so it gives the same numbers every time. Save this as `burst.py`:

```python
CAPACITY = 50                  # messages the consumer handles per s


def simulate(arrivals, limit=None, show=()):
    depth = rejected = peak = 0
    emptied = None
    for second, arriving in enumerate(arrivals, start=1):
        depth += arriving
        depth -= min(depth, CAPACITY)
        if limit and depth > limit:
            rejected += depth - limit
            depth = limit
        peak = max(peak, depth)
        if peak and not depth and emptied is None:
            emptied = second
        if second in show:
            print(f"  second {second:>4}: in {arriving:>3}/s, "
                  f"waiting {depth:>6}, "
                  f"delay for a new one {depth / CAPACITY:>5.0f} s")
    end = f"empty at second {emptied}" if emptied else "never empty"
    print(f"  peak {peak}, rejected {rejected}, {end}")


print("A burst: 200/s for 10 s, then 20/s")
simulate([200] * 10 + [20] * 80, show=(5, 10, 30, 50, 70))
print("A lasting overload: 60/s for an hour")
simulate([60] * 3600, show=(60, 600, 3600))
print("The same overload, queue limited to 1000")
simulate([60] * 3600, limit=1000, show=(60, 3600))
```

```text
A burst: 200/s for 10 s, then 20/s
  second    5: in 200/s, waiting    750, delay for a new one    15 s
  second   10: in 200/s, waiting   1500, delay for a new one    30 s
  second   30: in  20/s, waiting    900, delay for a new one    18 s
  second   50: in  20/s, waiting    300, delay for a new one     6 s
  second   70: in  20/s, waiting      0, delay for a new one     0 s
  peak 1500, rejected 0, empty at second 60
A lasting overload: 60/s for an hour
  second   60: in  60/s, waiting    600, delay for a new one    12 s
  second  600: in  60/s, waiting   6000, delay for a new one   120 s
  second 3600: in  60/s, waiting  36000, delay for a new one   720 s
  peak 36000, rejected 0, never empty
The same overload, queue limited to 1000
  second   60: in  60/s, waiting    600, delay for a new one    12 s
  second 3600: in  60/s, waiting   1000, delay for a new one    20 s
  peak 1000, rejected 35000, never empty
```

In the burst, the queue turned a peak of four times the capacity into a delay, and refused nothing. In the overload it only postponed the failure. The limit holds the delay at 20 seconds by refusing 10 messages a second, exactly the excess.

### Request and reply

Four requests go out together. Each reply carries the correlation ID. The service answers in a different order, and one answer comes after the caller has stopped waiting. Save this as `correlate.py`:

```python
import queue
import threading
import uuid

requests, replies = queue.Queue(), queue.Queue()


def price_service():
    prices = {"tea": 3, "rice": 7, "oil": 12, "salt": 1}
    delays = {"tea": 0.3, "rice": 0.1, "oil": 0.2, "salt": 1.0}
    while True:
        message = requests.get()
        item = message["item"]
        reply = {"correlation_id": message["correlation_id"],
                 "price": prices[item]}
        # answer later, without blocking the next request
        threading.Timer(delays[item], message["reply_to"].put,
                        (reply,)).start()


threading.Thread(target=price_service, daemon=True).start()

pending = {}                       # correlation ID -> what we asked
for item in ("tea", "rice", "oil", "salt"):
    key = str(uuid.uuid4())
    pending[key] = item
    requests.put({"correlation_id": key, "item": item,
                  "reply_to": replies})


def take(reply):
    item = pending.pop(reply["correlation_id"], None)
    if item is None:
        print("  unknown ID, reply thrown away")
    else:
        print(f"  reply for {item}: {reply['price']}")


print("sent: tea, rice, oil, salt")
try:
    while pending:
        take(replies.get(timeout=0.5))
except queue.Empty:
    print(f"gave up waiting for: {', '.join(pending.values())}")
    pending.clear()
take(replies.get(timeout=2))       # the late reply still arrives
```

```text
sent: tea, rice, oil, salt
  reply for rice: 7
  reply for oil: 12
  reply for tea: 3
gave up waiting for: salt
  unknown ID, reply thrown away
```

The late reply for salt found no pending entry and was thrown away. For a price that is fine. For "payment taken" it would not be: a late reply must be recorded and acted on. These queues are in memory, so a restart loses both questions and answers.

## Worked example

A checkout reserves stock, takes payment, sends an email, makes an invoice file and records analytics. Example times: the order service's own work 20 ms, stock 30 ms, payment 300 ms, email 800 ms, invoice 1,500 ms, analytics 50 ms. All synchronous and in sequence, the customer waits **2,700 ms**, and if the order service and the five it calls are each 99.9% available and they fail independently, checkout works 0.999⁶ = **99.40%** of the time, about 259 minutes of failure in a 30 day month.

Take each interaction in turn.

**Stock: call.** "Sold out" must be on the screen now. Set a short timeout, and send a key with the request so that a retry cannot reserve twice.

**Payment: call, with a way out.** The customer wants to know whether the card was accepted. Call with a timeout and an [idempotency key](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#idempotency-keys). If the outcome is unknown, do not say "failed": show "pending", and settle it later by asking the provider or receiving its webhook.

**Email: message.** Nobody decides anything from it on this screen. Ten minutes late is acceptable.

**Invoice file: message.** It is slow and can wait. The page shows "invoice being prepared", and a link appears when the status says it is ready.

**Analytics: message.** It must never be able to stop a sale.

**A new search index of past orders: message.** It may lag by some seconds. The "your order" page reads from the order service itself, so the user never sees it missing.

After the change the customer waits for 20 + 30 + 300 + 5 = **355 ms**, the last 5 ms being one publish that the other consumers share. The request path is now the order service, stock, payment and the broker. With the first three at 99.9% and a broker at 99.95% (example figures), that is 0.999³ × 0.9995 = **99.65%**, about 151 minutes.

One further step removes the broker from the sum. With an outbox, the message is committed in the order service's own database, which the order needs anyway. A broker outage then delays the emails and does not stop checkout.

The design now owes something. The invoice can fail after the customer has left, so it needs retries, a dead-letter queue and a person who looks at it. The email consumer must be idempotent, and the backlog age needs an alarm.

## Trade-offs

| | Synchronous call | Message through a queue |
|---|---|---|
| Caller learns | The result or an error, now | Only that it was accepted |
| If the other is down | The caller's operation fails | Work waits |
| Under a burst | Errors or slowness | Delay |
| You must build | Timeouts, retries, limits | Those, plus inbox, status, monitoring |

Asynchronous communication is a good trade when the work can wait, when consumers may be slow or down, when load is uneven, or when several services must react to the same fact. It is a poor trade when the user needs the answer, when there is nothing useful to do until it comes, or when the system is small enough that a queue is the most complicated thing in it.

Between the two sit parallel calls, limits and fallbacks, and a job table in your own database like the one in `queued.py`, which is often enough for one application.

## In real systems

**AWS Lambda** offers both styles for the same function. For an asynchronous invocation, its documentation says that [Lambda places the event in a queue and returns a success response](https://docs.aws.amazon.com/lambda/latest/dg/invocation-async.html), and the example there shows status 202. The caller does not get the function's result. By default, [a function that returns an error is run two more times](https://docs.aws.amazon.com/lambda/latest/dg/invocation-async-error-handling.html); an event that expires or fails every attempt is discarded unless you configure somewhere to keep it, and the same page warns that a function may receive an event more than once.

**Stripe** reports events through webhooks. Its documentation asks the receiver to [return a success status before any complex logic](https://docs.stripe.com/webhooks), retries failed deliveries for up to three days in live mode, warns that an endpoint might occasionally receive the same event more than once, and states that Stripe "doesn't guarantee the delivery of events" in the order they were generated.

**GitHub** asks a webhook receiver to [respond with a 2XX status within 10 seconds](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks), and suggests a queue for doing the real work afterwards.

**Amazon** engineers write in [Avoiding insurmountable queue backlogs](https://aws.amazon.com/builders-library/avoiding-insurmountable-queue-backlogs/) that a queue-based system has two modes: fast while there is no backlog, and much slower once arrivals exceed processing. Queueing meant to improve availability can greatly increase the recovery time after an outage.

**Slack** describes [an outage of its job queue](https://slack.engineering/scaling-slacks-job-queue/): slow database work made jobs pile up until the Redis server holding the queue ran out of memory, so no new jobs could be added. Removing a job also needed some free memory, so the queue stayed stuck after the database recovered. The buffer had a limit, and reaching it was worse than expected.

The **RabbitMQ** tutorial on [remote procedure calls over queues](https://www.rabbitmq.com/tutorials/tutorial-six-python) shows correlation IDs and reply queues, and also advises: "When in doubt avoid RPC."

## Common mistakes

**Calling `await` asynchronous communication.** The request still fails when the other service is down.

**Fire and forget in memory.** A background task loses its work on every deploy.

**Believing a queue adds capacity.** It hides a shortage until the delay or the disk makes it visible.

**Forgetting that the broker is a dependency.** One unreplicated broker makes every producer only as available as that machine.

**Saying "done" when you mean "accepted".** A later failure then has no screen to appear on.

**Saving and publishing as two unprotected steps.** It passes every test and loses messages in the rare crash.

**No alarm on backlog age.** A dead consumer is silent: producers still succeed.

## Exercises

### 1. Add up the chain

A request calls service A (99.95%), B (99.9%) and C (99.5%) in turn. Assume independent failures. What is the availability of the chain? What is it if the work for C is sent to a queue that you take to be perfectly reliable? How many minutes a month does that save?

<details><summary>Solution</summary>

Synchronous: 0.9995 × 0.999 × 0.995 = **99.35%**, about 280 minutes of failure in 30 days. Without C in the path: 0.9995 × 0.999 = **99.85%**, about 65 minutes. The saving is about 215 minutes.

Two warnings. A real queue is not perfect, and multiplies in unless an outbox removes it from the path. And C's work is still not being done while C is down: you saved the caller, not the work.

</details>

### 2. How long to catch up

A consumer can handle 80 messages per second. 50 arrive per second. It is stopped for 20 minutes. How large is the backlog when it returns, and how long until it is empty? What if arrivals were 78 per second?

<details><summary>Solution</summary>

Backlog: 50 × 1,200 s = **60,000**. Spare capacity is 80 − 50 = 30 per second, so it takes 60,000 ÷ 30 = 2,000 s, about **33 minutes**, longer than the outage.

At 78 per second the backlog is 93,600 and the spare capacity 2 per second: 46,800 s, or **13 hours**. A consumer that is nearly full in normal times cannot recover.

</details>

### 3. Break the worker

In `queued.py`, move the `UPDATE` that marks a job done so that it runs **before** `send_email`, and keep the pause of 0.2 s after a failure. Predict the last line.

<details><summary>Solution</summary>

This is [acknowledge first](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md#two-steps-and-a-crash). While the email service is stopped, the worker marks a job done, fails to send it, and never looks at it again. Fewer than 5 jobs remain for the new worker, and the final line shows fewer than 15 emails.

The number lost depends on how fast a refused connection fails. Where it fails at once, as in a run on Linux, the worker burns through all five jobs and the last line shows 10 emails. On Windows, where each attempt takes the full second, runs lost only 1 or 2.

</details>

### 4. Design challenge: photo uploads

A user uploads a photo. The system must store it, check it for forbidden content (5 s), make smaller versions (3 s), and tell the user's followers. Design the interactions, and say what the user sees.

<details><summary>Solution</summary>

One good design. The upload is synchronous: the user must know that the file arrived, and type and size are checked at once. Store it as "processing" and answer `202` with a status address. Messages start the check and the resizing. The photo becomes public only when **both** have succeeded: keep that rule in the photo's state, not in the order in which messages happen to arrive. Followers are told after that.

The user sees "processing", then "published" or "rejected" with a reason. Handlers are idempotent, failures go to a dead-letter queue, a photo stuck in "processing" raises an alarm, and an outbox joins the record to the message.

</details>

## Check your understanding

```quiz
? A handler runs `await http.post(payment_url, ...)` and only then replies to the user. The service uses an event loop. Which statement is right?
- It is asynchronous communication, because the code uses await :: The keyword describes how one program uses its thread, not whether the two services depend on each other in time.
- It blocks the whole process until payment answers :: An awaited non-blocking call lets the loop serve other requests meanwhile.
+ The code is non-blocking, and the call is still synchronous :: Yes. This request cannot finish unless the payment service answers now.
- It removes the need for a timeout :: A waiting request still holds memory and a connection, and could wait without limit.
@ non-blocking against asynchronous

? A service's thread pool is full, and pages that never call the recommendation service are timing out. Recommendations became slow ten minutes ago. What explains it?
% Debugging
- The database must have failed at the same time :: Nothing points to the database, and there is a simpler cause.
- The slow service sends errors to unrelated pages :: Errors do not travel between unrelated requests.
+ Waiting requests hold threads that other pages need :: Yes. Slowness downstream uses up a shared resource upstream. A timeout and a separate limit contain it.
- The pages need a queue in front of them :: A queue in front would only make users wait longer for the same threads.
@ slow dependency

? A consumer handles 100 messages per second. Traffic rises to 120 per second and stays there. What does a durable queue do?
- Spreads the load so that all of it is handled :: There is no later quiet period in which to handle the excess.
- Raises the consumer's capacity by buffering :: Storing messages does no work.
- Returns errors to producers as soon as the queue is in use :: An unlimited queue accepts everything, at first.
+ Lets the backlog and the delay grow until a limit is hit :: Yes. It grows by 20 per second. You need more capacity, less work, or a rule for refusing.
@ burst and overload

? A server answers `202 Accepted` to a request for a refund. What may the client conclude?
+ The request was taken for processing and may still fail :: Yes. RFC 9110 makes the response deliberately noncommittal, so the client needs a way to learn the outcome.
- The refund has been made :: That would be a success reply for completed work.
- The refund is certain to be made later :: The code gives no such guarantee.
- The server will send a second status code when finished :: HTTP has no way to send a later status for that request.
@ 202 Accepted

? The order service publishes to a broker and no longer calls the email service. Which dependency is new or remains? Choose the best answer.
- None, because the services are now decoupled :: Time coupling to email is gone, but other ties remain.
- Both services must be running at the same moment :: That is what the queue removes.
- The order service now depends on the email service being fast :: Its wait ends when the broker has the message.
+ Both depend on the broker and agree on the message format :: Yes. The availability need moved to the broker, and format and meaning are still shared.
@ kinds of coupling

? A caller sends requests with correlation IDs. It gives up after 2 s, and a reply for a money transfer arrives after 5 s. What should happen?
% Scenario
- Throw it away, since the caller gave up :: The transfer may really have happened, and you would lose the only news of it.
+ Record it and settle the pending transfer :: Yes. Giving up waiting does not undo the work, so a late reply must still be applied.
- Send the transfer again to be sure :: Without the same key this could move the money twice.
- Treat it as the reply to the newest request :: The correlation ID says which request it belongs to.
@ request and reply

? The order service commits the order, then publishes "OrderPlaced". Explain what can go wrong and name the usual solution.
% Design challenge
! Think about a crash between the two lines.
= The database and the broker are two systems with no shared transaction. If the process dies after the commit and before the publish, the order exists and nobody is told, and retrying in memory is lost with the process. Publishing first has the opposite fault. The usual solution is a **transactional outbox**: write the message to a table in the same transaction as the order, and let a separate relay publish it, at least once, to idempotent consumers.
@ dual write

? Receipts are sent through a queue. Checkout shows no errors, but customers say receipts have stopped since last night. What do you check, and what alarm was missing?
% Debugging
! Who would notice if the consumer had stopped?
= Producers still succeed while the consumer is dead, so request errors say nothing. Look at the queue depth and the **age of the oldest message**, whether the consumer is running, its error log, and the dead-letter queue. A message that always fails may also be blocking the others. The missing alarm is on backlog age (and on dead-lettered messages).
@ errors with nobody waiting
```

## Summary

- **Synchronous** communication waits for the result. **Asynchronous** communication waits only until the request is safely stored. It shortens the caller's wait, not the work.
- **Non-blocking code** (`await`) concerns one program's threads. It does not remove the dependency between services.
- A durable queue removes **temporal coupling**. Format, meaning, the need for the work, and a broker remain.
- Along a synchronous chain, availabilities **multiply** (if failures are independent) and latencies **add**. A slow dependency holds its callers' threads and spreads.
- A queue absorbs a **burst** as delay. It cannot cure a **lasting overload**, so bound it and watch the age of the oldest message.
- When work is unfinished, answer `202` with a status address, or use polling, webhooks, push or replies with a **correlation ID**.
- You give up immediate results and easy errors. You take on duplicates, ordering, eventual consistency, the **dual write** and one more system. Choose per interaction.

So far the queue has been a table and a `SELECT`. With several workers, several kinds of message and several services that all want to hear about one order, that is not enough. Who gives each message to exactly one worker, and who gives a copy to everyone? [Message queues and RabbitMQ](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md) takes that up.

## Mastery checklist

```checklist
I can say what a caller is waiting for in a synchronous and an asynchronous interaction.
I can explain why an awaited HTTP call is still synchronous communication.
I can name the couplings that remain after adding a queue.
I can compute the availability and latency of a chain and state the assumption.
I can show how a slow dependency exhausts threads, and limit the damage.
I can predict what a queue does with a burst and with a lasting overload.
I can design the way a caller learns the result of unfinished work.
I can point to the gap between saving data and sending a message.
I can decide for one interaction whether to call or to send, and give the reason.
```
