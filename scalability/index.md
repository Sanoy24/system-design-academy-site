# Scalability: Up and Out

> Scaling up or scaling out: what each needs from your code, how Amdahl’s law limits both, and how to turn traffic into a number of servers.

Source: https://sanoy24.github.io/system-design-academy-site/scalability/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> One bigger machine is simple but has a ceiling. More machines go further, but only if any of them can answer any request.

Exam results go online at 9:00. At 8:59 the site is fast. At 9:01 it shows a spinning circle, then an error. Nothing is broken: no disk has failed and nobody has released new code. The same program that answered one student in a blink cannot answer forty thousand.

The school has money for better hardware. Should it buy one much larger server, or several ordinary ones? Would either have worked? And if ten servers are not enough, will twenty be?

## What you will learn

This chapter is about what happens to a system when the load grows, and what you can do about it.

By the end you should be able to:

- Tell **performance** and **scalability** apart, and say which one a given problem is.
- Explain the two ways of adding capacity, and what each one needs from your program.
- Find the part that will stop your system from growing.
- Use **Amdahl's law** to work out how much faster extra workers can make a job, before you pay for them.
- Turn a traffic figure into a number of servers, and state what you assumed.

You need [Latency, Throughput and Concurrency](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md) and [Requirements and Constraints](https://sanoy24.github.io/system-design-academy-site/requirements/index.md). As a reminder: **throughput** is the number of requests completed each second, **latency** is the time one request takes, and a non-functional requirement is a number with its conditions, such as "95 of every 100 pages load in under 1 second while 600 requests arrive each second".

## A laundrette

A laundrette has one washing machine. A wash takes 40 minutes, and by Saturday noon there is a queue out of the door. The owner has two choices.

- **Buy a bigger machine.** It takes four loads at once. A wash still takes 40 minutes, but four customers are served in that time.
- **Buy three more ordinary machines.** Again, four loads at once. If one breaks, three still run. But now someone has to direct each customer to a free machine.

Neither choice makes *your* washing finish sooner once it is in the drum. Both let more people be served per hour, so you spend less time in the queue.

Then the owner adds a tenth machine and finds that nothing improves. All the machines take hot water from one boiler, and the boiler can fill only so many machines an hour. The extra machines stand waiting for water. Buying more of them is money spent on the wrong thing.

The comparison stops being true in one important way. Two loads of washing have nothing to do with each other. Two requests to a computer system often do: they may want the last seat on the same bus, or one may need to read what the other just wrote. Keeping many machines in agreement is work of its own, and a laundrette never has to do it.

## Performance is not scalability

**Performance** is how well a system does with the resources it has: how quickly it answers, and how many requests it completes, on this hardware.

**Scalability** is the ability to handle more load by adding resources, while still meeting the requirements. It is a statement about what *changes* when you add something.

**Load** is whatever puts pressure on the system, and you have to say which kind you mean: requests per second, users connected at once, or gigabytes of data stored. A system can cope well with one kind and badly with another. **Capacity** is the largest load it can handle while still meeting its requirements.

The two ideas can move independently:

| | Scales well | Scales badly |
|---|---|---|
| **Fast** | Answers in 50 ms. Twice the servers handle twice the requests. | Answers in 5 ms, but only one copy can run, so its limit is one machine. |
| **Slow** | Answers in 800 ms, and still does with a hundred times the servers and load. | Answers in 800 ms, and more servers change nothing. |

This tells you which problem you have. If **one user on an idle system** already waits too long, you have a performance problem: find where the time goes and make that shorter. More servers will not help, because the lonely request has nothing to share the work with. If one user is fine and the system becomes slow **only when many arrive**, requests are waiting their turn for something, and you have a capacity problem. Then either make each request need less of that thing, or add more of it.

Making each request cheaper improves both. A query that takes 2 ms where it used to take 20 ms answers sooner, and also lets the database serve about ten times as many. That is why measuring and tuning usually comes before buying.

## Two ways to add capacity

### Scaling up

**Vertical scaling**, or **scaling up**, means giving one machine more: more CPU cores, more memory, faster disks.

Its great strength is that the program usually does not change. It still runs in one place, with one memory. There is nothing to coordinate.

It has three limits.

- **The program must be able to use what you buy.** From [Inside a Server](https://sanoy24.github.io/system-design-academy-site/inside-a-server/index.md): a thread runs on one core at a time. A program that does all its work on one thread gains nothing from the other 63 cores. It needs several threads or processes, and they must not spend their time waiting for each other.
- **Machines stop getting bigger.** There is a largest one you can buy or rent. You may be far from it today, but it is a wall, and the last steps before it tend to cost much more for what they add.
- **It is still one machine.** When it stops, everything stops. Replacing it with a bigger one usually means a pause too.

### Scaling out

**Horizontal scaling**, or **scaling out**, means adding more machines that share the work.

Something now has to decide which machine gets each request. That is a **load balancer**: a program or device that receives every request and passes it to one of several servers. It also sends each server a small test request at regular intervals, called a **health check**, and stops sending work to a server that fails it. A later chapter, [Reverse Proxies and Load Balancers](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md), shows how they choose and how they fail.

```mermaid
flowchart TB
  U["Users"] --> LB["Load balancer"]
  LB --> A["Server 1"]
  LB --> B["Server 2"]
  A --> D[("Database")]
  B --> D
```

1. Every request goes to the load balancer, which is the only address users know.
2. The load balancer picks one server, for example each in turn.
3. That server does the work, asking the shared database for whatever must be remembered.
4. The answer goes back the same way. The user cannot tell which server did the work.

Adding a server is now a routine action: start it, and let the load balancer know. But it only works if any server can handle any request. That is what **stateless** servers from [chapter 1.1](https://sanoy24.github.io/system-design-academy-site/what-is-system-design/index.md) give you. If Server 1 keeps a student's login in its own memory, the next request may land on Server 2, which has never heard of that student.

### Side by side

| Question | Scale up | Scale out |
|---|---|---|
| Change to the program | Often none, if it already uses all cores | Servers must be stateless, or share state carefully |
| Upper limit | The largest machine | Set by whatever the machines share |
| One machine fails | Everything stops | The others carry on, if they have room |
| Adding capacity | Usually a restart or a move | Start another copy |
| Things to run | One machine | Several machines and a load balancer |
| Calls between parts | Inside one machine, very fast | Over a network, slower and able to fail |

Neither is the grown-up choice. Real systems mix them: several application servers *out*, and one database *up*, is a very common shape, because copies of application code are easy and copies of data are hard.

## Watch the limit move

The simulation has users, a load balancer, some servers and one database. Its numbers are chosen to be easy to follow, not measured from a real product:

- A **1× server** has 4 cores and finishes 100 requests a second. A 2× server finishes 200 and a 4× server 400.
- The **database** finishes 300 requests a second, whatever you put in front of it. Each request needs it once.
- A request that waits for nothing takes 50 ms: 40 ms on the server and 10 ms at the database.
- A line can hold one second's worth of work. A request that finds it full is turned away.

One press of **Step** is one second of simulated time. Use Step and not Play for one exact story, because Play just keeps running seconds. **Reset** empties the lines and keeps your settings. Changing the number or size of servers also starts afresh. Predict each result before you press.

1. Leave **1** server, **1×**, **80** requests a second. Press Step. All 80 are answered in 50 ms.
2. Choose **150** and press Reset. Press Step three times. Watch the time for one request go to 550 ms, then 1,050 ms, and then see 50 requests turned away.
3. Choose size **2×** and press Step. Then try **2** servers of size **1×** and press Step. Both ways answer all 150 in 50 ms.
4. Choose **350**, with **4** servers of size **1×**. Press Step seven times. The servers have room for 400, yet only 300 are answered.
5. Keep 350 and choose size **4×**. Press Step seven times again.
6. Choose **4** servers, size **1×**, **250** requests. Press Step, then turn off **Server 1**, then press Step twice.
7. Choose **1** server, size **4×**, **250** requests. Press Step, turn the server off, and press Step.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/scalability/*

**Steps 1 to 3: capacity is not speed.** Below the limit, the small server, the big one and the pair all take 50 ms. Extra capacity did not speed up any single request. What it removed was the waiting. Above the limit, the line grows first, so requests get slow, and only when it is full are they refused. Slowness is the early warning.

**Steps 4 and 5: the shared part decides.** With 350 arriving, the database completes 300 and the other 50 join its line, every second. Sixteen server cores or sixty-four, the answer is the same. The part that limits the whole system is called the **bottleneck**, and adding anything elsewhere does not help.

**Step 6: spare capacity pays off.** In the second when Server 1 stops, the load balancer has not noticed yet, so its 63 requests fail. Then the health check removes it, and three servers with room for 300 easily handle 250. In real systems the time to notice is often several seconds or more, because one missed check is not proof.

**Step 7: one big server has no spare.** It had plenty of room for 250. When it stopped, the room did not matter.

The model is simpler than life in one way you should remember. Its requests arrive perfectly evenly, so a server at 99% has no line at all. Real requests bunch together, and as [chapter 1.4](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md) showed, waiting climbs steeply well before a server is completely busy.

## See it on your own machine

This program imitates servers and a database with `sleep`, so it behaves in much the same way on any computer. Each request needs 40 ms of work on a server, then 10 ms at a database that handles one request at a time. Save it as `servers.py`:

```python
import threading
import time
from concurrent.futures import ThreadPoolExecutor

OWN = 0.040      # seconds of work on the server itself
SHARED = 0.010   # seconds at the database, one at a time
REQUESTS = 200

database = threading.Lock()

def handle(number):
    start = time.perf_counter()
    time.sleep(OWN)                # many of these can happen at once
    with database:                 # only one of these at a time
        time.sleep(SHARED)
    return time.perf_counter() - start

print("servers  requests/s  average ms")
for servers in (1, 2, 4, 8, 16):   # one request per server at once
    start = time.perf_counter()
    with ThreadPoolExecutor(max_workers=servers) as pool:
        times = list(pool.map(handle, range(REQUESTS)))
    seconds = time.perf_counter() - start
    rate = REQUESTS / seconds
    average = 1000 * sum(times) / len(times)
    print(f"{servers:>7}  {rate:10.0f}  {average:10.0f}")
```

`ThreadPoolExecutor` keeps a fixed number of threads and hands each the next request as soon as it is free, so each thread plays one server. A `Lock` can be held by one thread at a time, so the `with database:` block plays the shared part.

On the machine used to write this chapter it printed the following. Your figures will differ a little, because `sleep` often lasts slightly longer than asked.

```text
servers  requests/s  average ms
      1          20          51
      2          39          51
      4          77          51
      8          93          84
     16          93         165
```

Read it in three stages.

- From 1 to 4 servers, throughput doubles each time and latency does not move. This is as good as scaling gets.
- At 8 servers you get 93 requests a second, not the 160 that doubling would give. The database needs 10 ms for each request, so it can never pass more than 100 a second.
- At 16 servers throughput does not change at all, and latency **doubles**. The new servers only add to the crowd waiting at the lock. [Little's law](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md) agrees: 16 requests in progress divided by 93 completed per second is about 0.17 seconds each.

You can put the ceiling in one line. With `n` servers, a request's own time `w` and shared time `q`, in seconds:

```text
throughput is at most  the smaller of  n / (w + q)  and  1 / q
```

Here that is the smaller of `20 × n` and `100`. Change `SHARED` to 0.005 and the ceiling moves to 200. Change `OWN` to 0.020 and each request is quicker, but the ceiling stays at 100. To raise a ceiling, you must work on the shared part.

## Amdahl's law

The same idea applies to a single large job that you want to finish sooner by splitting it. Some of it can be split. Some of it cannot: reading the input file, or combining the results at the end.

Suppose a fraction `s` of the job must be done by one worker alone. This is the **serial fraction**. The rest, `1 − s`, can be shared equally among `n` workers. If the job took 1 unit of time with one worker, it now takes `s + (1 − s) / n`. The **speedup**, which is how many times faster it finishes, is:

```text
speedup(n) = 1 / ( s + (1 − s) / n )
```

This is **Amdahl's law**, named after the computer scientist [Gene Amdahl, who presented the argument in 1967](https://en.wikipedia.org/wiki/Amdahl%27s_law). Look at what happens as `n` grows very large: `(1 − s) / n` shrinks towards nothing, and the speedup approaches `1 / s`. A job that is 10% serial can never run more than 10 times faster, with any number of workers.

| Serial fraction | 2 workers | 4 workers | 16 workers | 64 workers | Limit |
|---|---|---|---|---|---|
| 1% | 1.98 | 3.88 | 13.91 | 39.26 | 100 |
| 5% | 1.90 | 3.48 | 9.14 | 15.42 | 20 |
| 10% | 1.82 | 3.08 | 6.40 | 8.77 | 10 |
| 25% | 1.60 | 2.29 | 3.37 | 3.82 | 4 |

Read the 5% row. Going from 16 to 64 workers costs four times as much and takes you from 9 times faster to 15.

Check it against a real run. This job has 0.2 seconds that must happen first, and then 40 pieces of 0.02 seconds that can happen in any order, so a fifth of it is serial. Save it as `report.py`:

```python
import time
from concurrent.futures import ThreadPoolExecutor

def alone():                       # must be done first, by one worker
    time.sleep(0.2)

def piece(number):                 # 40 of these, in any order
    time.sleep(0.02)

def run(workers):
    start = time.perf_counter()
    alone()
    with ThreadPoolExecutor(max_workers=workers) as pool:
        list(pool.map(piece, range(40)))
    return time.perf_counter() - start

def amdahl(serial, workers):
    return 1 / (serial + (1 - serial) / workers)

one = run(1)
print("workers  seconds  speedup  Amdahl")
for n in (1, 2, 4, 8, 16, 40):
    seconds = one if n == 1 else run(n)
    speedup, predicted = one / seconds, amdahl(0.2, n)
    print(f"{n:>7}  {seconds:7.2f}  {speedup:7.2f}  {predicted:6.2f}")
```

On the same machine:

```text
workers  seconds  speedup  Amdahl
      1     1.02     1.00    1.00
      2     0.61     1.67    1.67
      4     0.41     2.51    2.50
      8     0.31     3.32    3.33
     16     0.27     3.85    4.00
     40     0.24     4.34    4.55
```

The measurements follow the formula closely and then fall a little behind. With 16 workers, 40 pieces do not divide evenly: it takes three rounds, and in the last one half the workers have nothing to do. Starting threads costs something too. The formula is a **best case**.

A warning about where to use it. Amdahl's law describes one job of fixed size. A web service handles a stream of separate requests, and its ceiling is better found the way `servers.py` did it, from the shared part. The lesson is the same in both: whatever cannot be shared out sets the limit.

Real systems can do worse than either. If workers must keep informing each other of their changes, each new worker adds work for all the others, and throughput can *fall* as you add them. Neil Gunther's [Universal Scalability Law](http://www.perfdynamics.com/Manifesto/USLscalability.html) extends Amdahl's formula with a term for exactly that.

## Worked example: results day

The school has 40,000 students. You are asked how many servers it needs.

**Turn people into requests.** Ask what a student does: assume three requests (sign in, open results, open one detail page), and that nearly all students do this in the first 10 minutes. That is 120,000 requests in 600 seconds, or 200 a second on average. They will not arrive evenly. Most will try in the first minutes, so assume the peak is three times the average: **600 requests a second**. Both assumptions are guesses. Write them down, so someone can challenge them.

**Measure one server.** Suppose a load test shows that one 4-core server tops out at 150 requests a second. Running it at its top means long lines, so plan to use at most 70% of that, which is 105 a second. Then 600 ÷ 105 = 5.7, so you need **6 servers**, and a seventh so that one can fail.

**Check what they share.** Suppose the database can do 900 queries a second and each request needs one. At 600 a second it is 67% busy. That is acceptable, with little to spare.

**Now ask "what if".** The guess was low and 1,200 a second arrive. Fourteen servers would cope with that, and the site would still fail, because the database stops at 900. The fix is not more servers. Results do not change after 9:00, so each student's page could be prepared in advance and served as a saved copy, without asking the database each time. That is **caching**, and [Part 4](https://sanoy24.github.io/system-design-academy-site/caching-basics/index.md) is about it.

**Would one big server do?** If the program uses cores perfectly, 32 cores would top out at 8 × 150 = 1,200 a second, or 840 at 70%. That covers 600. It is simpler to run, and it is one machine on the one morning of the year when failure is most visible. Seven small servers, running for a few hours and then switched off, fit this problem better. For a site with steady, modest traffic all year, the single server with a standby might well win.

## In real systems

**Let's Encrypt**, which issues certificates for hundreds of millions of websites, runs its certificate authority against a single main database, to keep the system simple. By late 2020 the old database machine was averaging over 90% CPU. They scaled **up**, from 24 to 64 CPU cores with more memory and much faster disks. CPU use fell to about 25%, and the time for a median API request fell from about 90 ms to about 9 ms. They note that they may one day have to split the database, but that better hardware has let them avoid it so far. ([Their write-up](https://letsencrypt.org/2021/01/21/next-gen-database-servers))

Latency improved there, although this chapter said that capacity is not speed. There is no contradiction. A machine at over 90% CPU makes requests wait, so removing the wait helps, and faster disks also shorten the work itself.

**Figma** reported that in 2020 it ran one database on the largest physical machine its cloud provider offered for it. There was no bigger step up to take. Over the following years it added caching and read-only copies, and split the data across a dozen databases by group of tables, and then began splitting single large tables across machines. ([Their write-up](https://www.figma.com/blog/how-figmas-databases-team-lived-to-tell-the-scale/))

Together they give a fair picture. Scaling up is cheap in engineering time and can carry you a long way. Scaling data out is a large project, so it pays to know how much room you have left before you need it.

## Common mistakes

**Adding servers before finding the bottleneck.** If the database is at its limit, ten new application servers only send it more waiting requests. Measure which part is busy first.

**Calling a slow system unscalable.** If one request on an idle system takes 3 seconds, no number of servers will change that.

**Quoting a capacity without a requirement.** "It handles 5,000 requests a second" means little if half of them take 8 seconds. Capacity is the load you can carry *while meeting the target*.

**Planning to run at 100%.** Waiting grows sharply as a part nears full use, and a failed server hands its share to the others. Keep room for both.

**Scaling out with state left behind.** Logins in memory or uploads on a local disk work with one server and break with two.

**Forgetting the new parts.** A load balancer is another thing that can fail. If you add one to survive a server failure and run only one of it, you have moved the weak point. The next chapter is about finding these.

## Exercises

### 1. Name the problem

For each, is it performance or scalability? (a) A search takes 4 seconds even at 3 a.m. with one user. (b) Checkout takes 200 ms at night and 9 seconds at noon. (c) A nightly job took 1 hour with 1 million records and takes 30 hours with 10 million.

<details><summary>Solution</summary>

- **(a) Performance.** There is no crowd to blame. Look inside the one request.
- **(b) Capacity, so scalability is the question.** Something fills up at noon. Find it, then ask whether you can add more of it.
- **(c) Scalability, with load measured in data.** Ten times the records took thirty times as long, so the work grows faster than the data. More machines would buy time, but the method itself needs attention.

</details>

### 2. Predict the ceiling

In `servers.py`, a request needs 90 ms on its server and 5 ms at the database. What is the highest throughput possible, and roughly how many servers reach it?

<details><summary>Solution</summary>

The database allows 1 ÷ 0.005 = **200 requests a second**. One server completes 1 ÷ 0.095 ≈ 10.5 a second, so about 200 × 0.095 = **19 servers** reach the ceiling. In a real run you will fall a little short of both figures, because each sleep runs slightly long.

</details>

### 3. Use Amdahl's law

A video processing job takes 100 minutes on one worker. Of that, 10 minutes must be done by one worker. How long does it take with 4 workers, and with 16? What is the shortest possible time?

<details><summary>Solution</summary>

The serial part stays at 10 minutes and the other 90 are shared.

- 4 workers: 10 + 90 ÷ 4 = **32.5 minutes**, a speedup of about 3.08.
- 16 workers: 10 + 90 ÷ 16 = **15.6 minutes**, a speedup of 6.4.
- It can approach **10 minutes** and never beat it, a speedup of 10.

If you had 10 videos, though, you could process them side by side on 10 workers, and finish 10 times as many per hour. Splitting separate jobs is far easier than splitting one.

</details>

### 4. Size a service

A service peaks at 2,000 requests a second. One server tops out at 250, and you plan to use at most 60%. You want to survive two servers failing at once. The database tops out at 2,500 queries a second, and each request makes two queries. What do you advise?

<details><summary>Solution</summary>

Each server may carry 0.6 × 250 = 150 a second, so 2,000 needs 13.3, rounded up to **14**, plus 2 spares: **16 servers**.

But the database would receive 2 × 2,000 = **4,000 queries a second**, and it stops at 2,500. The application tier is not the problem. Cut the queries first (can one query replace two? can answers be reused?), or add database capacity. With 16 servers and this database the site tops out at 1,250 requests a second.

</details>

### 5. Break the ceiling

Change `servers.py` so that the program has two databases, and each request uses one of them according to its number. Predict the output before you run it. Then say what would be hard about this with real data.

<details><summary>Solution</summary>

Replace the single lock with two, and pick one inside `handle`:

```python
databases = [threading.Lock(), threading.Lock()]

def handle(number):
    start = time.perf_counter()
    time.sleep(OWN)
    with databases[number % 2]:
        time.sleep(SHARED)
    return time.perf_counter() - start
```

Each lock still passes at most 100 a second, so together the limit is 200. With 8 servers you should see throughput not far below 8 × 20 = 160, and with 16 something somewhat under 200. The exact figures depend on your machine.

With real data you cannot split by request number. A student's results have to be in the database you ask, so you must split by something like the student number, and keep the same rule everywhere. Questions about all students now need both databases. And if most requests want data from one side, that side fills while the other idles. This is **sharding**, covered in [Partitioning and Sharding](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md).

</details>

## Check your understanding

```quiz
? A page takes 3 seconds to load, even when only one person is using the site. What kind of problem is this?
% Scenario
- A scalability problem, so add more servers to share the work :: With one user there is nothing for extra servers to share. The single request would still take 3 seconds.
+ A performance problem, so look inside one request :: Yes. The delay exists with no crowd, so it is in the work one request does or waits for.
- A capacity problem, so buy a bigger database :: Capacity problems appear when load rises. Here the load is one person.
- A load balancing problem, so spread the users :: There is one user. Nothing can be spread.
@ performance and scalability

? What must usually be true before you can scale an application server out?
- Its machine has as many cores as you can buy :: That is about scaling up. Copies can run on small machines.
- Its requests each take less than 50 ms :: Slow requests can be shared across machines just as fast ones can.
+ Any copy of it can handle any request :: Right. That needs state to live somewhere shared, so it does not matter which copy gets the request.
- Its database is on the same machine :: That works against it: every copy needs to reach the same data.
@ scaling out

? Four application servers share a database. The servers are 40% busy, the database 99%, and requests are slow. What happens if you add four more servers?
% Architecture analysis
- Requests get about twice as fast :: The time is spent waiting for the database, which the new servers do nothing for.
- Throughput doubles, latency stays :: Throughput is capped by the database, which is already full.
- The load on the database is now shared out between all the servers :: The servers share the work of the servers. There is still one database receiving every query.
+ Little improves, and the queue at the database may grow :: Yes. The database is the bottleneck, and more servers can only send it more work at once.
! Which part is full?
@ bottlenecks

? A program does all its work on a single thread. You move it from a 4-core machine to a 32-core machine with cores of the same speed. What do you expect?
- About eight times the throughput :: One thread runs on one core at a time, however many there are.
+ Hardly any change in throughput :: Right. The other cores have nothing to run unless the program is split into more threads or processes.
- Lower latency for every request :: Each core is no faster than before, so one request takes as long.
- It will use the cores by itself :: An operating system schedules threads. It cannot split one thread into many.
! How many cores can one thread use at once?
@ scaling up

? A job is 20% serial. What is the most that Amdahl's law says it can be sped up, with unlimited workers?
- 20 times :: That would be the limit for a job that is 5% serial.
- 80 times :: The 80% that can be shared does not set the limit. The other part does.
+ 5 times :: Yes. The limit is 1 divided by the serial fraction, 1 ÷ 0.2.
- No limit, given enough workers :: The serial 20% takes the same time however many workers you have.
! What is left of the job when the shared part takes no time at all?
@ Amdahl

? In the simulation, four 1× servers face 350 requests a second and the database can do 300. You switch to four 4× servers. What changes?
- All 350 are now answered :: Every request still needs the database, which stops at 300.
+ Nothing: 300 are answered, as before :: Right. The servers were not the limit, so making them bigger moves nothing.
- Requests are answered four times sooner :: A bigger server here does more at once. It does not do one request faster.
- The database's line disappears :: The same 350 a second still reach it, so the line still grows.
@ bottlenecks

? One large server, running at 30% of its capacity, serves a shop. What is the strongest reason to replace it with two smaller ones?
% Scenario
- Two small servers make each request faster :: Nothing suggests requests are waiting. At 30% there is little to gain.
- A large server cannot be given more memory :: That depends on the machine, and nothing here says memory is short.
- Two servers never need the database :: Stateless servers need shared storage even more, since neither holds the state.
+ One server failing would no longer stop the shop :: Yes. The reason is failure, not load, and each small server must be able to carry the peak alone.
@ choosing up or out

? A test shows one server can finish 200 requests a second, and you expect a peak of 900. You plan to run servers at no more than 60%, plus one spare. How many do you need?
% Design challenge
- 5 servers :: That runs each at 90% of its limit, with no spare.
- 8 servers :: This is the number needed for 60% use, without the spare.
+ 9 servers :: Right. 60% of 200 is 120, 900 ÷ 120 = 7.5, so 8, and one more as a spare.
- 6 servers :: That is 900 ÷ 200 rounded up, plus one, which plans to run each server flat out.
! How much may each server carry?
@ capacity

? Your team's service gets slow every evening. A colleague says: "Let's scale it." What do you ask or check before agreeing, and why?
% Design challenge
! What would tell you which part is full?
= First, **what "slow" means**: which requests, how slow, and what the target is. Then **which part fills up** in the evening: CPU on the servers, the database, a disk, a call to another company. Adding capacity helps only if it goes to the bottleneck.

Then whether one request is already slow on a quiet system, which would be a performance problem that capacity does not fix. Only then choose: scale up (simplest, if a bigger machine exists and the program can use it) or out (needs stateless servers and a load balancer, but survives a server failing).
@ choosing up or out
```

## Summary

- **Performance** is how well the system does with what it has. **Scalability** is how much more it can do when you add to it, while still meeting its requirements.
- **Scaling up** gives one machine more. It is simple, has a ceiling, and leaves one point of failure.
- **Scaling out** adds machines behind a **load balancer**. It can go much further and survive failures, but servers must be interchangeable.
- Below the limit, extra capacity does not make a request faster. It removes waiting.
- The **bottleneck** sets the capacity of the whole. Adding elsewhere changes nothing.
- **Amdahl's law**: with a serial fraction `s`, a job can never be sped up more than `1 / s` times.
- Size from numbers, write down your assumptions, and leave room for peaks and failures.

Several times in this chapter the argument for a second server was not load but failure. The next chapter, [Availability, Reliability and Fault Tolerance](https://sanoy24.github.io/system-design-academy-site/reliability-basics/index.md), measures that: how much a spare is really worth, and when it is worth nothing.

## Mastery checklist

```checklist
I can tell a performance problem from a capacity problem, and say how I would check which it is
I can explain scaling up and scaling out, with one limit of each
I can say why scaling out needs stateless servers
I can find the bottleneck in a system with shared parts, and predict what adding servers will do
I can work out a speedup with Amdahl's law and state its limit
I ran servers.py and explained why 16 servers were no better than 8
I can turn a number of users into requests per second and a number of servers, with my assumptions written down
```
