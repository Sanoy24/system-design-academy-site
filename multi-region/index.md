# Geographic Distribution and Multi-Region

> The lowest latency physics allows, four multi-region designs compared, capacity for a lost region, and the hidden ties to a single one.

Source: https://sanoy24.github.io/system-design-academy-site/multi-region/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> Data near the user is fast, but keeping regions equal costs a trip across the world, or lost writes, or conflicts.

A team runs its application and database in Virginia. In the office, a page takes 90 milliseconds. A customer in Singapore says pages are slow, so the team moves the application servers to Singapore, near the customer. The database stays in Virginia. The same page now takes more than two seconds. Nothing is overloaded, and every query is fast.

The page runs ten queries, one after another. Each query now crosses the world and back, about 220 ms a time. Ten of them make 2.2 seconds. Moving half of the system made it much slower than moving none of it.

Distance is the one cost that no bigger server removes. And a whole **region**, a cloud provider's group of data centres in one area, can fail. This chapter is about putting a system in more than one region: what it buys, what it costs, and why many systems should not.

## What you will learn

By the end of this chapter you should be able to:

- Estimate the lowest possible latency between two places, and count the round trips that multiply it.
- Match the reason for a second region, latency, survival or law, to a design.
- Compare active-passive, a home region per user, writes everywhere, and synchronous agreement.
- Size capacity so that the remaining regions can carry a lost one.
- Find the dependencies that keep a multi-region system tied to one region.

