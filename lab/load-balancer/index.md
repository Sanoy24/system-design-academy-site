# Lab: Build a Load Balancer

> Write an HTTP load balancer in Python: headers, round robin, health checks, least connections, safe retries and draining.

Source: https://sanoy24.github.io/system-design-academy-site/lab/load-balancer/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-25.

## Objective

Build a working HTTP load balancer in Python. It will pass requests to several servers, keep away from the ones that fail, retry only when that is safe, and take a server out of service without breaking any request. You write it in six steps, and tests tell you when each step is right.

## Prerequisites

- [HTTP](https://sanoy24.github.io/system-design-academy-site/http/index.md): methods, status codes and header fields.
- [Connections, timeouts and retries](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md): what a timeout leaves unknown, and which requests may be repeated.
- [Reverse proxies and load balancers](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md): read up to where it sends you here.
- You should be able to read Python with classes and threads. A **thread** is one line of execution inside a program. Several threads run at the same time and share the same variables.

## The problem

A shop runs three copies of its web server. Users need one address. When a copy is down, they should not notice. When a copy is being updated, the requests it is working on should finish first.

You are given a balancer that does almost none of this. It accepts requests and passes every one to the first server in its list.

## What you need

Python 3.10 or newer and nothing else. No packages, no Docker, no network. Everything runs on your own computer, on the address `127.0.0.1`. You need several terminal windows. `curl` is useful for trying things by hand.

On macOS and Linux, type `python3` if `python` is not found. In Windows PowerShell, type `curl.exe` where these instructions say `curl`, because `curl` alone runs a different command there.

## The files

Press **Download the lab** at the top of the page and unpack the ZIP file. Open your terminals in the `load-balancer` folder it contains.

| File | What it is |
|---|---|
| [backend.py](https://sanoy24.github.io/system-design-academy-site/labs/load-balancer/backend.py) | A small server to balance. It can be slow or fail when told to |
| [balancer.py](https://sanoy24.github.io/system-design-academy-site/labs/load-balancer/balancer.py) | Your starting point, with `TODO` comments |
| [test_balancer.py](https://sanoy24.github.io/system-design-academy-site/labs/load-balancer/test_balancer.py) | The tests, one group for each step |
| [solution/balancer.py](https://sanoy24.github.io/system-design-academy-site/labs/load-balancer/solution/balancer.py) | One possible answer. Open it after you have tried |

## Start the initial version

In three terminals, start three backends:

```bash
python backend.py 9001
python backend.py 9002
python backend.py 9003
```

In a fourth, start the balancer:

```bash
python balancer.py 127.0.0.1:9001 127.0.0.1:9002 127.0.0.1:9003
```

In a fifth, send a few requests:

```bash
curl http://127.0.0.1:8080/
```

Every time, the answer is `127.0.0.1:9001 got GET`. The other two servers do nothing. Stop the first backend with Ctrl+C and send another request: the answer is `the backend failed`, although two healthy servers are waiting.

## How the code is arranged

- `Proxy.forward` runs once for each request, in its own thread. It reads the request, asks the `Pool` for a backend, calls `send`, and passes the answer back.
- `Pool` holds what the balancer knows about each `Backend`. Many threads use it at once.
- `send` makes one attempt on one backend.
- `check_all` runs one round of health checks. A background thread calls it every 2 seconds.
- `Admin` listens on port 8081 and drains a backend when you ask.

The balancer reads each request body completely before it contacts a backend, and reads each response completely before it answers. This protects backends from slow clients. It also means large uploads and streams do not work, which is one of the challenges at the end.

## Guided steps

Run all your tests with `python test_balancer.py`. On the untouched starter, all 17 fail. Run one group at a time while you work. To see the same tests pass against the answer, add `--solution`.

### Step 1: forward the right headers

Some header fields describe one connection, not the message. They are called **hop-by-hop**, and a proxy must not pass them on: `Connection`, every field that `Connection` names, and a few others listed in `HOP_BY_HOP`. ([RFC 9110, section 7.6.1](https://www.rfc-editor.org/rfc/rfc9110.html#section-7.6.1) has the rule.)

The backend also sees every request coming from the balancer. To tell it who really asked, add the client's address to `X-Forwarded-For`. If the request already has that field, keep the old value and add yours at the end.

Edit `without_hop_by_hop` and `forward_headers`, then run:

```bash
python test_balancer.py Step1Headers
```

**Expected behaviour:** the backend receives the same method, path, body and ordinary headers that the client sent, plus one `X-Forwarded-For`.

### Step 2: take turns

Change `Pool.acquire` so that backends take turns. This is **round robin**.

Two threads can call `acquire` at the same moment. If both read `self.turn` before either changes it, both get the same backend. Do all the reading and writing inside `with self.changed:`. Count the chosen request (`active += 1`) inside the same block.

```bash
python test_balancer.py Step2RoundRobin
```

A test with many threads cannot prove that code is safe. It may pass even without the lock, because the bad timing is rare. Check the lock by reading the code.

**Expected behaviour:** six requests go to servers 1, 2, 3, 1, 2, 3.

### Step 3: health checks

Write `check`, which asks a backend for `/health`, and `Pool.report`, which counts results. A backend becomes unhealthy after `fall` failures **in a row** and healthy again after `rise` passes in a row. Make `acquire` skip unhealthy backends.

The starting `send` cannot tell one kind of failure from another yet. Catch `OSError` and `http.client.HTTPException` in `check`.

```bash
python test_balancer.py Step3HealthChecks
```

**Expected behaviour:** restart your balancer, stop one backend, and wait a few seconds. Requests go to the other two. With all three stopped, the answer is 503.

### Step 4: least connections

When `self.algorithm` is `"leastconn"`, choose the usable backend with the fewest requests in flight. When several have the same number, take them in turn.

The count must go down when a request ends, **however** it ends. In the starter, an error returns early and the backend looks busy for ever. Use `try` and `finally`, and protect `release` with the lock.

```bash
python test_balancer.py Step4LeastConnections
```

**Expected behaviour:** while one backend is holding a slow request, new requests go to the others.

### Step 5: retry, but only when it is safe

Now teach the balancer to try another backend. The question for each failure is: could the first backend have done the work?

| What happened | Could it have acted? | What to do |
|---|---|---|
| The connection failed | No | Retry, any method |
| It hung up after receiving | Perhaps | Retry only idempotent methods, else 502 |
| It did not answer in time | Perhaps, and may still be working | Answer 504, no retry |
| It answered with a 500 | Yes, it answered | Pass the answer on |

In `send`, call `conn.connect()` on its own first and turn any failure into `ConnectFailed`. In `forward`, try at most `ATTEMPTS` backends and never the same one twice (`exclude`). If backends were tried and none answered, return 502. If there was none to try, return 503.

Refusing to retry after a timeout is a choice. A repeat of a safe request could succeed, but it also doubles the work of a system that is already slow, and the client has waited once already.

```bash
python test_balancer.py Step5Retries
```

**Expected behaviour:** stop a backend and send requests at once, before the health check notices. All of them succeed.

### Step 6: drain

**Draining** means: send nothing new to a backend, and let the requests it already has finish. Write `drain` and `undrain`, make `release` wake the waiting thread with `self.changed.notify_all()`, and make `acquire` skip draining backends.

```bash
python test_balancer.py Step6Draining
```

**Expected behaviour:** start backend 9001, make it slow, send one request, and drain it while the request is running:

```bash
curl -X POST "http://127.0.0.1:9001/_control?delay=4"
curl http://127.0.0.1:8080/
curl -X POST "http://127.0.0.1:8081/drain?backend=127.0.0.1:9001"
```

Run the second command in its own terminal, and press Enter on the third within 4 seconds. If the request went to another backend, send it again. The drain command waits, then prints `drained` just as the slow request gets its answer.

## Test cases

| Group | It checks |
|---|---|
| Step1Headers | Hop-by-hop fields removed, address appended, method, path and body unchanged |
| Step2RoundRobin | Strict turns, and fair turns with 8 threads |
| Step3HealthChecks | Failures must be in a row, a sick backend leaves and returns, 503 |
| Step4LeastConnections | A busy backend is avoided, the count falls after a failure |
| Step5Retries | Each row of the table above, and each backend tried once |
| Step6Draining | Drain waits, new requests go elsewhere, undrain |

The tests start their own backends on free ports, so your running programs do not disturb them. Some call `check_all` or `drain` directly, so keep those names.

## Failure scenarios to try

With the finished balancer and three backends running, try each one. Say what you expect first. `/_control` changes a backend while it runs.

1. **A crash.** Stop one backend with Ctrl+C and send requests at once. They succeed through retries. A few seconds later `curl http://127.0.0.1:8081/status` shows it as `healthy=False`. On Windows each retry can take about two seconds, because a refused connection is retried by the system before it is reported.
2. **A lying health check.** `curl -X POST "http://127.0.0.1:9002/_control?status=500"`. Every third request now fails, and the status page still says healthy. Why? What would you change?
3. **A hang up.** Set `drop=1` on one backend. Send GET requests, then POST requests with `curl -X POST -d pay http://127.0.0.1:8080/`. Which fail?
4. **A slow server.** Set `delay=2` on one backend and send several requests at the same time from different terminals. Compare `--algorithm roundrobin` with `--algorithm leastconn`.
5. **Too slow.** Set `delay=10`. Requests to it get 504 after 5 seconds. Does the health check remove it? Look at what `/health` does.
6. **Everything down.** Set `health=503` on all three. You get 503, even though the servers could still answer. Is that right?

## Independent challenges

No steps and no solution. Write a test for each before you write the code.

1. **Weights.** Let a backend have weight 3 and receive three times as many requests. Spread them out: `a a b a` is better than `a a a b`.
2. **Fail open.** When every backend is unhealthy, try them anyway. Say when this is better and when it is worse.
3. **Passive checks.** Remove a backend after several real requests fail, so that scenario 2 is caught. How does it get back?
4. **Slow start.** A backend that has just returned should get a small share that grows over 30 seconds.
5. **Keep connections.** Reuse connections to backends instead of opening one per request. What new failure must you handle? See [connections and timeouts](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md).
6. **Retry budget.** Allow retries only while they are less than one tenth of recent requests.

## What you learned

- A proxy does not copy bytes blindly. It decides which header fields belong to the message and adds what the next hop needs to know.
- Choosing a backend is shared state. It needs a lock, and the choice and the count must happen together.
- The balancer's view is always a little old. A dead server stays in use until checks fail, so retries cover the gap.
- A retry is safe when nothing was sent, or when the method may be repeated. A timeout gives you neither proof.
- Every count you raise must come down on every path, including the failing ones.
- Draining turns a restart from an error into a wait.

This balancer is a teaching tool. It has no TLS, no limit on how many threads it starts, no streaming, and no protection against hostile input beyond a few checks. Use a tested proxy such as HAProxy, nginx or Envoy for real traffic.
