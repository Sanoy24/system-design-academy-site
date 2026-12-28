# Design: Ride Sharing, Then Uber Scale

> Design Uber: driver positions in memory, nearest cars, matching in rounds, one driver never booked twice, lost messages, surge prices, tests and monthly cost.

Source: https://sanoy24.github.io/system-design-academy-site/design-ride-sharing/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> A position is worth four seconds, so keep it in memory. A promise to a rider must hold, so let one row in a database decide it.

Ana stands in the rain and asks for a car. So does Ben, one street away. There is one free car near both of them. It is Dana's.

The system knows where Dana is because the phone in the car said so, three seconds ago. By now Dana may have turned a corner. In four seconds the phone will say something new, and what it said before will be worth nothing.

And then the same system has to say a sentence that must be true: **"Dana is coming to you."** To Ana or to Ben, never to both. Not when two servers think about it at the same moment, not when Dana's phone is in a tunnel, and not when a machine dies between the question and the answer.

So this design handles two kinds of data that could hardly be more different. One arrives 75,000 times a second, and you can throw all of it away. The other changes a few times in a whole trip, and you may not lose any of it. Most bad designs of this system treat both alike.

## What you will learn

By the end of this chapter you should be able to:

- Check with one multiplication whether the numbers of a brief can be true together.
- Find the nearest free cars among many thousands, and show why the first one found is often not the nearest.
- Let an index of a database decide who gets a car, and prove that no driver can be promised twice.
- Say what a driver's phone, the matcher and the rider's app know after any message is lost.
- Explain why more requests can lead to **fewer** rides, and what stops that.
- Split positions by who needs them, and store only those that somebody will ask for.
- Grow the design from one town to the size of Uber.