You should know [database bottlenecks](https://sanoy24.github.io/system-design-academy-site/database-scaling/index.md), [CDNs](https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/index.md) and [CAP and PACELC](https://sanoy24.github.io/system-design-academy-site/cap-pacelc/index.md). [High availability](https://sanoy24.github.io/system-design-academy-site/high-availability/index.md) explains failover, health checks and fencing, which this chapter applies to whole regions.

## A library with branches

A town library has one building. Readers across town spend an hour on the bus, so the library opens a branch.

A branch with a shelf of popular books is easy. A **catalogue** that both branches can change is not. If each keeps its own copy and sends changes by post, both can lend the last copy of a book on the same morning. If each phones the other before lending, loans are correct and slow, and stop when the line is down. If only the main building lends, the branch is a waiting room with a long queue to the telephone.

Those are the choices of this chapter. The comparison is weak in one way. A librarian notices that the other branch has stopped answering and why. A program sees only silence, and cannot tell a dead region from a cut cable.

## Distance sets a floor

Light in optical fibre travels at about [two thirds of its speed in empty space](https://en.wikipedia.org/wiki/Latency_(engineering)), roughly 200,000 km a second, or **200 km every millisecond**. A round trip to a server 10,000 km away therefore takes at least 100 ms, before anything does any work.

Real paths are longer than the shortest line, and pass through equipment. Microsoft publishes [measured round trips between its Azure regions](https://learn.microsoft.com/en-us/azure/networking/azure-network-latency): about 85 ms between Virginia and the Netherlands, 169 ms between the Netherlands and Singapore, and 224 ms between Virginia and Singapore. You can tune software. You cannot tune the floor.

What you can change is **how many times you pay it**.

- A new HTTPS connection costs [round trips for TCP and TLS](https://sanoy24.github.io/system-design-academy-site/tls/index.md) before the first request.
- A page that calls an API five times in a row pays five times.
- A request that runs ten queries against a far database pays ten times, as in the opening.

So the first remedy for latency is often not a new region. It is fewer trips: reused connections, one request instead of five, queries run together, and static files from a [CDN](https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/index.md). The second is to keep things that talk a lot **next to each other**. An application and its database belong in the same region.

## Start with one region and several zones

A region contains several **availability zones**, separate data centres with their own power and cooling, close enough for fast synchronous copies. Spreading over zones survives the failures that are most likely, such as a machine, a rack or a building, at little cost in latency. [High availability](https://sanoy24.github.io/system-design-academy-site/high-availability/index.md#redundancy-at-every-layer) teaches it.

Three reasons justify more than one region. Each leads to a different design, so name yours first.

| Reason | What you need | Typical design |
|---|---|---|
| **Latency**: users are far away | Serve them nearby | CDN, then replicas, then local writes |
| **Survival**: a region may fail | Somewhere else to run | Active-passive or active-active |
| **Law or contract**: data must stay | Separate homes for data | Data pinned to a region |

AWS advises that unless an application needs to recover within minutes or a few hours, [it may be better to wait for a regional disruption to be fixed](https://docs.aws.amazon.com/prescriptive-guidance/latest/aws-multi-region-fundamentals/fundamental-1.html). A second region that is badly run lowers availability, because it adds parts, steps and ways to make mistakes.

### Move the easy things first

1. **Static content to a CDN.** No change to the data, and most bytes now come from nearby.
2. **Stateless code to the edge or a second region**, only for requests it can answer without going back: checking a token, redirects, cached pages. The opening shows what happens otherwise.
3. **Read replicas near the users.** Reads become local. They may be [behind the primary](https://sanoy24.github.io/system-design-academy-site/replication/index.md#replication-lag), and writes still travel.
4. **Writes**, last. From here on, two places hold the truth about something, or one of them must ask the other.

Stop as soon as the problem is solved.

## Active-passive

In **active-passive**, one region, the primary, serves all traffic. Another stands by with a copy of the data, ready to take over.

```mermaid
flowchart TB
  U["All users"] --> P["Primary region: app and database"]
  P -->|"asynchronous copy"| S["Standby region"]
  U -.->|"only after failover"| S
```

The solid path is normal life. Writes commit in the primary and are copied afterwards. The dotted path is used when someone decides to fail over.

How ready the standby is, from "data only" to "running at full size", is the ladder of backup and restore, pilot light and warm standby in [disaster recovery](https://sanoy24.github.io/system-design-academy-site/disaster-recovery/index.md#recovery-strategies). Three facts hold for all of them.

- **Recent writes can be lost.** The copy is asynchronous, so at any moment some confirmed writes exist only in the primary. If it fails and you promote the standby, they are missing. Managed services make the gap small, not zero: Aurora Global Database says its copy is [typically under a second](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-global-database.html) behind. During trouble, it can be far more.
- **The old primary must be stopped.** A region that was only cut off comes back believing it is still in charge. Without [fencing](https://sanoy24.github.io/system-design-academy-site/high-availability/index.md#after-the-failover-and-before-the-next-one), two places accept writes, called **split brain**, and their histories have to be merged by hand.
- **Idle capacity is paid for and untested.** A standby that has never served traffic may lack a secret, a quota or a configuration value. The day of the disaster is when you find out.

The decision to fail over is often left to a person, because moving too early loses data for nothing. [The failover timeline](https://sanoy24.github.io/system-design-academy-site/high-availability/index.md#the-timeline-of-a-failover) applies, with detection and deciding usually the largest parts.

## Active-active with a home region

In **active-active**, every region serves users. The simplest safe way is to give each user (or customer company) a **home region**, the only one that accepts writes to that user's data. Different users have different homes, so every region does real work.

```mermaid
flowchart TB
  U["User request"] --> R["Routing layer: whose data?"]
  R -->|"home is here"| L["Write locally"]
  R -->|"home is elsewhere"| F["Forward to the home region"]
```

The routing layer looks up the user's home. A user near home gets local speed. Every region also keeps copies of the others' data, so it can serve them after a failover. This is [partitioning](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md) by geography, with no write conflicts by design.

What it does not make cheap:

- **A travelling user.** A user homed in Virginia who is now in Singapore pays 220 ms for each write, and for reads that must be current. Reading the local copy is fast and may not show what they just saved.
- **Shared things.** A document edited by people on two continents has one home. Some of them are far from it. Give the document a home, not each editor.
- **Global rules.** A username must be unique everywhere. Keep the registry in one region, so that claiming a name costs one long round trip, once. Or split the space, for example by giving each region its own range of order numbers.
- **Operations across homes**, such as a transfer between users in two regions. They need a [saga](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md) or distributed agreement.

A home region does not remove failover. When a region is lost, its users need a new home, with the same lag, loss and fencing questions as active-passive, for a part of the users.

## Writes accepted everywhere

The next step is to let **any** region accept a write for **any** record, and copy it to the others afterwards. Writes are local everywhere, and keep working when regions are cut off from each other. This is [multi-leader replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md#other-shapes-briefly).

The price is **conflicts**. Two regions change the same record before either has seen the other's change. Something must decide the result.

A common rule is **last write wins**: keep the change with the later timestamp and drop the other. Amazon DynamoDB global tables do this in their default mode, which [copies asynchronously and resolves concurrent updates by last writer wins](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/V2globaltables_HowItWorks.html). It is simple, and every region ends with the same value. It also **throws away a write whose author was told it was saved**, and "later" depends on [clocks](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md) that disagree.

That is acceptable for a "last seen" time, and not for a bank balance or a shopping cart, where both changes matter. Better rules merge the changes, and data types called CRDTs do that automatically for some kinds of data. [Conflicts and CRDTs](https://sanoy24.github.io/system-design-academy-site/conflicts-crdts/index.md) covers them. The cheapest way to handle a conflict is to design so that it cannot happen: home regions, records that are only added, or a quota per region, as in [the flash sale](https://sanoy24.github.io/system-design-academy-site/cap-pacelc/index.md#worked-example-ten-minutes-cut-off).

## Agreeing before answering

The last design makes a write wait until a second region has it. No confirmed write is lost when one region fails.

The price is on every write: at least the round trip to the nearest other region. With regions on three continents that is [83 to 169 ms per trip](https://sanoy24.github.io/system-design-academy-site/cap-pacelc/index.md). With three nearby regions, such as three in Europe, it is around 11 to 12 ms. DynamoDB's strong mode copies to another region before answering and uses [exactly three regions](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/V2globaltables_HowItWorks.html).

It also changes what failure means. With only two regions and both required, losing either stops all writes. With three and a majority required, any one may fail. [Quorums](https://sanoy24.github.io/system-design-academy-site/quorums/index.md) and [consensus](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md) explain the rules, and [distributed SQL](https://sanoy24.github.io/system-design-academy-site/distributed-sql/index.md) the databases built on them.

| Design | Write latency for a user | Confirmed writes lost if a region fails |
|---|---|---|
| Active-passive | Trip to the primary | The unreplicated tail |
| Home region | Local, unless travelling | The tail, for users homed there |
| Write anywhere | Local | The tail, plus conflict losers |
| Synchronous | Local plus a region trip | None |

One thing none of them does: copies repeat **mistakes**. A wrong `DELETE` or a corrupting bug reaches every region in moments. You still need [backups](https://sanoy24.github.io/system-design-academy-site/disaster-recovery/index.md).

## Watch it

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/multi-region/*

The latencies are example figures, and animation times are not to scale. Write your prediction first. To follow one exact story, use **Step**, not Play. **Reset** keeps your settings, so set every choice an item names. The defaults are **Design** One primary, **Whose record** Ana, **Copy delay** Short, **Room per region** 1.5×, **Say saved** At once and **Old writer** Fenced.

1. Defaults, **Reset**. **Write** under Singapore. How long until it is saved, and why?
2. **Copy delay** +5 s, **Reset**. **Write** under Virginia. Once it is saved, **Read** under Singapore. What comes back?
3. **Copy delay** +5 s, **Reset**. **Write** under Virginia. Once saved, and before the copy arrives (within 5 s if playing), press **Fail** on Virginia, then **Promote** on Frankfurt. What happened to write 1? Then restore Virginia, and rejoin it.
4. **Design** Write anywhere, **Copy delay** +5 s, **Reset**. **Write** under Virginia, then under Singapore. Which writes survive?
5. Defaults, **Reset**. **Fail** Virginia, then **Read** under Virginia four times, letting each finish. Where do they go, and what happens to the fourth?
6. Defaults, but **Say saved** After 2nd region, **Reset**. **Write** under Virginia. What did it cost?
7. Defaults, but **Old writer** Not fenced, **Reset**. **Fail** Virginia, **Promote** Frankfurt, restore Virginia. **Write** under Virginia, then under Singapore. Then rejoin Virginia.
8. **Design** Home region, **Say saved** At once, **Old writer** Fenced, **Reset**. With Ana's record, **Write** under Virginia, then under Singapore.

<details><summary>What you should see</summary>

1. 230 ms: 10 to the nearby region plus a 220 ms round trip to Virginia, the primary.
2. An empty record after 10 ms. It is stale: the write was confirmed, and the copy has not arrived.
3. Write 1 is lost, although its user was told it was saved. Virginia returns fenced. When it rejoins, it throws write 1 away.
4. Both are saved after 10 ms, then conflict. Last write wins keeps write 2 and drops write 1.
5. Each goes to Frankfurt, taking 100 ms. The fourth is turned away: Frankfurt serves two regions' users with room for 1.5.
6. 100 ms in place of 10: the round trip to Frankfurt, 90 ms, was added.
7. Split brain. Virginia says write 1 is saved after 10 ms, though the real writer never gets it. Write 2 takes 170 ms. Rejoining throws write 1 away.
8. 10 ms at home, 230 ms from Singapore, which forwards to Virginia.

</details>

## Routing users

Something must send each request to a region. There are three common layers, often combined.

- **DNS.** The name resolves to different addresses according to the policy. Route 53, for example, offers [failover, geolocation and latency routing](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/routing-policy.html). Resolvers cache answers, so changes take effect slowly and unevenly, as [DNS](https://sanoy24.github.io/system-design-academy-site/dns/index.md) explains.
- **Anycast.** The same address is announced from several places, and [the routing system decides which one each packet reaches](https://www.rfc-editor.org/rfc/rfc4786). Moving traffic needs no new DNS answer. The same standard warns that "nearest" in routing terms [need not mean the lowest round-trip time](https://www.rfc-editor.org/rfc/rfc4786).
- **A routing layer that knows the home.** DNS and anycast know where the user is, not where the user's data lives. A small global service or an edge function looks up the home region and forwards or redirects.

That lookup table is itself global data. Keep it small, copy it to every region, and cache it. An entry may be out of date, so the home region must check and refuse a write it no longer owns.

### Moving a user

A user relocates, or a region is emptied. Moving a home safely takes steps in this order:

1. Copy the user's data to the new region and keep it up to date.
2. **Stop writes** for this user at the old home. This is a short pause.
3. Wait until the new home has everything, checked by a log position, not by guessing from time.
4. Change the directory entry and raise its **epoch**, a version number.
5. Resume at the new home. The old one rejects writes that carry the old epoch.

Without step 2 or 3, writes are lost. Without step 5, a stale router creates split brain for one user. This is [fencing](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md) again, one user at a time.

## Data residency

**Data residency** is a requirement that certain data be stored, and sometimes processed, in a given place. It may come from law, a regulator or a customer contract.

Be exact about what a rule says. The EU's GDPR, for example, does not simply say that data must stay in Europe. It allows [transfers to other countries only under the conditions in its Chapter V](https://gdpr-info.eu/art-44-gdpr/), such as an [adequacy decision](https://gdpr-info.eu/art-45-gdpr/) or [appropriate safeguards](https://gdpr-info.eu/art-46-gdpr/). Other rules and many contracts are stricter. Ask a lawyer what applies, then design for the answer.

For the design, find **every copy**, not only the main table: replicas, backups, logs, analytics exports, search indexes, caches, error reports, support tools and the CDN. A global directory should hold as little personal data as possible, such as an ID and a region. And the failover region for pinned data must also be a permitted place.

## Emptying a region

**Region evacuation** means moving all traffic out of a region, because it is failing or as a planned exercise. It works only if the others can carry the load **at once**: waiting for new servers during a regional event is the wrong time, since many customers want capacity together. This is [static stability](https://sanoy24.github.io/system-design-academy-site/high-availability/index.md#redundancy-at-every-layer): what you need after a failure is already running.

With equal regions and even spreading, to survive the loss of one of N regions, each needs `1 / (N - 1)` of the peak.

| Regions | Each provisions | Total |
|---|---|---|
| 2 | 100% of peak | 200% |
| 3 | 50% | 150% |
| 4 | 33% | 133% |

More regions waste less, and cost more in complexity. Real traffic is not even, which `evacuate.py` below shows. And servers are the easy part. The surviving **database** must take the extra writes, its caches start cold for the newcomers, connection limits apply, and [retries](https://sanoy24.github.io/system-design-academy-site/async-overload/index.md) from the failed region arrive together. Have a plan to shed the least important work.

Practise it. Move real traffic out of a region on an ordinary working day, in steps, and move it back. Test a little traffic first when returning. The switch that moves traffic must not depend on the region being emptied.

## Hidden single regions

A system can run servers in three regions and still stop when one of them fails. Look for these:

- **Sign-in and permissions.** A login service or token signer in one region.
- **Configuration, secrets and feature flags** read at start-up or on each request.
- **Deployment.** The build system, image registry and pipeline. During an incident you may need to ship a fix.
- **DNS and traffic control.** The tools that move traffic.
- **Monitoring and status pages**, which you need most when a region is down.
- **Outside services** with one region of their own.

Cloud providers have the same shape. Their services split into a **control plane**, which changes things, and a **data plane**, which does the running work. AWS IAM has [one control plane for all commercial regions, in US East (N. Virginia)](https://docs.aws.amazon.com/IAM/latest/UserGuide/disaster-recovery-resiliency.html), while each region has its own data plane for checking requests. AWS [recommends against depending on such control planes during recovery](https://docs.aws.amazon.com/whitepapers/latest/aws-fault-isolation-boundaries/global-services.html). So a failover plan whose first step is creating a role may not work on the day it is needed. Launching new machines uses the surviving region's own control plane, but many other customers are asking it for machines at the same moment.

The test is to cut one region off and see what else stops.

## Cells

A bad deployment or a poisonous request can break every region, because they all run the same code and settings. A **cell** is a complete, independent copy of the stack that serves only some of the users. A thin [routing layer sends each request to its cell](https://docs.aws.amazon.com/wellarchitected/latest/reducing-scope-of-impact-with-cell-based-architecture/what-is-a-cell-based-architecture.html) by a key such as the customer ID.

A failure inside one cell touches only its users. Deploying to one cell at a time limits the damage of a bad change. Cells can live in one region or several. The price is more copies to run, a router that must stay very simple and reliable, and pain for anything that spans cells.

## The cost

A second region is not one extra bill. It is idle or spare capacity, a full copy of the data, traffic between regions, which [providers charge for by the gigabyte](https://aws.amazon.com/ec2/pricing/on-demand/), and the engineering time to keep two places identical.

As an example, 2,000 writes a second of 2 KB, copied to 2 other regions, is 8 MB a second, or about 21 TB in 30 days. At an example price of $0.02 a gigabyte that is about **$415** a month. It is often the smallest part. The larger costs are doubled servers and people.

## Build it

### The floor

`floor.py` computes the shortest possible round trip from coordinates and compares it with the Azure measurements (the set dated July 2026).

```python
from math import asin, cos, radians, sin, sqrt

CITY = {                              # latitude, longitude
    "Virginia": (39.0, -77.5), "California": (37.3, -121.9),
    "Netherlands": (52.3, 4.9), "Sao Paulo": (-23.5, -46.6),
    "Tokyo": (35.7, 139.7), "Singapore": (1.35, 103.8),
    "Sydney": (-33.9, 151.2),
}
MEASURED = [                          # Azure median round trips, ms
    ("Virginia", "California", 69), ("Virginia", "Netherlands", 85),
    ("Virginia", "Sao Paulo", 118), ("Virginia", "Tokyo", 162),
    ("Netherlands", "Singapore", 169), ("Virginia", "Singapore", 224),
    ("Netherlands", "Sydney", 264),
]
IN_FIBRE = 200_000                    # km per second, two thirds of c


def distance(a, b):
    """Shortest distance over the globe, in km (haversine)."""
    lat1, lon1, lat2, lon2 = map(radians, CITY[a] + CITY[b])
    h = (sin((lat2 - lat1) / 2) ** 2
         + cos(lat1) * cos(lat2) * sin((lon2 - lon1) / 2) ** 2)
    return 2 * 6371 * asin(sqrt(h))


print(f"{'between':26}{'km':>7}{'floor':>7}{'measured':>10}")
for a, b, measured in MEASURED:
    km = distance(a, b)
    floor = 2 * km / IN_FIBRE * 1000      # there and back, in ms
    pair = f"{a} and {b}"
    print(f"{pair:26}{km:>7.0f}{floor:>7.0f}{measured:>10}")
```

```text
between                        km  floor  measured
Virginia and California      3848     38        69
Virginia and Netherlands     6215     62        85
Virginia and Sao Paulo       7657     77       118
Virginia and Tokyo          10873    109       162
Netherlands and Singapore   10492    105       169
Virginia and Singapore      15526    155       224
Netherlands and Sydney      16648    166       264
```

The measured figures are about 1.4 to 1.8 times the floor. Use the floor to reject impossible targets: no design gives a 100 ms synchronous write between Virginia and Singapore.

### Round trips

`trips.py` starts a database process and an application process, and adds a delay to each message to stand for distance. It times one page of ten queries in five layouts.

```python
import socket
import socketserver
import subprocess
import sys
import threading
import time

DB, APP = 8610, 8611                        # two local ports


def ask(port, line):
    with socket.create_connection(("127.0.0.1", port)) as s:
        s.sendall((line + "\n").encode())
        return s.makefile().readline().strip()


class Database(socketserver.StreamRequestHandler):
    def handle(self):
        for line in self.rfile:             # one query per line
            time.sleep(int(line) / 1000)    # ms to and from the app
            self.wfile.write(b"row\n")


class App(socketserver.StreamRequestHandler):
    """One page: its queries go one after another."""

    def handle(self):
        request = self.rfile.readline().split()
        if not request:                     # a readiness probe
            return
        user_ms, *db_delays = map(int, request)
        with socket.create_connection(("127.0.0.1", DB)) as db:
            replies = db.makefile("rb")
            for delay in db_delays:
                db.sendall(f"{delay}\n".encode())
                replies.readline()
        time.sleep(user_ms / 1000)          # ms to and from the user
        self.wfile.write(b"page\n")


def serve(port, handler):
    socketserver.ThreadingTCPServer((
        "127.0.0.1", port), handler).serve_forever()


def page(user_ms, db_delays):
    started = time.perf_counter()
    ask(APP, " ".join(map(str, [user_ms, *db_delays])))
    return (time.perf_counter() - started) * 1000


def wait_for(port):
    while True:
        try:
            socket.create_connection(("127.0.0.1", port), 1).close()
            return
        except OSError:
            time.sleep(0.05)


def main():
    children = [subprocess.Popen([sys.executable, __file__, role])
                for role in ("db", "app")]
    try:
        wait_for(DB)
        wait_for(APP)
        near, far, inside = 10, 220, 2
        print("a page with 10 queries, one user, round trips in ms")
        for name, user, queries in (
                ("all near the user", near, [inside] * 10),
                ("app and data far away", far, [inside] * 10),
                ("app near, data far", near, [far] * 10),
                ("same, queries in 1 batch", near, [far]),
                ("app near, 9 local reads, 1 write",
                 near, [inside] * 9 + [far])):
            print(f"  {name:34}{page(user, queries):>6.0f} ms")
    finally:
        for child in children:
            child.terminate()
            child.wait()


if __name__ == "__main__":
    if sys.argv[1:] == ["db"]:
        serve(DB, Database)
    elif sys.argv[1:] == ["app"]:
        serve(APP, App)
    else:
        main()
```

One run. The times vary by tens of milliseconds, and each is above the sum of the delays because the program itself takes time:

```text
a page with 10 queries, one user, round trips in ms
  all near the user                     54 ms
  app and data far away                257 ms
  app near, data far                  2229 ms
  same, queries in 1 batch             238 ms
  app near, 9 local reads, 1 write     260 ms
```

- **The worst layout is the split one.** It is about nine times slower than leaving everything far away.
- **Batching rescues it**, when the queries do not depend on each other.
- **Local reads with a far write** end up close to "all far". One write still crosses the world. To gain, the write must become local too, or be moved [out of the request](https://sanoy24.github.io/system-design-academy-site/async-overload/index.md).

### Evacuation capacity

`evacuate.py` computes the capacity each region needs so that any one can be lost.

```python
def capacity(shares, moves_to):
    """Capacity each region needs to survive the loss of any one."""
    need = dict(shares)
    for down in shares:
        load = dict(shares)
        lost = load.pop(down)
        for region, extra in moves_to(down, lost, load).items():
            need[region] = max(need[region], load[region] + extra)
    return need


def spread(down, lost, survivors):
    """Lost traffic is divided in proportion to current traffic."""
    total = sum(survivors.values())
    return {r: lost * share / total for r, share in survivors.items()}


def nearest(down, lost, survivors):
    """All of it goes to the closest region."""
    closest = {"va": "fra", "fra": "va", "sin": "fra"}[down]
    return {closest: lost}


def show(title, need):
    cells = "  ".join(f"{r} {n:.0f}%" for r, n in need.items())
    total = sum(need.values())
    print(f"  {title:24}{cells} | {total:.0f}%")


print("capacity needed, as % of the whole peak (| total)")
for n in (2, 3, 4):
    even = {f"r{i}": 100 / n for i in range(1, n + 1)}
    show(f"{n} equal regions", capacity(even, spread))

real = {"va": 50, "fra": 30, "sin": 20}
print("unequal traffic: va 50%, fra 30%, sin 20%")
show("overflow spread out", capacity(real, spread))
show("overflow to the nearest", capacity(real, nearest))
```

```text
capacity needed, as % of the whole peak (| total)
  2 equal regions         r1 100%  r2 100% | 200%
  3 equal regions         r1 50%  r2 50%  r3 50% | 150%
  4 equal regions         r1 33%  r2 33%  r3 33%  r4 33% | 133%
unequal traffic: va 50%, fra 30%, sin 20%
  overflow spread out     va 71%  fra 60%  sin 40% | 171%
  overflow to the nearest va 80%  fra 80%  sin 20% | 180%
```

Uneven traffic costs more than the neat 150%. And sending everything to the closest region is worst: Frankfurt must hold 80% of the whole peak, although it normally serves 30%. Spreading the overflow needs less, at the price of a longer trip for some of the moved users.

## Worked example: a booking product

A company serves clinics. These are example figures: 55% of traffic from North America, 30% from Europe and 15% from Australia, all in one US region today. Australian users complain of 2 second pages. Large European customers require their data to stay in the EU. The company promises to be back within 30 minutes of a regional failure, losing at most 1 minute of data.

1. **Latency first, cheaply.** The page makes six calls in a row. Combining them into two and serving files from a CDN removes most of the wait, with no new region. Measure again.
2. **Residency needs an EU region**, so this is not optional. Each clinic gets a home region. The global directory holds a clinic ID and a region, nothing about patients. Logs, backups and analytics for EU clinics stay in the EU too.
3. **Survival.** Each home has a warm standby: the US one in a second US region, the EU one in a **second EU region**, so that a failover does not break the residency promise. Asynchronous copies with an alarm if the lag passes 30 seconds meet the 1 minute target in normal running, and the alarm says when they would not.
4. **Australia.** If pages are still slow, add a read replica there for the views that may be a few seconds old. Writes still go home. A third write region is justified only when the numbers show it.
5. **Not chosen: writes everywhere.** Two receptionists must not book one slot twice, so conflicts are not acceptable. A clinic's data has one home, and its staff are almost all near it.
6. **Prove it.** Twice a year, fail each home over to its standby during working hours, time it, and come back.

## Trade-offs

| Design | Gains | Costs |
|---|---|---|
| One region, several zones | Simple, strongly consistent | A region failure stops you |
| Active-passive | Survives a region | Idle capacity, failover, lost tail |
| Home region | Local writes, no conflicts | Routing, moving users, travellers |
| Write anywhere | Local writes, stays up when cut off | Conflicts, lost or merged writes |
| Synchronous regions | No loss on region failure | Latency on every write |

**When not to do it.** Stay in one region, with several zones and backups copied elsewhere, when users are mostly in one part of the world, a few hours of outage in a rare year is tolerable, and no rule requires more. That describes a great many products. The team's attention is also a resource.

## In real systems

**The October 2025 AWS disruption** started with a [fault in DynamoDB's DNS automation in US East (N. Virginia)](https://aws.amazon.com/message/101925/). Customers with global tables could use their replicas in other regions, with lag to and from Virginia. Some effects crossed regions: AWS reports sign-in errors in other regions for some ways of logging in.

**Google Cloud in Paris, April 2023**: a [water leak led to a fire in one data centre](https://status.cloud.google.com/incidents/dS9ps52MUnxQfyDGPfkY). The region has three buildings, yet regional services were affected, in part because a database's replicas were not spread correctly across them. Redundancy on paper is not redundancy until it is checked.

**Slack** moved its critical services to a [cell-based design](https://slack.engineering/slacks-migration-to-a-cellular-architecture/), with each availability zone as a cell that can be drained. Their goals include removing traffic within 5 minutes, doing it in small steps, and not relying on anything inside the zone being drained.

**Managed databases** offer these designs as settings: [Aurora Global Database](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-global-database.html) has one writing region and read-only secondaries, and [DynamoDB global tables](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/V2globaltables_HowItWorks.html) accept writes in several. The setting does not decide your routing, capacity or conflicts.

## Common mistakes

**Moving the servers and not the data.** Every query pays the distance.

**Calling a replica in another region a disaster plan.** It repeats deletions, and nobody has practised promoting it.

**Assuming asynchronous copies lose nothing.** They lose whatever had not arrived, and more when the network is already in trouble.

**Sizing each region for its own traffic.** The survivors are overloaded at the moment of failover.

**Failing over with a tool that lives in the failed region.** Or one that needs to create resources through a control plane there.

**Forgetting the way back.** The old region holds writes the others never saw, and stale caches. Decide what happens to them before the first failover.

**Treating residency as a database setting.** The copy that breaks the rule is usually in a log or an export.

## Exercises

### 1. The floor

A service receives a write in one region and promises that it is durable in a second region too, with the answer sent within 50 ms. The regions are 6,000 km apart. Is it possible?

<details><summary>Solution</summary>

The floor for the round trip is 2 × 6,000 / 200,000 = 60 ms, before any processing. It is not possible. Either the regions must be closer (under 5,000 km on the straight line, and in practice much less), or the promise must change.

</details>

### 2. Where is the second?

A request in `trips.py` terms makes 4 queries to a database 150 ms away, from an application near the user (10 ms). Estimate the page time, and give two ways to cut it.

<details><summary>Solution</summary>

About 4 × 150 + 10 = 610 ms. Move the application next to the database, giving about 160 ms plus small local trips, or send the queries in one batch or one stored call, also about 160 ms. A local read replica helps if the queries are reads that may be stale.

</details>

### 3. Change the failover

In `evacuate.py`, send Singapore's overflow to Virginia instead of Frankfurt. Predict the three capacities.

<details><summary>Solution</summary>

Virginia must take the largest of 50 (normal), 50 + 30 (Frankfurt down) and 50 + 20 (Singapore down): 80. Frankfurt now needs only 30 + 50 = 80 when Virginia fails. Singapore stays at 20. The total is still 180%, because the two largest regions fail over to each other, and that sets the size of both.

</details>

### 4. A unique name

Three regions each let users register a username with no coordination, and merge later with last write wins. What goes wrong? Give a design that does not.

<details><summary>Solution</summary>

Two people can register the same name in different regions, both are told they own it, and one silently loses it. Keep a single home for the name registry and claim names there, which costs one long round trip at registration only. It stops new registrations when that region is down, which is usually acceptable. Or let a majority of three regions agree on each claim.

</details>

## Check your understanding

```quiz
? Users in Asia find a US application slow. The team deploys application servers in Asia and leaves the database in the US. Pages with many queries get slower. Why?
% Debugging
- The Asian servers are smaller :: Nothing says so, and the database is unchanged.
+ Each query now crosses the ocean :: Yes. One trip per page became one trip per query.
- The CDN no longer works :: Moving application servers does not turn off a CDN.
- The database now has two primaries :: There is still only one database.
@ round trips

? A primary region fails and an asynchronous standby is promoted. What happened to writes confirmed in the last second?
% Scenario
- They are safe, because users were told so :: Being told does not copy anything.
+ Some may be missing in the new primary :: Yes. Whatever had not arrived is absent.
- They are retried automatically by the standby :: It never received them.
- They are always recovered when the region returns :: They may sit on its disks, but merging them is manual, and may not be possible.
@ active-passive

? Which design lets users in every region write locally and never produce conflicting writes to a record?
- Writes accepted in any region :: That is where conflicts come from.
+ A home region for each user's data :: Yes. Only one region writes each record, and users near it are local.
- One primary for everyone :: Users far from it do not write locally.
- Synchronous writes to all regions :: Each write then waits for distant regions.
@ home region

? Three regions carry equal traffic. Traffic from a lost region is spread evenly. What must each be able to serve?
- One third of the peak :: That is its share when nothing has failed.
+ One half of the peak :: Yes. Two survivors share the whole peak.
- The whole peak :: That is needed with two regions.
- Two thirds of the peak :: Each survivor gets half, not two thirds.
@ evacuation

? A team fails over by running a script that creates new load balancers. The provider's resource-creation service is in the failed region. What principle was broken?
% Scenario
- Encrypt traffic between regions :: Encryption is unrelated to this failure.
+ Do not depend on a control plane to recover :: Yes. What recovery needs should already exist.
- Use more than one DNS record type :: Record types would not create the balancers.
- Keep replication synchronous :: The data is not the problem here.
@ hidden dependencies

? Two regions update the same profile within a second, and the database uses last write wins. What happens?
- Both changes are merged field by field :: Plain last write wins does not merge.
+ One change is discarded, though confirmed :: Yes. The later timestamp wins.
- Both writes fail with an error :: Each was accepted locally already.
- The regions stop replicating until fixed :: It resolves automatically.
@ conflicts

? A contract says EU customers' data stays in the EU. The database for them is in an EU region. What should be checked next?
= Every other copy: replicas and the failover region, backups, logs and error reports, analytics and search exports, caches, support tools and any global directory. The failover target must also be in the EU. A lawyer should confirm what the contract and the law require, including remote access from outside.
! Where else does a row travel?
@ data residency

? A company with users in one country asks for active-active across three continents "for reliability". What do you ask and propose?
% Design challenge
= Ask what outage and data loss the business can accept, and what has actually caused its outages. Propose one region with several zones, tested backups copied to another region, and safe deployments first. If a regional outage must be survived within minutes, add an active-passive region nearby and rehearse it. Writes on three continents add conflicts or latency on every write, cost, and operational work, with no latency benefit for local users.
! Which of the three reasons applies?
@ when not to
```

## Summary

- Fibre carries light about 200 km per millisecond. Distance is a floor, and **round trips** multiply it. Keep chatty parts together.
- Start with one region and several zones. Latency, survival and law are different reasons with different designs.
- **Active-passive** is simplest, and loses the unreplicated tail. A **home region** gives local writes without conflicts. **Writes everywhere** brings conflicts. **Synchronous** copies pay latency on each write.
- Route by DNS or anycast to get near, and by a home directory to get to the data. Move a user with a pause, a check and an epoch.
- Survivors need spare capacity **already running**. Hunt for hidden single-region dependencies, and rehearse.
- A copy is not a backup, and a second region is not free.

This chapter ends the part on scaling. A system that grows across machines and regions has many more ways to fail, and the next part asks how to keep it working, starting with [high availability](https://sanoy24.github.io/system-design-academy-site/high-availability/index.md).

## Mastery checklist

```checklist
I can estimate a latency floor and count the round trips in a request
I can say which reason for a second region applies, and which design fits
I can explain what an active-passive failover loses and how to fence
I can design home regions, including travellers and global uniqueness
I can say when last write wins is acceptable and when it is not
I can size regions so that one can be lost
I can find dependencies that live in only one region
I can argue for staying in one region when that is right
```
