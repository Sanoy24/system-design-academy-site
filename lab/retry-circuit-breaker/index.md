# Lab: Build Retries and a Circuit Breaker

> Write a small client library in Python around a flaky dependency: timeouts, backoff with jitter, a retry budget, a circuit breaker and a fallback. Count what reaches the server.

Source: https://sanoy24.github.io/system-design-academy-site/lab/retry-circuit-breaker/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-26.

## Objective

Build a small client library that calls a service which sometimes fails. It will give up on silence, retry only when that helps and is safe, keep retries from multiplying an outage, stop calling a service that is clearly unwell, and still give the user an answer. You write it in five steps. Tests tell you when each step is right, and a real server counts what your client sends it.

## Prerequisites

- [Connections, timeouts and retries](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md): unknown results, idempotency, backoff and jitter.
- [Circuit breakers, bulkheads and degradation](https://sanoy24.github.io/system-design-academy-site/containing-failure/index.md): read up to where it sends you here. Its simulation shows the three states of a breaker, and this lab uses the same words. Try it first.
- You should be able to read Python with classes, threads and functions passed as values.

## The problem

A shop asks another service for prices and takes payments through it. That service is the shop's **dependency**: something the shop needs and does not control. When it is slow, every thread of the shop that waits for it is a thread that cannot do anything else. When it is down, a shop that retries everything sends it three times the traffic, at the worst moment.

The client you are given sends one request and hopes.

## What you need

Python 3.10 or newer and nothing else. No packages, no Docker, no network. Everything runs on your own computer, on the address `127.0.0.1`. You need two terminal windows.

On macOS and Linux, type `python3` if `python` is not found. In Windows PowerShell, type `curl.exe` where these instructions say `curl`.

## The files

Press **Download the lab** at the top of the page and unpack the ZIP file. Open your terminals in the `retry-circuit-breaker` folder it contains.

| File | What it is |
|---|---|
| [dependency.py](https://sanoy24.github.io/system-design-academy-site/labs/retry-circuit-breaker/dependency.py) | The service you call. You can make it slow, down or flaky, and it counts every call |
| [shop.py](https://sanoy24.github.io/system-design-academy-site/labs/retry-circuit-breaker/shop.py) | Sends traffic through your client and reports what happened |
| [client.py](https://sanoy24.github.io/system-design-academy-site/labs/retry-circuit-breaker/client.py) | Your starting point, with `TODO` comments |
| [test_client.py](https://sanoy24.github.io/system-design-academy-site/labs/retry-circuit-breaker/test_client.py) | The tests, one group for each step |
| [solution/client.py](https://sanoy24.github.io/system-design-academy-site/labs/retry-circuit-breaker/solution/client.py) | One possible answer. Open it after you have tried |

## Start the initial version

In one terminal, start the dependency:

```bash
python dependency.py
```

In the other, send 100 price requests from 10 threads:

```bash
python shop.py
```

All 100 are `live`, and the dependency counted 100 calls. Now make it slow. In this mode it does its work at once and answers 2 seconds late:

```bash
curl -X POST "http://127.0.0.1:9100/_control?mode=slow"
python shop.py
```

Every request still succeeds, but the run takes about 20 seconds: ten threads, each stuck for 2 seconds, ten times over. With `mode=down` the dependency answers `503`, and all 100 requests are errors.

## How the code is arranged

A call goes through these layers:

- `Client.call` is what the shop uses. It will add the fallback.
- `retrying` makes one or more attempts.
- `CircuitBreaker.call` decides whether an attempt may go out, and records how it ended.
- `send` makes one HTTP exchange, and `check` turns the status into a result or an error.

Every error is a `Failed` with three facts on it. `retryable`: could another attempt succeed? `unknown`: may the work have been done? `blame`: does this show that the dependency is unwell?

No code here calls `time.sleep` or `random.random` directly. The clock, the sleep function and the random source are passed in, so the tests move time by hand. The clock is `time.monotonic`, which never goes backwards. The wall clock can be corrected while your program runs.

## Guided steps

Run all your tests with `python test_client.py`. On the untouched starter, 21 of the 27 fail. The other 6 check that something does **not** happen, so they pass before there is anything to get wrong. Keep them passing. To see all tests pass against the answer, add `--solution`.

### Step 1: a timeout, and sorting failures

In `send`, pass `timeout` to `HTTPConnection`. Without one, a server that stays silent can keep your thread for ever. Then call `conn.connect()` on its own, so that you know whether anything was sent.

Python applies this timeout to [each blocking operation on the socket](https://docs.python.org/3/library/socket.html#socket.socket.settimeout), not to the exchange as a whole.

Fill in the errors in `send` and `check`:

| What happened | `retryable` | `unknown` | `blame` |
|---|---|---|---|
| No connection | yes | no, nothing was sent | yes |
| Sent, then silence or a broken connection | yes | yes | yes |
| 500, 502, 503, 504 | yes | yes | yes |
| Other 5xx | no | yes | yes |
| 429, too many requests | yes | no | no |
| Other 4xx | no | no | no |

A `4xx` is the **caller's** mistake. The dependency did its job by saying so. If a `404` counted against it, one bad link could open the breaker for everyone.

Then write `may_repeat`. Repeating is allowed when it can help, and when it is safe: the work was certainly not done, or the method is idempotent, or the request carries an `Idempotency-Key`. A `POST` whose result is unknown, without a key, is never sent again.

```bash
python test_client.py Step1Sorting
```

**Expected behaviour:** against the slow dependency, `python shop.py` now ends in about 5 seconds, with 100 errors that say `no answer in time`.

### Step 2: backoff, jitter and a deadline

Write `backoff`: the wait doubles with each retry, up to a cap, and the real wait is a random part of it. This is **full jitter**, explained in [connections and timeouts](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md).

Then write the loop in `retrying`. It has three limits:

- at most `attempts` tries;
- a **deadline** for the whole request: each attempt's timeout is no longer than the time left;
- no pause that would end past the deadline.

When it gives up, it raises the last error.

```bash
python test_client.py Step2Backoff
```

**Expected behaviour:** with the dependency down, `python shop.py` shows 100 errors and `calls=300`.

### Step 3: a retry budget

Three attempts per request still means three times the load in an outage. A **retry budget** limits retries to a share of all requests. Each request earns `percent` hundredths of a retry, and each retry spends a whole one. Savings are capped, so that a quiet week cannot pay for a storm. Google describes a [limit of three attempts per request together with a budget of 10% per client](https://sre.google/sre-book/handling-overload/).

Write `deposit` and `withdraw`, both under the lock, and use the budget in `retrying`.

```bash
python test_client.py Step3Budget
```

**Expected behaviour:** the same run now shows `calls=110`.

### Step 4: the circuit breaker

The breaker has three states, as in the chapter's simulation:

- **Closed:** calls pass. It keeps the last 10 results. With at least 5 of them, and 50% or more failed, it opens.
- **Open:** every call is refused at once with `Refused`. After 5 seconds, the next call to arrive makes it half-open.
- **Half-open:** 3 trial calls may pass. Further calls are refused. One failed trial opens it again, and the wait starts again. Three successes close it, with an empty window.

Write `admit`, `record` and `call`. Four things are easy to get wrong:

1. **Threads.** Many callers can arrive in the same instant. Checking the state and taking a trial place must happen under one lock. Do not hold the lock while the call itself runs.
2. **Trials that prove nothing.** A `404`, or a bug that raises `ValueError`, is neither success nor failure. The trial must give its place back, or three of them leave the breaker half-open for ever. Use `try` and `finally`.
3. **Late results.** A call sent while closed may finish after the breaker has opened or become half-open. This breaker ignores it: `admit` returns the number of the current state, the **permit**, and `record` compares it.
4. **The caller's mistakes.** Only an error with `blame` is a failure.

```bash
python test_client.py Step4Breaker
```

The thread test slows the clock down to make a missing lock show. A test with threads still cannot prove that code is safe, so read your lock too.

Libraries differ on these choices. resilience4j judges the half-open state [by the failure rate of the trial calls](https://resilience4j.readme.io/docs/circuitbreaker), and its [state machine records results that arrive after a change](https://raw.githubusercontent.com/resilience4j/resilience4j/master/resilience4j-circuitbreaker/src/main/java/io/github/resilience4j/circuitbreaker/internal/CircuitBreakerStateMachine.java).

### Step 5: put it together, in the right order

In `Client.call`, wrap the parts like this:

```text
fallback ( retry ( breaker ( one exchange ) ) )
```

**The breaker goes inside the retry.** It then sees every attempt, so it counts what the dependency really experienced. When it refuses, `retrying` gets a `Refused` that is not retryable, and stops at once: no pause, no further tries. A refusal made no call, so it is not counted as a failure either.

With the breaker **outside** the retry, it would see one result for each request. Five failed requests, up to 15 calls, would be needed to open it, retries already under way would continue after it opened, and each half-open trial could make three calls. That order is not wrong everywhere, but it protects the dependency less. In its Spring integration, resilience4j uses the same order as this lab by default, [with retry outside the breaker](https://resilience4j.readme.io/docs/getting-started-3), and lets you change it.

The **fallback** goes outside everything. A fallback is a lesser answer that is still useful: here, "price on request". Return it when the dependency is at fault (`retryable`, or `Refused`), and only if the caller gave one. A `404` must reach the caller as an error. A payment gets no fallback: the shop must not say "paid" when it does not know.

```bash
python test_client.py Step5Together
```

**Expected behaviour:** with the dependency down, `python shop.py` shows 100 `fallback` and only about 10 to 15 calls.

## Test cases

| Group | It checks |
|---|---|
| Step1Sorting | The timeout ends a silent call, what each failure proves, what may be repeated |
| Step2Backoff | Capped and jittered waits, limits on attempts and time, no unsafe retry |
| Step3Budget | One retry for ten requests, a cap on savings, 110 calls for 100 requests in an outage |
| Step4Breaker | Minimum calls and exact threshold, trials, late results, 20 threads for 3 places |
| Step5Together | The order of the layers, refusals, when the fallback is used |

Step 1 uses a real socket and a real timeout. The other steps use a clock that the test moves.

## Failure scenarios to try

Use your finished client, or add `--solution`. Say what you expect before each one. The dependency keeps running, and `shop.py` sets its counts to zero at the start of every run. Change its mode with:

```bash
curl -X POST "http://127.0.0.1:9100/_control?mode=down"
```

The flags `--attempts 1`, `--no-budget` and `--no-breaker` switch parts off. The numbers below are from runs on one computer with 100 requests and 10 threads. Counts marked "about" change from run to run, because threads do not run in the same order each time. Times will differ on your computer.

**1. An outage.** `mode=down`.

| Flags | Calls the dependency counted |
|---|---|
| `--attempts 1 --no-budget --no-breaker` | 100 |
| `--no-budget --no-breaker` | 300 |
| `--no-breaker` | 110 |
| none, everything on | about 10 to 15 |

The last row is not 5, although 5 failures open the breaker: the first ten calls were already on their way.

**2. A slow dependency.** `mode=slow`. This is the one that hurts.

| Flags | Calls | Whole run |
|---|---|---|
| `--no-budget --no-breaker` | 300 | about 17 s |
| `--no-breaker` | 110 | about 6 s |
| none, everything on | about 10 to 15 | about 1 s |

All three answer with 100 fallbacks. The difference is how long your threads were held, and how much work you added to a service that was already struggling.

**3. A flaky dependency.** `mode=flaky` fails every third call. Run with `--no-breaker`. With `--attempts 1`, 34 users get the fallback. With retries and `--no-budget`, only a few do (2 to 4 in the sample runs), at the cost of about 145 calls. With the budget, about 27 do, for 110 calls. A budget gives up some requests that a retry would have saved. That is the price of a limit on load.

**4. A nervous breaker.** Still flaky, now with everything on. Only a third of the calls fail, below the threshold of half. Run `python shop.py` many times. The breaker sometimes opens anyway, and then most users get the fallback. It judges a handful of results that arrive close together, and by chance three of the first five can be failures. In 30 runs on one computer it opened once on Windows and 21 times on Linux. With `--threads 1` it stayed closed. Change `minimum` and `window` in your breaker to 20 and 40 and try again. resilience4j's default is to [wait for 100 calls](https://resilience4j.readme.io/docs/circuitbreaker).

**5. Down and back again.** Set `mode=healthy`, then run `python shop.py --watch 30`, which asks once every half second. In the other terminal, switch to `down` after a few seconds, and to `healthy` about 10 seconds later. You see the breaker open, the dependency's count stand still, one trial about every 5 seconds, then `half-open`, and `closed` after the third success. Users get the fallback for a while after the dependency has recovered. Why, and what sets how long?

**6. A crash.** During `--watch`, stop the dependency with Ctrl+C. Now no connection can be made, and the count shows `?`. On Windows a refused connection takes about 2 seconds to be reported, so your 0.5 second timeout ends it first.

**7. The caller's mistake.** `mode=healthy`, then `python shop.py --item kiwi`. There is no such item: 100 errors with `status 404`, 100 calls, and the breaker stays closed.

**8. A payment with an unknown result.** `mode=slow`, then:

```bash
python shop.py --charge --requests 10 --no-breaker --no-budget
python shop.py --charge --key --requests 10 --no-breaker --no-budget
```

Both runs end with 10 errors, `no answer in time`. The first shows `calls=10 charges=10`: the money moved, the shop does not know, and it rightly did not try again. The second shows `calls=30 charges=10`: with a key, three attempts are safe, because the dependency pays each key once.

## Independent challenges

No steps and no solution. Write a test for each before you write the code.

1. **Slow calls count.** Let the breaker treat a success that took longer than a limit as a failure.
2. **A recent window.** The budget is a savings account with a cap, so old requests can still pay for a retry now. Compare retries with the requests of the last 10 seconds instead.
3. **Retry-After.** When a `429` or `503` carries this header, wait as long as it says, if the deadline allows.
4. **A bulkhead.** Allow at most 5 threads inside the dependency at once, and refuse the rest at once. The chapter explains why.
5. **A true deadline.** A server that sends one byte every 0.4 seconds never trips a 0.5 second timeout. Prove it, then fix it.
6. **One breaker for each endpoint.** Prices can be healthy while payments fail. Decide what shares a breaker.

For what a server can do when it is the one overloaded, see [load shedding, adaptive concurrency limits and metastable failure](https://sanoy24.github.io/system-design-academy-site/async-overload/index.md).

## What you learned

- A timeout turns a stuck thread into an error you can handle. It does not tell you whether the work was done.
- Retry only what can succeed and is safe to repeat. A key makes a payment safe to repeat.
- Retries without a budget multiply an outage.
- A breaker protects both sides: your threads stop waiting, and the dependency stops receiving.
- The order of the layers changes what each one sees.
- A breaker is shared state with real edge cases: late results, trial places, and errors that prove nothing.

This client is a teaching tool. It opens a new connection for every call, has one breaker for everything, and keeps its budget in one process. Use a tested library for real traffic.
