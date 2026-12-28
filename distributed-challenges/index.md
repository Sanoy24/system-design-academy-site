# What Makes a System Distributed?

> What makes a system distributed, why partial failure changes everything, and why no timeout can tell a slow machine from a dead one.

Source: https://sanoy24.github.io/system-design-academy-site/distributed-challenges/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> From outside, a slow machine and a dead one look the same. Every design in this part has to live with that doubt.

On an October evening in 2018, a technician replaced some failing optical equipment at GitHub. For 43 seconds, one data center could not reach the rest of the network. Then the link came back.

No machine had crashed. No disk was lost. Yet the site ran in a degraded state for [24 hours and 11 minutes](https://github.blog/news-insights/company-news/oct21-post-incident-analysis/). During those 43 seconds, machines on one side had decided that the machines on the other side were gone, and had chosen new primary databases. Both sides now held writes that the other did not have, and putting them back together took a day.

The caching part ended with a question: what happens when every copy matters, and the machines must agree? This part of the course answers it. The first step is to understand why 43 seconds of silence can do so much damage.

## What you will learn

By the end of this chapter you should be able to:

- Say what makes a system distributed, and which three properties cause the trouble.
- Explain partial failure, and why it has no equivalent inside one program.
- Describe complete, partial and one-way network partitions, and what each node believes during one.
- Explain why no timeout can tell a slow machine from a dead one, and choose a timeout with that in mind.
- State the assumptions behind an algorithm: its timing model, its fault model, and its links.
- Sort a guarantee into safety or liveness, and say which one may depend on a clock.

You need [trade-offs](https://sanoy24.github.io/system-design-academy-site/trade-offs/index.md), [connections and timeouts](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md) and [replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md). This chapter names the problems and gives you words to describe them exactly. The chapters after it solve what can be solved.

## A party planned by text message

Five friends plan a surprise party, using only text messages. Ada asks Ben to book the room. An hour later there is still no answer.

Perhaps Ben's battery is empty. Perhaps he never got the message. Perhaps he booked the room and his answer was lost. Perhaps he is asleep and will book it at midnight. Ada cannot tell. If she books a room herself, there may be two rooms. If she waits, there may be none.

She writes to Carla: "Is Ben there?" Carla says "Yes, I talked to him a minute ago." Now Ada knows that Ben was awake a minute ago, and still nothing about her own message.

Everything in this chapter is in that story: messages that may be lost, people who fail on their own, and no view from above that shows the truth. The comparison is weak in one way. The friends can meet at a café and settle it. Machines have no other room to go to. Messages are all they will ever have.

## What makes a system distributed

A **distributed system** is a group of independent machines that work together by sending messages, so that they provide one service. A single machine taking part is a **node**. More exactly, a node is one running process, because two processes on one computer can also fail separately.

You have already built several. A server and its database are one. So are a primary and its replicas, a cache in front of a database, and a browser with a server behind it.

Leslie Lamport, whose work you will meet twice more in this part, put it as a joke in [an email in 1987](https://lamport.azurewebsites.net/pubs/distributed-system.txt): a distributed system is one in which the failure of a computer you didn't even know existed can render your own computer unusable.

Three properties make such a system different from one program with many threads.

**1. Nothing is shared.** Two threads in one process can look at the same variable. Two nodes cannot. The only way for A to learn anything about B is a message. When it arrives, it describes B as it was when the message was sent. A node never knows the present state of another, only its past.

**2. Nodes and links fail one at a time.** When a computer loses power, all the threads of a program on it stop together. Nobody is left to be confused. In a distributed system one part stops, and the others go on running, with work half done that involved it.

**3. There is no common clock.** Every machine has its own, and they disagree. "Which of these two writes came first?" may have no answer that all nodes can work out. That problem needs [a chapter of its own](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md).

### Why accept this

Each of the three makes programming harder, so there must be a reason. There are three good ones:

- **To survive failure.** One machine will stop one day. Only a second one can carry on.
- **To hold more, or do more, than one machine can.** That was the reason for [sharding](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md).
- **To be close to users.** Light in glass needs tens of milliseconds to cross an ocean, so somebody has to be served from far away unless there are copies nearby.

If none of these applies, one machine is the better design.

## Partial failure

Look at one line of a program: `balance = accounts.get(7)`. Inside a process it either returns a value or the whole process has a problem. Now let `accounts` live on another machine. The same line becomes a request and a reply, and these can fail separately:

```mermaid
sequenceDiagram
  participant A as Node A
  participant N as Network
  participant B as Node B
  A->>N: 1. request
  N->>B: 2. deliver
  Note over B: 3. do the work
  B->>N: 4. reply
  N->>A: 5. deliver
```

1. A may fail to send, or stop just after sending.
2. The network may lose, delay, or in some cases duplicate the request.
3. B may be down, busy or frozen, or may stop **halfway through the work**.
4. B may finish and stop before it replies.
5. The reply may be lost. Or A itself may have given up or restarted.

An engineer at Amazon counts [eight separate points of failure](https://aws.amazon.com/builders-library/challenges-with-distributed-systems/) in one such exchange, and concludes that the result of any network operation can be *unknown*: it may have succeeded, failed, or been received and not processed. You met this as [a timeout is not an answer](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#a-timeout-is-not-an-answer).

**Partial failure** means that some parts of a system have failed while others work, and the working parts do not know exactly which. The second half of that sentence is what makes it hard. A failure that everyone can see is a repair job. A failure that looks different from each node is a disagreement.

### At scale, something is always broken

Suppose a machine fails about once in three years. With one machine, you can treat a failure as a special event. With 1,000 machines, it is 1,000 ÷ (3 × 365), or about **0.9 failures every day**. The software must treat "some node is down" as the ordinary state, not as an exception.

### Can they at least agree that a message arrived?

It seems that enough confirmations should solve the problem. Two nodes, A and B, must act together or not at all, and the link between them may lose any message.

- A sends "act at noon". A cannot act yet: the message may be lost.
- B confirms. B cannot act yet: if the confirmation is lost, A will not act.
- A confirms the confirmation. Now A is in the position B was in a moment ago.

Suppose some fixed exchange did work, and take the shortest one. Its last message may be lost, and both must still act correctly without it. Then the last message was not needed, and a shorter exchange works too. That contradicts "the shortest one". So **no number of messages is enough**. This is known as the **two generals problem**.

Read the conclusion carefully. It does not say that agreement is impossible in practice. It says that over a link that can lose any message, two nodes cannot both be *certain, and act by a fixed time*. Real systems give up part of that. They retry until an answer comes, however long it takes, or they let one node decide and the others follow later. Which part you give up is a design decision, and it returns in every chapter from here.

## Network partitions

A **network partition** is a failure in which some nodes cannot exchange messages, although the nodes themselves are running. (It has nothing to do with the partitions of a table in [Part 3](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md).)

People picture a cable cut that leaves two halves. Researchers who studied [136 failures in 25 distributed systems](https://www.usenix.org/system/files/osdi18-alquraan.pdf) describe three kinds:

- **Complete**: two groups, and no message crosses between them.
- **Partial**: two groups cannot reach each other, but a third group reaches both.
- **One-way** (they call it *simplex*): messages pass in one direction only.

A partial partition looks like this:

```mermaid
flowchart TB
  C["Node C<br/>hears A and B"]
  A["Node A<br/>hears C, suspects B"]
  B["Node B<br/>hears C, suspects A"]
  A <--> C
  B <--> C
  A x--x|broken| B
```

1. The link between A and B is broken. Both still talk to C.
2. A is convinced that B is gone. B is convinced that A is gone. C knows that both are alive.
3. All three are right about the messages they received. There is no single correct answer to "who is down?", because nobody is.

If the rule is "when the other database is gone, take over", then A and B both take over, and you have [split brain](https://sanoy24.github.io/system-design-academy-site/replication/index.md#split-brain) with no crash at all. In the study above, 29% of the failures involved a partial partition.

The one-way kind is rarer and can be worse. The same paper describes a primary server that lost all **incoming** packets while its outgoing heartbeats still reached the failover server. (A [heartbeat](https://sanoy24.github.io/system-design-academy-site/tcp-udp/index.md) is a small message sent regularly to say "I am here".) The primary could serve nobody. The failover server heard it every second and saw no reason to act. The system hung.

### What each node sees

Save this as `views.py`. It takes a set of broken directions and prints what each of five nodes can hear:

```python
NODES = "ABCDE"

def cut(group, other):
    """Every link between two groups, broken in both directions."""
    pairs = [(a, b) for a in group for b in other]
    return set(pairs) | {(b, a) for a, b in pairs}

def show(title, broken):
    print(title)
    for me in NODES:
        silent = [n for n in NODES if n != me and (n, me) in broken]
        heard = [n for n in NODES if n not in silent]
        most = len(heard) > len(NODES) / 2
        print(f"  {me} hears {''.join(heard):<6}"
              f"suspects {''.join(silent) or '-':<5}"
              f"{'majority' if most else 'minority'}")

# A pair (x, y) in the set means: messages from x to y are lost.
show("complete: AB | CDE", cut("AB", "CDE"))
show("partial: only A and B lose each other", cut("A", "B"))
show("one way: nothing A sends arrives",
     {("A", n) for n in "BCDE"})
```

```text
complete: AB | CDE
  A hears AB    suspects CDE  minority
  B hears AB    suspects CDE  minority
  C hears CDE   suspects AB   majority
  D hears CDE   suspects AB   majority
  E hears CDE   suspects AB   majority
partial: only A and B lose each other
  A hears ACDE  suspects B    majority
  B hears BCDE  suspects A    majority
  C hears ABCDE suspects -    majority
  D hears ABCDE suspects -    majority
  E hears ABCDE suspects -    majority
one way: nothing A sends arrives
  A hears ABCDE suspects -    majority
  B hears BCDE  suspects A    majority
  C hears BCDE  suspects A    majority
  D hears BCDE  suspects A    majority
  E hears BCDE  suspects A    majority
```

- In the **complete** case the two sides hold opposite views, but one rule breaks the tie: only a side that hears more than half of all nodes may act. A and B hear two of five and must stop. This works because two groups cannot *both* contain more than half.
- In the **partial** case that rule alone does not help. **Every** node hears a majority, including A and B, which suspect each other. A node also needs the majority to *agree with it*, which means asking for their votes. That is how [consensus](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md) works.
- In the **one-way** case A sees a healthy cluster. The other four see A as dead. A will never find out by listening. It can only notice that nobody answers its requests.

So a heartbeat proves only this: a short time ago, one node could send to another. It does not prove that the sender can receive, that it can reach its disk, or that it does any useful work.

### How often does it happen?

It depends on your network, so distrust any single number. Kyle Kingsbury and Peter Bailis collected [public reports](https://aphyr.com/posts/288-the-network-is-reliable). In one study of several Microsoft data centers, an average of 40.8 links failed per day, and the typical repair took about five minutes. An HP study of managed company networks found a median duration of 2 hours and 45 minutes for the most serious network incidents.

A partition also does not need broken equipment. A wrong firewall rule, a full connection table or an expired certificate gives the same result: two healthy machines that cannot talk.

## Build it: slow or dead?

Here is the fact that much of this part rests on. **From the outside, a node that is slow and a node that is dead look the same**, for as long as the slowness lasts.

Try it. Start a Redis server for this experiment:

```bash
docker run -d --name sda-pause -p 127.0.0.1:47391:6379 redis:8
```

This client sends one command and waits at most five seconds for the reply. Save it as `ask.py`:

```python
import socket
import sys
import time

command = sys.argv[1]
start = time.perf_counter()
try:
    address = ("127.0.0.1", 47391)
    with socket.create_connection(address, timeout=5) as conn:
        conn.sendall(command.encode() + b"\r\n")
        reply = conn.recv(100).decode().strip()
        print("reply:", reply or "none, connection closed")
except OSError as error:
    print("no reply:", type(error).__name__)
print(f"after {time.perf_counter() - start:.1f} s")
```

Send a command, then freeze the server and send another. `docker pause` stops all processes in a container without ending them. They do not notice.

```bash
python ask.py "INCR likes"
docker pause sda-pause
python ask.py "INCR likes"
```

```text
reply: :1
after 0.0 s
no reply: TimeoutError
after 5.0 s
```

(The colon is how Redis marks a number.) Is the server dead? Your program now has to decide. Suppose it reports "the like was not saved". Now wake the server:

```bash
docker unpause sda-pause
docker exec sda-pause redis-cli GET likes
```

```text
2
```

The second `INCR` was carried out after the client had given up. The bytes had been waiting in the server's socket buffer. The server was not dead, the work was not lost, and the report was wrong.

Now stop the server properly and ask once more:

```bash
docker stop sda-pause
python ask.py "INCR likes"
docker rm -f sda-pause
```

```text
no reply: ConnectionRefusedError
after 2.1 s
```

This time there is an answer: nothing is listening. (How long the refusal takes depends on the operating system.) A process that crashes on a **running** machine is the kind case, because the operating system is still there to say so. A machine that loses power, or a cable that is unplugged, says nothing. Then you are back to a timeout.

### Why nodes go silent without dying

- **Garbage collection.** Languages such as Java and Go find and free unused memory for you. Some collectors stop the whole program for part of that work, usually for milliseconds, and in bad cases for much longer.
- **A frozen virtual machine.** The host may suspend it, for example while moving it to other hardware.
- **Waiting.** The process may be stuck on a slow disk, or on memory that was moved to disk.
- **Overload.** The heartbeat reply waits in the same queue as everything else.

The frozen node does not know that time has passed. It wakes up in the middle of a line of code and continues, holding decisions that were correct before the pause. If it was the primary, it still believes so. This is why [replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md#split-brain) told you that "the old primary should notice and stop" is not a safe rule.

## Failure detectors

A **failure detector** is the part of a node that keeps a list of other nodes it *suspects* to have failed. Usually it listens for heartbeats and suspects a node after a period of silence. It is only a local opinion, it can be wrong, and it can be taken back.

Chandra and Toueg, who [introduced the idea](https://www.cs.utexas.edu/~lorenzo/corsi/cs380d/papers/p225-chandra.pdf), judge a detector by two properties:

- **Completeness**: a node that has crashed is eventually suspected.
- **Accuracy**: a node that is alive is not suspected.

Either one is easy alone. Suspect everybody and you are complete. Suspect nobody and you are accurate. The timeout moves you between the two.

### Measure the trade

This simulation runs for one week. A healthy node sends a heartbeat every second. One in 1,000 is lost. About every ten minutes the node freezes, usually for under a second and sometimes for much longer. Those numbers are invented, and they describe a rather unhealthy node. Save it as `detector.py`:

```python
import random

BEAT = 1.0                      # seconds between heartbeats
WEEK = 7 * 24 * 3600

def arrivals(seed):
    """When each heartbeat of a healthy node reaches the watcher."""
    rng = random.Random(seed)
    now, times = 0.0, []
    while now < WEEK:
        if rng.random() < 1 / 600:      # about every ten minutes
            now += 0.5 * rng.paretovariate(1.5)     # a freeze
        if rng.random() > 0.001:        # one beat in 1,000 is lost
            times.append(now + rng.expovariate(1 / 0.005))
        now += BEAT
    return times

def fixed(times, timeout):
    """Count the times a living node was declared dead."""
    return sum(b - a > timeout for a, b in zip(times, times[1:]))

def doubling(times, timeout):
    """After each mistake, wait twice as long from then on."""
    mistakes = []
    for a, b in zip(times, times[1:]):
        if b - a > timeout:
            mistakes.append(b / 3600)
            timeout *= 2
    return mistakes, timeout

times = arrivals(seed=1)
gaps = [b - a for a, b in zip(times, times[1:])]
longest = max(gaps)
print(f"{len(times)} heartbeats, longest silence {longest:.0f} s")
print("timeout   wrong per week   crash noticed after")
for timeout in (1.5, 3, 5, 10, 30, 60):
    wrong = fixed(times, timeout)
    print(f"{timeout:>5} s {wrong:>12} {timeout - BEAT:>13.1f}"
          f" to {timeout:.1f} s")
mistakes, final = doubling(times, 1.5)
print(f"doubling from 1.5 s: {len(mistakes)} mistakes, at hours",
      ", ".join(f"{hour:.0f}" for hour in mistakes))
print(f"timeout at the end: {final:.0f} s")
```

```text
602332 heartbeats, longest silence 540 s
timeout   wrong per week   crash noticed after
  1.5 s         1561           0.5 to 1.5 s
    3 s          116           2.0 to 3.0 s
    5 s           38           4.0 to 5.0 s
   10 s           12           9.0 to 10.0 s
   30 s            3          29.0 to 30.0 s
   60 s            2          59.0 to 60.0 s
doubling from 1.5 s: 6 mistakes, at hours 0, 1, 11, 12, 94, 138
timeout at the end: 96 s
```

How to read it:

- The node never died, so **every** suspicion is a mistake.
- At 1.5 seconds, one lost heartbeat is enough for an accusation: 1,561 false alarms in a week. At 3 seconds, a single loss is forgiven and only freezes remain.
- From 3 to 10 seconds, each step removes many mistakes. After that the progress slows, because the remaining pauses are very long. No setting in the table reaches zero.
- The right column is the price. With a 30-second timeout, a real crash goes unnoticed for 29 to 30 seconds. (The silence is counted from the last heartbeat, which left up to one second before the crash.)

The last lines use a different idea, described in the same paper: when a suspicion proves wrong, **increase the timeout**. After six mistakes it had learned to wait 96 seconds. If delays have some upper limit, even an unknown one, this method makes a limited number of mistakes and then no more. If they have no limit, it can go on being wrong for ever.

### Better, but never perfect

- **Use the history.** Instead of a yes or no after a fixed time, a detector can compare the present silence with the usual gaps, and report a level of suspicion that grows. Cassandra uses [a variant of this](https://cassandra.apache.org/doc/latest/cassandra/architecture/dynamo.html), called a **phi accrual failure detector**.
- **Ask others.** If I cannot reach B, maybe my own link is broken. Redis Sentinel separates the two cases: a server is [*subjectively down*](https://redis.io/docs/latest/operate/oss_and_stack/management/sentinel/) when one watcher gets no valid reply, and *objectively down* when enough watchers report the same.
- **Ask for real work.** A check that reads and writes something small finds nodes that are alive and useless.

None of these removes the uncertainty. So good designs change the question. Not "how do I find out if B is dead?" but "**how do I stay correct if I am wrong about B?**"

## System models: say what you assume

Is it possible for machines to agree on something, in spite of failures? The honest answer is "under which assumptions?". A **system model** is a list of those assumptions. An algorithm is proved correct *in a model*. If your machines behave worse than the model, the proof no longer protects you.

A model answers three questions.

### 1. What about time?

| Model | Assumes | Consequence |
|---|---|---|
| **Synchronous** | Known upper limits on message delay and processing time | A timeout is proof of a crash |
| **Asynchronous** | No limits at all; every message to a live node arrives some day | A timeout proves nothing, and there are no clocks to rely on |
| **Partially synchronous** | Limits exist, but you do not know them, or they hold only from some unknown moment on | A timeout is a guess that becomes reliable in calm periods |

Ordinary networks and servers are not synchronous. A packet can wait in a queue, and a process can be frozen.

The asynchronous model is the most careful. What is proved there holds everywhere. But it is so careful that some useful things are *provably impossible* in it, as you will see with [consensus](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md).

The partially synchronous model, [defined in 1988 by Dwork, Lynch and Stockmeyer](https://groups.csail.mit.edu/tds/papers/Lynch/jacm88.pdf), describes real life best: usually quick, sometimes terrible, and later quick again. Most practical agreement algorithms are [designed for it](https://groups.csail.mit.edu/tds/papers/Gilbert/Brewer2.pdf).

One warning about names. "Synchronous" here is about *known time limits*. In [synchronous replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md#synchronous-or-asynchronous) it only means that the primary waits for a reply. That kind of replication runs on networks that are not synchronous at all.

### 2. How do nodes fail?

From mild to nasty:

- **Crash-stop** (also called *fail-stop*). A node works correctly until it stops, and never returns.
- **Crash-recovery.** A node may stop and come back later. What was on disk is still there; what was only in memory is gone. This is how a real server behaves after a restart. A node that forgets something it promised is dangerous, so such algorithms write their promises to disk *before* they answer.
- **Omission.** A node runs, but some of its messages are not sent or not received. Full buffers and broken links look like this.
- **Byzantine.** A node may do anything: send wrong data, tell A one thing and B another, or be controlled by an attacker.

The nasty kinds need more nodes. In the partially synchronous model, [the same 1988 paper](https://groups.csail.mit.edu/tds/papers/Lynch/jacm88.pdf) shows that agreement in spite of *t* faulty nodes needs at least **2t + 1** nodes if they crash, and **3t + 1** if they are Byzantine.

Here is the idea. A node can never wait for all *n* answers, because *t* may never come. So it must decide after *n − t*.

- With **crashes**, any two such groups must share a node, or two groups could decide different things without knowing of each other. Two groups of *n − t* must share one when 2(n − t) is greater than *n*, which means *n* is greater than 2t. For t = 1, that is three nodes.
- With **liars**, sharing one node is not enough, because that node may be a liar who told each group something else. The groups must share more than *t* nodes, so that at least one of them is honest. That gives *n* greater than 3t. For t = 1, four nodes.

Inside one company, most systems assume crash-recovery and lost messages, and not Byzantine nodes. That is a choice, not a law of nature. Faulty memory or a software bug can make an honest server send nonsense, so checksums are used to turn wrong data into *missing* data, which is a milder fault. When the nodes belong to people who do not trust each other, as in a public blockchain, Byzantine faults have to be in the model.

### 3. What do the links do?

A link may lose, delay, duplicate or reorder messages. If you resend until you get a confirmation, and the link does not lose everything for ever, you can build a link that delivers *eventually*. [TCP](https://sanoy24.github.io/system-design-academy-site/tcp-udp/index.md) does this **inside one connection**. When the connection breaks, you are back to not knowing. And two messages sent on two connections can arrive in either order.

A partition, in this language, is a long period in which some links lose everything.

## Safety and liveness

How do you say precisely what an algorithm promises? Every promise is one of two kinds, or a mix of them.

- **Safety**: something bad never happens. "There are never two primaries." "A confirmed payment is never lost."
- **Liveness**: something good eventually happens. "Some node becomes primary in the end." "Every request gets an answer."

A test to tell them apart: could you catch the violation at one moment in time? If you see two primaries at 10:42, safety is broken, and nothing later can repair that. If there is no primary at 10:42, liveness is not broken, because one may still appear at 10:43.

You can always keep one by giving up the other. A database that is switched off never returns a wrong answer: perfect safety, no liveness. A database that answers every question with 0 has the opposite problem. The engineering is in having both, and in saying what is lost, and when.

This gives a rule that you will use for the rest of the course:

> **Use time for liveness, never for safety.** A timeout may decide *when to try* something. It must not be the reason why something is *correct*.

Compare two failover rules:

- "If the primary is silent for 10 seconds, it is dead, so the replica takes over." Correctness depends on the timeout being right. One 15-second freeze gives two primaries.
- "If the primary is silent for 10 seconds, the replica *asks a majority* for permission. The majority from then on refuses the old primary." The timeout only starts the process. If it was wrong, you lose some seconds of work, and there is still at most one primary whose writes are accepted.

The first is safe only in a synchronous model. The second is safe in any timing model, and needs calm periods only to make progress.

## Worked example: choosing a failover timeout

A team runs a primary database with a replica on nodes like the one in `detector.py`. A failover costs 30 seconds during which writes fail, whether it was needed or not. The primary really crashes about twice a year. Which timeout should they use?

**Cost of real crashes.** Each costs the timeout plus the 30 seconds. With 10 seconds: 2 × (10 + 30) = 80 seconds a year.

**Cost of false alarms.** The table says 12 a week at 10 seconds. That is 12 × 52 × 30 = 18,720 seconds a year, or 5.2 hours.

| Timeout | Real crashes, per year | False alarms, per year | Total |
|---|---|---|---|
| 5 s | 70 s | 59,280 s | 16.5 hours |
| 10 s | 80 s | 18,720 s | 5.2 hours |
| 30 s | 120 s | 4,680 s | 1.3 hours |
| 60 s | 180 s | 3,120 s | 55 minutes |

(These are example numbers from a simulated week, so treat the pattern as the result, not the digits.)

**What it shows.** False alarms dominate at every setting. A "faster" failover would make the service *less* available. Even at 60 seconds, most of the lost time comes from failing over away from a healthy node.

**So the timeout is not the thing to improve.** The node freezes 1,000 times a week. Find out why, and fix that first. If the pauses rarely passed 2 seconds, a 5-second timeout would be fine.

**And what the table does not show:** each false alarm is also a chance of split brain. If the failover is not protected by [fencing](https://sanoy24.github.io/system-design-academy-site/replication/index.md#split-brain), the cost of a mistake is not 30 seconds. It is lost data.

## Trade-offs

| Decision | One way | The other way |
|---|---|---|
| Failure timeout | Short: crashes are noticed fast, healthy nodes are accused | Long: few false alarms, longer outages after a real crash |
| Timing model | Asynchronous: holds on any network, some problems are unsolvable | Synchronous: simpler and stronger, wrong on ordinary networks |
| Fault model | Crash-recovery: fewer nodes, simple; a lying node breaks it | Byzantine: survives liars; more nodes and messages |
| Who decides that a node is down | One watcher: quick; confuses its own broken link with a dead node | Several watchers: better evidence; slower, and they may not reach each other |
| Reaction to a suspicion | Automatic: works at 3 a.m., and can also do damage at 3 a.m. | A human confirms: slower, avoids some disasters |

The first trade-off is whether you need more than one node. Every problem in this chapter appears with the second machine.

## In real systems

**GitHub, 2018.** During the 43 seconds, the tool that manages the MySQL primaries did what it was designed to do. Its nodes on the majority side agreed, through consensus, to move the primaries to the other coast. But the old primaries held a few seconds of writes that had not been replicated, and the applications could not work well with a primary across the country. The team chose to repair the data completely before restoring speed. Among the changes they announced was [preventing the promotion of primaries across regions](https://github.blog/news-insights/company-news/oct21-post-incident-analysis/). The agreement protocol worked. What it had been told to do was the mistake.

**Cloudflare, 2020.** A network switch failed only partly, [for six minutes](https://blog.cloudflare.com/a-byzantine-failure-in-the-real-world/). In a three-node etcd cluster, which many systems use to store cluster decisions, node 1 could not reach the leader, node 3, while node 2 could reach both. This is the partial partition drawn above. Node 1 kept starting elections, and the cluster could not accept writes. Two databases then promoted new primaries although the old ones were healthy, and the effects lasted for more than six hours. The article is titled "A Byzantine failure in the real world". A postscript adds that, as others pointed out, *omission fault* is the better name: messages were lost, and no node lied. The word matters, because omission faults can be handled without the expensive Byzantine algorithms.

**Kubernetes** does not treat silence as death. If a node stops reporting for [50 seconds by default](https://kubernetes.io/docs/reference/command-line-tools-reference/kube-controller-manager/), it is marked as `Unknown`, which is an honest word. Only after [a further five minutes](https://kubernetes.io/docs/concepts/architecture/nodes/) does the system begin to move its work elsewhere.

**etcd** makes the opposite choice for its leader: a heartbeat every [100 ms and an election timeout of 1,000 ms](https://etcd.io/docs/v3.7/tuning/) by default. It can afford to be quick because a wrong suspicion costs it only a short election. Its correctness does not depend on the timeout. The same page advises at least ten times the round-trip time, so these defaults are too short for a cluster spread over continents.

## Common mistakes

**Believing the network is reliable.** This is the first of the [eight fallacies of distributed computing](https://nighthacks.com/jag/res/Fallacies.html), a list by Peter Deutsch of assumptions that everyone makes at first.

**Reading a timeout as a death certificate.** It says that *you* did not hear anything. Your own link may be the broken one, or your own process may have been frozen.

**Testing only with clean crashes.** Killing a process is the easiest failure to handle. Also pause it, cut one link and not the other, and drop messages in one direction.

**Thinking that partitions happen only between data centers.** One bad cable, switch or firewall rule can separate two machines in the same rack.

**Quoting a guarantee without its model.** "This algorithm tolerates two failures" means two *crashes*, of *five* nodes, with disks that keep what they were told. Ask for the small print.

## Exercises

### 1. Three silent nodes

Node A has received nothing from B for 20 seconds. List four different situations that explain it. For each, say whether B is processing requests from other clients.

<details><summary>Solution</summary>

- B's machine has lost power. It serves nobody.
- B is frozen, for example by a long garbage collection. It serves nobody now, and will continue later with old beliefs.
- The link between A and B is broken in both directions. B may be serving everyone else.
- Only the direction from B to A is broken. B even receives A's messages, acts on them, and its replies are lost.
- A itself was frozen for 20 seconds, and the heartbeats are waiting in its own buffer. B is fine.

The last is easy to forget. A detector should process waiting messages before it accuses anyone.

</details>

### 2. Safety or liveness?

Sort these: (a) no two users get the same username; (b) every message is delivered some day; (c) a read never returns data that was never written; (d) after a partition ends, all replicas become equal; (e) every request is answered within 200 ms.

<details><summary>Solution</summary>

- (a) Safety. Two users with one name at any moment is a violation.
- (b) Liveness. At no moment can you say that it is broken for good.
- (c) Safety.
- (d) Liveness: "become equal" some day, with no limit.
- (e) Safety, which surprises people. With a fixed limit, you *can* point to the moment of violation: 200 ms passed and there was no answer. A promise with a deadline can only be kept in a system with known time limits. That is why theory speaks of "eventually".

</details>

### 3. Change the detector

In `detector.py`, a heartbeat every second means that a timeout must be well over one second. Set `BEAT = 0.2` and try timeouts of 0.5, 1 and 3 seconds. Before running it, predict: does a faster heartbeat reduce the mistakes at 3 seconds? What does it cost?

<details><summary>Solution</summary>

Remember that the freezes are decided per heartbeat. To keep them about ten minutes apart, change `1 / 600` to `1 / 3000`.

At 3 seconds the mistakes fall only from 116 to 78. Long freezes cause them, and a frozen node sends nothing at any rate. (The small gain comes from the shorter wait for the first heartbeat after the freeze.) What improves is resistance to **loss**: at a timeout of 0.5 seconds, two heartbeats in a row must go missing before an accusation. But at 0.5 seconds the program counts 1,039 mistakes, because here every freeze lasts at least half a second.

The cost is five times as many messages. If every node of 100 watches every other, that is 100 × 99 × 5 = 49,500 messages per second. Large clusters avoid this by passing on what they heard, which is called gossip, and is part of [quorums](https://sanoy24.github.io/system-design-academy-site/quorums/index.md).

</details>

### 4. Break the majority rule

Five nodes use this rule: "If I hear at least three nodes including myself, and I do not hear the primary, I become the primary." Find a partition, with no crash, that gives two primaries. Then repair the rule.

<details><summary>Solution</summary>

Let E be the primary, and let the links E–A and E–B be broken. A hears A, B, C, D and does not hear E. So does B. Both become primary, and E still is one: three primaries, and no node has crashed. This is the partial case from `views.py`.

The rule counts who is *audible*. It must count who *agrees*. Repair: a candidate asks for votes, each node votes for at most one candidate per round, and the winner needs three votes. A and B cannot both get three of five. Rounds are numbered, and nodes that voted in round 8 refuse orders from the primary of round 7, so E's writes no longer reach a majority. You have just sketched the election of [Raft](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md).

</details>

### 5. Find the assumption

A colleague writes a scheduler for a nightly payment job. Two servers can run it. "Server 2 checks at 02:10 whether server 1 has written *done* to the shared database. If not, server 1 must be dead, and server 2 runs the job. The job takes at most 5 minutes." State the hidden timing model, give a failure, and propose a better design.

<details><summary>Solution</summary>

It assumes a **synchronous** system: a known upper limit of 10 minutes for "start, run, write done". 

Failure: server 1 starts at 02:00, freezes or waits on a slow bank service, and is still running at 02:10. Server 2 starts the job. Both send payments. Another: server 1 sends all payments and cannot reach the database to write *done*.

Better: let the time decide only *when to try*, and make a double run harmless. Give each payment an [idempotency key](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#idempotency-keys) derived from the invoice and the date, and record each payment as pending before sending it. Then a second run finds what was done. A lock with a time limit seems to solve it too, but a frozen holder does not know that its time has passed. [Coordination and locks](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md) deals with that problem.

</details>

## Check your understanding

```quiz
? What does "partial failure" add to the ordinary idea of failure?
- The failure lasts only a short time and then repairs itself :: Duration is not the point. A partial failure can last for days.
- A node does half of its work and then sends an error message :: An error message would be the easy case, because everyone would know.
+ Some parts work while others have failed, and nobody has a full view :: Right. The working nodes must act without knowing exactly what is broken.
- The failure affects only the part of the system that keeps state :: Stateless parts and links fail as well.
! Think about what the working nodes know.
@ partial failure

? A client's `INCR` times out because the server was frozen. The server wakes up a minute later. What has happened to the counter?
+ It may have been increased :: Yes. The request can wait in a buffer and be carried out long after the client gave up.
- It is unchanged, since the client closed the connection :: Closing the connection does not remove bytes that the server has already been sent.
- It is unchanged, because a server drops all requests older than the client's timeout :: The server does not know the client's timeout unless the request tells it.
- It was increased and then rolled back :: Nothing asks for a rollback.
@ unknown outcomes

? Nodes A and B cannot reach each other. Both can reach C. What do we know?
% Architecture analysis
- One of A and B has crashed, and C has not noticed yet :: C is in contact with both, so both are running.
- The cluster has split into two groups that must each elect a primary :: There are no two separate groups here. C belongs with both.
- C is wrong about one of them, because two nodes disagree with it :: C received messages from both. That is good evidence.
+ It is a partial partition, and all three may be alive :: Right. "Who is down?" has no single answer that fits every view.
@ network partitions

? You lower a failure timeout from 30 seconds to 2. Which effect is certain?
- The service becomes more available :: Only if false alarms are rare or cheap. Often the opposite happens.
+ Crashes are noticed sooner, and more living nodes are suspected :: Yes. The timeout trades completeness in time against accuracy.
- Split brain becomes impossible, since a dead primary is replaced quickly :: More false suspicions make split brain more likely, unless old primaries are fenced.
- Fewer heartbeats are needed :: The timeout says how long to wait, not how often to send.
@ failure detectors

? Which statement describes the partially synchronous model?
- Half of the nodes have correct clocks :: The model is about limits on delay, not about how many clocks are good.
- Messages are always delivered within a limit that the designer knows :: That is the synchronous model.
- Messages can take any time, and no limit ever holds :: That is the asynchronous model.
+ Limits on delay exist, but are unknown or hold only from some point on :: Right. It fits networks that are normally quick and sometimes terrible.
@ system models

? Which of these is a liveness property?
- No confirmed write is ever lost :: Safety. You could point to the moment when it was lost.
- At most one node holds the lock :: Safety. Two holders at one moment break it.
+ A new leader is eventually chosen :: Yes. It can be late, but at no single moment is it finally broken.
- Every reply arrives within one second :: With a fixed limit, a violation has an exact moment, so this is safety.
@ safety and liveness

? A cluster must agree on decisions although up to two nodes may crash. Delays have no known limit. How many nodes does it need at least?
- 3 :: With three nodes, two crashes leave one, which cannot know whether the others are dead or cut off.
- 4 :: Two groups of two could decide separately during a partition.
+ 5 :: Right: 2t + 1 with t = 2. The three that remain are a majority.
- 7 :: That is 3t + 1, the number needed for two Byzantine nodes.
@ fault models

? A failover script says: "If the primary has been silent for 10 seconds, promote the replica." Explain in terms of safety and liveness what is wrong, and how to change it.
% Design challenge
! What happens if the primary was frozen for 15 seconds?
= The script uses time to guarantee **safety** ("only one primary"). That is correct only if 10 seconds of silence prove a crash, which means a synchronous system. A frozen or cut-off primary comes back and there are two.

Use the timeout only for **liveness**: silence starts an attempt. Safety must come from something that does not depend on time: ask a majority for permission, give the new primary a higher epoch, and make everything that accepts writes refuse the old one. Then a wrong guess costs some seconds, not data.
@ safety and liveness

? Five servers in one company store cluster settings. Someone proposes a Byzantine fault tolerant protocol "to be safe". What do you ask, and what do you probably choose?
% Scenario
= Ask **which faults are expected**. If all five are run by one team, the likely ones are crashes, restarts, frozen processes and lost messages. A crash-recovery protocol with a majority handles two of five failing that way. Damaged data is better handled by checksums, which turn wrong data into missing data.

A Byzantine protocol needs 3t + 1 nodes, so five nodes tolerate only one faulty node, not two, and it costs more messages and complexity. It is worth it when some nodes may be hostile, or belong to parties who do not trust each other.
@ fault models
```

## Summary

- A **distributed system** is a set of nodes that cooperate only by **messages**, that **fail separately**, and that share **no clock**.
- **Partial failure** leaves the working nodes unsure of what is broken. A request can have an unknown outcome, and no fixed number of confirmations removes the last doubt.
- **Partitions** can be complete, partial or one-way. During one, nodes hold different views, and each view fits the messages that node received.
- A **timeout** cannot tell slow from dead. A **failure detector** has opinions, and the timeout trades quick detection against false alarms.
- A **system model** states the assumptions about time (synchronous, partially synchronous, asynchronous), faults (crash-stop, crash-recovery, omission, Byzantine) and links. Real systems are best described as partially synchronous with crash-recovery.
- **Safety** says that nothing bad happens, **liveness** that something good eventually does. Use time for liveness, never for safety.

You now know what the machines cannot know about each other. The next question is what the *user* sees because of it. If two replicas hold different values for a moment, which answers may a read return, and which would be a broken promise? "Consistent" turns out to be not one promise but a whole family, and choosing among them is the subject of [consistency models](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md).

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can name the three properties that make a system distributed and give a problem each one causes
I can list what may have happened when a request gets no reply
I can draw a partial and a one-way partition and say what each node believes
I can explain why a timeout is not proof of a crash, using the paused server
I can choose a failure timeout by comparing the cost of false alarms and slow detection
I can state the timing model, fault model and link assumptions of a design
I can tell safety from liveness, and explain why time should only serve liveness
I ran the three programs and can explain each line of their output
```
