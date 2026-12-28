> [!KEY] The key idea
> Ask whether a request is computing or waiting. A server can hold thousands that wait, and only a few that compute.

A team runs a web service on a machine with 8 processors and plenty of memory. One afternoon it handles 4,000 people at once without any trouble. The next week a new feature goes live, and ten people using it at the same time make the whole site crawl.

Nothing is broken. It is the same machine, running correct code, and the number of users fell from thousands to ten. To explain that, you have to look inside the server and ask what it is doing while a request is "being handled". Very often the honest answer is: nothing at all.

Chapter 1.1 left you with a promise. In its example, the server spent 5 ms (milliseconds) doing its work between receiving a like and asking the database. This chapter shows what a machine can be doing in those 5 ms, and why that one detail decides whether one server copes with thousands of clients or struggles with ten.

## What you will learn

By the end you should be able to:

- Name the four resources a server has, and say what each is for.
- Explain the difference between a process and a thread, and what each one shares.
- Say what happens when a program waits, and why that matters more than how fast it computes.
- Choose between threads, processes and an event loop for a given kind of work.
- Use rough latency numbers to judge whether a design is plausible.
- Estimate how many requests a second one machine can handle, and say which resource runs out first.

You need [chapter 1.1](#/what-is-system-design): client, server, request, state, memory and disk. The programs are Python. You need no knowledge of operating systems.

## A desk, a cabinet and a phone

Picture a clerk who processes insurance claims.

- The clerk's **head and hands** do the actual work: reading, adding up, deciding.
- The **desk** holds the papers in use right now. Anything on it can be picked up at once, but it is small, and the cleaners empty it every night.
- The **archive in the basement** holds everything else. It is large and permanent, and fetching a folder means a long walk.
- The **telephone** is how the clerk asks other departments for things. After asking, there is often a long silence.

Those are a server's four resources: the **CPU** (the processor, which does the work), **memory** (the desk), **disk** (the archive) and the **network** (the telephone).

Now watch how the clerk spends a claim. Two minutes of real work, then twenty minutes on hold. A clerk who sits holding the receiver until someone answers gets very little done. A sensible clerk puts that claim to one side and starts another. Hiring more clerks also works, until the office runs out of desks.

The comparison stops being true in two places. A clerk decides for themselves when to switch tasks, but a computer usually interrupts a program without asking it. And a clerk who glances at a half-finished sheet can see that it is half finished. Two programs working on the same data at the same moment cannot, which leads to bugs that no office ever has.

## The machine

A **CPU core** is one unit that executes instructions, one stream of them at a time. A modern server processor contains many cores, from a handful to more than a hundred. (Some cores can run two streams side by side. The operating system then counts two "logical" processors, but the pair gets less done than two real cores.) Eight cores can do eight things at the same instant. Not nine.

Memory (RAM) holds the running programs and the data they are working on. It is measured in gigabytes and forgets everything when the power goes. Disk, today usually a solid-state drive (SSD) with no moving parts, is many times larger and keeps its contents.

Between your program and this hardware sits the **operating system** (Linux, Windows, macOS). It decides which program runs on which core, hands out memory, and performs reading, writing and networking on programs' behalf. Much of what follows is really about the operating system.

### Processes and threads

A **process** is a running program together with what the operating system has given it: its own private memory, its open files and its network connections. Start `server.py` twice and you have two processes. Each has its own `count`, which is why the two servers in chapter 1.1 disagreed. One process cannot read another's memory by accident, and if one crashes the other carries on.

A **thread** is one sequence of instructions being executed inside a process. Every process has at least one, and it can start more. Threads of the same process **share** its memory: they see the same variables. A thread is the thing that the operating system actually puts on a core.

```mermaid
flowchart TB
  subgraph P1["Process A"]
    M1["Shared memory:<br/>code and variables"]
    T1["Thread 1"] --> M1
    T2["Thread 2"] --> M1
  end
  subgraph P2["Process B"]
    M2["Its own memory"]
    T3["Thread 1"] --> M2
  end
```

1. Process A has two threads. Both arrows end in the same box: a variable changed by thread 1 is immediately the variable thread 2 sees.
2. Process B has one thread and its own memory. There is no arrow from it into Process A.
3. To pass information from B to A, the two processes must send it as a message, much as two computers would.

| | Processes | Threads in one process |
|---|---|---|
| Memory | Separate | Shared |
| Cost to create and keep | Higher | Lower |
| Sharing data | By sending messages or using a database | Direct, and therefore easy to get wrong |
| A crash | Affects that process | Takes the whole process with it |

"Easy to get wrong" deserves a sentence. `count += 1` is really three steps: read the number, add one, write it back. If two threads interleave those steps, both can read 41 and both write 42. You met the same lost like in chapter 1.1, between two servers and a database. Threads bring it inside one program. The usual guard is a **lock**: something only one thread can hold at a time, so the three steps happen without interruption from others that use the same lock.

### Sharing the cores

A busy machine has far more threads than cores. The operating system's **scheduler** handles this by letting a thread run for a short while, pausing it, and giving the core to another.

A **context switch** is that change: the operating system saves where one thread had got to and restores another, so that it can continue exactly where it stopped. It happens so often and so quickly that everything seems to run at once.

A switch is not free. The saving and restoring takes time, and the new thread often finds that the fast memory close to the core is full of the old thread's data. A few hundred threads are usually fine. Many thousands of busy ones can spend a noticeable share of the machine on switching instead of working.

A thread is always in one of three situations:

```mermaid
stateDiagram-v2
  direction LR
  Ready --> Running: picked
  Running --> Ready: time is up
  Running --> Waiting: needs data
  Waiting --> Ready: it has arrived
```

1. **Ready** threads could run and are queuing for a core.
2. The scheduler picks one, and it is now **running**.
3. If it runs too long, it is pushed back to ready so that others get a turn.
4. If it asks for something that will take a while, such as data from the network, it becomes **waiting** and gives up its core. A waiting thread uses no CPU at all.
5. When the data arrives it becomes ready again, and queues for a core.

The arrow into **waiting** is the most important one in this chapter.

## Fast things and slow things

The time one operation takes from start to finish is called its **latency**. (Chapter 1.4 studies it properly.) The units are small: a millisecond (ms) is a thousandth of a second, a microsecond (µs) a thousandth of that, and a nanosecond (ns) a thousandth again.

### Latency numbers

The table below is **a guide to orders of magnitude, not a measurement of your machine**. Most rows come from [Jeff Dean's 2009 keynote, "Designs, Lessons and Advice from Building Large Distributed Systems"](https://www.cs.cornell.edu/projects/ladis2009/talks/dean-keynote-ladis2009.pdf), slide "Numbers Everyone Should Know". That talk predates the spread of solid-state drives, so the SSD row is taken from the estimate for recent years in [Colin Scott's interactive latency chart](https://colin-scott.github.io/personal_website/research/interactive_latency.html), which is a model and not a benchmark. The last column stretches time so that 1 ns lasts 1 second.

| Operation | Rough latency | If 1 ns were 1 second |
|---|---|---|
| Read from the fastest cache inside the CPU (L1) | 0.5 ns | half a second |
| Read from main memory | 100 ns | under 2 minutes |
| Read a random small block from an SSD | 16 µs | about 4.4 hours |
| Round trip inside one data centre | 500 µs | about 6 days |
| Seek on a spinning disk | 10 ms | about 4 months |
| Round trip California to the Netherlands and back | 150 ms | almost 5 years |

Hardware has improved since these were written, some of it a great deal. The distances between the rows are what to remember:

- **Memory is around a hundred times faster than an SSD read,** and far more than that compared with a spinning disk.
- **Asking another machine costs more than asking your own disk,** if that disk is an SSD.
- **Distance dominates.** No faster processor shortens the trip across an ocean, because signals cannot travel faster than light.

You can see part of this on your own computer. This program saves 200 small records three ways. Save it as `saving.py`:

```python
import os
import time

RECORD = b"x" * 100
COUNT = 200

def timed(label, save):
    start = time.perf_counter()
    for _ in range(COUNT):
        save()
    each = (time.perf_counter() - start) / COUNT
    print(f"{label:26} {each * 1_000_000:9.1f} microseconds each")

memory = []
timed("keep in memory", lambda: memory.append(RECORD))

with open("records.bin", "wb", buffering=0) as file:
    timed("hand to operating system", lambda: file.write(RECORD))

    def write_and_sync():
        file.write(RECORD)
        os.fsync(file.fileno())  # wait until the disk has it

    timed("wait for the disk", write_and_sync)

os.remove("records.bin")
```

One run on a Windows 11 laptop with an SSD and Python 3.13 printed:

```text
keep in memory                   0.1 microseconds each
hand to operating system        36.4 microseconds each
wait for the disk              489.3 microseconds each
```

Your numbers will differ, perhaps by a lot, and they change from run to run. The order should not.

The middle line is the interesting one. A plain `write` does not put data on the disk. It copies it into memory that the operating system manages, called the **page cache**, and returns. The disk gets it later. `os.fsync` means "wait until it is really stored", and is what a database does at `commit`. If the power fails between a `write` and the disk catching up, the data is gone although your program was told the write succeeded. (On macOS, `fsync` can return while the data is still in the drive's own temporary memory, so very careful programs there ask for more.)

So durability has a price, and here it was thousands of times the cost of keeping a record in memory.

## Waiting

**I/O** is short for input and output: any transfer between the program and the world outside its own memory and CPU, such as reading a file, querying a database or receiving a request.

That gives two kinds of work:

- **CPU-bound** work is limited by how fast the processor computes. Resizing an image, compressing a file and calculating a password hash are examples. A faster or extra core helps.
- **I/O-bound** work is limited by waiting. Asking a database, calling another service and reading from a slow client are examples. A faster core barely helps, because the core is not what you are waiting for.

So, what happens during the server's 5 ms in chapter 1.1? The chapter did not say, and the number alone cannot tell you. It could be either of these:

| 5 ms of... | What the machine is doing | Core busy for |
|---|---|---|
| Computing | Decoding the request, checking the session, building the reply, step after step | 5 ms |
| Mostly waiting | 0.5 ms of computing, then 4.5 ms waiting for another service to confirm the user | 0.5 ms |

To the user both take 5 ms. To the server one is ten times more expensive than the other. A 3 GHz core ticks 3,000 million times a second, so a core that computes for the whole 5 ms spends about 15 million ticks on one like, which would be a lot of work for a counter. A real server this simple would be mostly waiting.

### Blocking and non-blocking

When a program asks for data that is not there yet, there are two ways the request for it can behave.

**Blocking I/O** means the call does not return until the data is there. The thread moves to the waiting state, and the next line of your code runs afterwards. It is simple to read and write. `file.write`, `urlopen` and `time.sleep` in ordinary Python all behave like this.

**Non-blocking I/O** means the call returns at once, either with whatever is ready or with "nothing yet". The thread stays free and can do something else, and the program must find out later when the data has arrived.

Blocking does not stop the machine. It stops *that thread*. So the question is how many threads you have.

### One thread per client

The simplest server design follows from blocking calls: give each client its own thread. While one waits, the scheduler runs another. Your code reads from top to bottom.

```mermaid
sequenceDiagram
  participant T1 as Thread 1
  participant T2 as Thread 2
  participant D as Database
  T1->>D: query for client 1
  Note over T1: waiting, uses no CPU
  T2->>D: query for client 2
  Note over T2: waiting, uses no CPU
  D-->>T1: result
  D-->>T2: result
```

1. Thread 1 sends its query and blocks.
2. The core is free, so Thread 2 runs and sends a query of its own.
3. Both now wait. The two waits **overlap**, which is the whole gain.
4. Each thread continues when its result arrives.

This works well for hundreds of clients. Its cost is that every client being served occupies a thread for the whole time, including all the waiting. Each thread needs memory, and many threads mean many context switches. A server with 10,000 slow phones connected would need 10,000 threads, nearly all doing nothing.

Around the year 2000, this was a well known wall. Dan Kegel's page [The C10K problem](http://www.kegel.com/c10k.html) set it out as a challenge: serve ten thousand clients at once on one machine.

### One thread, many clients: the event loop

Non-blocking I/O offers another design. An **event loop** is a single thread that repeats: ask the operating system which connections have something ready, run a small piece of code for each, and go back to asking. Nothing in that piece of code may wait. When it needs something slow, it starts the request, notes what to do when the answer comes, and hands control back to the loop.

```mermaid
flowchart TB
  A["Ask the operating system:<br/>what is ready?"] --> B["Run the code for<br/>one ready event"]
  B --> C["It starts slow work<br/>and returns at once"]
  C --> D{"More ready<br/>events?"}
  D -->|yes| B
  D -->|no| A
```

1. The loop asks what is ready. If nothing is, it sleeps here and uses no CPU.
2. It takes one event, for example "the database has answered for client 7", and runs the code waiting for it.
3. That code does a little work, starts its next slow operation without waiting, and returns.
4. The loop moves to the next ready event, and when there are none, asks again.

A waiting client now costs only some memory that records where it had got to. No thread sits idle on its behalf.

Python has an event loop in its standard library, `asyncio`. A function marked `async` can pause at `await`, which means "let the loop run other things until this is done". Save this as `one_thread.py`:

```python
import asyncio
import threading
import time

async def polite():
    await asyncio.sleep(0.1)     # "wake me later, run others"

async def rude():
    time.sleep(0.1)              # holds the only thread

async def serve(handler, clients):
    start = time.perf_counter()
    await asyncio.gather(*(handler() for _ in range(clients)))
    took = time.perf_counter() - start
    print(f"{handler.__name__:6} {clients:5} clients: {took:.2f} s")

async def main():
    print("threads in this program:", threading.active_count())
    await serve(polite, 10)
    await serve(polite, 5000)
    await serve(rude, 10)

asyncio.run(main())
```

Each "client" needs a 0.1 second wait. `gather` starts them all and waits for the last. On the same laptop:

```text
threads in this program: 1
polite    10 clients: 0.11 s
polite  5000 clients: 0.18 s
rude      10 clients: 1.01 s
```

Read the last two lines together. **One thread served five thousand waiting clients in less than a fifth of a second, then took over a second to serve ten.** The only change is one line. `time.sleep` is a blocking call, so the single thread sat in it, and the other nine clients queued behind it. Ten waits of 0.1 s happened one after another.

That is the first way to struggle with ten: a blocking call inside an event loop. Python's documentation warns about [exactly this](https://docs.python.org/3.13/library/asyncio-dev.html#running-blocking-code).

The server from chapter 1.1 struggles in the same way for a related reason. `HTTPServer` handles one request at a time on one thread. If each request waited 1 second on a database, the tenth client in line would get its answer after about 10 seconds, with the processor idle almost the whole time.

## When computing is the problem

Waiting can be overlapped. Computing cannot: it needs a core for as long as it takes. This program runs eight jobs that wait and eight jobs that calculate, using one thread, eight threads and eight processes. Save it as `jobs.py`:

```python
import time
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor

def wait_for_reply():
    time.sleep(0.2)                  # stands for waiting on a database

def calculate():
    total = 0
    for i in range(3_000_000):       # pure arithmetic, no waiting
        total += i * i
    return total

def timed(job, pool_type, workers):
    with pool_type(max_workers=workers) as pool:
        start = time.perf_counter()
        running = [pool.submit(job) for _ in range(8)]
        for item in running:
            item.result()            # wait until this job has finished
        return time.perf_counter() - start

if __name__ == "__main__":
    for job in (wait_for_reply, calculate):
        one = timed(job, ThreadPoolExecutor, 1)
        threads = timed(job, ThreadPoolExecutor, 8)
        processes = timed(job, ProcessPoolExecutor, 8)
        print(f"{job.__name__}: 1 thread {one:.2f} s, "
              f"8 threads {threads:.2f} s, 8 processes {processes:.2f} s")
```

A **pool** is a fixed set of workers that take jobs from a list. The `if __name__ == "__main__":` line is needed because on Windows and macOS each new process loads this file again, and must not start the whole test again. On a laptop with 14 logical processors and the standard build of Python 3.13:

```text
wait_for_reply: 1 thread 1.61 s, 8 threads 0.20 s, 8 processes 0.71 s
calculate: 1 thread 2.65 s, 8 threads 2.60 s, 8 processes 0.72 s
```

Timings differ between machines, and on a laptop even between runs, so compare figures from the same run.

Line by line:

- **Waiting, one thread:** eight waits in a row, about 8 × 0.2 = 1.6 s.
- **Waiting, eight threads:** the waits overlap, so the total is one wait, 0.2 s.
- **Waiting, eight processes:** also overlapped, but starting eight processes costs far more than starting threads. Here the start-up was longer than the work.
- **Calculating, eight threads:** no better than one thread, on a machine with cores to spare.
- **Calculating, eight processes:** about 3.6 times faster. Not 8 times, partly because of start-up cost and partly because the cores are not all equally fast.

Why did eight threads not help with calculating? The standard version of CPython (the usual Python program you download) has a **global interpreter lock**, or **GIL**: only one thread in a process can be executing Python code at any moment. A thread releases it while it waits for I/O or sleeps, which is why the waiting jobs did overlap. Python's [own documentation](https://docs.python.org/3.13/library/threading.html) advises processes for making better use of several cores, and threads for running many I/O-bound tasks at once.

Three cautions:

- The GIL is **not** a safety net for your data. A thread can be paused between reading `count` and writing it back, so you still need a lock.
- Since 3.13 there is an optional [free-threaded build](https://docs.python.org/3.13/glossary.html#term-global-interpreter-lock) without the GIL. These measurements did not use it.
- This limit belongs to CPython, not to threads. In Go or Java, for example, threads or their equivalents do run calculations on several cores at once.

### Which design for which work

| Design | Good for | Costs and dangers |
|---|---|---|
| One thread, blocking | Scripts, tools, tiny services | Each client waits for all those before it |
| A pool of threads, blocking | Most web applications with moderate traffic | Memory per thread; shared data needs locks; the pool size is a hard limit |
| Event loop, non-blocking | Very many connections that are mostly idle | One blocking call or long calculation stalls everyone; every library used must cooperate |
| Several processes | CPU-bound work, using all cores | More memory; no shared variables; start-up cost |

These combine. A common arrangement is one process per core, each running an event loop or a thread pool.

Note the first row is not a joke entry. A tool that serves three colleagues has no need of anything more, and every step down the table adds something that can go wrong.

## Worked example: how much can this machine take?

A server has 8 cores and 16 GB of memory. Each request needs 5 ms of computing and then waits 45 ms for a database, so it lasts 50 ms. Assume the database can keep up. What limits the server?

**The CPU.** Each core has 1,000 ms of time a second, and a request uses 5 ms of it: 200 requests a second per core, so **1,600 a second** for 8 cores. That is a ceiling. No design can exceed it without making each request cheaper or adding cores, and in practice you aim well below it.

**The threads.** At 1,600 requests a second, each staying 50 ms, how many are inside the server at once? 1,600 × 0.05 = **80**. (Chapter 1.4 gives this multiplication a name.) A blocking design needs at least 80 threads. With only 20, each thread can finish 1 ÷ 0.05 = 20 requests a second, so the pool manages **400 a second** and the processors are three quarters idle. That server is "slow" with a quiet CPU.

**The memory.** Suppose, as an assumption to be replaced by your own measurement, that each thread and the data for its request cost 2 MB. 80 threads use 160 MB. Easy. Now suppose the database slows down and each request waits 1 second instead of 45 ms. At the same arrival rate, about 1,600 requests are inside at once, needing 1,600 threads and about 3.2 GB. A slow dependency has turned into a memory problem.

**Now change the work.** Each request now computes for 2 seconds, for example to render a report. Eight cores can finish 8 ÷ 2 = **4 a second**. If ten people press the button together, eight reports start at once and the last two wait, finishing after about 4 seconds. If ten people arrive every second, the machine falls behind by six every second. That is the second way to struggle with ten, and an event loop would not help at all.

| Kind of request | Runs out first | What helps |
|---|---|---|
| Much computing | CPU | Do less work, add cores or machines, move it out of the request |
| Long waits, few clients | Nothing: it is just slow | Make the dependency faster, or wait for several things at once |
| Long waits, many clients | Threads or memory | A bigger pool, or an event loop |
| Large data per request | Memory | Stream it in pieces instead of loading it all |

So the two numbers to find out about any request are **how long it computes** and **how long it waits**.

## In real systems

**nginx**, a widely used web server, was built around event loops. Its engineers [describe the design](https://blog.nginx.org/blog/inside-nginx-how-we-designed-for-performance-scale) as usually one worker process per CPU core, each single-threaded and handling many connections without blocking. They contrast it with a thread or process per connection, where each one spends most of its time waiting for a client.

**Redis**, a database that keeps data in memory, serves requests almost entirely on a single thread. Its [documentation](https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/latency/) says what follows from that: requests are served one after another, so one slow command makes every other client wait. It uses a few background threads for some slow disk work. It is the same trade you saw in `rude`.

## Common mistakes

**"More threads will make it faster."** They help when threads are waiting. For CPU-bound work, more threads than cores only adds switching, and in standard CPython they cannot run Python code in parallel at all.

**Blocking inside an event loop.** An ordinary database library, a file read, or a heavy loop inside an `async` function freezes every client. The code looks fine and works in testing with one user.

**Reading low CPU use as spare capacity.** A server can be completely stuck while its processor is almost idle, because every thread is waiting. Look at threads, connections and queues too.

**Believing that `write` means saved.** Without `fsync`, or a database that does it for you, a power cut can lose data your program thought was safe.

**Treating latency tables as facts about your system.** They are for spotting a design that cannot possibly work. Measure before deciding anything closer than that.

## Exercises

### 1. Sort the work

Which of these are CPU-bound and which I/O-bound? (a) Fetching a user's profile from a database. (b) Converting a video to a smaller format. (c) Forwarding an uploaded file to a storage service. (d) Scrambling a password with a deliberately slow hashing function at login.

<details><summary>Solution</summary>

- **(a) I/O-bound.** The server sends a query and waits.
- **(b) CPU-bound.** Every frame has to be computed. It also reads and writes files, but the computing dominates.
- **(c) I/O-bound.** The bytes are only passed along, from one network connection to another.
- **(d) CPU-bound, on purpose.** Slow hashing makes guessing stolen passwords expensive. It also means that a flood of login attempts can use up your cores.

</details>

### 2. Predict the run

In `jobs.py`, change `range(8)` to `range(4)` and keep the pools at 8 workers. Predict roughly what the two "1 thread" and "8 threads" figures become, for waiting and for calculating. Then run it.

<details><summary>Solution</summary>

Waiting: one thread needs 4 × 0.2 = **0.8 s**, and eight threads still need about **0.2 s**, because all the waits overlap.

Calculating: both figures become about **half** of what they were, on standard CPython. There is half the work, and threads still take turns. On the laptop above, each job took about 2.6 ÷ 8 ≈ 0.33 s, so expect about 1.3 s for each. Timings on a laptop can swing widely from run to run, so run it a few times and compare figures from the same run.

The process figure does not halve in the same way. With 14 logical processors, four jobs and eight jobs both take roughly one job's time plus start-up.

</details>

### 3. Capacity of a small server

A machine has 4 cores. A request computes for 20 ms and waits 180 ms for another service. The server uses a pool of 30 blocking threads in a language that can use all cores. How many requests a second can it handle, and which limit applies? What pool size would let the CPU become the limit?

<details><summary>Solution</summary>

Each request lasts 200 ms, so one thread finishes 5 a second, and 30 threads finish **150 a second**.

The CPU allows 4 cores ÷ 0.020 s = **200 a second**. The smaller number wins, so the **thread pool** is the limit, with the CPU at 75%.

To reach 200 a second you need 200 × 0.2 = **40 threads**. A few more gives some room, but hundreds would add memory and switching and no throughput, because the CPU is now the limit.

</details>

### 4. Break and repair an event loop

In `one_thread.py`, `rude` uses `time.sleep`. Suppose you cannot replace the call, because it stands for a blocking library you must use. Change `rude` so that 10 clients take about 0.1 s. Look up `asyncio.to_thread`.

<details><summary>Solution</summary>

```python
async def rude():
    await asyncio.to_thread(time.sleep, 0.1)
```

`to_thread` runs the blocking call on a thread from a pool and lets the event loop wait for it without blocking. Ten clients then take about 0.1 s.

The pool has a limited number of threads (on recent Python, the number of processors plus 4, and at most 32). Run 100 clients and the time goes up again, because they queue for a thread. You have not removed the cost of blocking. You have moved it to a place with a limit, which is often acceptable and should always be a known limit.

</details>

### 5. Diagnose the ten users

A service answers thousands of requests a second using an event loop. A new "download my data as a spreadsheet" button builds the file inside the request, taking 3 seconds of computing. When a few people press it, *all* requests, including tiny ones, take many seconds. Explain why, and propose two different fixes with their costs.

<details><summary>Solution</summary>

The event loop has one thread. While it computes a spreadsheet it cannot look at any other connection, so every client waits behind it. Three presses in a row can stall everyone for 9 seconds.

**Fix 1: compute in other processes.** Hand the work to a process pool and let the loop wait for the result without blocking. Small requests stay fast. Costs: more memory, data must be copied to the other process, and a burst of presses still competes for the cores.

**Fix 2: move it out of the request.** Record "build this file", answer at once with "we are preparing it", and let separate worker machines or processes do it later. The web server is protected completely. Costs: more parts to run, the user must be told when the file is ready, and you must handle a job that fails half way. Part 6 covers this.

A thread alone is a poor fix in standard CPython: the computing thread and the loop's thread would take turns on the GIL, so everything else would still be slower.

</details>

## Check your understanding

```quiz
? What do two threads of the same process share that two separate processes do not?
- The same CPU core, so they always take strict turns on it :: The scheduler can put two threads of one process on different cores at the same moment.
+ The process's memory, so both see the same variables :: Yes. That makes sharing data easy, and also makes lost updates possible.
- The same place in the code, so they advance together :: Each thread has its own position in the code and moves independently.
- Nothing at all, since each thread is fully isolated :: Full isolation describes separate processes.
@ processes and threads

? A thread has asked the network for data that has not arrived yet, using a blocking call. What happens?
- The core spins, checking over and over until the data comes in :: A blocked thread is taken off the core, so it uses no CPU while it waits.
- The whole machine pauses until the data is delivered :: Only that thread stops. Other threads carry on.
+ That thread waits, and the core is given to another thread :: Right. The thread becomes ready again when the data arrives.
- The call returns an empty result, and the code continues :: Returning at once with nothing is how a non-blocking call behaves.
@ blocking and non-blocking I/O

? An event loop serves 5,000 idle connections well. One handler calls `time.sleep(2)`. What happens?
% Debugging
- Only the client whose handler made that call is delayed, for 2 seconds :: With one thread there is no other worker to serve the rest meanwhile.
+ Every client waits for 2 seconds, because the one thread is stuck :: Yes. Nothing else runs until the blocking call returns.
- The operating system moves the other clients to another core :: The scheduler moves threads, not the work queued inside one thread.
- The loop notices and switches to the next connection by itself :: An event loop only regains control when the running code hands it back.
! How many threads does the loop have to work with?
@ event loop

? Which change would most likely speed up a CPU-bound image resizer written in standard CPython on an 8-core machine?
- Using 80 threads in place of 8 threads :: The GIL lets only one thread run Python code at a time, so more threads add only switching.
- Rewriting it with `asyncio` and `await` :: An event loop overlaps waiting. It does nothing for computing on one thread.
- Buying a disk with much lower latency :: The work is limited by computation, not by reading or writing.
+ Running the work in several processes :: Right. Each process has its own interpreter and can use its own core.
@ CPU-bound and I/O-bound work

? According to the rough latency numbers, which is the slowest?
- A thousand reads from main memory, one after another :: About 1,000 × 100 ns = 0.1 ms.
- Three random reads from an SSD, one after another :: About 3 × 16 µs, roughly 0.05 ms.
- One round trip between machines in one data centre :: About 0.5 ms.
+ One seek on a spinning disk to a new place :: Yes. About 10 ms, larger than the other three put together.
! Turn each into milliseconds before comparing.
@ latency numbers

? A program calls `file.write` and it returns successfully. The power fails a moment later. Is the data safe?
% Scenario
- Yes, a successful write means the data is on the disk :: The call only promises that the operating system has accepted the data.
+ Not necessarily, it may only be in the system's memory :: Right. Forcing it to disk needs a sync such as `os.fsync`.
- No, a write never reaches the disk until the file is deleted :: Data normally reaches the disk on its own after a short while.
- Yes, provided the file was small enough to fit in one block :: Size does not change where the data is at the moment of the failure.
@ memory and disk

? A service's CPU is at 5%, yet new requests wait a long time. It uses a pool of 10 blocking threads, and each request queries a slow reporting database. What is the best first reading?
% Architecture analysis
- The processor is too slow and should be upgraded :: At 5% the processor is nearly idle.
- The server has too many threads and switches constantly :: Ten threads that are mostly waiting cause very little switching.
+ All ten threads are waiting on the database, so requests queue :: Yes. Capacity is limited by the pool and the time each request holds a thread.
- The server has run out of disk space for the log files it keeps writing :: Nothing described points to the disk, and the symptom is explained by the waiting.
! What is each of the ten threads doing right now?
@ capacity

? Each request computes for 10 ms and waits 90 ms. On 2 cores, what is the most requests a second the CPU allows?
- 20, from 2 cores divided by 100 ms :: Waiting does not use a core, so the whole 100 ms should not be counted.
- 22, from 2 cores divided by 90 ms :: This counts the waiting and leaves out the computing.
- 100, from 1 core divided by 10 ms :: There are two cores, and both can compute at once.
+ 200, from 2 cores over 10 ms :: Right. Only computing occupies a core. You still need enough threads or an event loop.
! Which part of the 100 ms keeps a core busy?
@ capacity

? A chat service keeps 50,000 phones connected. Each sends a short message now and then, and handling one takes very little computing. A colleague proposes one thread per connection. Say what you would propose instead, why, and what new risk it brings.
% Design challenge
! What are those threads doing most of the time?
= The connections are **almost always idle**, so one thread each means 50,000 threads that mostly wait, each costing memory and adding scheduling work. An **event loop with non-blocking I/O** (typically one process per core) keeps only a small record per connection.

The new risk: **one blocking call or long calculation stalls every client on that loop**. So all I/O libraries must be non-blocking, and heavy work must go to other processes or a job queue.

A good answer also says that the assumption to check is memory and message rate per connection, by measuring.
@ event loop
```

## Summary

- A server has four resources: **CPU**, **memory**, **disk** and **network**. A request can be limited by any of them.
- A **process** has its own memory. **Threads** inside it share that memory and are what the scheduler puts on **CPU cores**, switching between them with **context switches**.
- Memory is far faster than disk, and both are far faster than a long network trip. Data is only safe once it is truly on disk.
- **CPU-bound** work needs cores. **I/O-bound** work needs a way to wait cheaply: many threads with **blocking I/O**, or one **event loop** with **non-blocking I/O**.
- In the 5 ms of chapter 1.1 a server may be computing or waiting, and the two differ enormously in cost. One server handles thousands when they are mostly waiting and the waiting is cheap. It struggles with ten when each one needs long computing, or when something blocks the only thread.

Next, chapter 1.3 steps back from the machine to ask what it is supposed to achieve, and how to write that down so it can be checked.

## Mastery checklist

```checklist
I can draw two processes and their threads, and say which of them share memory
I can describe the three states of a thread and what moves it between them
I can put memory, SSD, data centre round trip and intercontinental round trip in order, with rough sizes
I can decide whether a task is CPU-bound or I/O-bound and say what would speed it up
I can explain an event loop, and why one blocking call harms every client
I ran jobs.py and one_thread.py and can explain each line of their output
I can estimate requests per second from computing time, waiting time, cores and threads
I can give two different reasons why a server might struggle with only ten clients
```
