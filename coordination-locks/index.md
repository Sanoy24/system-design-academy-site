# Distributed Coordination and Locks

> Why a distributed lock needs a time limit, why that limit creates a new danger, and how fencing tokens fix it. Redis, etcd and ZooKeeper locks.

Source: https://sanoy24.github.io/system-design-academy-site/coordination-locks/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> The holder of a lock can lose it without noticing. If the lock protects data, the storage itself must refuse a late holder.

An online shop sends its invoices once a night. Three copies of the program run, on three machines, so that one broken machine does not stop the invoices. To keep all three from sending them, each copy first asks for a lock.

One night, copy A takes the lock and starts. Then its machine freezes for a minute. The lock has a time limit of thirty seconds, because a crashed holder must not block the others for ever. So the lock runs out, copy B takes it, and B begins to work. Now A wakes up. Nothing has told it that a minute has passed. It carries on from the line where it stopped.

Two programs are now doing the work that only one may do, and the lock did exactly what it was built to do.

The [last chapter](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md) gave us groups of machines that never contradict themselves. This chapter is about using them, and about the gap that remains between "the service knows who holds the lock" and "only the holder can do damage".

## What you will learn

By the end of this chapter you should be able to:

- Say whether a lock is there for efficiency or for correctness, and choose the tool to match.
- Explain why a distributed lock needs a time limit, and why the time limit creates two holders.
- Show why asking "is it still mine?" and renewing in the background do not close the gap.
- Use a fencing token, and say what the storage must do with it.
- Take and release a lock in Redis correctly, and say what a failover can do to it.
- Build a lock from etcd's leases and revisions, and from ZooKeeper's ephemeral nodes and watches.
- Recognise the many cases that need no lock at all.

