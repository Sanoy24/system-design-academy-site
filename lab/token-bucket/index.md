# Lab: Build a Token Bucket Rate Limiter

> Write a rate limiter in Python: lazy refill in whole units, retry-after, a clock that goes back, locks, one bucket per client with safe cleanup, and a fixed window to compare.

Source: https://sanoy24.github.io/system-design-academy-site/lab/token-bucket/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-26.

## Objective

Build a rate limiter in Python that a web server can use. A **rate limiter** decides whether a client may make one more request now. You will build the **token bucket**: a count of tokens that fills at a steady rate, up to a limit, and that each request takes from. You will make it safe for threads, give every client its own bucket, and compare it with a **fixed window**, which counts requests in blocks of time.

## Prerequisites

- [Rate limiting](https://sanoy24.github.io/system-design-academy-site/rate-limiting/index.md): read up to where it sends you here.
- [Coordination and locks](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md): why two workers must not change the same value at once.
- You should be able to read Python with classes. A **thread** is one line of execution inside a program. Several threads share the same variables. A **lock** lets only one thread at a time run a piece of code.

## The problem

A service has one client that sends far more requests than the others. Each request costs work, and some cost more than others: a report is heavier than a status check. You want to allow short bursts, hold each client to a steady rate over time, and tell a refused client when to come back.

You are given a web server that already asks a limiter before it answers. The limiter says yes to everything.

## What you need

Python 3.12 or newer and nothing else. No packages, no Docker, no network. Everything runs on your own computer, on the address `127.0.0.1`. You need two or three terminal windows. The tests were run with Python 3.13 on Windows and 3.12 on Linux.

On macOS and Linux, type `python3` if `python` is not found.

## The files

Press **Download the lab** at the top of the page and unpack the ZIP file. Open your terminals in the `token-bucket` folder it contains.

| File | What it is |
|---|---|
| [limiter.py](https://sanoy24.github.io/system-design-academy-site/labs/token-bucket/limiter.py) | Your starting point, with `TODO` comments. You edit only this file |
| [server.py](https://sanoy24.github.io/system-design-academy-site/labs/token-bucket/server.py) | A small web server that uses your limiter |
| [burst.py](https://sanoy24.github.io/system-design-academy-site/labs/token-bucket/burst.py) | Sends requests and prints the answers |
| [compare.py](https://sanoy24.github.io/system-design-academy-site/labs/token-bucket/compare.py) | Sends the same traffic to a token bucket and a fixed window |
| [test_limiter.py](https://sanoy24.github.io/system-design-academy-site/labs/token-bucket/test_limiter.py) | The tests, one group for each step |
| [solution/limiter.py](https://sanoy24.github.io/system-design-academy-site/labs/token-bucket/solution/limiter.py) | One possible answer. Open it after you have tried |

## The initial version

In one terminal, start the server:

```bash
python server.py
```

In another, send eight requests:

```bash
python burst.py
```

All eight get status 200. Nothing is limited yet. Stop the server with Ctrl+C. Restart it each time you change `limiter.py`.

## The words and the rules

A bucket has three settings:

- **capacity**: the most tokens it holds, and so the largest burst.
- **refill** and **period**: it gains `refill` tokens every `period_ms` milliseconds.

A request has a **cost**, a whole number of tokens, 1 unless you say otherwise. Every `take` returns a `Decision`:

| Field | Meaning |
|---|---|
| `allowed` | `True` if the request may go on |
| `remaining` | Whole tokens left afterwards |
| `retry_ms` | 0 if allowed. Else the milliseconds to wait, or `None` if it can never pass |

Time comes from a **clock**, a function that returns whole milliseconds. The tests pass in a `ManualClock` that moves only when told to, so a test about ten minutes takes no time.

Keep the names `level`, `updated` and, in `FixedWindow`, `count`. The tests use them to make two threads meet at the worst moment.

## Guided steps

Run all the tests with `python test_limiter.py`. On the untouched starter, all 32 fail. Run one group at a time while you work. To see the same tests pass against the answer, add `--solution`.

### Step 1: spend tokens

In `TokenBucket.take`, raise `ValueError` for a cost that is not a whole number above 0. A cost of -5 would otherwise *add* tokens. If the bucket holds enough, take the tokens and allow the request. If not, refuse it and take nothing.

`level` does not count whole tokens. It counts parts: one token is `period_ms` parts. So a bucket of capacity 5 with a period of 1,000 ms starts at 5,000.

```bash
python test_limiter.py Step1Spend
```

**Expected behaviour:** a bucket of 5 allows five requests of cost 1 and refuses the sixth.

### Step 2: refill when asked

A bucket needs no timer that adds tokens. When a request arrives, work out how long it has been since the last time, and add that much. This is **lazy refill**. One timer for each of a million clients would be a lot of work for tokens that nobody is looking at.

Because of the parts, each millisecond adds exactly `refill` parts. All numbers stay whole, so nothing is lost to rounding, however often you call. Never go above the capacity. Write `_refill` and call it from `take`.

```bash
python test_limiter.py Step2Refill
```

**Expected behaviour:** after a long quiet time, the client can send a burst of `capacity` requests, and no more.

### Step 3: say when to come back

When you refuse, set `retry_ms` to the shortest wait after which the same request would pass, if the client sends nothing else. Divide the missing parts by `refill` and **round up**. A cost above the capacity can never pass, so return `None`. A client that waits and tries again for ever would be wasting its time and yours.

```bash
python test_limiter.py Step3RetryAfter
```

**Expected behaviour:** an empty bucket that gains 3 tokens a second says 334 ms, not 333.

### Step 4: a clock that goes back

Python's [`time.time` can return a lower value than before](https://docs.python.org/3/library/time.html#time.time) if the computer's clock is set back. [`time.monotonic` cannot go backwards](https://docs.python.org/3/library/time.html#time.monotonic), so `real_clock` uses it. A limiter may still be given a time from somewhere else, such as another machine.

When `now` is earlier than `updated`, add nothing, take nothing away, and **leave `updated` alone**. If you move it back, the same stretch of time is paid for twice. A refused client must then also wait for the clock to catch up: include that in `retry_ms`.

If your step 2 already compares `now > self.updated`, part of this step passes at once.

```bash
python test_limiter.py Step4ClockBack
```

**Expected behaviour:** setting the clock back and forward again gives no extra tokens.

### Step 5: threads

A web server runs `take` in many threads. Two threads can both see one token, and both take it. Put the refill, the check and the subtraction inside one `with self.lock:`. A lock around only one of them is not enough.

```bash
python test_limiter.py Step5Threads
```

These tests slow down your code between its lines and each time it reads `level`, so that the bad timing happens nearly every time. That is a way to find a race, not a proof that there is none. Read the code too.

**Expected behaviour:** 16 threads and 5 tokens give exactly 5 allowed requests.

### Step 6: one bucket for each client

In `KeyedLimiter.take`, keep a dictionary from client name to bucket, and create a bucket on a client's first request. Two threads can both find no bucket and both create one, and then the client has spent from two. Hold `self.lock` while you look up, create **and** call `bucket.take(cost)`.

```bash
python test_limiter.py Step6Clients
```

**Expected behaviour:** one client that has used all its tokens does not affect another.

### Step 7: forget idle clients safely

Every new name creates a bucket, so memory grows with every client that has ever called. Some buckets can go. The rule: **removing a bucket must never give its client extra tokens**. A new bucket starts full, so a full bucket, and only a full one, can be removed without anybody seeing a difference. Write `TokenBucket.full` and `KeyedLimiter.cleanup`.

Two traps:

- Cleanup runs in another thread. If it can remove a bucket between your lookup and your `take`, the tokens are spent from a bucket that is then thrown away. That is why step 6 holds the lock over both.
- A removed bucket forgets its `updated` time. If the clock then goes back, the new bucket refills over time that was already paid for. Give the buckets a clock that never goes back: remember the latest time you have seen, and return the larger of that and the real clock. Call it `_now` and pass `self._now` to each bucket. The price: while the clock is behind, a `retry_ms` can be too short, and the client is refused again.

```bash
python test_limiter.py Step7Cleanup
```

**Expected behaviour:** a limiter that cleans up often gives the same answers as one that never does.

### Step 8: the fixed window, to compare

Write `FixedWindow.take`. Time is cut into windows of `window_ms`. Window number `clock() // window_ms` may take `limit` requests, and the count starts at 0 in each new window. A request at exactly the start of a window belongs to the new one. Do not go back to an earlier window if the clock does. Use the lock.

```bash
python test_limiter.py Step8Window
python compare.py
```

**Expected behaviour:** with both limiters set to 5 requests in 10 seconds, `compare.py` prints:

```text
traffic             limiter         sent  passed  most in 10 s
burst               token bucket      12       5             5
burst               fixed window      12       5             5
window edge         token bucket      10       5             5
window edge         fixed window      10      10            10
steady, 1 a second  token bucket      60      34             9
steady, 1 a second  fixed window      60      31             6
1 every 2 seconds   token bucket      30      30             5
1 every 2 seconds   fixed window      30      30             5
```

Read it line by line. At the window edge, the fixed window let 10 requests through in under one second. The token bucket is not "5 in any 10 seconds" either: with a steady stream it let 9 through in one stretch of 10 seconds, the 5 it had saved and those that refilled. Its promise is a burst up to the capacity, then the refill rate.

## Test cases

| Group | It checks |
|---|---|
| Step1Spend | Capacity, cost above one, a refusal takes nothing, bad costs |
| Step2Refill | Refill with time, the cap, nothing lost with frequent calls |
| Step3RetryAfter | The wait is exactly long enough, rounded up, or never |
| Step4ClockBack | No tokens gained or lost when the clock goes back |
| Step5Threads | Many threads cannot overspend or refill twice |
| Step6Clients | Separate buckets, and only one for each client |
| Step7Cleanup | Only full buckets go, and answers never change |
| Step8Window | The limit, the edge, cost, clock and threads |

## Failure scenarios to try

With your finished limiter, start `python server.py`: 5 tokens, and 5 more every 10 seconds, so one every 2 seconds. Say what you expect before each one.

1. **A burst.** `python burst.py` gives five 200s, then three [429 Too Many Requests](https://www.rfc-editor.org/rfc/rfc6585.html#section-4) with `retry after 2 s`. The server sends that in the [`Retry-After` header](https://www.rfc-editor.org/rfc/rfc9110.html#section-10.2.3), in whole seconds. Wait for it and run `python burst.py --count 3`: one passes.
2. **A patient client.** After a minute, run `python burst.py --count 20 --every 1`. The first requests spend the saved tokens. Later, every other one passes: the refill rate.
3. **A heavy request.** `python burst.py --client bob --path report --count 3`. A report costs 3, so one passes and 2 tokens stay. Then try `--path export`, which costs 20. It gets status 400 and no `Retry-After`, because no wait would help.
4. **Two copies of the server.** Start a second one with `python server.py --port 8081`, then run `python burst.py --port 8080 --port 8081 --count 12`. Ten pass. Each copy counts alone. A shared store fixes this if the read, the check and the write happen as one step. Redis, for example, [runs a script atomically](https://redis.io/docs/latest/develop/programmability/eval-intro/).
5. **A restart.** Spend all tokens, stop the server, start it, and send again at once. All five are back: the buckets lived only in memory.
6. **Made-up names.** Run `python burst.py --client new1`, then `new2`, then `new3`. Each gets five. A client must not be able to choose its own identity. After about 10 to 15 seconds the server prints that cleanup removed buckets.
7. **The clock goes back.** Run this. The first answer says to wait 11 seconds, and the second, after the clock is forward again, allows one request:

```bash
python -c "import limiter as m; c = m.ManualClock(100000); b = m.TokenBucket(5, 1, 1000, c); b.take(5); c.now = 90000; print(b.take()); c.now = 101000; print(b.take())"
```

8. **The window instead.** Start `python server.py --algorithm window` and run `python burst.py`. Five pass, and the wait is the time to the next window, anything from 1 to 10 seconds, not 2. If your requests happen to cross into a new window, more than five pass.
9. **No lock.** Replace `with self.lock:` in `TokenBucket.take` by `if True:`. Try `burst.py`: it will almost surely look correct, because its requests come one at a time. Now run `python test_limiter.py Step5Threads`. Put the lock back.

## Independent challenges

No steps and no solution. Write a test for each before you write the code.

1. **Sliding window counter.** Keep the count of this window and the last one, and weigh the last by how much of it is still inside the past window length. Add it to `compare.py`.
2. **A leaky queue.** Instead of refusing, let requests wait and leave at a steady rate, and refuse only when the queue is full.
3. **Two limits.** Allow 10 a second *and* 100 a minute. Take from both or from neither.
4. **Many locks.** One lock serves all clients. Split the clients into 16 groups, each with its own lock. What happens to cleanup?
5. **A cap on clients.** A flood of new names fills memory before any bucket is full. What should the limiter do when it holds a million? Which answer is safe?
6. **A shared bucket.** Move `level` and `updated` into a small server of your own that both copies call. Decide what happens when it does not answer: allow or refuse?

## What you learned

- A token bucket is two numbers and a sum done on demand. No timer is needed.
- Whole units keep the arithmetic exact. Rounding the wait up keeps the promise you make to the client.
- Time is an input. A limiter must say what it does when time goes back.
- Check and spend must happen together, under one lock. So must lookup and use.
- State may be thrown away only when a fresh copy would behave the same.
- A fixed window is simple and lets twice its limit through at an edge.
- A limit kept in one process is a limit for that process only.

This limiter is a teaching tool. It forgets everything on restart, does not limit how many clients it holds, and trusts a header that anyone can write.
