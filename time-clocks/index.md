# Time, Clocks and Ordering

> Wall clocks and monotonic clocks, drift and NTP, the happens-before relation, and Lamport, vector and hybrid logical clocks worked by hand.

Source: https://sanoy24.github.io/system-design-academy-site/time-clocks/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Clocks on two machines never agree exactly. When order matters, count what happened before what, and do not compare times.

A customer changes their delivery address. Forty milliseconds later they notice a typing mistake, correct it, and press Save again. The page says "Saved" both times. The parcel goes to the first address.

Nobody lost the second write. A server stored it with the time from its own clock. Then the two versions met on another machine, which kept the one with the later time. The first server's clock was 50 ms ahead of the second's, so "later" was the older write.

[Consistency models](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md) spoke of one operation coming before another as if that were easy to see. With several machines, "which came first?" may have no answer that all of them can work out, and the obvious tool, the clock, gives wrong answers with full confidence. This chapter is about what a clock can tell you, and what to use when it cannot.

## What you will learn

By the end of this chapter you should be able to:

- Choose between a **wall clock** and a **monotonic clock**, and say what each may be used for.
- Explain drift, offset and skew, and compute an NTP offset and its possible error.
- Define **happens-before**, and decide for two events whether one comes first or they are **concurrent**.
- Run a **Lamport clock** and a **vector clock** by hand, and say exactly what each proves.
- Use a **version vector** to find conflicting copies, and a **hybrid logical clock** to get readable timestamps that respect cause and effect.
- Distinguish FIFO, causal and total order, and say which one a design needs.

You need [consistency models](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md), above all causal consistency.

## Start with letters

Ana, Ben and Cleo live in three villages and write to each other. Each has a clock on the wall, and no two clocks agree.

Ben finds two letters on his table, both dated Monday. Which was written first? The hours written on them prove little: one clock may be twenty minutes fast.

But one letter begins "Thank you for your letter of this morning". Now Ben is certain. The reply was written after the letter it answers, whatever the dates say. If the clocks disagree with that, the clocks are wrong.

And the letters that do not mention each other? Perhaps Ana wrote at the same time as Cleo, perhaps an hour earlier. Neither had read the other's letter, so neither could have been influenced by it. For most purposes it does not matter which was first, and nobody can tell. This chapter follows both ideas: make the clocks better, or look at **who had read what**.

The comparison is weak in one way: people can phone to compare their clocks. Machines can only do it by letter.

## Two clocks in every computer

A computer keeps time with a small quartz crystal that vibrates at a nearly fixed rate. The operating system counts the vibrations and offers the count in two forms.

A **wall clock**, also called a time-of-day clock, says what time it is: the date and hour, in UTC, the world's common time. It is regularly corrected from outside, so it may **jump**, forwards or backwards. In Python it is `time.time()`.