You need [search](https://sanoy24.github.io/system-design-academy-site/search/index.md), [real-time updates](https://sanoy24.github.io/system-design-academy-site/realtime/index.md), [stream processing](https://sanoy24.github.io/system-design-academy-site/stream-processing/index.md) and [several regions](https://sanoy24.github.io/system-design-academy-site/multi-region/index.md). When an older idea returns, this chapter says in a sentence what it is.

## Start with a taxi office

Before there were phones in cars, a taxi office had one person at a desk, with a map and small pins. Each driver called now and then: "I am at the station". The person moved a pin. The old place of the pin was not written down anywhere, because nobody would ever ask for it.

When a rider called, the person looked at the pins near the address and asked over the radio: "Car 7, can you take Harbour Street?" Then came the important part. The person waited for the "yes", and **wrote it into the book**. From then on car 7 was taken, wherever its pin was.

The pins could be wrong. The book could not. If somebody knocked the map off the table, they put it back up, and after a few minutes of calls the pins were right again. If the book burned, nobody knew who had been promised what.

That is the whole design: **pins in memory, a book on disk, and never a promise from a pin.** The rest of this chapter is about 300,000 pins, and many desks that all write into the book at once.

The comparison breaks in one place. At the desk sat one person, who could not promise car 7 twice at the same moment. We will have many servers, and they can.

## Your turn first

Take 30 to 45 minutes with the problem before you read on. Decide where a position goes when it arrives, and what stops two riders from getting the same car.

*Try this design yourself first: https://sanoy24.github.io/system-design-academy-site/design/#ride-sharing*

## Understand the problem

The request is: "Riders ask for a car. We find a driver nearby, who accepts or not. Then both see each other on a map until the ride ends." The brief adds: 300,000 drivers online at the peak, a position from each every four seconds, 200 trip requests a second at the peak, and a driver found within ten seconds.

| Question | Answer we assume | What it changes |
|---|---|---|
| Must the driver accept? | Yes. They see the way and the price first | An offer can be refused, or never answered |
| How many drivers are asked at once? | One | [Shown below](https://sanoy24.github.io/system-design-academy-site/design-ride-sharing/index.md#how-long-may-a-driver-think): faster is possible, and it has a price |
| Is the price fixed before the ride? | Yes, for five minutes | The price does not depend on the positions |
| What if nobody is found? | After two minutes we say so | No request waits for ever |
| May the rider cancel? | Until the ride begins | A cancel can meet a "yes" halfway |
| Who needs old positions? | Support, for 90 days, and only those of a trip | Most positions are never stored |
| Several cities? | 500. The largest has a tenth of everything | A city is the natural piece to split by |

**Functional requirements**: see a price and the minutes until pickup; ask for a car; offer the trip to a driver, who accepts or refuses; follow the car on the map; arrive, ride, finish; cancel; see old trips.

**Non-functional requirements:**

- **A driver never has two trips, and a rider never two cars.** This one has no percentage.
- **8 of 10 riders have a driver within 10 seconds**, if there are free cars near them. The brief says "should", and we will see why it cannot be all.
- **A trip that has begun goes on**, whatever happens to the part that finds cars.
- **Asking works 99.95% of the time**, 22 minutes of failure a month.
- **A position on the rider's map is at most 10 seconds old**, or the app says that it is old.

Out of scope: payment ([its own design](https://sanoy24.github.io/system-design-academy-site/design-payments/)), driving directions for the driver, ratings, and how a driver is checked before the first day.

### Words

| Word | Meaning here |
|---|---|
| **Position** | Latitude, longitude and time, from a phone |
| **Free** | A driver who is online and has neither a trip nor an offer |
| **List** | All free drivers of a city by place, in memory |
| **Offer** | "Do you want this trip?" to one driver, for 10 seconds |
| **Way** | The drive from the car to the rider, before the ride |
| **Round** | Every 2 seconds, the riders of a city who wait are matched with cars |
| **Matcher** | The program that makes the rounds |
| **Trail** | All positions of one trip, in order |

## Estimate the size

Always begin with the question whether the numbers fit together. A ride takes time. If 200 people a second ask, and 85% of them ride in the end, with 4 minutes for the way and 12 for the ride, how many drivers are busy at one moment? **Things that arrive each second, times the seconds they stay, is how many are there**. This is [Little's law](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md), and it needs no other assumption.

```python
ONLINE, EVERY, ASKED = 300_000, 4, 200       # from the brief
PICKUP, RIDE, SHARE = 4 * 60, 12 * 60, 85      # seconds; % that ride
PEAK = 2.5                                     # peak / average


def show(name, value, unit=""):
    print(f"{name:45}{value:>11,.0f} {unit}".rstrip())


if __name__ == "__main__":
    ride = ASKED * SHARE / 100
    busy = ride * (PICKUP + RIDE)
    show("positions", ONLINE / EVERY, "a second")
    show("requests that become a ride", ride, "a second")
    show("drivers with a trip at one moment", busy)
    show("  on the way to the rider", ride * PICKUP)
    show("  with the rider in the car", ride * RIDE)
    show("free drivers", ONLINE - busy)
    show("  their positions", (ONLINE - busy) / EVERY, "a second")
    print()
    show("the most trips that 300,000 can drive",
         ONLINE / (PICKUP + RIDE), "a second")
    show("drivers that 1,200 rides a second need",
         1200 * (PICKUP + RIDE))
    print()
    day = ASKED / PEAK * 86_400
    show("requests a day", day)
    show("  rows in a year, millions", day * 365 / 1e6)
    trail = ride / PEAK * (PICKUP + RIDE) / EVERY * 86_400
    show("positions of trips a day, millions", trail / 1e6)
    show("  at 40 bytes each", trail * 40 / 1e9, "GB")
```

```text
positions                                         75,000 a second
requests that become a ride                          170 a second
drivers with a trip at one moment                163,200
  on the way to the rider                         40,800
  with the rider in the car                      122,400
free drivers                                     136,800
  their positions                                 34,200 a second

the most trips that 300,000 can drive                312 a second
drivers that 1,200 rides a second need         1,152,000

requests a day                                 6,912,000
  rows in a year, millions                         2,523
positions of trips a day, millions                 1,410
  at 40 bytes each                                    56 GB
```

Read it as a designer:

- **The brief is possible.** 163,000 drivers have a trip, 137,000 are free. If it had said 1,200 rides a second, a number you will find in some designs, it would need over a million drivers. No database can repair that. When two numbers of a brief contradict each other, say so in the first five minutes.
- **75,000 positions a second are the only large number here.** The rest is small: 200 requests, 170 rides.
- **Positions are three streams, not one.** 34,000 a second come from free drivers, and only the matcher cares. 41,000 come from drivers with a trip. A quarter of those, 10,200, are cars on their way to a rider, who looks at the map.
- **Trips are 2.5 billion rows a year.** This is what will fill the database.

## Define the API

Asking for a price and asking for a car are two requests. The first one stores nothing.

```text
POST /v1/quotes
{"from": [52.5200, 13.4050], "to": [52.5000, 13.3000]}

200 OK
{"quote": "eyJwIjoxNDgwLCJ1Ijo3MSwiZSI6...", "price_cents": 1480,
 "pickup_minutes": 4, "valid_seconds": 300}
```

`quote` is a **signed** text with the rider, both places, the price and an end time. When it comes back, the server checks the signature and knows that it promised this price. So a million people who look and do not ride leave no row behind.

```text
POST /v1/trips
Idempotency-Key: 5b0c6a52-58a5-4a5e-9a27-0e4f8f1f9b11
{"quote": "eyJwIjoxNDgwLCJ1Ijo3MSwiZSI6..."}

202 Accepted
{"id": "01a2bd34-07a5-7e9f-bf14-fb1d4a2c76ba",
 "state": "searching"}
```

202 means: stored, but not finished. The app makes the key before it sends the request, and uses the same one when it repeats. The rest arrives over an open connection, a [WebSocket](https://sanoy24.github.io/system-design-academy-site/realtime/index.md#websockets), or by `GET /v1/trips/{id}` if the app was away.

```text
DELETE /v1/trips/01a2bd34-...

200 OK
{"state": "cancelled", "fee_cents": 0}
```

The driver's phone keeps one connection for everything. Each line is one message:

```text
phone:  {"type": "at", "lat": 52.5211, "lon": 13.4102, "t": 1798}
server: {"type": "offer", "trip": "01a2...", "no": 1,
         "minutes": 4, "price_cents": 1480, "answer_in": 8}
phone:  {"type": "answer", "trip": "01a2...", "no": 1, "yes": true}
server: {"type": "yours", "trip": "01a2...", "rider": "Ana"}
phone:  {"type": "step", "trip": "01a2...", "to": "arrived"}
server: {"type": "over", "trip": "01a2...", "why": "cancelled"}
```

Three details matter later. `no` is the number of the offer for this trip, so an answer always belongs to one question. `answer_in` is a length of time and not a moment, because the clock of a phone can be wrong. And the phone counts 8 seconds while the server waits **10**. A "yes" at the last moment then still arrives in time.

| Answer | When | What the app does |
|---|---|---|
| 400 | A place in the sea, or outside our cities | Show it. Do not repeat |
| 401 | Login missing or ended | Log in, repeat with the same key |
| 404 | No such trip, or not yours | Say so |
| 409 | The rider has a running trip, or the ride has begun and cannot be cancelled | Load the running trip and show it |
| 410 | The quote is older than 5 minutes | Ask for a new price and show it |
| 429 | Too many quotes from one account | Wait for `Retry-After` |
| 503 | Database or API away | Try again after 1, 2, 4 s plus a random part, same key |
| `gone`, to a driver | The offer is over | Show "too late", become free |

## Hard decision 1: who is near?

### Where does a position live?

The first idea is a table with one row for each driver, and an update for each position. You will read that a database cannot do this. **Measure before you repeat it.** We put 300,000 rows into PostgreSQL 18 on a laptop, with an index on the map cell, and let one position in five change its cell:

| How the positions arrive | Positions a second | Log written for each |
|---|---|---|
| One by one, 16 connections | 7,000 | 409 bytes |
| 100 in one statement | 398,000 | 154 bytes |

So one by one it fails at a tenth of our 75,000, and in groups of 100 it has room to spare. The gateways that hold the connections can make such groups easily.

Speed is not the reason to keep positions out of the database. These are:

- **It would do the most work for the least valuable data.** 75,000 positions at 154 bytes are 11.5 MB of log a second at the peak, some 400 GB a day. Each byte goes to every replica and into every backup. All trips together write a twentieth of that.
- **It protects what needs no protection.** A database writes to disk so that nothing is lost. If we lose all positions, the phones send new ones within four seconds. No backup is that fast.
- **They would share a fate.** On the evening when positions become too many, trips would get slow, too.

So free drivers go into **Redis**, which keeps data in memory. If it dies, an empty one takes its place, and after four seconds it is full. We never restore it.

And the others? A position goes to those who need it:

| The driver is | A second, at the peak | Who needs it | Where it goes |
|---|---|---|---|
| Free | 34,000 | The matcher | Redis, over the last one |
| On the way to a rider | 10,200 | This one rider, and the trail | Straight to the rider's phone, and into a log |
| With the rider in the car | 30,600 | The trail | The log. The rider's phone knows where it is |

### The nearest is not in the first cell

Now find the nearest free cars. To compare the rider with all 10,000 free cars of a large city takes some two milliseconds, for each question. The [usual trick](https://sanoy24.github.io/system-design-academy-site/search/index.md#places-on-a-map) is to cut the map into cells and to remember the cars in each. Then look into the rider's own cell, and into the ring around it if that is empty, and so on until somebody is found.

It is fast. And it is wrong surprisingly often:

```mermaid
flowchart LR
  subgraph own[Rider's cell]
    C1[Car, 800 m] ~~~ R((Rider at<br/>the edge))
  end
  subgraph next[Next cell]
    C2[Car, 60 m]
  end
  R ~~~ C2
```

1. The rider stands at the right edge of a cell.
2. The search finds a car in the same cell, 800 m away, and stops.
3. The car 60 m away, in the next cell, is never looked at.

The rule for stopping must be another one: **stop when nothing outside the rings that you have seen can be nearer than the best car you have.** `near.py` counts how often the quick rule is wrong, for 10,000 free cars on 40 by 40 km, two thirds of them around 12 busy places.

```python
import math
import random
import time
from collections import defaultdict

SIDE, DRIVERS = 40_000, 10_000               # metres; free drivers


def crowd(r, n):
    """Two of three stand near one of 12 centres, others anywhere."""
    fixed = random.Random(12)
    middle = [(fixed.uniform(0, SIDE), fixed.uniform(0, SIDE))
              for _ in range(12)]
    points = []
    for _ in range(n):
        x, y = r.choice(middle)
        x, y = r.gauss(x, 1500), r.gauss(y, 1500)
        if r.random() < .33:
            x, y = r.uniform(0, SIDE), r.uniform(0, SIDE)
        points.append((min(max(x, 0), SIDE - 1),
                       min(max(y, 0), SIDE - 1)))
    return points


class Cells:
    def __init__(self, points, size):
        self.points, self.size = points, size
        self.cells = defaultdict(list)
        for i, (x, y) in enumerate(points):
            self.cells[int(x // size), int(y // size)].append(i)

    def ring(self, cx, cy, k):                    # k steps away
        for x in range(cx - k, cx + k + 1):
            step = 1 if abs(x - cx) == k else 2 * k
            for y in range(cy - k, cy + k + 1, step):
                yield from self.cells.get((x, y), ())

    def nearest(self, p, careful=True):
        cx, cy = int(p[0] // self.size), int(p[1] // self.size)
        edge = min(p[0] - cx * self.size, p[1] - cy * self.size,
                   (cx + 1) * self.size - p[0],
                   (cy + 1) * self.size - p[1])
        best, found, k, self.seen = math.inf, None, 0, 0
        while k * self.size < 2 * SIDE:
            for i in self.ring(cx, cy, k):
                self.seen += 1
                d = math.dist(p, self.points[i])
                if d < best:
                    best, found = d, i
            # nothing outside ring k is nearer than this
            safe = edge + k * self.size
            if found is not None and (not careful or best <= safe):
                break
            k += 1
        return found, best


if __name__ == "__main__":
    r = random.Random(7)
    points = crowd(r, DRIVERS)
    riders = crowd(r, 1000)
    began = time.perf_counter()
    truth = [min(range(DRIVERS), key=lambda i: math.dist(
        p, points[i])) for p in riders[:100]]
    each = (time.perf_counter() - began) / 100
    print(f"look at all 10,000: {each * 1e3:.1f} ms a search\n")
    print("cell     looked at   microseconds   first found is wrong"
          "   extra way")
    for size in (250, 500, 1000, 2000):
        grid = Cells(points, size)
        assert [grid.nearest(p)[0] for p in riders[:100]] == truth
        seen = 0
        began = time.perf_counter()
        for p in riders:
            grid.nearest(p)
            seen += grid.seen
        each = (time.perf_counter() - began) / len(riders)
        right = [grid.nearest(p)[1] for p in riders]
        quick = [grid.nearest(p, False)[1] for p in riders]
        bad = [q - w for w, q in zip(right, quick) if q > w]
        print(f"{size:4} m{seen / len(riders):12.0f}"
              f"{each * 1e6:15.0f}{len(bad) / len(riders):23.0%}"
              f"{sum(bad) / len(bad):10.0f} m")
```

The times vary from machine to machine. The other columns do not:

```text
look at all 10,000: 2.1 ms a search

cell     looked at   microseconds   first found is wrong   extra way
 250 m          10              9                    17%        63 m
 500 m          29              7                    21%        98 m
1000 m          72             15                    17%       145 m
2000 m         167             23                    10%       167 m
```

- **The quick rule is wrong for 10 to 21% of the riders**, and then the car is about 60 to 170 m farther away than needed. Nobody would notice it in a test. The app shows a car, and it comes.
- **The careful rule costs a few microseconds more.** `safe` is the distance to the edge of what was seen.
- **The size of the cells hardly matters**, as long as a cell holds a few cars. Very small cells mean many empty rings where cars are rare, large ones mean many cars to compare. This is a setting and not a design decision.

We do not have to write this ourselves. Redis has it built in. `GEOADD` stores a member at a place, and [`GEOSEARCH`](https://redis.io/docs/latest/commands/geosearch/) finds members inside a circle, sorted by distance. One warning from its documentation: with `COUNT` and the option `ANY` it is faster, but the results "may not be the ones closest to the specified point". This is our quick rule again. Leave `ANY` out.

### How much does one Redis carry?

Start a Redis for this chapter, on an unusual port:

```bash
docker run -d --name ride-redis -p 127.0.0.1:56391:6379 redis:8
```

`resp.py` is a very small client. Alone it prints nothing:

```python
import os
import socket

PORT = int(os.environ.get("REDIS_PORT", "56391"))


class Redis:
    """Just enough of a client: many commands in one packet."""
    def __init__(self):
        self.sock = socket.create_connection(("127.0.0.1", PORT), 10)
        self.sock.setsockopt(socket.IPPROTO_TCP,
                             socket.TCP_NODELAY, 1)
        self.file = self.sock.makefile("rb")

    def send(self, calls):
        out = []
        for args in calls:
            out.append(f"*{len(args)}\r\n")
            for a in map(str, args):
                out.append(f"${len(a)}\r\n{a}\r\n")
        self.sock.sendall("".join(out).encode())
        return [self.read() for _ in calls]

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
```

`places.py` writes the positions of all 137,000 free drivers twice, 100 in one packet, and then asks who is near. It refuses to run on a Redis that is not empty.

```python
import random
import time

from resp import Redis

CITIES, FREE = 500, 137_000
BIG = 13_700                          # one city has a tenth of all


def degrees(r, city):                 # some 40 x 40 km for each city
    return (city % 100 + r.uniform(0, .36),
            city // 100 * 10 + r.uniform(0, .36))


def note(city, driver, lon, lat, now):
    """One position: where, and when it came."""
    return [("GEOADD", f"free:{city}", f"{lon:.6f}", f"{lat:.6f}",
             driver),
            ("ZADD", f"seen:{city}", now, driver)]


def near(city, lon, lat, km, count=20):
    return ("GEOSEARCH", f"free:{city}", "FROMLONLAT", lon, lat,
            "BYRADIUS", km, "km", "ASC", "COUNT", count, "WITHDIST")


def busy(db):                         # processor seconds of Redis
    text = db.send([("INFO", "cpu")])[0]
    found = dict(line.split(":") for line in text.split("\r\n")
                 if ":" in line)
    return (float(found["used_cpu_user_main_thread"])
            + float(found["used_cpu_sys_main_thread"]))


if __name__ == "__main__":
    r, db = random.Random(5), Redis()
    if db.send([("DBSIZE",)])[0]:
        raise SystemExit("This Redis is not empty. Take another one.")
    home = [0 if d < BIG else r.randrange(1, CITIES)
            for d in range(FREE)]
    try:
        for turn in ("first positions", "next positions"):
            calls = [note(home[d], d, *degrees(r, home[d]), 1000)
                     for d in range(FREE)]
            work, began = busy(db), time.perf_counter()
            for i in range(0, FREE, 100):       # 100 in one packet
                db.send([c for pair in calls[i:i + 100]
                         for c in pair])
            took = time.perf_counter() - began
            print(f"{turn}: {FREE / took:,.0f} a second, "
                  f"{(busy(db) - work) / FREE * 1e6:.1f} "
                  "microseconds of work each")
        size = db.send([("INFO", "memory")])[0]
        used = size.split("used_memory_human:")[1].split("\r\n")[0]
        print(f"memory: {used}\n")
        for km in (1, 3, 6, 40):
            asks = [near(0, *degrees(r, 0), km) for _ in range(500)]
            work = busy(db)
            found = [len(db.send([a])[0]) for a in asks]
            each = (busy(db) - work) / 500 * 1e6
            print(f"within {km:2} km: {each:6.0f} microseconds, "
                  f"{sum(found) / 500:4.1f} drivers")
    finally:
        db.send([("FLUSHDB",)])
```

Times vary. This was a laptop on mains power. On battery it needed two to three times as long:

```text
first positions: 57,238 a second, 4.9 microseconds of work each
next positions: 54,936 a second, 5.1 microseconds of work each
memory: 12.31M

within  1 km:     76 microseconds, 19.6 drivers
within  3 km:    135 microseconds, 20.0 drivers
within  6 km:    267 microseconds, 20.0 drivers
within 40 km:    924 microseconds, 20.0 drivers
```

- **5 to 6 microseconds of work for a position.** 34,000 a second keep one processor core busy for a fifth of the time. The positions a second in the output are the limit of our Python program and not of Redis.
- **12 MB** for all free drivers of 500 cities. The whole moving world fits into the memory of a watch.
- **A small circle is cheaper than a large one**, because Redis looks at everyone inside before it sorts. So the matcher begins with 1 km, and takes 3 and then 6 only if it has too few.
- One machine is enough. A second one stands by in another zone, empty or nearly so.

Each position writes two things: the place, and the time in a second sorted set, `seen:{city}`. **A phone that dies does not say goodbye.** Without the time, its car would stand on the map all night, and the matcher would offer trips to it. So the matcher ignores whoever was not heard for 15 seconds, and removes them.

### Near is not soon

Between Dana and Ana there may be a river. `river.py` is an invented city: 12 by 12 km, streets every 200 m, some of them faster, and a river with three bridges. 150 cars are free. For 400 riders it compares the nearest cars "as the crow flies" with those that are really there first.

```python
import heapq
import math
import random
from statistics import mean

SIZE, STREET = 60, 200               # 60 x 60 corners, 200 m apart
RIVER, BRIDGES = 30, (8, 30, 49)     # between rows 29 and 30


def ways(at, rush):
    """Seconds for one street from this corner, to each neighbour."""
    x, y = at
    for a, b in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
        if not (0 <= a < SIZE and 0 <= b < SIZE):
            continue
        if {y, b} == {RIVER - 1, RIVER} and x not in BRIDGES:
            continue
        main = (b == y and y % 6 == 0) or (a == x and x % 6 == 2)
        yield (a, b), (15 if main else 29) * rush[a, b]


def drive_to(goal, rush):
    """Seconds from every corner to the goal."""
    best, line = {goal: 0}, [(0, goal)]
    while line:
        t, at = heapq.heappop(line)
        if t > best[at]:
            continue
        for near, cost in ways(at, rush):
            if t + cost < best.get(near, math.inf):
                best[near] = t + cost
                heapq.heappush(line, (t + cost, near))
    return best


if __name__ == "__main__":
    r = random.Random(3)
    corners = [(x, y) for x in range(SIZE) for y in range(SIZE)]
    rush = {c: r.uniform(.8, 1.6) for c in corners}
    late = {k: [] for k in (1, 3, 5, 10, 20)}
    for _ in range(400):
        rider, cars = r.choice(corners), r.sample(corners, 150)
        seconds = drive_to(rider, rush)
        by_air = sorted(cars, key=lambda c: math.dist(c, rider))
        truth = min(seconds[c] for c in cars)
        for k in late:
            got = min(seconds[c] for c in by_air[:k])
            late[k].append(got - truth)
    print("nearest by air   the quickest   extra seconds   extra,")
    print("that we check    is missing     on average      1 of 100")
    for k, extra in late.items():
        print(f"{k:8}{mean(e > 0 for e in extra):16.0%}"
              f"{mean(extra):14.0f}{sorted(extra)[395]:17.0f}")
```

```text
nearest by air   the quickest   extra seconds   extra,
that we check    is missing     on average      1 of 100
       1             20%            10              204
       3              4%             1               17
       5              0%             0                0
      10              0%             0                0
      20              0%             0                0
```

**In one case of five the nearest car is not the quickest**, and for one rider of a hundred it costs over three minutes: that car stands on the wrong side of the water. With the first 5 by air, the quickest was among them for all 400 riders here. Real cities have motorways, one-way streets and hills, so we take **10**. That is the pattern of every search: a cheap rough filter, then an exact check on what is left.

The exact check needs a **route server**: a program that has the road map in memory and answers "how many seconds from each of these cars to this rider?". The open source program OSRM has a request for this, called `table`. It [computes the duration of the fastest route between all pairs](https://project-osrm.org/docs/v5.24.0/api/) of places that you send. We run our own, and [the bill](https://sanoy24.github.io/system-design-academy-site/design-ride-sharing/index.md#what-it-costs) will show why.

## Hard decision 2: who gets the car?

### One trip for each driver

The list says that Dana is free. The matcher has read it 100 milliseconds ago. In the meantime another matcher, or the same one in another thread, may have given Dana to Ben. So the list can only propose. **Who decides?**

A common answer is a lock in Redis: whoever sets `lock:dana` first may offer. It works, until Redis is replaced by its empty spare in the wrong second. Then the lock is gone and the promise is not. [Locks with an end time](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md) also end while their owner is slow. The promise must live where it cannot be lost, with the trip itself.

Look at what an offer is. It is not a thing of its own. It is **a state of the trip**: "offered to Dana until 10:15:08". So we need no table of locks and no table of drivers with a state that could disagree with the trips. One row holds everything, and one rule guards it:

```sql
CREATE UNIQUE INDEX one_trip_per_driver ON trips (driver_id)
  WHERE state IN ('offered', 'coming', 'arrived', 'riding');
```

This is a **partial unique index**. It holds only the rows whose state is in the list, and refuses a second row with the same driver. A driver may have ten thousand finished trips and one running. When a trip ends, its row leaves the index by itself, and the driver can have a new one. Nobody has to free anything, so nobody can forget it.

Does it matter so much? The obvious way is to look first, "has Dana a trip?", and then to write. We let 40 connections do that 4,000 times, with 1,000 drivers and no rule in the database. **79 of 985 drivers ended with two trips.** Each connection had looked, had seen nothing, and was right at that moment.

```mermaid
stateDiagram-v2
  [*] --> searching
  searching --> offered: round
  offered --> searching: no, or 10 s
  offered --> coming: yes
  coming --> arrived
  arrived --> riding
  riding --> done
```

1. A request is stored as `searching`. It has no driver.
2. A round writes a driver into it: `offered`. From here on the index protects this driver.
3. A "no" or 10 seconds of silence takes the driver out again. A "yes" makes it `coming`.
4. A driver who cannot come after all sends the trip from `coming` or `arrived` back to `searching`.
5. Two ends are not in the picture. The rider can cancel in every state before `riding`, and after two minutes of searching the trip becomes `nobody`.

Every arrow is **one update that names the state before it**: "make it coming, if it is still offered to Dana, with number 1, and in time". If two arrows start at the same moment, the row lets one pass, and the other finds nothing to change. The whole protocol consists of sentences of this kind.

### How long may a driver think?

A driver needs a moment to look. With a short limit, we ask people who had just raised a finger. With a long one, a phone that lies on the back seat holds up the rider. `offer.py` plays 40,000 searches for each setting. In it, half of the answers come within 3 seconds, one in ten is a "no", and 8% never answer. The server waits two seconds longer than the phone. These are assumptions: replace them with your own numbers.

```python
import random
from statistics import mean

NO, SILENT, ROUND, WAY = .10, .08, 2.0, .3        # shares, seconds


def ask(r):
    """After how many seconds a driver answers, and what."""
    if r.random() < SILENT:
        return 1e9, False
    return min(60, r.lognormvariate(1.1, .55)), r.random() > NO


def find(r, limit, together):
    """Seconds until a driver has the trip, offers, spoiled taps."""
    clock, offers, spoiled = r.uniform(0, ROUND), 0, 0
    while True:
        answers = sorted(ask(r) for _ in range(together))
        offers += together
        yes = [t for t, ok in answers if ok]
        spoiled += sum(t > limit for t in yes if t < 60)
        inside = [t for t in yes if t <= limit]
        if inside:
            return (clock + inside[0] + 2 * WAY, offers,
                    spoiled + len(inside) - 1)
        if all(t <= limit for t, _ in answers):
            clock += answers[-1][0]                  # all said no
        else:
            clock += limit + 2               # the server's reserve
        clock += 2 * WAY + r.uniform(0, ROUND)       # next round


if __name__ == "__main__":
    print("time to   asked     found in   95 of 100   offers    "
          "taps that")
    print("answer    together      10 s      within   a trip    "
          "came to nothing")
    for limit, together in ((4, 1), (6, 1), (8, 1), (12, 1),
                            (20, 1), (8, 3)):
        r = random.Random(1)
        runs = [find(r, limit, together) for _ in range(40_000)]
        times = sorted(t for t, _, _ in runs)
        print(f"{limit:5} s{together:10}"
              f"{mean(t <= 10 for t in times):13.0%}"
              f"{times[38_000]:10.0f} s"
              f"{mean(o for _, o, _ in runs):9.2f}"
              f"{mean(s for _, _, s in runs):13.2f}")
```

```text
time to   asked     found in   95 of 100   offers    taps that
answer    together      10 s      within   a trip    came to nothing
    4 s         1          63%        26 s     1.74         0.44
    6 s         1          78%        19 s     1.35         0.12
    8 s         1          84%        18 s     1.26         0.04
   12 s         1          84%        21 s     1.22         0.01
   20 s         1          84%        29 s     1.21         0.00
    8 s         3          99%         6 s     3.03         1.50
```

- **8 seconds are the best here.** 84% of the riders have a driver within ten seconds, half of them after 5. With 4 seconds, almost every second trip has a driver whose "yes" came too late. With 20, one silent phone costs the whole wait.
- **No limit reaches much more than 84%.** If the first driver does not answer, all 10 seconds are gone. This is why the requirement says 8 of 10 riders and not all.
- **Asking three at once reaches 99%.** The last column is the price: for each trip, one or two drivers say yes and get nothing. Drivers learn quickly that a "yes" is worthless, tap on everything, and stop trusting the app. Some services accept that. We ask one, and could ask two when a rider has waited for long.

The last lesson is about the limit itself. The numbers depend on the shares in the first line of the program. If a new version of the app makes the button smaller, they change, and nobody at the database would know why.

### In turn, or all together?

The rider who waited longest gets the nearest car, then the next one. That sounds fair, and it is what every first version does. Now look at Ana and Ben:

| Minutes | Dana | Emre | Finn |
|---|---|---|---|
| to Ana, who asked first | 2 | 3 | 6 |
| to Ben | 1 | 9 | 7 |

In turn, Ana gets Dana, 2 minutes, and Ben gets Finn, 7. Together that is 9. If we look at both **at the same time**, Ana gets Emre, 3 minutes, and Ben gets Dana, 1. Together 4. Ana waits one minute more, and Ben six less.

To find the pairs with the smallest sum is an old problem, the **assignment problem**, and it is solved exactly by the Hungarian method. `city.py` contains it in 30 lines. It then lets 1,000 drivers work for 90 minutes in a square of 16 km, with rides of 4 to 20 minutes. Riders give up after five minutes. It tries four rules at five levels of demand, up to 40% more than the drivers can carry.

```python
import math
import random
from concurrent.futures import ProcessPoolExecutor
from statistics import mean

SIDE, SPEED, ROUND = 16.0, 25 / 3600, 2       # km, km a second, s
DETOUR = 1.3                                  # roads are not straight


def seconds(a, b):
    return math.dist(a, b) * DETOUR / SPEED


def assign(cost):
    """Pairs with the smallest sum. Not more rows than columns."""
    n, m = len(cost), len(cost[0])
    u, v, owner = [0] * (n + 1), [0] * (m + 1), [0] * (m + 1)
    for i in range(1, n + 1):
        owner[0], j0 = i, 0
        least, way = [math.inf] * (m + 1), [0] * (m + 1)
        done = [False] * (m + 1)
        while owner[j0]:
            done[j0], i0 = True, owner[j0]
            step, j1 = math.inf, 0
            for j in range(1, m + 1):
                if not done[j]:
                    now = cost[i0 - 1][j - 1] - u[i0] - v[j]
                    if now < least[j]:
                        least[j], way[j] = now, j0
                    if least[j] < step:
                        step, j1 = least[j], j
            for j in range(m + 1):
                if done[j]:
                    u[owner[j]] += step
                    v[j] -= step
                else:
                    least[j] -= step
            j0 = j1
        while j0:
            owner[j0] = owner[way[j0]]
            j0 = way[j0]
    return [(owner[j] - 1, j - 1) for j in range(1, m + 1)
            if owner[j]]


def in_turn(riders, cars):
    """The longest waiting first, each takes the nearest car left."""
    left, pairs = set(range(len(cars))), []
    for i, rider in enumerate(riders):
        if not left:
            break
        j = min(left, key=lambda j: math.dist(rider[1], cars[j]))
        left.remove(j)
        pairs.append((i, j))
    return pairs


def together(riders, cars):
    """All riders of the round at once: the smallest sum of ways."""
    cost = [[math.dist(at, car) for car in cars]
            for _, at, _ in riders]
    if len(riders) <= len(cars):
        return assign(cost)
    return [(i, j) for j, i in assign(list(zip(*cost)))]


def run(match, drivers, rate, every=ROUND, limit=math.inf,
        patience=300, minutes=90, seed=1):
    """rate: requests a second. limit: the longest way, in seconds."""
    r = random.Random(seed)

    def spot():
        return r.uniform(0, SIDE), r.uniform(0, SIDE)

    def goal_of(start):                    # a ride of 4 to 20 minutes
        while True:
            far = r.uniform(240, 1200) * SPEED / DETOUR
            turn = r.uniform(0, 2 * math.pi)
            goal = (start[0] + far * math.cos(turn),
                    start[1] + far * math.sin(turn))
            if 0 <= min(goal) and max(goal) <= SIDE:
                return goal
    free, back, waiting = [spot() for _ in range(drivers)], {}, []
    ways, waits, asked, lost, clock, due = [], [], 0, 0, 0, 0
    while clock < minutes * 60:
        clock += ROUND
        warm = clock > 1800                 # the first half hour is
        due += rate * ROUND                 # not counted
        while due >= r.random() and due > 0:
            due -= 1
            start = spot()
            waiting.append((clock - r.uniform(0, ROUND), start,
                            goal_of(start)))
            asked += warm
        free += back.pop(clock, [])
        gone = [w for w in waiting if clock - w[0] > patience]
        lost += len(gone) * warm
        waiting = [w for w in waiting if clock - w[0] <= patience]
        if clock % every or not waiting or not free:
            continue
        pairs = [(i, j) for i, j in match(waiting, free)
                 if seconds(waiting[i][1], free[j]) <= limit]
        for i, j in pairs:
            since, start, goal = waiting[i]
            way = seconds(start, free[j])
            end = clock + way + 60 + seconds(start, goal)
            back.setdefault(math.ceil(end / ROUND) * ROUND,
                            []).append(goal)
            if warm:
                ways.append(way)
                waits.append(clock - since + way)
        out = {i for i, _ in pairs}
        used = {j for _, j in pairs}
        waiting = [w for i, w in enumerate(waiting) if i not in out]
        free = [f for j, f in enumerate(free) if j not in used]
    hours = (minutes - 30) / 60
    return (mean(ways) / 60, mean(waits) / 60, len(ways) / hours,
            lost / max(1, asked))


RULES = {
    "in turn": (in_turn, math.inf),
    "in turn, up to 6 min": (in_turn, 360),
    "together": (together, math.inf),
    "together, up to 6 min": (together, 360),
}

DRIVERS = 1000
MOST = DRIVERS / (4 + 12 + 1) / 60              # rides a second


def one(job):
    rule, demand = job
    match, limit = RULES[rule]
    return run(match, DRIVERS, MOST * demand, limit=limit)


if __name__ == "__main__":
    demands = (.7, .85, .95, 1.1, 1.4)
    jobs = [(rule, demand) for rule in RULES for demand in demands]
    with ProcessPoolExecutor() as pool:         # on all cores
        done = dict(zip(jobs, pool.map(one, jobs)))
    print("rides an hour, and minutes until the car is there\n")
    print(f"{'requests an hour':22}" + "".join(
        f"{MOST * 3600 * d:9,.0f}" for d in demands))
    for rule in RULES:
        runs = [done[rule, d] for d in demands]
        print(f"{rule:22}" + "".join(f"{x[2]:9,.0f}" for x in runs))
        print(f"{'':22}" + "".join(f"{x[1]:9.1f}" for x in runs))
```

The first line of each rule is the number of rides an hour, the second the minutes from the request to the car:

```text
rides an hour, and minutes until the car is there

requests an hour          2,471    3,000    3,353    3,882    4,941
in turn                   2,471    3,000    3,352    2,203    1,604
                            2.0      2.9      3.7     23.0     28.1
in turn, up to 6 min      2,459    2,963    3,319    3,519    3,616
                            2.0      2.7      3.3      6.7      8.7
together                  2,471    3,000    3,352    3,564    4,050
                            2.0      2.9      3.7      5.3      3.9
together, up to 6 min     2,451    2,954    3,294    3,717    4,065
                            1.9      2.4      2.8      4.1      3.8
```

Read the first rule from left to right. Up to 3,353 requests an hour everything is good. Then 16% more people ask, and there are **a third fewer rides**. With still more requests, there are half as many as before.

This is not an error in the program. It is called a **wild goose chase**, and three economists, one of them at Uber, [described it](https://econpapers.repec.org/RePEc:inm:ormnsc:v:71:y:2025:i:5:p:4377-4395): "high demand sets off a harmful feedback cycle of few idle drivers, high pickup times, and low earnings". It goes like this:

1. More people ask, so there are few free cars.
2. The nearest free car is now far away. It is sent anyway, since it is free.
3. Its driver is on the way for 20 minutes, without a rider. A ride of 12 minutes now costs 33 minutes of a car.
4. So there are even fewer free cars. Go back to 2.

The city is full of cars that drive, and all of them are empty. **The system destroys its own capacity by saying yes to everybody.** You know this from [servers under overload](https://sanoy24.github.io/system-design-academy-site/async-overload/index.md). It is the same loop.

What stops it?

- **A limit for the way.** Whoever has no car within 6 minutes waits. The next car that becomes free near them takes them. With 1,000 drivers and 40% too much demand, this alone brings back 3,616 rides instead of 1,604.
- **All together.** The smallest sum takes the short ways by itself. It reaches 4,050 rides, without any limit.
- **Both** are best on nearly every evening, so we take both.

And look at the first three columns. With enough cars, "together" gives nothing at all. A town with ten cars does not need it.

The price of "together" is fairness. Somebody at the edge of the city is never part of the smallest sum. So each second of waiting makes a pair cheaper: we subtract 5 seconds of way for each second waited. After half a minute this outweighs two and a half minutes of driving.

Longer rounds find better pairs, because more riders and cars are in each. Everybody pays for that with a longer wait. We take 2 seconds, which is an average of one second of the ten that we have.

## Grow the design, one problem at a time

Start with the least that works, find what breaks first, and add only what repairs it. New parts are outlined in amber.

### Stage 1: one town, one server

```mermaid
flowchart LR
  P[Phones] --> S[App server]
  S --> D[("PostgreSQL<br/>trips, positions")]
```

A town has 200 drivers. That is 50 positions a second, written one by one into a table. The app asks "anything new?" every 3 seconds. A request looks for the nearest free driver with one query, and offers.

Only one thing here is not optional: the index `one_trip_per_driver`. It costs one line today. Without it, the first error comes on the first busy evening.

For many towns this is the final design. 200 drivers fill no server.

**What breaks first?** Asking every 3 seconds. An offer that waits 3 seconds for the next question has lost a third of its time. And 300,000 phones that ask are 100,000 requests a second, nearly all with the answer "nothing".

### Stage 2: connections that stay open

```mermaid
flowchart LR
  P[Phones] <--> G[Gateways]:::new
  G <--> S[App<br/>servers]
  S --> D[("PostgreSQL")]
```

1. Each phone keeps one WebSocket to a **gateway**. Positions go up on it, offers come down.
2. A gateway holds connections and knows nothing about trips. It writes "driver 7 is on gateway 3" into a **registry** in Redis, every 30 seconds, and the entry ends after 90. If it finds a new, empty Redis, it writes all its entries again at once.
3. Whoever has a message for a driver looks up the gateway and calls it, [as in the chat system](https://sanoy24.github.io/system-design-academy-site/design-messaging/index.md#stage-2-gateways-apart-from-the-logic).

How many? 300,000 drivers, and we assume 200,000 riders with the app open. A gateway takes 50,000 connections. 10 are enough, and with 15 in three zones, one zone can be lost.

**What breaks next?** The database, from positions that nobody needs a moment later.

### Stage 3: positions move out

```mermaid
flowchart LR
  P[Phones] <--> G[Gateways]
  G -- "free drivers" --> R[("Redis<br/>the list")]:::new
  G -- "place of the car" --> A[Rider's phone]
  S[App servers] --> R
```

1. A gateway collects what arrives in 100 milliseconds, and writes the free drivers to Redis in one packet.
2. If the driver is on the way to a rider, the position goes to this rider's gateway, and to the phone. No database is involved. When one is lost, the next one comes four seconds later.
3. The app draws the car moving smoothly between two positions, so the picture is always four seconds late. Nobody minds. A car that jumps looks broken.

The price is a second system that can disagree with the first. This is why the list only proposes and the index decides.

**What breaks next?** Two app servers look at the same list at the same moment, and riders in a busy street fight for the same car. The index refuses the second one, correctly, and that rider starts again. And each request is decided alone.

### Stage 4: a matcher for each city

```mermaid
flowchart TB
  D[("PostgreSQL")] -- "who waits?" --> M[Matcher]:::new
  R[("Redis")] -- "who is near?" --> M
  O[Route servers]:::new -- "how many minutes?" --> M
  M -- "offers" --> D
```

1. An app server only stores the request.
2. The **matcher** of the city makes a round every 2 seconds: it reads who waits, takes the 10 nearest free cars for each from Redis, asks the route servers for the minutes, and finds the best pairs.
3. It writes each offer into its trip, one transaction for each, and sends it through the gateway.

The largest city has 20 requests a second at the peak, so 40 riders in a round. That is small. One matcher could do all 500 cities. We run three, so that one can die.

Who makes the rounds in which city? A row says so, for 10 seconds at a time:

```sql
UPDATE cities SET matcher = $1, until = now() + interval '10 s'
WHERE city_id IN (
  SELECT city_id FROM cities
  WHERE matcher = $1 OR until IS NULL OR until < now()
  ORDER BY (matcher = $1) IS TRUE DESC, city_id
  LIMIT 200 FOR UPDATE SKIP LOCKED)
RETURNING city_id;
```

Each matcher repeats this every 3 seconds. It keeps its cities and takes those that nobody has. This is a [lease](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md), and you know its weakness: a matcher that stands still for 11 seconds wakes up and believes that the cities are still its own. Then two matchers make rounds in one city. **Here this does no harm at all.** Both propose, and the row of the trip decides. That is what we get for putting the promise into the database: the lease is only there to save work.

**What breaks next?** Nothing about finding cars. But support has a problem: "The driver went a strange way." Nobody knows the way.

### Stage 5: a log for what must be kept

```mermaid
flowchart TB
  G[Gateways] -- "trips only" --> K[["Log, by trip"]]:::new
  K --> T[Trail writer]:::new
  K --> V[Road speeds]:::new
  T --> O[("Object<br/>storage")]:::new
  V --> S[Route servers]
```

1. The gateways write the positions of all drivers with a trip, 41,000 a second, to a **log** such as [Kafka](https://sanoy24.github.io/system-design-academy-site/kafka/index.md). The key is the trip, so the positions of a trip stay in order.
2. The **trail writer** collects them. When a trip is over, it stores the trail as one small piece of an hourly file.
3. A second reader computes [how fast each road is just now](https://sanoy24.github.io/system-design-academy-site/stream-processing/index.md), in windows of five minutes, and gives it to the route servers. Our own cars are the best sensors for traffic that we could have.

Why a log now, when 41,000 a second would also fit into a table? Because there are two readers, with different speeds, and one of them may stop for an hour. A log keeps everything for three days, and each reader has its own place in it.

**What does a phone do in a tunnel?** It has positions and no connection. For a free driver they are worthless afterwards. For a trip it keeps them, and sends them when it is back, each with its own time. So the trail has no hole, and the log may receive a position twice. The trail writer keeps one for each time.

**What breaks next?** The table of trips. After a year it has 2.5 billion rows, and 200 people a second ask for a car in the middle of them.

### Stage 6: finished trips move out

```mermaid
flowchart LR
  A[("trips<br/>running, and<br/>the last day")] -- "each 10 s" --> B[("old_trips<br/>3 months")]:::new
  B -- "each month" --> C[("Object storage<br/>7 years")]:::new
```

A running trip changes six times, and everybody wants it. A finished one never changes, and is read once or twice. So a worker moves finished trips into a second table after a day. `trips` stays at 7 million rows and 4 GB, which fit into memory with all indexes.

There is a technical reason, too. PostgreSQL can split a large table by month, but then a unique index [must include the column by which it is split](https://www.postgresql.org/docs/18/ddl-partitioning.html). "One trip for each driver **and month**" is not our rule. So the table with the rule stays whole and small, and the table of old trips is split.

## The finished design

Press **Step** to follow a request one hop at a time. The map has two riders and three drivers. The buttons above it act for them, the buttons in the parts stop them, and "What goes wrong" chooses an accident. The minutes are those of Ana and Ben from the table above.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/design-ride-sharing/*

Predict, then try. Press **Reset** before each one. Leave "What goes wrong" at **Nothing** and the matcher at **All together**, unless the line says otherwise.

1. **Ana and Ben ask**. Who gets Dana? Then **Reset**, choose **In turn**, and do it again.
2. Choose **Dana does not answer**, then **Ana asks**. How long does Ana wait, and for whom?
3. Choose **A reply to Dana is lost**, then **Ana asks**. Does Dana drive to Ana, or not?
4. Choose **Two matchers run**, then **Ana and Ben ask**. What does the second matcher get?
5. **Ana asks**, then **Stop** on Redis, then **Four seconds go by**. Does Ana still see the car? Then **Start** on Redis: how long is the list empty?
6. **Ana asks**, **Stop** on Gateways, **Ana cancels**. What does Dana do? Then **Start** on Gateways.
7. **Stop** on Gateways, then **Ana asks**. The list still has three names. Why does nobody get an offer?

<details><summary>What happens</summary>

1. All together, Ben gets Dana and Ana gets Emre: 4 minutes in all. In turn, Ana gets Dana, and Ben has to take Finn: 9 minutes.
2. The offer to Dana ends after 10 seconds. Then the trip is searching again, Dana is not asked a second time, and Emre comes.
3. Dana drives. The row says so since the first "yes". The phone asks again, and hears the same.
4. It wants Emre for Ben, a moment after the first matcher has offered Emre to Ana. The index refuses, and nobody notices.
5. Ana sees the car. Its positions never went through Redis. After the start, the list is full with the next positions, four seconds later.
6. The trip is cancelled at once, but Dana cannot know and drives on. As soon as the phone is connected again, it asks for the state of its trip and hears "cancelled".
7. All positions are older than 15 seconds. The matcher does not trust them. Ana's request is stored and waits. When the gateways are back, the next round finds a car.
</details>

### What each part does

| Part | Its job | What it holds | How many |
|---|---|---|---|
| Gateways | Connections, groups of positions | Who is connected here | 15 |
| API servers | Prices, requests, answers | Nothing | 6 |
| PostgreSQL | Trips and offers | **The truth about each trip** | 1 primary, 2 replicas |
| Redis | Free drivers by place, registry | 12 MB, can all be lost | 1, and 1 ready |
| Matcher | A round every 2 s for each city | Nothing | 3 |
| Route servers | Minutes on the road | The road map | 6 |
| Log | Positions of trips, for 3 days | Copies on 3 machines | 3 |
| Object storage | Trails, very old trips | What support may ask for | A service |

**Why 6 API servers?** 1,000 prices a second, if people look five times before they ride, and about 1,200 requests and answers for trips. We assume 1,500 for each server, [as in the first design](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#stage-2-several-app-servers). Two would do. With 6 in three zones, one can be lost while another is updated.

**Why one database?** A request needs about seven commits from "searching" to "done", some 1,400 a second at the peak. The laptop did over 6,000, each trip with all its steps.

**Why 6 route servers?** 1,000 prices a second need a route each, and the matcher sends about 260 questions with 10 cars. We assume that a server with 8 cores answers 1,000 questions a second. Measure this one yourself, with the map of your country: it depends on the size of the map.

### Where the parts stand

```mermaid
flowchart TB
  subgraph A[Zone A]
    a1[5 gateways, 2 API, primary,<br/>Redis, matcher, 2 route, log]
  end
  subgraph B[Zone B]
    b1[5 gateways, 2 API, replica,<br/>Redis, matcher, 2 route, log]
  end
  subgraph C[Zone C]
    c1[5 gateways, 2 API, replica,<br/>matcher, 2 route, log]
  end
  A ~~~ B
  B ~~~ C
```

If a zone is lost:

- **Every ride goes on.** The driver knows the way, and the phone keeps the trail.
- **A third of the phones connect again**, 167,000 of them. Each waits a random time of up to 20 seconds first, so 8,000 a second arrive, and not all at once. Until then these drivers are not in the list.
- **If Redis was there**, the other one takes over. It is full after four seconds.
- **If it was the primary**, a replica takes over, usually within a minute. For that minute nobody can ask, accept or finish. Phones repeat their "yes" and their "done". Offers run out, and their trips are searched for again. No stored trip is lost, since each commit was in two zones.

## Follow each request

### From the request to the "yes"

```mermaid
sequenceDiagram
  participant A as Ana's app
  participant S as API server
  participant D as Database
  participant M as Matcher
  A->>S: POST, key, quote
  S->>D: ask()
  S-->>A: 202 searching
  M->>D: who waits?
  Note over M: 10 cars each from Redis,<br/>minutes from route servers,<br/>best pairs
  M->>D: offer(trip, Dana, 0)
  D-->>M: true
```

```mermaid
sequenceDiagram
  participant M as Matcher
  participant G as Gateway
  participant P as Dana's phone
  participant S as API server
  M->>G: offer 1 for Dana
  G->>P: rings, 8 s
  P->>G: yes, offer 1
  G->>S: answer
  Note over S: answer() in the database:<br/>offered becomes coming
  S-->>G: yours
  G-->>P: yours
  S->>G: tell Ana: Dana, 3 min
```

1. The app shows the price from the quote. Ana taps, and the app sends the key and the quote.
2. `ask()` stores the trip. The index `one_trip_per_rider` refuses a second one, for example from Ana's tablet.
3. On average one second later, the next round begins. It reads all who wait in this city.
4. Redis gives up to 10 fresh cars for each rider, within 1, 3 or 6 km. Cars in the list of refusals are left out. The route servers turn them into minutes. Whatever is over 6 minutes is dropped.
5. The best pairs are computed. For 40 riders this takes milliseconds in a compiled language.
6. `offer()` writes Dana into the row, if it is still searching and nobody made an offer since the matcher read it. **Only after this commit** does anything go to a phone.
7. The phone rings. Dana sees the way, the price and a countdown.
8. The "yes" goes through any API server. `answer()` checks trip, driver, number and time in one update.
9. Both phones are told. From now on Ana's gateway gets Dana's positions.

Stop anybody anywhere:

| It stops after | What is left | What happens next |
|---|---|---|
| `ask()`, before the 202 | A trip that searches | The app repeats with the same key and gets the same trip |
| The round read everything, before `offer()` | Nothing | Another matcher takes the city within 10 s |
| `offer()`, before the phone rings | An offer that nobody sees | It ends after 10 s, the trip is searched for again. Dana is not asked for this trip again |
| "Yes", before `answer()` | An open offer | The phone repeats until it hears something |
| `answer()`, before "yours" | A trip that is coming | The phone repeats, and hears "yours" again |
| "Yours", before Ana is told | Ana still sees "searching" | The app asks for the state every 10 s, and after each new connection |

The third line is the only one that is unfair to somebody: Dana loses an offer without having seen it. It costs Ana 10 seconds. The matcher could send first and store afterwards. Then a crash in between would leave a phone that rings for a trip that nobody promised, and Dana could say "yes" to nothing. **Store first, then speak.**

The time: 50 ms for the request, one second until the round, 200 ms for the round, 100 ms to the phone, about 3 seconds for a human being, and 150 ms back. That is 4.5 seconds when the first driver says yes. `offer.py` says 5 for half of all riders, with every refusal included.

### A cancel meets a "yes"

Ana taps "cancel" in the same second in which Dana taps "yes". Both become an update of the same row. The database lets one wait for the other:

- **The "yes" is first.** The row is `coming`. The cancel is allowed in this state, too, so the trip is cancelled. `cancel()` returns `coming` and Dana's number: Dana must be told, and if this happens minutes later, Ana may have to pay a fee.
- **The cancel is first.** The row is `cancelled`. The "yes" finds no row that is still `offered`, and Dana hears "gone".

There is no third case. Both people hear what is true, whichever message arrives first at their phones.

But Dana can miss the message. Then a car drives to a corner where nobody stands. So a phone never relies on being told. **When it connects, and every 30 seconds during a trip, it asks which trip it has.** Messages are quick, and questions are certain. This design needs both.

### The ride

```mermaid
sequenceDiagram
  participant P as Dana's phone
  participant G as Gateway
  participant A as Ana's app
  participant K as Log
  loop every 4 s, on the way
    P->>G: position
    G->>A: position
    G->>K: position
  end
  P->>G: arrived, riding
  loop every 4 s, with Ana
    P->>G: position
    G->>K: position
  end
  P->>G: done
```

1. When the trip becomes `coming`, Dana's gateway gets a note: "send positions of trip 01a2 to Ana's gateway". Without a new note it looks the gateway up again every 30 seconds.
2. "Arrived", "riding" and "done" are stored by `go_on()`. Each names the step before it, so a repeat changes nothing, and "done" cannot come before "riding".
3. After "riding", Ana's phone is in the car. It uses its own position, and three quarters of the messages to riders are not needed.
4. At "done", the database releases Dana, and with the next position the car is in the list again.

If the phone has no network at the end of the ride, it keeps "done" with its time, and Dana cannot get a new trip until it is delivered. In a garage this can take minutes. It is the right way round: a driver without a network could not get an offer anyway.

## Store the data

First the questions, then the tables:

| Question | How often, at the peak | Answered by |
|---|---|---|
| Who waits in this city? | 250 a second (500 cities, every 2 s) | `trips_searching` |
| Does this driver have a trip? | With each offer, 260 a second | `one_trip_per_driver` |
| Which offers are over? | Once a second | `trips_offered` |
| Which trip do I have? | 160,000 drivers and riders each every 30 s, 11,000 a second | The two unique indexes, on a replica |
| My old trips | Some hundred a second | `old_trips`, by rider or driver |

The fourth line is the largest, and it is only a safety net. It may be a few seconds old, so replicas answer it. A phone that hears "no trip" from a replica asks once more, at the primary, before it believes that.

### The tables

```sql
CREATE TABLE cities (
  city_id  int PRIMARY KEY,
  name     text NOT NULL,
  matcher  text,                -- who makes the rounds here
  until    timestamptz          -- and until when
);

CREATE TABLE drivers (
  driver_id bigint PRIMARY KEY,
  city_id   int NOT NULL REFERENCES cities,
  car       text NOT NULL       -- the plate, shown to the rider
);

CREATE TABLE trips (
  trip_id     uuid PRIMARY KEY DEFAULT uuidv7(),
  rider_id    bigint NOT NULL,
  request_key uuid NOT NULL,    -- made by the app, for repeats
  city_id     int NOT NULL,
  from_lat int NOT NULL, from_lon int NOT NULL, -- millionths of
  to_lat   int NOT NULL, to_lon   int NOT NULL, -- a degree
  price_cents int NOT NULL,
  state       text NOT NULL DEFAULT 'searching' CHECK (state IN
    ('searching', 'offered', 'coming', 'arrived', 'riding',
     'done', 'cancelled', 'nobody')),
  driver_id   bigint,
  offer_no    int NOT NULL DEFAULT 0,
  offer_ends  timestamptz,
  asked_at    timestamptz NOT NULL DEFAULT now(),
  coming_at   timestamptz,
  arrived_at  timestamptz,
  riding_at   timestamptz,
  ended_at    timestamptz,
  UNIQUE (rider_id, request_key)
) WITH (fillfactor = 70);

-- the two rules of this chapter
CREATE UNIQUE INDEX one_trip_per_driver ON trips (driver_id)
  WHERE state IN ('offered', 'coming', 'arrived', 'riding');
CREATE UNIQUE INDEX one_trip_per_rider ON trips (rider_id)
  WHERE state IN ('searching', 'offered', 'coming', 'arrived',
                  'riding');

CREATE INDEX trips_searching ON trips (city_id, asked_at)
  WHERE state = 'searching';
CREATE INDEX trips_offered ON trips (offer_ends)
  WHERE state = 'offered';
CREATE INDEX trips_ended ON trips (ended_at)
  WHERE ended_at IS NOT NULL;

CREATE TABLE refusals (         -- who is not asked again
  trip_id   uuid NOT NULL REFERENCES trips ON DELETE CASCADE,
  driver_id bigint NOT NULL,
  why       text NOT NULL,      -- 'no', 'silent', 'left'
  PRIMARY KEY (trip_id, driver_id)
);

CREATE TABLE old_trips (        -- finished, a table for each month
  LIKE trips INCLUDING DEFAULTS
) PARTITION BY RANGE (ended_at);
CREATE TABLE old_trips_2026_12 PARTITION OF old_trips
  FOR VALUES FROM ('2026-12-01') TO ('2027-01-01');
CREATE INDEX ON old_trips (rider_id, ended_at DESC);
CREATE INDEX ON old_trips (driver_id, ended_at DESC);
```

- **Places are whole numbers**, millionths of a degree, about 11 cm. They take 8 bytes for a place, and two equal places are really equal.
- **`fillfactor = 70`** leaves space on each page, since every row will be changed about six times.
- **There is no column "is free" for a driver.** It would be a second truth beside the trips. Free is whoever has no row in the index.
- **`drivers` holds little**, because this system needs little. Names, papers and bank accounts belong to other services.

Some rows, with short values in place of the long ones:

| trip | rider, driver | state | offer_no, offer_ends |
|---|---|---|---|
| 01a2… | 71, 7 | `coming` | 1, empty |
| 01a3… | 72, 9 | `offered` | 2, 10:15:08 |
| 01a4… | 73, empty | `searching` | 0, empty |
| 01a5… | 74, 7 | `done` | 1, empty |

Driver 7 is in two rows. Only the first is in the index, so the rule holds. The second row is at its second offer: somebody refused before.

A finished trip takes about 575 bytes in `trips`, with all indexes, and 230 in `old_trips`. A day is 4 GB, three months are 146 GB.

### The functions

```sql
-- a rider asks. A repeat with the same key finds the same trip
CREATE FUNCTION ask(rider bigint, k uuid, city int, a int, b int,
                    c int, d int, price int)
RETURNS trips LANGUAGE plpgsql AS $$
DECLARE t trips;
BEGIN
  INSERT INTO trips (rider_id, request_key, city_id, from_lat,
                     from_lon, to_lat, to_lon, price_cents)
  VALUES (rider, k, city, a, b, c, d, price)
  ON CONFLICT DO NOTHING RETURNING * INTO t;
  IF t.trip_id IS NULL THEN
    SELECT * INTO t FROM trips
    WHERE rider_id = rider AND request_key = k;
  END IF;
  RETURN t;                     -- all NULL: another trip is running
END $$;

-- the matcher offers trip t to driver d. It says which state it saw
CREATE FUNCTION offer(t uuid, d bigint, seen int)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  UPDATE trips SET state = 'offered', driver_id = d,
    offer_no = offer_no + 1,
    offer_ends = now() + interval '10 seconds'
  WHERE trip_id = t AND state = 'searching' AND offer_no = seen;
  RETURN FOUND;
EXCEPTION WHEN unique_violation THEN
  RETURN false;                 -- this driver has a trip or an offer
END $$;

-- the driver answers offer number n
CREATE FUNCTION answer(t uuid, d bigint, n int, yes boolean)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF yes THEN
    UPDATE trips SET state = 'coming', coming_at = now(),
      offer_ends = NULL
    WHERE trip_id = t AND state = 'offered' AND driver_id = d
      AND offer_no = n AND offer_ends > now();
    IF FOUND THEN RETURN 'yours'; END IF;
    PERFORM FROM trips WHERE trip_id = t AND driver_id = d
      AND offer_no = n AND state IN ('coming', 'arrived', 'riding');
    RETURN CASE WHEN FOUND THEN 'yours' ELSE 'gone' END;
  END IF;
  UPDATE trips SET state = 'searching', driver_id = NULL,
    offer_ends = NULL
  WHERE trip_id = t AND state = 'offered' AND driver_id = d
    AND offer_no = n;
  IF FOUND THEN
    INSERT INTO refusals VALUES (t, d, 'no') ON CONFLICT DO NOTHING;
  END IF;
  RETURN 'noted';
END $$;

-- every second: offers that nobody answered
CREATE FUNCTION lapse() RETURNS SETOF uuid LANGUAGE sql AS $$
  WITH late AS (
    SELECT trip_id, driver_id FROM trips
    WHERE state = 'offered' AND offer_ends <= now()
    ORDER BY offer_ends LIMIT 500 FOR UPDATE SKIP LOCKED
  ), noted AS (
    INSERT INTO refusals SELECT trip_id, driver_id, 'silent'
    FROM late ON CONFLICT DO NOTHING
  )
  UPDATE trips t SET state = 'searching', driver_id = NULL,
    offer_ends = NULL
  FROM late WHERE t.trip_id = late.trip_id
  RETURNING t.trip_id
$$;

-- the rider cancels. Returns the state before, and who to tell
CREATE FUNCTION cancel(t uuid, rider bigint,
                       OUT was text, OUT driver bigint)
LANGUAGE sql AS $$
  UPDATE trips SET state = 'cancelled', ended_at = now()
  WHERE trip_id = t AND rider_id = rider AND state IN
    ('searching', 'offered', 'coming', 'arrived')
  RETURNING old.state, old.driver_id
$$;

-- the driver goes on: arrived, riding, done
CREATE FUNCTION go_on(t uuid, d bigint, next text)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  UPDATE trips SET state = next,
    arrived_at = CASE next WHEN 'arrived' THEN now()
                 ELSE arrived_at END,
    riding_at = CASE next WHEN 'riding' THEN now()
                ELSE riding_at END,
    ended_at = CASE next WHEN 'done' THEN now() END
  WHERE trip_id = t AND driver_id = d AND state = CASE next
    WHEN 'arrived' THEN 'coming' WHEN 'riding' THEN 'arrived'
    WHEN 'done' THEN 'riding' END;
  IF FOUND THEN RETURN true; END IF;
  PERFORM FROM trips                    -- a repeat is a success
  WHERE trip_id = t AND driver_id = d AND state = next;
  RETURN FOUND;
END $$;

-- the driver cannot come after all: search again
CREATE FUNCTION driver_leaves(t uuid, d bigint)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  UPDATE trips SET state = 'searching', driver_id = NULL,
    coming_at = NULL, arrived_at = NULL
  WHERE trip_id = t AND driver_id = d
    AND state IN ('coming', 'arrived');
  IF FOUND THEN
    INSERT INTO refusals VALUES (t, d, 'left')
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN FOUND;
END $$;
```

Go through `offer()` slowly, since this is where money is lost in other designs:

- `state = 'searching' AND offer_no = seen` means: nothing happened to this trip since I read it. A matcher that slept for a minute changes nothing.
- The index checks the driver. If two offers for Dana arrive at once, the second one waits until the first is committed, and then fails with `unique_violation`. The function turns that into `false`.
- **Each function changes one row of `trips`**, and `lapse()`, the only exception, skips rows that somebody else holds. So two of them can wait for each other only in one direction, and there is no deadlock. That is a reason not to put a whole round into one transaction. Two matchers that offer A, B and B, A would block each other.

`answer()` gives the same reply to the same question. If the first "yes" worked and the reply was lost, the row says `coming`, with this driver and this number, and the phone hears "yours" again.

We let 40 connections call these functions 148,000 times in 20 seconds, at random, for 60 drivers and 80 riders. Each first read a trip, waited up to 4 milliseconds, and then acted on what it had read. **12,931 times a driver heard "yours", and never two drivers for one offer.** No driver had two running trips, and the database counted no deadlock.

### Every key and its lifetime

| What | Where | Lifetime |
|---|---|---|
| `free:{city}`: driver at a place | Redis | Until the next position, an offer, or 15 s of silence |
| `seen:{city}`: driver, time | Redis | The same. Always written together |
| `gate:{driver}` or `gate:{rider}`: gateway | Redis | 90 s, written again every 30 s |
| Quote | The app, signed | 5 minutes |
| Offer | The row in `trips` | 10 s |
| Trip | `trips`, then `old_trips`, then object storage | 1 day, 3 months, 7 years |
| Trail | Log, then object storage | 3 days, 90 days |

If a member of `free` is removed and its time in `seen` is not, or the other way round, nothing breaks: a car without a time counts as old. The matcher removes both.

### The jobs in the background

```sql
-- every 5 seconds: two minutes without a car
UPDATE trips SET state = 'nobody', ended_at = now()
WHERE state = 'searching'
  AND asked_at < now() - interval '2 minutes'
RETURNING trip_id, rider_id;

-- every 10 seconds: finished trips leave the small table
WITH gone AS (
  DELETE FROM trips WHERE trip_id IN (
    SELECT trip_id FROM trips
    WHERE ended_at < now() - interval '1 day'
    ORDER BY ended_at LIMIT 2000 FOR UPDATE SKIP LOCKED)
  RETURNING *
)
INSERT INTO old_trips SELECT * FROM gone;

-- every 5 minutes: trips that cannot be right, for a person
SELECT trip_id, state, driver_id FROM trips
WHERE ended_at IS NULL AND asked_at < now() - interval '6 hours';
```

`lapse()` from above is the fourth, once a second. Each of them asks for the state and not for a list that somebody made earlier. So they can stop halfway, run twice, or run on two machines at the same time. The second statement deletes and inserts in one transaction: a trip is always in exactly one of the two tables. It moves up to 200 trips a second, and on average 80 finish.

At the start of each month a job creates the table for the month after the next. Another one writes the oldest month into object storage, reads it again, compares the number of rows and the sum of prices, and only then drops the table.

**If all these workers stop**, the first thing that hurts is `lapse()`. A trip with a silent driver would wait for ever, and this driver would get nothing else. So it runs in each matcher, and `SKIP LOCKED` lets them share the work.

## Build it

The parts most often wrong are the messages between the phone and the database. `ride.py` plays the whole protocol with four riders, three drivers and **two** matchers that both think they are alone. One message in five is lost. Redis is emptied from time to time. Offers run out at bad moments. Each `yield` is a place where somebody else can act first, and a random number decides who. After every step, the program looks at the whole system from outside.

It can also break the design on purpose, in four ways that are all found in real code:

```python
import random
from collections import Counter

DRIVERS, RIDERS = "ABC", (1, 2, 3, 4)


class City:
    def __init__(self, r, broken):
        self.r, self.broken = r, broken
        self.trips = {}                    # the truth
        self.refused = set()
        self.free = set()                  # the list, only a hint
        self.phones = {d: {"offer": None, "trip": None}
                       for d in DRIVERS}

    def lost(self):                        # one message in five
        return self.r.random() < .2

    # --- the database: each of these is one transaction ----------
    def running(self, d):
        return [t for t, x in self.trips.items() if x["driver"] == d
                and x["state"] in ("offered", "coming")]

    def offer(self, t, d, seen):
        x = self.trips[t]
        if x["state"] != "searching" or x["no"] != seen:
            return False
        if self.running(d) and self.broken != "trust the list":
            return False                   # one_trip_per_driver
        x.update(state="offered", driver=d, no=seen + 1)
        return True

    def answer(self, t, d, n, yes):
        x = self.trips[t]
        mine = x["driver"] == d and x["no"] == n
        if yes and self.broken == "a late yes counts":
            if x["state"] in ("searching", "offered", "coming"):
                x.update(state="coming", driver=d)
                return "yours"
        if yes and mine and x["state"] == "offered":
            x["state"] = "coming"
            return "yours"
        if yes and mine and x["state"] == "coming":
            if self.broken != "a repeat is refused":
                return "yours"
        if not yes and mine and x["state"] == "offered":
            self.back(t)
        return "gone"

    def back(self, t):                     # no answer, or a "no"
        x = self.trips[t]
        self.refused.add((t, x["driver"]))
        x.update(state="searching", driver=None)

    def finish(self, t, d):
        x = self.trips[t]
        if x["driver"] == d and x["state"] == "coming":
            x["state"] = "done"
        return x["state"]

    # --- everybody else: each yield is a place to be overtaken ---
    def rider(self, t):
        yield
        self.trips[t] = {"state": "searching", "driver": None,
                         "no": 0}
        if self.r.random() < .4:
            for _ in range(self.r.randrange(40)):
                yield
            x = self.trips[t]
            if x["state"] in ("searching", "offered", "coming"):
                x["state"], d = "cancelled", x["driver"]
                yield
                if d and not self.lost():
                    if self.phones[d]["trip"] == t:
                        self.phones[d]["trip"] = None

    def matcher(self):                     # two of them run
        while True:
            waiting = [(t, x["no"]) for t, x in self.trips.items()
                       if x["state"] == "searching"]
            cars = sorted(self.free)
            yield                          # the list gets old here
            for t, seen in waiting:
                able = [d for d in cars if (t, d) not in self.refused]
                if not able:               # in life: a wider circle
                    self.refused = {p for p in self.refused
                                    if p[0] != t}
                    continue
                d = self.r.choice(able)
                if self.offer(t, d, seen):
                    self.free.discard(d)
                    yield
                    if not self.lost():
                        self.phones[d]["offer"] = (t, seen + 1)
                yield

    def driver(self, d):
        phone = self.phones[d]
        while True:
            yield
            if phone["trip"]:
                for _ in range(self.r.randrange(12)):
                    yield                  # on the road
                t = phone["trip"]
                if t and (self.finish(t, d) == "done"
                          or self.broken != "told only once"):
                    phone["trip"] = None   # asked, and it is over
            elif phone["offer"]:
                (t, n), yes = phone["offer"], self.r.random() < .8
                for _ in range(self.r.randrange(12)):
                    yield                  # thinks about it
                said = self.answer(t, d, n, yes)
                yield
                while self.lost():         # no reply: say it again
                    said = self.answer(t, d, n, yes)
                    yield
                phone["offer"] = None
                if said == "yours":
                    phone["trip"] = t
            else:
                yield                      # the position was sent
                self.free.add(d)

    def worker(self):
        while True:
            for _ in range(self.r.randrange(4, 12)):
                yield
            late = [t for t, x in self.trips.items()
                    if x["state"] == "offered"]
            if late:
                self.back(self.r.choice(late))      # 10 s are over
            if self.r.random() < .1:
                self.free.clear()          # Redis starts again


def history(seed, broken=""):
    c = City(random.Random(seed), broken)
    alive = [c.rider(t) for t in RIDERS] + [c.matcher(), c.matcher(),
                                            c.worker()]
    alive += [c.driver(d) for d in DRIVERS]
    for _ in range(4000):
        one = c.r.choice(alive)
        if next(one, "end") == "end":
            alive.remove(one)
        if any(len(c.running(d)) > 1 for d in DRIVERS):
            return "a driver has two riders"
        cars = Counter(p["trip"] for p in c.phones.values()
                       if p["trip"])
        if cars and max(cars.values()) > 1:
            return "two cars drive to one rider"
        over = [x["state"] in ("done", "cancelled")
                for x in c.trips.values()]
        if len(over) == len(RIDERS) and all(over) and not cars:
            return "good"
    if cars:
        return "a car drives to nobody"
    return "a rider waits for ever"


if __name__ == "__main__":
    for broken in ("", "trust the list", "a late yes counts",
                   "a repeat is refused", "told only once"):
        ends = Counter(history(s, broken) for s in range(2000))
        print(f"{broken or 'as designed'}: {ends.pop('good', 0):,}"
              " good")
        for what, n in ends.most_common():
            print(f"    {n:5,} {what}")
```

```text
as designed: 2,000 good
trust the list: 22 good
    1,978 a driver has two riders
a late yes counts: 1,146 good
      553 a driver has two riders
      301 two cars drive to one rider
a repeat is refused: 1,178 good
      820 a rider waits for ever
        2 a car drives to nobody
told only once: 1,917 good
       83 a car drives to nobody
```

- **As designed**: 2,000 good histories, and 20,000 more in a longer run.
- **Trust the list**: the matcher offers to whoever is in Redis. It goes wrong nearly always here, since three drivers have to serve four riders. In a quiet city it would go wrong on Saturday nights.
- **A late yes counts**: the driver tapped, so let them have it. But the offer was over, and somebody else has the trip.
- **A repeat is refused**: the "yes" was stored and the reply was lost. The phone asks again and hears "gone", because the trip is no longer "offered". Now the database waits for a driver who believes that somebody else got the trip. **A rider stands there and sees a car that never moves.** This is the worst of the four, because no rule is broken and no alarm rings.
- **Told only once**: the message "cancelled" is lost, and the phone never asks. Rare here, and very annoying for the one who drives.

A test that has never failed proves little. The four broken versions show that this one can.

The program leaves out the clock: an offer can end at any time and not after 10 seconds. That is stricter than life. It also leaves out arriving and riding, and drivers who give a trip back.

## What it costs

`cost.py` uses the list prices of Amazon in Virginia, from [its public price files](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/using-ppslong.html), read on 27 and 28 December 2026: load balancer as published on 10 December, storage on 14 December, traffic on 16 December, databases on 18 December, machines and Redis on 24 December. Disks for the log cost [$0.08 for a GB and month](https://aws.amazon.com/ebs/pricing/). The price for bought routes is [Google's list](https://developers.google.com/maps/billing-and-pricing/pricing) for "Compute Route Matrix Essentials" on 28 December, which charges for each pair of car and rider.

```python
HOURS, MONTH = 730, 730 * 3600
AVERAGE = 200 / 2.5                          # requests a second
RIDES = AVERAGE * .85 * MONTH
G = 2**30


def tiers(amount, steps):
    total, start = 0, 0
    for end, price in steps:
        total += max(0, min(amount, end) - start) * price
        start = end
    return total


OUT = [(10_240, .09), (51_200, .085), (153_600, .07),
       (float("inf"), .05)]
# to phones: 10,200 positions a second at the peak, 300 bytes each,
# and as much again for everything else
sent = 10_200 / 2.5 * 300 * 2 * MONTH / G
log = 40_800 / 2.5 * 60 * 86_400 / G         # a day of positions
trails = RIDES * 1200 / G                    # a month, compressed
parts = {
    "15 gateways, 4 cores": 15 * .145 * HOURS,
    "6 API servers, 2 cores": 6 * .0725 * HOURS,
    "3 matchers, 4 cores": 3 * .145 * HOURS,
    "6 route servers, 8 cores": 6 * .319 * HOURS,
    "3 databases, 4 cores, 32 GB": 3 * .478 * HOURS,
    "  their disks, 500 GB each": 3 * 500 * .115,
    "2 Redis, 13 GB": 2 * .219 * HOURS,
    "3 log servers, 4 cores": 3 * .145 * HOURS,
    "  their disks, 3 copies of 3 days": log * 9 * .08,
    "network load balancer": (.0225 + 5 * .006) * HOURS,
    f"bytes to phones, {sent / 1024:.0f} TB": tiers(sent, OUT),
    "trails after a year": trails * 12 * .023,
}
total = sum(parts.values())
for name, dollars in parts.items():
    print(f"{name:37}{dollars:10,.0f}")
print(f"{'together, dollars a month':37}{total:10,.0f}")
print(f"{'for a thousand rides, in cents':37}"
      f"{total / RIDES * 1e5:10.1f}\n")

pairs = AVERAGE * MONTH * 1.3 * 10           # 1.3 rounds, 10 cars
bought = tiers(pairs, [(1e5, .005), (5e5, .004), (1e6, .003),
                       (5e6, .0015), (float("inf"), .00038)])
print(f"times from car to rider: {pairs / 1e9:.1f} billion a month")
print(f"  bought from a map service: {bought:,.0f} dollars")
```

```text
15 gateways, 4 cores                      1,588
6 API servers, 2 cores                      318
3 matchers, 4 cores                         318
6 route servers, 8 cores                  1,397
3 databases, 4 cores, 32 GB               1,047
  their disks, 500 GB each                  172
2 Redis, 13 GB                              320
3 log servers, 4 cores                      318
  their disks, 3 copies of 3 days            57
network load balancer                        38
bytes to phones, 6 TB                       539
trails after a year                          55
together, dollars a month                 6,166
for a thousand rides, in cents              3.5

times from car to rider: 2.7 billion a month
  bought from a map service: 1,046,286 dollars
```

Not included: people, support, map pictures in the apps, text messages, card fees, logs, backups, traffic between zones, tax and discounts.

- **Three and a half cents for a thousand rides.** With a price of $14.80 for one ride, the servers are nothing. If this design saves money, then by better pairs of cars and riders, not by smaller machines.
- **The largest line are the gateways**, and their number comes from the connections. A gateway that carries 100,000 halves it, and doubles the crowd that comes back when one dies.
- **Bought routes would cost a million dollars a month**, 170 times everything else together. This is the number that puts six route servers into the design. For a town with 200 rides a day it is the other way round: 78,000 pairs a month cost about $340 after the free 10,000, and nobody has to look after a map.
- **Trails cost $55 a month** after a year. We delete them after 90 days for another reason: a trail shows where a person lives.

### How much of it do you need?

| Size | Build | Leave out |
|---|---|---|
| **Start**, one town, some hundred drivers | One server and PostgreSQL, with positions in a table, and bought routes | Redis, matcher, log, own route servers |
| **Growing**, some cities, 10,000 drivers | Gateways, positions in Redis, a matcher, trails | Own route servers, until the bill for bought ones hurts |
| **Large**, our brief | All of it | A database for each city |

What must be right from the first day, because it is hard to change later: the index `one_trip_per_driver`, the number of the offer in every answer, the key for each request, the city in every row, and phones that ask for their state.

## Find the limits, then scale

**The first limit is the number of cars.** No server repairs that. The matcher can waste fewer minutes, and the price can bring riders and drivers together, see [below](https://sanoy24.github.io/system-design-academy-site/design-ride-sharing/index.md#what-if-there-are-too-few-cars).

**The second is the largest city.** Its matcher sees 40 riders in a round and perhaps 14,000 free cars. If a round takes longer than 2 seconds, split the city along a river or a motorway. At the border, both matchers may propose the same car, and the index decides, as always.

**The third is the database**, at about four times this traffic. Then give each half of the cities a database of its own. No trip touches two cities, and no query joins them. Only "my old trips" of a person who travels must ask several. That is why every row has its city from the first day.

**Redis is far from its limit.** It could carry five times the free drivers on one core. The list can also be split by city.

## When parts fail

| What fails | What people notice | Why, and what we do |
|---|---|---|
| Dana's phone, no network | Ana's map stands still, and says "last seen 40 s ago" | After 60 s Ana may choose another car. Dana's trip then ends with a note |
| One gateway | Its phones connect again within 20 s | Free drivers are missing from the list so long |
| All gateways | No new car. Rides go on | The list is older than 15 s, so the matcher offers nothing |
| Redis | No offers for up to half a minute | An empty one takes over, and is full 4 s later |
| Matchers, all | Requests wait. The app gives up after 2 minutes | Nobody makes rounds. Rows are safe |
| Route servers, all | A few cars come from the wrong side of the river | The matcher guesses from the distance. No price can be made for a new request, so the app uses a rough one per km |
| Log | Nothing | Phones keep their trails and send them later |
| Trail writer | Support sees no new trails | It goes on where it stopped, for up to 3 days |
| Database, primary | Nobody can ask, accept or finish for a minute | A replica takes over. Phones repeat |
| API servers, all | The same, until they are back | Rides on the road go on |
| A zone | See [where the parts stand](https://sanoy24.github.io/system-design-academy-site/design-ride-sharing/index.md#where-the-parts-stand) | |

**The rider's app must never lie.** If the last position is over 10 seconds old, it says so and stops moving the car. A car that keeps rolling smoothly along the street, because the app guesses, is worse than one that stands still with a time beside it.

**A silent driver is the hardest case**, because we cannot know. The phone may be in a tunnel with Ana already in the car. So the system never cancels by itself. It asks the one person who can see the street: Ana's app shows "Is Dana with you?" after 60 seconds. "No" runs `driver_leaves()`, and the search begins again with Ana at the front.

## Run it every day

The general part is in [the first design](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#run-it-every-day). This is special here:

**A new version of the matcher.** You cannot give it 1% of the riders: they compete for the same cars as the other 99%, so the new rule changes the result of the old one. Compare **times** and not people: the new rule for an hour, the old one for the next, in one city, changing for two weeks. This is called a **switchback** test, and Lyft [evaluated its matching in the same way](https://arxiv.org/abs/2310.13810). Before that, run the new version beside the old one without sending its offers, and look at the pairs.

**A new version of the gateway** sends 50,000 phones away. Close the connections over two minutes, a few hundred a second, and ask each phone to wait a random moment. On Friday evening do not do it at all.

**Restore the database** to an earlier time. Trips from the last minutes are missing or older than life. The phones know more than the database now: Dana has a rider in the car, and the row says `searching`. So after a restore, stop the matchers first. Each phone reports the trip that it believes in, with its state and the number of the offer. A program sets the rows to the later state, and lists for a person what does not fit. Only then do the rounds begin again. Try this once a year with a copy.

**Change the table.** A new state needs a new `CHECK` and a new version of both indexes. Build the new index with `CREATE UNIQUE INDEX CONCURRENTLY` beside the old one, then drop the old one. There must never be a moment without the rule.

**Rights.** The matcher may run `offer` and `lapse` and read three tables. API servers may run the functions for riders and drivers, and cannot update `trips` directly. Nobody may read trails except the support tool, and that writes down who looked at which.

## Know that it works

| Measure | Normal | Wake somebody when |
|---|---|---|
| Riders with a driver within 10 s, where free cars are within 6 minutes | 84% | Below 65% for 10 minutes |
| Rides finished in an hour, against the same hour last week | 90 to 110% | Below 70%, in any large city |
| **Way to the rider, mean, for each city** | 4 minutes | Over 8 for 15 minutes |
| Share of offers that nobody answers | 8% | Over 20% for 5 minutes. Then phones do not ring |
| Offers refused by the index | Under 1% | Over 5% for 10 minutes. The list is wrong |
| Age of the positions the matcher uses, 99 of 100 | 5 s | Over 12 s |
| **A test trip** in a city that does not exist, every minute | A driver after 3 s | Failed twice |
| Drivers with two running trips | **0, by the index** | A nightly query. If it finds one, the index is broken |

These values are examples. Take your own from a normal week.

**The way to the rider is the pulse of a city.** It rises before anything else does, long before riders complain, and it is the first sign of a wild goose chase. No server graph shows it: during such an evening every machine is green, and quieter than usual.

**A trap:** the mean over all cities hides the one that stands still. And "riders who found a driver" looks better when people give up early. So put the number of requests beside it.

**What does 99.95% allow?** 22 minutes in a month in which nobody can ask, or 104,000 of 207 million requests.

## Security and abuse

**A trail is a diary.** It shows homes, doctors and lovers. Before the "yes", a driver sees only the street and the minutes, and a rider sees some cars with places that are rounded to 200 m and have no name. After the ride, neither can see the other any more. Trails are deleted after 90 days, by a rule of the storage that no program can forget. Employees who are curious are the usual danger, so each look is written down, and a person checks some of them each week.

**A list of all drivers can be collected.** If the app shows "cars near you", a program can ask at a thousand places and draw a map of everybody. Hiding the places and giving only distances is not enough: researchers [recovered the precise places](https://arxiv.org/abs/2210.13263) of drivers from the distances of a single request. Limit the quotes of an account, show at most 8 cars, and give them new numbers for each request.

**Phones lie about their place.** Drivers use apps that put them at the front of the queue at the airport. Compare the position with the speed: nobody moves 3 km in 4 seconds. A trail that is perfectly straight, or never on a road, is a sign, too. Do not refuse on one sign. Mark the account and let a person look.

**The quote is signed, and still limited.** Without the rider's number inside, one cheap quote could be sold to others. Without an end, it would be used on the evening when prices are high.

## Worked example: rain on Friday

One city, 1,000 drivers. On a dry Friday, 3,000 people an hour want to ride. At six o'clock it begins to rain, and it becomes 3,900. The team still has the first version of its matcher: in turn, the nearest car, any distance.

**18:00.** Each ride takes a car for 1 minute at the curb, 12 minutes of riding, and 3 minutes of way: 16 minutes. 1,000 drivers can do 60 / 16 × 1,000 = 3,750 rides an hour. 3,900 ask. It is only a little too much.

**18:20.** There are hardly any free cars. The next one that becomes free is taken by whoever waited longest, wherever they are. That is now 8 minutes away and not 3. Each ride costs 21 minutes, and the city can do 2,850 an hour.

**18:45.** The way is 15 minutes. Each ride costs 28, and the city can do 2,140. More people wait, for longer. Half of them give up, some while a car is on its way to them. Its driver has driven 10 minutes for nothing.

**19:00.** The phones of the team ring. All servers are fine. Somebody proposes to add matchers. It would change nothing: the matcher does exactly what it was told.

**19:10.** Somebody looks at the way to the rider and understands. A limit of 6 minutes is a setting, and it is changed. In the next round, 300 riders get no offer. Cars that become free now take somebody around the corner. The way falls to 4 minutes, a ride costs 17, and the city can do 3,500 again.

**19:40.** Still 400 people an hour too many, but they know it after two minutes, and not after twenty.

What does the team write down?

1. **The capacity of a city is drivers × 60 / (way + curb + ride).** Only the way is ours to change.
2. The limit is there from now on, and grows only while there are many free cars.
3. An alarm on the way to the rider, for each city.
4. "All together" is next on the list. In the table above it does better than the limit when far too many people ask: 4,050 rides against 3,616.

The steps in between are worked out from this formula, and `city.py` shows where they end.

## Extend the design

### What if there are too few cars?

Then somebody will not ride, and the only question is who. In turn, it is chance. With a limit, it is those who are far from a car. A **higher price for a while**, usually called **surge**, lets people decide: some take the bus, and some drivers go out because it is worth it.

It needs one more reader and no new part:

1. A stream job reads requests and free drivers, and counts both for each cell of the map, [in windows](https://sanoy24.github.io/system-design-academy-site/stream-processing/index.md) of 5 minutes that move by one. Hexagons are popular for this, since all six neighbours are equally far. Uber [made H3 for it](https://www.uber.com/blog/h3/): "we calculate surge pricing by measuring supply and demand in hexagons".
2. From the two numbers comes a factor, for example 1.4. It is smoothed with the neighbours, so that nobody walks across a street to save five dollars, and it changes by 0.2 a minute at most.
3. The quote contains it. **What was shown is what is paid**, also if the factor falls a minute later.
4. There is an upper limit, and a switch that turns it off for an area. In a flood or after an attack, a person uses it. Decide this before you need it.

If the job stops, the factor goes back to 1 after 10 minutes. The mistake to avoid is to keep the last value for ever.

The economists from above compared this with changes to the matcher. Both can stop the chase, and "surge pricing performs better". The price acts on how many ask, and the matcher only on who is served.

### What if people book for tomorrow?

"Tomorrow at 5:30 to the airport" is a trip with a new state, `booked`, and a time. It is in neither of the two indexes, so its rider can take other trips before. A job looks each minute for booked trips whose time is near: the usual way in this area, plus 15 minutes. It sets them to `searching`, and from there on everything is as before.

This keeps no promise beyond the usual one. If you want to promise a car, ask drivers the evening before. That needs a table of agreements, and rules for the driver who oversleeps. Start with the simple version, search earlier where cars are rare, and tell people honestly what it is.

### What if strangers share a car?

Now a driver has two trips on purpose, and our index forbids exactly that. Do not remove it. Move it:

- A new table `tours`: one row for each car on the road, with its driver, its free seats and the order of its stops. The index becomes "one running **tour** for each driver".
- A trip belongs to a tour. To add one, lock the row of the tour, check the seats and the new order, and write both. Two riders who want the last seat wait for the same row.
- The matcher gets a second kind of candidate: tours that pass near, with the question "how many minutes later does everybody arrive?". The route server answers it with a few more pairs.

The rule survives because it was in one place. In a design with a lock in Redis for each driver, this change would touch every program.

### What changes at the size of Uber?

Uber reports [4.1 billion trips](https://investingnews.com/uber-announces-results-for-third-quarter-2026/) for the third quarter of 2026, deliveries included. That is 45 million a day, or 516 a second on average. We have 80 requests a second on average. **Uber is about six times our brief.** That surprises most people. It is not 1,000 times.

So what is hard there? Not the number of trips.

**Cities are cells.** Nothing in Lisbon needs anything from Lima. So we take our whole design as one [cell](https://sanoy24.github.io/system-design-academy-site/multi-region/index.md#cells), with some hundred cities in it, and make eight or ten of them, in regions near their cities. A new version goes to one cell first. An outage hits a tenth of the world. A small global table says which city is in which cell, and phones keep the answer.

**A person travels.** The account, the cards and the old trips are global, and a trip is local. At the airport of Lima, the app asks the cell of Lima, which knows nothing about this rider and does not need to: the login is a signed token, and the quote is made there. When the trip ends, an event goes to the home region of the rider. "My old trips" may be a minute late, and nobody minds.

**One trip for each driver, in the whole world?** The index works inside one cell. A driver who crosses a border between two cells could be in both lists for a moment. The gateway knows: a phone has one connection, and with it one cell. On a change, the old cell removes the driver from its list and confirms that there is no running trip, and only then the new one adds them.

**A region fails.** Its cities have another region as a spare, [with a copy that is some seconds late](https://sanoy24.github.io/system-design-academy-site/multi-region/index.md#active-passive). For trips this is the case of the restore above: phones know the truth, and the rows are corrected from them. Uber once went further in this direction. Its trips were kept in stores that favoured being available over being exact. It then [moved to a database with real transactions](https://www.uber.com/en-GB/blog/fulfillment-platform-rearchitecture/), and we look at the reasons below.

**Many products share the cars.** Food, parcels, taxis, wheelchairs, cars without a driver. Each has other rules for who can take what. Here the size of the company is the hard part: Uber [names](https://www.uber.com/en-GB/blog/fulfillment-platform-rearchitecture/) over 500 developers and 120 different flows on this one platform.

## Other designs you will meet

**A lock in Redis for each driver.** In most drawings of this system. It is quick, and it moves the promise into the store that we chose because it may forget. If a lock ends while its trip lives, or lives after its trip is over, a program must notice. With the index there is no second place.

**Quadtrees.** A tree that splits a busy area into smaller squares. It is a good structure for things that stand still. With 34,000 changes a second it is always being rebuilt, and shared by many threads. Cells of a fixed size do the same work with a dictionary. Our measurement showed that the size of the cell matters little.

**Every position into Kafka, and everybody reads from there.** Clean, and then the matcher's list is as late as its reader. After a pause, it works through old positions first, which are all worthless. For the list, write straight and forget. For trails, the log is right.

**Ask all drivers near, the first one wins.** The fastest, by `offer.py`, and simple. It fits food and parcels, where a job can lie for a minute and drivers look at a list of jobs anyway. For rides it wastes the attention of drivers. In the database it is even easier: no offers, only one update that sets the driver where none is.

**A wide-column store such as Cassandra for the trips.** It takes many writes in many regions. The rule "one trip for each driver" needs a decision by one judge, which such a store offers only as a special and slower operation. Read what happened to Uber, below, before you choose it for running trips. For old ones it is fine.

## Questions a reviewer will ask

<details><summary>Redis dies at 18:30 on a Friday. What exactly happens?</summary>

Rounds find nobody for as long as it takes to notice and to switch, usually 10 to 30 seconds. Requests are stored and wait. The new Redis is empty. Each gateway notices the new server and writes its registry again, and with the next positions, at most 4 seconds later, all free drivers are back. Then one large round serves everybody who waited. Offers that were open are not touched, since they are in the database. Rides on the road notice nothing, except that a gateway may have to look up an address again.
</details>

<details><summary>Can the same driver get two offers at the same time?</summary>

No. An offer is a trip in the state `offered` with a driver, and the index allows one such row for each driver. The driver can see two offers, one after the other, when the first has ended and its message was late. The phone shows only the newest, and an answer to the old one hears "gone", because its number or its trip no longer fits.
</details>

<details><summary>The server's 10 seconds and the phone's 8: why not one number?</summary>

The phone starts to count when the message arrives, and its answer needs time to come back. With one number, every tap in the last half second would fail, and the driver would see "too late" while the clock still showed one second. The two seconds between them are for the network. If a phone is slower than that, the "yes" fails, and correctly so.
</details>

<details><summary>Why not keep the state "free" in the drivers table? It would be easier to understand.</summary>

Then two rows must change together, the driver and the trip, in every step. If one path forgets it, for example the cancel, a driver is blocked for ever, or gets two trips. You would need a job that repairs it. With one row and an index over its state, the two cannot disagree. Easier to understand is what has fewer ways to be wrong.
</details>

<details><summary>How do you know that a position is old, when phones have wrong clocks?</summary>

The gateway writes the time when the message arrived, from its own clock, and our servers agree within some milliseconds. The time in the message is used only for the trail, to put positions in order. For that, a clock that is an hour wrong does not matter, as long as it runs evenly.
</details>

<details><summary>Do the best pairs not punish people at the edge of the city?</summary>

They would. That is why the seconds that somebody has waited are subtracted from the cost, five for each. After a minute, the rider at the edge has a bonus of five minutes and wins against most others in the middle. The limit of 6 minutes stays, though. If no car is within it, waiting longer does not help, and after two minutes the app says so.
</details>

<details><summary>Why does the price not depend on the trail?</summary>

A price that is known before is what people want, and it makes the positions unimportant for money. A lost or false position can then cost nobody anything. Only if the rider changes the goal on the way does a new quote replace the first one. A service that charges by the kilometre must keep the trail safely, and correct it for bad reception under bridges.
</details>

## Trade-offs

| Decision | Instead of | Because | Redesign when |
|---|---|---|---|
| Free drivers only in memory | A table | New data heals any loss in 4 s | Fewer than some hundred drivers: use the table |
| The promise in one row, with an index | Locks in Redis | It cannot be lost, and nobody must free it | A driver has several trips: move it to tours |
| One driver asked at a time | Three at once | A "yes" is worth something | Riders wait too long, or jobs are not urgent |
| Rounds of 2 s, all together | Each request at once | Shorter ways when cars are rare | A town with a few cars |
| A limit of 6 minutes for the way | Always send somebody | More rides for all | In the country, where every way is long |
| Own route servers | A map service | A million dollars a month | Fewer than some thousand rides a day |
| Trails in a log | In a table | Two readers with their own speed | One reader and one city |
| Fixed price before the ride | By the way driven | Positions carry no money | The law demands a meter |

And when is none of this needed? A company with 30 drivers needs a table, a page that shows it, and a person with a phone. That person knows which driver likes which street, and no matcher does.

## In real systems

**Uber** ran its trips for years in services that kept each trip and each driver in the memory of one owner, with Cassandra and Redis behind them. In its own words, the architecture was built on trading "consistency for availability and latency". When two parts of the system lost sight of each other, for example during a deployment, [concurrent writes could end up overwriting each other](https://www.uber.com/en-GB/blog/fulfillment-platform-rearchitecture/). Accepting a trip had to change two records, the trip and the driver, without a common transaction. For the new version it compared several databases and chose Google's Spanner, for [transactions over many rows and tables](https://www.uber.com/en-UA/blog/building-ubers-fulfillment-platform). Two lessons for us: the promise belongs into a transaction, and Uber reached a great size before it had to change this.

**Uber** also matches in rounds. In the early days the closest driver was sent at once. Now it [waits a few seconds](https://www.uber.com/us/en/marketplace/matching/), so that "a batch of potential rider-driver matches" can gather. The page has a picture with our example: 11 minutes of waiting in one case, 8 in the other.

**Lyft** writes that it uses ["batch matching" every few seconds](https://arxiv.org/pdf/2310.13810), and names the Hungarian method as an example of how to solve it. Its paper is about the weights: it added what a driver's place will be worth in some minutes, learned while the system runs. It reports millions of additional riders each year. The pairs are the simple part, the price of each pair is the art.

**Grab**, in Southeast Asia, first searched by distance through the air, and then built [Pharos](https://engineering.grab.com/pharos-searching-nearby-drivers-on-road-network-at-scale). It keeps the road map and the drivers together in memory, split by city, and spreads along the streets from the rider until it has found enough cars. So it needs no rough filter by air. Each part of the map has two copies in different zones.

**Arrival times** are a system of their own. Uber's route engine adds up the seconds of each road, and a learned model then [predicts the error of that sum](https://www.uber.com/en-US/blog/deepeta-how-uber-predicts-arrival-times/). This model gets more questions a second than any other at Uber, by its own account of 2022.

## Common mistakes

**Trusting the list.** "Redis says free, so offer." It was true when it was written.

**Look, then write.** Two servers look, both see a free driver, both write. Tests by hand never show it. Put the rule into the database.

**Every position into the main database, copied and backed up for ever.** It works on the day of the demonstration, and later the backup is 95% old positions.

**No end for silent phones.** Empty batteries become cars that stand on the map all night and get offers.

**Stopping at the first car found.** Search on until nothing outside can be nearer.

**"Gone" as the answer to a repeated yes.** The rider waits for somebody who thinks that they were too late.

**Believing that a message arrived.** Phones must ask, after each connection and from time to time.

**The nearest car at any distance.** It is kind to one rider and takes a car from three others.

**Testing a new matching rule with a share of the riders.** Both groups use the same cars. Compare hours, not people.

## Exercises

### 1. Nine cells

A colleague wants a simpler search in `near.py`: always look at the rider's cell and the eight around it, take the nearest car there, and go on to the next ring only if all nine are empty. For which sizes of cells is this right, and for which is it wrong? Estimate first, then change the program.

<details><summary>Solution</summary>

A car can be missed only if the best one in the nine cells is farther away than the edge of the nine, which is at least one cell size. So it is right as soon as the nearest car is always nearer than one cell. The program counts 2.1% wrong with 250 m, 0.6% with 500 m, and none with 1,000 and 2,000 m, among 1,000 riders. In the country, with cars 5 km apart, it is wrong again with 1,000 m. The rule with `safe` needs no such thought, and costs nothing.
</details>

### 2. Phones that do not answer

After an update of the app, 20% of the offers are not answered, in place of 8%. How many riders still have a driver within ten seconds? Would a shorter limit help? Change `SILENT` in `offer.py`.

<details><summary>Solution</summary>

72% in place of 84%, with the limit of 8 seconds. 6 seconds give 68% and 4 seconds 55%, so a shorter limit makes it worse: it also throws away good answers. The repair is in the app. This is why the share of unanswered offers has an alarm of its own. For the time until it is repaired, one could leave out drivers who were silent twice in the last hour, or ask two drivers at once.
</details>

### 3. A careless worker

In `ride.py`, the worker that ends offers chooses one and calls `back()` at once. Put a `yield` between the choice and the call, as if it had read a list first and then worked through it. What goes wrong, and which line of `lapse()` prevents it?

<details><summary>Solution</summary>

```python
            if late:
                t = self.r.choice(late)
                yield                          # the list gets old
                self.back(t)
```

49 of 2,000 histories end with "two cars drive to one rider". The driver said yes in the meantime, the trip was `coming`, and the worker takes it away and gives it to the next driver. In `lapse()` the choice and the change are one statement, and `FOR UPDATE` locks each row and checks it again after waiting: `state = 'offered' AND offer_ends <= now()`. A worker that reads trips in one transaction and updates them by number in the next has this error.
</details>

### 4. A second driver after ten seconds

A rider who has waited for 10 seconds shall be offered to **two** drivers at the same time, and the first "yes" wins. Our trip has room for one driver. Design the tables and the "yes".

<details><summary>Solution</summary>

Offers become rows: `offers (trip_id, no, driver_id, state, ends)`, with a unique index on `driver_id WHERE state = 'open'`. The trip has a driver only from "yes" on, and keeps its own index for `coming`, `arrived` and `riding`. Now two rules together say "one trip or one offer", and no index covers two tables. So `offer()` also has to look for a running trip of this driver, and `answer()` must be safe against an offer made at the same moment. The simplest way is to lock one row for the driver first, in both, always the driver before the trip. For the "yes": lock the driver, then the trip. If it is still `searching`, write the driver, set this offer to `won` and all others of the trip to `lost`, and tell those phones. You see what the one row had saved us: a lock, an order of locks, and a second truth.
</details>

### 5. A position every eight seconds

Somebody proposes a position every 8 seconds in place of 4, to save battery and servers. What gets better, what gets worse, and which numbers in this chapter must change with it?

<details><summary>Solution</summary>

37,500 positions a second, half the work for gateways, Redis and the log. On the bill that is little, since gateways are counted by connections. At 50 km/h a car moves 111 m in 8 seconds, so the matcher is more often wrong about the side of a crossing, and the car on the rider's map is 8 seconds late. "Old after 15 seconds" would allow only one lost message, so it must be about 30, and then dead phones get offers for longer. After a loss of Redis the list needs 8 seconds. A better way: every 4 seconds while driving to a rider, every 4 while free and moving, and every 30 while standing. A parked car says nothing new. But then `seen` needs its own limit for parked cars.
</details>

## Check your understanding

```quiz
? A brief says: 100,000 drivers, 500 rides a second, 20 minutes for a whole trip with the way. What do you do first?
- Choose a database that can take 500 rides a second, with room for twice as many on busy evenings :: Any can. The numbers have a larger problem.
- Multiply 100,000 drivers by the positions a second :: Useful later. First check whether the brief is possible.
+ Say that the numbers do not fit, since 500 a second for 1,200 seconds need 600,000 drivers :: Yes. What arrives each second, times how long it stays, is how many are there at once.
- Add a second region, because the load is high :: The load is not high. The drivers are missing.
! How many trips run at the same moment?
@ estimation

? Why are the positions of free drivers not copied and backed up?
- Because a database such as PostgreSQL cannot take 75,000 updates a second :: In groups of 100, a laptop did several times that. Speed is not the reason.
+ Because each phone sends a new one within four seconds, faster than any restore :: Yes. The data heals itself, so protecting it is wasted work.
- Because positions are private :: They are, but that is a reason to delete trails, not to skip a copy for four seconds.
- Because Redis cannot make copies :: It can. We do not need them here.
@ positions

? A search looks at the rider's cell, finds a car 700 m away, and stops. When is this right?
- Always, because the car is in the same cell :: A car just across the border of the cell can be much nearer.
- When the cell has more than one car in it, and this one is the nearest of them all :: All of them can be farther away than one in the next cell.
- Never, since all cells must be looked at :: There is a point from which on nothing outside can be nearer.
+ When every edge of the cell is at least 700 m away from the rider :: Yes. Then nothing outside the cell can be nearer than this car.
@ finding cars

? Two matchers believe that they serve the same city. Both offer Dana, to two different riders, in the same millisecond. What happens?
% Scenario
- Dana gets both offers on the phone, chooses the better one, and the other rider is told :: The second offer is never stored, so it is never sent.
+ One offer is stored. The other hits the unique index and becomes "false" :: Yes. The second matcher takes another car in its next round.
- Both wait for each other, and the database ends one of them :: Each transaction changes one trip. One waits for the other, and not both.
- The lease of the city prevents it :: The lease has failed here already. It only saves work.
@ one trip per driver

? Dana says yes. The database stores it, and the reply is lost. The phone sends "yes" again. What must the server say, and why?
= "Yours", as the first time. The row says that the trip is coming, with this driver and this number of the offer, so the repeat belongs to an answer that was accepted. If the server said "gone", because the trip is no longer offered, Dana would believe that somebody else has it. The database would wait for Dana, and the rider would wait for a car that never comes. No rule is broken in the data, so nobody would notice.
! What does the row look like when the second "yes" arrives?
@ repeats

? On a rainy evening the number of requests rises by 15%, and the number of finished rides falls by a third. All servers are fine. What is the most likely reason?
% Debugging
- The database refuses more offers because of the index :: Refused offers are tried again two seconds later. They do not cost a third of the rides.
- The matcher is too slow for so many requests, so its rounds take longer and longer :: Then riders would wait some seconds longer. The cars would still be used well.
+ Free cars are rare, so drivers are sent on long ways, and that makes cars even rarer :: Yes, the wild goose chase. Limit the way to the rider, or find the pairs together.
- People in the rain ride longer distances :: Perhaps a little. It does not explain a third.
@ matching

? What does matching all riders of a round together bring in a town with ten cars and two requests an hour?
- Shorter ways, since the sum is always the smallest :: With one rider in a round, the smallest sum is simply the nearest car.
+ Nothing. The gain comes only when several riders want the same few cars :: Yes. In the simulation the first three columns were the same for both rules.
- Fewer cancelled trips :: Nothing changes for the rider in this case.
- Longer waits, because everybody has to wait until the round of two seconds is over :: One second on average. Nobody notices it when the car needs six minutes.
@ matching

? Ana cancels while Dana drives to her corner, and the message to Dana is lost. How does Dana find out, and after how long at most?
= The phone asks for the state of its trip after every new connection and every 30 seconds during a trip. It hears "cancelled" and is free. So after about 30 seconds, or as soon as there is a network again. The message is only the fast way. A system that relies on it alone sends some drivers to empty corners.
! Messages are quick. What is certain?
@ lost messages

? You want to know if a new matching rule is better. Why is it wrong to use it for 5% of the riders?
% Architecture analysis
- 5% are too few to see a difference :: With millions of rides that would be enough. The problem is another one.
- Riders would notice that they are treated differently, complain, and change the result :: They cannot see it, and it would not change the result much.
- The database cannot store two rules :: It stores trips, whatever rule made them.
+ Both groups take the same cars, so the new rule changes the results of the old one :: Yes. Change the rule for the whole city, hour by hour, and compare the hours.
@ testing

? A start-up has one town, 80 drivers and 300 rides a day. What do you propose?
% Design challenge
- Redis for the positions, a matcher, and Kafka for the trails, to be ready for growth :: Each part must be run and watched. 20 positions a second need none of them.
- The full design with one machine of each kind :: The same work for a team that has three people.
+ One server and PostgreSQL with the unique index, positions in a table, routes from a map service :: Yes. It costs little, and the index is the one thing that must be right from the first day.
- A person with a telephone, and no system :: Possible with 10 drivers. With 80 and phones in every hand, the simple version pays off.
@ sizing
```

## Summary

- **Check the brief first.** Rides a second times seconds for a ride is the number of busy drivers. It must be smaller than the number of drivers.
- **A position is worth four seconds.** Free drivers live in memory, can be lost, and come back by themselves. Only the trails of trips are kept.
- **The first car found is often not the nearest**, and the nearest is often not the quickest. Search until nothing outside can be nearer, take ten, and ask for minutes on the road.
- **The list proposes, the row decides.** An offer is a state of the trip, and one partial unique index makes a second trip for a driver impossible.
- **Every step names the state before it**, and a repeated step gets the same answer. So lost messages, slow matchers and two leaders do no harm.
- **Messages are quick, questions are certain.** Phones ask for their state.
- **More requests can mean fewer rides.** A limit for the way and pairs found together keep the cars with the riders.
- **Cities are cells.** Uber is about six times this design, and nothing in one city needs another.

In this chapter a rider and a driver were brought together, and nothing had to be there in advance. If one car was gone, another would do. Now imagine that everybody wants the **same** thing: the last pair of shoes, one seat in the front row, 10,000 consoles at ten in the morning. A million people press "buy" in the same second, and each expects to know at once. And the payment takes a minute, may fail, and may succeed without telling you. That is [an e-commerce platform](https://sanoy24.github.io/system-design-academy-site/design-ecommerce/).

## Mastery checklist

```checklist
I can check with Little's law whether the numbers of a ride-sharing brief are possible together
I can say for each position who needs it, and where it goes
I can explain when a search by cells may stop, and why the first car found is often wrong
I can write the partial unique index that allows one trip for each driver, and say why looking first is not enough
I can go through the states of a trip and name what each update demands of the state before
I can say what each phone believes after any one message is lost, and how it learns the truth
I can explain the wild goose chase with a formula, and name two ways to stop it
I can say what still works when Redis, the matcher, the gateways or the database is away
I can explain why a matching rule is tested by hours and not by riders
I can say what changes in the design for shared rides, and for the size of Uber
```
