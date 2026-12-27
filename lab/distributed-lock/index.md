# Lab: Build a Lock Service with Fencing

> Write a small lock service in Python: leases, owners, fencing tokens and a store that checks them. Then freeze a holder and watch what saves the data.

Source: https://sanoy24.github.io/system-design-academy-site/lab/distributed-lock/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-25.

## Objective

Build a small lock service in Python, and a store that cannot be damaged by a client that has lost its lock. You will see a lease end while its holder is frozen, watch the holder wake up and overwrite someone else's work, and then stop it with a fencing token. You write it in six steps, and tests tell you when each step is right.

## Prerequisites

- [Distributed coordination and locks](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md): read up to where it sends you here.
- [Time and clocks](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md): the difference between a wall clock and a monotonic clock.
- [Consensus and Raft](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md) helps you see what this lab leaves out: here the lock service is one process, not a group.
- You should be able to read Python with classes, threads and `with lock:`.

## The problem

A warehouse keeps the number of items in stock in a small store. Several workers change it: read the number, add to it, write it back. Two workers at the same time can lose an update, so each must hold a lock while it works.

Workers crash, and workers freeze. The lock must survive both, and so must the number.

You are given a lock service that says yes to everyone, and a store that accepts every write.

## What you need

Python 3.10 or newer and nothing else. No packages, no Docker. Everything runs on your own computer, on the address `127.0.0.1`. You need four terminal windows for the last part.

On macOS and Linux, type `python3` if `python` is not found.

## The files

Press **Download the lab** at the top of the page and unpack the ZIP file. Open your terminals in the `distributed-lock` folder it contains.

