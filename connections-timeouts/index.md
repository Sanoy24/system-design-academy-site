# Connection Pooling, Timeouts and Retries

> Size a connection pool, set timeouts and deadlines, and retry safely with exponential backoff and jitter, without turning a slowdown into an outage.

Source: https://sanoy24.github.io/system-design-academy-site/connections-timeouts/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> A timeout does not tell you that the work failed, only that you do not know. Limit how long you wait, and repeat only what is safe to repeat.

An online shop goes down on a busy afternoon. The database is healthy. The servers have processor time to spare. But every page hangs, including pages that have nothing to do with the part that is slow.

The cause turns out to be a supplier's stock service that started answering in thirty seconds instead of thirty milliseconds. Requests waiting for it held on to connections and threads. New requests queued behind them. Users saw nothing happening and pressed reload, which added more. Some code retried the slow calls, which added more again. One slow dependency became a total outage.

This chapter is about the settings that decide whether that happens: how many connections you keep, how long you wait, and what you do when waiting fails. Each is often a single line of configuration, and often a default that nobody chose.

## What you will learn

By the end of this chapter you should be able to:

- Explain what a connection pool saves, size one from measurements, and recognise pool exhaustion.
- Set connect, read and total timeouts, and pass a deadline through a chain of services.
- Explain why a timeout leaves you not knowing what happened.
- Retry safely: which failures, how many times, with what waiting.
- Show how retries multiply through layers and turn a slowdown into an outage.
- Make a request that changes things safe to repeat, using an idempotency key.