You need [consensus and Raft](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md) and [Redis](https://sanoy24.github.io/system-design-academy-site/redis/index.md). [Isolation and locking](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md) helps too: its row locks are the easy case that this chapter does not have.

## The meeting room

An office has one meeting room and a receptionist with a booking list. You ask for the room, and the receptionist writes your name down until three o'clock. If you never come back, nothing is lost: at three the room goes to the next person. The receptionist does not have to find you first.

But suppose you fall asleep in the room. At three, the receptionist gives it to someone else. The list is correct. You are still in the room, and when you wake up you go on writing on the whiteboard, over the notes of the new group.

What would help? A better list would not. A door that checks would: each booking comes with a higher number than the one before, and the door admits only the newest number it has seen.

The comparison is weak in one way. Two groups in a room see each other at once. Two programs that write to the same file see nothing.

## What coordination means

**Distributed coordination** is getting separate programs to agree on who does what. Four questions come up again and again:

| Question | Name | Example |
|---|---|---|
| Who may do this now? | **Distributed lock** | One copy sends the invoices |
| Who is in charge? | **Leader election** | One of three schedulers is active |
| Who is here? | **Membership** | Which workers are alive |
| What are the settings? | **Configuration** | All servers learn a new limit |

These are close relatives. Leader election is a lock that is held for days. Membership is one lock for each worker. Each needs one answer that everybody accepts, even while machines fail, and that is [consensus](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md#many-problems-one-problem).

Few programs should run Raft themselves. Instead they ask a **coordination service**: a small, separate group of three or five machines that runs consensus and offers simple operations to everyone else. Two well-known ones are etcd and ZooKeeper.

### Efficiency or correctness?

Before you choose a lock, ask what happens if it fails and two programs work at once. Martin Kleppmann [separates two cases](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html):

- A lock **for efficiency** saves work. If it fails, something is done twice. You pay a little more, or a user gets the same email twice.
- A lock **for correctness** protects data. If it fails, a file is damaged, an update is lost, or money is wrong.

The [cache refill lock](https://sanoy24.github.io/system-design-academy-site/distributed-caching/index.md#a-lock-across-servers) was of the first kind: its worst case is one more query. Such a lock may fail now and then, so make it cheap and simple. Most of this chapter is about the second kind.

## From a lock to a lease

Inside one program, a lock and its holder share their fate. If the program dies, the lock dies too. Between machines this is no longer true.

**First try: a lock without an end.** The service writes down "stock: A". B is refused. A finishes and releases. Then one day A crashes in the middle. The service still says "A", and nobody can work until a person removes the entry. In the terms of [safety and liveness](https://sanoy24.github.io/system-design-academy-site/distributed-challenges/index.md#safety-and-liveness): safety holds, liveness is lost.

Could the service free the lock when A is dead? It cannot know that. From outside, [dead and slow look the same](https://sanoy24.github.io/system-design-academy-site/distributed-challenges/index.md#partial-failure).

**Second try: a lock with an end.** A **lease** is a lock that is granted for a limited time, its **time to live** or **TTL**. When the time is over, the service may give it to someone else. A holder that needs longer must **renew** it before the end, often called a **keepalive**. Now a crash costs a wait and nothing more.

Liveness is back. The price is safety, as this diagram shows:

```mermaid
sequenceDiagram
  participant A as Client A
  participant L as Lock service
  participant B as Client B
  participant S as Storage
  A->>L: lock, please
  L-->>A: yours for 30 s
  Note over A: frozen for 60 s
  Note over L: 30 s are over
  B->>L: lock, please
  L-->>B: yours for 30 s
  B->>S: write
  Note over A: wakes up
  A->>S: write
```

1. A gets a lease for 30 seconds, begins its work, and freezes.
2. The service hears nothing from A. After 30 seconds the lease is over.
3. B asks, gets the lease, and writes.
4. A wakes up and writes too. It does not know about steps 2 and 3. Nor does the storage, so it accepts both.

A lease is a promise about time, made between two clocks. The service measures 30 seconds with its own clock, and A must stop within 30 seconds on *its* clock. A program that is not running does not look at its clock.

[Many things](https://sanoy24.github.io/system-design-academy-site/distributed-challenges/index.md#why-nodes-go-silent-without-dying) can freeze a program: a garbage collector, a virtual machine that is moved to another host, a disk that hangs. It does not even have to stop. It can send its write in good time, and the *network* can hold the message back until the lease is over.

### Three repairs that do not work

**Ask just before writing.** "Is the lock still mine?" Yes. Then write. But the freeze can come between the answer and the write. The bug is now rarer, and harder to find.

**Renew in the background.** A second thread renews the lease every few seconds, so it never runs out while the program lives. This is good practice, because it lets you use a short lease for long work. But when the whole program freezes, the renewing thread freezes with it. Background renewal also brings a new problem: if the working thread hangs and the renewing thread does not, the lock is held for ever by a program that does nothing.

**Use a very long lease.** Then a freeze is rarely longer than the lease. But every real crash now blocks the work for that long, and "rarely" is not "never".

All three make the failure less likely. For a lock that saves work, that is enough. For a lock that protects data, we need something else.

## Fencing tokens

The storage saw both writes, and it was the last one that could have said no. So give it what it needs to decide.

A **fencing token** is a number that the lock service hands out with each grant, and that is larger each time. The holder sends it with every request to the storage. The storage remembers the highest token it has seen and refuses anything lower.

```mermaid
sequenceDiagram
  participant A as Client A
  participant L as Lock service
  participant B as Client B
  participant S as Storage
  A->>L: lock, please
  L-->>A: yours, token 33
  Note over A: frozen
  B->>L: lock, please
  L-->>B: yours, token 34
  B->>S: write, token 34
  Note over S: highest seen: 34
  A->>S: write, token 33
  S-->>A: refused
```

1. A gets token 33 and freezes. Its lease ends.
2. B gets the next grant, with token 34, and writes. The storage notes 34 as the highest it has seen.
3. A wakes up and writes with 33. That is lower than 34, so the storage refuses.

Nobody had to look at a clock. It does not matter how long A slept, or whether its message was stuck in the network. This is the [term of Raft](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md#terms) again, and the [epoch of a database failover](https://sanoy24.github.io/system-design-academy-site/replication/index.md#split-brain): a number that only grows, checked by the one who receives the order.

### What the storage must do

All of these must hold:

1. **The storage checks.** A token that is only printed in a log protects nothing. If the storage cannot check, you have no fencing.
2. **Check and write are one step.** Otherwise the old write can pass the check, wait, and land after the new one. In SQL, put the check into the `WHERE` of the same `UPDATE`.
3. **The highest token is kept as safely as the data.** If the storage restarts and forgets it, an old writer gets in.
4. **The numbers never go back.** That is why a lock service must save its counter before it answers.
5. **Equal is allowed.** One holder writes many times with the same token.

### The new holder should announce itself

There is a detail that many descriptions leave out. Look at this order:

1. B gets token 34 and reads the value, 100.
2. A wakes up and writes 110 with token 33. The storage has not seen 34 in a write yet, so it accepts. A is told "done".
3. B writes 120, computed from the 100 it had read.

The final value is B's, but A's write was confirmed and then lost. To prevent it, let the storage see the new token **before the new holder reads**. Either the read carries the token too, or the holder's first act is a small write that only raises the number. After that, whatever the old holder does is refused.

### Name is not number

A lock record often holds a random value too. It says *who* holds the lock, so that nobody releases another's. It is not a fencing token: given `9f3c` and `41ab`, the storage cannot tell which came later. You need the random value to release safely, and the growing number to write safely.

### What fencing does not do

- It does not make several writes into one. If A had written two of five files when it froze, B finds two of five. The next holder must be able to clean up or continue.
- It does not stop effects at places that check nothing. An email server knows no tokens.

For the second case there are two aids. One is to make a repeated action harmless, the subject of the [next chapter](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md). The other is to wait. Google's Chubby can hold back a lock whose holder has disappeared, for [a period called the lock-delay](https://research.google.com/archive/chubby-osdi06.pdf), at most one minute, so that late messages can arrive first. The authors call it "imperfect but easier".

## Build it

### The freeze, three times

This program uses a real database, SQLite, as the storage. Two threads play A and B. The lease lasts 0.4 seconds and A freezes for 1 second between reading and writing. The stock is 100, A adds 10 and B adds 20. Save it as `paused.py`:

```python
import sqlite3
import tempfile
import threading
import time
from pathlib import Path

LEASE, FREEZE = 0.4, 1.0

class Locks:
    """One lock with a lease. Each grant has a larger token."""
    def __init__(self):
        self.guard = threading.Lock()
        self.owner, self.ends, self.token = None, 0, 0

    def held_by(self, owner):
        return self.owner == owner and time.monotonic() < self.ends

    def acquire(self, owner):
        while True:
            with self.guard:
                if time.monotonic() >= self.ends:
                    self.token += 1
                    self.owner = owner
                    self.ends = time.monotonic() + LEASE
                    return self.token
            time.sleep(0.02)

    def release(self, owner):
        with self.guard:
            if self.held_by(owner):     # compare, then free
                self.ends = 0

def read(path, token):
    db = sqlite3.connect(path)
    with db:                            # one transaction
        if token:
            seen = db.execute(
                "UPDATE stock SET token = ? WHERE token <= ?",
                (token, token)).rowcount
            if not seen:
                return None
        items = db.execute("SELECT items FROM stock").fetchone()[0]
    db.close()
    return items

def write(path, items, token):
    db = sqlite3.connect(path)
    with db:
        if token:                       # check and write in one step
            done = db.execute(
                "UPDATE stock SET items = ?, token = ?"
                " WHERE token <= ?", (items, token, token)).rowcount
        else:
            done = db.execute(
                "UPDATE stock SET items = ?", (items,)).rowcount
    db.close()
    return done == 1

def add(who, amount, freeze, way, locks, path):
    token = locks.acquire(who)
    fence = token if way == "fencing" else None
    items = read(path, fence)
    print(f"  {who}: token {token}, reads {items}")
    if way == "ask first":
        with locks.guard:
            mine = locks.held_by(who)
        print(f"  {who}: still mine? {mine}")
        if not mine:
            return
    time.sleep(freeze)                  # the program is frozen here
    done = write(path, items + amount, fence)
    print(f"  {who}: writes {items + amount}:",
          "done" if done else "REFUSED")
    locks.release(who)

for way in ("lease only", "ask first", "fencing"):
    print(way)
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "stock.db"
        db = sqlite3.connect(path)
        with db:
            db.execute("CREATE TABLE stock (items, token)")
            db.execute("INSERT INTO stock VALUES (100, 0)")
        locks = Locks()
        a = threading.Thread(
            target=add, args=("A", 10, FREEZE, way, locks, path))
        b = threading.Thread(
            target=add, args=("B", 20, 0, way, locks, path))
        a.start()
        time.sleep(0.1)
        b.start()
        a.join()
        b.join()
        end = db.execute("SELECT items FROM stock").fetchone()[0]
        db.close()
        print(f"  the stock is {end}")
```

```text
lease only
  A: token 1, reads 100
  B: token 2, reads 100
  B: writes 120: done
  A: writes 110: done
  the stock is 110
ask first
  A: token 1, reads 100
  A: still mine? True
  B: token 2, reads 100
  B: still mine? True
  B: writes 120: done
  A: writes 110: done
  the stock is 110
fencing
  A: token 1, reads 100
  B: token 2, reads 100
  B: writes 120: done
  A: writes 110: REFUSED
  the stock is 120
```

**Lease only.** B was told "done", and its 20 items are gone.

**Ask first.** A asked, and the answer was honestly yes. Then it froze. The result is the same.

**Fencing.** A's `UPDATE` finds no row with `token <= 1`, because B has already raised the token to 2. It changes nothing, `rowcount` is 0, and A learns that it is too late. The stock is 120. To reach the right answer, 130, A takes the lock again, reads 120 and adds 10. Nobody was given a wrong "done".

Look at three places in the code. `release` compares the owner before it frees the lock. `read` raises the token in the database before it reads, which is the announcement from above. And `write` checks and writes in one `UPDATE`.

This is a model: the lock service is an object in the same program, and `sleep` plays the freeze.

### Your turn

In the lab you build the lock service yourself, step by step: first a lock that blocks for ever, then leases, owners and tokens, then a counter that survives a restart. At the end you freeze a real process.

*Lab for this chapter: https://sanoy24.github.io/system-design-academy-site/lab/distributed-lock/index.md*

## Locks in Redis

[Redis](https://sanoy24.github.io/system-design-academy-site/redis/index.md) is a common place for a simple lock, because it is often there already. Start one to try the commands:

```bash
docker run -d --name lock-redis redis:8
docker exec -it lock-redis redis-cli
```

Two clients, with the random values `9f3c` and `41ab`:

```text
> SET lock:invoices 9f3c NX PX 30000
OK
> SET lock:invoices 41ab NX PX 30000
(nil)
> DELEX lock:invoices IFEQ 41ab
(integer) 0
> DELEX lock:invoices IFEQ 9f3c
(integer) 1
```

- `NX` sets the key only if it does not exist, and `PX` gives it 30,000 ms to live. Both are in **one command**. With `SETNX` and a separate `EXPIRE`, a crash between the two leaves a lock without an end.
- The value is random and new for each attempt. Real ones should be long: the documentation suggests 20 random bytes.
- `DELEX ... IFEQ` deletes the key only if it still has this value. It [arrived in Redis 8.4](https://redis.io/docs/latest/commands/delex/).

Why not a plain `DEL`? Suppose A is slow, its lease ends, and B takes the lock. A finishes and deletes the key. It has just released *B's* lock, and C can walk in. Reading first and then deleting has the same hole between the two commands. It must be a single step, a **compare-and-delete**. Before 8.4, that takes [a short script](https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/):

```text
if redis.call("get",KEYS[1]) == ARGV[1] then
    return redis.call("del",KEYS[1])
else
    return 0
end
```

Redis runs a script [without letting other commands in between](https://sanoy24.github.io/system-design-academy-site/redis/index.md#scripts), so this too is one step.

### Where it can fail

Everything said about leases applies here: a frozen holder does not notice the end. Two more dangers belong to Redis.

**A failover can lose the lock.** Redis copies data to its replicas *asynchronously*: it answers first and copies afterwards.

1. A takes the lock on the primary. The answer is `OK`.
2. The primary dies before the key has reached the replica.
3. The replica becomes primary. It knows of no lock.
4. B takes the lock. A and B both hold it, and neither was slow.

The Redis documentation [describes this case itself](https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/) and calls it a safety violation. A single Redis without a replica can lose a key as well, if it crashes before the write has reached the disk.

**Redis measures the TTL with the wall clock.** The same page warns that a [step in the clock](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md#two-clocks-in-every-computer) can end a lock too early.

For a lock that only saves work, none of this matters much, and a single Redis is simple and fast.

### Redlock, and an argument about it

**Redlock** is an algorithm by antirez, the author of Redis. It is meant to survive the loss of a server. It uses several Redis servers, for example five, that copy nothing to each other.

1. Note the time.
2. Ask all five for the same lock with the same random value, each with a short timeout.
3. If at least three said yes, and less time has passed than the TTL, the lock is yours.
4. It is valid for the TTL *minus* the time that step 2 took, and minus a little for clocks that run at different speeds.
5. If not, release it on all five, wait a random time, and try again.

In 2016 Kleppmann published [a critique](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html), and antirez [answered](http://antirez.com/news/101) a day later. Both are worth reading. In short:

| Point | Kleppmann | antirez |
|---|---|---|
| Frozen holder | Needs a fencing token, and Redlock produces no growing number | Every lock that ends by itself has this problem |
| Tokens | The storage must refuse old ones | If the storage can do that, you hardly need a strong lock. A random value with compare-and-set also works |
| Clocks | A jump on one server can give two holders | Clocks need only run at about the same speed. Jumps can be avoided, and Redis should use a monotonic clock |
| Delays | Safety must not depend on timing | Step 3 checks the time again, so a delay while *asking* does no harm |

Both say that a lock with a time limit cannot stop a holder that is too late. They differ on whether assumptions about time are acceptable when the data matters. For Kleppmann, Redlock is too heavy for efficiency and not safe enough for correctness. For antirez, its assumptions are realistic.

Today, the Redis page still describes Redlock and links both articles. For those who care about consistency and correctness, it [now says](https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/): "You should implement fencing tokens." It also says that this applies to any distributed locking system, and that Redis still does not use a monotonic clock for expiry.

So the choice of lock service matters less than the question that comes after it: **what does the storage do with a late write?**

## Locks in etcd

[etcd](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md#watch-a-real-cluster) keeps its keys in a Raft group. A lock that it has granted is on a majority of members, so a failover does not lose it. It offers no lock as a basic operation. It has three parts from which one is built.

- **Lease.** A client asks for a lease with a TTL and gets an ID. Keys can be attached to it. The client sends keepalives. If they stop for longer than the TTL, etcd [removes the lease](https://etcd.io/docs/v3.7/learning/api/) and deletes every key attached to it.
- **Revision.** etcd counts its changes with one number for the whole store. Each key remembers the revision at which it was made, `create_revision`, and the one at which it last changed, `mod_revision`.
- **Transaction.** "If these conditions hold, do this, else do that", as one step. The conditions can compare revisions.

### The recipe

This is what etcd's own [Go package](https://github.com/etcd-io/etcd/blob/main/client/v3/concurrency/mutex.go) does:

1. Get a lease and keep it alive in the background.
2. In one transaction: if my key does not exist, create it under the name of the lock, attached to my lease. The key's name contains the lease ID, so no two clients share one.
3. All keys under that name form a line. **The key with the lowest `create_revision` holds the lock.**
4. If that is not mine, wait until the keys in front of mine are gone. Clients use a **watch** for this: etcd tells them of a change, so they need not keep asking.
5. Check that my own key still exists. My lease may have ended while I waited.
6. To release, delete my key.

A crashed client sends no more keepalives, its lease ends, its key vanishes, and the line moves up. Nobody has to compare owners on release either: each client deletes only its own key.

Here is the line and the freeze on a real etcd. Start one:

```bash
docker run -d --name lock-etcd quay.io/coreos/etcd:v3.7.5
```

Save this as `etcd_lock.py`. It calls `etcdctl`, the command line client inside the container:

```python
import subprocess
import time

BOX = "lock-etcd"

def etcd(*args, script=None):
    done = subprocess.run(
        ["docker", "exec", "-i", BOX, "etcdctl", *args],
        input=script, capture_output=True, text=True, check=True)
    return done.stdout.split()

def transaction(condition, action, otherwise=""):
    """Runs action only if condition holds, in one step."""
    script = f"{condition}\n\n{action}\n\n{otherwise}\n\n"
    return etcd("txn", script=script)[0] == "SUCCESS"

def stand_in_line(who, seconds):
    lease = etcd("lease", "grant", str(seconds))[1]
    key = f"lock/stock/{who}"
    transaction(f'create("{key}") = "0"',
                f'put {key} "" --lease={lease}')
    return key

def waiting():
    """The keys in the line, oldest first, with their numbers."""
    keys = etcd("get", "lock/stock/", "--prefix", "--keys-only",
                "--sort-by=CREATE")
    return [(key, created(key)) for key in keys]

def created(key):
    fields = etcd("get", key, "-w", "fields")
    return int(fields[fields.index('"CreateRevision"') + 2])

a = stand_in_line("A", 5)
b = stand_in_line("B", 60)
line = waiting()
number = dict(line)
print("line:", line)
print("A holds the lock, and freezes for 8 s")
time.sleep(8)
print("line:", waiting())

print("B writes 120:", transaction(
    f'create("{b}") = "{number[b]}"', "put stock 120"))
print("A writes 110:", transaction(
    f'create("{a}") = "{number[a]}"', "put stock 110"))
print("stock:", etcd("get", "stock")[1])

etcd("put", "stock", "110")
print("A writes without the condition:", etcd("get", "stock")[1])
etcd("del", b)
```

One run. Your revision numbers will vary:

```text
line: [('lock/stock/A', 2), ('lock/stock/B', 3)]
A holds the lock, and freezes for 8 s
line: [('lock/stock/B', 3)]
B writes 120: True
A writes 110: False
stock: 120
A writes without the condition: 110
```

1. A and B stand in line. A has the lower number, so it holds the lock.
2. A sends no keepalive. Its lease of 5 seconds ends, and etcd deletes its key. B is now first.
3. B writes with a condition: "only if my lock key still exists, with the number I got".
4. A tries the same. Its key is gone, so nothing changes.
5. A then writes *without* the condition, and etcd accepts it. **Holding an etcd lock does not protect even etcd's own keys, unless the write says so.**

To stay short, the program prints the line and does not check or watch it.

### What etcd itself says about its locks

A ready command takes a lock, runs a program, and releases it:

```bash
docker exec lock-etcd etcdctl lock jobs/report -- \
  etcdctl get jobs/ --prefix --keys-only
```

It prints the holder's key, such as `jobs/report/694da2ad6bedeb17`. The [TTL is 10 seconds](https://github.com/etcd-io/etcd/blob/main/etcdctl/ctlv3/command/lock_command.go) by default, and the command renews its lease while your program runs. It does *not* stop your program if the lease is lost.

The etcd documentation is [very clear](https://etcd.io/docs/v3.7/learning/why/) about the limits. It says that the lock APIs "cannot be used as mutual exclusion mechanism by themselves", and that they are called locks "for historical reasons". What protects etcd's keys is the condition in the transaction. The lease only reduces the number of attempts that fail. For anything outside etcd, the resource must check a version number itself.

### Which number is the token?

The same page names the **revision** as the fencing token. The `create_revision` of your lock key fits: the line is served in that order, so each holder has a higher number than the one before.

There is a trap. `etcdctl lock` gives your program a variable `ETCD_LOCK_REV`. That is the store's revision when the lock was *obtained*, which can be later than the `create_revision`. In one run, clients A, B and C asked in turn, and other keys changed meanwhile. Their keys had the numbers 9, 11 and 14. Their variables said 9, 15 and 16. Each series grows, so each is usable. **Mixing them is not.** If B writes with 15 and C with its 14, the storage refuses the rightful holder.

And tokens must never go back. If you restore etcd from an old backup, the revision [falls behind](https://etcd.io/docs/v3.7/op-guide/recovery/). The restore command has an option, `--bump-revision`, to add a large number.

## Locks in ZooKeeper

**ZooKeeper** offers similar parts under other names. Its data looks like a tree of small files, called **znodes**, such as `/lock/invoices`. Like etcd it is a group of servers, an **ensemble**, that agrees on every write.

- **Session.** Each client has a session with the ensemble and keeps it alive with heartbeats. It has a timeout, like a lease.
- **Ephemeral znode.** It lives as long as the session that made it. When the session ends, the ensemble deletes it.
- **Sequential znode.** ZooKeeper adds a growing number to its name: `n-0000000000`, `n-0000000001`.
- **Watch.** A client can ask to be told when a znode changes. A normal watch [fires once](https://zookeeper.apache.org/doc/r3.9.4/zookeeperProgrammers.html), and must then be set again. Changes in between can be missed, so read the state again after each event. Since version 3.6 there are also persistent watches, which stay.
- **zxid.** Every change to the store gets a number that grows. A znode remembers the zxid that created it, its **czxid**. It also counts the changes to its data, its **version**.

Try it, with both znodes in one session:

```bash
docker run -d --name lock-zk zookeeper:3.9.7
docker exec -it lock-zk zkCli.sh
```

```text
create /lock
create -s -e /lock/n- a
create -s -e /lock/n- b
ls /lock
stat /lock/n-0000000001
```

`-s` means sequential and `-e` ephemeral. One run, shortened. The zxids and the session number vary:

```text
[n-0000000000, n-0000000001]
cZxid = 0x4
dataVersion = 0
ephemeralOwner = 0x10000c0a2870000
```

Leave with `quit` and connect again. `/lock` is there and empty: the session has ended, and its ephemeral znodes went with it.

### The recipe, and the herd

The [lock recipe](https://zookeeper.apache.org/doc/r3.9.4/recipes.html) is again a line:

1. Create an ephemeral, sequential znode under the lock's node.
2. List the children. If mine has the lowest number, I hold the lock.
3. If not, watch **only the znode just before mine**.
4. When it disappears, go back to step 2. It may have been a waiting client that crashed, and not the holder.
5. To release, delete my znode.

Why only the one before? The obvious way is that all waiting clients watch the holder. With 100 clients waiting, the release wakes all 100. One wins, and 99 go back to sleep. At the next release 99 wake up, and so on. This is the **herd effect**. To serve all 100, the ensemble sends 100 + 99 + ... + 1 = **5,050** notifications, and each one leads to another request. When each watches its neighbour, it sends **100**.

Step 1 has a trap of its own. If the connection breaks during the create, the client does not know if its znode exists. A forgotten znode of a living session would block the line. So the recipe puts a random ID in the name, and the client looks for it after it has reconnected.

### Who decides that a session is over?

[The ensemble does, and not the client](https://zookeeper.apache.org/doc/r3.9.4/zookeeperProgrammers.html). If it hears nothing for the length of the timeout, it ends the session and deletes the ephemeral znodes. The client is cut off at that moment, so nobody can tell it. It hears of the end **only when it reaches the ensemble again**.

A client therefore has two kinds of bad news:

- **Disconnected**: "I do not know." The session may still be alive. A careful holder stops its work now, and goes on if the connection returns in time.
- **Expired**: "It is over." The znodes are gone and the lock is lost. Start again with a new session.

A frozen client gets neither message until it has woken up, perhaps after its next write.

The recipe page says that at any moment no two clients *think* they hold the same lock. Take this with care. The makers of Curator, a library for these recipes, [describe the exception](https://curator.apache.org/docs/tech-note-10) in capital letters: after a long garbage collection, for a short time, "BOTH CLIENT A AND CLIENT B WILL BELIEVE THEY ARE THE LOCK HOLDER". Curator's default session timeout is 60 seconds, to make this rare.

So you need a token here too. The czxid of your lock znode is a good one, because it grows over the whole store. The number in the name is weaker: it is counted by the parent znode, so if someone deletes and recreates the parent, it starts again at 0.

## More than locks

The same parts solve the other questions from the start of the chapter.

- **Leader election.** The holder of a long-lived lock is the leader. A renews; B waits and watches. When A's key goes, B takes over. A's token is its term of office, and it must send it with every order.
- **Membership.** Each worker keeps a key attached to its lease. The list of keys is the list of living workers. It can be wrong for up to one TTL. Finding services this way is the subject of [service discovery](https://sanoy24.github.io/system-design-academy-site/service-communication/index.md).
- **Configuration.** Programs read a key and watch it. A change reaches all of them quickly, without a restart.

### Small data, few writes

A coordination service looks like a database that is always right. Why not put everything in it?

- **Every write goes through one leader** and must reach a majority. More members do not spread the writes. They give the leader more copies to send.
- **Every member holds all the data.** There is no partitioning.

The products say so themselves. etcd limits a request to [1.5 MiB and the store to 2 GiB](https://etcd.io/docs/v3.7/dev-guide/limit/) by default, and suggests at most 8 GiB. ZooKeeper allows [less than 1 MB for a znode](https://zookeeper.apache.org/doc/r3.9.4/zookeeperProgrammers.html), advises far less, and works best when there are [about ten reads for each write](https://zookeeper.apache.org/doc/r3.9.4/zookeeperOver.html).

Plan also for the hour when it is down. Nobody can renew a lease, so every leader must step down, though all of them are healthy. Reduce the damage: let programs keep their last known settings, and do not ask for a lock on every user request.

## When you need no lock

The best lock is often none. Before adding one, look for a place where the *data* can decide:

| Situation | Without a lock |
|---|---|
| Only one account per email address | A **unique constraint**. The second insert fails |
| Change a value that others change too | A **conditional update**: `WHERE version = 7` |
| Several rows in one database | A [transaction with row locks](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md) |
| Everything about one customer in order | **One owner** for each partition |
| A job that may run twice | Make it [idempotent](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md): twice gives the same as once |

The first three work because check and change are one step in one place. Files can have this too: Amazon S3 can write an object [only if the name is still free, or only if the object has not changed](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html) since you read it.

A row lock inside a transaction needs no fencing token. If the connection is lost, the database rolls the transaction back, and the late client has nothing left to commit. PostgreSQL also offers [advisory locks](https://www.postgresql.org/docs/current/explicit-locking.html), locks on a number that you choose. They end with the session or the transaction, so for something *outside* that database they have the same gap as a lease.

Where the storage can check a token, it can often check a version, and then the lock only avoids wasted work. antirez made this point. A lock with fencing earns its place when the work is long and expensive, when it touches many objects, or when one program should stay in charge for a long time.

## Worked example: four jobs, four answers

A shop runs three application servers, one PostgreSQL, one Redis, and three etcd members. The numbers are examples.

**The price cache.** When an entry expires, one server should reload it. A second reload costs one query of 50 ms. This is efficiency. Use a Redis lock with a TTL of 2 seconds, and accept the rare double.

**The nightly report.** One server computes for 40 minutes and writes a file to object storage. Take a lock in etcd with a lease of 15 seconds and renew every 5. If the server crashes, between 10 and 15 seconds of the lease are left, and then another server starts. Without renewal, both the lease and the wait would be longer than 40 minutes. For correctness, write the file under a new name and then change a row in PostgreSQL that says which file is current: `UPDATE report SET file = ?, token = ? WHERE token <= ?`. A late run leaves an unused file and changes nothing.

**Stock for each order.** 500 orders per second. A lock in etcd for each order means taking and releasing: 500 × 2 = **1,000** writes per second through one Raft leader, for data that is not even there. And *one* lock for all orders would be worse. If it is held for 20 ms, at most 1 / 0.02 = **50** orders per second get through, however many servers you add. The answer is no lock at all: `UPDATE item SET stock = stock - 1 WHERE id = ? AND stock > 0`.

**The payment run.** Every night, charge 10,000 customers through a payment provider. The provider knows nothing of our tokens, so a lock from etcd can save work but cannot be the protection. That must come from an [idempotency key](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#idempotency-keys) for each invoice, which the provider checks.

One pattern runs through all four: first ask who can refuse, then decide if a lock is still useful.

## Trade-offs

| Tool | Strong at | Weak at | Suits |
|---|---|---|---|
| Transaction in one database | Exact, nothing to add | Only data in that database; blocks others if held long | Most business data |
| One Redis | Fast, simple | Loses locks in a failover; gives no token | Saving work |
| Redlock | Survives the loss of servers | Several servers; relies on time; no token | Saving work, when one Redis is too fragile |
| etcd or ZooKeeper | Survives failover, gives growing numbers | One more system to run; few writes | Leaders, long jobs, settings |

The **TTL** is a trade too. A short one returns the lock soon after a crash, but small pauses and network trouble cost a healthy holder its lock, and each change of holder costs work. A long one is calm and slow to recover. Renewing at a third of the TTL is a common choice: two renewals can fail before the lock is lost. Whatever you choose, it changes how *often* two holders exist, and fencing decides whether that matters.

**Coarse or fine.** A **coarse-grained** lock is held for hours, such as leadership. It puts almost no load on the lock service, and a short outage of the service hardly shows. A **fine-grained** one, held for seconds or less, puts the service in the path of every request.

If you already run on one database, do not add etcd for one nightly job. A row with a holder, an end time and a counter, changed by conditional updates, is a lock service too.

## In real systems

**Google's Chubby** is a lock service. Its [paper from 2006](https://research.google.com/archive/chubby-osdi06.pdf) describes both ideas of this chapter. A holder can ask for a **sequencer**, a string with the lock's name, its mode and its generation number, and passes it to the servers it works with. They check it and refuse old ones. It was built on purpose for coarse-grained locks.

**etcd** was [tested by Jepsen](https://jepsen.io/analyses/etcd-3.4.3) in 2019. The key-value operations kept their promises. The locks did not guarantee a single holder: with leases of two seconds, five clients, and pauses every five seconds, about **18%** of confirmed updates to a set outside etcd were lost. The test also found a bug: after waiting, nothing checked that the client's own lease was still alive. That is the check in step 5 of the recipe. The report recommends the revision as a fencing token.

**Kubernetes** runs several copies of its controllers and lets only one work. It uses [Lease objects](https://kubernetes.io/docs/concepts/architecture/leases/) for the election. The [library that does it](https://github.com/kubernetes/client-go/blob/master/tools/leaderelection/leaderelection.go) says in its first lines that it "does not guarantee that only one client is acting as a leader (a.k.a. fencing)". Whoever uses it for their own program must take care of that themselves.

## Common mistakes

**Believing the lock service protects the data.** It knows who holds the lock. It does not see the writes.

**Checking the token first and writing afterwards.** Two steps leave a gap. Use one conditional write.

**Releasing with a plain delete.** A late holder removes the lock of the next one, and a third gets in.

**Measuring the lease from when the answer arrived.** The service started counting earlier. Count from just before you *sent* the request, with a monotonic clock, and stop with some time to spare.

**Continuing when the connection to the service is lost.** "I do not know" is not "it is still mine". Stop, or make sure that the storage would refuse you.

## Exercises

### 1. Follow the tokens

The storage has seen no token yet. These requests arrive in this order: write 5 with token 7, read with token 8, write 6 with token 7, write 9 with token 8, write 4 with token 8, read with token 7. Reads carry tokens and are checked. What is the answer to each, and what is the value at the end?

<details><summary>Solution</summary>

1. Write 5 with 7: accepted. The highest is 7.
2. Read with 8: accepted, returns 5. The highest is now 8.
3. Write 6 with 7: **refused**. The read has already announced the new holder.
4. Write 9 with 8: accepted.
5. Write 4 with 8: accepted. The same holder may write again.
6. Read with 7: **refused**.

The value is 4. If reads did not carry a token, step 3 would have been accepted, and the holder of token 8 would have worked with an old value.

</details>

### 2. Change the freeze

In `paused.py`, set `FREEZE` to 0.2. Predict the output of "lease only", and explain why it does not show that the program is correct. Then set it back to 1.0 and, only for the "fencing" way, let A try again when its write is refused. What should the stock be?

<details><summary>Solution</summary>

With 0.2 s, A finishes inside its lease of 0.4 s. B waits, reads 110 and writes 130. All three ways end at 130. The bug is still there. It needs a pause longer than the lease, and the test did not have one. This is why such errors pass every test and appear in production.

For the second part, call `add` again after a refusal:

```text
if not done and way == "fencing":
    return add(who, amount, 0, way, locks, path)
```

A takes the lock again and gets token 3, reads 120 and writes 130. Place the lines before `locks.release(who)`. A no longer owns the lock at that point, so there is nothing to release.

</details>

### 3. Break the token check

In `paused.py`, split the check in `write` in two for the fencing way: first `SELECT token`, compare it in Python, and only then `UPDATE stock SET items = ?` without a `WHERE`. Run it. Is the result still right? Is the program?

<details><summary>Solution</summary>

The output is the same, because A wakes up long after B has finished: the `SELECT` already sees token 2. But the program is now wrong. If A froze between its `SELECT` and its `UPDATE`, B could take the lock and write in between, and A would then overwrite it. To make it visible, move A's freeze from `add` to the place between the two statements. The stock ends at 110.

It is the same mistake as asking the lock service before writing. The question and the act must be one step.

</details>

### 4. Design the leader of a backup system

One of three machines should start a backup each hour, writing about 200 files to a file server that you can extend. A backup takes 10 minutes. Two machines writing into the same backup would ruin it. etcd is available. Describe the lock, the token, the checks, and what happens when the leader freezes for two minutes in the middle.

<details><summary>Solution</summary>

**Lock.** A key in etcd attached to a lease of, for example, 15 s, renewed every 5 s. The others watch the key before theirs.

**Token.** The `create_revision` of the leader's key, always this number and never another.

**Checks.** The file server keeps the highest token for the backup area. A new leader first sends its token alone, and the server raises the highest. Each file is then sent with the token, and the server compares and stores in one step.

**Separate work.** Each run writes into its own folder, named after the hour and the token. When all 200 files are there, one last checked step marks this folder as the backup of that hour.

**The freeze.** After at most 15 s the lease ends. The next machine takes over, announces its token, and starts in a new folder. The old leader wakes up after two minutes and sends the next file. It is refused. It stops, and stands in line again. A job removes unfinished folders later. The price is that up to 10 minutes of work are lost.

</details>

## Check your understanding

```quiz
? Client A holds a lease of 30 s and freezes for 60 s. Client B takes the lock and writes. What stops A from writing when it wakes up?
% Scenario
- The lock service, because it ended A's lease :: The service only knows about the lock. A's write goes straight to the storage.
- A itself, because it sees that its lease is over :: A frozen program sees nothing, and carries on from the line where it stopped.
+ Only the storage, if it checks a growing number :: Right. It is the last one that can refuse, and it needs a number to do so.
- The clock, if all machines use NTP :: Exact clocks do not help a program that is not looking at them.
! Who receives the late write?
@ leases

? A team adds a check: right before each write, the program asks etcd if it still holds the lock. What has changed?
- Two holders can no longer write :: The program can freeze after the answer and before the write.
+ The gap is smaller, and still there :: Yes. The fault is now rarer, and harder to find.
- Nothing at all has changed :: Many late writes are now caught, namely those where the freeze came before the check.
- The program is safe if etcd's answer is linearizable :: The answer was true when it was given. It can be out of date a moment later.
! Where can the freeze happen now?
@ check then act

? A program releases its Redis lock with `DEL lock:invoices`. What can go wrong?
% Debugging
- `DEL` fails if the key has already expired :: It returns 0 and does no harm in that case.
- Other clients may read the key while it is being deleted :: Redis runs commands one after another, so nobody sees half a delete.
- The lock stays until its TTL ends :: `DEL` removes the key at once.
+ It may delete a lock that by now belongs to somebody else :: Yes. If its own lease has ended, the key is the next holder's. Delete only if the value is still yours.
! Think of a holder that needed longer than the TTL.
@ safe release

? In a ZooKeeper lock, 50 clients are waiting. Why does each watch only the znode just before its own?
- A client may set only one watch :: It may set many.
- Watching the holder is not allowed for ephemeral znodes :: It is allowed. That is what the simple version does.
+ So that a release wakes one client and not all of them :: Yes. Otherwise 50 wake up, 49 of them for nothing, at every release.
- So that the client with the shortest work goes first :: The order is given by the sequence numbers alone.
! What happens at each release if all watch the first?
@ herd effect

? A ZooKeeper client loses its connection while it holds a lock. The session timeout is 30 s. What does it know after 5 s?
% Scenario
- That the lock is lost, because the connection is gone :: The session can survive a short break and be continued.
- That the lock is safe for another 25 s :: The ensemble counts from the last heartbeat it received, which was earlier.
- That the ensemble will send it a message at the end :: It is cut off, so no message can reach it.
+ Nothing for certain, so it should stop its work for now :: Right. It learns the truth only after it has reconnected.
! Who decides, and how would the client hear of it?
@ sessions

? In etcd, B's program sends `ETCD_LOCK_REV`, 15, with its writes. C, the next holder, sends the `create_revision` of its key, 14. What happens?
% Debugging
+ The storage refuses C, who is the rightful holder :: Yes. Each number grows on its own, but the two must not be mixed.
- Nothing, because both numbers come from etcd :: They are taken at different moments: when the key was made, and when the lock was obtained.
- B is refused, because its number is too large :: Larger numbers are accepted, and raise the highest seen.
- etcd notices the conflict and ends C's lease :: etcd does not see what is sent to the storage.
! Compare 14 with the highest number that the storage has seen.
@ etcd revisions

? Two servers must never create two accounts with the same email address. What is the best protection?
- A Redis lock on the address, with a long TTL :: It can be lost, and every program that inserts would have to use it.
- An etcd lock on the address, with a fencing token :: It works with enough care, but is far more than the problem needs.
- Checking that the address is free before the insert :: Two servers can both check before either inserts.
+ A unique constraint in the database :: Right. Check and insert are one step, for every program, with no lock service.
@ no lock needed

? A nightly job sends one text message to each of 5,000 customers through an outside provider. It holds a lease from etcd and has a fencing token. Is it safe from sending twice? What would you do?
% Design challenge
= No. The provider does not know our token, so it cannot refuse a late request from a frozen holder. The token can protect only our own storage. The lock is still useful, because it keeps two servers from doing the same work most of the time. For protection, **record each message in our database first**, under a unique key such as (campaign, customer), and send the provider an **idempotency key** made from the same values, if it supports one, so that it can recognise a repeat. If it does not, a small risk of a double message remains, and you must decide whether a double or a missing message is worse.
! Who would have to refuse the second message?
@ limits of fencing
```

## Summary

- A lock **for efficiency** saves work and may fail now and then. A lock **for correctness** protects data and may not. Decide first which one you need.
- A lock without an end is lost with its holder. A **lease** comes back by itself, and therefore a frozen holder can go on without knowing that it has lost the lock.
- Asking before the write and **renewing** in the background make this rarer. They do not prevent it.
- A **fencing token** grows with every grant. It protects only if the storage keeps the highest one and **checks it in the same step as the write**. A random value names the owner and has no order.
- In **Redis**, take the lock with `SET ... NX PX` and release it with a **compare-and-delete**. A failover can lose it, so use it to save work.
- **etcd** (leases, revisions, transactions) and **ZooKeeper** (sessions, ephemeral and sequential znodes, watches) survive a failover and give you a growing number. They too cannot protect what is outside them.
- Often a **unique constraint**, a **conditional update** or a transaction does the job without any lock.

One case has come up again and again and is still open. An email server, a payment provider or a message on its way cannot check a token. Sooner or later such a request will arrive twice, because a sender that got no answer must send it again. If we cannot prevent the second one, can we make it harmless? That is the subject of [delivery guarantees and idempotency](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md).

When you have finished, remove the containers with `docker rm -f lock-redis lock-etcd lock-zk`.

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can say for a given lock whether it is for efficiency or for correctness
I can draw the timeline in which a lease has two holders
I can explain why neither a check before the write nor a background renewal closes the gap
I can list what the storage must do for a fencing token to work
I can explain why a new holder should show its token before it reads
I can take and release a Redis lock correctly, and say how a failover loses it
I can give both sides of the argument about Redlock
I can describe the etcd lock recipe and name the number to use as a token
I can explain ZooKeeper's herd effect, and who decides that a session is over
I can name four ways to avoid a distributed lock
I finished the lab, and saw the store refuse a frozen worker
```
