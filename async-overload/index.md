# Asynchronous Processing and Overload

> Why an overloaded server finishes less useful work, how to refuse the least important work early, and why overload can outlast its cause.

Source: https://sanoy24.github.io/system-design-academy-site/async-overload/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Under overload, a server can be busy all day for callers who have already left. Refuse early, and keep the work that still helps somebody.

A shop's order API can finish 100 requests a second. One evening 120 a second arrive. Every caller is inside its [rate limit](https://sanoy24.github.io/system-design-academy-site/rate-limiting/index.md), so the limiter says yes to all of them.

It is only 20 requests a second too many, so you might expect about 100 to succeed and 20 to fail. What happens can be far worse. The extra requests form a line, and the line grows by 20 every second. After 25 seconds it holds 500 requests, and a new one waits 5 seconds before anyone looks at it. The callers give up after half a second. The server does not know that. It works through the line in order, as fast as it can, and almost every answer it produces goes to somebody who has already left.

The server is busy and reports success. The shop is down.

A limiter answers "may this caller do one more thing?". This chapter asks: **can the system do one more thing right now?** If not, something must wait, be refused or be thrown away. You choose which, or the machine chooses.

## What you will learn

By the end of this chapter you should be able to:

- Decide which work can leave the request, and give the caller an honest answer about it.
- Explain why an overloaded server can finish much less useful work than its capacity.
- Refuse work early and cheaply, the least important first, using signals that show real overload.
- Carry backpressure from a database all the way to the client, and find the link that drops it.
- Explain why a system can stay overloaded after the cause has gone, and recover it.

