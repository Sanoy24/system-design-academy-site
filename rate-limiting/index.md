# Rate Limiting Algorithms

> Token bucket, leaky bucket, fixed window, sliding log and sliding window compared: how far each exceeds its limit, and sharing one across servers.

Source: https://sanoy24.github.io/system-design-academy-site/rate-limiting/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> A limit counted on each server grows with every server you add. Count in one place, and decide what happens when that place is down.

A company gives each customer an API that may be called 100 times a minute. The check is simple: each server counts the requests of each customer and refuses the hundred and first. In testing, with one server, it works.

In production there are eight servers. One customer sends 800 requests in a minute and every one is accepted, because no server saw more than 100. Then the autoscaler adds eight more servers, and the same customer may now send 1,600. The limit changes with the weather of your own infrastructure.

So the team moves the counters into one shared store, and finds that thirty requests arriving together all read the same number and all pass. Counting is easy. Counting correctly, quickly, for many clients at once, across many machines, is the subject of this chapter.

## What you will learn

By the end of this chapter you should be able to:

- Choose what to limit: whose requests, in what unit, over what time.
- Explain token bucket, leaky bucket, fixed window, sliding log and sliding window counter, and predict what each does to a burst.
- Say how far each algorithm can exceed its stated limit.
- Tell a refused client when to come back.
- Share a limit between many servers without a race between reading and writing.
- Decide what happens when the limiter's store is down.