| File | What it is |
|---|---|
| [locks.py](https://sanoy24.github.io/system-design-academy-site/labs/distributed-lock/locks.py) | Your starting point, with `TODO` comments |
| [demo.py](https://sanoy24.github.io/system-design-academy-site/labs/distributed-lock/demo.py) | Three short stories, played on your code |
| [test_locks.py](https://sanoy24.github.io/system-design-academy-site/labs/distributed-lock/test_locks.py) | The tests, one group for each step |
| [server.py](https://sanoy24.github.io/system-design-academy-site/labs/distributed-lock/server.py) | Puts your lock service or your store behind HTTP |
| [worker.py](https://sanoy24.github.io/system-design-academy-site/labs/distributed-lock/worker.py) | A worker that can freeze in the middle of its work |
| [loader.py](https://sanoy24.github.io/system-design-academy-site/labs/distributed-lock/loader.py) | Lets the others use your file or the solution |
| [solution/locks.py](https://sanoy24.github.io/system-design-academy-site/labs/distributed-lock/solution/locks.py) | One possible answer. Open it after you have tried |

## Start the initial version

```bash
python demo.py
```

The third story ends like this:

```text
3. Stock is 100. A adds 10, B adds 20. A freezes
   A has token 0, reads 100, freezes
   B has token 0, writes 120
   A wakes up, writes 110
   stock is 110: B's work is lost
```

The right answer was 130. B was told that its write worked, and it has disappeared.

## How the code is arranged

- `LockService` decides who holds each lock. It keeps this in `self.held`, in memory.
- `Store` keeps the values. It never talks to the lock service. That is on purpose: a real file server or database knows nothing about your locks.
- `owner` is a name that the client chooses, new for every attempt to take a lock. `worker.py` uses a random one.
- Time comes from `self.clock()`. In real use it is `time.monotonic`. The tests and the demo pass a clock that they move by hand, so an 11-second wait takes no time. Never call `time` directly in your code.
- `load_number` and `save_number` are finished. You need them in step 6.

## Guided steps

Run all your tests with `python test_locks.py`. On the untouched starter, all 18 fail. Run one group at a time while you work, and run `python demo.py` after each step. To see the same tests pass against the answer, add `--solution`.

### Step 1: one holder

Make `acquire` return `None` when somebody holds the lock, and make `release` free it. Different names are different locks.

Two threads can call `acquire` at the same moment. If both look at `self.held` before either changes it, both get the lock. Look and change inside one `with self.guard:`.

```bash
python test_locks.py Step1OneHolder
```

**Expected behaviour:** in the first story of the demo, B is refused at once. It is also refused after 11 seconds, and it would be refused for ever. A crashed, and nobody can free its lock.

### Step 2: a lease

A **lease** is a lock with an end. Remember for each lock when it runs out: the time now plus `ttl` seconds. A lock whose time is over counts as free. The lease has ended when the clock *reaches* that moment.

Write `renew` too. A worker that needs longer asks again before the end, and the time starts afresh. After the end, the answer is `False`, even when nobody else has taken the lock. A strict rule here is easier to reason about.

You do not need a background thread that deletes old leases. Compare the times when somebody asks.

```bash
python test_locks.py Step2Lease
```

**Expected behaviour:** the first story ends well. B gets the lock after 11 seconds. Now read the second story: A releases the lock too late, and C gets it while B is still at work.

### Step 3: only the owner

`release` and `renew` must do nothing, and return `False`, unless the caller owns the lease that is in force. Compare the owner and remove the lock in one step, under the guard. If you compare first and remove later, the lock can change hands in between.

```bash
python test_locks.py Step3OnlyTheOwner
```

**Expected behaviour:** in the second story, A's release answers `False` and C is refused. The third story has not improved. The lock service made no mistake in it: when B got the lock, A's time was over. But A did not know that.

### Step 4: a token for each grant

A **fencing token** is a number that grows with every grant. Add one to `self.last_token` for each grant, and put the number in the `Grant`. Use one counter for all names. Renewing is not a new grant, so it does not change the token.

Why not use the owner's random name? It says *who*, but not *who came later*.

```bash
python test_locks.py Step4Tokens
```

**Expected behaviour:** A now has token 1 and B token 2. The stock is still wrong. A number that nobody checks protects nothing.

### Step 5: the store checks

Now change `Store`. It remembers the highest token it has seen for each key. A call with an older token raises `StaleToken`. A call with the same token is fine: one holder may read and write many times.

Two details matter.

- The check, the new highest token and the write belong inside one `with self.guard:`. Otherwise an old write can pass the check, wait, and land after a newer one.
- `read` checks and remembers as well. Suppose B reads 100 with token 2, then A writes 110 with token 1, then B writes 120. Without the check in `read`, the store has not heard of token 2 when A writes. A is told "done", and B then wipes it out.

```bash
python test_locks.py Step5Fencing
```

**Expected behaviour:** the third story ends with

```text
   A wakes up, write refused: token 1 is older than 2
   stock is 120: B's work is safe
```

The number is 120, not 130, and that is right. A was told that its write failed. It can take the lock again and add its 10 to the new number. Before, B's work was lost and nobody was told.

### Step 6: survive a restart

If the service restarts and counts from 1 again, tokens go backwards. Load the last token when the service starts. Save the new token **before** you change anything else in `acquire`. If saving fails, let the error out: nobody has received a lock.

A crash between saving and answering wastes one number. That does no harm. Tokens must grow, but they may skip.

If the file is damaged, `load_number` raises `ValueError`. Let it. A service that does not start is a problem you notice. A service that starts again at 1 is a problem you do not.

```bash
python test_locks.py Step6Restart
```

**Expected behaviour:** all 18 tests pass. Note what you did *not* save: the leases. After a restart the service has forgotten who holds what, and may give a lock away while its holder is still working. Failure scenario 3 shows what happens then.

## Run it with real processes

Start the lock service and the store in two terminals:

```bash
python server.py lock --port 8340 --file last-token.txt
```

```bash
python server.py store --port 8341
```

Start two workers in two more, the second within a few seconds of the first:

```bash
python worker.py A --add 10 --pause 12
```

```bash
python worker.py B --add 20
```

Leases last 5 seconds, and A freezes for 12. One run of the finished version printed this. The times vary:

```text
  0.1 s  A: has the lock, token 1
  0.1 s  A: reads 0
  0.1 s  A: freezes for 12 s
 12.1 s  A: write refused: token 1 is older than 2
 12.1 s  A: the lock was no longer mine
```

```text
  0.1 s  B: the lock is taken, waiting
  1.1 s  B: the lock is taken, waiting
  2.1 s  B: the lock is taken, waiting
  3.1 s  B: the lock is taken, waiting
  4.1 s  B: has the lock, token 2
  4.2 s  B: reads 0
  4.2 s  B: wrote 20
  4.2 s  B: released the lock
```

To use the solution instead of your own code, add `--solution` to both `server.py` commands.

## Test cases

| Group | It checks |
|---|---|
| Step1OneHolder | A second client is refused, release frees, one winner among 20 threads |
| Step2Lease | The lease ends on time, renewing restarts it, but not after the end |
| Step3OnlyTheOwner | A late release or a stranger's renewal changes nothing |
| Step4Tokens | Tokens grow over release, expiry and different names |
| Step5Fencing | Older tokens refused for reads and writes, per key, and the paused holder |
| Step6Restart | Tokens grow over a restart, no grant without the disk, a damaged file stops it |

The tests use a clock moved by hand, so none of them waits. The test with 20 threads can pass by luck when the guard is missing, because the bad timing is rare. Check the guard by reading your code.

## Failure scenarios to try

Keep both servers running. Say what you expect before you try each one.

1. **A crash.** Start `python worker.py A --pause 60` and stop it with Ctrl+C. Start B at once. How long does B wait, and what decides that?
2. **Asking first.** Run A again with `--pause 12 --check`, and B beside it. A asks "is it still mine?", hears yes, and then freezes. Did the question help? Could it be asked at a better moment?
3. **The lock service restarts.** Start A with `--pause 20`. Stop the lock service with Ctrl+C, start it again with the same command, and run B. B gets the lock at once, while A's lease should still be running. Two workers now believe they hold the lock. What happens to the stock, and why?
4. **The token file is lost.** Stop the lock service, delete `last-token.txt`, and start it. Run a worker. The store refuses its first read, because the new token is too old. The data is safe and nobody can work. Worse comes later: when the counter has climbed back to a number that a forgotten, frozen worker still has, the store cannot tell the two apart. How would you repair this by hand?
5. **The store restarts.** This store keeps everything in memory, so the values are gone, and the highest tokens with them. Suppose it saved only the values. Which write would it accept that it should refuse?

## Independent challenges

No steps and no solution. Write a test for each before you write the code.

1. **A lost answer.** A client asks for a lock, the service says yes, and the answer is lost. The client asks again with the same `owner` and is refused by its own lease. Give it the same grant back instead. Should the time start afresh?
2. **A quiet start.** After a restart, refuse every `acquire` until all old leases must have ended. What must you write to disk for that? What does it cost the users?
3. **A store on disk.** Save each value and its highest token together, so that a crash cannot keep one without the other. SQLite comes with Python, and one `UPDATE ... WHERE token <= ?` does the check and the write.
4. **Waiting in line.** Workers now ask once a second, and luck decides who is next. Keep a queue, and let `acquire` wait for its turn. What happens to a waiting client that has crashed?
5. **Renewal in the background.** Give `worker.py` a thread that renews every third of the `ttl`. Which pauses does it now survive? Find one after which it still loses the lock, and check that the store catches it.

## What you learned

- A lock without an end is lost with its holder. A lease comes back by itself, and that is why its holder can be wrong about it.
- Look and change in one step: for taking the lock, for releasing it, and for checking the token.
- The owner's name answers "is it mine?". The token answers "who is newer?". You need both.
- Asking before you write does not help, because the freeze can come after the answer.
- The lock service cannot protect the data alone. **The store must refuse**, and it does so without asking anyone.
- What must survive a restart is the counter. Losing a lease is a nuisance. Going back to old tokens is damage.

This service is a teaching tool. It is one process, so when it is down nobody gets a lock, and anyone who can reach it can use any name. Real systems use a group of machines that agree, such as etcd or ZooKeeper. The store still has to check.
