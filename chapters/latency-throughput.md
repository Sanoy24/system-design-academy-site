> [!KEY] The key idea
> An average hides the slow requests. Look at percentiles, and leave spare capacity, because waiting grows sharply as a server fills up.

The dashboard is green. Average response time: 90 milliseconds, the same as last month. The server's processor is 90% busy, which someone calls "good use of the hardware". Yet customers keep writing in to say that the site hangs for a second or more, and last Friday it stopped responding altogether although traffic had risen only a little.

Every number on that dashboard is true. They answer the wrong questions. To see what is going on you need three measurements that people often mix up, one better way of summarising them than the average, and one surprising fact: a server becomes slow long before it is fully busy.

## What you will learn

By the end you should be able to:

- Define latency, throughput and concurrency, and keep them apart.
- Split the time a request takes into service and waiting.
- Read p50, p95 and p99, and say why the average misleads.
- Explain why slow requests matter more when one page needs many of them.
- Use Little's law to get any one of rate, time and number in progress from the other two.
- Explain why waiting grows sharply as a server approaches full use.

You need [chapter 1.2](#/inside-a-server): threads, cores, and the difference between computing and waiting. The programs are Python. The arithmetic is multiplication and division.

## A road

Think of a motorway between two towns.

- How long **your** journey takes is one thing.
- How many cars arrive at the far town **each hour** is another.
- How many cars are **on the road right now** is a third.

The three are connected but not the same. A second lane lets more cars arrive each hour without making your journey any shorter on a quiet night. And when the road fills up, journeys do not get slightly worse. Traffic goes from flowing to crawling.

A server behaves in a similar way, with one difference that matters. Drivers see a jam and take another route or stay at home. Requests usually do not. They keep arriving, their senders often retry when nothing happens, and a queue inside a computer is invisible unless you decided to measure it.

## Three measurements

**Latency** is the time taken by one request. Unless stated otherwise, it means the time **as the client sees it**: from sending the request until the answer has arrived, including travel. You will also hear "response time". A latency measured inside the server is a different, smaller number, so say which you mean.

**Throughput** is the number of requests **completed** per second. It is often written req/s. Note "completed": requests that are arriving but piling up do not count.

**Concurrency** is the number of requests **in progress at one moment**: received and not yet answered. It includes those being worked on and those waiting.

| Question | Measurement | Unit |
|---|---|---|
| How long did mine take? | Latency | seconds, ms |
| How many get done? | Throughput | requests per second |
| How many are in here now? | Concurrency | requests |

They can move independently. A batch system may have excellent throughput while each item takes an hour. A server with one user has low latency and tiny throughput, because nobody is asking for more.

### Service time and waiting time

Inside the server, a request's time has two parts. **Service time** is the time spent actually being handled: computing, and waiting for the things the handling needs, such as a database. **Waiting time** is the time spent queuing before that can start, because every thread or core is taken.

```mermaid
sequenceDiagram
  participant C as Client
  participant Q as Queue
  participant W as Worker
  C->>Q: request travels in
  Note over Q: waiting time
  Q->>W: a worker is free
  Note over W: service time
  W-->>C: response travels back
```

1. The request travels to the server.
2. If all workers are busy, it sits in a queue. This is waiting time.
3. A worker takes it and handles it. This is service time.
4. The response travels back.

Latency is the sum of all four. The distinction matters because the cures differ. A long service time means the work itself must get cheaper or faster. A long waiting time means there is not enough capacity for the rate of arrival, and the work itself may be perfectly quick.

Where is the queue? Often in several places you did not create: in the operating system's list of connections not yet accepted, in a thread pool, in a database's list of clients. If you time only the worker, all of that is invisible.

## Averages hide the pain

Response times are not spread evenly around a middle. Most are quick and a few are far slower: a request waited behind a big one, a cache did not have the answer, a program paused to tidy its memory. To describe such a shape we use percentiles.

A **percentile** is the value that a given share of the measurements do not exceed. The **p95** is the latency that 95% of requests are at or below, and 5% are above. The **p50**, also called the **median**, is the middle: half are faster. The **p99** leaves 1 request in 100 above it.

To compute one, sort the values and take the one the chosen share of the way along. Here is a program that makes 1,000 imaginary response times, about 1 in 20 of them slow, and summarises them. Save it as `percentiles.py`:

```python
import math
import random

random.seed(7)
# 1,000 response times in milliseconds: most are quick,
# about 1 in 20 is stuck behind something slow.
times = []
for _ in range(1000):
    if random.random() < 0.05:
        times.append(random.uniform(400, 1200))
    else:
        times.append(random.uniform(20, 60))

def percentile(values, p):
    """The smallest value that p% of the values do not exceed."""
    ordered = sorted(values)
    return ordered[math.ceil(p / 100 * len(ordered)) - 1]

print(f"mean {sum(times) / len(times):6.1f} ms")
for p in (50, 90, 95, 99):
    print(f"p{p}  {percentile(times, p):6.1f} ms")
print("max ", f"{max(times):6.1f} ms")
```

The seed fixes the "random" numbers, so you should see the same output:

```text
mean   89.9 ms
p50    40.9 ms
p90    58.7 ms
p95   611.3 ms
p99  1066.6 ms
max  1192.3 ms
```

Look at the mean, 89.9 ms. **No request took anything like it.** The quick ones took 20 to 60 ms and the slow ones 400 ms or more. The average is a blend of two groups that describes neither. The median says what a typical user gets (41 ms), and the p99 says what the unlucky ones get (over a second). The dashboard at the start of this chapter showed only the blend.

Notice too how p90 is 59 ms and p95 is 611 ms. In this run 65 of the 1,000 requests were slow, which is 6.5%, so the 95% line falls inside the slow group. A percentile near such a cliff can jump a long way when the share of slow requests changes only a little. Look at several.

Two practical warnings. You **cannot average percentiles**: the p99 of ten servers is not the mean of their ten p99s; you need the underlying measurements, or counts of how many fell into each range of latencies. And a p99 over 50 requests is just the slowest one, which means little.

### Tail latency

**Tail latency** is the latency of the slowest few requests, the far end of that sorted list: p99, p99.9 and beyond. It deserves attention because "1 in 100" is not rare when you count how often a person meets it. A user who makes 100 requests in a visit should expect to hit it about once.

It gets worse when one page needs many back-end calls at once and must wait for all of them. This is called **fan-out**.

```mermaid
flowchart TB
  P["Page request"] --> A["Call 1"]
  P --> B["Call 2"]
  P --> C["Call 100"]
  A --> R["Page is ready when<br/>the slowest one answers"]
  B --> R
  C --> R
```

1. One page request sends 100 calls in parallel (three are drawn).
2. Each call is usually quick and occasionally slow.
3. The page cannot be finished until **all** have answered.
4. So one slow call out of 100 makes the whole page slow.

If each call is slow with probability 1 in 100, and they are independent, the chance that all 100 are fast is 0.99¹⁰⁰ = 37%. So **63% of pages are slow**. Jeff Dean and Luiz André Barroso give this example in [The Tail at Scale](https://www.barroso.org/publications/TheTailAtScale.pdf) (Communications of the ACM, 2013). With 10 calls it is 9.6%. The rare case of one server becomes the normal case of the page.

## Little's law

The three measurements are tied together by one rule.

**Little's law** says: **L = λW**. The average number of requests in the system (L) equals the average rate at which they arrive (λ, the Greek letter lambda) multiplied by the average time each spends in it (W). In this chapter's words:

> concurrency = throughput × latency

It holds for a **stable** system, meaning one where requests are not piling up without end, so that over a long period as many leave as arrive. Then the arrival rate and the throughput are the same. It applies to averages over time, not to any one moment.

Why it is true: imagine each request pays one coin for every second it spends inside. In one second, the system collects as many coins as there are requests inside (L). Count the same money the other way: λ requests arrive each second, and each will pay W coins in total. Over a long time the two counts must agree.

What makes the law useful is how little it assumes. It does not care whether requests arrive evenly or in bursts, whether they are served in order, or how many workers there are. ([John Little's own review, 50 years after his 1961 proof](https://people.cs.umass.edu/~emery/classes/cmpsci691st/readings/OS/Littles-Law-50-Years-Later.pdf))

You can watch it with real threads. Here `time.sleep(0.05)` plays a server that takes 50 ms per request, and we send 200 requests with 1, 10 and 50 allowed at once. Save it as `concurrency.py`:

```python
import time
from concurrent.futures import ThreadPoolExecutor

REQUESTS = 200

def request():
    start = time.perf_counter()
    time.sleep(0.05)             # a server that takes 50 ms
    return time.perf_counter() - start

for concurrency in (1, 10, 50):
    with ThreadPoolExecutor(max_workers=concurrency) as pool:
        start = time.perf_counter()
        running = [pool.submit(request) for _ in range(REQUESTS)]
        latencies = [item.result() for item in running]
        took = time.perf_counter() - start
    rate = REQUESTS / took
    latency = sum(latencies) / REQUESTS
    print(f"{concurrency:2} at once: {rate:6.1f} requests/s, "
          f"latency {latency * 1000:.1f} ms, "
          f"rate x latency = {rate * latency:.1f}")
```

On a Windows 11 laptop with Python 3.13:

```text
 1 at once:   19.7 requests/s, latency 50.5 ms, rate x latency = 1.0
10 at once:  197.1 requests/s, latency 50.5 ms, rate x latency = 10.0
50 at once:  939.2 requests/s, latency 50.5 ms, rate x latency = 47.4
```

Your figures will differ slightly. Rate times latency gives back the concurrency. In the last line it is 47, not 50: starting threads and handing out jobs takes a little time, so on average fewer than 50 requests were actually asleep. Little's law reports what really happened, not what you configured.

The latency stayed at 50 ms while throughput rose fifty times, because this pretend server never gets busy: sleeping costs no core. Real servers do run out. That is next.

## Queues and utilization

**Utilization** is the fraction of capacity in use. A single worker that is busy for 700 ms of every second is at 70%. If each request needs S seconds of service and λ arrive per second, one worker's utilization is λ × S.

Suppose a request needs exactly 10 ms and one arrives exactly every 11 ms. The worker is 91% busy and **nothing ever waits**. Queues come from unevenness. Real requests arrive in clumps with gaps between, and some need more work than others. A clump must wait. A gap cannot be saved up for later: an idle moment is lost. The busier the worker, the fewer gaps there are to drain a queue before the next clump.

The standard simplest model of this is called **M/M/1**: one worker, serving in order of arrival, with arrivals at random moments, independent of each other, and service times that vary randomly in a particular way (both follow the *exponential* distribution). Under [those assumptions](https://en.wikipedia.org/wiki/M/M/1_queue), and with utilization below 1:

> average latency at the server = S ÷ (1 − utilization)

This program simulates such a queue and compares the result with the formula and with Little's law. Save it as `queue_sim.py`:

```python
import math
import random

SERVICE = 0.010             # average work per request: 10 ms
REQUESTS = 200_000

def simulate(rate):
    """One server, one queue, in order. Times are in seconds."""
    rng = random.Random(42)
    arrive = 0.0
    free_at = 0.0           # when the server is next free
    arrivals, departures = [], []
    for _ in range(REQUESTS):
        arrive += rng.expovariate(rate)      # random arrivals
        start = max(arrive, free_at)         # wait if busy
        free_at = start + rng.expovariate(1 / SERVICE)  # random work
        arrivals.append(arrive)
        departures.append(free_at)
    return arrivals, departures

def average_present(arrivals, departures, samples=100_000):
    """Look at random moments and count how many requests are inside."""
    rng = random.Random(1)
    end = arrivals[-1]
    moments = sorted(rng.uniform(0, end) for _ in range(samples))
    came = left = total = 0
    for moment in moments:
        while came < len(arrivals) and arrivals[came] <= moment:
            came += 1
        while left < len(departures) and departures[left] <= moment:
            left += 1
        total += came - left
    return total / samples

print("busy  req/s  mean ms  formula  p99 ms   in system  rate x time")
for busy in (0.50, 0.80, 0.90, 0.95):
    rate = busy / SERVICE
    arrivals, departures = simulate(rate)
    spent = sorted(d - a for a, d in zip(arrivals, departures))
    mean = sum(spent) / len(spent)
    p99 = spent[math.ceil(0.99 * len(spent)) - 1]
    done_per_second = REQUESTS / departures[-1]
    print(f"{busy:4.0%}  {done_per_second:5.1f}  {mean * 1000:7.1f}  "
          f"{SERVICE / (1 - busy) * 1000:7.1f}  {p99 * 1000:6.0f}  "
          f"{average_present(arrivals, departures):9.2f}  "
          f"{done_per_second * mean:11.2f}")
```

Its output:

```text
busy  req/s  mean ms  formula  p99 ms   in system  rate x time
 50%   50.0     20.1     20.0      93       1.01         1.01
 80%   80.0     49.9     50.0     221       3.99         3.99
 90%   89.9    101.3    100.0     447       9.12         9.12
 95%   94.9    197.9    200.0     944      18.79        18.79
```

The last two columns are measured in different ways, one by counting heads at random moments and one by multiplying, and they agree: Little's law again.

Now read down the "mean ms" column. The work is 10 ms every time.

| Utilization | Average latency | of which waiting | Requests in the system |
|---|---|---|---|
| 50% | 20 ms | 10 ms | 1 |
| 80% | 50 ms | 40 ms | 4 |
| 90% | 100 ms | 90 ms | 9 |
| 95% | 200 ms | 190 ms | 19 |
| 99% | 1,000 ms | 990 ms | 99 |

(These are the formula's values.) Going from 50% to 80% busy gets you 60% more work and 2.5 times the latency. Going from 90% to 99% gets you 10% more work and **ten times** the latency. The curve is gentle and then nearly vertical. This is why the server at the start of the chapter, at 90%, fell over after a small rise in traffic.

The p99 column is between four and five times the mean at every level, so the tail climbs the same cliff, only higher.

### Saturation

**Saturation** is the state in which a resource has as much work as it can do, or more, and work is queuing for it. At or beyond 100% utilization there is no average to quote: the queue grows for as long as the overload lasts, and latency grows with it. Throughput stays flat at the capacity, so a graph of throughput looks calm while users wait longer every second.

Saturation can strike any limited resource: cores, memory, a thread pool, database connections, a disk, a network link. The first one to saturate sets the capacity of the whole, and is called the **bottleneck**.

### What the formula does not say

M/M/1 is a model. Real servers have several workers sharing a queue, which copes noticeably better with clumps: with many workers, high utilization is less painful than with one. Arrivals may be burstier than random (everyone at 09:00) or smoother. Service times may vary far more than the model assumes, which makes waiting worse. Use the formula for the **shape** of the curve, and measure your own system for the numbers.

## Worked example: sizing an API

An API receives **400 requests a second**. Each takes **250 ms** on average, almost all of it waiting. Each server has a pool of **50 threads**.

**How many are in progress?** L = 400 × 0.25 = **100 requests**.

**How many database connections?** Apply the law to a smaller system: just the database. Each request holds a connection for 20 ms. 400 × 0.02 = **8 connections** busy on average. Allow more for clumps, but 500 would be a sign of confusion.

**How many servers?** A thread is held for the whole 250 ms, so one thread does 4 a second and 50 threads do 200 a second. Two servers would run at 100%, which the table above says is no place to be. Aim for, say, 70% (a rule of thumb you should test, not a law): 400 ÷ (200 × 0.7) = 2.9, so **3 servers**, each about 67% used.

**What if the database slows down** so that each request takes 1 second? Three servers hold at most 150 requests at once, and each now stays 1 s, so throughput drops to **150 a second**. The other 250 a second join a queue. After 10 seconds there are 2,500 waiting, and a newcomer is about 2,500 ÷ 150 ≈ 17 seconds from being served. Nothing about the traffic changed. **Latency in a dependency became lost capacity in you.** This is why servers set timeouts and limit their queues, and refuse work they cannot do in time. Parts 2 and 8 cover how.

## Trade-offs

**Throughput against latency.** Collecting requests into batches, for example writing 100 records with one disk sync, raises throughput, but the first request must wait for the batch to form.

**Utilization against latency.** Idle capacity looks like waste on a bill. It is what absorbs clumps. Systems where people wait should run with room to spare; a nightly job where nobody waits can sensibly run at nearly 100%.

**Concurrency limits against errors.** Accepting every request keeps the error rate low for a moment and lets latency grow without bound. Refusing some early keeps the rest fast. Which is better depends on whether a late answer is worth anything.

## In real systems

**Amazon** set its service targets by the tail. The [Dynamo paper](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf) explains that targets based on the mean or median ignore customers with long histories, whose requests cost more, so services there measure at the 99.9th percentile. In its 30-day measurements the 99.9th percentile latencies were around 200 ms, an order of magnitude above the averages.

**Google's** site reliability book [recommends percentiles over the mean](https://sre.google/sre-book/service-level-objectives/) for latency. Its example shows a typical request at about 50 ms while 5% of requests are 20 times slower, a change an average would not reveal.

## Common mistakes

**Quoting an average latency alone.** It can stay still while the tail doubles.

**Timing only inside the handler.** The queue in front of it is often the largest part.

**Aiming for 100% utilization.** With uneven arrivals, a nearly full resource means long queues.

**Confusing concurrency with throughput.** "We handle 1,000 users at once" says nothing about how many requests finish each second.

**Load testing with a fixed set of callers and no more.** If each test client waits for an answer before sending again, a slow server automatically gets fewer requests, and the test hides the queue that real, independent users would build.

**Applying the formulas to a system that is overloaded.** Little's law and S ÷ (1 − utilization) describe stable systems. While a queue is still growing they do not give you its final size, because there is none.

## Exercises

### 1. Name the numbers

A shop's server finished 120 requests in the last minute. Each took 0.5 s on average, and the load was steady. What are the throughput, the latency and the average concurrency?

<details><summary>Solution</summary>

Throughput: 120 ÷ 60 = **2 requests a second**. Latency: **0.5 s**. Concurrency, by Little's law: 2 × 0.5 = **1 request** on average. One in progress on average does not mean never more than one: at some moments there will be three and at others none.

</details>

### 2. Read the tail

Twenty latencies, in ms: 12, 14, 15, 15, 16, 17, 18, 18, 19, 20, 21, 22, 23, 25, 27, 30, 34, 48, 310, 900. Find the p50, p90, p95 and p99 using the chapter's rule, and the mean. What would you report?

<details><summary>Solution</summary>

The list is sorted. p50 is the 10th value: **20 ms**. p90 is the 18th: **48 ms**. p95 is the 19th: **310 ms**. p99 needs position 19.8, rounded up to the 20th: **900 ms**. The mean is **80.2 ms**, four times the median and matching no request.

Report p50 and p95 or p99 together. And say that 20 samples are far too few: the p99 here is simply the worst single value.

</details>

### 3. A little more traffic

One worker needs 4 ms per request on average and receives 200 requests a second, with M/M/1 conditions. Find the utilization, average latency, waiting time and average number in the system. Traffic then rises to 225 a second. What happens?

<details><summary>Solution</summary>

Utilization: 200 × 0.004 = **80%**. Latency: 4 ÷ 0.2 = **20 ms**, of which **16 ms** is waiting. Number in the system: 200 × 0.020 = **4**.

At 225 a second: utilization **90%**, latency 4 ÷ 0.1 = **40 ms**. Traffic 12.5% higher doubled the latency, and the number in the system went from 4 to 9.

</details>

### 4. A page of twenty calls

A page makes 20 independent calls in parallel. Each has a p99 of 100 ms. What share of pages wait more than 100 ms? If you want only 1 page in 100 to do so, what percentile of each call must be under 100 ms?

<details><summary>Solution</summary>

All 20 are under 100 ms with probability 0.99²⁰ ≈ 0.818, so **about 18%** of pages wait longer.

For 99% of pages: each call must satisfy q²⁰ = 0.99, so q = 0.99^(1/20) ≈ 0.9995. Each call needs its **p99.95** under 100 ms. The alternatives are to make fewer calls, to show the page before the slow parts arrive, or to treat some results as optional.

Real calls are often not independent: they can all be slow at once, for instance when they share one database. Then the arithmetic changes, so measure the page itself.

</details>

### 5. Read a load test

A load test keeps a fixed number of test clients busy, each sending its next request as soon as it gets an answer. With 10, 20, 40 and 80 clients, throughput is 200, 400, 500 and 500 requests a second. What is the latency at each step, what is the capacity, and what would you look for?

<details><summary>Solution</summary>

Concurrency is set by the number of clients, so by Little's law latency = clients ÷ throughput: 10 ÷ 200 = **50 ms**, 20 ÷ 400 = **50 ms**, 40 ÷ 500 = **80 ms**, 80 ÷ 500 = **160 ms**. (This ignores any pause in the test client itself.)

Capacity is about **500 a second**, reached somewhere between 20 and 40 clients. Beyond it, extra clients add only waiting. Look for the saturated resource: a core at 100%, a full thread pool, or every database connection in use. 500 a second means that, for instance, a pool of 10 connections each held 20 ms would explain it exactly.

</details>

## Check your understanding

```quiz
? A server completes 300 requests each second and has 60 in progress on average. What is the average time each spends in it?
- 5 seconds, found by dividing 300 by the 60 in progress :: Dividing this way round gives a rate per request in progress, not a time.
+ 0.2 seconds, found by dividing 60 by the 300 per second :: Yes. Little's law gives time = number in progress ÷ rate.
- 18 seconds, found by multiplying 300 by 60, in thousands :: Rate times number has no meaning as a time.
- It cannot be found without knowing how many workers exist :: Little's law needs no knowledge of the workers.
! L = λW. Which two letters are given?
@ Little's law

? A p95 latency of 300 ms means what?
- The average of all requests is 300 ms in 95% of the hours :: A percentile describes individual requests, not averages over hours.
- Every request takes at most 300 ms, apart from 95 of them :: The share is 95% of requests, however many there are.
+ 95% of requests took 300 ms or less, and 5% took longer :: Right. It says nothing about how much longer the other 5% took.
- A typical request takes 300 ms, and 5% are faster :: The typical request is described by the p50, which may be far lower.
@ percentiles

? Average latency is unchanged, but complaints about slowness have risen. What should you look at first?
% Debugging
- The total of requests served since the start of the year :: A running total says nothing about how long any request took.
+ The higher percentiles, such as p99, measured at the client :: Yes. A few very slow requests can multiply while the average barely moves.
- The average again, computed to more decimal places than before :: More precision in the average cannot show the spread of values.
- The fastest request of the day, to see whether it has changed :: The complaints concern the slow end, not the fast one.
! Which requests would the complaining users have made?
@ tail latency

? A page needs 50 parallel calls, each slow 1% of the time, independently. About how often is the page slow?
- 1% of the time, the same as each of the calls on its own :: That holds for a page that makes a single call.
- 50% of the time, from 50 calls multiplied by 1% each :: Probabilities of "at least one" do not simply add. The sum ignores overlaps.
+ 40% of the time, from 1 minus 0.99 to the power of 50 :: Right. The page is slow if at least one call is, and 0.99⁵⁰ is about 0.605.
- 0.02% of the time, since it needs all 50 to be slow at once :: The page waits for the slowest, so one slow call is enough.
! First work out the chance that every call is fast.
@ tail latency

? One worker, 10 ms per request, M/M/1 conditions. Utilization rises from 50% to 90%. What happens to average latency?
- It rises from 10 ms to 18 ms, in step with the traffic :: Latency does not grow in proportion to load.
- It stays at 10 ms, because the worker is still under 100% :: Random arrivals make requests wait well before the worker is full.
- It doubles from 20 ms to 40 ms, like the traffic does :: The traffic rises by 80% and the latency rises far more than that.
+ It rises from 20 ms to 100 ms, which is five times as much :: Yes. 10 ÷ 0.5 = 20 and 10 ÷ 0.1 = 100.
@ queueing

? Requests arrive at 120 a second at a system that can complete 100 a second, for one minute. Which statement is right?
% Scenario
- Throughput is 120 a second and latency is slightly higher than usual :: It cannot complete more than its capacity of 100 a second.
+ By the end of the minute, about 1,200 requests are left waiting in line :: Right. The queue gains 20 a second for 60 seconds, if nobody gives up.
- The queue settles at 20 requests and then stays at that length :: 20 is added every second, so the queue keeps growing while overload lasts.
- Little's law gives the final queue length from these two rates :: The law needs a stable system, and this one is not stable.
! How many more arrive than leave, each second?
@ saturation

? Which measurement is throughput?
- 80 requests are being handled or queued at this instant :: That is concurrency.
- The last request took 120 ms from sending to the reply :: That is latency.
+ 450 requests were answered during the most recent second :: Yes. Completed requests per unit of time.
- The processor was busy for 700 ms of the last second :: That is utilization.
@ latency and throughput

? Latency for a service is high. Its own computing takes 5 ms, but requests spend 200 ms in all. What would help most?
% Architecture analysis
- Making the 5 ms of computing twice as fast with better code :: That saves at most 2.5 ms of 200.
- Raising the timeout so fewer requests are given up on :: That changes what counts as failure, not how long requests take.
+ Finding where the other 195 ms go, in waits and in queues :: Right. Nearly all the time is not computing, so look there first.
- Buying processors with a higher clock speed for the servers :: A faster clock shortens only the computing part.
! How much of the 200 ms is computing?
@ service and waiting time

? A team lead proposes running all servers at 95% utilization to cut the bill. Users wait for these servers. What would you say, and what would you measure before deciding a target?
% Design challenge
! What happens to a queue when a clump of requests arrives and there is little idle time?
= Near full use, **waiting grows very fast**: in the simple one-worker model, 95% busy means latency 20 times the service time, and a small rise in traffic or a slow dependency tips it into a queue that grows without end. Idle capacity is what absorbs bursts and the loss of a server.

Several workers sharing one queue cope better than the model suggests, so do not guess: **load test the real service** with realistic, independent arrivals, record **p50 and p99 latency at each utilization level**, and pick the highest level at which the latency requirement is still met with one server missing.

The saving is real, so the answer is a measured target, not "always keep it low". Work nobody waits for could run on the spare capacity.
@ queueing
```

## Summary

- **Latency** is the time for one request, **throughput** the number completed per second, **concurrency** the number in progress.
- Latency is **service time** plus **waiting time** plus travel. Each needs a different cure.
- Use **percentiles**, not the average alone. **Tail latency** matters more as users make more requests and pages fan out to more calls.
- **Little's law**, L = λW, links concurrency, throughput and latency in any stable system.
- Waiting grows sharply as **utilization** approaches 100%, because arrivals are uneven. At **saturation** the queue grows without limit.

Next, chapter 1.5 asks what to do when one machine is no longer enough.

## Mastery checklist

```checklist
I can define latency, throughput and concurrency with an example of each
I can compute p50, p95 and p99 from a list and say what each tells me
I can explain why a page with many calls is slow more often than any one call
I can use Little's law to size a thread pool or a set of connections
I can sketch how latency changes with utilization and explain why
I ran queue_sim.py and concurrency.py and can explain every column
I can say which assumptions a queueing formula depends on
```