You should know [retries, dead letters and backpressure](https://sanoy24.github.io/system-design-academy-site/failure-handling/index.md) and [rate limiting](https://sanoy24.github.io/system-design-academy-site/rate-limiting/index.md).

## A hospital emergency room

An emergency room has a fixed number of doctors. On a bad night, more patients arrive than they can see.

The room does not treat people strictly in order of arrival. A nurse at the door decides in a minute what each needs: now, later, or "the clinic tomorrow". A doctor's time is far scarcer, so the sorting happens at the door, and a person turned away is told at once and can go elsewhere. A person who leaves a name and a phone number for a routine result goes home and is called later, which empties a chair.

The nurse does three things this chapter covers: refusing early, ranking by importance, and moving work that can wait.

The comparison is weak in one way. A patient who gives up walks out, and the doctor sees an empty chair. A server usually sees nothing. It keeps treating the empty chair.

## Moving work out of the request

The cheapest way to survive a burst is to not do everything while the caller waits. **Asynchronous processing** means the request only records what must be done, and the work happens later, usually in another process called a **worker**.

It helps when at least one of these is true:

- The work takes longer than a caller should wait: a report, a video conversion, a bulk import.
- The caller does not need the result to continue: a receipt email, updating a search index.
- Work arrives in bursts and may be done at a steady rate.
- The work calls something slow or unreliable that would otherwise hold the request.

It does not help when the caller cannot go on without the answer, such as a password check, or when the work takes a few milliseconds and a queue would add more delay and more parts than it saves.

[Synchronous and asynchronous communication](https://sanoy24.github.io/system-design-academy-site/async-communication/index.md#answering-when-the-work-is-not-finished) introduced the reply `202 Accepted` with a status address. Here is what has to be true for that reply to be honest.

```mermaid
sequenceDiagram
  participant C as Client
  participant A as API
  participant S as Job store
  participant W as Worker
  C->>A: POST /jobs (key)
  A->>S: room left? then save job
  A-->>C: 202, Location /jobs/1
  W->>S: claim job with a lease
  W->>S: save result, mark done
  C->>A: GET /jobs/1
  A-->>C: state done, result
```

1. The client sends the job with an [idempotency key](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#idempotency-keys). If the reply is lost, it sends the same key again and gets the same job, not a second one.
2. The API checks everything it can, then whether there is room. This is the last cheap moment to say no.
3. It saves the job **durably** and only then answers `202`. A job held only in memory dies with the process, after the user was told it was accepted.
4. A worker claims the job with a **lease**, a claim that expires. If the worker dies, the lease runs out and another worker takes the job. The job may then run twice, so a job with outside effects must be [idempotent](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md).
5. The status resource shows `queued`, `running`, `done` or `failed`. It must always reach a final state.

The HTTP standard is careful about what `202` promises: the request [might or might not eventually be acted upon](https://www.rfc-editor.org/rfc/rfc9110#section-15.3.3). Your product should be less vague. Tell the user that the report is being prepared and will arrive by email, not that it is done. Say how long it is likely to take, how to check, and what happens if it fails.

### When a queue only hides the overload

A queue turns a peak into a delay, but does nothing about a lasting excess. If 100 jobs a second arrive and workers finish 80, the backlog grows by 20 a second, which is 72,000 after an hour, and a new job then waits 15 minutes. Meanwhile the API answers `202` in a few milliseconds, its error rate is zero and its dashboards are green.

So watch the **age of the oldest waiting job**, which says in seconds how far behind you are. Amazon describes [measuring the age of messages in a queue](https://aws.amazon.com/builders-library/avoiding-insurmountable-queue-backlogs/) for this reason, and SQS publishes it as [`ApproximateAgeOfOldestMessage`](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-available-cloudwatch-metrics.html). And give the queue a limit, so that the API starts saying no when accepting would be a lie.

## Why overload is worse than "full"

Two words separate what a server does from what it achieves. **Throughput** is how many requests it finishes per second. **Goodput** is the part that is useful: finished [without errors and soon enough for the client to use the answer](https://aws.amazon.com/builders-library/using-load-shedding-to-avoid-overload/). An answer that arrives after the caller's [deadline](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#deadlines) counts in throughput and not in goodput.

**Offered load** is what arrives. Below capacity, goodput follows offered load. Above it, goodput should stay flat at the capacity. A server with no defence does something else: goodput **falls** as load rises, towards zero.

The reason is waste. Every late answer used a worker that could have served somebody who was still waiting. It gets worse: a client that gave up often retries, so the server now has two copies of the same request. Real servers also have costs that grow with the number of requests in progress: memory, context switches, lock waiting, garbage collection.

**Load shedding** is refusing or dropping work on purpose, so that the work you keep is finished in time. It is how you keep serving 100 a second when 120 arrive.

### Which waiting request next?

Once there is a line, the order in which you serve it matters.

- **FIFO** (first in, first out) is fair and right in normal times. Under overload it always picks the request that has waited longest, the one most likely to be abandoned.
- **LIFO** (last in, first out) picks the newest, which still has a caller. Old requests may wait for ever, so it needs a time limit that removes them.
- **Deadline check.** When a worker takes a request from the line, it drops it if too little time remains to finish it.
- **Controlled delay** looks at whether the line ever empties. A line that fills and drains is a burst, and is left alone. A line that has not been empty for a while is a **standing queue**, and requests in it are given much less patience.

The last idea comes from **CoDel**, an algorithm for [queues in network devices](https://www.rfc-editor.org/rfc/rfc8289). Meta's open source library has a version for request queues, with [a target wait of 5 ms and an interval of 100 ms](https://github.com/facebook/folly/blob/main/folly/executors/Codel.h). Facebook has also described **adaptive LIFO**: [first in, first out normally, newest first once a queue builds up](https://blog.acolyer.org/2015/11/19/fail-at-scale-controlling-queue-delay/).

## What to measure

To shed load you must know when you are overloaded. Processor use alone is a poor signal. A server whose threads are all waiting for a slow database has idle processors and no capacity at all, which is how [Slack's autoscaler was misled](https://sanoy24.github.io/system-design-academy-site/stateless-scaling/index.md). Requests per second is also poor, because one request may cost a thousand times more than another. Google's SRE book advises [measuring capacity in resources](https://sre.google/sre-book/handling-overload/) instead.

Two signals work well inside a service.

**Concurrency**: how many requests are in progress. [Little's law](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md#little-s-law) says it equals arrival rate times time in the system. At 200 requests a second and 0.1 s each, 20 are in progress. If the database slows and each takes 1 s, the same traffic needs 200. A limit of, say, 30 catches that at once, whatever the cause.

**Queue wait**: how long work sat before a worker took it. It is measured on one machine with one clock, and it rises only when you are behind. A long queue that drains quickly is fine. A short queue that never drains is not.

For judging the result, watch goodput, the rate of refusals, and the latency of **accepted** requests. Refusals are very fast, so mixing them into the latency graph [makes an overloaded service look quicker](https://aws.amazon.com/builders-library/using-load-shedding-to-avoid-overload/).

### A limit that finds itself

A fixed concurrency limit has to be chosen, and the right value changes when you add hardware, deploy slower code or lose part of a database. An **adaptive concurrency limit** adjusts itself from latency, much as [TCP congestion control](https://sanoy24.github.io/system-design-academy-site/tcp-udp/index.md) adjusts a window.

The idea: remember the best latency seen. When current latency is much higher, requests are waiting in a line somewhere, so lower the limit. When it is close to the best, try a higher limit. Netflix's [concurrency-limits](https://github.com/Netflix/concurrency-limits) library offers algorithms of this kind, and Envoy has an [adaptive concurrency filter](https://www.envoyproxy.io/docs/envoy/latest/configuration/http/http_filters/adaptive_concurrency_filter).

The weakness is in the word "best". If the work itself becomes slower, with no line at all, the method sees high latency and shrinks the limit, although more concurrency is what is needed. Real implementations keep remeasuring the baseline for this reason. Exercise 2 makes the failure happen.

## Where to refuse, what first, and what to say

### As early and as cheaply as possible

A request costs more the further it travels. Refused at the gateway, it costs almost nothing. Refused after parsing, authentication and three database queries, it has used the capacity you were trying to save, and the work is thrown away.

| Where | Knows | Good for |
|---|---|---|
| Client | Its own recent refusals | Not sending at all |
| Load balancer or gateway | Route, caller, total in flight | Coarse, cheap refusal |
| Service door | Its own concurrency and queue | The main defence |
| Before a costly step | Time left, cost of the step | Dropping doomed work |

Refusing is not free. Google notes that for a very cheap request, [rejecting it can cost almost as much as serving it](https://sre.google/sre-book/handling-overload/), and a server can spend most of its processor time saying no. So keep the refusal path short, and do not log a stack trace for each one. For the same reason their clients throttle themselves: each counts what it sent and what was accepted over the last two minutes, and once it has sent more than a multiple K of what was accepted (they generally prefer 2), it [rejects some requests locally](https://sre.google/sre-book/handling-overload/).

Once work is well advanced, the advice turns round. A request that is one step from done is worth more than a new one, so refuse the new one.

### The least important first

Not all requests are worth the same. A payment matters more than a list of suggestions, and a person more than a crawler. Give each request a **criticality** (a priority class), and let low classes hit their ceiling first.

Google's services use four classes, from `CRITICAL_PLUS` to `SHEDDABLE`, [propagate the class through their RPC system](https://sre.google/sre-book/handling-overload/) to downstream calls, and an overloaded server rejects the lower classes sooner. Set the class near the edge, from the route and the kind of caller. If any client may declare itself critical, soon they all will.

Two things must never be shed by accident. **Health checks**: if an overloaded server does not answer the load balancer's ping, it is [taken out of service and the rest get more load](https://aws.amazon.com/builders-library/using-load-shedding-to-avoid-overload/). And the tools your operators need to repair the system.

Priority does not stop one customer from using up a class, so keep per-customer [rate limits](https://sanoy24.github.io/system-design-academy-site/rate-limiting/index.md) too.

### What the caller is told

A refusal is a message, and a good one changes what happens next.

- **`503 Service Unavailable`** says the server is [temporarily unable to handle the request because of overload](https://www.rfc-editor.org/rfc/rfc9110#section-15.6.4) or maintenance. It is the usual answer for shedding.
- **`429 Too Many Requests`** says [this caller sent too many](https://www.rfc-editor.org/rfc/rfc6585#section-4). Use it for limits on a caller.
- **`Retry-After`** says how long to wait. Both codes may carry it.

Send the refusal fast. A slow "no" holds a connection and a thread, and a silent one makes the client wait out its whole timeout and then retry. The client, for its part, should use [backoff with jitter](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#exponential-backoff), honour `Retry-After`, and have a [retry budget](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#when-retries-make-things-worse).

### Work whose deadline has passed

The best work to drop is work nobody wants any more. Pass the [remaining time](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#deadlines) along with each request, and check it at the moments that cost something: when taking it from a queue, and before each expensive call. Google's advice is to [check the deadline left at each stage](https://sre.google/sre-book/addressing-cascading-failures/) before doing more work.

Start the clock early. Under extreme load, requests can wait in the operating system's [network buffers before your code reads them](https://aws.amazon.com/builders-library/using-load-shedding-to-avoid-overload/), so a timer started on reading is already late.

## Backpressure from end to end

[Failure handling](https://sanoy24.github.io/system-design-academy-site/failure-handling/index.md#backpressure) taught **backpressure**, a slow part telling the part before it to slow down, for one consumer and its queue. A real request passes through many links, and the signal has to cross every one.

```mermaid
flowchart TB
  C["Client"] --> G["Gateway"]
  G --> A["API"]
  A --> Q["Job queue"]
  Q --> W["Workers"]
  W --> D["Database"]
  D -.->|"slow"| W
  W -.->|"takes fewer"| Q
  Q -.->|"full"| A
  A -.->|"503, Retry-After"| G
  G -.->|"passed on"| C
```

Solid arrows carry work forward. Dotted arrows carry the signal back. Suppose the database slows from 10 ms to 100 ms per job, and the workers share a pool of 20 connections.

1. **Database.** It had room for 20 / 0.01 = 2,000 jobs a second. Now it has 200. Its only signal is that answers come late.
2. **Workers.** Each needs a connection, so at most 20 jobs run. A worker that has no free connection takes nothing new from the queue.
3. **Queue.** 500 jobs a second keep arriving and 200 leave. It grows by 300 a second.
4. **API.** When the queue reaches its limit, or its oldest job is too old, the API stops inserting and answers `503`.
5. **Gateway.** It passes the refusal and `Retry-After` on, and does not try again by itself.
6. **Client.** It waits, with jitter, or tells the user to come back later.

The limit needs care. With a 30 second useful wait, a count based on healthy speed is 2,000 × 30 = 60,000 jobs. At 200 a second, that queue takes five minutes to drain, and nearly everything in it is stale. A limit on the **age** of the oldest job follows the real speed by itself. With a count limit, you would want 200 × 30 = 6,000.

### When one link does not pass the signal on

| Broken link | What happens |
|---|---|
| Workers take messages with no limit | The backlog hides in worker memory and dies with the process |
| Callers wait for a pool with no timeout | Threads pile up in front of the database |
| Queue has no limit | The API keeps saying yes to work that will be late |
| API reports "queue full" as a 500 | Clients and tools cannot tell overload from a bug |
| Gateway retries refusals elsewhere | Each refusal is tried on more overloaded servers |
| Client retries at once | Refusals turn into extra load |

The gateway row is easy to get wrong. nginx by default passes a request to the next server after [an error or a timeout](https://nginx.org/en/docs/http/ngx_http_proxy_module.html), with no limit on the number of tries. A timeout is exactly what an overloaded server produces. It does not by default repeat a `POST` it has already sent, or retry a `503`. Adding `http_503` to that list sends every shed request round the whole group.

Cancellation is a signal too, and it travels forward. When a client disconnects, nginx by default [closes its connection to the server behind it](https://nginx.org/en/docs/http/ngx_http_proxy_module.html). Whether your code notices is another matter, and a query already running in the database carries on. PostgreSQL's `statement_timeout` is [off by default](https://www.postgresql.org/docs/18/runtime-config-client.html), so set it on the sessions that serve requests.

## Staying down after the cause has gone

Some overloads do not end when their cause ends. A paper on [metastable failures](https://sigops.org/s/conferences/hotos/2021/papers/hotos21-s11-bronson.pdf) describes systems that enter a bad state through a **trigger** and are then held there by a **sustaining effect**, a loop that the system itself creates.

- **Stable**: load is low enough that the system recovers from any trigger by itself.
- **Vulnerable**: the system is healthy, but a large enough trigger can tip it over. Many systems run here all the time, because it is efficient.
- **Metastable**: goodput is near zero and stays there until something pushes hard, usually by removing load.

Retries are the common loop. The paper's example is a database that is fast below 300 queries a second, with an application sending 280 and retrying once after 1 second. A 10 second network outage is the trigger. Afterwards, every query is slow, every query is retried, the load stays at 560, and so every query stays slow.

A cache can do the same. With a 90% hit rate, a database that serves 300 queries a second supports 3,000 requests a second. Empty the cache and all 3,000 reach the database, time out, and never refill it. [Caching patterns](https://sanoy24.github.io/system-design-academy-site/caching-patterns/index.md) covers the stampede that starts it.

A later [study of public incidents](https://www.usenix.org/conference/osdi22/presentation/huang-lexiang) examined 22 metastable failures at 11 organizations, and found that they caused at least 4 of 15 major Amazon Web Services outages in ten years.

### Getting out

Fixing the trigger is not enough. You must break the loop.

- **Cut the load**, far below normal. Google suggests, for a service whose instances are all crashing, being aggressive enough to [allow only 1% of the traffic](https://sre.google/sre-book/addressing-cascading-failures/), then raising it gradually as instances become healthy.
- **Stop the amplifier**: turn off retries, or cut their budget.
- **Throw away stale work**: purge or set aside the backlog, if the data allows it.
- **Stop making it worse**: a health check that restarts busy servers removes capacity during an overload.
- **Warm up** caches and connections before full traffic returns.

## Build it

The first four programs are simulations, so their numbers are the same on every run.

### Five queue policies

`goodput.py` has 4 workers that each take 40 ms, so the capacity is 100 requests a second. Clients give up after 500 ms. It runs 60 seconds at three offered loads and counts only answers that arrive in time.

```python
from collections import deque

WORKERS, SERVICE = 4, 40      # 4 workers, 40 ms each: 100 per second
PATIENCE = 500                # ms until the client gives up
SECONDS = 60


def run(rate, policy, limit=None):
    queue, free_at = deque(), [0] * WORKERS
    sent, good, waits, empty_at = 0, 0, [], 0
    for now in range(SECONDS * 1000):
        while sent * 1000 < rate * (now + 1):      # arrivals
            sent += 1
            if limit is None or len(queue) < limit:
                queue.append(now)
        for w in range(WORKERS):
            while free_at[w] <= now and queue:
                if policy == "lifo":
                    came = queue.pop()
                else:
                    came = queue.popleft()
                waited = now - came
                doomed = waited + SERVICE > PATIENCE
                if policy == "deadline" and doomed:
                    continue                        # doomed: skip it
                if policy == "codel" and now - empty_at > 100:
                    if waited > 10:
                        continue                    # standing queue
                free_at[w] = now + SERVICE
                if waited + SERVICE <= PATIENCE:
                    good += 1
                    waits.append(waited + SERVICE)
        if not queue:
            empty_at = now
    waits.sort()
    middle = waits[len(waits) // 2] if waits else 0
    return good / SECONDS, middle


RATES = (80, 120, 300)
print("good answers per second (median ms of the good ones)")
print(f"{'policy':22}" + "".join(f"{r:>9}/s in" for r in RATES))
for name, policy, limit in (
        ("FIFO, no limit", "fifo", None),
        ("FIFO, limit 200", "fifo", 200),
        ("FIFO, limit 40", "fifo", 40),
        ("skip expired", "deadline", None),
        ("LIFO", "lifo", None),
        ("controlled delay", "codel", None)):
    cells = [run(r, policy, limit) for r in RATES]
    print(f"{name:22}" + "".join(
        f"{g:>7.0f} ({m:>3})  " for g, m in cells).rstrip())
```

```text
good answers per second (median ms of the good ones)
policy                       80/s in      120/s in      300/s in
FIFO, no limit             80 ( 40)        5 (273)        1 (280)
FIFO, limit 200            80 ( 40)        5 (273)        1 (280)
FIFO, limit 40             80 ( 40)      100 (435)      100 (437)
skip expired               80 ( 40)      100 (497)      100 (500)
LIFO                       80 ( 40)      100 ( 44)      100 ( 40)
controlled delay           80 ( 40)      100 ( 50)      100 ( 50)
```

1. **Below capacity all six are identical.** You cannot test an overload defence with normal traffic.
2. **With no limit, goodput falls from 100 to 5** when 120 arrive. The server is as busy as before.
3. **A limit of 200 is no limit at all here.** 200 requests at 100 a second is a 2 second wait, four times what a client will wait. A limit of 40 is 0.4 seconds, and it restores full goodput.
4. **Skipping expired requests** also restores it, but the typical answer arrives just in time, with nothing left for a slow network or for the next service.
5. **LIFO and controlled delay** give full goodput **and** short waits. What LIFO's numbers hide is the requests that are never picked: they stay in memory until a limit or a time limit removes them.

The controlled delay here is a simplification: once the line has not been empty for 100 ms, it drops anything that waited more than 10 ms.

### Ranking requests

`priority.py` allows 20 requests in progress, each for 100 ms, so about 200 a second, and it has no queue. With ranking, checkout may use all 20 places, browsing only while fewer than 17 are taken, and the crawler only while fewer than 12 are.

```python
import heapq
import random

SERVICE = 0.1                    # seconds each: about 200 per second
CLASSES = ("checkout", "browsing", "crawler")
FLAT = {"checkout": 20, "browsing": 20, "crawler": 20}
RANKED = {"checkout": 20, "browsing": 17, "crawler": 12}


def run(ceiling, rates, seconds=60):
    rng = random.Random(7)
    arrivals = []
    for name in CLASSES:
        t = rng.expovariate(rates[name])
        while t < seconds:
            arrivals.append((t, name))
            t += rng.expovariate(rates[name])
    busy = []                 # finish times of requests in progress
    served = dict.fromkeys(CLASSES, 0)
    total = dict.fromkeys(CLASSES, 0)
    for t, name in sorted(arrivals):
        while busy and busy[0] <= t:
            heapq.heappop(busy)
        total[name] += 1
        if len(busy) < ceiling[name]:
            heapq.heappush(busy, t + SERVICE)
            served[name] += 1
    return "".join(f"{100 * served[n] / total[n]:>10.0f}%"
                   for n in CLASSES)


for title, rates in (
        ("Sale: 300/s offered", (60, 120, 120)),
        ("Checkout flood: 400/s offered", (280, 60, 60))):
    rates = dict(zip(CLASSES, rates))
    print(title)
    print(f"{'':10}" + "".join(f"{n:>11}" for n in CLASSES))
    print(f"{'no rank':10}" + run(FLAT, rates))
    print(f"{'ranked':10}" + run(RANKED, rates))
```

```text
Sale: 300/s offered
             checkout   browsing    crawler
no rank           62%        61%        62%
ranked            99%        71%         5%
Checkout flood: 400/s offered
             checkout   browsing    crawler
no rank           47%        48%        49%
ranked            64%        10%         0%
```

Without ranks, the sale fails 4 in 10 checkouts. With ranks almost none fail. The second case shows the limit of priority: checkout alone offers 280 a second to a service that can do about 200. Ranking cannot create capacity, so checkouts are refused too, and everything else is nearly shut off. If that is unacceptable, give each a small guaranteed share.

### An adaptive limit

`adaptive.py` is a model of the arithmetic, not a server. A request needs 50 ms of work. There are 24 slots, then from window 31 to 60 only 8, as when most of a database is lost. The controller estimates how many requests are only waiting, and moves the limit by one.

```python
SERVICE = 50.0                  # ms of real work for one request


def window(limit, slots):
    """One window of full load: (latency in ms, done per second)."""
    latency = SERVICE * max(1.0, limit / slots)
    return latency, min(limit, slots) / SERVICE * 1000


def adjust(limit, latency, best):
    queued = limit * (1 - best / latency)    # estimated waiting line
    if queued < 3:
        return limit + 1
    if queued > 6:
        return limit - 1
    return limit


limit, best = 10, float("inf")
print("window  slots  limit  latency  done/s   fixed limit 30")
for n in range(1, 91):
    slots = 8 if 31 <= n <= 60 else 24       # capacity falls, returns
    latency, rate = window(limit, slots)
    fixed, _ = window(30, slots)
    best = min(best, latency)
    if n in (1, 10, 20, 30, 31, 35, 45, 60, 61, 75, 90):
        print(f"{n:>6}{slots:>7}{limit:>7}{latency:>7.0f} ms"
              f"{rate:>8.0f}{fixed:>12.0f} ms")
    limit = adjust(limit, latency, best)
```

```text
window  slots  limit  latency  done/s   fixed limit 30
     1     24     10     50 ms     200          62 ms
    10     24     19     50 ms     380          62 ms
    20     24     27     56 ms     480          62 ms
    30     24     27     56 ms     480          62 ms
    31      8     27    169 ms     160         188 ms
    35      8     23    144 ms     160         188 ms
    45      8     14     88 ms     160         188 ms
    60      8     14     88 ms     160         188 ms
    61     24     14     50 ms     280          62 ms
    75     24     27     56 ms     480          62 ms
    90     24     27     56 ms     480          62 ms
```

When capacity falls, the limit comes down from 27 to 14, latency falls back towards 88 ms, and the same 160 requests a second are done. A fixed limit of 30 does no more work and keeps everyone waiting 188 ms. When capacity returns, the limit climbs again without anyone changing a setting.

### A retry storm that does not stop

`metastable.py` serves 100 requests a second and receives 70. A client waits 1 second, then tries again, at most 3 attempts. From second 10 to second 20 the server does nothing. That is the whole trigger.

```python
from collections import deque

RATE, SERVICE = 70, 10       # 70 new requests/s; 10 ms each: 100/s
PATIENCE, TRIES = 1000, 3    # client waits 1 s, then tries again
OUTAGE = range(10_000, 20_000)        # the trigger: 10 s of nothing


def run(skip_expired=False, budget=None, limit=None):
    queue, timers = deque(), deque()  # (sent at, request, attempt)
    done, good = set(), [0] * 12      # good answers per 10 s
    new, retries, free_at = 0, 0, 0

    def send(now, request, attempt):
        timers.append((now, request, attempt))
        if limit is None or len(queue) < limit:
            queue.append((now, request))

    for now in range(120_000):
        while new * 1000 < RATE * (now + 1):
            send(now, new, 1)
            new += 1
        while timers and timers[0][0] + PATIENCE <= now:
            _, request, attempt = timers.popleft()
            if request in done or attempt == TRIES:
                continue
            if budget is not None and retries >= budget * new:
                continue
            retries += 1
            send(now, request, attempt + 1)
        while queue and free_at <= now and now not in OUTAGE:
            sent, request = queue.popleft()
            late = now + SERVICE - sent > PATIENCE
            if late and skip_expired:
                continue
            free_at = now + SERVICE
            if not late and request not in done:
                done.add(request)
                good[now // 10_000] += 1
    return [g // 10 for g in good]


print("good answers per second in each 10 s; outage in 10 to 20 s")
print(f"{'':20}" + "".join(f"{s:>4}" for s in range(0, 120, 10)))
for name, options in (
        ("as built", {}),
        ("retry budget 10%", {"budget": 0.1}),
        ("skip expired work", {"skip_expired": True}),
        ("queue limit 50", {"limit": 50})):
    print(f"{name:20}" + "".join(f"{g:>4}" for g in run(**options)))
```

```text
good answers per second in each 10 s; outage in 10 to 20 s
                       0  10  20  30  40  50  60  70  80  90 100 110
as built              70   0   0   0   0   0   0   0   0   0   0   0
retry budget 10%      70   0   0   0   0  55  70  70  70  70  70  70
skip expired work     70   0  82  70  70  70  70  70  70  70  70  70
queue limit 50        70   0  75  70  70  70  70  70  70  70  70  70
```

**As built, the service never comes back.** The outage lasted 10 seconds, and 100 seconds later goodput is still zero, with a load that was comfortable before. Each request now costs three attempts, 210 a second against a capacity of 100, so the line only grows and every answer is late.

A **retry budget** removes the amplification, but the old backlog must still be worked off, so recovery takes about 30 more seconds. Here the budget is counted over the whole run; a real one uses a recent window. **Skipping expired work** and a **queue limit** remove the backlog itself and recover at once. Use both kinds of defence: they cover different causes.

### An honest 202

`jobs_api.py` is a real HTTP server with a job table in SQLite and a worker in a separate process. At most 10 jobs may be waiting or running. It sends 30 jobs at once, kills a worker in the middle of a job, and lets another one finish it.

```python
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

LIMIT = 10          # jobs waiting or running, at most
LEASE = 1.0         # seconds a worker may hold a job
MAX_TRIES = 3


def connect(path):
    db = sqlite3.connect(path, timeout=30, isolation_level=None)
    db.execute("PRAGMA journal_mode=WAL")
    return db


def submit(db, key, n):
    """Count and insert in one write transaction, or two requests
    could both take the last free place."""
    db.execute("BEGIN IMMEDIATE")
    row = db.execute(
        "SELECT id FROM jobs WHERE key=?", (key,)).fetchone()
    if row is None:
        (open_jobs,) = db.execute(
            "SELECT count(*) FROM jobs "
            "WHERE state IN ('queued','running')").fetchone()
        if open_jobs < LIMIT:
            row = (db.execute("INSERT INTO jobs(key, n) VALUES (?,?)",
                              (key, n)).lastrowid,)
    db.execute("COMMIT")
    return row[0] if row else None


def work_one(db, crash=False):
    db.execute("BEGIN IMMEDIATE")
    job = db.execute(
        "SELECT id, n, tries FROM jobs WHERE state='queued' "
        "OR (state='running' AND lease_until < ?) "
        "ORDER BY id LIMIT 1",
        (time.time(),)).fetchone()
    if job is None:
        db.execute("COMMIT")
        return False
    job_id, n, tries = job
    if tries == MAX_TRIES:
        db.execute("UPDATE jobs SET state='failed' WHERE id=?",
                   (job_id,))
        db.execute("COMMIT")
        return True
    db.execute(
        "UPDATE jobs SET state='running', tries=?, lease_until=? "
        "WHERE id=?", (tries + 1, time.time() + LEASE, job_id))
    db.execute("COMMIT")
    if crash:
        os._exit(1)                        # die with the job claimed
    result = sum(range(n + 1))             # the slow work
    db.execute("UPDATE jobs SET state='done', result=? "
               "WHERE id=? AND tries=? AND state='running'",
               (result, job_id, tries + 1))
    return True


class Api(BaseHTTPRequestHandler):
    def reply(self, status, body, headers=()):
        data = json.dumps(body).encode()
        self.send_response(status)
        for name, value in headers:
            self.send_header(name, value)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        size = int(self.headers["Content-Length"])
        n = json.loads(self.rfile.read(size))["n"]
        db = connect(self.server.path)
        job_id = submit(db, self.headers["Idempotency-Key"], n)
        db.close()
        if job_id is None:
            self.reply(503, {"error": "queue full"},
                       [("Retry-After", "5")])
        else:
            self.reply(202, {"job": job_id},
                       [("Location", f"/jobs/{job_id}")])

    def do_GET(self):
        db = connect(self.server.path)
        row = db.execute(
            "SELECT state, tries, result FROM jobs WHERE id=?",
            (self.path.rsplit("/", 1)[1],)).fetchone()
        db.close()
        if row is None:
            self.reply(404, {"error": "no such job"})
        else:
            names = ("state", "tries", "result")
            self.reply(200, dict(zip(names, row)))

    def log_message(self, *args):
        pass


class Server(ThreadingHTTPServer):
    request_queue_size = 64


def call(method, url, key=None, n=None):
    http = HTTPConnection("127.0.0.1", 8600, timeout=30)
    body = None if n is None else json.dumps({"n": n})
    headers = {"Idempotency-Key": key} if key else {}
    http.request(method, url, body, headers)
    answer = http.getresponse()
    text = json.loads(answer.read())
    http.close()
    return answer.status, dict(answer.headers), text


def run_worker(path, *args):
    return subprocess.run(
        [sys.executable, __file__, "worker", path, *args]).returncode


def demo(folder):
    path = os.path.join(folder, "jobs.db")
    db = connect(path)
    db.execute("CREATE TABLE jobs(id INTEGER PRIMARY KEY, "
               "key TEXT UNIQUE, n INTEGER, "
               "state TEXT DEFAULT 'queued', "
               "tries INTEGER DEFAULT 0, "
               "lease_until REAL, result INTEGER)")
    server = Server(("127.0.0.1", 8600), Api)
    server.path = path
    threading.Thread(target=server.serve_forever, daemon=True).start()

    with ThreadPoolExecutor(30) as pool:
        answers = list(pool.map(
            lambda i: (i, call("POST", "/jobs", f"key-{i}", 1000)),
            range(30)))
    codes = [status for _, (status, _, _) in answers]
    print(f"30 at once: {codes.count(202)} x 202, "
          f"{codes.count(503)} x 503")

    winner, (_, headers, body) = min(
        (a for a in answers if a[1][0] == 202),
        key=lambda a: a[1][2]["job"])
    print("202 Location:", headers["Location"])
    again = call("POST", "/jobs", f"key-{winner}", 1000)
    print("same key again:", again[0], again[2])

    print("worker exit code:", run_worker(path, "crash"))
    print("after the crash:", call("GET", headers["Location"])[2])
    time.sleep(LEASE + 0.2)
    run_worker(path)
    print("after another worker:",
          call("GET", headers["Location"])[2])
    status, _, _ = call("POST", "/jobs", "late", 5)
    print("new job, now that there is room:", status)
    server.shutdown()
    server.server_close()
    db.close()


if __name__ == "__main__":
    if len(sys.argv) > 1:                  # worker process
        db = connect(sys.argv[2])
        while work_one(db, crash="crash" in sys.argv):
            pass
        db.close()
    else:
        with tempfile.TemporaryDirectory() as folder:
            demo(folder)
```

```text
30 at once: 10 x 202, 20 x 503
202 Location: /jobs/1
same key again: 202 {'job': 1}
worker exit code: 1
after the crash: {'state': 'running', 'tries': 1, 'result': None}
after another worker: {'state': 'done', 'tries': 2, 'result': 500500}
new job, now that there is room: 202
```

What a crash does at each point:

- **After the job is saved, before the reply.** The client retries with the same key and gets the same job.
- **After the claim.** The job says `running` until the lease expires, then another worker takes it. That is what the run shows.
- **After the work, before `done` is saved.** The work runs again. Here it only computes a number. Sending an email or charging a card would need its own idempotency key.
- **Three times on one job.** It becomes `failed`, so it cannot block the queue for ever. A real service also stores the reason.

A worker whose lease expired could finish late; the attempt number in the last update makes that result ignored. For a fuller worker, with delays between retries and a dead-letter state, use the [job queue lab](https://sanoy24.github.io/system-design-academy-site/failure-handling/index.md#a-job-queue-of-your-own). On PostgreSQL, several workers would claim with [`SKIP LOCKED`](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md).

## Worked example: a month-end rush

An accounting product builds reports. It has 8 workers, the database can bear no more, and a report takes 20 seconds. That is 3 reports a minute for each worker, **24 a minute** in all. Normal demand is 10 a minute. On the last day of the month it is 60 a minute for half an hour. These are example figures.

**Accept everything.** The backlog grows by 36 a minute to **1,080**. The last report of the rush waits 1,080 / 24 = **45 minutes**. After the rush, spare capacity is 24 − 10 = 14, so the backlog takes about **77 minutes** to clear. Users see "preparing" for most of an hour, and many ask again.

**Choose a useful wait.** Say a report is still useful within 15 minutes. The limit is 24 × 15 = **360** jobs. It fills after 10 minutes. For the other 20 minutes, 36 requests a minute are refused, 720 in all, and each user is told at once to try again later. Those accepted wait at most about 15 minutes, and the backlog is gone 26 minutes after the rush.

**Then improve the product.** A second request for a report already queued returns the same job, so impatient clicks add nothing. Reports for closing the books go in a higher class than dashboard exports. Month end is on the calendar, so scheduled reports can be built the night before. More workers would help only if the database had room, because [adding consumers does not move a shared bottleneck](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md).

Now the shop's order API, where callers wait. Its concurrency limit comes from Little's law: 200 requests a second × 0.1 s = 20 in progress.

| Request | When short of capacity | Reason |
|---|---|---|
| Health check | Always answer, cheaply | Losing servers makes it worse |
| Checkout | Refuse last | Lost sales |
| Product page | Serve a cached copy, then refuse | A slightly old price list is usable |
| Recommendations, crawler | Refuse first | The page works without them |

Serving a cheaper answer instead of a refusal is **graceful degradation**, which [circuit breakers, bulkheads and degradation](https://sanoy24.github.io/system-design-academy-site/containing-failure/index.md) takes up in full.

## Trade-offs

| Tool | Protects against | Costs |
|---|---|---|
| Queue for later | Short peaks, slow work | Delay, a status to build, one more system |
| Concurrency limit | Anything that makes requests slow | Choosing or adapting the number |
| Queue wait limit, LIFO | Standing queues, abandoned work | Unfair to some callers |
| Priority classes | Losing the important work | Someone must rank, and keep ranking |
| Autoscaling | Lasting growth | Minutes of delay, money, other limits |

[Autoscaling](https://sanoy24.github.io/system-design-academy-site/stateless-scaling/index.md) and shedding answer different time scales. Shedding acts in milliseconds and keeps you alive while new servers start. But they can fight: if shedding holds processor use below the level at which the autoscaler adds servers, [the servers never arrive](https://aws.amazon.com/builders-library/using-load-shedding-to-avoid-overload/). Scale on a signal that shedding does not hide, such as refusals.

**When none of this is needed.** A small internal tool far below capacity needs a sensible timeout and a bounded connection pool, not priority classes. Every mechanism here is more code that runs only on the worst day, which is the day it is least tested.

## In real systems

**Google** describes clients that throttle themselves, four criticality classes, and two [retry budgets](https://sre.google/sre-book/handling-overload/): at most three attempts for a request, and retries only while they are under 10% of a client's requests. For queues, its SRE book suggests keeping them [small relative to the thread pool](https://sre.google/sre-book/addressing-cascading-failures/), 50% or less for steady traffic, so that overload is refused early.

**Amazon** recommends [load testing far past the breaking point](https://aws.amazon.com/builders-library/using-load-shedding-to-avoid-overload/) and checking that goodput stays flat. For asynchronous systems it describes [separate and spillover queues for noisy customers, moving old traffic aside, and dropping expired messages](https://aws.amazon.com/builders-library/avoiding-insurmountable-queue-backlogs/). Moving old messages to another queue is a way to get roughly LIFO behaviour from a queue that does not offer it.

**Kubernetes** protects its API server with [API Priority and Fairness](https://kubernetes.io/docs/concepts/cluster-administration/flow-control/). Requests are classified into priority levels, each with its own concurrency limit. Within a level, fair queuing stops one flow from starving the others, and a level may either queue the excess or reject it with `429`.

**Envoy** and Netflix's library, linked above, put adaptive limits in a proxy or a library, outside the business code.

## Common mistakes

**Accepting everything because the queue can hold it.** Disk space is not the limit. The longest useful wait is.

**Watching only processor use.** A server full of threads waiting on a slow dependency looks idle and serves nobody.

**Answering `202` before the job is durable**, or never giving it a final state. The user waits for something that no longer exists.

**Testing only up to capacity.** Overload paths never run until the worst moment. Google advises [exercising degraded modes on purpose](https://sre.google/sre-book/addressing-cascading-failures/).

**Calling it fixed when the trigger is fixed.** If goodput stays low, a loop is sustaining the failure. Cut the load.

## Exercises

### 1. Sync or async

A sign-up request checks that the email is free, creates the account, sends a welcome email and builds a sample project that takes 20 seconds. Which steps stay in the request?

<details><summary>Solution</summary>

Checking the email and creating the account stay: the user needs the answer to continue, and a unique constraint must decide at once. The welcome email and the sample project become jobs, saved in the same transaction as the account (an [outbox](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md)), so that neither can be lost. The screen shows "setting up your sample project" with a real state.

</details>

### 2. Fool the adaptive limit

In `adaptive.py`, keep 24 slots all the time, but make the work itself take 150 ms in windows 31 to 60. There is now no lack of capacity. Predict the limit, then change the program.

<details><summary>Solution</summary>

Pass the service time into `window` and set it per window. The controller still compares with the best latency of 50 ms, so it estimates that two thirds of all requests are waiting in line. The limit falls from 27 to 8, and completions fall from 160 to 53 a second, although 24 slots stand mostly empty. A real controller must forget old baselines, at the risk of accepting a standing queue as normal.

</details>

### 3. Remove the amplifier

In `metastable.py`, set `TRIES = 1`, so nobody retries. Does "as built" recover, and when? What does this say about the cause of the outage?

<details><summary>Solution</summary>

It recovers in the fifth column, seconds 40 to 50. The 10 second outage left about 700 requests in line, worked off at 100 − 70 = 30 a second, about 23 seconds. With three attempts it never recovers. The outage was the trigger; the retries were what kept the service down.

</details>

### 4. Break the admission check

In `jobs_api.py`, delete the `BEGIN IMMEDIATE` and `COMMIT` lines inside `submit`, and add `time.sleep(0.01)` just before `if open_jobs < LIMIT`. What goes wrong?

<details><summary>Solution</summary>

More than 10 jobs are accepted. In nine runs it was anything from 11 to all 30; the number varies. Several requests read the same count, and each then inserts. A limit that is checked and then applied in two separate steps is not a limit under load. With the transaction restored, the sleep makes the program slower but the result stays exactly 10.

</details>

## Check your understanding

```quiz
? A service can finish 100 requests a second. 130 arrive, clients wait 1 second, and the queue is unbounded and first in, first out. After a few minutes, how much useful work does it do?
% Scenario
- About 100 a second :: That is its throughput. Most of those answers arrive after the client has gone.
+ Close to none :: Yes. The wait exceeds 1 second and keeps growing, so nearly every answer is late.
- About 70 a second :: Nothing reduces the load fairly like that without a mechanism that drops work.
- About 130 a second, more slowly :: It cannot finish more than its capacity.
! Ask how long a new request waits.
@ goodput

? Workers finish 50 jobs a second and a result is useless after 20 seconds. What is a sensible queue limit?
- As large as the disk allows :: Most of that queue would be finished too late.
- 50 :: That is one second of work and would refuse short bursts you could serve.
+ About 1,000 :: Yes. Capacity times the longest useful wait, 50 × 20.
- 20 :: Seconds are not a job count.
@ queue limit

? A service's threads are all waiting on a slow database. Processor use is 15%. Which signal shows that it is overloaded?
% Debugging
- Processor use :: It says the machine is idle, which is misleading here.
- Requests per second :: The rate may be normal or even lower than usual.
+ Requests in progress and their wait :: Yes. Both rise sharply when each request takes longer.
- Free disk space :: It is unrelated to this failure.
@ measuring overload

? A gateway is configured to try the next server when one answers `503`. The servers shed load with `503`. What happens during an overload?
% Scenario
- Nothing, the gateway balances the load :: If all servers are overloaded there is no free one to find.
- Clients receive fewer errors and the load falls :: The number of attempts rises.
+ Each refused request is sent to more busy servers :: Yes. The refusal becomes extra load across the whole group.
- The servers stop shedding :: They keep shedding, more often than before.
@ backpressure

? A queue fills, and the API then answers `202` but silently discards the job. What is wrong?
- Nothing, shedding may drop any work :: Shedding must not contradict a promise already given to the caller.
+ The caller was told it was accepted :: Yes. Refuse with `503` before accepting, or record the job as failed.
- The API should have answered `200` :: That would promise even more.
- The queue should have no limit :: Then the job would be kept and done far too late.
@ asynchronous processing

? An outage of a few seconds ends, but goodput stays near zero for an hour with normal traffic. What is the most likely explanation and first action?
% Debugging
- The hardware is still broken, so replace it :: Nothing suggests a hardware fault after the outage ended.
+ A loop such as retries sustains it, so cut load :: Yes. Reduce traffic and retries until the backlog clears, then ramp up.
- The queue is too small, so enlarge it :: A larger queue holds more stale work.
- Caches are too large, so clear them :: Emptying a cache adds load to what is behind it.
@ metastable failure

? Why can a standing queue be better served newest first? Name the price.
= The oldest requests are the most likely to have been abandoned by their callers, so work on them is wasted. The newest still have someone waiting, so serving them raises goodput and lowers latency for those served. The price is unfairness: old requests may never be picked, so they need a time limit that removes them, and LIFO breaks any need for ordered processing.
! Think about who is still waiting.
@ LIFO

? Your report service answers `202` in 5 ms and has no errors, yet users complain. What do you check, and what do you change?
% Design challenge
= Check the age of the oldest waiting job and the backlog, since the API's own latency and error rate say nothing about the work behind it. If jobs arrive faster than they finish, add capacity only where the real bottleneck allows, limit the queue by useful waiting time, refuse with 503 and Retry-After when it is full, show users a real state and expected time, and alarm on job age.
! What does the API not measure?
@ asynchronous processing
```

## Summary

- **Asynchronous processing** moves work out of the request. An honest `202` needs a durable job, a way to see its state, a final state, and a limit.
- A queue absorbs a **peak**, never a lasting **excess**. Watch the age of the oldest job.
- Under overload, **goodput** can fall towards zero while the server stays busy, because it works for callers who have left.
- **Load shedding** refuses early and cheaply, the least important first, and says so with `503` or `429`. Measure concurrency and queue wait, not processor use alone.
- **Backpressure** must cross every link from the database to the client. One link that buffers without limit or retries on refusal breaks it.
- A **metastable failure** outlives its trigger because of a sustaining loop. Recovery means cutting load and removing the loop.

This chapter treated the database's capacity as fixed. Before refusing work, ask why each query takes as long as it does, and what would move that limit. That is [finding and fixing database bottlenecks](https://sanoy24.github.io/system-design-academy-site/database-scaling/index.md).

## Mastery checklist

```checklist
I can decide which parts of a request can safely run later
I can design a 202 reply that survives a crash at any step
I can explain why goodput falls under overload, with numbers
I can size a queue limit from capacity and useful waiting time
I can choose what to measure and where to refuse
I can rank requests and say what each class gets when capacity runs out
I can trace backpressure through every link and find a broken one
I can recognise a metastable failure and say how to get out of it
```
