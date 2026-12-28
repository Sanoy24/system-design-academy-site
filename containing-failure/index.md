# Circuit Breakers, Bulkheads and Degradation

> Keep one failing dependency from taking everything down: timeouts from real latencies, retry budgets, breakers, bulkheads and graceful degradation.

Source: https://sanoy24.github.io/system-design-academy-site/containing-failure/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> A slow dependency is worse than a dead one, because it holds your threads. Limit how much each dependency can take from you.

A shop's product page shows the price, the stock and a few customer reviews. The reviews come from a small separate service that nobody considers important.

One afternoon that service starts taking 30 seconds to answer. It returns no errors. Within a minute the whole shop is down: the basket, the checkout and the login, none of which show a single review. The web servers are running and their processors are idle. Every one of their threads is waiting for reviews.

Nothing is broken enough to fail over. No server fails a health check until it is already too late. The fault is small, and the design let it spread. This chapter is about the walls and switches that stop a small fault at the place where it started.

## What you will learn

By the end of this chapter you should be able to:

- Choose a timeout from measured latencies, and fit timeouts along a chain of calls.
- Limit retries as a share of traffic with a retry budget.
- Explain the three states of a circuit breaker, and when a breaker does harm.
- Size a bulkhead, so that one dependency can occupy only part of a service.
- Design what a page shows when a part of it is missing.
- Put these parts around a call in the right order.