A **monotonic clock** says how much time has passed since some unspecified moment, such as the start of the machine. Nobody sets it, and it never goes backwards. In Python it is `time.monotonic()`, and the documentation adds the warning that matters: [only the difference between two results is valid](https://docs.python.org/3/library/time.html#time.monotonic). The value means nothing on another machine.

| Question | Clock | Why |
|---|---|---|
| Did 200 ms pass? Timeouts, durations, cache lifetimes in one process | Monotonic | A correction of the wall clock must not stretch or cut the wait |
| When was this created? Logs, invoices, expiry dates | Wall | It must mean something to people and to other machines |
| Which of two events on different machines came first? | **Neither, alone** | The rest of this chapter |

A monotonic clock is not perfect. On Linux the usual one [does not count time while the machine sleeps](https://man7.org/linux/man-pages/man2/clock_gettime.2.html), and its speed may still be adjusted a little to match real time.

### Drift, offset and skew

A crystal does not vibrate at exactly its nominal rate, and the rate changes with temperature and age.

- **Drift** is the rate at which a clock gains or loses time. It is given in parts per million, **ppm**.
- **Offset** is the difference between a clock and a reference, at one moment.
- **Skew** is the difference between two machines' clocks at one moment. If one is 3 ms ahead of true time and the other 4 ms behind, their skew is 7 ms. (Some documents, NTP's among them, use "skew" for a difference in *rate*. Check which is meant.)

Drift adds up. At an example rate of 50 ppm, a clock left alone is wrong by 50 × 86,400 ÷ 1,000,000 = **4.32 seconds after a day**. So clocks need to be corrected again and again.

## How NTP sets a clock

Asking another machine for the time has an obvious flaw: the answer is old when it arrives, and you do not know how old. The **Network Time Protocol** (NTP) deals with this by measuring the round trip.

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Time server
  Note over C: T1, request leaves
  C->>S: what time is it?
  Note over S: T2, request arrives
  Note over S: T3, reply leaves
  S-->>C: T2 and T3
  Note over C: T4, reply arrives
```

1. The client notes **T1** on its own clock and sends a request.
2. The server notes **T2** when it arrives and **T3** when the reply leaves, both on the server's clock.
3. The client notes **T4** when the reply arrives.

Now the client can compute two things. The formulas are from [RFC 5905](https://www.rfc-editor.org/rfc/rfc5905.html#section-8):

- **delay** = (T4 − T1) − (T3 − T2): the whole trip, minus the time spent inside the server.
- **offset** = ((T2 − T1) + (T3 − T4)) ÷ 2: how far the server's clock is ahead of the client's.

Why the second one works: T2 − T1 is the offset *plus* the time of the outward trip. T3 − T4 is the offset *minus* the time of the return trip. Add them, and if both trips took equally long, they cancel. Half the sum is the offset.

That is an assumption, and nothing in the four numbers can check it. Save this as `ntp.py`:

```python
def exchange(offset, out, work, back, start=1_000_000):
    """All values in ms. offset: server clock minus client clock."""
    t1 = start                         # client clock, request leaves
    t2 = t1 + out + offset             # server clock, it arrives
    t3 = t2 + work                     # server clock, reply leaves
    t4 = t1 + out + work + back        # client clock, reply arrives
    estimate = ((t2 - t1) + (t3 - t4)) / 2
    delay = (t4 - t1) - (t3 - t2)
    return estimate, delay

print("true offset   out  back   estimate  delay  error")
for offset, out, back in [(250, 20, 20), (250, 35, 5), (250, 5, 95)]:
    estimate, delay = exchange(offset, out, 3, back)
    error = estimate - offset
    print(f"{offset:>11}{out:>6}{back:>6}{estimate:>11.1f}"
          f"{delay:>7}{error:>+7.1f}")
    assert abs(error) <= delay / 2
```

```text
true offset   out  back   estimate  delay  error
        250    20    20      250.0     40   +0.0
        250    35     5      265.0     40  +15.0
        250     5    95      205.0    100  -45.0
```

The first row is exact. In the others the routes are uneven, and the client sets its clock wrong by half the difference between the two trips. Apart from any error of the server itself, the result can never be wrong by more than **half the delay**, which the last line checks. So a nearby server is worth more than a famous one far away.

A real client asks several servers and ignores those that disagree with the rest. A small offset is removed by running the clock slightly fast or slow, called **slewing**. A large one makes the clock **step**, which means jump. The classic `ntpd` slews below [128 ms and steps above it](https://www.ntp.org/documentation/4.2.8-series/ntpd/), and slews by at most 0.5 ms per second, so removing 100 ms gently takes over three minutes.

### How good is it?

NTP does not make clocks equal. It makes them close, with an error you should be able to state:

- The NTP documentation gives [less than a millisecond on a local network, and up to a few milliseconds over long distances](https://www.ntp.org/documentation/4.2.8-series/). Overloaded links and uneven routes make it worse, as you saw.
- Special hardware does better. AWS offers [clock synchronisation within microseconds](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configure-ec2-ntp.html) on supported instances.
- And a machine whose NTP process has died, or whose firewall blocks it, drifts on in silence. Its error has **no bound at all**. Alert on the offset, as you alert on a full disk.

There is a further gap that no protocol closes. A program can read a correct clock, be paused for two seconds, and act on an old answer.

### Leap seconds

UTC follows atomic clocks, while the Earth's rotation is slightly uneven. To keep the two together, 27 extra seconds have been added since 1972, the last at the end of [2016](https://hpiers.obspm.fr/iers/bul/bulc/Leap_Second.dat). A **leap second** makes a minute 61 seconds long. Many systems handled it by letting a second repeat, so time went **backwards**.

At that moment on New Year's Day 2017, Cloudflare's DNS software subtracted two wall clock readings and got a [negative number that "should always have been, at worst, zero"](https://blog.cloudflare.com/how-and-why-the-leap-second-affected-cloudflare-dns/). The program panicked, and some lookups failed. The bug was the choice of clock: a duration needs a monotonic one.

Large operators hide the extra second with a **leap smear**: Google runs its clocks about [11.6 ppm slow for 24 hours, from noon to noon](https://developers.google.com/time/smear). Mix smeared and unsmeared servers, and they disagree by up to half a second.

This is coming to an end. In October 2026 the world's measurement authority decided that UTC [will run without such corrections from 20 May 2027](https://www.bipm.org/en/cgpm-2026/resolution-5). Clocks will still be stepped by operators and by NTP, so code that breaks when time goes backwards still breaks.

## When a timestamp decides who wins

Back to the lost address. Many stores settle a conflict between copies with **last write wins**: keep the version with the highest timestamp. [Quorums](https://sanoy24.github.io/system-design-academy-site/quorums/index.md) shows where the rule is used. Here is the opening story with numbers. Server A's clock is 50 ms fast, and B's is right:

1. At true time 1000 the customer saves "Main Street" on A. A stamps it **1050** and copies it to B.
2. At 1040 they save "Hill Road" on B, which stamps it **1040** and copies it to A.
3. Each server compares 1050 with 1040, and keeps "Main Street".

Both copies agree on the wrong value, and no error is reported anywhere. Had A been only 30 ms fast, its stamp would have been 1030 and the right address would have won.

So a timestamp can order two events only when they are further apart than the clocks may disagree. Inside that window it is a guess. And the store threw something away: B had already received "Main Street" when the customer replaced it, so the new write *knew* the old one.

## Happens-before

In 1978 Leslie Lamport showed [how to define order without a clock](https://lamport.azurewebsites.net/pubs/time-clocks.pdf). An event is anything that happens in one process: a write, a message sent, a message received. Event *a* **happens before** event *b*, written a → b, if one of these holds:

1. They are in the **same process**, and *a* came first there.
2. *a* is the **sending** of a message, and *b* is the **receipt** of that same message.
3. There is a chain: a → x and x → b for some event *x*.

If neither a → b nor b → a, the events are **concurrent**, written a ∥ b. That word needs care. It does not mean "at the same moment". It means that no information could have passed from one to the other, so neither can have caused the other. Two events an hour apart can be concurrent.

And a → b does not mean that *a* caused *b*. It means that *a* **could have** influenced *b*.

```mermaid
sequenceDiagram
  participant A
  participant B
  participant C
  Note over A: a1
  Note over B: b1
  Note over C: c1
  Note over A: a2, sends
  A->>B: message
  Note over C: c2
  Note over B: b2, receives
  Note over A: a3
  Note over B: b3, sends
  B->>C: message
  Note over C: c3, receives
```

Read the drawing by following arrows and lifelines downwards:

1. a1 → a2, because they are in one process. a2 → b2, because of the message. So a1 → b2, by the chain.
2. a1 → c3: from A to B, then from B to C. C never heard from A directly, and is influenced all the same.
3. a3 ∥ b3: A does something after sending, and nobody is told.
4. c2 ∥ a2 and c2 ∥ b2. C is alone until c3. That c2 is drawn lower proves nothing.

Because some pairs have no order, happens-before is a **partial order**. A **total order** is one in which any two items can be compared, like numbers or the lines of a log.

## Lamport clocks: numbers that never contradict a cause

A **logical clock** counts events, not seconds. Lamport's is a single number per process, with two rules:

1. Before each event of its own, a process adds 1 to its counter. A message carries the sender's value.
2. On receipt, the process first raises its counter to the message's value if that is higher, then adds 1.

Each event gets the counter's value, L. Follow a2 = 2 from A: B is at 1, takes the larger value 2, adds 1, and b2 = 3.

The guarantee is: **if a → b, then L(a) < L(b)**. Every step along a chain raises the number.

**The reverse is false.** L(a) < L(b) does not mean that *a* happened before *b*. In the drawing, c2 has the value 2 and b2 has 3, yet they are concurrent. What you may conclude from L(a) < L(b) is only that *b* did **not** happen before *a*.

What is it good for? Break ties with the process name, and you can sort *all* events: first by L, then by name. The result is a total order that never puts an effect before its cause. The order it chooses between concurrent events is arbitrary, but it is the *same* on every machine that sorts the same events.

The catch is hidden in "the same events". When a process holds an event with number 7, can it act on it as the next one? Only if it is sure that no event with a lower number is still on its way. For that it must have heard something later than 7 from **every** other process. One crashed process, and everyone waits for ever.

## Vector clocks: exact knowledge

One number is too little to say "these two are concurrent". Keep **one counter per process** and you can. That is a **vector clock**:

1. Before each event of its own, a process adds 1 to **its own** entry. A message carries the whole vector.
2. On receipt, it takes the larger value entry by entry, then adds 1 to its own entry.

B's vector (2, 3, 0) reads: "I know of 2 events in A, 3 in myself, none in C". To compare two vectors V and W:

- V is **before** W if every entry of V is less than or equal to the same entry of W, and they are not the same vector.
- If each is larger somewhere, the events are **concurrent**.

Now the guarantee works in both directions: a → b **exactly when** V(a) is before V(b).

This program runs both clocks over the history in the drawing, and also records the truth, so that it can compare. Save it as `clocks.py`:

```python
from itertools import combinations

# (event, node, None or the event whose message it receives)
HISTORY = [
    ("a1", "A", None), ("b1", "B", None), ("c1", "C", None),
    ("a2", "A", None), ("c2", "C", None), ("b2", "B", "a2"),
    ("a3", "A", None), ("b3", "B", None), ("c3", "C", "b3"),
]
NODES = "ABC"
lamport, vector, past = {}, {}, {}
clock = {n: 0 for n in NODES}
known = {n: [0, 0, 0] for n in NODES}
seen = {n: set() for n in NODES}

for name, node, source in HISTORY:
    if source:                                 # merge what it learns
        clock[node] = max(clock[node], lamport[source])
        known[node] = [max(x, y) for x, y in
                       zip(known[node], vector[source])]
        seen[node] = seen[node] | past[source] | {source}
    clock[node] += 1                           # then count the event
    known[node][NODES.index(node)] += 1
    lamport[name], vector[name] = clock[node], tuple(known[node])
    past[name] = set(seen[node])               # the truth, to compare
    seen[node] = seen[node] | {name}

def before(v, w):
    return v != w and all(x <= y for x, y in zip(v, w))

for name, _, source in HISTORY:
    note = f"  receives from {source}" if source else ""
    print(f"{name}  L={lamport[name]}  V={vector[name]}{note}")

ordered = concurrent = guessed = 0
for e, f in combinations(vector, 2):
    truth = e in past[f] or f in past[e]
    by_vector = before(vector[e], vector[f]) \
        or before(vector[f], vector[e])
    assert truth == by_vector                  # exact, both ways
    if e in past[f]:
        assert lamport[e] < lamport[f]         # one way only
    ordered += truth
    concurrent += not truth
    guessed += not truth and lamport[e] != lamport[f]
print(f"{ordered} ordered pairs, {concurrent} concurrent pairs")
print(f"{guessed} concurrent pairs have different Lamport times")
print("c2, b2:", lamport["c2"], "<", lamport["b2"], "but",
      vector["c2"], "and", vector["b2"], "are concurrent")
```

```text
a1  L=1  V=(1, 0, 0)
b1  L=1  V=(0, 1, 0)
c1  L=1  V=(0, 0, 1)
a2  L=2  V=(2, 0, 0)
c2  L=2  V=(0, 0, 2)
b2  L=3  V=(2, 2, 0)  receives from a2
a3  L=3  V=(3, 0, 0)
b3  L=4  V=(2, 3, 0)
c3  L=5  V=(2, 3, 3)  receives from b3
18 ordered pairs, 18 concurrent pairs
13 concurrent pairs have different Lamport times
c2, b2: 2 < 3 but (0, 0, 2) and (2, 2, 0) are concurrent
```

The vector agrees with the truth for all 36 pairs, as the first `assert` checks. The Lamport number is only checked in one direction, because the other fails: of the 18 concurrent pairs, 13 have different numbers that *look* like an order.

The price is size. A vector has an entry for each process that ever took part. For five servers that is nothing. For a million phones it is hopeless, so real systems track servers and not users, at a price you will meet in exercise 4.

### Showing messages in causal order

[Consistency models](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md) attached to each chat message a list of all messages its writer had seen, and promised something smaller. This is it. Let the vector count only **messages sent** by each member. A message stamped (1, 1, 0) from Ben says: "this is my first, and I had seen one from Ann". The receiver shows it only when it is the *next* one from Ben and nothing that Ben had seen is missing. Save it as `causal_vc.py`:

```python
NAMES = ["ann", "ben", "cleo"]

class Member:
    def __init__(self, name):
        self.me = NAMES.index(name)
        self.seen = [0, 0, 0]      # messages shown, per member
        self.waiting, self.screen = [], []

    def send(self, text):
        self.seen[self.me] += 1
        self.screen.append(text)
        return self.me, tuple(self.seen), text

    def ready(self, sender, stamp):
        return all(
            n == have + 1 if i == sender else n <= have
            for i, (n, have) in enumerate(zip(stamp, self.seen)))

    def receive(self, message):
        self.waiting.append(message)
        progress = True
        while progress:            # one delivery may free another
            progress = False
            for m in list(self.waiting):
                sender, stamp, text = m
                if self.ready(sender, stamp):
                    self.waiting.remove(m)
                    self.seen[sender] += 1
                    self.screen.append(text)
                    progress = True

ann, ben, cleo = (Member(n) for n in NAMES)
question = ann.send("Ann: Is the 9 o'clock train running?")
ben.receive(question)
answer = ben.send("Ben: No, it is cancelled.")
unrelated = ann.send("Ann: I will bring the tickets.")

cleo.receive(answer)               # overtakes the question
print("stamp of the answer:", answer[1], " Cleo has:", cleo.seen)
print("shown to Cleo:", cleo.screen)
cleo.receive(question)
print("after the question arrives:")
for line in cleo.screen:
    print("  ", line)
cleo.receive(unrelated)
print("last:", cleo.screen[-1], unrelated[1])
```

```text
stamp of the answer: (1, 1, 0)  Cleo has: [0, 0, 0]
shown to Cleo: []
after the question arrives:
   Ann: Is the 9 o'clock train running?
   Ben: No, it is cancelled.
last: Ann: I will bring the tickets. (2, 0, 0)
```

Cleo compares (1, 1, 0) with her own (0, 0, 0). Ben had seen one message from Ann, and she has none, so she waits. Three small numbers replaced the whole list. Ann's second message is stamped (2, 0, 0): it does not depend on Ben's answer, and may be shown before or after it.

## Version vectors: which copy is newer?

Stores rarely ask about events. They ask about **copies of one value**: is this copy newer than that one, older, or in conflict with it? A **version vector** answers this. It looks like a vector clock and is compared in the same way, but it counts something else: for one key, **the updates accepted by each replica**. Reading, sending and receiving do not count. A message between replicas does not change it.

The client takes part. A read returns the value and its vector, called the **context**. A write sends the context back: "I made this from the version you gave me". Save this as `versions.py`:

```python
def merge(*contexts):
    out = {}
    for context in contexts:
        for replica, n in context.items():
            out[replica] = max(out.get(replica, 0), n)
    return out

def covers(v, w):
    """True if v has seen every update that w has seen."""
    return all(v.get(r, 0) >= n for r, n in w.items())

class Replica:
    def __init__(self, name):
        self.name, self.versions = name, []    # [(vector, cart)]

    def get(self):
        context = merge(*(v for v, _ in self.versions))
        return context, [cart for _, cart in self.versions]

    def put(self, context, cart):
        # Count from the newest number this replica has given out.
        last = merge(*(v for v, _ in self.versions)).get(self.name, 0)
        vector = {**context, self.name: last + 1}
        self.store(vector, cart)
        return vector, cart

    def store(self, vector, cart):
        if any(covers(v, vector) for v, _ in self.versions):
            return                             # nothing new
        self.versions = [(v, c) for v, c in self.versions
                         if not covers(vector, v)]
        self.versions.append((vector, cart))

def show(label, replica):
    print(label)
    for vector, cart in replica.versions:
        print("   ", vector, sorted(cart))

x, y = Replica("X"), Replica("Y")
y.store(*x.put({}, {"mug"}))
show("both replicas have the first cart:", y)

context, [cart] = x.get()                      # phone and laptop read
from_phone = x.put(context, cart | {"lamp"})   # phone writes to X
from_laptop = y.put(context, cart | {"rug"})   # laptop writes to Y
x.store(*from_laptop)
y.store(*from_phone)
show("X after both writes arrive:", x)

context, carts = x.get()                       # a reader gets two
y.store(*x.put(context, set().union(*carts)))
show("Y after a client merged them:", y)
```

```text
both replicas have the first cart:
    {'X': 1} ['mug']
X after both writes arrive:
    {'X': 2} ['lamp', 'mug']
    {'X': 1, 'Y': 1} ['mug', 'rug']
Y after a client merged them:
    {'X': 3, 'Y': 1} ['lamp', 'mug', 'rug']
```

1. Both devices read the first cart, {X: 1}. The phone writes through X and gets {X: 2}. The laptop writes through Y and gets {X: 1, Y: 1}.
2. Neither vector covers the other. So neither writer had seen the other's cart, and the replica keeps **both**. Kept side by side like this they are called **siblings**.
3. A client reads both, merges them in a way that makes sense for a cart, and writes back with the merged context {X: 2, Y: 1}. The result, {X: 3, Y: 1}, covers both siblings, and they disappear.

The vector does not *solve* the conflict. It **finds** it, and gives the application both versions. The union of two carts is a fair answer, though an item that one device removed can come back. For a price or an address there may be no good merge at all. [Conflicts and CRDTs](https://sanoy24.github.io/system-design-academy-site/conflicts-crdts/index.md) takes that up.

Amazon's Dynamo made this approach known, for [shopping carts](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf). Its vectors could also grow, when failures sent writes to unusual nodes, so Dynamo dropped the oldest entry after a limit such as 10. Forgetting is safe for the data, but an old version may then look like a conflict.

## Hybrid logical clocks: readable and causal

Logical clocks have a practical weakness: 4,711 is not a time. You cannot ask for "the state at 14:00".

A **hybrid logical clock** (HLC) [combines the two](https://cse.buffalo.edu/tech-reports/2014-04.pdf). Its timestamp is a pair (l, c):

- **l** is the highest wall clock time the node has *heard of*, its own or one that came in a message.
- **c** is a counter that only matters when `l` did not move.

Pairs are compared by `l` first, then by `c`. When its own clock is ahead of every time it has heard of, a node takes that time and sets `c` to 0. Otherwise it keeps the highest `l` it knows and raises `c`. Here B's clock is 50 ms behind A's:

| Event | Wall clock | HLC |
|---|---|---|
| A writes, and sends to B | 1000 | (1000, 0) |
| B receives | 955 | (1000, 1) |
| B writes | 957 | (1000, 2) |
| B writes, its clock has caught up | 1003 | (1003, 0) |

B does not use 955, which would put the effect before its cause. While its own clock is behind, `l` stays and `c` counts. If somebody sets a node's clock back, the same thing happens, and its timestamps still rise.

Like a Lamport clock, it guarantees one direction: a → b gives a smaller timestamp to *a*. It does **not** detect concurrency, and it does not make wall clocks right. Unlike a Lamport clock, it stays close to real time, though only as close as the *fastest* clock around: a node whose clock is an hour ahead drags everyone's `l` an hour ahead. So real implementations refuse messages from too far in the future. It would have saved the address: B had received A's fast stamp, 1050, so its next write would have been stamped higher.

## TrueTime: a clock that admits its error

Google's Spanner database takes the other road, and makes physical clocks good enough to rely on, by being honest about them. Its **TrueTime** interface does not return a time. It returns an **interval**, [earliest to latest](https://research.google.com/archive/spanner-osdi2012.pdf), that is guaranteed to contain the true time. Half its width is the uncertainty, called ε.

In the 2012 paper, time servers in each data center have GPS receivers or atomic clocks. Machines ask them every 30 seconds, and in between assume the worst about their own crystal, a drift of 200 microseconds per second: 30 × 0.0002 = 6 ms. With about 1 ms for the network, ε moved between 1 and 7 ms.

What does an interval buy? If two intervals **do not overlap**, their order is certain. If they do, you *know that you do not know*. And you can wait. Spanner gives a transaction a timestamp at the latest end of the interval, then holds the result back until that timestamp has certainly passed. This is **commit wait**. Any transaction that starts after it is finished gets a higher timestamp, wherever it runs. The wait is about 2ε, so better clocks directly mean faster commits.

The guarantee depends on the bound being true. Google reported that bad processors were six times more likely than bad clocks. [Distributed SQL](https://sanoy24.github.io/system-design-academy-site/distributed-sql/index.md) shows how the whole database uses this.

## Three promises about order

You now have the tools to say what "in order" means. These are promises about **delivery**: in what order messages, or writes, become visible to the receivers.

| Order | Promise | Enough when |
|---|---|---|
| **FIFO** | Messages from *one sender* arrive in the order it sent them | Senders are independent: each sensor's readings |
| **Causal** | If one message could have influenced another, everyone sees them in that order | People react to each other: chats, comments |
| **Total** | *Everyone* sees *all* messages in the same order | Copies must stay identical: accounts, seats, locks |

**FIFO** is cheap: number the messages of each sender, or use one [TCP connection](https://sanoy24.github.io/system-design-academy-site/tcp-udp/index.md), which keeps the order of its bytes. But Ben's answer can still overtake Ann's question, since they come from two senders. And FIFO is lost as soon as one sender uses two connections, or the receiver hands messages to several threads.

**Causal** order needs the vectors above. A receiver waits only for messages that it knows exist, so no agreement among the nodes is needed. Concurrent messages may appear in different orders to different receivers.

**Total order broadcast** delivers the same messages in the same order to everyone, and no node may skip one that another has delivered. If several copies of a database start equal and apply the same commands in the same order, and each command gives the same result everywhere, they stay equal. That is a strong tool, and a much harder one to build. You could let one node number all messages, and it works until that node fails. You could sort by Lamport number, and one silent node blocks everyone. In 1996 Chandra and Toueg proved that total order broadcast and **consensus**, getting nodes to agree on one value, are [equivalent](https://www.cs.utexas.edu/~lorenzo/corsi/cs380d/papers/p225-chandra.pdf): whoever can solve one can solve the other. Total order does not promise that the order matches *real time*. That additional promise is linearizability, from [consistency models](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md).

## Worked example: who got the last seat?

A cinema sells tickets through two booking servers, P and Q. Monitoring shows that each clock stays within 4 ms of true time. One seat is left, and both servers record a request for it:

- P: Ann, 10:00:00.120
- Q: Ben, 10:00:00.126

**Who was first?** Ann's true time lies between .116 and .124. Ben's lies between .122 and .130. The ranges overlap, so Ben may have been first. The two clocks can disagree by up to 4 + 4 = 8 ms, and the timestamps are only 6 ms apart. **It cannot be decided.** With .131 for Ben, 11 ms apart, Ann would certainly be first.

**Is that rare?** Suppose requests arrive at random, 200 per second in all. The chance that the next request comes within 8 ms of the last one is 1 − e^(−200 × 0.008), about **80%**. Most neighbours cannot be ordered. With clocks accurate to 0.1 ms, the window shrinks to 0.2 ms and the share to about 4%. Better clocks make the problem smaller. They never remove it.

**What should we do?** Notice that nobody needs to know who pressed first. The cinema needs *one* winner that every server agrees on. So let one place decide: a [unique constraint or a conditional update](https://sanoy24.github.io/system-design-academy-site/transactions/index.md) in one database. Its log gives the order, and "first" means first in that log. The timestamps stay in the record for people.

**And if the one place must survive a crash?** Then several machines must agree on one log. That is consensus.

## Trade-offs

| Tool | What it proves | Cost | Choose it when |
|---|---|---|---|
| Wall clock | Order, only beyond the error bound | Monitoring the clocks | Being wrong inside the window is harmless |
| Lamport clock | *b* was not before *a* | One number | You need one agreed order, any order |
| Version vector | Newer, older or in conflict | An entry per replica, and code that merges | Losing a write is not acceptable |
| Hybrid clock | As Lamport, near real time | One 64-bit number | You need snapshots or readable times too |
| Interval clock | Real-time order, by waiting | Special hardware, and the wait | Order must match the outside world, at a distance |
| One log | A total order | A round trip, and a leader or consensus | Copies must be identical |

Go down this list only as far as you must. Within one database, its own log and transactions already order everything, and none of the other tools is needed. A last-write-wins rule is fine for a value that one device reports, such as a thermostat reading. It is a poor choice for anything two people can edit. Vectors shift work to the application: if nobody writes the merge code, siblings pile up.

## In real systems

**Cassandra** has chosen timestamps. Its documentation says that it uses [a simpler last-write-wins model](https://cassandra.apache.org/doc/latest/cassandra/architecture/dynamo.html) where Dynamo had vector clocks, with a timestamp for each column from the client or the coordinating node. It adds a plain warning: *Cassandra's correctness does depend on these clocks*, so run time synchronisation.

**Riak**, a store built on Dynamo's design, went the other way. It used vector clocks, and since version 2.0 recommends [dotted version vectors](https://docs.riak.com/riak/kv/latest/learn/concepts/causal-context/index.html), which also mark each stored value with the one update that created it. That repairs the weakness you will find in exercise 4.

**CockroachDB** uses [hybrid logical clocks](https://www.cockroachlabs.com/docs/stable/architecture/transaction-layer) on ordinary machines. It assumes a maximum clock offset, [500 ms by default](https://www.cockroachlabs.com/docs/stable/cockroach-start). When a transaction reads a value stamped slightly in its future, within that window, it cannot tell whether the write was earlier, and moves its own timestamp up. A node that finds its clock out by 80% of the maximum against at least half of the others **shuts itself down**. A machine that knows its clock is wrong should stop, not guess.

**etcd**, which you will use in the next chapter, gives every change a **revision**, one number that rises for the whole store. Its documentation suggests it [as a logical clock](https://etcd.io/docs/v3.7/learning/api_guarantees/): a key with a larger revision was changed later. This is a total order from one log.

## Common mistakes

**Measuring a duration with the wall clock.** `time.time()` twice and a subtraction works until the clock is corrected in between. Use the monotonic clock.

**Sending a monotonic value to another machine,** or storing it across a restart. It counts from an unknown start. Send a remaining time instead, as [deadlines](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#deadlines) do.

**Sorting logs from many servers by time and trusting the order.** An effect may be listed before its cause. Carry a request ID, and the ID of the step that caused this one, and follow those.

**Hearing "concurrent" as "at the same time".** Two writes a day apart are concurrent if the second writer had not seen the first, such as a phone that was offline.

## Exercises

### 1. Which clock?

For each, choose wall clock, monotonic clock or neither: (a) wait at most 2 seconds for a reply; (b) the date printed on an invoice; (c) decide which of two servers changed a setting last; (d) measure how long a query took; (e) a session that ends at a fixed time, checked by any server.

<details><summary>Solution</summary>

- (a) Monotonic. A jump of the wall clock could end the wait at once or stretch it for hours.
- (b) Wall. It is for people.
- (c) Neither. Skew can reverse them. Use a version number from one place, or version vectors.
- (d) Monotonic.
- (e) Wall, since several machines must share it. The servers will disagree by their skew about the exact moment, so do not let anything important depend on the last second.

</details>

### 2. Compute an offset

A client records T1 = 5000 and T4 = 5044. The server answers with T2 = 5130 and T3 = 5134. All values are milliseconds. What are the delay and the offset? Within what limits does the true offset lie? The client learns that the outward trip took 30 ms. What was the true offset?

<details><summary>Solution</summary>

Delay = (5044 − 5000) − (5134 − 5130) = 44 − 4 = **40 ms**.

Offset = ((5130 − 5000) + (5134 − 5044)) ÷ 2 = (130 + 90) ÷ 2 = **110 ms**. The error is at most half the delay, 20 ms, so the truth lies between **90 and 130 ms**.

If the outward trip took 30 ms, the request arrived at 5030 on the client's clock, when the server's clock showed 5130. The offset is **100 ms**. The estimate was 10 ms too high: half the difference between the trips, (30 − 10) ÷ 2.

</details>

### 3. Run both clocks by hand

Three processes. P has events p1, then p2, which sends a message to R, then p3, which receives a message from Q. Q has q1, then q2, which sends that message to P. R has r1, then r2, which receives P's message, then r3. Give the Lamport number and the vector (P, Q, R) of each event. Then decide: p1 and r3, q1 and r3, p3 and r3.

<details><summary>Solution</summary>

| Event | Lamport | Vector |
|---|---|---|
| p1, p2, p3 | 1, 2, 3 | (1,0,0), (2,0,0), (3,2,0) |
| q1, q2 | 1, 2 | (0,1,0), (0,2,0) |
| r1, r2, r3 | 1, 3, 4 | (0,0,1), (2,0,2), (2,0,3) |

- p1 → r3: (1,0,0) is before (2,0,3).
- q1 ∥ r3: (0,1,0) has the larger Q, (2,0,3) the larger P and R. The Lamport numbers 1 and 4 suggest an order that does not exist.
- p3 ∥ r3: (3,2,0) against (2,0,3).

</details>

### 4. Break the version vector

In `versions.py`, let the phone **and** the laptop write through replica X, both with the context they read first. Predict which carts X keeps. Then run it and explain.

<details><summary>Solution</summary>

```python
x = Replica("X")
x.put({}, {"mug"})
context, [cart] = x.get()
x.put(context, cart | {"lamp"})
x.put(context, cart | {"rug"})
show("X:", x)
```

X keeps one cart, `{'X': 3}` with the mug and the rug. The lamp is gone. The first write got {X: 2} and the second {X: 3}, which covers it, although the laptop had never seen the lamp. The vector has one entry for the **replica**, and both writes went through the same one. It counts replicas' updates and cannot tell two clients apart.

The replica could have noticed: the context {X: 1} did not cover its stored {X: 2}, so the new cart was not made from the stored one, and both should stay. But then what vector should the pair carry? A **dotted** version vector answers that. It stores for each value the exact update that created it, here "X's third", apart from the context that it had seen, {X: 1}. So (X's second) and (X's third, having seen X: 1) are visibly in conflict.

</details>

### 5. An audit trail

Four services write security events to one central store: login, permission change, file download. Investigators ask: "Did this download happen before or after the permission was removed?" Today events are sorted by each server's wall clock, kept by NTP. Propose a design. Say what it can and cannot answer.

<details><summary>Solution</summary>

If the events are **connected**, by one service calling another, carry the cause: put a hybrid logical clock's timestamp in every call and every event. Then an effect never sorts before its cause, and the timestamps are still readable. Also store the ID of the event that caused this one.

If they are **not connected**, no logical clock can help: the events are concurrent, and only physical time remains. So record the clock's error bound with each event, and let the tool answer "before", "after" or **"cannot be decided"** when the difference is smaller than the two bounds together. An honest "unknown" is better evidence than a confident mistake.

If the question must always have an answer, change the *system*: make the download service check the permission in one linearizable store and record the version it saw. Order from one log then replaces order from clocks.

</details>

## Check your understanding

```quiz
? A program computes how long a request took by subtracting two values of `time.time()`. Once a month it reports a negative duration. Why?
% Debugging
- The request was answered from a cache :: A cached answer is quick, but still takes a positive time.
+ The wall clock was set back in between :: Yes. A correction can move it in either direction. Durations need the monotonic clock.
- The monotonic clock wrapped around to zero :: The program does not use that clock, and it is defined never to go backwards.
- Two threads read the clock at the same instant :: That could give zero, not less.
! What is a time service allowed to do to this clock?
@ wall and monotonic clocks

? An NTP exchange has a delay of 60 ms and gives an offset of +10 ms. What do you know about the true offset?
- It is exactly +10 ms, because the formula removes the network time :: Only if both trips took equally long, which the exchange cannot show.
- It lies between +10 and +70 ms :: The error can go either way, and is at most half the delay.
+ It lies between −20 and +40 ms :: Right. The error is at most half of 60 ms, in either direction.
- Nothing at all, since the network is unpredictable :: The measured round trip does limit how wrong the estimate can be.
! How uneven can two trips be that together take 60 ms?
@ NTP

? Event e has Lamport number 5 and event f has 9. What follows?
- e happened before f :: That is the reverse of the guarantee. They may be concurrent.
- e was earlier in real time :: Logical clocks know nothing of real time.
- e and f are in different processes :: Two events of one process also have different numbers.
+ f did not happen before e :: Yes. If it had, its number would be smaller. Whether e came first or they are concurrent stays open.
! The guarantee is: if a → b, then L(a) < L(b). What does it exclude here?
@ Lamport clocks

? Two events have the vectors (4, 1, 2) and (3, 1, 5). How are they related?
+ They are concurrent :: Right. The first is larger in the first place, the second in the last. Neither process knew all that the other knew.
- The first is before the second, because its sum is smaller :: Sums are not compared. Every single entry must be less than or equal.
- The second is before the first, because 3 is less than 4 :: The last entry points the other way.
- It cannot be decided without the Lamport numbers :: Vectors decide it exactly, and Lamport numbers would add nothing.
@ vector clocks

? A replica holds a value with version vector {X: 2, Y: 1} and receives one with {X: 2, Y: 3}. What should it do?
- Keep both as siblings :: The new vector covers the old one, so there is no conflict.
- Keep the one with the later wall clock time :: The vectors already answer the question, and the clock may be wrong.
+ Replace the old value :: Yes. The new one was made by someone who had seen everything the old one contains.
- Merge the two values and add 1 to X :: A merge is only for conflicts, and receiving a copy is not an update.
@ version vectors

? Which of these does a hybrid logical clock **not** give you?
- Timestamps close to real time, if the wall clocks are roughly right :: This is its advantage over a Lamport clock.
- A larger timestamp for an effect than for its cause :: It guarantees this even when wall clocks are skewed.
- Timestamps that never go backwards on one node when its wall clock is set back :: It keeps the highest time it has seen and counts on.
+ A way to tell that two events are concurrent :: Correct. Like Lamport's, it is a single comparable value, so every pair looks ordered.
@ hybrid clocks

? A group chat uses one TCP connection from each sender to each receiver. Cleo sees Ben's answer before Ann's question. Which ordering guarantee is missing?
% Scenario
- FIFO order :: Each connection keeps its own sender's messages in order, and it did.
- Total order :: It would prevent this, but it is more than is needed, and costs agreement among all members.
- A shared wall clock :: Sorting by time would fail whenever the skew is larger than the gap.
+ Causal order :: Yes. The messages come from two senders, so FIFO says nothing about them.
@ ordering guarantees

? A colleague wants identical copies of an account table on three servers. "Each server applies updates sorted by Lamport number, with the server name to break ties. Everyone uses the same rule, so the copies agree." What is missing, and what does it lead to?
% Design challenge
! When may a server apply the update that is currently the lowest it knows?
! What if one server says nothing for a minute?
= The rule gives everyone the same order **for the same set of updates**. But a server cannot know whether an update with a lower number is still on its way. To apply number 7 safely it must have heard something later than 7 from **every** other server. If one crashes, all of them wait for ever. If they stop waiting, a late update can arrive that should have come earlier, and the copies differ.

What is needed is **total order broadcast** that survives failures: the servers must *agree* on the next update, with a majority and not with all. That is equivalent to **consensus**, the next chapter.
@ total order
```

## Summary

- The **wall clock** gives the date and can jump. The **monotonic clock** measures durations, on one machine only.
- NTP estimates the **offset** by assuming equal trips. Its error is at most half the **delay**. Clocks are close, never equal, and an unwatched one has no bound.
- A timestamp orders two events only if they are further apart than the clocks may disagree. **Last write wins** loses writes inside that window without a sound.
- **Happens-before** is order by possible influence. Events without it are **concurrent**, whatever the time between them.
- **Lamport clock**: a cause has a smaller number, and never the reverse conclusion. **Vector clock**: exact in both directions, at one entry per process.
- A **version vector** counts updates per replica and tells newer from conflicting. An **HLC** respects causes and stays readable. **TrueTime** states its uncertainty and waits it out.
- **FIFO**, **causal** and **total** order are increasingly strong. The last needs agreement.

Everything in this chapter could be done by each node alone, by keeping numbers and comparing them. Total order cannot. For that, machines that may crash and messages that may be lost must settle on one next entry, and never change their minds. How can they do that when nobody can tell a dead machine from a slow one? That is [consensus](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md), the centre of this part of the course.

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can say which clock to use for a timeout, an invoice and a comparison between servers
I can compute an NTP offset, its delay and the limits of its error
I can decide from a drawing whether two events are ordered or concurrent
I can run a Lamport clock and a vector clock by hand
I can say what a smaller Lamport number does and does not prove
I can use version vectors to separate a newer copy from a conflict, and name their weakness
I can explain how an HLC keeps effects after causes when a clock is slow
I can choose between FIFO, causal and total order for a given feature
I ran the programs and can explain each line of their output
```