You need [HTTP](https://sanoy24.github.io/system-design-academy-site/http/index.md), [TLS](https://sanoy24.github.io/system-design-academy-site/tls/index.md) and [latency and throughput](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md), especially Little's law.

## Start with a car pool

A company has a few shared cars. Buying a car for every trip and scrapping it afterwards would be absurd, so people borrow one, drive, and bring it back. Three rules keep it working. There are only so many cars, so sometimes you wait. You do not wait for ever: after ten minutes you take the bus or cancel. And a car that broke down is not returned to the shelf for the next person.

Now imagine the client you were visiting is running three hours late, and your colleagues sit in their borrowed cars outside, waiting. Soon there is no car for anyone, including people whose own clients are on time.

The comparison is weak in one way. A driver can see whether the client is there. A program waiting for a reply cannot see anything at all.

## Connection pools

### What a new connection costs

You counted it in [the HTTP chapter](https://sanoy24.github.io/system-design-academy-site/http/index.md#connections-the-cost-under-each-request): a TCP handshake, then a TLS handshake, before the first byte of the request. Between services in one data center that may be a millisecond or two; across an ocean it is hundreds. It also costs processor time on both sides for the cryptography, and a database often does real work to set up each session, such as allocating memory and checking a password.

There is a less visible cost. The side that closes a TCP connection first keeps a record of it for a while, in the state called [TIME_WAIT](https://sanoy24.github.io/system-design-academy-site/tcp-udp/index.md). A busy client that opens and closes a connection for every request can run out of the port numbers it needs for new ones.

### The pool

A **connection pool** is a set of open connections that a program keeps and lends out. To make a request, code **acquires** a connection, uses it, and **releases** it.

```mermaid
flowchart TB
  A["Request needs a connection"] --> B{"An idle one<br/>in the pool?"}
  B -->|yes| U["Use it"]
  B -->|no| C{"Fewer open than<br/>the maximum?"}
  C -->|yes| N["Open a new one"] --> U
  C -->|no| W["Wait in line,<br/>up to the acquire timeout"]
  W -->|one is released| U
  W -->|time runs out| F["Fail: pool exhausted"]
  U --> R{"Still healthy?"}
  R -->|yes| P["Return to the pool"]
  R -->|no| X["Close and discard"]
```

1. If a connection is idle, lend it out. No handshake.
2. If not, and the pool is below its maximum size, open one.
3. Otherwise the caller waits, for at most the **acquire timeout**.
4. After use, a healthy connection goes back. One that saw an error or a timeout is closed: you do not know what is still on its way down it, and the next user might read the previous user's late reply.

**Pool exhaustion** is the state in step 3: every connection is in use and callers are queueing or failing.

You meet pools everywhere. HTTP client libraries keep one per destination. Database drivers have one, or an external program pools on behalf of many clients. With HTTP/2 the picture changes, since one connection carries many requests at once, and the limit becomes the number of concurrent streams.

### How big?

[Little's law](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md) gives the number of connections in use at any moment:

**connections in use = requests per second × seconds each one holds a connection**

At 500 requests per second, each holding a connection for 20 ms, that is 500 × 0.02 = **10**. Add headroom for bursts and you might set 20.

Now the dependency slows down and each request takes 2 s. The same traffic needs 500 × 2 = **1,000** connections. With a pool of 20, only 20 ÷ 2 = 10 requests can finish each second, and the other 490 arriving each second pile up. Nothing about your own traffic changed. **Pool exhaustion is usually a symptom of something downstream becoming slow**, and making the pool 50 times bigger would push that load onto the thing that is already struggling.

A bigger pool is not free on the other side either. A database can only work on so many things at once, and the maintainers of HikariCP, a widely used Java pool, [advise a small pool](https://github.com/brettwooldridge/HikariCP/wiki/About-Pool-Sizing) with callers waiting for it, over a large one that overloads the database. And remember to multiply: 30 copies of your service with a pool of 20 each may open 600 connections, while PostgreSQL, for one, [typically allows 100](https://www.postgresql.org/docs/current/runtime-config-connection.html) by default. Sizing database pools properly returns in Part 8, on scaling.

### Things that go wrong in a pool

- **Leaks.** Code acquires a connection and, on some error path, never releases it. The pool shrinks over hours until it is empty. Use the construct your language offers for automatic release (`with`, `defer`, `finally`).
- **Stale connections.** The server, a firewall or a load balancer closes a connection that has been idle too long, and your pool has not noticed. The next request sent on it fails. Set the client's **idle timeout shorter** than the server's, so that you always give up first. Defaults can be short, and can change between versions: in Node 24 an HTTP server closes idle connections after 5 seconds ([`keepAliveTimeout`](https://nodejs.org/api/http.html#serverkeepalivetimeout)).
- **Connections that live for ever.** A pooled connection never looks up DNS again. After a failover or after you add servers, old connections stay pointed at the old place. A **maximum lifetime** makes the pool replace them gradually.
- **Defaults that defeat the pool.** Go's HTTP transport keeps [2 idle connections per host](https://github.com/golang/go/blob/master/src/net/http/transport.go) unless you say otherwise. A service that makes 100 concurrent calls to one destination then keeps closing and reopening most of them.
- **A new client per request.** Each has its own empty pool, so nothing is ever reused.

## Timeouts

A network call has a failure mode that an ordinary function call lacks: it may simply never return. The other machine lost power, a packet filter silently drops your packets, or the server is stuck. Without a limit, your code waits, holding a connection, memory and perhaps a thread. A **timeout** is that limit.

Many libraries set none. Python sockets wait for ever by default, and the widely used `requests` library [says](https://requests.readthedocs.io/en/latest/user/quickstart/#timeouts) that nearly all production code should set a timeout, because it does not set one for you.

### Three different limits

| Timeout | Limits | A sign when it fires |
|---|---|---|
| **Connect** | Establishing the connection | The host is down or unreachable, or too busy to accept |
| **Read** | Each wait for more data | The server went quiet |
| **Total** | The whole operation, start to finish | The answer is taking too long, whatever the reason |

The difference between the last two catches people. A read timeout of 5 seconds usually restarts every time some bytes arrive. A server that sends one byte every 4 seconds never triggers it, and the call can last for hours. Only a total limit bounds how long you can be kept. Check what your library's "timeout" means; `requests`, for one, documents that neither its connect nor its read timeout limits the total.

Waiting for a connection from the pool is a fourth place to wait, with its own limit, and it belongs inside the total.

A connect timeout can be short, since a handshake needs one round trip. The read and total limits depend on how long the work takes.

### Choosing the number

Too long, and failures hold your resources. Too short, and you abandon work that was about to succeed, then retry it, adding load.

Start from measurements. Amazon's engineers [describe](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/) choosing an acceptable rate of false timeouts, say 0.1%, and taking the matching [percentile](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md) of the dependency's latency, here p99.9, then adding room for network delay. A typical value is useless for this: set the limit at the median and you abandon half of all requests.

The same article tells of a 20 ms timeout that failed only just after deployments, because new processes had to open a secure connection inside that budget. Your timeout covers everything it covers, including a handshake.

### Deadlines

Suppose a user's request goes to service A, which calls B, which calls C, and each call has its own 5-second timeout. The user's app gives up after 3 seconds. B and C carry on working for someone who has left.

A **deadline** is a point in time by which the whole job must finish. It is passed down the chain, and each service uses only what remains.

```mermaid
sequenceDiagram
  participant A as Service A
  participant B as Service B
  participant C as Service C
  Note over A: deadline 1,000 ms
  A->>B: call, 900 ms left
  Note over B: works 300 ms
  B->>C: call, 600 ms left
  Note over C: needs 700 ms, stops at 600
  C-->>B: deadline exceeded
  B-->>A: deadline exceeded
```

1. A has 1,000 ms in total and spends 100 before calling B.
2. It tells B that 900 ms remain. B spends 300 on its own work.
3. B tells C that 600 ms remain. C knows it must stop then, and may refuse at once if it knows it cannot finish.

Passing the *time remaining*, not a clock time, avoids trouble from machines whose clocks disagree. [gRPC does this](https://grpc.io/docs/guides/deadlines/) when deadline propagation is enabled, which some of its languages do by default. With plain HTTP you have to carry it yourself, for example in a header field. A server should also check whether its deadline has passed before starting expensive work.

## A timeout is not an answer

You saw this in [the first chapter](https://sanoy24.github.io/system-design-academy-site/what-is-system-design/index.md#when-no-answer-comes), and it governs the rest of this one. When a call times out, at least these are possible:

- The request never arrived.
- It arrived and is waiting in a queue. It may be done a minute from now.
- It is being done right now.
- It was done, and the reply was lost or late.
- It failed, and the news was lost.

The client cannot tell these apart. So the outcome is **unknown**, which is a third result beside success and failure, and code should treat it as such. In particular, cancelling on your side does not undo anything on the other side. If the call moves money, "it timed out" must never be shown to a user as "it failed".

## Retries

A **retry** sends a request again after a failure. Many failures are brief: a connection that had gone stale, one server restarting, a lost packet. A second attempt often succeeds, and the user never knows.

### What may be retried

Two questions, and both must be answered yes.

**Could another attempt succeed?** A refused connection, a reset, a `502`, `503`, `504` or `429`: possibly. A `400`, `401`, `403`, `404` or `422`: no, the same request will get the same answer.

**Is it safe to do the thing twice?** A request is **idempotent** if sending it twice has the same intended effect as sending it once. `GET`, `PUT` and `DELETE` [are by definition](https://sanoy24.github.io/system-design-academy-site/http/index.md#methods-what-you-are-asking-for), as long as your server honours that. A `POST` is not, unless you make it so. The exception is a failure that proves nothing was done, such as a connection that was never established.

### Exponential backoff

Retrying at once rarely helps: whatever was wrong a millisecond ago is still wrong. Worse, if the server is overloaded, immediate retries add to the load that is causing the failures.

**Exponential backoff** waits longer after each failure, doubling each time, up to a cap: 100 ms, 200, 400, 800, and so on.

### Jitter

Backoff alone has a flaw. If a thousand clients failed at the same instant, because a server restarted, they all wait 100 ms and return at the same instant, then all wait 200 ms and return together again. The server is idle between waves and flattened by each one.

**Jitter** adds randomness to the wait so that clients spread out. The simplest strong form, called full jitter, picks a random time between zero and the exponential value. Marc Brooker's [analysis of these strategies](https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/) found that jitter substantially reduces both the total work and the time to finish. You will reproduce that below.

### Know when to stop

Set a small maximum number of attempts, often two or three in total, and never let retries run past the deadline. If a response carries `Retry-After`, obey it: the server knows more than your formula.

## When retries make things worse

Consider a chain where each layer makes up to four attempts (one plus three retries):

```mermaid
flowchart TB
  F["Front end<br/>1 user action"] -->|up to 4 attempts| G["API service<br/>4 requests"]
  G -->|up to 4 attempts each| S["Order service<br/>16 requests"]
  S -->|up to 4 attempts each| D[("Database<br/>64 queries")]
```

1. The database starts failing because it is overloaded.
2. The order service tries each query four times.
3. When that fails, the API service tries the order service four times.
4. When that fails, the front end tries four times. One click has become 4 × 4 × 4 = **64** queries.

This is **retry amplification**, and the [Google SRE book](https://sre.google/sre-book/addressing-cascading-failures/) uses these very numbers. The database is asked for up to 64 times as much exactly when it can deliver least.

A **retry storm** is what this looks like from the server: a flood of repeats that keeps a system overloaded even after the original cause is gone. Each failure produces more requests, which produce more failures.

The defences:

- **Retry in one layer only**, usually the one that best knows whether the operation is safe to repeat.
- **Limit retries as a share of traffic**, a **retry budget**: for example, stop retrying when retries would exceed some small fraction of requests. A single failure is still retried; a widespread failure is not multiplied.
- **Stop calling altogether** for a while when a dependency is clearly failing. That is a **circuit breaker**.
- Have the server **reject early and cheaply** when overloaded.

Retry budgets and circuit breakers are built in Part 9, on reliability.

## Idempotency keys

Many important requests are `POST`s that create something: a payment, an order, a message. Telling users "we do not know, please do not press the button again" is not a design.

An **idempotency key** is a unique identifier that the client creates for one intended operation and sends with every attempt at it. The server remembers which keys it has handled.

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Server
  participant D as Database
  C->>S: POST /pay, key k1
  S->>D: record k1 and the payment together
  S--xC: reply is lost
  C->>S: POST /pay, key k1 (retry)
  S->>D: look up k1
  D-->>S: done, this was the result
  S-->>C: the saved reply
```

1. The client creates `k1`, a long random value, **once**, when the user decides to pay.
2. The server records the key along with the payment and its result.
3. The reply is lost. The client retries **with the same key**.
4. The server finds the key, does nothing new, and returns the saved result.

The details are where the bugs live:

- **One key per intention, not per attempt.** A new key on each retry protects nothing.
- **Check and reserve in one step.** A retry can arrive while the first attempt is still running. If both look, find nothing and proceed, you have paid twice. The reservation must be atomic: a unique constraint in the database does this well. The second request is told to wait or gets a `409 Conflict`.
- **Store it with the effect.** If the payment is saved and the key is not, or the reverse, a crash between the two breaks the guarantee. Save both in one database transaction, a tool Part 3 explains. When the effect happens in someone else's system, send *them* a key too.
- **Check that the request matches.** The same key with a different amount is a client bug, and should be an error.
- **Expire old keys**, later than any client will still be retrying.

Stripe's payment API works this way: clients send an `Idempotency-Key` header, the saved status and body are returned for a repeat, errors included, a changed request with a used key is rejected, and keys may be removed once they are at least 24 hours old ([Stripe documentation](https://docs.stripe.com/api/idempotent_requests)). A header field of that name is being standardised, and was still a [draft](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/) when this was written.

[Delivery guarantees](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md) takes this further, to messages between services.

## Build it

Three programs, standard library only.

### What a pool does

The server below pauses 50 ms on each **new** connection, standing in for the handshakes of a distant server, and 10 ms on each request. Ten threads each make ten requests, with and without a pool. Save as `pool.py`:

```python
import queue
import socket
import threading
import time

SETUP, WORK = 0.050, 0.010             # seconds
ADDRESS = ("127.0.0.1", 9154)

def serve(conn):
    time.sleep(SETUP)               # stands in for TCP and TLS set-up
    with conn:
        while conn.recv(100):          # one request, one reply
            time.sleep(WORK)
            conn.sendall(b"ok")

def server(listener):
    while True:
        conn, _ = listener.accept()
        worker = threading.Thread(target=serve, args=(conn,), daemon=True)
        worker.start()

def call(conn):
    conn.sendall(b"hi")
    if conn.recv(100) != b"ok":
        raise ConnectionError("no reply")

class Pool:
    def __init__(self, size):
        self.slots = queue.LifoQueue()
        for _ in range(size):
            self.slots.put(None)    # empty slot: connect on first use
        self.opened = 0

    def request(self, wait):
        conn = self.slots.get(timeout=wait)   # raises queue.Empty
        try:
            if conn is None:
                conn = socket.create_connection(ADDRESS, timeout=1)
                self.opened += 1
            call(conn)
        except OSError:
            if conn:
                conn.close()           # never put a broken one back
            conn = None
            raise
        finally:
            self.slots.put(conn)

class NoPool:
    opened = 0

    def request(self, wait):
        with socket.create_connection(ADDRESS, timeout=1) as conn:
            self.opened += 1
            call(conn)

def run(label, client, wait=5.0, callers=10, each=10):
    times, refused = [], []
    def caller():
        for _ in range(each):
            start = time.perf_counter()
            try:
                client.request(wait)
                times.append(time.perf_counter() - start)
            except queue.Empty:
                refused.append(1)
    threads = [threading.Thread(target=caller) for _ in range(callers)]
    start = time.perf_counter()
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    total = time.perf_counter() - start
    mean = sum(times) / len(times) * 1000
    print(f"{label:<22}{client.opened:>6}{len(times):>6}"
          f"{len(refused):>9}{mean:>8.0f}"
          f"{max(times) * 1000:>7.0f}{total:>7.2f}")

listener = socket.create_server(ADDRESS, backlog=200)
threading.Thread(target=server, args=(listener,), daemon=True).start()
print(f"{'':<22}opened    ok  refused    mean    max  total")
run("no pool", NoPool())
run("pool of 10", Pool(10))
run("pool of 2", Pool(2))
run("pool of 2, wait 25 ms", Pool(2), wait=0.025)
```

One run, with mean and max in milliseconds and the total in seconds. Timings vary with the machine:

```text
                      opened    ok  refused    mean    max  total
no pool                  100   100        0      70     95   0.72
pool of 10                10   100        0      16     64   0.17
pool of 2                  2   100        0      38    501   0.61
pool of 2, wait 25 ms      2    46       54      16     66   0.32
```

- Without a pool, every request paid the set-up: 100 connections, about 70 ms each.
- A pool of 10 opened 10. Only the first request on each paid.
- A pool of 2 is **too small**: it finished everything, but the total took over three times as long, and one unlucky caller waited half a second. A waiting line in a program is not always served in order.
- With a 25 ms acquire timeout, the same small pool **refused more than half** the requests. That is exhaustion: fast failures in place of slow successes. Which you prefer depends on whether anyone is still waiting for the answer.

### What backoff and jitter do

This is a simulation with a pretend clock, so it runs instantly. 100 clients all call at once. The server can serve 5 requests in each 100 ms, and rejects the rest, who try again. Save as `backoff.py`:

```python
import heapq
import random

CLIENTS, PER_SLOT, SLOT = 100, 5, 100   # server: 5 requests per 100 ms
BASE, CAP = 100, 10_000                    # milliseconds

def immediate(attempt):
    return 1

def exponential(attempt):
    return min(CAP, BASE * 2 ** attempt)

def full_jitter(attempt):
    return random.uniform(0, exponential(attempt))

def simulate(delay):
    random.seed(1)
    waiting = [(0, c, 0) for c in range(CLIENTS)]   # all at once
    used = {}                           # requests served in each slot
    calls, finished = 0, 0
    while waiting:
        now, client, attempt = heapq.heappop(waiting)
        calls += 1
        slot = int(now // SLOT)
        if used.get(slot, 0) < PER_SLOT:
            used[slot] = used.get(slot, 0) + 1
            finished = now
        else:                              # rejected: try again later
            again = now + delay(attempt)
            heapq.heappush(waiting, (again, client, attempt + 1))
    return calls, finished / 1000

print("strategy       calls   last success")
for delay in (immediate, exponential, full_jitter):
    calls, seconds = simulate(delay)
    print(f"{delay.__name__:<12}{calls:>8}{seconds:>12.1f} s")
```

```text
strategy       calls   last success
immediate      95100         1.9 s
exponential     1050       132.7 s
full_jitter      508         7.0 s
```

- **Immediate** retries finish soonest, and only because rejections are free here. They made 951 calls for every successful one. A real server pays for each, and would have served almost nothing.
- **Exponential without jitter** is polite and very slow. The clients stay in one herd, so each wave gets 5 served and then everyone sleeps, ever longer.
- **Full jitter** spreads them out: half the calls of the previous line, and done about nineteen times sooner.

The server model is crude, and the exact numbers depend on it. The shape of the result is the point. (The simulation has no limit on attempts, which real code must.)

### Retrying a payment safely

Here the server takes 300 ms to charge, and the client only waits 200 ms. Save as `idempotent.py`:

```python
import threading
import time
import urllib.error
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

charges = []                       # every payment actually made
results = {}                    # key -> saved reply, None while busy
lock = threading.Lock()

class Payments(BaseHTTPRequestHandler):
    def do_POST(self):
        key = self.headers.get("Idempotency-Key")
        if key:
            with lock:             # look and reserve in one step
                if key in results:
                    saved = results[key]
                    if saved is None:
                        return self.reply(409, "still in progress")
                    return self.reply(*saved)
                results[key] = None
        time.sleep(0.3)            # the slow part: talking to the bank
        charges.append(20)
        answer = (201, f"charge {len(charges)} made")
        if key:
            results[key] = answer
        self.reply(*answer)

    def reply(self, status, text):
        try:
            self.send_response(status)
            self.send_header("Content-Length", str(len(text)))
            self.end_headers()
            self.wfile.write(text.encode())
        except OSError:
            pass                   # the client stopped waiting

    def log_message(self, *args):
        pass

def pay(key):
    headers = {"Idempotency-Key": key} if key else {}
    for attempt, pause in enumerate([0.05, 0.2, 0.4], start=1):
        request = urllib.request.Request(
            "http://127.0.0.1:9155/pay", data=b"20", headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=0.2) as reply:
                text = reply.read().decode()
                print(f"  attempt {attempt}: {reply.status} {text}")
                return
        except urllib.error.HTTPError as error:
            print(f"  attempt {attempt}: {error.code} "
                  f"{error.read().decode()}")
        except OSError:
            print(f"  attempt {attempt}: timed out, outcome unknown")
        time.sleep(pause)
    print("  gave up")

server = ThreadingHTTPServer(("127.0.0.1", 9155), Payments)
threading.Thread(target=server.serve_forever, daemon=True).start()
cases = [("Without a key", None), ("With a key", str(uuid.uuid4()))]
for label, key in cases:
    charges.clear()
    print(label)
    pay(key)
    time.sleep(0.5)             # let the server finish what it started
    print(f"  payments made: {len(charges)}")
server.shutdown()
```

```text
Without a key
  attempt 1: timed out, outcome unknown
  attempt 2: timed out, outcome unknown
  attempt 3: timed out, outcome unknown
  gave up
  payments made: 3
With a key
  attempt 1: timed out, outcome unknown
  attempt 2: 409 still in progress
  attempt 3: 201 charge 1 made
  payments made: 1
```

The first half is the worst case in full: **the user was told nothing worked, and was charged three times.** With a key, the second attempt found the work in progress, and the third got its result.

The pauses are fixed so that the output is repeatable; real code would use backoff with jitter. The dictionary is a stand-in: it is lost on restart and not shared between servers, never expires, and does not compare request contents. A real system keeps keys in the database.

## Worked example: a time budget

A product page must answer within 1,000 ms. Its service does 50 ms of its own work, then calls a price service, then a review service. Measured latency: prices p99.9 is 150 ms; reviews p99.9 is 320 ms.

**Prices are required.** Give each attempt 200 ms, a little above p99.9, and allow one retry after a jittered pause of at most 50 ms. Worst case: 200 + 50 + 200 = 450 ms.

**Reviews are optional.** Give them 400 ms and no retry. If they do not arrive, show the page without them.

**Add it up.** 50 + 450 + 400 = 900 ms, inside 1,000 with 100 spare for queueing and the network to the user. If the calls ran in parallel, the worst case would fall to 50 + 450 = 500 ms.

**Now pass the deadline.** If the price call used its full 450 ms and the service was also slow to start, reviews might have only 250 ms left. The code should give the review call *whichever is smaller*, its 400 ms or what remains.

**And the pool.** At 200 pages per second, price calls normally take 30 ms: 200 × 0.03 = 6 connections in use. A pool of 20 is comfortable. If the price service stalls, each page holds a connection for 200 ms and then, on the retry, for another 200: 200 × 0.4 = 80 are wanted. The pool runs out, callers fail at the acquire timeout, and the stall is contained to this one dependency. That is the pool doing its second job: **limiting how much of your service one dependency can occupy**. It only works if each dependency has its own pool.

## Trade-offs

| Setting | Higher | Lower |
|---|---|---|
| Pool size | Absorbs bursts; more load and memory downstream | Protects the dependency; callers queue or fail |
| Acquire timeout | Fewer errors in a short burst; requests pile up | Fails fast; errors during harmless spikes |
| Request timeout | Fewer false failures; resources held longer | Frees resources; abandons work that would have succeeded |
| Attempts | Hides more brief faults | Less added load when something is truly down |
| Idle timeout | Fewer handshakes | Fewer stale connections and less held memory |

Sometimes the right number of retries is none: when someone above you already retries, when the work is expensive and the server is overloaded, or when the answer is no longer wanted. And a queue can be better than retrying: if the work need not happen now, record it and process it later, which Part 6 is about.

## In real systems

**Amazon** describes [a five-deep chain of service calls with three tries at each layer](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/) multiplying load on the database 243 times (3⁵), and advises retrying at a single point. The same article says AWS's client libraries limit retries with a *token bucket*, a budget that empties when many calls are failing.

**Google's SRE book** recommends randomized exponential backoff for every scheduled retry, a limit on attempts per request, and a [retry budget for the whole process](https://sre.google/sre-book/addressing-cascading-failures/), and tells the reader to think about retries across all layers, not one at a time.

**Stripe** makes idempotency part of its public API, as described above, because its clients are moving money across the public internet.

## Common mistakes

**No timeout, or one nobody chose.** Find out what your HTTP client and database driver do by default.

**Treating a timeout as failure.** Showing "payment failed" and offering a fresh button invites a double charge.

**Retrying everything.** A `400` will be a `400` again. A `POST` without a key may act twice.

**Retrying in every layer.** Each team adds "three retries to be safe", and the product is what hits the database.

**Backoff without jitter.** Clients that failed together come back together.

**Growing the pool to cure exhaustion.** First find out why connections are held so long.

**One shared pool for everything.** Then one slow dependency takes all the connections, and unrelated requests starve.

**Holding a connection while doing something else**, such as keeping a database connection across a call to another service. It is held for the slowest thing in the middle.

## Exercises

### 1. Size a pool

A service handles 300 requests per second. Each makes one database query that holds a connection for 8 ms. How many connections are in use on average? The service runs as 12 copies; each has a pool of 10. What does the database see?

<details><summary>Solution</summary>

300 × 0.008 = **2.4** connections in use across the whole service, about 0.2 in each copy.

The database sees up to 12 × 10 = **120** open connections, nearly all idle, and more than a PostgreSQL default of 100 allows. A pool of 3 or 4 per copy covers bursts generously. Watch how long callers wait for a connection, and adjust from that.

</details>

### 2. Retry or not

For each, say whether to retry and why: (a) `GET /products` timed out; (b) `POST /orders` without a key got a connection refused; (c) `POST /orders` without a key timed out after being sent; (d) `PUT /users/7/email` returned `503` with `Retry-After: 30`; (e) `GET /report` returned `403`.

<details><summary>Solution</summary>

- (a) Yes: safe, and may succeed. With backoff, within the deadline.
- (b) Yes. A refused connection means the request was never sent, so nothing was done.
- (c) No, not automatically. The order may exist. Find out, for example by looking for it, or add idempotency keys.
- (d) Yes, after 30 seconds, if anyone is still waiting. Otherwise report the failure.
- (e) No. The same request will be refused again.

</details>

### 3. Change the herd

In `backoff.py`, add "equal jitter", which waits half the exponential value plus a random amount up to the other half. Predict where it falls, then run it, and decide how far to trust one run.

<details><summary>Solution</summary>

```python
def equal_jitter(attempt):
    half = exponential(attempt) / 2
    return half + random.uniform(0, half)
```

Add it to the tuple in the last loop. With the seed in the program it takes 489 calls, and the last success is at 5.1 s: apparently better than full jitter (508 calls, 7.0 s).

Do not conclude that yet. Change the number in `random.seed` a few times. Averaged over 200 seeds, full jitter took about 505 calls and 4.7 s, and equal jitter about 490 calls and 5.3 s. The two are close here, and one run can rank them either way. Both are far ahead of no jitter, which is the finding to rely on. Brooker's article, whose model is contention for one record rather than a rate limit, found equal jitter clearly worse, so the choice depends on what is being contended.

</details>

### 4. Break the key

In `idempotent.py`, move the line that creates the key so that a new one is made for every attempt. Predict the number of payments. Then, separately, remove `with lock:` (keep the block inside it) and explain why the output may not change although the program is now wrong.

<details><summary>Solution</summary>

A new key per attempt gives **3 payments**: each looks like a new intention.

Without the lock the output here stays the same, because the attempts are 250 ms apart, so there is never a moment when two look at the dictionary together. With two requests arriving within microseconds of each other, both could find no key and both charge. Tests that pass are weak evidence about concurrency. In a database, a unique constraint on the key gives you the atomic step.

</details>

### 5. Stop the storm

Your mobile app retries 3 times, your API gateway twice, and your service's database client twice, each time without delay. The database had a 30-second blip, and the system stayed down for 20 minutes. Explain, and propose changes.

<details><summary>Solution</summary>

Attempts multiply: up to 4 × 3 × 3 = 36 database calls per user action, all immediate. During the blip, requests piled up and each failure produced more. When the database returned, it faced many times its normal load, timed out again, and so produced yet more retries: a retry storm that no longer needed the original cause.

Changes: retry in one layer and remove the others; add exponential backoff with jitter and a small attempt limit; add a retry budget; give requests a deadline, so that abandoned work is dropped; have the service reject quickly when overloaded; and check that writes retried this way are idempotent. A circuit breaker would stop the calls during the outage.

</details>

## Check your understanding

```quiz
? A service has one shared pool of HTTP connections. A recommendations service becomes very slow, and soon checkout, which does not use it, starts failing too. What is happening?
% Debugging
+ Slow calls hold all the connections :: Yes, and nothing is left for checkout. Give each dependency its own limit, and a timeout that frees them.
- The slow service is sending bad data that corrupts checkout's requests :: Connections are not sharing data. They are being held and not returned.
- Checkout is retrying the recommendations service :: Checkout does not call it at all.
- The DNS record for checkout expired :: That would not start in step with another service slowing down.
! What do the two features have in common inside your service?
@ pool exhaustion

? A client has a 5-second read timeout, yet one download kept a worker busy for an hour. How?
- The read timeout is only applied while connecting :: That is the connect timeout.
- The timeout was rounded up to hours by the operating system :: Socket timeouts are honoured at far finer precision.
+ Data kept trickling in :: Right. Each arrival started the wait again. Only a limit on the whole operation bounds its total length.
- A pool cannot close a connection that is in use :: The code using it can close it. Nothing was asking it to.
@ timeouts

? Service A gives a user request 2 seconds. After 1.5 seconds of work it must call B, whose usual timeout is 1 second. What should A do?
% Scenario
- Use 1 second, because B needs what it needs :: The answer would arrive after A's caller had given up.
+ Give B only what remains :: Yes. At most half a second, and tell B so: B learns how long its work is still wanted.
- Restart the 2-second budget for the call to B :: That only moves the problem to A's caller, who is still counting.
- Call B with no timeout and let B decide :: A would then wait without limit if B never answered.
@ deadlines

? A thousand clients lose their connection when a server restarts. All use exponential backoff without jitter. What happens when the server returns?
- The waits grow, so the clients arrive one at a time :: Every client computes the same waits, so they stay together.
- The server is protected, because backoff limits the rate of each client :: Each client is slowed, but the thousand still arrive at the same moments.
- Only the first client gets through, and the rest give up for good :: Nothing makes them give up. They return after the next wait.
+ They return in synchronised waves that overload it, with quiet gaps between :: Right. Randomising the waits spreads the same calls over the gap.
! All of them failed at the same moment. What do they compute next?
@ backoff and jitter

? Four layers each make up to 3 attempts at the layer below. The bottom service is failing. How many calls can one user request cause there?
- 12, three for each of the four layers :: Attempts multiply through the layers. They do not add.
- 64, four to the power of three :: That would be three layers of four attempts.
+ 81 calls :: Yes. Three multiplied by itself four times. It is why retries belong in one layer.
- 3, because lower retries replace the upper ones :: Each upper attempt starts a full set of lower ones.
@ retry amplification

? A client sends `POST /transfer` with an idempotency key, times out, and retries with a newly generated key. What can go wrong?
+ The transfer can happen twice, since the server sees two different operations :: Right. The key must be created once per intention and reused by every attempt.
- The server rejects the second request with a conflict :: It has no way to connect the two requests, so there is no conflict to detect.
- Nothing, because POST requests are idempotent when they carry a key :: Only repeats of the same key are recognised.
- The first transfer is cancelled by the second key :: A new request cannot undo work already done.
@ idempotency keys

? A server must save an idempotency key and the payment. A colleague saves the payment first and the key in a separate step afterwards. What is the flaw, and how would you fix it?
% Design challenge
! What if the process stops between the two steps?
= If the server crashes, or the second write fails, **the payment exists and the key does not**, so the retry pays again. (Saving the key first has the opposite fault: a retry is told the work was done when it was not.)

Save both **in one database transaction**, so that either both happen or neither, and make the key unique so that two concurrent attempts cannot both succeed. If the payment is made by an outside provider, a local transaction cannot cover it: send the provider an idempotency key too, record the attempt as pending before calling, and check its outcome afterwards.
@ idempotency keys
```

## Summary

- A **pool** reuses connections and also limits how much one dependency can take from you. In use = rate × time held. **Exhaustion** usually means something downstream is slow.
- Set **connect**, **read** and **total** limits. Pass a **deadline** down a chain, so nobody works for a caller who has left.
- A timeout means the outcome is **unknown**, not that it failed.
- Retry only what may succeed **and** is safe to repeat, with **exponential backoff and jitter**, a small limit, in **one layer**.
- Retries **multiply**. Budgets and circuit breakers keep a fault from becoming a storm.
- An **idempotency key**, created once per intention and stored atomically with the effect, makes a repeat harmless.

You can now make one service call another and survive when the other misbehaves. But what should the two of them say? Which address stands for an order, which method cancels it, how to page through ten thousand results, how to report an error so that the caller knows whether to retry, and how to change any of it without breaking clients you do not control. Those are questions of [API design](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md), next.

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can size a connection pool with Little's law and explain why a bigger one may not help
I can name the timeouts on a call and say which of them limits its total length
I can list what may have happened to a request that timed out
I can decide whether a given failed request should be retried
I can explain what jitter fixes that backoff alone does not
I can compute the worst-case load that layered retries produce
I can design idempotency keys, including concurrent attempts and crashes
I ran the three programs and can explain each line of their output
```
