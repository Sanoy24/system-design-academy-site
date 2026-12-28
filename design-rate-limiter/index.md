# Design: Rate Limiter Service

> A complete rate limiter service design: library, gateway or service, atomic counting in Redis, leases for huge customers, and what a failover does.

Source: https://sanoy24.github.io/system-design-academy-site/design-rate-limiter/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> Counting every request exactly costs a trip to one place. Give a busy customer a small share in advance, and accept a small error.

A map company sells its data through an API. On a Tuesday one customer releases a new app with a bug: when an answer is slow, the app asks again at once, and again. Within a minute 50,000 requests a second arrive from that one customer, a tenth of everything the company serves.

The company was prepared. Every API asks a limiter before it does any work, and the limiter counts in Redis. So the count for this customer lies in one place, one processor core adds to it 50,000 times a second, and that core cannot keep up. The limiter gets slow. Now every API that asks it gets slow, also for the customers who did nothing wrong. The part that was built to protect the system has taken it down.

[Rate limiting](https://sanoy24.github.io/system-design-academy-site/rate-limiting/index.md) taught how to count. This chapter is about the count as a **service**: many teams use it, it stands in front of every request, and it must be less likely to fail than anything behind it.

## What you will learn

By the end of this chapter you should be able to:

- Decide between a library, a gateway and a service for limiting, with the price of each.
- Size the counting by measuring the real script, and explain why a benchmark of `SET` misleads.
- Choose keys so that several limits are checked all or nothing, also when the counters are spread over many machines.
- Serve one customer who sends a tenth of the traffic, with leases, and prove how wrong the count can get.
- Say what a limit promises in numbers: normally, on leases, and after a failure.
- Publish a rule to every server within a minute, and limit the harm of a bad one.
- Keep the limiter from becoming the outage: timeouts, shares, a breaker, and a fallback chosen for each limit.
- Say why a limit and a billing quota need different storage.

You need [rate limiting](https://sanoy24.github.io/system-design-academy-site/rate-limiting/index.md), [containing failure](https://sanoy24.github.io/system-design-academy-site/containing-failure/index.md) and the [URL shortener design](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md). When an older idea returns, this chapter says in a sentence what it is.

## Start with a nightclub

A nightclub has twelve doors and room for 600 people. At each door stands a guard.

If each guard counts alone, the club holds twelve times too many. If each guard must ask the manager by radio before letting anyone in, the count is right, but the queue moves at the speed of the radio, and one busy door blocks it for the others. So the manager hands out tickets. The busy door gets fifty at a time, the quiet ones ask for each guest. And everybody knows what to do when the radio is dead: keep letting in a few, slowly. Nobody closes the club because a radio broke.

The comparison breaks in one place. A ticket for the club stays good all night. Permission to send a request is worth something only now, so tokens that wait too long must be thrown away, or they are all used in the same moment.

## Your turn first

Take 30 to 45 minutes with the problem below before you read on. Then compare. A different answer with a good reason is worth more than the same answer without one.

*Try this design yourself first: https://sanoy24.github.io/system-design-academy-site/design/#rate-limiter*

## Understand the problem

The request is: "Many teams run many APIs. Before an API does its work, it asks your service whether this customer may make one more request." The brief adds four numbers: 500,000 checks a second at the peak, 2 million customers active in the same hour, a check may add 2 ms at the 99th percentile, and a changed limit works within a minute.

| Question | Answer we assume | What it changes |
|---|---|---|
| Must a limit be exact? | No. A few percent too many is fine, twice as many for a minute is not | Whether servers may count ahead, and whether counters are copied |
| What if the limiter is away? | The API goes on, more carefully. A few limits refuse instead | A choice for each limit, made in advance |
| Which limits apply to one request? | One API key, its customer, and the whole API | How counters are placed on machines |
| Is the limit used for the bill? | No, billing counts for itself | Whether a counter may ever be lost |
| Who changes limits? | The team that owns the API, without us | Checks, trial runs, a way back |
| Do limits last a second or a month? | Seconds to an hour. Months are [quotas](https://sanoy24.github.io/system-design-academy-site/design-rate-limiter/index.md#what-if-the-limit-is-a-monthly-quota) | Memory, and what a restart costs |

A word on names. The **customer** is a company that calls our APIs. It can have several **API keys**, one for each of its programs. An **API team** is a group of our colleagues that runs an API and sets its limits.

**Functional requirements**: answer yes or no for one request, tell a refused caller when to come back, let API teams change limits, show who is close to a limit.

**Non-functional requirements**:

- **A check adds at most 2 ms at the 99th percentile.** Every request of every API pays it.
- **The limiter never stops an API.** If it is slow or gone, the API must notice within 10 ms and go on. This is stronger than an availability target: we plan for the target to be missed.
- **A limit is never exceeded by much**, and "much" is a number we can give.
- **A changed limit works everywhere within a minute**, and a wrong one harms few people.

Out of scope: finding attackers, which is [abuse and denial of service](https://sanoy24.github.io/system-design-academy-site/abuse-ddos/index.md), and the monthly bill.

## A library, the gateway or a service?

The first decision is whether this system should exist. A check needs a count and a rule. Three places can do that.

| Place | Good at | Pays with | Suits |
|---|---|---|---|
| **Library** in each API, counting in a shared Redis | No extra server and one trip | One version for each language, every team must upgrade, every API can reach all counters | A few teams, one language |
| **Gateway** that all requests pass | One place, refuses before any work | Knows only what a gateway sees, and traffic between services does not pass it | Outside traffic, simple limits |
| **Service** that each API asks | One implementation, one place for rules, any language | One more trip on every request, and a fleet to run | Many teams and many APIs |

Two things decide here.

**Connections.** Assume 1,000 API servers. If the library in each keeps a pool of 10 connections to every Redis, then each Redis holds 10,000 connections. Its [default limit is 10,000](https://redis.io/docs/latest/develop/reference/clients/). A release that starts new servers before it stops old ones would be refused. With a service in between, only its few servers connect.

**Upgrades.** The counting logic will change, because nobody gets it right the first time. In a library, each change needs every team to release. In a service it is one release by one team.

Against it stands the hop. Here is a budget for the 2 ms. Light in glass covers about 200 km in a millisecond, and Amazon, for example, says that the zones of a region are [within 100 km (60 miles) of each other](https://aws.amazon.com/about-aws/global-infrastructure/regions_az/). So a trip to another zone and back can take a whole millisecond:

| Part of a check | Budget |
|---|---|
| API server to a limiter server **in the same zone**, and back | 0.4 ms |
| Work in the limiter server | 0.2 ms |
| Limiter server to Redis, perhaps in another zone, and back | 1.0 ms |
| Waiting in Redis behind other checks | 0.1 ms |
| Left over | 0.3 ms |

These are targets for a load test, not results. But the table already forbids something: two trips to another zone would use up everything. So the first trip must stay inside the zone.

**Decision:** a service, with a very small library in front of it. The library knows only how to ask, when to stop waiting, and what to do then. With five APIs in one language, take a library or your gateway and [stop here](https://sanoy24.github.io/system-design-academy-site/design-rate-limiter/index.md#how-much-of-it-do-you-need).

## Count with one number

[Rate limiting](https://sanoy24.github.io/system-design-academy-site/rate-limiting/index.md) compared five algorithms. We take the **token bucket**: a bucket holds up to `capacity` tokens, gets `rate` new ones each second, and each request takes one. It allows short bursts and it is cheap.

It is usually stored as two numbers: the tokens, and when they were last counted. One is enough. Store **the time at which the bucket will be full again**. Call it `full_at`.

- A missing number means the bucket is full.
- With 100 tokens a second, each token taken moves `full_at` 10 ms further into the future.
- The tokens missing now are `(full_at - now) × rate`.

This form brings a gift. The key may disappear at exactly `full_at`, because a full bucket and no bucket mean the same. So the expiry time in Redis is the state itself, and quiet customers take no memory.

### All limits, or none

A request passes only if its key, its customer and the whole API all allow it. Suppose we ask one after the other: the first says yes and takes a token, the second says no. The request is refused, but the first token is gone. A customer who hammers against one limit then empties the others too.

So look at all buckets first, and take only if all agree. In Redis that is one **Lua script**, which [runs without any other command in between](https://redis.io/docs/latest/develop/programmability/eval-intro/).

Now add several machines. **Redis Cluster** spreads keys over machines by giving each key one of 16,384 **slots**. A script can only use keys that lie in one slot. If a key has a part in braces, a **hash tag**, only that part decides the slot. So `{c_1042}:maps` and `{c_1042}:maps:key:k7` always lie together.

That solves key and customer. It cannot solve the whole API: all customers share that counter, so it has one slot, and theirs are everywhere. No script can hold both. Do not reach for a transaction over two machines. It would cost two more trips on every request, to protect a number that may be a few percent wrong. Instead, [each limiter server takes tokens of the whole API in advance](https://sanoy24.github.io/system-design-academy-site/design-rate-limiter/index.md#one-customer-with-a-tenth-of-the-traffic), and holds them in memory. Then the check is:

1. Take one token of the whole API from memory.
2. Ask Redis for customer and key, in one script.
3. If Redis refuses, put the token back in memory. Nobody else has seen it missing.

### The script

You need two Redis servers and, later, a database. They are for this chapter only:

```bash
docker run -d --name limit-redis -p 127.0.0.1:47131:6379 redis:8
docker run -d --name limit-redis2 -p 127.0.0.1:47132:6379 redis:8
docker run -d --name limit-pg -e POSTGRES_PASSWORD=limit postgres:18
docker exec limit-redis redis-cli ping
docker exec limit-redis2 redis-cli ping
docker exec limit-pg pg_isready
```

Repeat the last three until all answer. The unusual ports are on purpose: `measure.py` empties a database, and a Redis of your own on the usual 6379 must never be the one it finds. If a port is taken, set `REDIS_PORT` or `REDIS2_PORT` to another.

Save this as `bucket.py`. It holds the script and a small Redis client, and the other programs of this chapter import it. Run alone, it prints nothing.

```python
import hashlib
import os
import socket

SCRIPT = """
redis.set_repl(redis.REPL_NONE)       -- see "When a shard dies"
local t = redis.call('TIME')
local now = t[1] * 1000000 + t[2]     -- microseconds, one clock
local want, least = tonumber(ARGV[1]), tonumber(ARGV[2])
local grant, wait, which = want, 0, 0
local full = {}                       -- when each bucket is full
for i, key in ipairs(KEYS) do
  local cap = tonumber(ARGV[2 * i + 1])
  local rate = tonumber(ARGV[2 * i + 2])
  local at = tonumber(redis.call('GET', key)) or now
  at = math.max(at, now)
  at = math.min(at, now + cap * 1000000 / rate + 1000000)
  local free = cap - (at - now) * rate / 1000000
  grant = math.min(grant, math.floor(free))
  local ms = math.ceil((least - free) * 1000 / rate)
  if ms > wait then wait, which = ms, i end
  full[i] = at
end
if grant < least then return {0, wait, which} end
for i, key in ipairs(KEYS) do
  local rate = tonumber(ARGV[2 * i + 2])
  local at = math.ceil(full[i] + grant * 1000000 / rate)
  redis.call('SET', key, string.format('%.0f', at),
             'PXAT', math.ceil(at / 1000))
end
return {grant, 0, 0}
"""
PORT = int(os.environ.get("REDIS_PORT", "47131"))


class Redis:
    def __init__(self, port=PORT):
        self.sock = socket.create_connection(("127.0.0.1", port), 10)
        self.sock.setsockopt(socket.IPPROTO_TCP,
                             socket.TCP_NODELAY, 1)
        self.file = self.sock.makefile("rb")

    def write(self, calls):              # several calls in one packet
        out = []
        for args in calls:
            out.append(f"*{len(args)}\r\n")
            for a in map(str, args):
                out.append(f"${len(a)}\r\n{a}\r\n")
        self.sock.sendall("".join(out).encode())

    def send(self, calls):
        self.write(calls)
        return [self.read() for _ in calls]

    def __call__(self, *args):
        answer, = self.send([args])
        if isinstance(answer, Exception):
            raise answer
        return answer

    def read(self):
        line = self.file.readline()[:-2].decode()
        kind, rest = line[0], line[1:]
        if kind == "-":
            return RuntimeError(rest)
        if kind == ":":
            return int(rest)
        if kind == "*":
            return [self.read() for _ in range(int(rest))]
        if kind == "$":
            if rest == "-1":
                return None
            return self.file.read(int(rest) + 2)[:-2].decode()
        return rest


def call(keys, limits, want=1, least=1, script=SCRIPT):
    """limits: (capacity, rate a second) for each key."""
    numbers = [n for limit in limits for n in limit]
    sha = hashlib.sha1(script.encode()).hexdigest()
    return ("EVALSHA", sha, len(keys), *keys, want, least, *numbers)


def take(db, keys, limits, want=1, least=1, script=SCRIPT):
    command = call(keys, limits, want, least, script)
    try:
        return db(*command)
    except RuntimeError as error:        # restarted, or a new primary
        if "NOSCRIPT" not in str(error):
            raise
        db("SCRIPT", "LOAD", script)
        return db(*command)
```

Five details carry the design:

- **`want` and `least`.** A normal check sends 1 and 1. A server that takes tokens in advance sends, say, 200 and 1: "give me up to 200". The same script does both.
- **Refuse with a time.** `wait` is how long until enough tokens are there. We will use it twice: for `Retry-After`, and to answer the next checks without Redis.
- **Rounding up.** `math.ceil` moves `full_at` to the next whole microsecond, so rounding can only make the limit a little stricter.
- **One second of grace.** The line with `+ 1000000` limits how far ahead `full_at` may lie: the time to fill the bucket, and one second. It protects against a clock that jumps, and [a test below](https://sanoy24.github.io/system-design-academy-site/design-rate-limiter/index.md#on-a-real-redis) shows why the second is needed.
- **`NOSCRIPT`.** `EVALSHA` sends only the name of the script. A Redis that restarted, or that has just taken over, does not know it, because [the script cache is volatile](https://redis.io/docs/latest/develop/programmability/eval-intro/). Load it and ask again. This is the one error after which we may repeat a check, since it proves that nothing ran.

Now test the promise. Save this as `together.py`:

```python
from binascii import crc_hqx

from bucket import Redis, take

db = Redis()
KEY_LIMIT, CUSTOMER_LIMIT = (10, 0.1), (4, 0.1)


def one_by_one(names):
    if take(db, names[:1], [KEY_LIMIT])[0] == 0:
        return False
    return take(db, names[1:], [CUSTOMER_LIMIT])[0] == 1


def in_one_script(names):
    return take(db, names, [KEY_LIMIT, CUSTOMER_LIMIT])[0] == 1


for way in one_by_one, in_one_script:
    names = ["{c_1042}:maps:key:k7", "{c_1042}:maps"]
    db("DEL", *names)
    passed = sum(way(names) for _ in range(12))
    left = take(db, names[:1], [KEY_LIMIT], want=10)[0]
    print(f"{way.__name__:<14} passed {passed} of 12, "
          f"the key has {left} of 10 left")


def slot(name):                      # what Redis Cluster does
    start, end = name.find("{"), name.find("}")
    if 0 <= start < end - 1:
        name = name[start + 1:end]
    return crc_hqx(name.encode(), 0) % 16384


print("slots of 16,384")
for name in ("c_1042:maps", "c_1042:maps:key:k7",
             "{c_1042}:maps", "{c_1042}:maps:key:k7",
             "{api:maps}:total"):
    print(f"  {name:<24}{slot(name):6}")
```

```text
one_by_one     passed 4 of 12, the key has 0 of 10 left
in_one_script  passed 4 of 12, the key has 6 of 10 left
slots of 16,384
  c_1042:maps               1008
  c_1042:maps:key:k7        3127
  {c_1042}:maps             8587
  {c_1042}:maps:key:k7      8587
  {api:maps}:total          6418
```

Both ways let 4 requests pass. But asked one by one, the key lost all 10 of its tokens for those 4, and its other customers' work now fails. In one script it lost 4.

The slots are the ones Redis Cluster uses. Without braces, the two counters of one customer lie far apart, and a real cluster refuses the script. You can see it with a cluster of one server, cut off from every network. (In PowerShell, write the first command on one line.)

```bash
docker run -d --name limit-cluster --network none redis:8 \
  redis-server --cluster-enabled yes \
  --cluster-bus-port-protected-mode no
docker exec limit-cluster redis-cli cluster addslotsrange 0 16383
docker exec limit-cluster redis-cli eval "return 1" 2 a:1 a:2
docker rm -f -v limit-cluster
```

```text
CROSSSLOT Keys in request don't hash to the same slot
```

It says so even with all slots on one server, so your laptop finds the mistake. (If the first answer is `CLUSTERDOWN`, wait a second and repeat.)

## Estimate the size

How many Redis servers do 500,000 checks a second need? A tempting answer is "one": benchmarks show a million `SET` commands a second. But we run a script that reads a clock, reads and writes two keys, and calculates.

So measure the script. And measure **processor time**, not requests a second. A single Redis runs all commands on one thread, so 10 microseconds for each call means at most 100,000 calls a second, whatever the network does. Processor time is also less disturbed by other programs on your computer.

`measure.py` uses `redis-benchmark`, which is part of the Redis image, with 50 connections and 2 million different customers:

```python
import subprocess

from bucket import SCRIPT, Redis, call

db = Redis()
db("SELECT", 1)                      # away from other programs
db("FLUSHDB")
db("SCRIPT", "LOAD", SCRIPT)


def info(section, *names):
    rows = db("INFO", section).split("\r\n")
    values = dict(row.split(":", 1) for row in rows if ":" in row)
    return sum(float(values[name]) for name in names)


def processor():                     # seconds used by the main thread
    return info("cpu", "used_cpu_user_main_thread",
                "used_cpu_sys_main_thread")


C = "{c___rand_int__}:maps"            # a random customer each time
WORK = {
    "a plain SET": ("SET", C, "1767000000000000"),
    "one limit": call([C], [(200, 100)]),
    "two limits": call([C, C + ":key:k7"], [(200, 100), (50, 25)]),
}


def load(command, together):         # microseconds for each call
    n = 100_000 if together > 1 else 40_000
    before = processor()
    subprocess.run(
        ["docker", "exec", "limit-redis", "redis-benchmark", "-q",
         "-c", "50", "-n", str(n), "-P", str(together),
         "-r", "2000000", "--dbnum", "1", *map(str, command)],
        check=True, capture_output=True)
    return (processor() - before) / n * 1e6


TIMES = {}
for turn in range(3):                # take turns, keep the lowest
    for name in WORK:
        for together in (1, 16):
            TIMES.setdefault((name, together), []).append(
                load(WORK[name], together))

print("microseconds of Redis for each call, sent")
print("             alone in a packet  16 in a packet")
for name in WORK:
    a, b = (min(TIMES[name, n]) for n in (1, 16))
    print(f"  {name:<12}{a:12.1f}{b:16.1f}")

print("bytes of memory for each customer, measured on 100,000")
N = 100_000
LATER = 4_000_000_000_000            # expires in the year 2096


def fill(make):
    db("FLUSHDB")
    before = info("memory", "used_memory")
    for i in range(0, N, 500):
        db.send([make(f"{{c_{n}}}:maps") for n in range(i, i + 500)])
    return (info("memory", "used_memory") - before) / N


def one_number(key):
    return "SET", key, "1767000000000000", "PXAT", LATER


def two_fields(key):
    return ("EVAL", "redis.call('HSET', KEYS[1], 'tokens', "
            "'57.25', 'at', '1767000000000') "
            f"redis.call('PEXPIREAT', KEYS[1], {LATER})", 1, key)


def log_of_100(key):
    return ("EVAL", "for i = 1, 100 do redis.call('ZADD', KEYS[1],"
            " 1767000000000 + i, 1767000000000000 + i) end "
            f"redis.call('PEXPIREAT', KEYS[1], {LATER})", 1, key)


for make in one_number, two_fields, log_of_100:
    size = fill(make)
    print(f"  {make.__name__:<12}{size:7.0f}    "
          f"2 million: {size * 2e6 / 1e9:6.2f} GB")
db("FLUSHDB")
```

One run, on a laptop. Yours will vary:

```text
microseconds of Redis for each call, sent
             alone in a packet  16 in a packet
  a plain SET         12.1             2.2
  one limit           29.0            18.1
  two limits          38.1            26.3
bytes of memory for each customer, measured on 100,000
  one_number       83    2 million:   0.17 GB
  two_fields      118    2 million:   0.24 GB
  log_of_100     2126    2 million:   4.25 GB
```

This laptop was running on battery. On mains power, an earlier run, with a slightly older version of the script, needed 4.7, 11.1 and 14.7 microseconds alone, and 1.0, 6.8 and 10.7 in a packet of 16. The times changed by more than two. The **ratios** hardly did: alone, our script costs about three times a `SET`, and in packets ten to twelve times, because then nearly all that remains is the work itself. So take ratios from somebody else's computer, never microseconds.

We plan with the numbers from mains power, and with calls that travel **alone**. In our design, 27 servers spread their checks over 12 shards. Each pair of machines exchanges about 1,500 calls a second, so there is rarely a second call that could share a packet.

Now the estimate. `capacity.py` takes these numbers and one more: a small limiter server written in Go, which accepts HTTP with JSON, calls the script and answers, used 107 microseconds of processor time for each check in a test on the same laptop, also on mains power.

```python
from math import ceil

PEAK = 500_000                      # checks a second, from the brief
CUSTOMERS = 2_000_000               # active in one hour
APIS, API_SERVERS = 500, 1_000      # assumed
HOT = 0.10                          # share of the largest customer

# Microseconds of processor time, measured above.
SET, SCRIPT = 1.0, 14.7             # one call in Redis
CHECK = 107                         # one check in a limiter server
BYTES = 83                          # one counter in Redis


def cores(calls, microseconds):
    return calls * microseconds / 1e6


print(f"by a benchmark of SET: {cores(PEAK, SET):.1f} cores")
print(f"by our own script:     {cores(PEAK, SCRIPT):.1f} cores")

SHARDS = 12
one = cores(PEAK * (1 - HOT) / SHARDS, SCRIPT)
hot = cores(PEAK * HOT, SCRIPT)
print(f"{SHARDS} shards, quiet customers only: {one:.0%} busy each")
print(f"the shard of the hot customer: {one + hot:.0%}")

need = cores(PEAK, CHECK)
print(f"limiter servers: {need:.1f} cores of work")
BUSY = 0.75                         # no more, or checks queue
servers = ceil(need / BUSY / 4 / (2 / 3) / 3) * 3     # in 3 zones
print(f"  {servers} servers of 4 cores: "
      f"{need / servers / 4:.0%} busy, "
      f"{need / servers / 4 * 3 / 2:.0%} without one zone")

print(f"memory: {CUSTOMERS} customers x 2 counters: "
      f"{CUSTOMERS * 2 * BYTES / 1e6:.0f} MB")
hot_asks = servers * 10
totals = APIS * servers * 2
print(f"hot customer on leases: {hot_asks} calls a second")
print(f"totals of {APIS} APIs: at most {totals:,} calls a second")
rest = PEAK * (1 - HOT) + hot_asks + totals
print(f"with both, each shard is {cores(rest, SCRIPT) / SHARDS:.0%}"
      " busy")
print(f"one API server: {PEAK / API_SERVERS:.0f} checks a second")
print(f"connections to each shard, with pools of 10 in the APIs: "
      f"{API_SERVERS * 10:,}")
```

```text
by a benchmark of SET: 0.5 cores
by our own script:     7.3 cores
12 shards, quiet customers only: 55% busy each
the shard of the hot customer: 129%
limiter servers: 53.5 cores of work
  27 servers of 4 cores: 50% busy, 74% without one zone
memory: 2000000 customers x 2 counters: 332 MB
hot customer on leases: 270 calls a second
totals of 500 APIs: at most 27,000 calls a second
with both, each shard is 58% busy
one API server: 500 checks a second
connections to each shard, with pools of 10 in the APIs: 10,000
```

Read it as a designer:

- **The benchmark of `SET` is wrong by a factor of fifteen.** It says one Redis is plenty. Our script needs more than seven cores, so we need shards.
- **Counting is not the expensive part, asking is.** The limiter servers need over seven times the processor time of Redis, only to receive a request and answer it. No diagram shows this price of a service.
- **Memory does not matter.** All counters fit in 332 MB, even if every customer's bucket were in use at the same moment. We shard for processor time, not for space.
- **One customer breaks a shard.** The hot customer brings its shard to 129%, which is impossible. More shards do not help, because one key cannot be cut by adding machines. It needs a design of its own.
- **The limiter servers stay under 75%** when a zone is lost. Near 100% they would still answer, but checks would queue, and the 2 ms would be gone.

The constants are ours. Measure your own script on the machines you will rent.

## Define the API

Two groups use the service, so there are two APIs.

**The check**, sent by the library in each API server:

```http
POST /v1/check HTTP/1.1
Host: limiter.internal
Content-Type: application/json

{"api":"maps","customer":"c_1042","key":"k7","cost":1}
```

```http
HTTP/1.1 200 OK
Content-Type: application/json

{"allowed":true,"limit":"customer","remaining":57,"rule_version":812}
```

```http
HTTP/1.1 200 OK
Content-Type: application/json

{"allowed":false,"limit":"customer","retry_after_ms":640,
 "rule_version":812}
```

A refusal is **200**, not an error. The limiter did its job. If it used 429 here, a library could not tell "this customer is over the limit" from "the limiter itself has too much to do". `limit` names the limit that decided: `key`, `customer` or `api`. `cost` lets an expensive operation count as 50.

**The answer to the customer** is made by the API, and it depends on which limit refused:

| Refused by | The customer gets | Why |
|---|---|---|
| `key` or `customer` | [429](https://www.rfc-editor.org/rfc/rfc6585.html) with `Retry-After` | The customer sent too much, and can change that |
| `api` | [503](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.6.4) with `Retry-After` | The API is full. This customer did nothing wrong |

`Retry-After` is in whole seconds, so 640 ms becomes 1.

**When the check does not work:**

| Status of the limiter | When | What the library does |
|---|---|---|
| 400 | A field is missing, or the cost is larger than the capacity | Refuses the request and raises an alarm. This is a bug |
| 403 | The caller may not ask for this API | The same |
| 404 | No rules for this API | Lets it pass and raises an alarm. A forgotten rule must not stop an API |
| 503 | The limiter server is starting or overloaded | Uses the fallback at once, does not repeat |
| No answer in 10 ms | Anything | The same |

**The library never asks twice.** A lost answer may belong to a check that was counted. Asking again would count it twice, and at the worst moment: a limiter that is slow because it has too much to do would get up to double the load. An [idempotency key](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md), a name by which the server recognises a repeat, would cost another write for each check. A lost answer costs the customer one token. We accept that.

**The rules**, sent by an API team:

```http
PUT /v1/rules/maps/customer/c_1042 HTTP/1.1
Content-Type: application/json

{"capacity":2000,"per_second":1000,"on_failure":"local",
 "mode":"on","reason":"contract 7731"}
```

```http
HTTP/1.1 202 Accepted
Content-Type: application/json

{"version":813,"percent":5,"would_refuse":{"now":0.002,"new":0.001}}
```

202, because it is accepted and not yet used everywhere. 409 means that an earlier change of the same rule is still being tried, 422 that the numbers make no sense, 503 that nothing was stored. `would_refuse` is a warning, explained under [rules](https://sanoy24.github.io/system-design-academy-site/design-rate-limiter/index.md#change-a-rule-without-breaking-anyone).

And the limiter servers ask `GET /v1/rules?after=812` to get everything newer.

## One customer with a tenth of the traffic

50,000 checks a second for one customer land on one key, so on one processor core. There are four ways out.

**Remember refusals.** When Redis refuses, it says for how long: "no token for 640 ms". Nobody can shorten that time, because other checks only take tokens and never bring any. So a limiter server may answer "no" from its own memory until then, and **this is exact**, not an estimate. It fits the customer whose program runs wild, because nearly all of those checks are refused. One exception: when the limit is raised, forget the remembered refusals of the old rule.

**Take a lease.** The customer may also be large and within the limit: 50,000 checks a second, all allowed. Then each limiter server takes tokens **in advance**. A **lease** is a number of tokens taken from the shared bucket at once, to be used within a short time, here 100 ms. What is not used by then is thrown away. The server asks for as many as it used in the last 100 ms. Instead of 50,000 calls a second we get 10 from each of 27 servers: 270.

**Split the count.** Use eight keys, `{c_1042:0}` to `{c_1042:7}`, on different shards. Each has an eighth of the limit, and each check picks one at random. All checks still go to Redis, but no shard gets more than its part.

**Count alone, report later.** Each server decides by the last total it heard, and reports what it allowed every 100 ms. It needs as few calls as leases do. But the servers decide first and hear about each other afterwards.

### How wrong can the count get?

"Approximate" is not an answer until it has a number. Take the lease. Every request uses a token, and every token was taken from the shared bucket at most 100 ms before it was used. So the requests of any period of T seconds used tokens that were taken within T + 0.1 seconds. And the shared bucket never gives more than `capacity + rate × time`. Therefore:

> with leases, at most **capacity + rate × (T + 0.1)** in any T seconds

The error is a tenth of a second of the limit. The number of servers does not appear in it. That is the whole reason for throwing old tokens away: without an end to the lease, each server could keep some for the worst moment.

A proof on paper can have a mistake, so test it. `lease.py` simulates 27 servers and the four ways. The columns use two customers: a large one that sends five times its limit, and a small one that stays 10% below its limit.

```python
import random

SERVERS, PARTS = 27, 8
KEEP = 100                           # ms: a lease, or a report


class Bucket:                        # the shared one, in Redis
    def __init__(self, limit, share=1):
        self.cap = limit / 5 / share
        self.step = limit / 1000 / share        # refill in 1 ms
        self.free, self.at, self.asked = self.cap, 0, 0

    def take(self, now, want, debt=False):
        self.asked += 1
        self.free = min(self.cap,
                        self.free + (now - self.at) * self.step)
        self.at = now
        n = want if debt else min(want, int(self.free + 1e-9))
        self.free -= n
        return n


class Ask:                           # ask for every check
    def __init__(self, limit):
        self.parts = [Bucket(limit)]

    def check(self, now, server):
        return self.parts[0].take(now, 1) == 1


class Split(Ask):                    # eight counts, one at random
    def __init__(self, limit):
        self.parts = [Bucket(limit, PARTS) for _ in range(PARTS)]

    def check(self, now, server):
        return random.choice(self.parts).take(now, 1) == 1


class Lease(Ask):                    # take tokens for 100 ms ahead
    def __init__(self, limit):
        super().__init__(limit)
        self.held = [[0, 0, 0, 0, 0] for _ in range(SERVERS)]

    def check(self, now, server):
        h = self.held[server]
        tokens, end, refused_until, window, used = h
        if now // KEEP != window:
            window, used = now // KEEP, 0
        used += 1
        if now >= end:
            tokens = 0               # what was not used is gone
        if tokens == 0 and now >= refused_until:
            tokens = self.parts[0].take(now, used)
            end = now + KEEP
            if tokens == 0:
                refused_until = now + KEEP // 10
        h[:] = (max(0, tokens - 1), end, refused_until, window, used)
        return tokens > 0


class Report(Ask):                   # decide alone, tell it later
    def __init__(self, limit):
        super().__init__(limit)
        self.seen = [[self.parts[0].cap, 0, 0]
                     for _ in range(SERVERS)]

    def check(self, now, server):
        s = self.seen[server]        # free at the report, when, used
        if now - s[1] >= KEEP:
            self.parts[0].take(now, s[2], debt=True)
            s[:] = [self.parts[0].free, now, 0]
        if s[0] + (now - s[1]) * self.parts[0].step - s[2] < 1:
            return False
        s[2] += 1
        return True


def run(way, offered, ms=5000):
    random.seed(7)
    allowed = [0] * ms
    for i in range(offered * ms // 1000):
        now = i * 1000 // offered
        if way.check(now, random.randrange(SERVERS)):
            allowed[now] += 1
    window = most = sum(allowed[:KEEP])
    for i in range(KEEP, ms):
        window += allowed[i] - allowed[i - KEEP]
        most = max(most, window)
    asks = sum(part.asked for part in way.parts) * 1000 // ms
    return asks, most, 1 - sum(allowed) / (offered * ms // 1000)


print("limit:        10,000 a second           100 a second")
print("offered:      50,000 a second           90 a second")
print("            asks/s   most in 100 ms   wrongly refused")
for way in Ask, Split, Lease, Report:
    asks, most, _ = run(way(10_000), 50_000)
    _, _, refused = run(way(100), 90)
    print(f"  {way.__name__:<8}{asks:8,}{most:14,}{refused:17.0%}")
print("  promise, asking each time: 3,000    with leases: 4,000")

# The worst case: every server takes a lease and keeps it to the
# last moment. Then all of the customer's requests arrive at once.
bucket = Bucket(10_000)
early = sum(bucket.take(0, 75) for _ in range(SERVERS))
late = sum(bucket.take(now, 10 ** 9) for now in range(99, 199))
print(f"  worst case for leases, on purpose: {early + late:,}")
```

```text
limit:        10,000 a second           100 a second
offered:      50,000 a second           90 a second
            asks/s   most in 100 ms   wrongly refused
  Ask       50,000         2,990               0%
  Split     50,000         2,984              15%
  Lease      3,201         2,967               0%
  Report       264         5,000               0%
  promise, asking each time: 3,000    with leases: 4,000
  worst case for leases, on purpose: 3,980
```

- **Asking each time** keeps the promise: at most the capacity of 2,000 and 100 ms of the rate, 3,000 together.
- **Leases** stay under their promise too, with 6% of the calls. The random traffic never came near the worst case, so the last line builds it by hand. It reaches 3,980 of 4,000.
- **Splitting** is exact for the large customer, and refuses the small one 15% of the time although it never passed its limit. Its bucket of 20 became eight buckets of 2.5, and luck empties one of them. Split only large counts.
- **Reporting later** let all 5,000 requests of the first 100 ms through. Each server believed that the bucket was full. The error grows with what the customer sends, not with the limit, so there is no bound to promise.

### On a real Redis

A simulation has perfect clocks and no waiting. So here is the core of a limiter server in Go, against the real Redis. `go run hot.go` starts 27 of them in one program, and one customer sends 50,000 checks a second for three seconds. It has the script with one limit, a connection on which waiting calls travel together, the memory for refusals, and the lease.

```go
package main

import (
	"bufio"
	"fmt"
	"net"
	"os"
	"sync"
	"sync/atomic"
	"time"
)

const script = `
local t = redis.call('TIME')
local now = t[1] * 1000000 + t[2]
local want, cap = tonumber(ARGV[1]), tonumber(ARGV[2])
local rate = tonumber(ARGV[3])
local at = tonumber(redis.call('GET', KEYS[1])) or now
at = math.max(at, now)
at = math.min(at, now + cap * 1000000 / rate + 1000000)
local free = cap - (at - now) * rate / 1000000
local n = math.min(want, math.floor(free))
if n < 1 then return {0, math.ceil((1 - free) * 1000 / rate)} end
at = math.ceil(at + n * 1000000 / rate)
redis.call('SET', KEYS[1], string.format('%.0f', at),
           'PXAT', math.ceil(at / 1000))
return {n, 0}`

const clock = `
local t = redis.call('TIME')
return {t[1] * 1000 + math.floor(t[2] / 1000), 0}`

const seconds = 3                       // of traffic
const lifetime = 100 * time.Millisecond // of a lease

// One connection. Calls that wait together travel together.
type Redis struct{ waiting chan *call }
type call struct {
	script      string
	key         string
	want        int
	grant, wait int
	done        chan struct{}
}

func dial(capacity, rate int) *Redis {
	port := os.Getenv("REDIS_PORT")
	if port == "" {
		port = "47131"
	}
	conn, err := net.Dial("tcp", "127.0.0.1:"+port)
	if err != nil {
		panic(err)
	}
	r := &Redis{make(chan *call, 10000)}
	sent := make(chan *call, 10000)
	go func() {
		out := bufio.NewWriterSize(conn, 1<<16)
		for c := range r.waiting {
			send(out, "EVAL", c.script, "1", c.key,
				fmt.Sprint(c.want), fmt.Sprint(capacity),
				fmt.Sprint(rate))
			sent <- c
			if len(r.waiting) == 0 { // nobody else: go
				out.Flush()
			}
		}
	}()
	go func() {
		in := bufio.NewReaderSize(conn, 1<<16)
		for c := range sent {
			if _, err := fmt.Fscanf(in, "*2\r\n:%d\r\n:%d\r\n",
				&c.grant, &c.wait); err != nil {
				panic(err)
			}
			close(c.done)
		}
	}()
	return r
}

func send(out *bufio.Writer, args ...string) {
	fmt.Fprintf(out, "*%d\r\n", len(args))
	for _, a := range args {
		fmt.Fprintf(out, "$%d\r\n%s\r\n", len(a), a)
	}
}

func (r *Redis) take(key string, want int) (int, time.Duration) {
	asks.Add(1)
	c := r.eval(script, key, want)
	return c.grant, time.Duration(c.wait) * time.Millisecond
}

func (r *Redis) eval(script, key string, want int) *call {
	c := &call{script, key, want, 0, 0, make(chan struct{})}
	r.waiting <- c
	<-c.done
	return c
}

// What one limiter server remembers about one busy customer.
type Server struct {
	redis        *Redis
	mode         int
	mu           sync.Mutex
	refusedUntil time.Time
	lease        int
	leaseEnd     time.Time
	asking       chan struct{} // closed when the answer is here
	demand, last int           // checks in this and the last 100 ms
	slot         int64
}

const (
	ask = iota
	remember
	leases
)

var asks atomic.Int64

func (s *Server) check(key string) bool {
	if s.mode == ask {
		n, _ := s.redis.take(key, 1)
		return n == 1
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if slot := time.Now().UnixMilli() / 100; slot != s.slot {
		s.slot, s.last, s.demand = slot, s.demand, 0
	}
	s.demand++
	for {
		now := time.Now()
		if now.Before(s.refusedUntil) {
			return false
		}
		if s.mode == leases {
			if s.lease > 0 && now.Before(s.leaseEnd) {
				s.lease--
				return true
			}
			if s.asking != nil { // somebody is asking already
				wait := s.asking
				s.mu.Unlock()
				<-wait
				s.mu.Lock()
				continue
			}
			s.asking = make(chan struct{})
		}
		want := 1
		if s.mode == leases {
			want = max(s.demand, s.last)
		}
		s.mu.Unlock()
		n, wait := s.redis.take(key, want)
		s.mu.Lock()
		if n == 0 {
			if s.mode == leases { // do not come back for crumbs
				wait = max(wait, lifetime/10)
			}
			s.refusedUntil = time.Now().Add(wait)
		}
		if s.mode != leases {
			return n == 1
		}
		s.lease, s.leaseEnd = n, now.Add(lifetime)
		close(s.asking)
		s.asking = nil
	}
}

func run(mode, limit int) {
	const servers, offered = 27, 50000
	capacity := limit / 5
	asks.Store(0)
	var allowed atomic.Int64
	var all sync.WaitGroup
	key := fmt.Sprintf("{hot}:%d:%d", mode, limit)
	redis := dial(capacity, limit)
	start := redis.eval(clock, key, 0).grant
	for range servers {
		s := &Server{redis: dial(capacity, limit), mode: mode}
		all.Add(1)
		go func() {
			defer all.Done()
			begin, n := time.Now(), 0
			for time.Since(begin) < seconds*time.Second {
				time.Sleep(time.Millisecond)
				due := int(time.Since(begin).Seconds() * offered / servers)
				for ; n < due; n++ {
					all.Add(1)
					go func() {
						defer all.Done()
						if s.check(key) {
							allowed.Add(1)
						}
					}()
				}
			}
		}()
	}
	all.Wait()
	took := float64(redis.eval(clock, key, 0).grant-start) / 1000
	t := took
	if mode == leases { // tokens may wait in a lease
		t += lifetime.Seconds()
	}
	most := float64(capacity) + float64(limit)*t
	names := []string{"ask each time", "remember refusals",
		"and take leases"}
	fmt.Printf("  %-18s%9.0f%9.1f%10d%10.0f\n", names[mode],
		float64(asks.Load())/seconds, took, allowed.Load(), most)
}

func main() {
	for _, limit := range []int{100, 10000, 60000} {
		fmt.Printf("limit %d a second\n", limit)
		fmt.Printf("  %-18s%9s%9s%10s%10s\n", "", "asks/s",
			"seconds", "allowed", "at most")
		for mode := range 3 {
			run(mode, limit)
		}
	}
}
```

One run on the same laptop. The numbers vary:

```text
limit 100 a second
                       asks/s  seconds   allowed   at most
  ask each time         50007      3.1       330       331
  remember refusals     21062      3.2       339       340
  and take leases        2161      3.1       325       337
limit 10000 a second
                       asks/s  seconds   allowed   at most
  ask each time         50008      3.4     35901     36030
  remember refusals     47699      3.2     33507     33630
  and take leases        4412      3.0     31950     33130
limit 60000 a second
                       asks/s  seconds   allowed   at most
  ask each time         50004      4.0    150013    252360
  remember refusals     50010      3.7    150031    232140
  and take leases         328      3.0    150030    198420
```

`seconds` is the time until all 150,000 checks were answered: 3 seconds of traffic, and whatever piled up.

- **A small limit, 100 a second.** The program runs wild, and nearly all is refused. Remembering refusals takes away more than half of the questions, and leases leave 4%.
- **A limit of 10,000.** Now a new token appears every 0.1 ms, so a refusal is forgotten almost at once, and remembering it helps little. Leases still answer from memory: 4,412 questions in place of 50,000.
- **A limit of 60,000**, and this customer is allowed everything. There is nothing to refuse, so remembering changes nothing. Leases ask 328 times a second.
- **Redis could not follow without leases.** One key with 50,000 checks a second took 4 seconds for 3 seconds of traffic. A queue that grows by a third of a second every second is an outage.
- **No line allowed more than it promised**, and those that ask each time came within 1% of it. `at most` is the capacity plus the rate for the time that passed on the clock of Redis, and 0.1 seconds more with leases.

One detail in the code is easy to miss. While one check asks Redis for a lease, the others for the same customer **wait for that answer** and do not ask too. Without it, all checks that arrive in the same millisecond find no lease and rush to Redis together. And a server that was refused waits at least 10 ms before it asks again, or it would come back for each single token.

**The test found a mistake that the simulation could not.** The first version limited `full_at` to the time that fills the bucket, without the extra second. In one run it allowed 33,691 requests where 33,383 were promised. The reason was the clock. This Redis runs in a virtual machine whose clock is corrected all the time: compared with a steady clock it moved back and forth by about 30 ms within half a minute. When the clock went forward, an empty bucket got tokens too early. That is harmless if it pays them back when the clock returns. But the limit on `full_at` forgave that debt, so every wobble gave tokens away. The program had also measured time by its own clock, and now asks Redis. With a second of grace the debt is kept, and the runs after that stayed within the promise. Clocks of real servers are steadier, so there nobody would have found the fault.

### When is a customer hot?

Quiet customers should not get leases: 2 million of them with leases on 27 servers would throw most tokens away. A limiter server decides alone. If it saw more than 5 checks of one customer in the last 100 ms, about 1,350 a second over all servers, it takes leases. Below that it asks each time, and the count is exact.

The **total of a whole API** is hot by nature, because all its customers share it. It always works with leases, of 500 ms, taken by every limiter server. For our 500 APIs that is at most 500 × 27 × 2 = 27,000 calls a second, 6% more for Redis. The error is half a second of the total. That is fine for a number that protects a database with some reserve.

## What the limit promises

Now you can say what a limit means. Take the usual one: 100 a second, capacity 200, over a minute. The first surprise is that it was never "6,000 a minute":

| Situation | At most in T seconds | In a minute |
|---|---|---|
| Asking Redis each time | C + r × T | 6,200 |
| With leases | C + r × (T + 0.1) | 6,210 |
| A shard fails and its spare takes over | 3.5 × C + r × (T + 3.5) | 7,050 |
| No limiter at all, 40 API servers decide alone | 40 × (10 + 5 × T) | 12,400 |

The first two follow from the bucket. The other two are the price of going on during a failure, and the next sections explain them: the shard in [when a shard dies](https://sanoy24.github.io/system-design-academy-site/design-rate-limiter/index.md#when-a-shard-dies), and the last line in [the library](https://sanoy24.github.io/system-design-academy-site/design-rate-limiter/index.md#the-library-in-every-api).

One consequence is easy to get wrong. **A bucket cannot say "5 attempts in 15 minutes".** With a capacity of 5 and 5 new tokens in each 15 minutes, somebody can use 5 at once and 5 more during the period: up to 10 in 15 minutes. If the rule in your contract or security policy says 5, give the bucket half of it, or use [a sliding log](https://sanoy24.github.io/system-design-academy-site/rate-limiting/index.md#sliding-log), which stores the time of each attempt.

## Grow the design, one problem at a time

New parts are outlined in amber.

### Stage 1: each API server counts for itself

```mermaid
flowchart LR
  C[Customer] --> A["API servers, 40<br/>count in memory"]:::new
  A --> W[(The API's work)]
```

No network and no new part. It protects each server from a flood, and many internal services need no more.

**What breaks next?** The number. A customer whose requests are spread over 40 servers gets up to 40 times the limit.

### Stage 2: one shared count

```mermaid
flowchart LR
  C[Customer] --> A["API servers<br/>with a library"]
  A --> R[("Redis<br/>one count")]:::new
```

The count is exact. With about 15 microseconds for two limits, one Redis at 60% of its core carries about 40,000 checks a second. Most companies need no more.

**What breaks next?** Not the load, the people. Many teams, several languages, limits compiled into programs, and 10,000 connections.

### Stage 3: a service in between

```mermaid
flowchart LR
  A["API servers<br/>small library"] --> L["Limiter servers<br/>27 in 3 zones"]:::new
  L --> R[(Redis)]
```

One implementation, 27 programs that connect to Redis in place of 1,000. The price is one more trip and 27 machines.

There is **no load balancer** in this picture. It would add a third trip and a part that can fail, and one that charges by the gigabyte would charge for 500,000 tiny requests a second. The library gets the list of limiter servers of its zone from DNS every few seconds, keeps connections to three of them, and sends each check to [the less busy of two](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md).

**What breaks next?** One Redis would need more than seven cores for the peak, and it can use one.

### Stage 4: shards

```mermaid
flowchart LR
  A[API servers] --> L[Limiter servers]
  L --> S["Redis, 12 shards<br/>by customer"]:::new
```

A **shard** is one part of the data on a machine of its own. The slot of `{c_1042}` picks the shard, so all counters of a customer are together. Twelve shards are 55% busy at the peak, and twelve spread evenly over three zones.

**What breaks next?** The customer with 50,000 checks a second. That shard would need 129% of a core.

### Stage 5: leases, and a memory for "no"

```mermaid
flowchart LR
  A[API servers] --> L["Limiter servers<br/>leases, refusals"]:::new
  L --> S[(Redis shards)]
```

No new box, only memory in the limiter servers. The hot customer costs Redis a few hundred or thousand calls a second in place of 50,000.

**What breaks next?** An API team wants to change a limit. Limits are still in a file that is released with the program.

### Stage 6: rules that change within a minute

```mermaid
flowchart LR
  T[API team] --> Q["Rules service<br/>2 servers"]:::new
  Q --> D[("Rules database")]:::new
  L[Limiter servers] -->|"every 5 s"| Q
```

Teams change their own limits, and each change is tried on a few customers first.

**What breaks next?** Every API now asks us before every request. If we are away, everything is away.

### Stage 7: go on without us

```mermaid
flowchart LR
  A["API servers<br/>timeout, breaker,<br/>small bucket"]:::new --> L["Limiter servers<br/>own share"]:::new
  L --> S["12 shards, each<br/>with a spare"]:::new
```

Each layer can answer without the one behind it, a little less exactly. When Redis is away, a limiter server uses its share of the limit. When the limiter is away, the library uses a small bucket of its own.

## The finished design

This is the whole system, and it runs. Press **Step** to follow a request, one hop at a time. The buttons above the map send your own, and the buttons in the parts stop them. To keep the numbers small, the limit on the map is 5 at once and one more each second.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/design-rate-limiter/*

Predict, then try. Press **Reset** before each one.

1. Send **8 requests**, then one **Request**. Which parts does the last one not reach, and why is its answer still exact?
2. Set the customer to **Hot** and send two requests. How many questions does Redis get? Then wait a second. What happens to the token that was left?
3. Send 8 requests, stop **Redis 1**, wait a second and send 8 again. How many pass, and who decided? Now **Fail over** and send 8 more. Why do so many pass?
4. Stop the **limiter servers** and send three requests. Which of them waits for 10 ms? Wait a second, start the servers and send one more.
5. Press **Bad rule**. Our customer is allowed 5 before and after. Who was harmed, and for how long?
6. Stop the limiter servers, then change the limit. Start them and wait 5 seconds. How did they learn what they missed?
7. Stop the **rules service** and the **rules database**, and send 8 requests. What do customers notice?

In number 3 the first burst gets 5 through and empties the bucket. Without Redis one passes: the share of the limiter servers. After the failover 5 pass again: the spare has no counters. A copy would not have changed that, because this bucket fills up by itself in the seconds without a primary.

### What each part does

| Part | Its job | What it holds | How many |
|---|---|---|---|
| Library | Asks, stops waiting, decides when nobody answers | A breaker, small buckets | In 1,000 API servers |
| Limiter servers | Apply rules, take tokens, remember refusals | Rules, leases of 100 ms, refusals | 27 |
| Redis primaries | Count | **The counts**, for seconds | 12 |
| Redis spares | Take over | Nothing | 12, on the same 12 machines |
| Rules service | Checks changes, tries them, hands them out | A copy of the rules | 2 |
| Rules database | Keeps every version | **The truth** about limits | 1, and 1 standby |

Only the last row holds something that would hurt to lose. The counts are true, but after a few seconds without them every bucket would have been full anyway. A design in which almost everything may be lost is easy to repair, and we will use that.

### Where the parts stand

```mermaid
flowchart TB
  subgraph A[Zone A]
    a1[9 limiter servers] ~~~ a2["4 Redis machines:<br/>shards 1 to 4,<br/>spares of 5 to 8"] ~~~ a3[Rules server] ~~~ a4[(Rules database)]
  end
  subgraph B[Zone B]
    b1[9 limiter servers] ~~~ b2["4 Redis machines:<br/>shards 5 to 8,<br/>spares of 9 to 12"] ~~~ b3[Rules server] ~~~ b4[(Standby)]
  end
  subgraph C[Zone C]
    c1[9 limiter servers] ~~~ c2["4 Redis machines:<br/>shards 9 to 12,<br/>spares of 1 to 4"]
  end
```

Each machine for Redis has two cores and runs two of them: one primary, and the spare of a shard in another zone. Put a finger on one zone:

- **Without A:** 18 limiter servers at 74%. The spares in C take over shards 1 to 4 within about 7 seconds. Limits cannot be changed until the standby of the database takes over.
- **Without B:** the same for shards 5 to 8, with their spares in A. Limits can be changed.
- **Without C:** the same for shards 9 to 12, with their spares in B.

Redis Cluster lets a spare take over only if [a majority of the primaries](https://redis.io/docs/latest/operate/oss_and_stack/reference/cluster-spec/) can still be reached. Eight of twelve are left. With two zones only, losing one would leave six, no majority, and no failover at all. That is why there are three.

## Follow each request

### A check

```mermaid
sequenceDiagram
  participant A as API server
  participant L as Limiter server
  participant R as Redis shard
  A->>L: may c_1042 with k7?
  Note over L: rules, refusals, lease
  L->>R: script: key and customer
  R-->>L: 1 token, or wait 640 ms
  L-->>A: allowed, or not
  Note over A: work, or 429
```

1. The API knows who is calling, because it has already checked the API key. The library sends the customer and the key to a limiter server in its own zone, and starts a clock of 10 ms.
2. The limiter server looks up the rules in its memory. If this customer is remembered as refused, it answers now.
3. It takes one token of the whole API from its lease. If there is none, the answer is "no" with `limit: api`.
4. If it holds a lease for this customer, it uses it. If not, it runs the script on the customer's shard, and waits at most 3 ms.
5. If Redis refuses, it puts the token of step 3 back and remembers the time.
6. The library passes the request on, or answers 429 or 503.

What if a limiter server dies between 4 and 6? The token is spent, and the library hears nothing. After 10 ms it uses its fallback. The customer has lost one token. Nothing needs repair.

The two timeouts fit into each other: 3 ms inside 10. If the outer one were shorter, the library would give up while the limiter server was still about to decide with its own share, which is the better answer.

### A hot customer

```mermaid
sequenceDiagram
  participant A as API servers
  participant L as One limiter server
  participant R as Redis shard
  A->>L: check
  L->>R: up to 185 tokens
  A->>L: 40 more checks
  Note over L: they wait for that answer
  R-->>L: 185 taken
  L-->>A: 41 times yes
  A->>L: 144 more checks in 100 ms
  L-->>A: yes, from memory
```

One of 27 servers sees 50,000 / 27 = 1,852 checks a second of this customer, so 185 in 100 ms. That is what it takes. After 100 ms the lease ends and the next check takes a new one. If traffic falls, the last lease was too large, and at most one tenth of a second of the limit is thrown away.

What if the server dies with a lease? The tokens are gone, and the customer gets a little less for 100 ms. Losing tokens is always the safe direction.

### A changed rule

```mermaid
sequenceDiagram
  participant T as API team
  participant Q as Rules service
  participant D as Rules database
  participant L as 27 limiter servers
  T->>Q: PUT, limit 400
  Note over Q: check, compare with last hour
  Q->>D: version 813, for 5%
  Q-->>T: 202
  L->>Q: after 812?
  Q-->>L: 813
  Note over Q: 20 s: are more refused?
  Q->>D: version 814, for 100%
  L->>Q: after 813?
  Q-->>L: 814
```

At the latest after 5 seconds all limiter servers use version 813, for 5% of the customers. After 20 more the rules service compares, and publishes 814 for all. After 5 more it is everywhere. That is 30 seconds, half of what the brief allows.

## Change a rule without breaking anyone

A limiter is a machine for refusing requests. One wrong number in a rule, and it refuses all of them, quickly and reliably. Expect it to happen: somebody types 1 by accident. Four things stand in the way.

**1. Check the numbers.** The table itself refuses a capacity under 1 and a rate of 0. The service also refuses a capacity below the largest `cost` that the API uses, because such a request could never pass.

**2. Compare with the last hour.** The limiter servers report every minute how many checks each customer made and how many were refused. The rules service applies the new limit to these numbers, and answers: "this would refuse 38% of the checks, now it is 0.2%". It does not forbid it, it asks to confirm.

**3. Try it on 5% of the customers.** This is a **canary**: a change goes to a small part first. Choose customers by a hash of their name, so that the same ones are in the group on every server. If you chose servers instead of customers, one customer would meet both limits in turn, and nobody could explain the errors. After 20 seconds the service compares the share of refusals in this group with the others. If it has jumped, the change is withdrawn.

**4. Shadow mode.** For a new kind of limit, 20 seconds prove little: nightly jobs run at night. In **shadow mode** a rule is counted and its refusals are written down, and nobody is refused. Leave it on for a week. A shadow bucket needs its own key, or it would take tokens from the real one.

**Going back** is publishing the old numbers again **as a new version**. Never lower the version number: servers ask for "everything after 813", and one that has 814 would not notice.

### A version that nobody sees

Limiter servers ask for all rules after the last version they know. The numbers must therefore appear in order. This looks safe and is not:

```sql
CREATE TABLE rules (
  version bigint GENERATED ALWAYS AS IDENTITY,
  ...
```

PostgreSQL hands out such numbers at once, but the row becomes visible when its transaction commits. In a test, a slow transaction got number 1, and a fast one got number 2 and committed first. A reader asked for "after 0", received 2, and remembered 2. Then number 1 was committed. The reader asked for "after 2" for ever, and never saw it. One server in 27 may read in that gap, and then works with an old rule until it restarts. Everything looks healthy.

So take the version from a table with a single row:

```sql
WITH head AS (
  UPDATE rule_head SET version = version + 1 RETURNING version
)
INSERT INTO rules (version, api_id, scope, customer, capacity,
                   per_second, mode, percent, author, reason)
SELECT version, 'maps', 'customer', '*', 200, 100, 'on', 100,
       'ana', 'first limit for everybody'
FROM head RETURNING version;
```

The `UPDATE` locks the row until the transaction ends. In the same test, the second transaction waited two seconds for the first, and got the next number after it was committed. Publishing one rule at a time is no loss: it happens a few times an hour.

### A server that missed something

- **It was away for a minute.** It asks "after 790?" and gets everything since. Asking repairs itself, which a message that is sent once does not.
- **The rules service is away.** The limiter server keeps its rules. Old rules are far better than none. **Never let a server call itself unhealthy because its rules are old**, or an outage of the rules service takes away all 27 at the same moment.
- **It restarts while the rules service is away.** It reads the copy that it wrote to its own disk after the last change.
- **It says that it has the newest rules and does not use them.** Each server reports its version every 5 seconds, and each answer to a check carries `rule_version`. Compare them, and wake somebody when one server is a minute behind.

## Store the data

| Question | How often | Answered by |
|---|---|---|
| May this customer go on? | 500,000 a second | Memory, or one script on one shard |
| Which rules are new? | 27 servers, every 5 s | Primary key of `rules` |
| What is the rule for this customer now? | When a server starts, and when a team looks | Index `rules_current` |
| Who changed this, when and why? | A few times a day | The same index |
| Which server works with old rules? | Every 30 s | `limiter_servers`, 27 rows |

### The rules database

```sql
DROP TABLE IF EXISTS limiter_servers, rules, rule_head, apis;
CREATE TABLE apis (
  id         text PRIMARY KEY,
  owner_team text NOT NULL
);
CREATE TABLE rule_head (              -- exactly one row
  only_one boolean PRIMARY KEY DEFAULT true CHECK (only_one),
  version  bigint NOT NULL
);
CREATE TABLE rules (                  -- rows are never changed
  version    bigint PRIMARY KEY,
  api_id     text NOT NULL REFERENCES apis,
  scope      text NOT NULL CHECK (scope IN ('key','customer','api')),
  customer   text NOT NULL DEFAULT '*',         -- '*': everybody
  capacity   int  NOT NULL CHECK (capacity >= 1),
  per_second double precision NOT NULL CHECK (per_second > 0),
  on_failure text NOT NULL DEFAULT 'local'
             CHECK (on_failure IN ('local', 'open', 'closed')),
  mode       text NOT NULL CHECK (mode IN ('shadow','on','off')),
  percent    int  NOT NULL DEFAULT 100
             CHECK (percent BETWEEN 1 AND 100),
  author     text NOT NULL,
  reason     text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (scope <> 'api' OR customer = '*')
);
CREATE INDEX rules_current
  ON rules (api_id, scope, customer, version DESC);
CREATE TABLE limiter_servers (
  id      text PRIMARY KEY,
  zone    text NOT NULL,
  version bigint NOT NULL,            -- the rules it works with
  seen_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO apis VALUES ('maps', 'geo'), ('login', 'identity');
INSERT INTO rule_head (version) VALUES (0);
```

A rule is never updated. A change is a new row, so the table is also the history: who, when, why, and what it was before. The constraints refuse what can never be right, whatever program writes. A few rows:

```text
 version | api_id | scope    | customer | capacity | per_second | %
---------+--------+----------+----------+----------+------------+-----
       1 | maps   | customer | *        |      200 |        100 | 100
       2 | maps   | api      | *        |    20000 |      60000 | 100
       3 | login  | customer | *        |        5 |     0.0056 | 100
       4 | maps   | customer | c_1042   |     2000 |       1000 | 100
       5 | maps   | customer | *        |      400 |        200 |   5
```

The most exact rule wins: `c_1042` has its own, everybody else gets `*`. A starting server loads the newest full rule for each limit, and then any trial that is newer:

```sql
SELECT DISTINCT ON (api_id, scope, customer) *
FROM rules WHERE percent = 100
ORDER BY api_id, scope, customer, version DESC;
```

For 100,000 rules, the table with its indexes measured 415 bytes for each. So all rules are about 40 MB, and fit in the memory of every limiter server.

### What is in Redis

| Key | Value | Kept |
|---|---|---|
| `{c_1042}:maps` | `full_at` of the customer | Until the bucket is full |
| `{c_1042}:maps:key:k7` | `full_at` of one key | The same |
| `{c_1042}:maps:shadow` | A rule in shadow mode | The same |
| `{api:maps}:total` | `full_at` of the whole API | The same |

Three settings differ from the defaults, and each has a reason in this design:

- **`save ""`**, no snapshots. By default Redis [writes its data to disk](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/) from time to time. Counters that live for seconds are worthless after a restart.
- **`maxmemory-policy volatile-ttl`.** The default is to refuse new keys when memory is full, and a limiter that cannot write fails for everybody. `volatile-ttl` removes [the keys with the shortest remaining time](https://redis.io/docs/latest/develop/reference/eviction/). With our keys, those are the buckets that are nearly full: the least harm.
- **`cluster-require-full-coverage no`.** The default is `yes`: when one shard has no primary, the whole cluster stops answering. Then one dead machine would switch off all limits, not a twelfth of them.

### The background jobs

**Tell that I am here.** Every limiter server, every 5 seconds, through the rules service:

```sql
INSERT INTO limiter_servers (id, zone, version)
VALUES ($1, $2, $3)
ON CONFLICT (id) DO UPDATE
SET version = excluded.version, seen_at = now();
```

**Find servers that are behind.** Every 30 seconds:

```sql
SELECT id, zone, version, now() - seen_at AS silent
FROM limiter_servers
WHERE version < (SELECT version FROM rule_head)
   OR seen_at < now() - interval '30 seconds';
```

Right after a change every server is behind for some seconds, so only two hits in a row count.

**Finish or withdraw a trial.** 20 seconds after a rule went to 5%. This is the withdrawal of version 5: it copies the last full rule before it, under a new number.

```sql
WITH head AS (
  UPDATE rule_head SET version = version + 1 RETURNING version
)
INSERT INTO rules (version, api_id, scope, customer, capacity,
                   per_second, on_failure, mode, author, reason)
SELECT head.version, r.api_id, r.scope, r.customer, r.capacity,
       r.per_second, r.on_failure, r.mode, 'guard',
       'withdraws version ' || bad.version
FROM head, rules AS bad
JOIN LATERAL (
  SELECT * FROM rules AS old
  WHERE old.api_id = bad.api_id AND old.scope = bad.scope
    AND old.customer = bad.customer AND old.percent = 100
    AND old.version < bad.version
  ORDER BY old.version DESC LIMIT 1
) AS r ON true
WHERE bad.version = 5
RETURNING version, capacity, reason;
```

```text
 version | capacity |       reason
---------+----------+---------------------
       7 |      200 | withdraws version 5
```

If the rules server dies in the middle, the transaction ends and nothing happened. The trial stays at 5%, and the other rules server finishes it: every 5 seconds, both look for trials older than 20 seconds. If both do it at once, the second waits for the lock on `rule_head` and would then publish the same rule again under another number. That is harmless.

**Report.** Every minute each limiter server sends its sums for each API, and for its busiest customers, to the monitoring system. If a report is lost, a graph has a gap. No job cleans the counters: they expire.

## When a shard dies

Redis copies its data to a replica [without waiting for it](https://redis.io/docs/latest/operate/oss_and_stack/management/replication/), so a replica can miss the last writes. For a shop that is a risk. For us, ask first what the copy is worth.

A customer whose counter is lost has a full bucket. The most it can gain is **one capacity**, once: for our example 200 requests. To prevent that gift, each check would send its writes to another zone. On our Redis that was 286 bytes for each check, and [the bill](https://sanoy24.github.io/system-design-academy-site/design-rate-limiter/index.md#what-it-costs) puts a price on it: about $1,600 a month.

And the copy would hardly help. An empty bucket of 200 fills up in 2 seconds, and a takeover needs about 7. By then nearly every bucket is full, copied or not. Only slow limits, such as 5 tries in 15 minutes, would gain.

So we do not copy counters. The first line of the script, `redis.set_repl(redis.REPL_NONE)`, tells Redis that [the writes of this script are not sent to replicas](https://redis.io/docs/latest/develop/programmability/lua-api/). The spare stays connected, is ready to take over, and is empty.

`failover.py` tests both ways on two real servers. A customer asks as fast as possible for 2 seconds, then the spare takes over **at once**, which is the worst case for us, and the customer goes on for 2 more. First connect the two. The first command prints an address. Use it in the second:

```bash
docker exec limit-redis hostname -i
docker exec limit-redis2 redis-cli replicaof 172.17.0.2 6379
```

Then run `failover.py`:

```python
import os
import time

from bucket import SCRIPT, Redis, take

NEW_PORT = int(os.environ.get("REDIS2_PORT", "47132"))
CAPACITY, RATE, SECONDS = 200, 100, 2
KEY = "{c_7}:maps"
old, new = Redis(), Redis(NEW_PORT)
link = dict(row.split(":", 1)
            for row in new("INFO", "replication").split("\r\n")
            if ":" in row)
HOST, PORT = link["master_host"], link["master_port"]


def hammer(db, script):              # ask as fast as we can
    allowed, end = 0, time.monotonic() + SECONDS
    while time.monotonic() < end:
        allowed += take(db, [KEY], [(CAPACITY, RATE)],
                        script=script)[0]
    return allowed


COPIED = SCRIPT.replace("REPL_NONE", "REPL_ALL")
print(f"{2 * SECONDS} seconds, capacity {CAPACITY}, {RATE} a second")
for name, script in ("copied", COPIED), ("not copied", SCRIPT):
    new("REPLICAOF", HOST, PORT)
    while "master_link_status:up" not in new("INFO", "replication"):
        time.sleep(0.1)
    old("DEL", KEY)
    before = hammer(old, script)
    new("REPLICAOF", "NO", "ONE")    # the old primary is gone
    left = new("EXISTS", KEY)
    after = hammer(new, script)
    print(f"  counters {name:<11} on the new primary: {left}   "
          f"allowed {before} + {after} = {before + after}")
once = CAPACITY + RATE * 2 * SECONDS
print(f"  promised without a failover: {once}, "
      f"with one: {once + CAPACITY}")
```

One run. The numbers vary:

```text
4 seconds, capacity 200, 100 a second
  counters copied      on the new primary: 1   allowed 410 + 203 = 613
  counters not copied  on the new primary: 0   allowed 399 + 399 = 798
  promised without a failover: 600, with one: 800
```

With a copy, the customer noticed nothing. Without one, there were 200 more, one capacity. (The few requests around 600 and 800 come from two clocks: the program's own, and that of Redis, which refills the bucket.) Note also that `take` had to load the script on the new primary: without that line, every check on this shard would fail until somebody restarts something.

Now the whole event, with times:

1. **After 3 ms**, checks for this shard time out. After five in a row the limiter server stops asking it for a second, then tries one.
2. Until the shard is back, each limiter server decides with **its own share**: a bucket in its memory with an eighteenth of the limit, and room for at least one token. Why 18, when there are 27? If a zone is lost, 18 are left, and nobody should get less than the limit then. With all 27, a customer can get 1.5 times the limit, for the few seconds this lasts.
3. **After 5 seconds** the other primaries agree that it is gone. The setting is `cluster-node-timeout`, 15 seconds by default in Redis 8.12 (`CONFIG GET` shows it), and we lower it. Lower still, and a short pause of the network would cause failovers.
4. **One or two seconds later** the spare is primary. The limiter servers learn its address, load the script, and count from full buckets.

Add it up for the worst minute of a customer with capacity C and rate r: one bucket before, one after, and 1.5 times the limit during 7 seconds. That gives `3.5 × C + r × (T + 3.5)`, the third line of [the promise](https://sanoy24.github.io/system-design-academy-site/design-rate-limiter/index.md#what-the-limit-promises).

**What if the old primary is not dead, only cut off?** Some limiter servers may still reach it. A primary that cannot reach the majority [stops accepting writes after the node timeout](https://redis.io/docs/latest/operate/oss_and_stack/reference/cluster-spec/). Until then a customer may be counted twice, and gets at most twice the limit for 5 seconds. This is a **split brain**, a disaster for a bank account and harmless here.

**A cold start of everything**, for example after a power failure, is the same event for all customers at once. Every bucket is full, so 2 million customers may each send a burst. The limits for single customers do not help against that. The total for the whole API does, so never leave it out. Start the limiter servers before the APIs, or let them come back a few at a time.

## Build it

### The library in every API

Most rate limiters that caused an outage counted correctly. They failed in the few lines around the question: no timeout, or a timeout and no memory of it. So build these.

The library does four things. It waits at most 10 ms. After five failures in a row it does not ask for a second, which is [a circuit breaker](https://sanoy24.github.io/system-design-academy-site/containing-failure/index.md#circuit-breakers). While it does not ask, it follows `on_failure` of the rule:

| `on_failure` | Without an answer | For |
|---|---|---|
| `local` | A small bucket in this process decides | Nearly everything |
| `open` | All pass | APIs that can stand the full load |
| `closed` | None pass | Login attempts, messages that cost money |

And it closes the connection after a timeout. A late answer may still be on its way, and the next check would read it as its own: a "yes" for somebody else.

`guard.py` has a stand-in for the limiter that answers at once, or hangs for two seconds. A hanging limiter is worse than a dead one, because a dead one refuses the connection quickly.

```python
import socket
import statistics
import threading
import time

WAIT = {"now": 0.0}                  # how slow the limiter is


def limiter(listener):               # a stand-in: says yes, slowly
    def serve(connection):
        try:
            while connection.recv(16):
                time.sleep(WAIT["now"])
                connection.sendall(b"yes\n")
        except OSError:              # the caller has hung up
            pass

    while True:
        connection, _ = listener.accept()
        threading.Thread(target=serve, args=(connection,),
                         daemon=True).start()


listener = socket.create_server(("127.0.0.1", 0), backlog=50)
threading.Thread(target=limiter, args=(listener,),
                 daemon=True).start()


class Fallback:                      # a small bucket in this process
    def __init__(self, capacity, rate):
        self.capacity, self.rate = capacity, rate
        self.free, self.at = capacity, time.monotonic()

    def take(self):
        now = time.monotonic()
        self.free = min(self.capacity,
                        self.free + (now - self.at) * self.rate)
        self.at = now
        if self.free < 1:
            return False
        self.free -= 1
        return True


class Library:
    def __init__(self, timeout, failures, on_failure="local"):
        self.timeout, self.failures = timeout, failures
        self.on_failure = on_failure
        self.local = Fallback(10, 5)
        self.row, self.closed_until, self.asked = 0, 0, 0
        self.connection = None

    def check(self):
        if time.monotonic() >= self.closed_until:
            try:
                return self.ask()
            except OSError:
                if self.connection:  # a late answer is on its way:
                    self.connection.close()  # never read it
                self.connection = None
                self.row += 1
                if self.row >= self.failures:
                    self.closed_until = time.monotonic() + 1
        if self.on_failure == "local":
            return self.local.take()
        return self.on_failure == "open"

    def ask(self):
        self.asked += 1
        if not self.connection:
            self.connection = socket.create_connection(
                listener.getsockname(), self.timeout)
        self.connection.sendall(b"check\n")
        answer = self.connection.recv(4)
        self.row = 0
        return answer == b"yes\n"


def requests(library, n):
    times, allowed = [], 0
    for _ in range(n):
        start = time.perf_counter()
        allowed += library.check()
        times.append((time.perf_counter() - start) * 1000)
    return (f"asked {library.asked:3}  allowed {allowed:3}  "
            f"added {statistics.median(times):6.1f} ms, "
            f"in all {sum(times) / 1000:5.2f} s")


NEVER = 10 ** 9
for title, library, n in (
        ("timeout 500 ms", Library(0.5, NEVER), 20),
        ("timeout 10 ms", Library(0.01, NEVER), 200),
        ("and a breaker", Library(0.01, 5), 200),
        ("breaker, closed", Library(0.01, 5, "closed"), 200)):
    WAIT["now"] = 0.0
    print(f"{title}\n  healthy  {requests(library, n)}")
    library.asked, WAIT["now"] = 0, 2.0
    print(f"  hanging  {requests(library, n)}")
```

One run. The times vary, and Windows rounds short waits up to about 15 ms:

```text
timeout 500 ms
  healthy  asked  20  allowed  20  added    0.1 ms, in all  0.01 s
  hanging  asked  20  allowed  20  added  516.5 ms, in all 10.36 s
timeout 10 ms
  healthy  asked 200  allowed 200  added    0.2 ms, in all  0.06 s
  hanging  asked 200  allowed  33  added   17.6 ms, in all  4.68 s
and a breaker
  healthy  asked 200  allowed 200  added    0.2 ms, in all  0.06 s
  hanging  asked   5  allowed  10  added    0.0 ms, in all  0.09 s
breaker, closed
  healthy  asked 200  allowed 200  added    0.2 ms, in all  0.05 s
  hanging  asked   5  allowed   0  added    0.0 ms, in all  0.11 s
```

- **With 500 ms**, 20 requests took 10 seconds. An API server with 500 requests a second would have 250 of them waiting at any moment.
- **With 10 ms** each request is still 10 to 15 ms late, for as long as the limiter is away. The small bucket let about 30 pass: 10 at once, and 5 a second.
- **With the breaker** five requests were late and the others not at all. (Only 10 passed, because 200 requests were over in a tenth of a second.)
- **`closed`** refused all. `open` would let all pass. Both are right for some API, and wrong as a default for all.

How large should the small bucket be? `maps` runs on 40 servers. A fair share of 100 a second is 2.5. We give 5, and room for 10, because customers are never spread evenly. So without any limiter a customer gets at most twice the rate. The library reads these two numbers from the limiter when it starts, and keeps them in a file.

The other part that is most often wrong, a count that stays right under load, is [`hot.go`](https://sanoy24.github.io/system-design-academy-site/design-rate-limiter/index.md#on-a-real-redis). And the bucket itself, with its time and its refill, is what you build step by step in the [token bucket lab](https://sanoy24.github.io/system-design-academy-site/rate-limiting/index.md#now-build-one).

## What it costs

`cost.py` uses the list prices of Amazon in Virginia, read from [its public price files](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/using-ppslong.html) on 27 December 2026. The brief gives only the peak, so we assume that the average is a third of it. The sizes of a check were counted from the examples above, and the bytes for a replica were measured with Redis's own counter.

```python
HOURS = 730                          # in a month
CHECKS = 500_000 / 3 * 30 * 86_400   # average: a third of the peak
IN_REDIS = CHECKS * 0.9              # the hot customer has leases
CROSS = 0.02                         # $ a GB: 0.01 out and 0.01 in

# Bytes of one check, with 104 for the headers of two packets.
ASK_LIMITER = 157 + 177 + 104        # the HTTP request and answer
ASK_REDIS = 167 + 16 + 104           # the script call and answer
COPY, DELETES = 286, 75              # sent to a replica, measured


def crossing(calls, size, share):
    return calls * size * share / 1e9 * CROSS


lines = {
    "27 limiter servers": 27 * 0.145 * HOURS,
    "12 machines for 24 Redis": 12 * 0.0725 * HOURS,
    "rules: 2 servers, database": 2 * 0.0363 * HOURS
                                  + 0.065 * HOURS + 20 * 0.23,
    "limiter to Redis, other zone": crossing(IN_REDIS, ASK_REDIS,
                                             2 / 3),
    "deletes sent to replicas": crossing(IN_REDIS, DELETES, 1),
}
print(f"{CHECKS / 1e9:.0f} billion checks a month")
for name, dollars in lines.items():
    print(f"  {name:32}{dollars:8,.0f}")
total = sum(lines.values())
print(f"  {'total, dollars a month':32}{total:8,.0f}")
print(f"  {'for a million checks':32}{total / CHECKS * 1e6:8.4f}")

print("what we avoided")
print(f"  {'callers use any zone':32}"
      f"{crossing(CHECKS, ASK_LIMITER, 2 / 3):8,.0f}")
print(f"  {'counters copied to replicas':32}"
      f"{crossing(IN_REDIS, COPY - DELETES, 1):8,.0f}")
```

```text
432 billion checks a month
  27 limiter servers                 2,858
  12 machines for 24 Redis             635
  rules: 2 servers, database           105
  limiter to Redis, other zone       1,488
  deletes sent to replicas             583
  total, dollars a month             5,669
  for a million checks              0.0131
what we avoided
  callers use any zone               2,523
  counters copied to replicas        1,641
```

Not included: people, support, logs, tax.

- **A million checks cost 1.3 cents.** That is what a limiter may cost: it runs in front of every request, so any price is paid 432 billion times.
- **Half of the bill is the hop.** 27 servers only take questions and pass them on. A leaner protocol than HTTP with JSON would shrink this line most.
- **Traffic between zones costs three times as much as Redis.** Amazon charges [$0.01/GB in each direction](https://aws.amazon.com/ec2/pricing/on-demand/). A check is only 287 bytes, but there are very many. This is why the library stays in its zone, which saves $2,523, and why counters are not copied, which saves $1,641. Both decisions cost nothing to build, and without them the bill would be 73% higher.

The deletes sent to replicas are notices that a key has expired. Redis sends them even for keys that the replica never had.

### How much of it do you need?

| Size | Build | Leave out |
|---|---|---|
| **Start**, up to a few thousand checks a second | Stage 2: the limit of your gateway, or a library and one Redis with a spare. Timeout, fallback, shadow mode | The service, shards, leases, a rules service. Rules live in a reviewed file |
| **Growing**, several teams and languages, up to about 40,000 a second | Stages 3 and 6: three limiter servers, one Redis, and a table of rules | Shards. Leases, until one customer is hot |
| **Large**, our brief | All of it | Exact counts across regions |

What must be right from the first day is what callers see: 429 with `Retry-After`, a documented limit, and a library that never waits long. Everything behind the library can be replaced without anyone noticing.

## Find the limits, then scale

**At 3 times the traffic**, 1.5 million checks a second. Limiter servers and shards both grow in proportion: 81 and 36. That is only money, but the money is mostly the hop. Now let the **library** hold leases for busy customers and remember refusals. Then most checks need no hop at all. The promise stays the same, because the bound does not depend on how many places hold leases.

**At 20 times**, 10 million a second. A question for each request no longer makes sense. Servers count alone, report, and are told what to refuse, as [Uber and Databricks](https://sanoy24.github.io/system-design-academy-site/design-rate-limiter/index.md#in-real-systems) do. The error is then larger, and the limits are large too.

**One shard is busier than the others.** Redis Cluster can [move slots](https://redis.io/docs/latest/operate/oss_and_stack/management/scaling/) to a new primary while it works. During the move, scripts with several keys may fail for a moment. Then the limiter servers use their own share.

## When parts fail

| What fails | What customers and API teams notice | Why, and what we do |
|---|---|---|
| One limiter server | A few requests are 10 ms late | The library uses its fallback for them, and drops the server from its list |
| All limiter servers of a zone | The same, then checks take 1 ms longer | The library asks another zone, which has room up to 75% |
| All limiter servers | Limits are rough: up to twice the rate. `closed` limits refuse | Breaker and small buckets. Wake somebody |
| One Redis primary | For about 7 s, up to 1.5 times the limit for a twelfth of the customers. Then one burst extra | Own share, then the empty spare |
| A primary and its spare | The same, until somebody acts | Move its slots to other shards |
| Rules service or its database | Limits cannot be changed: 503. Everything else works | Servers keep their rules |
| One limiter server misses an update | A customer meets the old limit now and then | It asks again in 5 s. An alarm after a minute |
| A wrong rule | 5% of the customers of one API are refused for about 20 s | Withdrawn by comparison |
| A clock jumps | Forward: buckets fill early, one capacity at most. Back: refusals for up to a second longer | The limit on `full_at` |
| A zone | About 7 s of rough limits for a third of the customers | See [the zones](https://sanoy24.github.io/system-design-academy-site/design-rate-limiter/index.md#where-the-parts-stand) |

You can try most rows on the map. Read the second column from top to bottom: **no row says that an API is down.** That is the requirement we started with.

**The health check that kills everybody.** A limiter server asks Redis in its health check, and Redis has a bad minute. All 27 servers report "unhealthy", and all are removed from the list. The health check must only say whether this server can answer, and with its own share it can.

**A quiet failure.** If `on_failure` is used, nobody complains: customers get more than they should. The limiter may have been away for a week. So the use of the fallback needs an alarm of its own, and a test: once a month, stop the limiter for one API, on purpose, at a quiet time.

## Run it every day

[The URL shortener chapter](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#run-it-every-day) describes releases, table changes, restoring a backup and the rights of a database user in general. This is what is special here.

**Release limiter servers one at a time**, one zone after the other. On the signal to stop, a server refuses new checks with 503, answers the running ones, and forgets its leases. Its share of the customers loses at most 100 ms of tokens.

**Never change the meaning of a key.** During a release, old and new servers use the same counters. If the new version stored seconds where the old one stored microseconds, all buckets would look full, or empty for ever. Give a new format a new name, `v2:{c_1042}:maps`. For the time of the release customers are counted twice, separately, so they may get up to twice their limit. Do it at a quiet time.

**Releasing the library is slow**, because 500 teams do it. So keep it small, and keep everything that may change on the server. Expect versions that are two years old.

**Fail over on purpose** each month. Redis Cluster has [a command for it](https://redis.io/docs/latest/commands/cluster-failover/), given to the spare.

**Replace a dead Redis machine** by an empty one that joins as spare. Only the rules database has a backup worth testing, and losing even that would leave copies of the newest rules on 27 disks.

**After a zone came back**, spares have become primaries, and some machines run two of them. Move the roles back at a quiet time, or the next failure finds everything in two zones.

## Know that it works

| Measure | Normal | Wake somebody when |
|---|---|---|
| Time that a check adds, measured **in the library**, 99th percentile | Under 2 ms | Over 5 ms for 5 minutes |
| Checks decided by a fallback | Under 0.01% | Over 1% for 5 minutes |
| Share of refused checks, for each API | A few percent, steady | Three times the usual, for 5 minutes |
| Oldest rule version in use | Under 10 s behind | Over 60 s behind |
| A test customer that sends twice its limit | About half refused | None or all refused |

Measure in the library, not in the limiter. A limiter server that is overloaded sees fast answers and does not see the checks that wait outside.

**What does 99.99% allow?** We promise that 99.99% of the checks are decided by the limiter within 10 ms. Of 432 billion a month, 43 million may be decided by a fallback instead. That is 4 minutes and 19 seconds of a complete outage in an average month. A promise about checks says nothing about the APIs: they stay up in those minutes too.

The test customer is the only alarm that finds a limiter that says "yes" to everything.

In working hours, look at the processor time of each shard (add shards at 70%), evicted keys (should be zero), the busiest customers of each API, and the clocks of the Redis machines.

## Security and abuse

- **Who asks?** Each API proves its identity with a certificate, and may only ask for its own rules. Otherwise one team could use up the tokens of another.
- **Who is the customer?** The API must take the customer from a checked API key, never from a header that the caller can invent. Someone who can choose the name gets a new bucket for each name, and charges their own requests to a competitor's bucket.
- **Invented names cost memory.** Before login there is no customer, only an address. Limit those by network and address, with [the rules for IPv6](https://sanoy24.github.io/system-design-academy-site/abuse-ddos/index.md). Refuse names over 64 characters, and never create a key for an API key that does not exist.
- **The limiter is not a shield against floods.** A check costs us 107 microseconds, and the flood has used your connection before that. Stopping large attacks is the work of [the network in front](https://sanoy24.github.io/system-design-academy-site/abuse-ddos/index.md).
- **Redis belongs in a closed network**, with a user of its own that may run only the commands of our script. Someone who can write there can block any customer. In cluster mode, Redis 8.12 [refuses to start](https://raw.githubusercontent.com/redis/redis/8.12/redis.conf) until the traffic between its nodes is encrypted with certificates, or you say in the settings that you accept the risk. Our test cluster accepted it because it had no network. Yours should use `tls-cluster yes`.
- **A rule is a weapon.** Who may write rules can switch off a customer. Every change has an author and a reason, a team can change only its own APIs, and `closed` or a limit for a single customer needs a second person.

## Worked example: a bad minute

Back to the app from the beginning. Customer `c_1042` has a contract for 1,000 requests a second, with bursts of 2,000. Its app sends 50,000 a second. In the middle of this minute, the machine with its shard dies. What happens?

**Before the design had leases**, the shard would have needed 129% of a core. Checks queue and time out after 3 ms, also those of the 167,000 other customers on this shard. The own share would still serve them, but roughly, for as long as the app misbehaves.

**Now the first 30 seconds.** Each limiter server sees 1,852 checks a second and takes leases. The shard gives at most 2,000 + 1,000 × 30.1 = 32,100 tokens. A simulation of this minute, with the code of `lease.py`, allowed 31,948. Redis gets about 3,500 calls a second, 5% of a core. The limiter servers spend 5.4 cores of their 108 on saying "no".

**Second 30.** The shard is gone. Each of the 27 servers has a bucket of its own with 2,000 / 18 = 111 tokens and 55.6 new ones a second. Together that is 3,000 at once and 1,500 a second, so in 7 seconds at most 13,500. The simulation allowed 13,473. The other customers of this shard notice nothing: one with 5 requests a second has 27 full buckets waiting for it.

**Second 37.** The spare takes over with empty memory. The bucket of 2,000 is full again, so until the end at most 2,000 + 1,000 × 23.1 = 25,100. The simulation: 24,992.

**The sum.** 70,413 requests passed in a minute in which a machine died, out of 3,000,000 sent. Without the failure at most 62,100 would have passed, so the failure cost us 13% more work from this customer. And 97.7% of its requests were refused by servers that never became busy.

**What did the customer see?** 429 with `Retry-After: 1`, and an app that ignored it. The limiter did its job, and its users still have a broken app. The last step is in no diagram: the report of the busiest customers shows `c_1042`, and somebody calls the company.

## Extend the design

### What if we have several regions?

The APIs now run in Europe, America and Asia. Asking a Redis on another continent for each check takes 100 ms and more, 50 times the budget. So there are two honest choices.

**A limit for each region.** Each region has its own limiter and knows nothing of the others. "1,000 a second in each region" is simple, exact, and protects what stands in the region. For most APIs this is the right answer, because databases and servers are regional too.

**One limit for the world, approximately.** Use leases again, one level higher. One region keeps the bucket of the customer. The limiter of each other region takes leases from it, for 10 seconds ahead, and its own limiter servers take from those. The same argument gives the same bound: at most C + r × (T + 10.1). For 1,000 a second that is 10,000 requests too many in the worst minute, 16%. If you need less, make the leases shorter and pay with more traffic between regions.

When the link between regions breaks, each region goes on with a fixed share, the one it used most recently. If the shares together are 1, the world never exceeds the rate, and one region may refuse although another has room. This is the usual choice between [being available and being exact](https://sanoy24.github.io/system-design-academy-site/multi-region/index.md), and for a limiter, available wins.

### What if the limit is a monthly quota?

"10 million requests a month are included" looks like a rate limit with a long window. It is a different thing:

| | Rate limit | Quota |
|---|---|---|
| Protects | Servers, now | Money, and a contract |
| A lost count costs | One burst | A wrong bill, or free use for a month |
| Counts | Requests that **ask** | Work that was **done** |
| May be late | 100 ms | Minutes |
| Stored in | Memory, not copied | A database, never lost |

Put a month of counts into our Redis, and the next failover gives every customer of that shard a new month. So quotas get a path of their own:

```mermaid
flowchart LR
  A[API servers] -.-> K["Kafka"]:::new
  K --> Q["Quota service"]:::new
  Q --> D[("Usage database")]:::new
```

1. After an API has done the work, it writes a usage event with a unique ID, the customer and the cost. It does so in the background, through [a log that keeps events](https://sanoy24.github.io/system-design-academy-site/kafka/index.md).
2. The quota service adds them up in a database, for each customer and day. An event can arrive twice, so the service stores the IDs of each batch in the same transaction and [skips what it has seen](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md).
3. Every minute it looks for customers who are over their quota, and publishes a rule for them in the rules service. The limiter then refuses, with the parts that exist already.

The quota is late by about two minutes: one for the events, one for the rule. At 1,000 requests a second that is 120,000 too many, or 1.2% of the 10 million. Write into the contract what happens to those. The invoice is made from the database, and never from the limiter.

### What if the cost is known only afterwards?

A request to a language model costs as many units as the answer has words, and nobody knows that in advance. A limit on requests is useless when one costs a thousand times another.

**Reserve, then settle.** The check takes the most that this request can cost, for example the largest answer it may ask for. When the work is done, the API reports the true cost, and a second script moves `full_at` back by the difference. If the report is lost, the customer has paid too much for some seconds, and the bucket fills up by itself. If you let requests pass with a guess that is too low, the bucket goes into debt, and the next requests wait longer: also fair, but the overshoot is then as large as the largest answer.

One rule from above changes with this: tokens can now come back, so a remembered refusal may be out of date. It then refuses a little too long, never too short.

## Other designs you will meet

**The gateway does it alone.** It protects servers from floods, and that is enough for many companies. It cannot see the traffic that does not pass it.

**Envoy with a rate limit service.** The proxy next to each program asks a central service, which counts in Redis, can remember [the keys that are over their limit](https://github.com/envoyproxy/ratelimit), and has a shadow mode. This is our design ready-made. If you already run Envoy, start there.

**An agent on each machine.** A small process beside the API holds leases and refusals, and talks to Redis itself. No hop over the network, one implementation for all languages. In return there are 1,000 copies to upgrade, each with access to Redis. It is the natural next step when the hop costs too much.

**Send each customer to one server.** With [consistent hashing](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md) all checks of a customer reach the same limiter server, and it counts in memory. No Redis, one trip. A restart forgets counts, which we accept anyway. The hot customer now overloads a limiter server, so leases are needed again, and moving customers when servers come and go must be built. A very good design at large size, and more work than Redis at ours.

**A fixed window with one command.** Redis 8.8 has [`INCREX`](https://redis.io/docs/latest/commands/increx/), which adds one, respects an upper bound and sets an expiry. No script, easy to explain, and in a quick test it cost about a third of our script with two limits. Twice the limit can pass around the edge of a window. It handles one key for each command, so several limits all or nothing still need a script.

**A list of times in a sorted set.** Exact for any window, and popular in articles. In [our measurement](https://sanoy24.github.io/system-design-academy-site/design-rate-limiter/index.md#estimate-the-size) a log of 100 entries takes 2,126 bytes, 26 times one number. Right for "5 logins in 15 minutes", wrong for 1,000 requests a second. Do not put [a lock](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md) around it: that is three trips, and the script makes it unnecessary.

## Questions a reviewer will ask

Answer each aloud before you open it.

<details><summary>Your limiter is a single point of failure in front of everything. Why is that acceptable?</summary>

It is on the path of everything, but it is not needed for anything. The library waits at most 10 ms, after five failures it does not wait at all, and then a small bucket decides. `guard.py` shows it with a limiter that hangs, which is worse than one that is dead. What we lose in an outage is exactness. The remaining risk is a mistake in the library itself, which is why it is kept so small.

</details>

<details><summary>Why Redis, and not the memory of the limiter servers?</summary>

Checks of one customer arrive at all 27 servers, so either they share a store, or each customer is sent to one server. The second is faster and saves Redis. But then we must build the assignment of customers, their moves and the takeover ourselves. Redis Cluster brings these. At 20 times the size I would decide differently.

</details>

<details><summary>Why not simply let the replicas answer some of the checks?</summary>

Every check writes, and a replica cannot accept writes. Reading the count on a replica and writing it on the primary is the race of "read, then write", with a delay added: many checks would read the same old number. GitHub [described such a mismatch](https://blog.github.com/engineering/infrastructure/how-we-scaled-github-api-sharded-replicated-rate-limiter-redis/) between a replica and its primary, where clients got an answer that contradicted itself.

</details>

<details><summary>A team wants its limit to work at once, because it is under attack. Is 30 seconds too slow?</summary>

For an emergency, yes. Give the publishing request a flag that skips the trial. Then the change is everywhere within 5 seconds, plus the time to type it. Allow it only for lowering a limit on one named customer, log it, and tell somebody. A way around a safety check must be narrower than the check, or everybody will use it.

</details>

<details><summary>Can two servers with different versions of a rule damage a counter?</summary>

No. The counter is a point in time, not a number of tokens. If the limit was doubled, the server with the old rule sees a bucket that needs longer to fill than it should, and the line that limits `full_at` corrects it. For the 5 seconds of a change, a customer may be judged by either limit. After that everything follows the new one.

</details>

<details><summary>What is the weakest point of your design?</summary>

The rules. Counting, shards and servers fail in small pieces, and we have a plan for each. A wrong rule is followed by all servers, correctly and at once. The checks and the 5% catch what shows within 20 seconds. They do not catch a limit that is too low only on the last day of the month, when all customers run their reports. Shadow mode over a full month would, if people are patient enough to use it.

</details>

## Trade-offs

| Decision | Instead of | Because | Redesign when |
|---|---|---|---|
| A service | A library or the gateway | Many teams, languages and connections | Few teams: go back. The hop dominates the bill: move leases into an agent |
| Token bucket, one number | A log, two fields | One write, expires by itself | A contract needs an exact window |
| 12 shards by customer | One Redis, shards by API | 7.3 cores, and limits of a customer in one script | A shard passes 70% |
| Leases of 100 ms | Asking each time | One key cannot be split | An error of 0.1 s of the limit is too much |
| Totals of an API by lease | A transaction over shards | Protection may be approximate | The total becomes a contract |
| Counters not copied | Replication | One burst extra against $1,641 a month | Windows get longer than an hour |
| `local` when nobody answers | Open or closed for all | Protection stays, roughly | An API has its own reasons |
| Rules by asking every 5 s | Messages | A missed one repairs itself | Seconds matter |

**When do you need none of this?** For an internal service with a few known callers, a limit on concurrent requests in the service itself is simpler and reacts to real load. If you only sell an API with a few plans, the gateway you already pay for can count. And if requests wait gladly, a queue with a steady reader is better than a refusal.

## In real systems

**GitHub** moved its limiter from Memcached to Redis. The old store was shared with caches, and when it filled up it [would sometimes evict rate limiter data, even when it was still active](https://blog.github.com/engineering/infrastructure/how-we-scaled-github-api-sharded-replicated-rate-limiter-redis/), so customers got a fresh limit too early. The new one had shards chosen by the application, one primary for writes and several replicas for reads, and Lua scripts. Two faults came afterwards: a reset time that "wobbled" by a second because it was calculated anew each time, and replicas that still showed an expired window. Both are reasons to store a point in time, and to ask one server once.

**Amazon DynamoDB** limits the throughput of each table. Its paper describes [global admission control](https://www.usenix.org/system/files/atc22-elhemali.pdf): each request router has a local token bucket and asks a central service for more tokens every few seconds. Tokens are limited in time, and the central service keeps its counts only in memory, so that each of its servers can be stopped and restarted without any impact. Those are leases, and counters that may be lost.

**Databricks** started with Envoy, a rate limit service and a single Redis. The team [names two network hops and a single point of failure](https://www.databricks.com/blog/high-performance-ratelimiting-databricks) as the problems. Now each customer's count lives in the memory of one server, and clients let requests pass first and report the counts, for example every 100 ms. The server answers what to refuse next. They chose a token bucket because it can go negative: what was let through too much is paid back. Tail latency improved by up to 10 times.

**Uber** replaced many limiters with one in its service mesh, and [handles about 80 million requests a second](https://www.uber.com/us/en/blog/ubers-rate-limiting-system/) with it. Proxies decide locally. Counts are added up for each zone and region, and the answer that comes back is a share of the requests to drop, for example a third. It lags 2 to 3 seconds behind the traffic. When the control part is away, proxies let requests through. At that size, no request can wait for a count.

**Stripe** runs token buckets in Redis, and advises that errors in the limiter code or in Redis should [fail open](https://stripe.com/blog/rate-limiters), so that the API stays functional. It also switches new limits on without effect first, to see what they would block.

Together they show one path: a shared count first, then tokens or counts near the caller, and at the end a control loop. Each step gives up some exactness.

## Common mistakes

**Sizing with somebody else's benchmark.** `SET` in batches is about ten times cheaper than a script with two limits. The first busy day shows the difference.

**A timeout without a breaker.** Every request is 10 ms late for the whole outage, and the limiter gets the full load at the moment when it tries to come back.

**Checking limits one after the other.** A refusal by the second has already used a token of the first.

**More shards for a hot customer.** One key stays on one core, however many cores there are.

**Leases that do not end.** Each server keeps some tokens for later, and later comes for all of them at once.

**Counting money in the limiter.** The counter is made to be lost. A bill is not.

**A rule for everybody at once.** The most reliable way to refuse all customers in five seconds.

## Exercises

### 1. A smaller company

You have 50,000 checks a second at the peak, one main language, 12 teams, and no customer with more than 1% of the traffic. Use the constants of `capacity.py`. How many shards and limiter servers would our design need? Would you build it?

<details><summary>Solution</summary>

Redis: 50,000 × 14.7 microseconds are 0.74 of a core. One would do on paper and is over our limit of 70%, so two shards. Limiter servers: 5.35 cores of work, at most 75% busy after losing a zone, so three servers of 4 cores: 45% busy, and 67% with two of them left.

Without a hot customer there is no need for leases: 1% is 500 checks a second. With one main language and 12 teams, a library saves the hop, the three servers and a trip. Keep the timeout, the fallback and shadow mode: those do not depend on size.

</details>

### 2. Longer leases

Somebody proposes leases of one second in place of 100 ms, to save calls. In `lease.py`, change `KEEP` to 1,000, but keep the window for "most in 100 ms" at 100 (use the number 100 in `run`). Predict the promise for 100 ms first. Then compare.

<details><summary>Solution</summary>

The promise becomes capacity + rate × (0.1 + 1) = 2,000 + 11,000 = 13,000 in 100 ms, in place of 4,000. The program still shows about 2,900, not 13,000, and the calls fall from 3,201 to 732 a second.

The random test hides the danger: it never waits before it spends. A customer whose servers hold full leases and who then sends everything at once would show it. For small limits there is a second cost: a lease of a whole second keeps most of the tokens away from the other 26 servers.

</details>

### 3. Quotas in the wrong place

A team puts "100,000 requests a day" into the limiter as a bucket with capacity 100,000 and a rate of 100,000 a day. A shard fails twice on the same day. How many requests can one of its customers make that day, at most? What else is wrong with this rule?

<details><summary>Solution</summary>

A bucket allows C + r × T, so 200,000 in the first day already, without any failure: the full bucket and a day of refill. Each failover fills the bucket again, so two of them allow 400,000, and a little more from the own shares. Second, the key now lives for up to a day, not for seconds, so memory grows and `volatile-ttl` has something to lose. It belongs in the quota service, with a database that counts each calendar day.

</details>

### 4. Break the library

In `guard.py`, find what happens if the connection is **not** closed after a timeout. Suppose the limiter answers after 15 ms, and the library keeps using the same connection. What does it read?

<details><summary>Solution</summary>

Each check gives up after 10 ms, and its answer arrives 5 ms later. The next check writes its question and reads whatever is there: the answer to the question before. From then on every answer belongs to another check. As long as all are "yes", every test passes. When customers differ, one is refused for what another has done, and the program shows no error at all. Closing the connection throws the late answer away. The alternative is a number in each question and answer, so that a late one can be recognised, which is what HTTP/2 and most binary protocols do.

</details>

### 5. Design the limit for logins

The login API wants at most 5 failed attempts for each account in 15 minutes, and 100 for each network address in an hour. Choose algorithm, `on_failure`, and what to do when a shard fails. What would you tell the team about its wish?

<details><summary>Solution</summary>

A bucket with capacity 5 allows up to 10 in some 15 minutes. If the 5 is meant strictly, use a sliding log of at most 5 times, which is small. The address can use a bucket. The two counters are for different things, an account and an address, so they lie on different shards, and one script cannot check both. Ask for the address first, then for the account.

`on_failure` is `closed` for the account, or, better, a harder check such as a second factor: with `closed`, everybody is locked out when the limiter is away, and an attacker may enjoy that too. During a failover the log is lost, so 5 more guesses are possible. Tell the team that a limit for each account also lets a stranger lock out its owner, and that attackers use many addresses, so [other signals](https://sanoy24.github.io/system-design-academy-site/abuse-ddos/index.md) are needed as well.

</details>

## Check your understanding

```quiz
? A benchmark shows 1 million SET commands a second on one Redis. Your limiter must do 200,000 checks a second. What do you do first?
% Scenario
- Rent one Redis, since there is a fivefold reserve :: The reserve belongs to SET. A script that reads the time and two keys can cost ten times as much.
+ Measure the processor time of your own script :: Yes. One thread runs all commands, so microseconds for each call are the capacity.
- Rent five, to be safe :: Without a measurement you do not know whether five are too many or too few.
- Move counting into the database, which is safer :: A database does far more work for each update, and a limiter does not need what it guarantees.
@ capacity
? The limits of a key and of its customer are checked by two scripts, one after the other. The customer is over the limit. What goes wrong?
- Both counters grow for ever :: Buckets refill, and a refusal takes nothing from the one that refused.
+ Refused requests use up the tokens of the key :: Right. The first script had already taken one before the second refused.
- The customer can pass, because the key said yes :: A request passes only if both agree.
- Redis answers CROSSSLOT :: That happens when one script uses keys in two slots, not with two scripts.
@ all or nothing
? One customer sends 50,000 checks a second, all on one key. You double the number of shards. What changes for that key?
% Debugging
+ Nothing, because one key stays on one shard :: Yes. Only the other keys move away.
- Its load is halved :: Slots are divided between shards. A single key is not.
- It moves to the least busy shard :: Slots are placed by a hash of the name. Nothing looks at the load.
- Checks fail until the key is copied :: Slots can be moved while the cluster works, and this does not solve the problem either.
@ hot customer
? Leases last 100 ms, the limit is 2,000 a second with a capacity of 1,000, and there are 50 limiter servers. What is the most that can pass in one second?
- 3,000 :: That is the bound without leases. Tokens taken before the second began may be used in it.
+ 3,200 :: Yes. 1,000 + 2,000 x 1.1. The number of servers does not matter.
- 103,000 :: Each server cannot hold the whole limit: all leases come out of one bucket.
- It cannot be bounded :: It can, because each token is used within 100 ms after it was taken.
@ leases
? Redis refused a customer and said "wait 640 ms". For that time the limiter server says no from its own memory. How exact is this?
! What can the other servers do to this bucket in the meantime?
- Rough, because the bucket goes on refilling during those 640 ms :: The refill is already part of the 640 ms.
- Rough, because other servers also take tokens :: They can only make the wait longer, never shorter.
+ Exact, as long as the limit is not raised and no tokens are given back :: Right. Others only take, so no token can be there earlier.
- Exact only if one single server is asked by all of the callers :: Each server may remember it independently.
@ remembering refusals
? A shard fails. Its spare has no counters. The limit is 100 a second with a capacity of 200. What does a customer gain from the empty spare?
+ At most 200 requests, once :: Yes. An empty Redis means a full bucket, and a bucket holds no more than its capacity.
- Unlimited requests until the old primary returns with its counters :: The new primary counts from the first request.
- 200 more in each second :: The bucket is full once. After that it refills at the normal rate.
- Nothing, because replicas have all writes :: Here they get no counters on purpose. And even with copying, the last writes can be missing.
@ failover
? All rules come from a table with an identity column, and servers ask for "version > last one seen". Once a month, one server keeps an old rule until it restarts. What is the likely reason?
% Debugging
- The server's clock is wrong :: Versions are numbers, and no clock is involved.
- PostgreSQL gave the same number to two rules :: An identity column does not do that by itself, and a primary key would refuse it.
+ A lower number was committed after a higher one :: Yes. The server had already moved past it. Take the number from a locked row instead.
- Five seconds between questions is too long :: That makes a change late, not lost.
@ rules
? The limiter hangs. The library has a timeout of 10 ms and no breaker. What do users of the APIs notice?
- Nothing, 10 ms are too short to matter :: It is added to every request, five times the budget, for as long as the outage lasts.
- Errors, because the check failed :: The library then uses its fallback, so requests are still answered.
+ Every request is about 10 ms slower, and limits are rough :: Right. A breaker would end the waiting after a few failures.
- All requests are refused :: Only where the rule says that it must fail closed.
@ failure
? Why does the limiter answer 200 when it refuses a request, and not 429?
= The limiter was asked a question and answered it, so the call succeeded. The library must be able to tell a refusal from trouble in the limiter itself: a refusal is final and goes to the customer, but an overloaded limiter means "use the fallback". If both were 429 or another error, the library could refuse customers who did nothing wrong, or let refused ones pass. The API then turns the answer into 429 or 503 for its own customer.
@ API design
? Marketing wants "10 million requests a month included" and proposes to use the limiter, since it counts already. Give two reasons against it, and say what to build.
% Design challenge
= The limiter's counters are made to be lost: a failover fills every bucket, so a customer would get a new month. It also counts requests that ask, not work that was done, so retries, refusals and failed requests would land on the bill. Build a separate path: a usage event with an ID after the work is done, a log that keeps it, and a database that adds each event once. When a customer is over the quota, publish a rule, and let the limiter do the refusing.
@ quotas
```

## Summary

- A limiter as a **service** buys one implementation and one place for rules, and pays with **a hop on every request**. In our bill the hop costs more than the counting.
- Store a token bucket as **one number**, the time when it is full. Check several limits **all or nothing** in one script, with a **hash tag** that keeps a customer in one slot.
- **Measure your own script.** Processor time for each call gives the number of shards, and memory hardly matters.
- A **hot customer** needs **leases** and **remembered refusals**, not more shards. With leases of 100 ms, at most capacity + rate × (T + 0.1) can pass.
- Counters **may be lost**, so they are not copied. A failover gives each customer at most one more capacity, and the traffic saved is worth more than the machines that count.
- **Rules** are versions that never change. They are checked, tried on 5% of the customers, and withdrawn by publishing again. Take version numbers from a locked row.
- The limiter must not be the outage: **10 ms, no second try, a breaker, and a fallback** chosen for each limit. Then losing it makes limits rough, and nothing else.
- A **quota** is about money. It needs a database that counts work done, and never a counter that may disappear.

A limiter answers in a millisecond and forgets within seconds. The next system does the opposite. It accepts a wish now and fulfils it later, with the help of outside companies that are slow, fail, or do the same thing twice, and a login code must not wait behind five million advertisements. That is [the notification service](https://sanoy24.github.io/system-design-academy-site/design-notifications/index.md).

## Mastery checklist

```checklist
I can say when a library or a gateway is enough, and what a limiter service costs in time and money.
I can store a token bucket as one number, and explain why its key may expire when the bucket is full.
I can check several limits all or nothing in one script, and say what hash tags can and cannot solve.
I can measure a script in microseconds of processor time, and turn that into shards.
I can explain why more shards do not help one hot customer, and name three things that do.
I can derive the bound for leases, and say why the number of servers does not appear in it.
I can state what a limit promises normally, with leases, after a failover and without a limiter.
I can decide whether counters should be copied, and defend it with a number.
I can describe how a rule reaches all servers within a minute, and how a wrong one is stopped.
I can show how an identity column makes a reader miss a rule, and prevent it.
I can write a caller that never waits long, and choose open, closed or local for a given limit.
I can explain why a health check must not depend on Redis or on the age of the rules.
I can separate a quota from a rate limit, and design a path for each.
```
