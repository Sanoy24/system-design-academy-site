# Traffic Estimation and Capacity Planning

> Turn a count of users into requests per second, storage and bandwidth, with peaks, indexes, copies and growth. Then check it with a load test.

Source: https://sanoy24.github.io/system-design-academy-site/estimation/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> A few lines of arithmetic settle most arguments about size. Be exact only near a limit where the design would change.

The shop is growing, and someone asks the question that every system meets sooner or later: **how many machines do we need?**

One developer says two will do. Another has read about large sites and wants forty, with a sharded database. Neither has a number. So they cannot be argued with, and they cannot be right except by luck.

A few lines of arithmetic settle most of it. How many people use the shop, what each does, how that bunches up during a day, how many bytes each action leaves behind, and what one server can really do. The result will be wrong in its digits. It only has to be right enough to tell a design that fits from one that costs ten times more.

This chapter turns the question that [the last one](https://sanoy24.github.io/system-design-academy-site/strangler/index.md) ended with into a method: **how many requests, how much storage, how much network, how many machines, and how sure are you?**

## What you will learn

By the end of this chapter you should be able to:

- Turn a count of users into average and peak requests per second.
- Separate reads from writes, at the edge and again at the database.
- Estimate storage with indexes, copies, backups and growth.
- Estimate bandwidth without confusing bits and bytes.
- Find what one server can serve with a load test that does not fool you.
- Add headroom so that losing a zone does not take the site down.
- Tell which assumption is worth measuring, because it could change the design.

It builds on [latency and throughput](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md) and [scalability](https://sanoy24.github.io/system-design-academy-site/scalability/index.md).

## Catering a wedding

A caterer is asked to feed a wedding. She does not count forks. She asks how many guests, how much each eats, and when. A thousand dishes spread over a day need one small kitchen. The same dishes in the half hour after the ceremony need several.

Then she adds a margin, because an oven can fail and guests bring friends. And she thinks hardest about the numbers that change what she must **hire**. Whether there will be 190 or 210 guests does not matter much. Whether there will be 200 or 600 decides the size of the kitchen.

The comparison breaks in two places. A wedding happens once, while a system grows month after month. And a guest who waits goes on waiting. A user who waits presses reload, so a slow system receives **more** work, not less.

## The method

An **estimate** is a calculation from stated assumptions. **Traffic estimation** predicts the load that will arrive. **Capacity planning** decides what you must have, and by when, to carry it. The order is always the same.

```mermaid
flowchart TB
  U["People and what they do"] --> T["Traffic: requests,<br/>bytes stored, bytes sent"]
  T --> C["Capacity of one unit,<br/>from a load test"]
  C --> N["Number of units,<br/>plus room for failure and growth"]
```

1. Start from behaviour, because people can argue about it: "a user looks at ten pages a day" can be checked.
2. Turn behaviour into rates and sizes.
3. Measure what one server, one database or one link can carry.
4. Divide, add margins, and say what you assumed.

Two habits make this work. **Round boldly**: a day has 86,400 seconds, so think of 100,000, and one million requests a day is about 12 a second. **Write every assumption beside its number**, so that someone can challenge the assumption instead of the answer.

### Units

Most large errors in estimates are unit errors.

| Unit | Means | Use it for |
|---|---|---|
| B, byte | 8 bits | Data stored |
| b, bit | One binary digit | Network speeds |
| kB, MB, GB, TB | Powers of 1,000 | Disks, traffic, bills |
| KiB, MiB, GiB, TiB | Powers of 1,024 | Memory, many tools |

A link of 1 **Gbit/s** carries 125 **MB/s**, not 1 GB/s: divide by 8. And 1 TB is about 0.91 TiB. The gap is 7% at GB and 9% at TB, enough to fill a disk you thought had room. Tools differ in which they print, so check.

## Requests per second

**Requests per second** (**RPS**) is the rate at which requests arrive. Build it from people:

> requests a day = daily active users × requests each

**Daily active users** are the people who use the product on a given day, not everyone who has an account. Then divide by 86,400 for the **average** rate.

Nobody is served by the average. Traffic has a daily shape, a weekly shape and bursts. The **peak** is the rate in the busiest short period, and it is what you must build for. The **peak factor** is peak divided by average. Get it from your own logs if you have any. If not, work it in two visible steps: what share of the day's traffic falls in the busiest hour, and how much worse the worst minutes are than that hour.

For the shop, assume one million daily users and 30 requests each, so 30 million a day. The average is about 347 a second. If the busiest hour has 12.5% of the day, and its worst minutes are 15% above the hour's mean, the peak is about **1,200 a second**, 3.5 times the average.

Planned events are different. A sale or a notification to every user can multiply traffic in a minute. No factor from an ordinary week covers it, so estimate it separately. Google's SRE book calls these [inorganic growth](https://sre.google/sre-book/introduction/), from launches and campaigns, as against the organic growth of ordinary adoption, and says a plan needs both.

Not all requests cost the same. A product page and a search over the whole catalogue are both "one request". Google's SRE book warns that [queries per second often makes a poor measure](https://sre.google/sre-book/handling-overload/) of capacity for this reason, and prefers measuring the resources consumed. A rate is useful when you also state the **mix**: which requests, in what proportion.

## Reads and writes

A **read** asks for data and changes nothing. A **write** changes stored data. The **read/write ratio** matters because the two scale in different ways:

- Reads can often be answered by a [cache](https://sanoy24.github.io/system-design-academy-site/caching-basics/index.md) or a [read replica](https://sanoy24.github.io/system-design-academy-site/replication/index.md).
- Every write must reach the one owner of the data, and then **every** replica.

In the shop, 28 of a user's 30 daily requests only look, so the ratio is **14 to 1**. That is the ratio at the front door. The database sees a different one. One page may run four queries. One checkout inserts an order, several lines, a payment and an event. And the cache removes reads but not writes. After an 80% cache hit rate, the shop's database sees about **2 read queries for each row written**.

So state where a ratio was measured. A design that relies on "we are read-heavy" can be badly wrong one layer down.

## Storage estimation

For each kind of data:

> bytes = items per day × bytes per item × days kept

Then grow it, and multiply by the copies.

### Bytes per item

Adding up column sizes gives too little. A database stores a header for each row (PostgreSQL's is [23 bytes on most machines](https://www.postgresql.org/docs/18/storage-page-layout.html), plus alignment), a pointer to the row, and a separate structure for every [index](https://sanoy24.github.io/system-design-academy-site/indexing/index.md). Do not guess: load sample rows and ask. Save this as `size.sql`. It builds a table of order lines with three indexes, counting the primary key, and reports [its size and the size of its indexes](https://www.postgresql.org/docs/18/functions-admin.html).

```sql
DROP TABLE IF EXISTS order_lines;
CREATE TABLE order_lines (
  id          bigint PRIMARY KEY,
  order_id    bigint NOT NULL,
  product_id  bigint NOT NULL,
  quantity    int    NOT NULL,
  price_cents int    NOT NULL,
  name        text   NOT NULL,
  created_at  timestamptz NOT NULL
);
CREATE INDEX ON order_lines (order_id);
CREATE INDEX ON order_lines (product_id, created_at);

INSERT INTO order_lines
SELECT n, n / 3, n % 5000, 1, 1200,
       'Blue mug, large',
       timestamptz '2026-01-01' + n * interval '1 second'
FROM generate_series(1, 1000000) AS n;

SELECT pg_table_size('order_lines') / 1000000.0 AS table_mb,
       pg_indexes_size('order_lines') / 1000000.0 AS index_mb,
       pg_total_relation_size('order_lines') / 1000000.0 AS total_mb;
```

With Docker, start a throwaway server, wait until the second command succeeds, and run the script. In PowerShell, pipe it with `Get-Content size.sql |` in place of `<`.

```sh
docker run -d --name shop-pg -e POSTGRES_PASSWORD=pw postgres:18
docker exec shop-pg pg_isready -h 127.0.0.1 -U postgres
docker exec -i shop-pg psql -U postgres -q < size.sql
```

One run on PostgreSQL 18, with the long decimals cut. Sizes can vary a little between versions.

```text
 table_mb | index_mb | total_mb
----------+----------+----------
     84.5 |     80.3 |    164.9
```

Remove the server with `docker rm -f -v shop-pg`. A row's columns add up to 56 bytes. On disk it costs about **165 bytes**, nearly three times as much, and half of that is indexes. An estimate from column sizes would be wrong by that factor before any copy is made. This table is also freshly loaded. After months of updates and deletes, tables and indexes usually hold some unused space as well.

### Copies, backups and room

One logical byte is stored several times:

- **Replicas.** A primary and two replicas are three full copies, indexes included.
- **Backups.** Seven daily full backups are seven more, usually on cheaper storage. Incremental backups and compression reduce this.
- **Logs of changes.** The database's [write-ahead log](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md) takes disk too, more if a slow replica makes it pile up.
- **Free room.** A full disk stops a database. Plan to use perhaps 70%.

Other stores count differently. A managed object store may replicate inside the price of a logical byte, so read what you are buying before multiplying.

### Growth

**Compound growth** multiplies: 5% a month is not 60% a year. It is 1.05¹² = 1.80, so 80%, and 5.8 times after three years. Traffic compounds. **Stored data accumulates on top of that**, because each month adds its own larger amount to everything before it, unless old data is deleted. A **retention period**, how long data is kept, is often the cheapest storage decision you will make.

## Bandwidth estimation

**Bandwidth** is bytes moved per second:

> bytes per second = requests per second × bytes per response

Count each direction and each path separately. **Egress** is data leaving your provider's network, and it is usually what you pay for. AWS, for example, [charges for data sent to the internet in volume tiers, after 100 GB free each month](https://aws.amazon.com/ec2/pricing/on-demand/) (page read on 26 December 2026).

The shop's API responses, 1,200 a second at 20 kB, are 24 MB/s, under a fifth of one Gbit/s. Pictures and scripts, 1 MB a page view, are many times larger. A [CDN](https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/index.md) serves them near the user, so your own servers, the **origin**, send only what the CDN does not have. Note that the CDN's traffic is not free: you pay the CDN for it instead.

Look inside too. Traffic from database to application, to replicas and between zones can exceed what reaches users.

## Capacity planning

Now the other side of the division: what can one unit carry?

### Find it with a load test

A **load test** sends controlled traffic to a system and measures it. The **capacity** of a server is the highest rate at which it still meets its latency target, not the highest rate it can survive. Google's advice is to [establish this ratio by load testing rather than tradition](https://sre.google/sre-book/service-best-practices/), because last quarter's figure may no longer hold.

1. **Use a realistic mix** of requests, and a data set of realistic size. A query on 1,000 rows says nothing about 100 million.
2. **Test one server**, with its real dependencies or faithful stand-ins. Know whether the cache is warm.
3. **Choose the arrival rate**, and raise it in steps. Hold each step long enough for queues and memory to settle.
4. **Watch percentiles and errors**, not the average. Stop at the step where the target breaks.
5. **Note which resource ran out**: processor, memory, connections, disk or network.

Step 3 hides a trap. A simple test tool starts some **virtual users**, each sending a request, waiting for the reply, and sending the next. This is a **closed model**. When the server slows, the users slow with it, so the test stops pushing exactly when things go wrong. Real customers do not wait for each other. An **open model** sends requests at a set rate whatever the server does. Grafana's k6 documentation [describes both and names this effect coordinated omission](https://grafana.com/docs/k6/latest/using-k6/scenarios/concepts/open-vs-closed/). `loadtest.py` below shows the difference.

Then test **past** the limit once. Google's SRE book calls load testing the limits, [and the way the service fails under overload](https://sre.google/sre-book/addressing-cascading-failures/), the most important exercise for preventing server overload.

### Headroom and losing a zone

**Headroom** is capacity you keep unused on purpose. It absorbs bursts, uneven sharing between servers, slow dependencies, a deployment that takes servers out, and estimates that were too low.

The clearest reason is failure. An **availability zone** is a data centre, or group of them, built to fail independently of the others. If servers are spread over three zones and one fails, the two left must carry everything. They must **already be running**: in a real zone failure, everyone else is asking for new servers too. AWS calls a system that needs no changes to survive such a loss [statically stable](https://builder.aws.com/content/3K9SiqiJ369TGkkGzqPM95BuYWI/static-stability-using-availability-zones), and says that across three zones it provisions 50% extra, so that each zone normally runs at about 66% of its load-tested level.

That gives a rule. Suppose a load test says one server is comfortable up to 150 requests a second. With three zones, run each server at two thirds of that, **100 a second**, in normal time. When a zone fails, the others rise to 150 and still meet the target. For 1,200 a second that is 12 servers, four in each zone. With only two zones, each must be able to carry everything, so it takes 16.

The same question applies to every layer. A database primary has one copy that accepts writes. Losing its zone needs a [failover](https://sanoy24.github.io/system-design-academy-site/replication/index.md) to a replica in another zone, which must be as large as the primary, because it will do the primary's job.

Google's guide describes [N + 2](https://sre.google/sre-book/service-best-practices/): peak load is still handled while the two largest instances are unavailable, one for planned work and one for a surprise. Choose the failures you intend to survive, then size for them. Each extra one costs money.

### The limit is wherever it is smallest

The capacity of the system is the capacity of its first part to run out. Application servers are the easy part, since more can be added, by hand or by [autoscaling](https://sanoy24.github.io/system-design-academy-site/stateless-scaling/index.md). One database primary cannot be multiplied that way. So check each resource at the peak:

- **Application servers:** requests per second, per server.
- **Database:** queries and rows written per second, connections, disk.
- **Connections:** by [Little's law](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md#little-s-law), 1,000 queries a second that take 5 ms keep 5 busy on average. Allow several times that for bursts and slow moments.
- **Cache:** memory for the data that is popular, not all of it.
- **Network:** each link's bytes per second.

These figures are averages over all keys. One very popular product can overload one cache node while the rest idle, which is the subject of [hot partitions and hot keys](https://sanoy24.github.io/system-design-academy-site/hot-spots/index.md).

### Plan by date

A plan says **when**. With 5% monthly growth, a resource now at half its safe limit reaches it in about 14 months. Subtract the **lead time**, the time needed to act. Adding a server takes minutes. Splitting a database can take a year. The slow change is the one to see early.

## How wrong may it be?

Estimates are often wrong by a factor of two, and several errors multiply. Four inputs that are each twice too low give a result 16 times too low. That is acceptable **if the decision does not change**.

So do the arithmetic three times: with hopeful, expected and fearful values. Then look at the **thresholds**, the points where the design must change: one database or several, replicas or not, a CDN or not.

- Far below every threshold even with fearful values: stop estimating and build the simple thing.
- Far above even with hopeful values: you need the larger design.
- **On both sides**: measure the input that moves it. That is the only case where more precision pays.

Keep the two designs' costs in mind. Guessing too low for something you can add in minutes is cheap. Guessing too low for something that takes months, such as how data is partitioned, is expensive.

## Build it

Four programs, standard library only. All inputs are **assumptions for an example shop**, not measurements.

### Traffic, reads, writes and bandwidth

`estimate.py` does the first half.

```python
# Every input is an assumption. Change them and run again.
USERS_PER_DAY = 1_000_000
READS_PER_USER = 28          # browse, search, look at orders
WRITES_PER_USER = 2          # basket, checkout, review
BUSIEST_HOUR_SHARE = 0.125   # of the whole day
BURST = 1.15                 # worst minutes within that hour
QUERIES_PER_READ = 4
ROWS_PER_WRITE = 6
CACHE_HIT = 0.80             # share of read queries answered
RESPONSE_KB = 20             # one API response
PAGES_PER_USER = 10
MEDIA_MB_PER_PAGE = 1.0      # pictures and scripts
CDN_HIT = 0.95

DAY = 86_400
reads = USERS_PER_DAY * READS_PER_USER
writes = USERS_PER_DAY * WRITES_PER_USER
average = (reads + writes) / DAY
peak = (reads + writes) * BUSIEST_HOUR_SHARE / 3600 * BURST
factor = peak / average
print("Requests")
print(f"  per day          {reads + writes:>12,}")
print(f"  average per s    {average:>12,.0f}")
print(f"  peak per s       {peak:>12,.0f}")
print(f"  peak to average  {factor:>12.1f}")
print(f"  reads : writes   {reads / writes:>10.0f} : 1")

peak_reads = peak * READS_PER_USER / (
    READS_PER_USER + WRITES_PER_USER)
peak_writes = peak - peak_reads
queries = peak_reads * QUERIES_PER_READ
misses = queries * (1 - CACHE_HIT)
rows = peak_writes * ROWS_PER_WRITE
print("Database at the peak")
print(f"  read queries, no cache  {queries:>8,.0f} per s")
print(f"  read queries, cache     {misses:>8,.0f} per s")
print(f"  rows written            {rows:>8,.0f} per s")
print(f"  reads : writes          {misses / rows:>8.1f} : 1")

api = peak * RESPONSE_KB * 1000            # bytes per second
media_day = USERS_PER_DAY * PAGES_PER_USER * MEDIA_MB_PER_PAGE
media_day *= 1_000_000                     # bytes
media_peak = media_day / DAY * factor
print("Bandwidth out, at the peak")
for label, value in [("API responses", api),
                     ("media, at the CDN", media_peak),
                     ("media, from our origin",
                      media_peak * (1 - CDN_HIT))]:
    print(f"  {label:<23}{value / 1e6:>6,.0f} MB/s ="
          f"{value * 8 / 1e9:>5.2f} Gbit/s")
month = media_day * 30
print(f"Media per 30 days: {month / 1e12:,.0f} TB"
      f" = {month / 2**40:,.0f} TiB")
```

```text
Requests
  per day            30,000,000
  average per s             347
  peak per s              1,198
  peak to average           3.5
  reads : writes           14 : 1
Database at the peak
  read queries, no cache     4,472 per s
  read queries, cache          894 per s
  rows written                 479 per s
  reads : writes               1.9 : 1
Bandwidth out, at the peak
  API responses              24 MB/s = 0.19 Gbit/s
  media, at the CDN         399 MB/s = 3.19 Gbit/s
  media, from our origin     20 MB/s = 0.16 Gbit/s
Media per 30 days: 300 TB = 273 TiB
```

Read the database block twice. The cache turns 4,472 read queries a second into 894, and does nothing for the 479 rows written. The bandwidth block shows where the bytes are: in the pictures, not the API.

### Storage over three years

`storage.py` adds growth, retention and copies.

```python
# Bytes per item include indexes. All inputs are assumptions.
# name: (items per day today, bytes each, days kept or None)
ITEMS = {
    "database rows": (20_000 * 8, 200, None),
    "review photos": (5_000, 3_000_000, None),
    "request logs": (30_000_000, 1_000, 30),
}
GROWTH_PER_MONTH = 0.05
DB_COPIES = 3        # primary and two replicas
DB_BACKUPS = 7       # full backups kept
DB_FILL = 0.70       # never plan to fill a disk

factor = 1 + GROWTH_PER_MONTH
print(f"Traffic after 12, 24, 36 months: x{factor ** 12:.2f},"
      f" x{factor ** 24:.2f}, x{factor ** 36:.2f}")


def stored(per_day, size, keep, months):
    """Bytes held after this many months of 30 days."""
    total = []
    for month in range(months):
        total.append(per_day * size * 30 * factor ** month)
    if keep is None:
        return sum(total)
    return total[-1] * keep / 30


print(f"{'logical data held':<18}{'1 year':>10}{'3 years':>10}")
for name, (per_day, size, keep) in ITEMS.items():
    one = stored(per_day, size, keep, 12)
    three = stored(per_day, size, keep, 36)
    print(f"  {name:<16}{one / 1e12:>7.2f} TB"
          f"{three / 1e12:>7.2f} TB")

rows = stored(*ITEMS["database rows"], 36)
disk = rows / DB_FILL
print("Database after 3 years")
for label, value in [("rows and indexes", rows),
                     ("disk for one copy", disk),
                     ("disks for all copies", disk * DB_COPIES),
                     ("backups", rows * DB_BACKUPS)]:
    print(f"  {label:<22}{value / 1e9:>6,.0f} GB"
          f"  ({value / 2**30:,.0f} GiB)")
```

```text
Traffic after 12, 24, 36 months: x1.80, x3.23, x5.79
logical data held     1 year   3 years
  database rows      0.02 TB   0.09 TB
  review photos      7.16 TB  43.13 TB
  request logs       1.54 TB   4.96 TB
Database after 3 years
  rows and indexes          92 GB  (86 GiB)
  disk for one copy        131 GB  (122 GiB)
  disks for all copies     394 GB  (367 GiB)
  backups                  644 GB  (600 GiB)
```

Only new, lasting data counts here. Most of the writes counted earlier change baskets or stock in place, so they add little to the disk, though they do add to the write-ahead log.

The orders, which feel like the important data, are under 100 GB of rows and indexes after three years. Even with copies and backups this is a modest database. Review photos are tens of terabytes, so they belong in [object storage](https://sanoy24.github.io/system-design-academy-site/object-storage/index.md), and their size limit and retention are worth a meeting. Logs would grow without end but for the 30-day limit. An estimate often earns its keep here: it shows that the expensive data is not the data everyone was discussing.

### A load test that tells the truth

A real load test needs a real server. `loadtest.py` **simulates** one with four workers, each request taking 20 ms of a worker on average, so that the result repeats exactly. It tests it in both ways for ten simulated minutes per step.

```python
import heapq
import random

WORKERS = 4
MEAN_SERVICE = 0.020          # seconds of one worker per request
TARGET_P99 = 0.120            # seconds


def serve(arrive, free, rng):
    """First come, first served by whichever worker is free."""
    start = max(arrive, heapq.heappop(free))
    done = start + rng.expovariate(1 / MEAN_SERVICE)
    heapq.heappush(free, done)
    return done


def open_model(rate, seconds=600):
    """Requests arrive on their own clock, as real users do."""
    rng, clock, free, times = random.Random(1), 0.0, [], []
    free = [0.0] * WORKERS
    while clock < seconds:
        clock += rng.expovariate(rate)
        times.append(serve(clock, free, rng) - clock)
    return len(times) / seconds, times


def closed_model(users, seconds=600):
    """Each test user waits for a reply before sending again."""
    rng, free, times = random.Random(1), [0.0] * WORKERS, []
    ready = [0.0] * users
    while ready[0] < seconds:
        sent = heapq.heappop(ready)
        done = serve(sent, free, rng)
        times.append(done - sent)
        heapq.heappush(ready, done)
    return len(times) / seconds, times


def percentile(times, p):
    return sorted(times)[int(len(times) * p)]


def row(label, result):
    rate, times = result
    p50, p99 = percentile(times, .50), percentile(times, .99)
    verdict = "ok" if p99 <= TARGET_P99 else "too slow"
    print(f"  {label:<12}{rate:>7.0f}{p50 * 1000:>9.0f}"
          f"{p99 * 1000:>9.0f}  {verdict}")


print(f"Workers can do {WORKERS / MEAN_SERVICE:.0f} requests/s")
head = f"  {'':<12}{'req/s':>7}{'p50 ms':>9}{'p99 ms':>9}"
print("Open model: we choose the arrival rate")
print(head)
for rate in (50, 100, 125, 150, 175, 190):
    row(f"rate {rate}", open_model(rate))
print("Closed model: we choose the number of users")
print(head)
for users in (2, 4, 8, 16):
    row(f"{users} users", closed_model(users))
```

```text
Workers can do 200 requests/s
Open model: we choose the arrival rate
                req/s   p50 ms   p99 ms
  rate 50          49       14       91  ok
  rate 100        100       16       94  ok
  rate 125        125       18      101  ok
  rate 150        149       23      116  ok
  rate 175        175       37      200  too slow
  rate 190        190       81      645  too slow
Closed model: we choose the number of users
                req/s   p50 ms   p99 ms
  2 users          99       14       93  ok
  4 users         200       14       92  ok
  8 users         200       35      116  ok
  16 users        200       76      162  too slow
```

The workers can do 200 a second, but at 175 the p99 is already too slow. With the 120 ms target, the capacity is **150 a second**. Now look at the closed test. With 8 users it reports 200 requests a second with a p99 that passes, so someone would write "one server does 200". Real traffic at 190 has a p99 of 645 ms. The closed test never let a queue grow: it had at most 8 requests in existence.

### Servers, growth and doubt

`plan.py` sizes the fleet for zone loss, dates the limits and tries all 243 combinations of five uncertain inputs. The limits of 3,000 rows and 5,000 queries a second are example figures for one database server.

```python
from itertools import product
from math import ceil, log

PEAK = 1200            # requests per second, from estimate.py
PER_SERVER = 150       # comfortable limit, from a load test


def fleet(peak, zones):
    """Servers so that losing one zone still leaves enough."""
    needed = ceil(peak / PER_SERVER)
    per_zone = ceil(needed / (zones - 1))
    return per_zone, per_zone * zones


print(f"Peak {PEAK}/s, {PER_SERVER}/s per server")
for zones in (2, 3):
    per_zone, total = fleet(PEAK, zones)
    print(f"  {zones} zones: {total} servers,"
          f" {PEAK / total:.0f}/s each;"
          f" one zone lost: {PEAK / (total - per_zone):.0f}/s")

print("Months of growth at 5% until a safe limit is reached")
for name, now, limit in [("app servers (max 24)", PEAK, 2400),
                         ("rows written per s", 479, 3000),
                         ("read queries per s", 894, 5000)]:
    months = log(limit / now) / log(1.05)
    print(f"  {name:<22}{months:>5.0f}")

# Hopeful, expected and fearful value of each uncertain input.
RANGES = {
    "users a day": (500_000, 1_000_000, 3_000_000),
    "requests each": (15, 30, 60),
    "peak factor": (2.0, 3.5, 8.0),
    "cache hit": (0.95, 0.80, 0.60),
    "rows per write": (4, 6, 12),
}


def results(users, each, factor, hit, rows):
    peak = users * each / 86_400 * factor
    return {
        "over 24 app servers": fleet(peak, 3)[1] > 24,
        "over 3,000 rows/s": peak / 15 * rows > 3000,
        "over 5,000 queries/s":
            peak * 14 / 15 * 4 * (1 - hit) > 5000,
    }


expected = [v[1] for v in RANGES.values()]
combos = list(product(*RANGES.values()))
print(f"Does the design change? ({len(combos)} combinations)")
for decision in results(*expected):
    flips = sum(results(*c)[decision] for c in combos)
    alone = []
    for i, (name, values) in enumerate(RANGES.items()):
        one = expected.copy()
        one[i] = values[2]
        if results(*one)[decision]:
            alone.append(name)
    print(f"  {decision:<22}yes in {flips:>3}")
    print(f"    enough alone: {', '.join(alone) or 'none'}")
```

```text
Peak 1200/s, 150/s per server
  2 zones: 16 servers, 75/s each; one zone lost: 150/s
  3 zones: 12 servers, 100/s each; one zone lost: 150/s
Months of growth at 5% until a safe limit is reached
  app servers (max 24)     14
  rows written per s       38
  read queries per s       35
Does the design change? (243 combinations)
  over 24 app servers   yes in  90
    enough alone: users a day, requests each, peak factor
  over 3,000 rows/s     yes in  27
    enough alone: none
  over 5,000 queries/s  yes in  30
    enough alone: none
```

Three results, three different actions.

- **Application servers.** Any one of three inputs, on its fearful value, passes 24 servers. That sounds alarming and is cheap to handle: raise the autoscaling maximum, and check what those servers connect to.
- **Database writes.** No single input pushes writes past the limit. Several must be wrong together. Build one primary, and watch the write rate.
- **Read queries.** The same. If they grow, a replica or a better cache is a change of weeks.

## Worked example

The shop writes its plan on one page. All figures are the assumptions and results above.

**Traffic.** 1,000,000 daily users, 30 requests each. Average 347 a second, peak 1,200. Reads to writes 14 to 1 at the edge, about 2 read queries to each written row at the database. A yearly sale is planned at five times the normal peak, 6,000 a second.

**Application servers.** 150 a second each, from a load test on the real mix. Three zones, so 100 each normally: **12 servers**.

**Database.** A primary and two replicas, **one per zone**. The replicas are there to survive failure. At 894 queries and 479 rows a second, the primary alone could serve the load, and it must be able to after a failover.

**Disks.** 131 GB per copy after three years at 70% full. Choose 200 GB to leave room for the write-ahead log and for being wrong.

**Files.** About 7 TB of photos in the first year, in object storage. Logs kept 30 days, about 1.5 TB after a year.

**Network.** 24 MB/s of API traffic. Media of 300 TB in 30 days, through a CDN. At an **example** price of $0.02 per GB, that is $6,000 a month, more than the servers are likely to cost. Smaller pictures are worth real effort.

**The sale.** 6,000 a second is 60 servers at 100 each. The database would get about 4,500 queries and 2,400 rows a second, below the example limits but no longer far below. So: load test the whole system at 6,000 before the date, raise the server count beforehand, check that the database accepts the connections 60 servers open, and decide what to switch off if it is not enough.

**When to look again.** Each month, compare the forecast with measured traffic. Google's guide says to [validate old forecasts against reality until they consistently match](https://sre.google/sre-book/service-best-practices/). Rerun the load test after large releases.

## Trade-offs

| Approach | Good at | Pays with | Suits |
|---|---|---|---|
| Back-of-envelope estimate | Choosing a design in an hour | Errors of two to ten times | New systems, early choices |
| Load test | Real limits and failure modes | Effort, a test environment | Before launches and sales |
| Forecast from production data | Dates for action | Needs history, misses surprises | Running systems |
| Autoscaling, little forecasting | Follows demand | Limits and databases still need a plan | Stateless layers |
| Large fixed headroom | Simple and safe | Paying for idle machines | Small or critical systems |

Do not spend a week estimating a tool for fifty colleagues. One server and a backup are enough, and ten times the expected load would not change that. Elastic platforms reduce the work for stateless layers, but they do not remove it: quotas, database limits and bills still have numbers.

## In real systems

**Shopify** reported that in 2024, on Black Friday, it [peaked at 284 million requests a minute at the edge and 80 million on application servers](https://shopify.engineering/bfcm-readiness-2025), about 4.7 million and 1.3 million a second, pushing 12 TB a minute, which is 200 GB a second or 1.6 Tbit/s. The same post describes preparing for 2025 from March: modelling traffic from history and merchant growth, giving the estimates to its cloud provider, and running scale tests of the whole platform at forecast levels.

**Shopify** had written in 2020 that, with that year unusually hard to predict, it [forecast several scenarios](https://shopify.engineering/capacity-planning-shopify) with the cloud needs of each, and then tested the plan with load.

**Google's** SRE book describes the usual cycle of collecting a demand forecast and building a plan to meet it, and says that [such plans are brittle](https://sre.google/sre-book/software-engineering-in-sre/), disrupted by seemingly small changes. Its answer is to record what a service owner **wants**, such as how many failures to survive, and let software derive the resources.

**AWS**, as above, sizes for the loss of a zone in advance rather than [launching replacements during the failure](https://builder.aws.com/content/3K9SiqiJ369TGkkGzqPM95BuYWI/static-stability-using-availability-zones).

## Common mistakes

**Designing for the average.** The system fails at the busiest hour, which is when it matters.

**Bits for bytes.** A plan is off by eight times.

**Counting users instead of requests.** "A million users" says nothing until you say how often they act.

**Storage without indexes or copies.** The measured table needed three times its column sizes, before any replica.

**Testing with a closed model only.** The reported capacity is one the server cannot really hold.

**Running at the limit normally.** The first zone failure or deployment tips it over.

**Scaling the easy layer.** Forty application servers in front of one database that was never counted.

**False precision.** "1,197.9 requests a second" from guesses invites people to believe the guesses.

**Estimating once.** Traffic and code both change. A year-old capacity figure is a guess.

## Exercises

### 1. Quick conversion

A service receives 5 million requests a day, with a peak factor of 4. Each response is 50 kB. Give the average rate, the peak rate and the peak bandwidth in Mbit/s.

<details><summary>Solution</summary>

Average: 5,000,000 ÷ 86,400 ≈ **58 a second**. Peak: about **231 a second**. Bytes: 231 × 50,000 ≈ 11.6 MB/s, which is × 8 ≈ **93 Mbit/s**. A 100 Mbit/s link would be nearly full, so it is not enough.

</details>

### 2. Storage with copies

A chat service stores 2 million messages a day at 500 bytes each, indexes included, for one year, on a primary with two replicas. No growth. How much disk, if disks may be 70% full?

<details><summary>Solution</summary>

Per day: 2,000,000 × 500 B = 1 GB. A year: 365 GB. Three copies: 1,095 GB. At 70%: 1,095 ÷ 0.7 ≈ **1.56 TB**, or about 522 GB per server. Backups are extra.

</details>

### 3. A fourth zone

In `plan.py`, add 4 to the list of zones. Predict the number of servers and the normal load on each, then run it.

<details><summary>Solution</summary>

8 servers are needed after a loss. Three zones must hold them, so 3 per zone, and 12 in total: 100 a second each, and 9 servers, at 133, after losing a zone. Four zones give no saving here because 8 does not divide by 3, so a server is rounded up in each. With larger fleets the saving appears: more zones mean each holds a smaller share that must be replaced.

</details>

### 4. Break the load test

In `loadtest.py`, change `WORKERS` to 8, keeping the service time, and change the open model's rates to 300, 325, 350 and 375. Predict the capacity. Is it twice the old 150, or more?

<details><summary>Solution</summary>

The workers can now do 400 a second, and the capacity found is **325**, more than twice 150. The server can carry a higher **share** of its maximum than before, because with more workers sharing one queue, a request is less likely to find all of them busy. This holds for workers that share one queue. It does not mean that two separate servers behave like one with twice the workers.

</details>

### 5. Design challenge

A ticket shop opens a sale of 8,000 seats at noon. It expects 50,000 fans. Each makes about six requests to choose and buy, and reloads while waiting. Estimate the load, say what limits the design, and what you would measure.

<details><summary>Solution</summary>

Base: 50,000 × 6 = 300,000 requests. If most arrive in the first five minutes, that is 1,000 a second on average. The first seconds are far worse, and reloading could double or triple everything. So state a range, perhaps 2,000 to 6,000 a second at the start. These are guesses.

Reads of the event page are the same for everyone: cache them and serve them from a CDN. The limit is the **writes**. At most 8,000 seats can be sold, but all 50,000 may try, on the same few rows. More application servers do not help there. Put a queue or a waiting room in front that admits buyers at a rate the database has been measured to sustain, and tell the rest where they stand. Start the servers before noon. Load test the purchase path with an open model, on seats that really contend. Measure page views per fan and the arrival curve from an earlier sale if there is one.

</details>

## Check your understanding

```quiz
? A service has 8,640,000 requests a day. What can you say about the rate it must carry?
- It must be built to carry 100 a second and never any more than that :: That is the average. Traffic is never spread evenly over a day.
+ The average is 100 a second and the peak is higher :: Yes. Find the peak from logs, or assume a factor and say so.
- The peak is exactly 100 times the average, as a fixed rule of thumb :: Nothing fixes the factor. It depends on who uses it and when.
- It cannot be estimated without a load test :: A load test tells what a server can do, not what will arrive.
@ requests per second

? A shop measures 20 reads for every write at its front door. It adds a cache with a 90% hit rate, and each write changes five rows. Why can the database still be write-heavy?
% Scenario
+ The cache removes reads only, and writes grow into rows :: Yes. Two rows of reads remain for five rows written, if each read is one query.
- A cache makes every write reach the database twice over instead :: Some designs write to cache and database, but the database sees one write.
- Replicas turn reads into writes :: Replicas repeat writes. They do not turn reads into writes.
- The ratio at the front door is measured wrongly :: It can be right there and different one layer down.
@ read/write ratios

? A table's columns add up to 100 bytes a row, for 10 million rows. Which plan for disk is soundest?
- 1 GB, since that is rows times bytes :: It ignores row headers, indexes, copies and free space.
- 3 GB, for three copies of 1 GB :: Copies are counted, but each copy is larger than the column total.
+ Load sample rows, measure, then count copies and room :: Yes. Indexes and headers can multiply the figure several times.
- 100 GB, to be safe whatever happens :: A guess with no basis can be wrong in either direction, and costs money.
@ storage estimation

? A service sends 2,000 responses a second of 100 kB each. Is a 1 Gbit/s link enough?
% Calculation
- Yes, since 200 MB is less than 1 GB :: The link is 1 gigabit, which is 125 megabytes a second.
+ No, it needs about 1.6 Gbit/s :: Yes. 200 MB/s times 8 is 1.6 gigabits a second.
- Yes, if the responses are sent over HTTP/2 :: A newer protocol does not remove the body bytes.
- No, it needs 200 Gbit/s :: That multiplies the units wrongly. 200 MB/s is 1.6 Gbit/s.
@ bandwidth estimation

? A closed-model test with 10 virtual users reports 500 requests a second with a good p99. In production, latency explodes at 450. What is the likely cause?
% Debugging
- The production servers are much slower than the servers used in the test :: Possible, but the test method already explains a result like this.
+ The test slowed its sending when the server slowed :: Yes. No queue could grow past 10, while real users keep arriving.
- Ten users is too few to warm up the cache :: A cold cache would make the test look worse, not better.
- The p99 was computed from too many samples :: More samples make a percentile steadier.
@ load testing

? Three zones, a comfortable limit of 200 requests a second per server, and a peak of 2,400. To survive losing one zone, how many servers?
% Calculation
- 12, four in each zone :: That is 200 each at peak, so losing a zone leaves 8 servers at 300.
+ 18, six in each zone :: Yes. 12 must remain after a loss, so six per zone.
- 24, eight in each zone :: It survives, with more spare than the requirement asks for.
- 13, one spare server :: One spare covers a server, not a zone of four or more.
@ headroom

? The estimate says 400 writes a second. A single database comfortably does 5,000 in your load test. The inputs could be wrong by three times. What now?
% Design
- Shard the database now, so that it is safe in every case :: Sharding is costly, and even three times 400 is far below 5,000.
- Spend a week refining the estimate :: No plausible value changes the decision.
+ Use one database and watch the write rate :: Yes. 1,200 is still far from the threshold. Watch and revisit.
- Add replicas to spread the writes :: Every replica applies every write, so writes are not spread.
@ sensitivity

? Traffic grows 5% a month. Splitting the database would take 9 months, and it reaches its safe limit in 14. When should the work start?
% Capacity planning
- In month 14, at the moment when the safe limit is actually reached :: The work would finish nine months after it was needed.
+ Within about five months :: Yes. 14 minus 9 months of lead time, and earlier for safety.
- After the next incident shows it is needed :: That plans by outage.
- Never, because autoscaling will handle it :: Autoscaling adds stateless servers. It does not split a database.
@ capacity planning

? A colleague says the shop has a million users, so it needs a sharded database. What do you ask, and why?
= How many are active each day, what each does, how many writes that makes per second at the peak, and how much data accumulates. A count of accounts says nothing about load. Compare the peak write rate and data size with what one database has been measured to carry.
! What turns users into load?
@ traffic estimation

? Why should an estimate be written with its assumptions, and not only with its result?
= So that others can challenge or measure each assumption, so that the result can be redone when one changes, and so that it is possible to see which input the decision depends on. A bare number cannot be checked or updated.
! What can a reader do with a bare number?
@ capacity planning
```

## Summary

- **Traffic estimation** goes from people to requests. Build for the **peak**, and estimate planned events separately.
- A **read/write ratio** belongs to one layer. Caches remove reads, and writes reach every replica.
- **Storage** is items × size × time, then growth, indexes, copies, backups and free room. Measure the bytes per row.
- **Bandwidth** is rate × size. Mind bits against bytes, and look for where the large objects are.
- **Capacity** comes from a load test with an **open model**, judged by percentiles.
- Keep **headroom** for failures, such as two thirds of the limit across three zones.
- Precision matters only near a **threshold** where the design changes.

The plan says 12 servers normally and 60 for the sale, with any request going to any server. That holds only if the servers keep nothing to themselves. Sessions in memory and files on a local disk break it. How to remove them, share the load and follow demand is [stateless services and load distribution](https://sanoy24.github.io/system-design-academy-site/stateless-scaling/index.md).

## Mastery checklist

```checklist
I can turn daily users into average and peak requests per second
I can give the read/write ratio at the edge and at the database
I can estimate storage with indexes, copies, growth and retention
I can estimate bandwidth without mixing bits and bytes
I can plan an open-model load test and read where capacity ends
I can size a layer to survive losing a zone
I can date when a resource will run out and allow for lead time
I can say which assumption could change the design
```
