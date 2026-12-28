# Availability, Reliability and Fault Tolerance

> Turn nines into minutes of downtime, calculate the availability of parts in a chain or in parallel, and find the single points of failure.

Source: https://sanoy24.github.io/system-design-academy-site/reliability-basics/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> A spare helps only if it does not fail together with the part it replaces, and if something really switches over to it.

On 28 February 2017, engineers at Amazon could not update the web page that tells customers whether Amazon's services are working. The service that was failing was S3, Amazon's file storage, and [the tool for updating the status page turned out to depend on S3](https://aws.amazon.com/message/41926/). The thing built to report a failure was stopped by the same failure.

Nobody had drawn that arrow on purpose. It was one of the many things a system quietly needs in order to work. How do you find those things? How much does a spare part help? And what does it mean to promise that a service will be up "99.9% of the time"?

## What you will learn

Every machine you use will fail some day. This chapter is about building something that keeps working anyway, and about saying honestly how well it does.

By the end you should be able to:

- Tell **availability** from **reliability**, and a **fault** from a **failure**.
- Turn a number of **nines** into minutes of downtime.
- Calculate the availability of parts in a chain and of parts that back each other up, and say when the calculation lies.
- Find the **single points of failure** in a design.
- Explain what **failover** needs, and what it costs.

You need [Requirements and Constraints](https://sanoy24.github.io/system-design-academy-site/requirements/index.md), because an availability target is a non-functional requirement, and [Scalability](https://sanoy24.github.io/system-design-academy-site/scalability/index.md), for load balancers, health checks and stateless servers.

## A bicycle courier

You run a small delivery business with one courier and one bicycle. Customers care about one thing: when they call, does the parcel get there?

The chain on the bicycle snaps. That is something wrong with one part. What happens next depends on what you prepared.

- With nothing prepared, deliveries stop until a shop can mend it. The customer sees a business that has stopped.
- With a spare chain and a courier who can fit it, deliveries are twenty minutes late. The customer barely notices.
- With a second bicycle at the depot, the courier swaps and carries on, if they are near the depot and the second bicycle has air in its tyres. Nobody has checked it since spring.

The same broken chain produced three different results for the customer. You cannot stop chains from breaking. You can decide what a broken chain does to the service.

And some things no spare bicycle helps with. If the courier has the flu, or snow closes every road, both bicycles are useless together.

The comparison is too kind in one respect. You can *see* a snapped chain. A broken part of a computer system often looks just like a slow one, as [chapter 1.1](https://sanoy24.github.io/system-design-academy-site/what-is-system-design/index.md) showed with timeouts, so merely noticing the break is part of the problem.

## Faults, failures and the words around them

A **fault** is something wrong in one part of a system: a dead disk, a cut cable, a bug, a wrong setting. A **failure** is when the system as a whole stops giving its users the service it should. A fault is a cause. A failure is what the user sees.

The goal of design is to stop faults from becoming failures.

```mermaid
flowchart TB
  F["Fault<br/>one server's disk dies"] --> Q{"Is there another<br/>way to do its job?"}
  Q -->|yes| T["Fault tolerated<br/>users notice little"]
  Q -->|no| X["Failure<br/>users cannot order"]
```

1. A fault happens in one part. You should assume this will keep happening.
2. The design either has another way to do that part's job or it does not.
3. If it does, the fault is absorbed, and someone repairs the part while the service runs.
4. If it does not, the fault reaches the users.

**Fault tolerance** is the ability to keep working correctly while some parts have faults. The usual tool is **redundancy**: having more of a part than the job strictly needs. Moving the work from a broken part to a spare one is called **failover**.

**Resilience** is wider. It is the ability to stay useful when things go wrong, including things you did not plan for, and to recover afterwards. A tolerant system hides a dead server. A resilient one also copes when the trouble has no spare: it keeps the important features running and drops the others. A shop whose recommendation service is down should still sell things, with an empty "you may also like" box. This is called **graceful degradation**.

### Availability and reliability

**Availability** is the share of time, or of requests, for which the service does its job when asked.

```text
by time:       availability = time working / total time
by requests:   availability = good answers / all requests
```

**Reliability** is the ability to keep doing its job correctly, without failing, over a period. It asks: how long can I count on it before something goes wrong?

They are related and they are not the same. Compare two services over a year of 8,760 hours:

| | Service A | Service B |
|---|---|---|
| How it misbehaves | Down for 3.6 seconds in every hour | Down once, for 8.76 hours |
| Total downtime | 8.76 hours | 8.76 hours |
| Availability | 99.9% | 99.9% |
| Longest stretch without a failure | Under an hour | Months, perhaps the whole year |

On paper they are equal. A video call on Service A stutters and drops every hour. A shop on Service B runs all year and then loses one whole day, perhaps the busiest one. Which is worse depends on what the user is doing, so ask about both: **how much** downtime, and **how it arrives**.

A service can also be available and wrong. A bank page that loads instantly and shows the wrong balance is up, and is not doing its job. So count an answer as good only if it is correct and arrives in time.

### Time between failures, time to repair

Two averages describe the pattern. **MTBF**, mean time between failures, is how long the thing typically runs before it fails. **MTTR**, mean time to recovery (also read as "mean time to repair"), is how long it takes to get it working again. From these you can [estimate availability](https://docs.aws.amazon.com/wellarchitected/latest/reliability-pillar/availability.html):

```text
availability = MTBF / (MTBF + MTTR)
```

Take a server that fails about once a month, every 720 hours.

- If a person must be woken and repair takes 1 hour: 720 ÷ 721 = 99.861%, about 12.1 hours down per year.
- If a spare takes over automatically in 5 minutes: 99.988%, about 61 minutes per year.

The server fails exactly as often in both lines. Availability improved about twelve times because recovery became faster. You can raise availability by failing less often, or by recovering sooner, and the second is frequently the cheaper one.

## Nines

Availability is usually quoted in **nines**: 99% is "two nines", 99.99% is "four nines". Each extra nine allows a tenth as much downtime.

| Availability | Downtime per year | Downtime per 30 days |
|---|---|---|
| 99% (two nines) | 3.65 days | 7.2 hours |
| 99.9% (three nines) | 8.76 hours | 43.2 minutes |
| 99.95% | 4.38 hours | 21.6 minutes |
| 99.99% (four nines) | 52.6 minutes | 4.32 minutes |
| 99.999% (five nines) | 5.26 minutes | 25.9 seconds |

Google's book on running services publishes [the same table in more detail](https://sre.google/sre-book/availability-table/).

Look at what the last rows ask of you. With five nines you have about five minutes a year. A person cannot be paged, wake up, find the laptop and understand the problem in that time, so recovery must be automatic.

A target like this is called a **service level objective**, or **SLO**: [a target value for something you measure about a service](https://sre.google/sre-book/service-level-objectives/). "99.9% of checkout requests succeed, measured over 30 days" is an SLO. It is the measurable requirement from [chapter 1.3](https://sanoy24.github.io/system-design-academy-site/requirements/index.md), written down where the people running the system can watch it.

Why not ask for 100%? Because each step costs far more than the one before, and past a point nobody can tell. The same book points out that [a user on a phone that is 99% reliable cannot tell 99.99% from 99.999%](https://sre.google/sre-book/embracing-risk/) in the service behind it. Choose the target from what failure costs the users, and stop there.

## Composing availability

A system is built from parts, so its availability comes from theirs. There are two basic shapes.

### In series: every part is needed

```mermaid
flowchart TB
  R["Request"] --> A["Web server<br/>99.9%"] --> B["Database<br/>99.9%"] --> C["Payment service<br/>99.9%"]
```

1. The request needs the web server, then the database, then the payment service.
2. If any one of the three is down, the request fails.
3. So it succeeds only when all three are working at once. **Multiply** the availabilities.

0.999 × 0.999 × 0.999 = 0.997, or **99.7%**. Three parts that are each down 8.8 hours a year make a whole that is down about 26 hours a year. A chain is always worse than its weakest link, and every dependency you add lowers the ceiling.

### In parallel: any one part is enough

```mermaid
flowchart TB
  R["Request"] --> LB["Load balancer"]
  LB --> A["Server 1<br/>99%"]
  LB --> B["Server 2<br/>99%"]
```

1. The load balancer can send the request to either server.
2. It fails only if **both** are down at the same moment.
3. Each is down 1% of the time. Both are down 1% of 1% of the time: 0.01 × 0.01 = 0.0001.
4. So the pair is available 1 − 0.0001 = **99.99%**.

Two two-nines servers make a four-nines pair. In general, with `n` copies of availability `a`, the group is available `1 − (1 − a)ⁿ` of the time. That is for the pair alone. The load balancer in front of it is in series with the pair, so its own availability still multiplies in.

### The fine print

The parallel formula is one of the most abused in engineering, because it rests on three assumptions.

1. **Failures are independent.** One server breaking tells you nothing about the other.
2. **Failover is instant and always works.**
3. **One survivor can carry the whole load.**

The first is often false. Two servers may share a power supply, a network, a cloud region, a configuration file, a software bug, or an expired certificate. A bad release goes to both. Two copies of the same mistake fail at the same instant. The next program shows what that does.

The second is false by at least the time it takes to notice. The third is false if each server was running at 70%, since the survivor would be asked for 140%.

## Measure it: independent and shared faults

Here is a program that works out downtime, then simulates a pair of servers a million times. Each server is broken 1% of the time on its own. Sometimes, something they share is broken and takes out both. Save it as `availability.py`:

```python
import random

def downtime(availability, days=365):
    hours = (1 - availability) * days * 24
    if hours >= 1:
        return f"{hours:.1f} hours"
    return f"{hours * 60:.1f} minutes"

print("availability   down per year")
for a in (0.99, 0.999, 0.9999, 0.99999):
    print(f"{a * 100:>11.3f}%   {downtime(a)}")

def measure(shared, samples=1_000_000):
    """Two servers, each broken 1% of the time on its own.
    With probability `shared`, something they both depend on
    is broken and takes out both."""
    random.seed(1)
    up = 0
    for _ in range(samples):
        both_hit = random.random() < shared
        a_works = random.random() >= 0.01
        b_works = random.random() >= 0.01
        if not both_hit and (a_works or b_works):
            up += 1
    return up / samples

print()
print("shared cause   measured availability   down per year")
for shared in (0, 0.001, 0.005):
    a = measure(shared)
    print(f"{shared:>12.1%}   {a:>21.3%}   {downtime(a)}")
```

Each pass of the loop is one random moment: is the shared thing broken, is server A working, is server B working? `random.seed(1)` makes the random numbers repeat, so your run should print the same as this one:

```text
availability   down per year
     99.000%   87.6 hours
     99.900%   8.8 hours
     99.990%   52.6 minutes
     99.999%   5.3 minutes

shared cause   measured availability   down per year
        0.0%                 99.989%   56.2 minutes
        0.1%                 99.891%   9.5 hours
        0.5%                 99.489%   44.8 hours
```

With nothing shared, the pair comes out near the 99.99% of the formula. (It is a sample, so not exact.) Now add a shared fault that is present just 0.1% of the time. Downtime goes from under an hour to more than nine hours. The pair can never be better than what both servers stand on, and a second server does nothing about that part.

## Single points of failure

A **single point of failure**, often written **SPOF**, is any part whose fault alone causes the system to fail. It is a series link with no partner.

To find them, walk the path of a request and ask of each thing: **if this one stopped now, what would the user see?** Do not stop at the boxes in the diagram. Ask also about the things that are not drawn:

- The load balancer you added to remove a single point of failure.
- The database, and the one disk under it.
- The name service that turns your address into a machine, and the certificate that must not expire.
- Another company's service that you call: payments, sign-in, email.
- The building, the region, the network link.
- The one person who knows the password, or the one laptop that can release a fix.
- The tools you need for repair. If they depend on the thing that broke, you cannot use them.

```mermaid
flowchart TB
  U["Users"] --> LB["Load balancer<br/>only one: SPOF"]
  LB --> A["Server 1"]
  LB --> B["Server 2"]
  A --> D[("Database<br/>only one: SPOF")]
  B --> D
```

1. The two servers cover each other.
2. Every request still passes the one load balancer, so its fault stops everything.
3. Every request still needs the one database, so the same is true there.
4. Adding a third server would improve neither.

Removing all of them is rarely possible or worth it. The goal is to **know** them, to remove those whose failure you cannot accept, and to have a tested plan for the rest.

## Failover, and what it really takes

Failover has three steps: **detect** that something is broken, **decide** to switch, and **switch**. Each takes time and each can go wrong.

```mermaid
flowchart TB
  A["Client asks<br/>server A"] --> B["A has stopped:<br/>nothing comes back"]
  B --> C["Timeout passes,<br/>client gives up on A"]
  C --> D["Client sends the<br/>request to server B"]
  D --> E["B answers"]
```

1. The client asks Server A, which has stopped.
2. Nothing comes back. The client cannot yet tell slow from dead.
3. After its timeout, the client gives up on A. All this time is added to the request.
4. It asks Server B, which answers.

Here is that sequence as a program. It starts two tiny servers inside one script, asks them for a greeting, and stops them one at a time. Save it as `failover.py`:

```python
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.request import urlopen

def start(name, port):
    class Hello(BaseHTTPRequestHandler):
        def do_GET(self):
            body = f"hello from {name}".encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):      # keep the output short
            pass

    server = ThreadingHTTPServer(("127.0.0.1", port), Hello)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server

def ask(ports):
    """Try each server in turn until one answers."""
    begin = time.perf_counter()
    for port in ports:
        url = f"http://127.0.0.1:{port}/"
        try:
            with urlopen(url, timeout=0.5) as response:
                answer = response.read().decode()
            break
        except OSError:
            print(f"  no answer from port {port}, trying the next one")
    else:
        answer = "nobody answered"
    print(f"  {answer} ({(time.perf_counter() - begin) * 1000:.0f} ms)")

first, second = start("server A", 8201), start("server B", 8202)
print("both up:")
ask([8201, 8202])

first.shutdown()
first.server_close()
print("A stopped:")
ask([8201, 8202])

second.shutdown()
second.server_close()
print("both stopped:")
ask([8201, 8202])
```

`start` runs each server on its own thread so that the script can go on. `shutdown` and `server_close` make it stop listening. The `else` after `for` runs only if the loop ended without `break`, that is, if every server was tried and none answered.

On Windows it printed:

```text
both up:
  hello from server A (71 ms)
A stopped:
  no answer from port 8201, trying the next one
  hello from server B (518 ms)
both stopped:
  no answer from port 8201, trying the next one
  no answer from port 8202, trying the next one
  nobody answered (1019 ms)
```

The service survived the loss of A, and that request took about half a second longer: the whole timeout. On Linux and macOS the middle case is usually almost instant, because the computer refuses a connection to a closed port at once. Do not rely on that. A machine that has lost power or network refuses nothing. It is silent, and then the timeout is what you pay.

Real systems do not make every client pay this each time. A load balancer's **health checks** notice the dead server and stop sending to it. That needs a choice: how many missed checks before you declare it dead? Too few, and a server that paused for a moment is thrown out, pushing its load onto the others. Too many, and users hit a dead server for longer.

**Data makes failover harder.** Stateless servers are interchangeable, so switching costs nothing but the detection time. A database is different: the spare needs a copy of the data, and a copy may be a little behind. Switch to it and the latest changes may be missing. Wait for the old one and you are down. Worse, the old one may only have *seemed* dead, and now two machines accept changes and disagree. [Replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md) and [consensus](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md) deal with these.

The two usual arrangements are **active-passive**, where one does the work and the other waits, and **active-active**, where both work and each covers for the other. A passive spare that is never used may not work on the day. Test it by using it.

## Worked example: an online shop's checkout

A checkout needs, in series: a load balancer (99.99%), an application server (99.5%), a database (99.9%) and a payment service run by another company (99.9%). The shop wants 99.9% over a year.

**As drawn, with one server:** 0.9999 × 0.995 × 0.999 × 0.999 = 99.29%, about **62 hours** down a year. Far from the target.

**Add a second application server.** If their faults are independent, the pair is 1 − 0.005² = 99.9975%. The chain becomes 0.9999 × 0.999975 × 0.999 × 0.999 = 99.79%, about **18.6 hours**. A large gain for one server.

**Add a standby database.** The pair would be 1 − 0.001² = 99.9999%, if failover were instant. The chain becomes about 99.89%, about **9.9 hours**. In real life a database failover takes a while, so the true figure is worse.

**Now read what is left.** The payment service alone allows 8.8 hours a year, which is nearly all the downtime. More of *your* servers cannot help. And 99.89% still misses 99.9%. The choices are:

- **Make the dependency soft.** If the payment service is down, take the order, say clearly that payment is pending, and charge later. A **hard dependency** is one you cannot work without; a **soft** one you can. This is graceful degradation, and it changes the business, so the owner must agree.
- **Add a second payment company.** Redundancy again, with two integrations to build and test.
- **Lower the target.** If an hour or two of extra downtime a year costs less than either option, say so.

Each number above assumed independent faults. Treat the results as **upper limits**. They are good for comparing designs and for finding what limits you, and poor as promises.

## In real systems

**Amazon S3, 2017.** A command meant to remove a few servers was typed with a wrong value and removed many more, including ones that two core parts of S3 depended on. Those parts had to restart, and they had not been fully restarted in the larger regions for years, so it took longer than expected. Other Amazon services that used S3 suffered too, and the status page tool could not be updated, because it depended on S3. Afterwards Amazon changed the tool to remove capacity slowly and never below a safe minimum, and ran the status console in several regions. ([Amazon's summary](https://aws.amazon.com/message/41926/))

**Facebook, 2021.** A maintenance command unintentionally disconnected the company's data centres from each other, and a bug in the tool meant to block such commands let it through. The company's name servers, which tell the internet where to find Facebook, were built to withdraw themselves when they could not reach the data centres, so they did, although they were still running. The same loss broke many internal tools needed for the repair, and engineers had to travel to the data centres, which are deliberately hard to get into. ([Meta's account](https://engineering.fb.com/2021/10/05/networking-traffic/outage-details/))

Neither started with a broken machine. Both started with a command typed during routine work, and in both a shared dependency made things harder while people tried to recover. People and software changes are causes of failure that a second copy of the hardware does not address.

## Common mistakes

**Multiplying optimistic numbers.** "Two servers at 99% give 99.99%" is true only for independent faults, instant failover and a survivor with room.

**Redundancy nobody has tried.** An untested spare or an unrestored backup is a hope. Fail over on purpose, at a quiet time, and restore a backup to see that it works.

**Treating a backup as availability.** A backup protects data. Restoring it may take hours, during which you are down. A running standby protects availability, but faithfully copies a mistaken deletion. You usually need both.

**Forgetting that the fix can be the fault.** More parts mean more settings and more ways to be wrong. A failover system that switches when it should not is its own source of outages.

**Alerting nobody.** When a tolerated fault goes unnoticed, you are running without a spare and do not know it. The next fault is the failure.

**Promising nines you cannot measure.** Decide what counts as a good request, and measure it from where the user is.

## Exercises

### 1. Turn nines into time

A contract promises 99.95% availability per 30 days. How much downtime is that? The service was down for two separate periods of 15 minutes. Was the promise kept?

<details><summary>Solution</summary>

30 days is 43,200 minutes, and 0.05% of that is **21.6 minutes**. Thirty minutes of downtime breaks the promise. The availability was (43,200 − 30) ÷ 43,200 = 99.93%.

</details>

### 2. Count the chain

A page calls five services, one after another, and needs all of them. Each is 99.9% available, with independent faults. What is the page's availability, and its yearly downtime?

<details><summary>Solution</summary>

0.999⁵ = 0.99501, or **99.5%**: about **43.7 hours** a year, five times the downtime of one service. If two of the five calls only add decoration, show the page without them when they fail. Then three hard dependencies give 99.7%.

</details>

### 3. Fail less, or recover sooner

A service fails about once every 30 days and takes 1 hour to recover. You can either make it fail half as often, or make recovery take 5 minutes. Which gives higher availability?

<details><summary>Solution</summary>

- Now: 720 ÷ 721 = 99.861%.
- Half as often: 1,440 ÷ 1,441 = **99.931%**.
- Recovery in 5 minutes: 720 ÷ (720 + 1/12) = **99.988%**.

Faster recovery wins clearly here, because it cuts the downtime per failure twelve times while the other option halves the number of failures.

</details>

### 4. Hunt the single points

A school's homework site runs on one rented server. The files are on its disk, a backup is copied each night to the same disk, one teacher has the password, and the server's address is registered under that teacher's personal email. List the single points of failure and fix the three you would do first.

<details><summary>Solution</summary>

The server, the disk, the backup (which dies with the disk), the teacher's password, and the teacher's email, which controls the address.

A sensible order: **(1)** copy backups to another machine or service, and test a restore, because lost homework cannot be remade. **(2)** Give a second person access, in a shared password manager. **(3)** Move the address to an account the school owns. A second server comes later, if at all: a homework site can likely stand a few hours of downtime, but not the loss of its files or of the right to its own address.

</details>

### 5. Stop paying the timeout

In `failover.py`, when A is down, every call waits for A first. Change `ask` so that after a server fails to answer, it is skipped for the next 5 seconds. What is the price of this change?

<details><summary>Solution</summary>

Remember when each server may be tried again:

```python
avoid_until = {}

def ask(ports):
    begin = time.perf_counter()
    for port in ports:
        if time.monotonic() < avoid_until.get(port, 0):
            continue
        url = f"http://127.0.0.1:{port}/"
        try:
            with urlopen(url, timeout=0.5) as response:
                answer = response.read().decode()
            break
        except OSError:
            print(f"  no answer from port {port}, trying the next one")
            avoid_until[port] = time.monotonic() + 5
    else:
        answer = "nobody answered"
    print(f"  {answer} ({(time.perf_counter() - begin) * 1000:.0f} ms)")
```

Add a second `ask([8201, 8202])` after the one in the "A stopped" part. The first pays the timeout, and the second goes straight to B.

The price: when A recovers, you ignore it for up to 5 seconds. One slow moment can also shut out a healthy server. And if every server is being avoided, this code gives up without trying any, which you would want to change. This idea grows into the **circuit breaker** of a later chapter.

</details>

## Check your understanding

```quiz
? A disk in one of two mirrored database servers dies. The other takes over and no user notices. What happened?
% Scenario
+ A fault occurred, and the system did not fail :: Yes. A part broke, and redundancy kept it from reaching the users.
- A failure occurred, and the fault was tolerated :: The other way round. The dead disk is the fault, and users saw no failure.
- Nothing occurred, since users saw nothing :: A part is broken, and there may now be no spare until it is replaced.
- The system proved it is fully reliable :: It survived one fault of one kind. Another may still take it down.
@ faults and failures

? A service is down for one second in every minute. Which describes it best?
- Highly available and highly reliable :: It never runs for more than a minute without failing, which is not reliable.
- Very reliable, although its availability is unusually low :: It fails very often. About 98% availability is the higher of its two qualities.
+ About 98% available, but it fails constantly :: Right. 59 of every 60 seconds work, yet you cannot count on it for even two minutes.
- About 99.9% available, and rarely failing :: One second in sixty is 1.7% downtime, far more than 0.1%.
! What share of each minute does it work?
@ availability and reliability

? A request needs three independent services, each 99% available. What is the availability of the request?
- 99% :: That would mean the other two never add any downtime.
+ About 97% :: Yes. They are in series, so multiply: 0.99 × 0.99 × 0.99 = 0.970.
- About 99.97% :: A chain cannot be that good unless every link is far better than 99%.
- About 99.9999% :: This is the figure for three copies where any one is enough.
! Does the request need all of them, or any one of them?
@ composed availability

? Two servers, each 99% available, run the same code behind a load balancer. A bad release is sent to both. What does the 99.99% calculation miss?
% Architecture analysis
- That two servers are each only 99% available :: The calculation starts from exactly that figure.
- That a load balancer adds some latency to every request it passes on :: Added time is not what stops the service here.
- That redundancy only works with three or more :: Two copies do help, against faults that strike one of them.
+ That the two can fail together, from one cause :: Right. The formula assumes independent faults, and one release is a shared cause.
@ correlated failures

? A service fails monthly and takes an hour to fix. Which change improves availability most?
- Halving how often it fails :: That halves the downtime. Another option here cuts it far more.
+ Cutting repair from an hour to five minutes :: Yes. Downtime per failure falls twelve times, against a halving.
- Copying all of its data to a second machine every night :: A backup protects the data. It does not shorten an outage by itself.
- Raising the stated target by one nine :: A target changes what you promise, not how the service behaves.
! Compare the minutes of downtime per month under each.
@ MTBF and MTTR

? A shop has two web servers, one load balancer and one database. A third web server is added. Which single points of failure remain?
- None, as there are now three servers :: The servers were already covering each other.
- Only the database, since balancers cannot fail :: A load balancer is software on a machine, and both can fail.
+ The load balancer and the database :: Right. Every request still needs each of them, and neither has a partner.
- Only the load balancer, if data is backed up :: A backup lets you restore later. While the database is down, the shop still stops.
@ single points of failure

? A payment company that your checkout calls is 99.9% available. Your target for checkout is 99.95%. What follows?
% Design challenge
- Add more of your own servers until you reach it :: Your servers are in series with the payment service, so it still caps the chain.
- Shorten your timeout on calls to the company, so failures show sooner :: A shorter timeout fails sooner. It does not make the payment succeed.
- Copy your database to a second region as well :: That may help your own parts, and does nothing for the dependency.
+ Checkout must cope without it, or use a second one :: Yes. A hard dependency at 99.9% means checkout cannot exceed 99.9%.
! Can a chain be more available than one of its links?
@ dependencies

? Why is a standby database that has never taken over a risk?
- It uses power and money while it does nothing :: That is a cost, and the price of having a spare at all.
+ Nobody knows that it will work when needed :: Right. Its copy may be stale or its settings wrong, and the outage is when you would find out.
- It halves the availability of the main one :: A standby does not make the main database fail more.
- It must be larger than the main database :: It needs to carry the load, which means similar, not larger.
@ failover

? A small team runs an internal tool used by 30 colleagues in office hours. Someone proposes two regions and five nines. How do you respond?
% Design challenge
! What happens if the tool is down for an hour?
! What must never be lost?
= Ask **what an outage costs**. If colleagues can wait an hour, a target such as 99% or 99.5% in office hours is honest, and can be met with one server, monitoring, and **backups on another machine that have been restored in a test**.

Five nines means about five minutes a year: automatic failover, several places, someone on call. That costs far more than the tool is worth, and adds parts that can themselves fail. Agree the target in writing, and raise it if the use changes.
@ choosing a target
```

## Summary

- A **fault** is something broken. A **failure** is the service not being delivered. Design keeps the first from becoming the second.
- **Availability** is how much of the time it works. **Reliability** is how long it keeps working without failing.
- **Nines** are minutes of permitted downtime. Write the target as an SLO, from what failure costs.
- Parts in **series** multiply, and the whole is worse than any part. **Redundant** parts multiply their *downtimes*, only if they fail independently.
- A **single point of failure** can be a box, a dependency, a setting or a person.
- **Failover** costs detection time, needs a spare that works, and is much harder for data than for stateless servers.
- Recovering sooner is often the cheapest way to be more available.

You now have a long list of things you *could* add: more servers, spares, second companies, second regions. Each costs something. The last chapter of Part 1, [Architectural Trade-offs](https://sanoy24.github.io/system-design-academy-site/trade-offs/index.md), is about choosing among them, including the largest choice of all: whether to build one program or many.

## Mastery checklist

```checklist
I can explain the difference between a fault and a failure with my own example
I can describe two services with equal availability that a user would judge very differently
I can turn an availability percentage into downtime per month and per year
I can calculate availability for parts in series and in parallel, and list what the calculation assumes
I can walk a design and name its single points of failure, including ones not in the diagram
I ran failover.py and can say where the extra half second or so came from
I can propose an availability target and defend it by what an outage would cost
```