You need [stateless scaling](https://sanoy24.github.io/system-design-academy-site/stateless-scaling/index.md) and [distributed locks](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md). The programs use [Redis](https://sanoy24.github.io/system-design-academy-site/redis/index.md).

## Start with a ticket machine

A swimming pool lets people in through a turnstile. The manager does not want more than a certain number each hour. One way is a box of tokens at the door: each swimmer takes one, and an attendant drops a new token in every minute. If nobody comes for a while, tokens pile up, but the box only holds so many. A group of friends can walk in together if the box is full. A steady crowd gets in at the rate the attendant works.

Another way is a tally sheet that is thrown away on the hour. It is simple, and people who learn the rule arrive at five to the hour and again at five past.

The comparison is weak in one way. A pool has one door. Your service has many, each with its own attendant, and they cannot see each other's boxes unless you give them something to share.

## Why limit at all

A **rate limiter** decides whether a caller may perform one more action now. It is used to:

- **Protect the service.** One client in a loop should not take the capacity of everyone else.
- **Share fairly.** [A large tenant](https://sanoy24.github.io/system-design-academy-site/hot-spots/index.md) must not crowd out small ones.
- **Control cost.** Each call to a paid model, SMS service or email provider costs money.
- **Respect another system's limit.** A consumer that calls a partner must stay under the partner's quota.
- **Slow down guessing**, such as passwords or coupon codes. Attacks need more than a counter, as [abuse prevention](https://sanoy24.github.io/system-design-academy-site/abuse-ddos/index.md) explains.

A rate limiter is not the whole answer to overload. It judges one caller. It does not know that the database is slow today, and a thousand polite callers can still be too many. Refusing work because **the system** is in trouble is [load shedding](https://sanoy24.github.io/system-design-academy-site/async-overload/index.md).

### Choose the key, the unit and the place

Every limit says: *this* **key** may spend *this many* units in *this much* time.

**The key** says who is counted. An API key or account is best, because you know who it is. An IP address is all you have before login, and it is rough: a whole office can share one address, and one attacker can use thousands. Behind a proxy, take the address from [a header only your own proxy can set](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md#who-is-the-client-now).

**The unit** is usually a request, but requests differ. A report may cost 100 times as much as a status check. Give each request a **cost** and limit the cost.

**The place** is often [the API gateway](https://sanoy24.github.io/system-design-academy-site/api-gateways/index.md#rate-limiting-at-the-edge), which sees every outside request and can refuse before any service does work. Limits that need business knowledge ("3 password resets an hour") belong in the service.

Real systems usually have several limits at once: per user, per tenant, per expensive endpoint and one for the whole API. A request passes only if **all** of them allow it.

## Five algorithms

Take one example limit: **5 requests in 10 seconds**. What does that mean for twelve requests in one second? The algorithms disagree.

### Token bucket

A **token bucket** holds up to `capacity` tokens and gains them at a steady rate, here 5 every 10 seconds, or one every 2 seconds.

1. A new client starts with a full bucket.
2. A request takes one token (or as many as its cost).
3. If there are not enough, the request is refused.
4. Tokens come back with time, never beyond the capacity.

You do not need a timer that adds tokens. Store two numbers, the tokens and the time they were last counted. On each request, add `elapsed x rate`, cap it, and then decide. This is **lazy refill**, and it means an idle client costs nothing.

The two settings mean different things. The **rate** is what a client can sustain. The **capacity** is the largest burst. In any stretch of 10 seconds, a client can get at most about `capacity + 5` requests: the saved tokens plus those that arrive meanwhile. With capacity 5 that is nearly **twice** the figure in "5 per 10 seconds". Say which you mean in your documentation.

### Leaky bucket, two meanings

The name covers two different things, and confusing them causes surprises.

**As a meter**, each request pours water into a bucket that leaks at a steady rate. A request that would overflow it is refused. This is the token bucket seen upside down: water level is capacity minus tokens. It allows the same bursts.

**As a queue**, requests wait in a line of limited length, and leave it at a steady rate, one every 2 seconds here. A request that finds the line full is refused. The work behind the limiter sees a smooth stream, however uneven the arrivals. The price is **delay**: a request may wait 10 seconds, and its sender may have [given up](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md) by then, so the work is done for nobody.

Use the queue to protect something that cannot take bursts, or to pace your own calls to a partner. Use a meter for requests that a person is waiting on.

### Fixed window

Cut time into **windows** of 10 seconds: 0 to 10, 10 to 20, and so on. Count the requests in the current window and refuse the sixth. A request at exactly 10.0 s belongs to the new window.

It needs one counter for each key, and the counter can be deleted when the window ends. Its flaw is at the boundary. Five requests at 9.9 s and five at 10.0 s are all accepted, **ten in a tenth of a second**, because they fall in two windows. In general, up to twice the limit can pass in any short stretch across a boundary.

### Sliding log

Keep the **time of every accepted request**. To decide, drop times that are 10 seconds old or more, and accept if fewer than 5 remain. A time logged at 9.5 s stops counting at exactly 19.5 s.

It is exact: no stretch of 10 seconds ever holds more than 5. The price is memory and work in proportion to the limit. With 100,000 clients, each allowed 1,000 requests an hour, the logs can hold 100 million times. At 8 bytes each that is 800 MB before any overhead.

### Sliding window counter

Keep two counters, for the current fixed window and for the previous one. Then **estimate** how many requests fell in the last 10 seconds. If the current window is 30% over, the last 10 seconds still overlap 70% of the previous window:

```text
estimate = previous x (1 - part of current window elapsed) + current
```

Accept if the estimate plus one is at most the limit. With a previous count of 5, 2 s into the window, the estimate is `5 x 0.8 + current`, so one request fits.

It uses two numbers for each key and has no sharp boundary. But it assumes that the previous window's requests were **spread evenly**. When they came all at the end, the estimate fades them out too soon and lets more through than the limit. When they came at the start, it refuses requests that a log would accept.

### Watch them

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/rate-limiting/*

Keep **Limit in 10 s** at 5 and **Counting** at One shared unless told otherwise. Write your prediction, then press **Run traffic**. To follow one exact story, press **Reset**, then **Step** once for each event instead of Play. Changing a setting resets the run.

1. **Token bucket**, capacity 5, traffic **Bursts**. Two bursts of 12 arrive, 20 seconds apart. How many pass?
2. The same with capacity 10. What changes, and what does it risk for the server behind?
3. **Leaky queue**, 5 places, **Bursts**. How many pass, and how far apart do they reach the API?
4. **Fixed window**, traffic **Window edge**. How many pass, and within how long?
5. **Sliding log** and then **Sliding counter**, both with **Window edge**. Which one breaks the limit, and why?
6. **Token bucket**, capacity 5, **Bursts**, with **Counting** set to **Two copies**. Predict before you run.

<details><summary>What you should see</summary>

1. 10 pass and 14 are refused: 5 from each burst.
2. 20 pass and 4 are refused. The server behind must now take 10 at once.
3. 12 pass, one every 2 seconds, and 12 are refused.
4. 10 pass and 2 are refused, and the 10 pass within 1 second.
5. The log passes 5 and refuses 7. The counter passes 7, above the limit, because it assumes the previous window was even.
6. 20 pass and 4 are refused. Each copy has its own bucket, so the client got twice its limit.

</details>

## Telling the client

A refusal should help the client behave well. HTTP has status [`429 Too Many Requests`](https://www.rfc-editor.org/rfc/rfc6585.html), whose response may include a `Retry-After` header saying how long to wait, and must not be stored by a cache. [`Retry-After`](https://www.rfc-editor.org/rfc/rfc9110.html) is a date or a whole number of seconds, so round a wait of 10 ms up to 1.

```text
HTTP/1.1 429 Too Many Requests
Retry-After: 2
Content-Type: application/json

{"error": "rate_limited", "detail": "5 requests in 10 seconds"}
```

Clients also like to know how much is left **before** they are refused. Many APIs use headers such as `X-RateLimit-Remaining`, which are a convention, and whose meaning differs between APIs. For example, [GitHub's `x-ratelimit-reset`](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) is a clock time in seconds since 1970, while others send seconds to wait.

The IETF is standardizing two fields, `RateLimit-Policy` and `RateLimit`. On 26 December 2026 this is [still an Internet-Draft, not an RFC](https://datatracker.ietf.org/doc/draft-ietf-httpapi-ratelimit-headers/) (version 12, dated November 2026), and names have changed between versions. In version 12 it looks like this:

```text
RateLimit-Policy: "default";q=100;w=60
RateLimit: "default";a=50;w=30
```

The first says the quota is 100 per 60 seconds. The second says 50 are available over the next 30 seconds. The draft warns that a positive number is no guarantee that the next request will be served.

A well-behaved client waits at least as long as `Retry-After` says, adds a little [random jitter](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#jitter) so that thousands of clients do not return together, and gives up after a few attempts. A limiter must assume that some clients will not. Refusing is cheap, not free.

## Many servers, one limit

With `N` servers each counting alone, a client can get up to `N` times the limit. There are several ways out.

| Approach | How it works | What it costs |
|---|---|---|
| Shared store | Every decision asks one store | A round trip and a dependency |
| Split the limit | Each of N servers allows limit / N | Wrong when load is uneven |
| Borrow in batches | Take 10 tokens at a time | Unused tokens sit idle |
| Route by key | One server handles each client | Hot clients, moves on scaling |
| Count locally, sync later | Share totals every second | Overshoot between syncs |

**Splitting** a limit of 100 between 8 servers gives 12 each, 96 in total. A client whose [open connection](https://sanoy24.github.io/system-design-academy-site/stateless-scaling/index.md#spreading-the-load) keeps it on one server gets only 12. And each server must learn the current `N` as the fleet changes.

**Batches** cut calls to the store by about ten. With 8 servers and batches of 10, up to 80 tokens can be stranded on servers that the client is not using, so small limits become unreliable.

**Routing by key** with [consistent hashing](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md) keeps the counter in one server's memory with no store at all. That server's restart forgets the counts, and a very busy client is a [hot key](https://sanoy24.github.io/system-design-academy-site/hot-spots/index.md).

**Late syncing** can, in the worst case, let every server admit the full limit before it hears of the others. It suits large limits where a rough answer is enough.

### The shared store, and its race

The usual choice is Redis. The naive code reads the count, compares it and writes the new count. Between the read and the write, other servers do the same.

```mermaid
sequenceDiagram
  participant A as Server A
  participant R as Redis
  participant B as Server B
  A->>R: GET count, answer 9
  B->>R: GET count, answer 9
  A->>R: SET count 10
  B->>R: SET count 10
```

1. The limit is 10 and 9 requests have been counted.
2. Both servers read 9 and decide that one more fits.
3. Both write 10. Two requests passed, one was counted.

This is the [lost update](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md) again. A lock around it would work, at the price of more round trips and every problem of [distributed locks](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md). It is better to make the read and the decision **one operation** inside the store.

**For a fixed window**, `INCR` adds one and returns the new value [atomically](https://sanoy24.github.io/system-design-academy-site/redis/index.md). No two callers get the same number. But the counter needs an expiry, and calling `EXPIRE` as a second command leaves a gap. If the program dies between them, the key **never expires**, and that client is refused for ever once it reaches the limit. The [`INCR` documentation](https://redis.io/docs/latest/commands/incr/) describes this leak and fixes it with a script. Redis 8.8 also added [`INCREX`](https://redis.io/docs/latest/commands/increx/), one command that increments, respects an upper bound and sets an expiry only if there is none.

**For a token bucket**, several values must be read, computed and written together. A **Lua script** does this: [Redis guarantees its atomic execution](https://redis.io/docs/latest/develop/programmability/eval-intro/), and no other command runs in the middle. The same guarantee means a slow script blocks everyone, so keep it short. Pass every key it touches as a key argument. In [Redis Cluster](https://sanoy24.github.io/system-design-academy-site/redis/index.md) they must also be in the same hash slot.

### Whose clock?

Refill depends on the time since the last request. If each application server sends its own time, two servers whose [clocks](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md) differ by 2 seconds corrupt the bucket: one writes a time in the future, and the next sees no time passed, or too much.

Ask the store instead. A script can call [`TIME`](https://redis.io/docs/latest/commands/time/), so all decisions use one clock. (Replicas receive the writes a script made, not the script itself, in [Redis 7.0 and later](https://redis.io/docs/latest/develop/programmability/eval-intro/), so a changing clock does not make them disagree.) That clock can still jump, on a time correction or a failover to another machine. Clamp negative elapsed time to zero. A jump forward can at worst refill a bucket to its capacity.

The shared store is not durable bookkeeping either. Redis replication is [asynchronous](https://sanoy24.github.io/system-design-academy-site/redis/index.md), so after a failover the newest counts may be gone and a client gets a little extra. That is fine for protecting a service. It is not fine for billing.

### When the store is down

Your limiter now sits on the path of every request. If its store is slow or gone, you must have decided in advance.

- **Fail open**: let requests through. The service stays up, unprotected. [Stripe advises this](https://stripe.com/blog/rate-limiters) for its limiters: catch errors so that a bug or a Redis outage does not block requests.
- **Fail closed**: refuse them. Right when passing is the greater harm, such as login attempts or calls that cost money. It turns a store outage into your outage.
- **Fall back to local limits**: each server applies a rough limit of its own, such as limit / N. Protection stays, accuracy goes.

In every case put a **short timeout** on the call. A limiter that waits a second for its store adds a second to every request, which is worse than either answer. Alert when the fallback is used, because an open limiter looks exactly like a quiet day.

## Build it

### Five algorithms, one stream

Save this as `five_limiters.py`. It uses the same traffic and the same boundary rules as the visualizer, with times in whole milliseconds so that nothing is rounded.

```python
WINDOW = 10_000            # ms: the limit is "so many in 10 s"
LIMIT, SIZE = 5, 5         # requests per window; capacity or places


def token_bucket(times):
    level, last = SIZE * WINDOW, 0     # one token = WINDOW units
    for t in times:
        level = min(SIZE * WINDOW, level + (t - last) * LIMIT)
        last = t
        if level >= WINDOW:
            level -= WINDOW
            yield t


def leaky_queue(times):
    gap, free, leaves = WINDOW // LIMIT, 0, []
    for t in times:
        if sum(1 for x in leaves if x > t) < SIZE:   # a place?
            start = max(t, free)
            free = start + gap
            leaves.append(start)
            yield start        # it reaches the API later, not now


def fixed_window(times):
    window, count = 0, 0
    for t in times:
        if t // WINDOW != window:
            window, count = t // WINDOW, 0
        if count < LIMIT:
            count += 1
            yield t


def sliding_log(times):
    log = []
    for t in times:
        log = [x for x in log if x > t - WINDOW]
        if len(log) < LIMIT:
            log.append(t)
            yield t


def sliding_counter(times):
    window, count, previous = 0, 0, 0
    for t in times:
        now = t // WINDOW
        if now != window:
            previous = count if now == window + 1 else 0
            window, count = now, 0
        left = WINDOW - t % WINDOW     # part of previous window
        if previous * left + (count + 1) * WINDOW <= LIMIT * WINDOW:
            count += 1
            yield t


def most_in_window(passed):
    return max(sum(1 for x in passed if t - WINDOW < x <= t)
               for t in passed)


burst = [1000 + 100 * i for i in range(12)]
TRAFFIC = {
    "bursts": burst + [t + 20_000 for t in burst],
    "window edge": [9500 + 100 * i for i in range(10)]
                   + [12_000, 14_000],
    "steady, 1 a second": [1000 * i for i in range(1, 31)],
}

for name, times in TRAFFIC.items():
    print(f"{name}: {len(times)} requests")
    print(f"  {'algorithm':<17}{'passed':>6}{'refused':>8}"
          f"{'most in 10 s':>14}")
    for limiter in (token_bucket, leaky_queue, fixed_window,
                    sliding_log, sliding_counter):
        passed = list(limiter(times))
        print(f"  {limiter.__name__:<17}{len(passed):>6}"
              f"{len(times) - len(passed):>8}"
              f"{most_in_window(passed):>14}")
```

```text
bursts: 24 requests
  algorithm        passed refused  most in 10 s
  token_bucket         10      14             5
  leaky_queue          12      12             5
  fixed_window         10      14             5
  sliding_log          10      14             5
  sliding_counter      10      14             5
window edge: 12 requests
  algorithm        passed refused  most in 10 s
  token_bucket          7       5             7
  leaky_queue           8       4             5
  fixed_window         10       2            10
  sliding_log           5       7             5
  sliding_counter       7       5             7
steady, 1 a second: 30 requests
  algorithm        passed refused  most in 10 s
  token_bucket         19      11             9
  leaky_queue          20      10             5
  fixed_window         16      14             6
  sliding_log          15      15             5
  sliding_counter      14      16             5
```

`most in 10 s` is the largest number that reached the API in any 10 seconds.

- **Bursts** that are far apart look alike for four algorithms. The queue passes one more in each burst, the one it serves at once before its five places fill, and delays the others.
- **The window edge** separates them. The fixed window lets 10 through. The log holds 5. The counter holds less than 10 but more than 5.
- **Steady traffic** at twice the allowed rate shows the long run. The token bucket first spends its savings, so one 10-second stretch holds 9. The sliding counter is here **stricter** than the log: 14 against 15.
- **The queue's numbers are departures.** They never exceed 5 in 10 seconds, but some of those requests waited up to 10 seconds.

### A shared limit in Redis

Start a server that you can delete afterwards:

```bash
docker run -d --name rate-redis -p 127.0.0.1:6379:6379 redis:8
```

Save this as `shared_counter.py`. Thirty threads, each with its own connection, stand in for requests arriving at different servers. A **barrier** holds them until all are ready. In `get_then_set` it sits between the read and the write, which forces the unlucky timing that production produces now and then. `INCREX` needs Redis 8.8 or newer.

```python
import os
import socket
import threading

PORT = int(os.environ.get("REDIS_PORT", "6379"))


class Redis:
    def __init__(self, port=PORT, timeout=10):
        address = ("127.0.0.1", port)
        self.sock = socket.create_connection(address, timeout)
        self.file = self.sock.makefile("rb")

    def __call__(self, *args):
        out = f"*{len(args)}\r\n"
        for a in map(str, args):
            out += f"${len(a.encode())}\r\n{a}\r\n"
        self.sock.sendall(out.encode())
        return self.read()

    def read(self):
        line = self.file.readline()[:-2].decode()
        kind, rest = line[0], line[1:]
        if kind == "-":
            raise RuntimeError(rest)
        if kind == ":":
            return int(rest)
        if kind == "*":
            return [self.read() for _ in range(int(rest))]
        if kind == "$":
            if rest == "-1":
                return None
            return self.file.read(int(rest) + 2)[:-2].decode()
        return rest


LIMIT, CLIENTS = 10, 30


def get_then_set(db, together):
    used = int(db("GET", "rl:naive") or 0)
    together.wait()            # everyone has read before any write
    if used < LIMIT:
        db("SET", "rl:naive", used + 1)
        return True
    return False


def incr(db, together):
    together.wait()
    return db("INCR", "rl:incr") <= LIMIT


SCRIPT = """
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[2]) end
if n > tonumber(ARGV[1]) then return 0 end
return 1
"""


def script(db, together):
    together.wait()
    return db("EVAL", SCRIPT, 1, "rl:script", LIMIT, 60) == 1


def increx(db, together):      # needs Redis 8.8 or newer
    together.wait()
    reply = db("INCREX", "rl:increx", "UBOUND", LIMIT,
               "EX", 60, "ENX")
    return reply[1] == 1       # how much was really added


BUCKET = """
local t = redis.call('TIME')          -- the server's clock
local now = t[1] * 1000 + math.floor(t[2] / 1000)
local capacity = tonumber(ARGV[1])
local per_ms = tonumber(ARGV[2]) / 1000
local v = redis.call('HMGET', KEYS[1], 'tokens', 'at')
local tokens = tonumber(v[1]) or capacity
local at = tonumber(v[2]) or now
tokens = math.min(capacity,
                  tokens + math.max(0, now - at) * per_ms)
local allowed, wait = 0, 0
if tokens >= 1 then
  allowed, tokens = 1, tokens - 1
else
  wait = math.ceil((1 - tokens) / per_ms)
end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'at', now)
redis.call('PEXPIRE', KEYS[1], math.ceil(capacity / per_ms))
return {allowed, wait}
"""


def bucket(db, together):      # 5 tokens, 0.1 more each second
    together.wait()
    return db("EVAL", BUCKET, 1, "rl:bucket", 5, 0.1)[0] == 1


def race(method):
    together = threading.Barrier(CLIENTS)
    results = []

    def client():
        db = Redis()
        results.append(method(db, together))

    threads = [threading.Thread(target=client)
               for _ in range(CLIENTS)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    return sum(results)


db = Redis()
db("DEL", "rl:naive", "rl:incr", "rl:script", "rl:increx",
   "rl:bucket", "rl:crash")
print(f"{CLIENTS} requests at once, limit {LIMIT}")
for method in (get_then_set, incr, script, increx):
    print(f"  {method.__name__:<14} allowed {race(method)}")
print(f"  {'token bucket':<14} allowed {race(bucket)} (capacity 5)")

print("INCR, then a crash before EXPIRE")
db("INCR", "rl:crash")         # the program dies on this line
print("  seconds left on the counter:", db("TTL", "rl:crash"))

print("the store is down")
try:
    Redis(port=1, timeout=0.2)
except OSError:
    servers = 4
    print("  fail open: allow all.  fail closed: refuse all.")
    print(f"  local fallback: {LIMIT} // {servers} = "
          f"{LIMIT // servers} per server")
```

```text
30 requests at once, limit 10
  get_then_set   allowed 30
  incr           allowed 10
  script         allowed 10
  increx         allowed 10
  token bucket   allowed 5 (capacity 5)
INCR, then a crash before EXPIRE
  seconds left on the counter: -1
the store is down
  fail open: allow all.  fail closed: refuse all.
  local fallback: 10 // 4 = 2 per server
```

- **Read then write allowed all 30.** Every thread read 0. The counter ends at 1.
- **The atomic versions allowed exactly the limit**, however the threads were scheduled.
- **`-1` means no expiry.** That counter will live for ever. Note that the script above sets the expiry only when the count is 1, so it cannot repair such a key. `INCREX` with `ENX` sets one whenever it is missing.
- **The bucket's expiry** is the time to refill from empty. After that a missing key and a full bucket mean the same, so idle clients take no memory.

`INCR` and the script count refused requests too, and `INCREX` with a bound does not. For a fixed window both are safe.

When you finish, remove the server with `docker rm -f -v rate-redis`.

### Now build one

The lab builds a token bucket step by step, with a clock that you move by hand: lazy refill, request cost, retry time, threads, one bucket for each client, and the safe removal of idle ones.

*Lab for this chapter: https://sanoy24.github.io/system-design-academy-site/lab/token-bucket/index.md*

## Worked example: limits for a public API

A company sells an API. It runs on 4 to 16 autoscaled servers behind a gateway, and receives up to 5,000 requests a second. The figures are examples.

**1. What must be protected?** The database can serve about 8,000 simple requests a second, so normal load is safe, but one client retrying in a loop could use it all. Reports are 50 times as expensive. Logins invite password guessing. SMS messages cost money.

**2. Per API key: a token bucket** of 100 a second, capacity 200. Clients are programs that send in bursts, and a bucket allows a burst without raising the sustained rate. A report costs 50 tokens, so a key can run two a second. Capacity must be at least the largest cost, or that request can **never** pass.

**3. Per tenant: a second bucket** of 500 a second, capacity 1,000, because one customer may create many keys. Check both and spend from both in **one script**. Otherwise a request refused by the tenant limit has already used the key's tokens. Put the tenant ID in braces in both key names, a [hash tag](https://sanoy24.github.io/system-design-academy-site/redis/index.md), so that a cluster keeps them together.

**4. Login: a sliding log**, 5 attempts per account in 15 minutes, plus a looser one per IP address. The limit is small, so the log is small, and exactness matters. A limit per account alone lets anyone lock a victim out by guessing, so treat a tripped limit as a signal for an extra check, not only a ban.

**5. Where the state lives.** Redis, with replicas. 5,000 requests a second means 5,000 script calls, one each.

**6. Failure.** Timeout of 20 ms. General limits fall back to a local bucket on each server, refilling at `rate / 16`, sized for the largest fleet so that the sustained rate never adds up to more than the limit. Its capacity cannot be `200 / 16`, which is below the cost of a report, so keep 50 and accept that 16 servers could let a burst of 800 through. Login and SMS limits fail closed.

**7. The answer.** `429` with `Retry-After`. A bucket that refills 100 a second and lacks 50 tokens needs 0.5 s, sent as 1.

**8. Rollout.** Run the limiter in **shadow mode** first: record what it would refuse, and refuse nothing. Stripe calls this [dark launching](https://stripe.com/blog/rate-limiters). The log will show a real customer whose nightly job you were about to break.

**Left out.** A limiter run as its own service, with its own capacity and failure design, is the subject of [designing a rate limiter](https://sanoy24.github.io/system-design-academy-site/design-rate-limiter/index.md).

## Trade-offs

| Algorithm | State per key | Bursts | Main weakness |
|---|---|---|---|
| Token bucket | Two numbers | Up to capacity | Allows more than "rate" says |
| Leaky queue | The waiting requests | Smoothed | Delay |
| Fixed window | One counter | Twice at edges | Boundary |
| Sliding log | One time per request | Exact | Memory |
| Sliding counter | Two counters | Nearly exact | Estimate |

A **token bucket** is a sensible default for APIs. Choose a **fixed window** when the rule itself is a calendar ("10,000 a day, resets at midnight") or when rough is enough. Choose a **log** when the limit is small and must be exact. Choose a **queue** when the thing behind cannot take bursts and callers can wait.

Sometimes a **concurrency limit** fits better than a rate: at most 3 reports running at once for each customer. It adapts by itself when requests get slow. It needs every slot to be released, so give each one an expiry in case the holder dies.

**You may not need a limiter** of your own for an internal service with a few known callers, or where the gateway or CDN already applies limits that are good enough. A limiter is one more thing that can refuse good traffic.

## In real systems

**nginx** limits requests with [what it calls the leaky bucket method](https://nginx.org/en/docs/http/ngx_http_limit_req_module.html). This allows 1 request a second for each address, with room for 5 extra:

```text
limit_req_zone $binary_remote_addr zone=one:10m rate=1r/s;
limit_req zone=one burst=5 nodelay;
limit_req_status 429;
```

Without `nodelay`, extra requests are **delayed** to the set rate: the queue. With it, they are served at once while there is room: the meter. The default status for a refusal is `503`, so the third line matters. So nine requests sent at once get six replies of `200` and three of `429`.

**Cloudflare** described a [sliding window counter](https://blog.cloudflare.com/counting-things-a-lot-of-different-things/) built on two numbers per client. With 42 requests in the previous minute and 18 in the current one, 15 s in, the estimate is `42 x 0.75 + 18 = 49.5`. In its analysis of 400 million requests, 0.003% were wrongly allowed or limited. It counts in each of its locations, not in one central place, which would be too slow.

**Stripe** wrote that it uses [token buckets in Redis](https://stripe.com/blog/rate-limiters), and alongside the request rate limiter a limit on concurrent requests and two load shedders.

**Amazon API Gateway** also [uses the token bucket](https://docs.aws.amazon.com/apigateway/latest/developerguide/api-gateway-request-throttling.html), and says its throttles and quotas are best-effort targets, not guaranteed ceilings.

**Envoy** can ask a separate rate limit service about each request. The call [times out after 20 ms by default](https://www.envoyproxy.io/docs/envoy/latest/api-v3/extensions/filters/http/ratelimit/v3/rate_limit.proto), and if the service does not answer, traffic is refused only when `failure_mode_deny` is set to true.

## Common mistakes

**Counting in each server** and quoting the number as the limit.

**Reading, then writing** the counter. It passes every test with one user.

**`INCR` without a safe expiry**, which blocks a client for ever after one badly timed crash.

**Trusting client time or a client header** for the key. Both can be forged or wrong.

**Making the limiter a single point of failure**: no timeout and no decision about what happens without it.

**A limit with no burst allowance** for clients that are bursty by nature, such as a page that makes 20 calls to load.

**Refusing without `Retry-After`**, so clients retry at once and add load.

**Limiting by IP alone** and blocking a whole university.

## Exercises

### 1. The edge

A fixed window allows 60 requests a minute. What is the most a client can send in 2 seconds? And with a token bucket of 1 a second, capacity 60?

<details><summary>Solution</summary>

Fixed window: 60 in the last second of one minute and 60 in the first second of the next, so **120**. Token bucket: 60 saved tokens plus 2 that arrive in those 2 seconds, so **62**. The bucket's burst is its capacity, which you choose separately from the rate. To stop a burst of 60, lower the capacity.

</details>

### 2. Estimate

A sliding counter allows 100 a minute. The previous minute had 80 requests. It is 45 s into the current minute, which has 70 so far. Is the next request accepted?

<details><summary>Solution</summary>

The last 60 s overlap the previous minute by 15 s, a quarter. Estimate: 80 x 0.25 + 70 = 90. With one more, 91, which is at most 100: **accepted**. If all 80 had arrived in the last 15 s of the previous minute, the true count would be 150, and the limiter is letting through far too many.

</details>

### 3. Change the capacity

In `five_limiters.py`, set `SIZE` to 10 and keep `LIMIT` at 5. Predict the number passed by the token bucket and the queue for **bursts**, then run it.

<details><summary>Solution</summary>

The token bucket passes **20**, 10 in each burst: it saved 10 tokens, and in the 20 quiet seconds it regained them.

The queue passes **21**. In the first burst one request leaves at once and 10 wait, leaving one every 2 s until 21.0 s. The second burst starts just then, so none of its requests can leave at once, and only 10 get a place. The last of them waits about 20 s, double the longest wait before.

For the queue, the server behind still sees one request every 2 s. For the bucket, the burst that reaches the server has doubled.

</details>

### 4. Break the script

In `shared_counter.py`, replace the `script` method with two calls, `INCR` and then, if the result is 1, `EXPIRE`. Does the number allowed change? What has?

<details><summary>Solution</summary>

It still allows exactly 10, because `INCR` alone gives each caller a different number. What changed is failure behaviour: there is now a moment in which the key exists with no expiry. A test that only counts allowed requests cannot see it. You would have to stop the program between the two calls, as the crash part of the program imitates.

</details>

### 5. Design

A service may send 50 messages a second to an SMS provider. It has 6 worker processes that read a [queue](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md). Traffic has bursts of 500. How do you stay under the limit?

<details><summary>Solution</summary>

The messages already wait in a durable queue, so nothing needs refusing. Give the workers one shared token bucket in Redis, rate 50 a second with a small capacity, and have a worker wait when it gets no token, using the returned wait time. A burst of 500 then takes about 10 s. Splitting 50 as 8 per worker also works (48 a second) but wastes capacity when a worker is down. If the store is down, fail closed: pause sending, because exceeding the provider's limit is worse than delay. Login codes need a time to live, since a code sent late is useless.

</details>

## Check your understanding

```quiz
? A service limits each user to 50 requests a second in memory. It runs 4 servers behind round robin. What can one user send?
% Calculation
- 50 a second :: Each server counts only what it sees.
- About 12 a second :: That would be so if the limit were divided by 4.
+ Up to 200 a second :: Yes. Each of the 4 servers allows 50.
- Any amount :: Each server still refuses above its own 50.
@ distributed rate limiting

? A token bucket refills 10 tokens a second with capacity 100. A client was idle for an hour. How many requests can it send at once?
% Calculation
- 10 :: That is one second of refill, but the bucket has saved tokens.
+ 100 :: Yes. It saves no more than its capacity, however long it waits.
- 36,000 :: Tokens beyond the capacity are never stored.
- 110 :: A burst at one instant gets only what is in the bucket.
@ token bucket

? A partner can take no more than 5 calls a second and fails on bursts. Your jobs can wait. Which fits?
% Design
- A fixed window of 5 a second :: Ten can pass around a window boundary.
+ A leaky bucket used as a queue :: Yes. Calls leave at a steady rate and the rest wait.
- A token bucket with capacity 100 :: It could send 100 at once.
- A sliding log, refusing the rest :: It bounds the count per second but can send all five together, and drops work.
@ leaky bucket

? A fixed window allows 100 a minute. A client is accepted 200 times within two seconds. How?
% Debugging
- Its requests were counted twice :: Double counting would refuse more, not fewer.
+ They straddled a window boundary :: Yes. Each window saw only 100.
- The server clock stopped :: Then the window would never reset.
- The limit is per server :: Possible with two servers, but one limiter already allows this.
@ sliding window algorithms

? When does a sliding window counter allow more than the limit?
% Scenario
+ When earlier requests bunched late :: Yes. The estimate spreads them over the window and forgets them too soon.
- When requests arrive evenly :: That is the case its assumption describes well.
- When the previous window was empty :: Then only the current count matters, and it is exact.
- Never, since it keeps two counters :: Two counters cannot say when inside a window requests arrived.
@ sliding window algorithms

? A limiter does GET, compares, then SET. Under load clients exceed the limit. Best fix?
% Debugging
- Add more Redis replicas :: The race is between two writers, and replicas lag.
- Retry the SET until it succeeds :: The SET already succeeds. It overwrites another's count.
+ Make check and update atomic :: Yes. Use one script, or an atomic command such as INCR.
- Lower the limit to leave room :: The overshoot grows with concurrency, so no margin is safe.
@ distributed rate limiting

? A program runs INCR, then EXPIRE when the result is 1. It is killed between them. What follows?
% Scenario
- Redis removes the key after a default time :: A key has no expiry unless one is set.
+ The counter never expires :: Yes. That client stays refused once over the limit.
- The increment is rolled back :: Each command is complete on its own.
- The next INCR returns 1 again :: The key exists, so the count continues.
@ distributed rate limiting

? The Redis behind a login-attempt limiter stops answering. Which behaviour is usually right?
% Design
- Allow all attempts until it returns :: That removes the guard against guessing just when nobody is counting.
- Wait until Redis answers :: Requests would pile up and hold connections.
+ Refuse, after a short timeout :: Yes. Here passing does more harm than refusing.
- Retry the store ten times per request :: It adds load and delay to a broken dependency.
@ failure behaviour

? Why should a refill script take the time from Redis and not from the caller?
% Scenario
- Redis time is exact :: It is a normal machine clock and can also jump.
+ All callers then share one clock :: Yes. Differences between servers cannot corrupt a bucket.
- Scripts cannot accept numbers :: Arguments can carry any value.
- It saves a network round trip :: The caller could send the time with the same call.
@ distributed rate limiting

? Your API allows 10 requests a second per key. A customer says a page that needs 25 calls fails at once. What would you change, and what do you keep?
% Design challenge
= Keep the sustained rate of 10 a second and give the key a burst capacity of at least 25, for example a token bucket with capacity 30. The long-run load is unchanged, but a short burst passes. Check that the services behind can take that burst from many customers at once, keep a tenant-wide limit, and return Retry-After on refusals. Another option is a batch endpoint that does the 25 lookups in one request with a higher cost.
! Separate the burst from the sustained rate.
@ token bucket
```

## Summary

- A limit names a **key**, a unit of **cost** and a time. Several limits often apply at once.
- A **token bucket** allows bursts up to its capacity over a steady rate. A **leaky bucket** is either the same thing as a meter, or a **queue** that trades delay for a smooth output.
- A **fixed window** is cheap and allows twice the limit at an edge. A **sliding log** is exact and uses memory. A **sliding counter** estimates.
- Refuse with `429` and `Retry-After`. The `RateLimit` fields are still a draft.
- Counters in each server multiply with the fleet. A shared store needs an **atomic** check and update, one clock, and an expiry that cannot be lost.
- Decide in advance whether to **fail open**, **fail closed** or fall back when the store is down.

A limiter answers "may this caller do one more thing?". It does not answer "can the system do one more thing right now?". When work arrives faster than it can be done, something must wait, be refused or be thrown away, and the choice has to travel back to whoever is sending. That is [asynchronous processing and overload](https://sanoy24.github.io/system-design-academy-site/async-overload/index.md).

## Mastery checklist

```checklist
I can choose the key, cost and place for a limit
I can trace all five algorithms on the same burst
I can say how far each algorithm can exceed its stated limit
I can size a token bucket's rate and capacity for a real client
I can return a refusal that tells the client when to come back
I can write a shared limiter with no race between read and write
I can avoid a counter that never expires
I can choose fail open, fail closed or local fallback and defend it
```