This chapter builds on [high availability](https://sanoy24.github.io/system-design-academy-site/high-availability/index.md) and on [overload](https://sanoy24.github.io/system-design-academy-site/async-overload/index.md).

## A ship with walls

A ship's hull is divided by walls into compartments. A hole floods one compartment and the ship stays afloat. Without walls, the same hole sinks it.

The walls do not repair the hole. They decide how much of the ship one hole can take. They also cost something: space is divided, and cargo that does not fit in one compartment cannot borrow from an empty one.

A house offers the second picture. When a faulty kettle draws too much current, a circuit breaker cuts that circuit before the wires burn, and someone switches it back later to see whether the fault has gone.

The comparisons are weak in one way. A flooded compartment is obvious. A slow dependency looks healthy to many checks, and software has to decide from a handful of results whether something is wrong.

## How a small fault spreads

[One slow service takes the others down](https://sanoy24.github.io/system-design-academy-site/async-communication/index.md#how-one-slow-service-takes-the-others-down) by holding things. A request that waits holds a thread, a connection and memory. [Little's law](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md#little-s-law) gives the count: arrivals per second multiplied by seconds each.

At 50 calls a second and 50 ms each, a dependency holds 2.5 threads on average. If it stops answering and the timeout is 1 second, the same traffic holds 50. If the service has 20 threads, all of them are soon waiting, and requests that never needed that dependency find no thread. Its own callers now see it as slow, and the failure moves one level up. This is a **cascading failure**.

A dependency you cannot do without is a **hard** dependency. One you can do without is a **soft** one ([reliability basics](https://sanoy24.github.io/system-design-academy-site/reliability-basics/index.md) introduced them). The reviews are soft by intention and hard by design, because nothing limits what waiting for them costs.

Five tools limit that cost.

| Tool | The question it answers |
|---|---|
| **Timeout** | How long may one call wait? |
| **Retry budget** | How much extra traffic may retries add? |
| **Circuit breaker** | Should this call be made at all right now? |
| **Bulkhead** | How much of my service may this dependency occupy? |
| **Graceful degradation** | What does the user get without it? |

## Choosing a timeout

[Connections, timeouts and retries](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#timeouts) covers the kinds of timeout and deadlines. The hard question is the number.

A timeout that is too short abandons calls that would have succeeded, and each retry then adds load. A timeout that is too long lets a fault hold your threads. Amazon's engineers describe starting from [an acceptable rate of false timeouts, such as 0.1%](https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter), and taking the matching percentile of the dependency's latency, here p99.9. A **false timeout** is giving up on a call that was going to succeed.

The same article gives two warnings. Where the network to the client adds much delay, as over the internet, the dependency's own latency is not enough. And where p99.9 is very close to p50, a little extra latency would time out many calls at once, so add padding.

So read a timeout as a price with two sides:

1. From the latency distribution, how many good calls does it cut off?
2. From Little's law, how many threads does it let a hung dependency hold?

The [first program](https://sanoy24.github.io/system-design-academy-site/containing-failure/index.md#choosing-from-a-distribution) below prints both. Measure latency at the **caller**, so that connection setup, queueing and the network are included, and measure again after changes. A timeout copied from another team, or left at a library default, answers neither question.

### Along a chain

Suppose service A calls B, and B calls C. If A gives up after 1 second while B allows C 3 seconds, B keeps working for a caller that has left, and so does C. Timeouts must **shrink as you go down**, and the retries of an inner call must fit inside the outer limit:

```text
attempts × timeout per attempt + pauses  <  the caller's timeout
2 × 200 ms + 50 ms = 450 ms              <  1,000 ms
```

Better than fixed numbers is a [deadline](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#deadlines) that travels with the request, so each service uses the smaller of its own timeout and the time left.

## Retry budgets

A retry helps with a fault that hits one request. It harms when the fault hits all of them: with 3 attempts per request, a dependency that is down receives three times its normal traffic, and through several layers [the multiplication compounds](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#when-retries-make-things-worse).

A limit on attempts per request does not fix this. A **retry budget** limits retries as a share of all requests. Take 1,000 requests a second and a budget of 10%.

| Fault | 3 attempts, no budget | With a 10% budget |
|---|---|---|
| 1% of calls fail once | about 1,010 calls | about 1,010 calls |
| All calls fail | 3,000 calls | about 1,100 calls |

The single failure is still retried. The outage is no longer multiplied. [The overload chapter](https://sanoy24.github.io/system-design-academy-site/async-overload/index.md#a-retry-storm-that-does-not-stop) shows a budget ending a retry storm.

Real systems express the budget in different ways, so read the units.

- **Google** describes [at most three attempts per request, and retries only while they stay below 10% of a client's requests](https://sre.google/sre-book/handling-overload/).
- **gRPC** describes [a token count per server](https://github.com/grpc/proposal/blob/master/A6-client-retries.md): a failed call takes 1 token, a success returns a fraction `tokenRatio`, and retries stop while the count is at or below half of `maxTokens`. With a ratio of 0.1, one success repays a tenth of a failure.
- **Envoy** has a retry budget measured against the requests in flight, with a [default of 20% and at least 3 concurrent retries](https://www.envoyproxy.io/docs/envoy/latest/api-v3/config/cluster/v3/circuit_breaker.proto).

A **minimum** matters at low traffic: 10% of 4 requests is less than one retry. A **window or a cap** matters too, so that a quiet night cannot save up thousands of retries to spend in the morning.

## Circuit breakers

A retry budget limits extra calls. It still lets every first attempt through, to wait for its timeout. When nearly all calls are failing, waiting is wasted: the user waits, a thread is held, and the struggling dependency gets more work.

A **circuit breaker** watches the results of calls and, when too many fail, refuses further calls for a while, at once and without using the network.

```mermaid
flowchart TB
  C["Closed:<br/>calls pass, results counted"] -->|"too many failures"| O["Open:<br/>calls refused at once"]
  O -->|"after a wait"| H["Half-open:<br/>a few trial calls"]
  H -->|"a trial fails"| O
  H -->|"trials succeed"| C
```

1. **Closed** is normal. The breaker keeps the last results, the **window**. When there are enough of them and the share of failures reaches a **threshold**, it opens.
2. **Open** refuses every call. The caller uses its fallback. The dependency gets no calls from this caller, and has room to recover.
3. After a wait, it becomes **half-open**: a few **trial calls** pass, and all others are still refused.
4. In the simulation below, one failed trial opens it again, and success of all the trials closes it.

What counts as a failure needs thought. Timeouts, refused connections and `5xx` answers show that the dependency is unwell. A `404` or `400` is the caller's mistake, and counting it lets one bad link open the breaker for everyone. Very slow successes can be counted as failures too.

### Try it

The simulation has a shop service with 10 threads that calls a reviews service. All its figures are examples. It opens when at least 5 calls are in a window of 10 and half or more failed, waits 5 seconds, and then allows 3 trials. A result from a call sent before the breaker last changed state is ignored.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/containing-failure/*

For each case, set the choices, press **Reset**, predict, then act. Choices are written as Reviews, Breaker, Timeout, Retries. Use **Step**, not Play, for one exact story.

1. **Slow, Off, 5 s, None.** Send 20. When are all 10 threads busy? Press **Other page** while they are. (All busy after 3.6 s, 3 requests get errors, and the other page gets an error too.)
2. **Slow, Off, 1 s, None.** Send 20. (At most 3 threads busy, no errors. The timeout alone contained it.)
3. **Slow, On, 1 s, None.** Send 20. (Opens at 2.6 s; 8 calls in all, 20 fallbacks; threads spent 8 s on reviews, against 20 s with the breaker off.)
4. **Slow, On, 5 s, None.** Send 20. (Opens only at 6.6 s, after 3 errors. A breaker learns of a timeout only when it fires, so a long timeout makes a slow breaker.)
5. **Down, Off, 1 s.** Send 20 with retries None, then 2, then "2, budget", pressing Reset between. (20, 60 and 24 calls.)
6. **Down, On, 1 s, None.** Send 20 and wait for "Next call is a trial". Choose **Healthy** and press **Send 1** three times, letting each finish. (Half-open, then closed.)

### When a breaker does harm

**A small window judges by luck.** Suppose one call in three fails, independently, and the threshold is half. The dependency is below the limit, yet by chance three of five calls in a row can fail. The [third program](https://sanoy24.github.io/system-design-academy-site/containing-failure/index.md#why-small-windows-lie) computes how often.

**A partial failure becomes a total one.** Let a database be split into 10 [shards](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md), with one sick. A breaker around "the database" sees at most about 10% failures and stays closed, so it does nothing. Give it a low threshold and it opens, cutting off the nine healthy shards. Marc Brooker argues that breakers [are designed to turn partial failures into complete failures](https://brooker.co.za/blog/2022/02/16/circuit-breakers.html). The answer is one breaker per unit that fails alone (a shard, a host, a cell), which means the caller must know the units.

**Unlike calls share one breaker.** A service offers a cheap lookup, 95 calls in 100, and a heavy report, 5 in 100. If every report times out, the failure share is 5% and the breaker never opens. If the report has a breaker of its own, it opens at once. The reverse also happens: a burst of failing reports opens a shared breaker and stops the healthy lookups. Group calls that fail together.

**Recovery takes longer.** The dependency may be healthy again while the breaker is still waiting, and users get fallbacks until the trials succeed. With many callers, their breakers reopen at different times, which is usually good. A fixed wait and a fixed event can also make them all send trials together.

**It adds a second behaviour.** Amazon's article on timeouts says breakers [introduce modal behavior into systems that can be difficult to test](https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter) and can add time to recovery. A retry budget gives part of the protection with no modes.

### A real library

The simulation is not any one product. The library resilience4j, by [default](https://resilience4j.readme.io/docs/circuitbreaker), has a window of 100 calls, needs 100 calls before it judges, stays open for 60 seconds and permits 10 trial calls. It decides after the trials by the failure rate, so one failed trial does not decide alone. It can also count slow calls, but by default a call is slow only after 60 seconds, and the threshold is 100% of calls, so set both before relying on it. It does not limit concurrency: its documentation says to use a bulkhead for that.

## Bulkheads

A **bulkhead** is a limit on how much of a shared resource one use may take. For a dependency, it is usually a limit on calls in flight: a counter that admits at most `n` calls, and refuses the next one at once. The same idea appears as:

- A **separate connection pool** for each dependency, with a short limit on waiting to acquire.
- A **separate thread pool** for each dependency, so that a call library that blocks cannot take the request threads.
- A **semaphore**, a plain counter around the call, cheaper than a thread pool.
- **Separate deployments** for separate kinds of traffic, so that a heavy export cannot slow the checkout. This costs the most and walls off the most.

To size one, use Little's law with the latency you expect when healthy, and add headroom. At 200 calls a second with a p99 of 140 ms, about 28 are in flight in a bad normal moment, so a limit of 30 or so fits. Too small and you refuse good traffic in a busy second. Too large and it is no wall. An [adaptive limit](https://sanoy24.github.io/system-design-academy-site/async-overload/index.md#a-limit-that-finds-itself) can find the number by itself.

The price is the ship's: an idle pool cannot lend to a busy one. At the edge, [API gateways](https://sanoy24.github.io/system-design-academy-site/api-gateways/index.md) apply the same limits so that one slow service cannot use every connection.

## Graceful degradation

**Graceful degradation** means giving a smaller, cheaper or older answer instead of an error. The [overload chapter](https://sanoy24.github.io/system-design-academy-site/async-overload/index.md) used it to shed work. Here the reason is that a part is missing.

Decide it per part of the page, and ask the product owner, because it changes what the business does.

| Part | Without its dependency | The user sees |
|---|---|---|
| Reviews | Hide the block | "Reviews are not available right now" |
| Recommendations | A fixed list of bestsellers | A normal-looking page |
| Stock | Do not promise; check at checkout | "Check availability at checkout" |
| Price | Cannot sell without it | An honest error for this product |
| Payment | Accept the order, charge later | "Payment pending" |

The common shapes are: leave the part out, use a **cached** older value, use a **default**, queue the work to do later, or switch to **read-only**. Say the truth where it matters. Showing an old price as current, or "no reviews" when reviews exist, is a wrong answer presented as a right one. An empty list and a failed call must look different in your code, and often on the screen. Take care with "charge later": if the first payment call timed out, the money may already have moved, so the later attempt must carry the same [idempotency key](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#idempotency-keys).

### Fallbacks can be the failure

A **fallback** is the code that produces the degraded answer. It runs rarely, so its bugs wait. Google's advice is that [the code path you never use is the code path that (often) doesn't work](https://sre.google/sre-book/addressing-cascading-failures/).

A fallback that does **more** work is the most dangerous. Amazon describes a retail site where web servers were given a way to read the database directly when caches failed. The caches failed together, every server took the fallback, and [the entire website went down because all web server processes were blocked on the database](https://builder.aws.com/content/3EuS9Sakq7L3VLQIF3qzfMfke1Y/avoiding-fallback-in-distributed-systems). Amazon's article prefers making the main path more reliable, or running both paths all the time so that the second is always exercised.

A safe fallback is **cheaper than the real call, needs no new dependency, and runs often enough to be trusted**. Force it on purpose in testing, and count how often it runs in production. A silent fallback hides an outage for weeks.

## Putting them in order

The parts wrap one another like layers around the call.

```mermaid
flowchart TB
  F["Fallback: outermost"] --> R["Retry, within budget and deadline"]
  R --> B["Circuit breaker"]
  B --> K["Bulkhead"]
  K --> T["Timeout around the call"]
```

1. The **fallback** is outside everything, because any layer can fail and the user still needs an answer.
2. **Retry** is outside the breaker, so every attempt passes the breaker and is counted by it. A refusal from an open breaker is not retried.
3. The **breaker** is outside the bulkhead: when open, nothing takes a slot.
4. The **bulkhead** holds a slot only while a call is in flight, not during the pause between attempts.
5. The **timeout** covers one attempt. The deadline covers the whole stack.

Libraries have their own default order. For resilience4j with Spring Boot it is [`Retry ( CircuitBreaker ( RateLimiter ( TimeLimiter ( Bulkhead ( Function ) ) ) ) )`](https://resilience4j.readme.io/docs/getting-started-3). Note one consequence: a refusal by your **own** bulkhead reaches the breaker, so decide whether that counts as a failure of the dependency. It usually should not.

Use these at **one** layer of the system for each call. A service mesh that retries, a library that retries and your own loop that retries multiply each other.

## Build it

### Choosing from a distribution

This program makes 100,000 latencies: most around 40 ms, and 0.3% that pay an extra 250 ms to open a connection. It is simulated, so use your own measurements. For each candidate timeout it shows the good calls cut off, and the threads held if the dependency hangs at 100 calls a second. Save it as `timeout_choice.py`:

```python
"""Choose a timeout from measured latencies (simulated here)."""
import random

RATE = 100                # calls a second to this dependency

rng = random.Random(7)
samples = []
for _ in range(100_000):
    ms = rng.lognormvariate(3.7, 0.5)       # most calls: about 40 ms
    if rng.random() < 0.003:                # a few open a new
        ms += 250                           # connection first
    samples.append(ms)
samples.sort()


def percentile(p):
    return samples[round(p / 100 * len(samples)) - 1]


p999 = percentile(99.9)
choices = [("p50", percentile(50)), ("p99", percentile(99)),
           ("p99.9", p999), ("p99.9 + 30%", p999 * 1.3),
           ("5 seconds", 5000.0)]
print(f"{'timeout':12}{'ms':>7}{'false per 10,000':>19}"
      f"{'threads if it hangs':>22}")
for name, limit in choices:
    false = sum(ms > limit for ms in samples) / len(samples)
    held = RATE * limit / 1000
    print(f"{name:12}{limit:7.0f}{false * 10_000:19.1f}{held:22.0f}")
```

```text
timeout          ms   false per 10,000   threads if it hangs
p50              40             5000.0                     4
p99             138              100.0                    14
p99.9           306               10.0                    31
p99.9 + 30%     398                0.1                    40
5 seconds      5000                0.0                   500
```

The median is useless: it abandons half of all calls. p99 looks tight and still cuts off 1 call in 100. The p99.9 line lands among the slow connection setups, where a small change moves many calls, and a 30% padding clears them for 9 more threads. The round number of 5 seconds never gives a false timeout and needs 500 threads on the bad day.

### Walls, in simulated time

A server has 20 threads. Every 10 ms a request arrives: at random either a product page, which calls reviews, or a cart page, which does not. The program runs 10 seconds of model time, so its output is exact. Save it as `bulkhead.py`:

```python
"""One server, 20 threads, two kinds of page, simulated time."""
import heapq
import random

THREADS = 20
PAGE_MS = 20              # the page's own work


def run(reviews_ms, timeout_ms, limit):
    busy, inside = [], []          # when each thread or call ends
    result = {"full": 0, "degraded": 0, "failed": 0,
              "cart": 0, "cart failed": 0}
    peak = 0
    rng = random.Random(1)         # the same requests in every case
    for i in range(1000):          # one request every 10 ms
        now = i * 10
        for heap in (busy, inside):
            while heap and heap[0] <= now:
                heapq.heappop(heap)
        product = rng.random() < 0.5   # the rest are cart pages
        if len(busy) == THREADS:
            result["failed" if product else "cart failed"] += 1
            continue
        hold = PAGE_MS
        if not product:
            result["cart"] += 1
        elif len(inside) == limit:           # bulkhead is full
            result["degraded"] += 1
        else:
            wait = min(reviews_ms, timeout_ms)
            heapq.heappush(inside, now + wait)
            hold += wait
            kind = "full" if reviews_ms <= timeout_ms else "degraded"
            result[kind] += 1
        heapq.heappush(busy, now + hold)
        peak = max(peak, len(busy))
    return result, peak


NEVER = 10**9                       # reviews does not answer
cases = [
    ("healthy, 1 s timeout", 50, 1000, THREADS),
    ("hung, 1 s timeout", NEVER, 1000, THREADS),
    ("hung, 100 ms timeout", NEVER, 100, THREADS),
    ("hung, 1 s, bulkhead of 5", NEVER, 1000, 5),
    ("hung, 30 s, bulkhead of 5", NEVER, 30_000, 5),
]
print(f"{'':26}{'--- product ---':>16}{'-- cart --':>11}")
print(f"{'case':26}{'full':>5}{'degr.':>6}{'fail':>5}"
      f"{'ok':>6}{'fail':>5}{'peak':>5}")
for name, reviews_ms, timeout_ms, limit in cases:
    r, peak = run(reviews_ms, timeout_ms, limit)
    print(f"{name:26}{r['full']:5}{r['degraded']:6}{r['failed']:5}"
          f"{r['cart']:6}{r['cart failed']:5}{peak:5}")
```

```text
                           --- product --- -- cart --
case                       full degr. fail    ok fail peak
healthy, 1 s timeout        473     0    0   527    0    7
hung, 1 s timeout             0   196  277   223  304   20
hung, 100 ms timeout          0   473    0   527    0   12
hung, 1 s, bulkhead of 5      0   473    0   527    0    7
hung, 30 s, bulkhead of 5     0   473    0   527    0    7
```

With a 1 second timeout and no wall, the server is full. 277 product pages fail, and so do 304 of the 527 **cart pages**, which never call reviews. That is the outage from the opening. A 100 ms timeout, or a bulkhead of 5, keeps every page served, without reviews. The last line shows that the wall holds even with a bad timeout, though the 5 pages that got a slot waited 30 seconds. A bulkhead protects **the service**. A timeout protects **the request**. Use both.

### Why small windows lie

One call in three fails, and the breaker opens at half. The program computes the chance that one look at `minimum` results is enough, and simulates how often a sliding window opens at some point. Save it as `windows.py`:

```python
"""How often does a breaker open when one call in three fails?"""
import random
from math import comb

FAIL = 1 / 3
TRIALS = 5000


def full_window(n):
    """Chance that n calls hold 50% failures or more."""
    return sum(comb(n, k) * FAIL**k * (1 - FAIL)**(n - k)
               for k in range((n + 1) // 2, n + 1))


def opens_within(minimum, window, calls):
    """Share of simulated runs in which the breaker opens."""
    rng = random.Random(1)
    opened = 0
    for _ in range(TRIALS):
        last = []
        for _ in range(calls):
            last.append(rng.random() < FAIL)
            if len(last) > window:
                last.pop(0)
            if len(last) >= minimum and 2 * sum(last) >= len(last):
                opened += 1
                break
    return opened / TRIALS


print("minimum window  one look  within 100 calls  within 1000")
for minimum, window in ((5, 10), (20, 40), (100, 100)):
    print(f"{minimum:7}{window:7}{full_window(minimum):10.1%}"
          f"{opens_within(minimum, window, 100):18.1%}"
          f"{opens_within(minimum, window, 1000):13.1%}")
```

```text
minimum window  one look  within 100 calls  within 1000
      5     10     21.0%             99.0%       100.0%
     20     40      9.2%             23.3%        90.0%
    100    100      0.0%              0.0%         3.5%
```

With 5 calls, one look in five says "half failed". A breaker looks after **every** call, so those chances repeat, and a window of 10 opens almost surely within 100 calls. A larger window is calmer, at the price of reacting later. Even 100 is not proof against 1,000 calls. Set the threshold well above the normal failure rate, and the window large enough for your traffic. A time-based window needs a minimum count, or a quiet minute with two calls decides.

In the lab below, the flaky dependency fails exactly every third call, so five calls **in the order sent** never hold three failures. With several threads, results arrive out of order, which is how that breaker can still open.

### The lab

The lab builds these parts in plain Python around a real dependency that counts every call: timeout and sorting of failures, retries with backoff, a retry budget, a breaker inside the retry, and a fallback.

*Lab for this chapter: https://sanoy24.github.io/system-design-academy-site/lab/retry-circuit-breaker/index.md*

## Worked example: the product page

The page must answer in 1,000 ms at p99. It has 200 threads and serves 200 pages a second. All figures are examples.

| Call | Kind | Timeout and attempts | Bulkhead |
|---|---|---|---|
| Price | Hard | 200 ms, 2 attempts | 60 |
| Stock | Soft | 150 ms, 1 attempt | 30 |
| Reviews | Soft | 400 ms, 1 attempt | 30 |

**Order of work.** Price, then stock and reviews in parallel. Worst case: 2 × 200 + 50 ms pause = 450, plus the longer of 150 and 400, so 850 ms, plus 50 ms of own work: 900 ms. It fits, with 100 ms spare.

**Threads in the worst case.** The bulkheads allow at most 60 + 30 + 30 = 120 calls in flight, out of 200 threads. If reviews hangs, it holds at most 30, not all 200. At 200 pages a second and a 400 ms timeout, 80 review calls would otherwise be waiting. With the wall, 30 wait and the other pages get the fallback at once.

**Price.** It is hard, so retry once, with a budget of 10%. A breaker per price shard, if there are shards. When open, the fallback is an honest "not available" for that product, not a stale price.

**Stock and reviews.** No retries: the page is worth more than the last block. A breaker with a window large enough that a random blip does not open it. Fallbacks come from memory.

**What to watch.** Calls, failures, refusals, fallbacks and breaker state per dependency. Alert when a fallback runs for more than a few minutes.

## Trade-offs

| Tool | You gain | You pay |
|---|---|---|
| Short timeout | Faults cost little | False timeouts, retried work |
| Retry budget | No multiplied outage | Some requests that a retry would save |
| Circuit breaker | Fast refusal, rest for the dependency | Modes, late recovery, tuning |
| Bulkhead | Fault stays in its part | Idle capacity cannot be shared |
| Degradation | The page still works | Code that rarely runs, honesty to design |

**What is not needed?** A small program with one dependency, which cannot do anything without it, gains little from a breaker or a bulkhead. There is nothing else to protect and nothing to fall back to. A sensible timeout and a few bounded retries are enough. Add a breaker when calls that are bound to fail cost something real, and a bulkhead when one dependency can starve work that does not use it. Start with timeouts: without them, none of the other tools can work.

## In real systems

**Netflix and Hystrix.** Hystrix is Netflix's library for these patterns. Its wiki gives the case for it: a service with 30 dependencies at 99.99% each has at best about [99.7% uptime](https://github.com/Netflix/Hystrix/wiki), and one slow backend can fill all request threads. Hystrix used a [separate thread pool per dependency](https://github.com/Netflix/Hystrix/wiki/How-it-Works), a breaker and a fallback. It is [no longer in active development](https://github.com/Netflix/Hystrix), and Netflix points new projects to resilience4j.

**Envoy.** Envoy calls its limits [circuit breaking](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/upstream/circuit_breaking): maximum connections, pending requests, requests and retries for a group of servers, such as 1,024 connections by default. These are **bulkheads**, not the three-state breaker of this chapter. Its [outlier detection](https://sanoy24.github.io/system-design-academy-site/high-availability/index.md#what-should-a-health-check-test) removes single bad hosts, which is closer to a breaker for each host. Check what a product means by the name.

**Amazon.** Its published advice covers timeouts from percentiles, a [token bucket for retries](https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter) in each client, and caution about fallbacks.

**gRPC.** Retries are [enabled by default, but there is no default retry policy](https://grpc.io/docs/guides/retry/), and the throttle described above can be set to stop retries when many calls fail.

## Common mistakes

**No timeout, or a library default you have not read.** One hung call can last for ever.

**A breaker without a timeout.** A hung call reports no result, so the breaker learns nothing.

**Retrying in every layer.** The attempts multiply.

**One pool for all dependencies.** The slowest one takes it.

**One breaker for everything.** It hides a sick part or cuts off healthy ones.

**A fallback that calls something else that is heavy.** The fault moves and grows.

**Treating "empty" and "failed" alike.** Users and dashboards are told a falsehood.

**Never opening the breaker on purpose.** The first test is the incident.

## Exercises

### 1. Count the threads

A dependency gets 80 calls a second, answers in 25 ms, and has a timeout of 2 seconds. How many calls are in flight when healthy, and when it hangs? Choose a bulkhead.

<details><summary>Solution</summary>

Healthy: 80 × 0.025 = 2. Hung: 80 × 2 = 160. A limit of about 10 leaves room for a slow moment and bursts, and caps the damage at 10. With the limit, about 150 of the 160 are refused at once and need a fallback. Also shorten the timeout: 2 seconds is 80 times the normal latency.

</details>

### 2. Size the wall too small

In `bulkhead.py`, the healthy case needs about how many calls in flight? Predict the result with a limit of 2 in the healthy case, then run it.

<details><summary>Solution</summary>

A product page arrives every 20 ms on average and each call lasts 50 ms, so 2.5 are in flight on average, and sometimes more. With a limit of 2, add the case `("healthy, bulkhead of 2", 50, 1000, 2)`: it prints 302 full and 171 degraded. More than one product page in three lost its reviews with a healthy dependency. A wall must be sized for normal traffic with headroom.

</details>

### 3. Fit a chain

A gateway gives service A 800 ms. A does 100 ms of work, then calls B with 3 attempts of 300 ms each and pauses of 50 ms. What is wrong, and how would you fix it?

<details><summary>Solution</summary>

A's worst case is 100 + 3 × 300 + 2 × 50 = 1,100 ms, beyond the gateway's 800. The gateway gives up while A is still retrying, so the later attempts are wasted and add load. Use 2 attempts of 300 ms with one 50 ms pause (750 ms), or a shorter timeout per attempt if B's latency allows, and pass the deadline so each attempt takes only what remains.

</details>

### 4. One breaker or many

A service calls a search cluster of 20 nodes through one client. One node answers errors. The breaker opens at 50%. What happens, and what would you change?

<details><summary>Solution</summary>

If requests spread evenly and each touches one node, 5% fail and the breaker stays closed: 1 request in 20 fails for as long as the node is sick. If each search touches **all** nodes, every search fails and the breaker opens for the whole cluster. Break per node, by ejecting the bad node in the load balancer, and for fan-out searches return partial results from the other 19, clearly marked.

</details>

### 5. Degrade a feed

A social feed shows posts, like counts, a "people you may know" box and advertisements. Choose a fallback for each.

<details><summary>Solution</summary>

One reasonable answer: posts are hard, so serve a cached older feed and say it may be out of date. Like counts: show cached counts or hide them, never show zero. The suggestion box: hide it. Advertisements: a business decision, since hiding them keeps the page fast but costs money, so the owner decides. The fallbacks must come from memory or a cache that is already in use.

</details>

## Check your understanding

```quiz
? A dependency becomes slow and returns no errors. Requests that do not use it start failing. Why?
% Scenario
+ Waiting calls hold the threads :: Yes. Every thread ends up waiting on the slow call.
- The dependency crashes the caller :: Nothing has crashed. The caller is only waiting.
- Health checks removed the servers :: Nothing in the question says a check failed, and the threads are the cause.
- The slow replies use up the bandwidth :: A slow reply carries no more data than a fast one.
@ cascading failure

? A team sets a timeout at the median latency of a dependency. What happens?
+ Half of good calls are cut off :: Yes. Half of calls are slower than the median by definition.
- About 1% of good calls are abandoned :: That would be a timeout near p99.
- Only calls to a broken dependency time out :: The limit cannot tell broken from slower than usual.
- Threads are held far longer :: A short timeout holds them for less time.
@ timeouts

? Retries are limited to 3 attempts per request. The dependency is down. What does adding a 10% retry budget change?
% Trade-off
- Every request is retried at most once :: A budget is a share of all requests, not a count for each one.
+ Calls fall from 3x to 1.1x :: Yes. First attempts continue, and retries are capped.
- The first attempts stop as well :: A budget limits retries only. Stopping first attempts is a breaker's work.
- Nothing until the dependency recovers :: The budget matters most while everything fails.
@ retry budget

? A breaker opens now and then although the dependency's failure rate is steady at 20% and the threshold is 50%. What is the likeliest cause?
% Debugging
- The half-open state lets too much through :: Half-open only happens after the breaker has opened.
+ The window holds too few calls :: Yes. By chance, half of a few calls can fail.
- The timeout is shorter than the wait :: The two settings are unrelated to the rate.
- A retry budget is spent :: A spent budget sends fewer retries, which does not raise the rate.
@ circuit breaker

? A database has 12 shards and one is down. One breaker guards all database calls. What is the risk?
% Design challenge
+ Useless, or it cuts off healthy shards :: Yes. The share of failures depends on one shard in twelve.
- It opens at once and protects the sick shard :: About 8% of calls fail, below any usual threshold.
- It makes the sick shard receive more retries :: A breaker refuses calls; it creates none.
- It closes the connections to the other shards :: A breaker decides about calls, not about connections.
@ partial failure

? When reviews fail, the code falls back to reading the reviews database directly. What is the main danger?
% Code review
- Customers see reviews that are too new :: Newer data is not the problem here.
+ All callers overload it at once :: Yes. The fallback adds load exactly when the system is weakest.
- The breaker can no longer open :: The breaker still counts the failed calls.
- The fallback is faster than the service :: Speed is not a danger in itself.
@ fallbacks

? In the order retry, breaker, bulkhead, timeout, why is retry outside the breaker?
+ So each attempt is counted and can be refused :: Yes. The breaker sees every real call.
- So a refusal is retried until it passes :: A refusal should not be retried.
- So the breaker can lengthen the timeout :: A breaker does not change timeouts.
- So the bulkhead slot is kept between attempts :: The slot should be released during the pause.
@ composition

? Why should a failed call and an empty result not be handled the same way?
= An empty result is a true answer: there is nothing. A failed call means the answer is unknown. Showing "no reviews" or zero for a failure tells users something false, may trigger wrong decisions, and hides the outage from monitoring because nothing looks like an error.
! Think of what the user and the dashboard each conclude.
@ degradation

? A service has one dependency and can do nothing without it. A colleague wants a breaker, a bulkhead and a fallback. What would you advise?
% Design challenge
= Set a measured timeout and a small bounded retry with a budget first. A bulkhead protects work that does not use the dependency, and there is none. A fallback needs something useful to return, and there is none. A breaker may still save waiting and give the dependency rest, so add it only if that cost is real, and test it.
! For each tool, ask what it would protect.
@ trade-offs
```

## Summary

- A slow dependency spreads by **holding** threads and connections. Limit what it can hold.
- Choose a **timeout** from the latency distribution and Little's law, and shrink it down a chain.
- A **retry budget** caps retries as a share of traffic.
- A **circuit breaker** refuses calls when most are failing. A small window, a partial failure or unlike calls can make it do harm.
- A **bulkhead** walls off capacity per dependency.
- **Graceful degradation** is designed per part, told honestly, with fallbacks that are cheap and exercised.
- Order them fallback, retry, breaker, bulkhead, timeout, and retry in one layer only.

Every tool here acts on what it can see: failures, latency, calls in flight, fallbacks. Someone must see those too, and follow one slow request across services. That is [metrics, logs and traces](https://sanoy24.github.io/system-design-academy-site/observability/index.md).

## Mastery checklist

```checklist
I can explain how one slow dependency takes down unrelated requests
I can choose a timeout from percentiles and count what it costs in threads
I can fit retries and timeouts along a chain of calls
I can say what a retry budget changes in a partial fault and in an outage
I can trace a breaker through its states and name what counts as a failure
I can give two cases in which a breaker does harm
I can size a bulkhead and choose a fallback for each part of a page
I can put the parts in order around a call and say why
```
