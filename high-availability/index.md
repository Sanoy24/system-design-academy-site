# High Availability, Failover and Health Checks

> Redundancy at each layer, the five phases of a failover, health checks that do not remove the whole fleet, and failures that monitoring misses.

Source: https://sanoy24.github.io/system-design-academy-site/high-availability/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> A standby is only half of it. What counts is everything between the fault and the recovery, and only a drill shows whether it works.

A company runs its shop on two database servers: a primary and a standby that copies every change. The diagram on the wall says there is no single point of failure in the database. One night the primary stops. The site stays down for 50 minutes.

The standby was fine the whole time. The alert woke an engineer after 5 minutes. The next 15 minutes went on making sure the primary was really dead, because promoting a standby while the primary still accepts writes is worse than an outage. Promoting took one minute. Then the applications kept connecting to the old address, which was written in three configuration files, and one of them was on a server nobody had touched in a year.

The company had bought **redundancy**. It had not bought **high availability**, which is the property of a system that stays usable through the faults it is meant to survive, with interruptions short enough to fit its target. A spare part is one ingredient. The rest is everything that has to happen between the fault and the moment users are served again, and this chapter is about that.

## What you will learn

By the end of this chapter you should be able to:

- Say what redundancy at each layer protects against, and what it does not.
- Break a failover into its five phases, and fit it into a yearly downtime budget.
- Choose detection settings, knowing the price of false alarms and of slowness.
- Design health checks that find a broken server without removing the whole fleet.
- Explain grey failure, and why a checker can see health while users see errors.
- Send clients to a new primary, and plan failback, maintenance and drills.
- Say when high availability is not worth its cost.

This chapter builds on [availability, nines and failover](https://sanoy24.github.io/system-design-academy-site/reliability-basics/index.md), on [elections and quorum](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md) and on [stateless servers](https://sanoy24.github.io/system-design-academy-site/stateless-scaling/index.md).

## A doctor on call

A small clinic wants a doctor available all night. It names a second doctor as backup. That sounds complete until you ask the practical questions.

How does anyone learn that the first doctor cannot come? If the rule is "after one unanswered call", the backup is woken every time the first doctor is in the shower. If the rule is "after an hour", a patient waits an hour. Who decides that the first doctor is really unavailable? Does the backup have the patient notes? Does the front desk have the new phone number? And if the first doctor turns up after all, who is in charge of the patient now?

These are detection, decision, data, redirection and two primaries.

The comparison is weak in one way. A person can say "I am not well enough to work". A broken server often cannot, and sometimes it reports with great confidence that all is well.

## Redundancy at every layer

A request passes through many layers, and each needs its own answer to "what if this one stops?"

| Layer | Usual redundancy | What the spare needs |
|---|---|---|
| Web and application servers | Several behind a load balancer | Nothing, if they are stateless |
| Load balancer | A pair, or a managed service | The address clients use |
| Database | A primary and standbys | A copy of the data |
| Cache | Replicas | A warm copy, or a database that survives misses |
| Zone or data centre | Two or three zones | Capacity already running |

Stateless servers are easy. Run more than you need, and when one dies the [load balancer](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md) stops choosing it. There is nothing to promote. Google's guide describes [N + 2](https://sre.google/sre-book/service-best-practices/), where peak load is still served with the two largest instances unavailable, one for planned work and one for a surprise.

Stateful parts are the hard case, because the spare must have the data and only one copy may accept writes. [Replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md#failover) covers how the copy is made and what can be lost.

Capacity must be there before the fault. [Estimation](https://sanoy24.github.io/system-design-academy-site/estimation/index.md) showed the sum for losing a zone. The principle is **static stability**: a system that survives a fault [without having to change anything](https://builder.aws.com/content/3K9SiqiJ369TGkkGzqPM95BuYWI/static-stability-using-availability-zones). AWS separates the **control plane**, the machinery that makes changes such as starting a server, from the **data plane**, the daily work of what already runs. A recovery that must start new servers depends on the control plane working on the worst day.

### What a standby really buys

On paper, two independent servers at 99.9% give 99.9999%. That assumes switching is instant and always works. [Composing availability](https://sanoy24.github.io/system-design-academy-site/reliability-basics/index.md#composing-availability) warned about this. A more useful model asks, of each fault of the active part: was it handled?

```text
downtime = faults × ( coverage × failover time
                    + (1 − coverage) × repair by hand )
           + false alarms × failover time
```

**Coverage** is the share of faults that the failover really handles: it notices them, switches, and users recover. The rest fall to a human. With 4 faults a year, a failover of 60 seconds and a manual repair of an hour, a perfect failover costs 4 minutes a year. At 90% coverage it costs 27.6 minutes, and six sevenths of that comes from the one fault in ten that was missed. The figures are examples, computed in the [worked example](https://sanoy24.github.io/system-design-academy-site/high-availability/index.md#worked-example-what-can-a-payment-service-promise). In general, **the failovers that fail dominate the total**, so testing usually buys more than a faster detector.

Redundancy also adds parts that can fail by themselves: a monitor that fires wrongly, a standby that fell behind weeks ago, a promotion script that has never run.

### Shared fate

Copies only help if they fail separately. Two parts have **shared fate** when one cause can take both. The familiar cases are a rack, a power feed or a zone, which you met as [correlated failure](https://sanoy24.github.io/system-design-academy-site/reliability-basics/index.md). Less visible ones are these:

- **A shared dependency.** Twenty servers that all need one sign-in service are one server, as far as that service is concerned.
- **The same software.** A bug triggered by a date or a certain request hits every copy at once.
- **The same moment.** A certificate or licence expires on all of them together.
- **Configuration.** A setting pushed to every machine reaches the spare as fast as the primary. Replication does the same with data: a mistaken `DELETE` arrives on the standby too.

The last kind is severe because it goes around all redundancy. In November 2025 a database permissions change made a file used by Cloudflare's traffic software [double in size, and it was propagated to all the machines](https://blog.cloudflare.com/18-november-2025-outage/). The software had a limit below that size and failed. No number of spare machines helps when every machine receives the same bad input. The defences are different in kind: send changes to a small part of the fleet first, watch, then continue; check generated configuration as carefully as user input; and keep a way to switch a feature off.

## The timeline of a failover

A failover is not an instant. It is five phases, and the user waits through all of them.

```mermaid
flowchart TB
  F["Fault happens"] --> D["1. Detect:<br/>something notices"]
  D --> C["2. Decide:<br/>is it really dead?"]
  C --> P["3. Promote:<br/>fence, then switch roles"]
  P --> R["4. Redirect:<br/>clients find the new one"]
  R --> W["5. Recover:<br/>reconnect, warm up, catch up"]
```

1. **Detect.** A checker asks "are you there?" every so often and waits for an answer. It needs several failures in a row before it believes them.
2. **Decide.** Something chooses whether to switch and to whom. Several monitors may need to agree, so that one monitor with a broken network cannot cause a switch. This is the [quorum](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md) idea.
3. **Promote.** [Fence](https://sanoy24.github.io/system-design-academy-site/replication/index.md#split-brain) the old primary so that it cannot accept writes, then make the standby the primary. A standby that must first replay a backlog of changes takes longer here.
4. **Redirect.** New and existing connections must reach the new primary.
5. **Recover.** Every client reconnects at once. Caches on the new machine are cold. Work that queued up arrives in a burst. The service is "up" but slow, and may fall over again if clients retry without [backoff and jitter](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md).

### A budget of minutes

A target of 99.99% allows about 52.6 minutes of downtime in a year, and 99.999% allows about 5. Here are two example failovers against the first budget.

| Phase | Proxy in front | DNS change |
|---|---|---|
| Detect | 30 s | 30 s |
| Decide and fence | 2 s | 2 s |
| Promote | 10 s | 10 s |
| Redirect | 1 s | 60 s |
| Recover | 30 s | 30 s |
| **Total** | **73 s** | **132 s** |
| Failovers that fit in 52.6 min | 43 | 23 |

Bad releases and operator mistakes draw on the same budget. A person in the loop changes the scale. Google's guide notes that a tight target leads to a [response time in minutes](https://sre.google/sre-book/being-on-call/), with 5 minutes typical for critical services, and that is only the time to start looking. So the arithmetic often decides it: **above roughly three nines, failover must be automatic**, and a single hand-run incident can spend the whole year.

Managed services publish such figures. Amazon says that for an RDS Multi-AZ DB instance, [failover times are typically 60–120 seconds](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Concepts.MultiAZ.Failover.html), longer with large transactions or a lengthy recovery.

## Detecting failure: fast or right

A checker that hears nothing cannot tell a dead server from a slow one, a paused one or a cut cable. [Distributed systems challenges](https://sanoy24.github.io/system-design-academy-site/distributed-challenges/index.md) explains why no timeout can settle it. So each setting trades one mistake for another.

| Setting | Too eager | Too patient |
|---|---|---|
| Time between checks | More check traffic | Late first signal |
| Timeout | A slow server looks dead | Each failed check takes long |
| Failures needed | A blip causes a switch | Users hit a dead server |

With checks every `I` seconds, a timeout `T` and `k` failures needed, a silent server is declared dead after roughly `(k − 1) × I + T` to `k × I + T`, when the next check starts `I` seconds after the last one started. A checker that waits `I` after each answer or timeout takes longer, about `k × (I + T)`.

A **false positive** is a healthy part declared dead. For a stateless server among twenty it costs little: the others absorb 5% more load for a while. For a database primary it costs a full failover: an outage, possible [lost writes](https://sanoy24.github.io/system-design-academy-site/replication/index.md#lost-writes), a cold cache, and a standby to rebuild. So the two deserve different settings. Be quick to stop sending requests to one web server. Be slower to promote a database.

The quick settings carry their own trap. A server that is slow because it is overloaded fails its checks, is removed, and pushes its share onto the others, which become slower and fail too. A checker with no limit on how much it may remove can walk through the whole fleet like this.

### Hysteresis

**Hysteresis** means using a stricter rule to change back than to change. In health checking, a server is removed after a few failures and returns only after more successes. Without it, a server on the edge goes in and out, which is called **flapping**.

AWS Application Load Balancer is a concrete example. By default it checks [every 30 seconds, with a 5 second timeout, removes a target after 2 failures and takes it back after 5 successes](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/target-group-health-checks.html). Leaving takes about a minute at most, returning takes about two and a half. Kubernetes has the same pair, `failureThreshold` with a default of [3 and `successThreshold` with a default of 1](https://kubernetes.io/docs/concepts/workloads/pods/probes/), checked every 10 seconds by default, so raise the second for readiness where flapping matters. For liveness it must stay 1.

## What should a health check test?

[Shallow and deep checks](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md#shallow-and-deep-checks) introduced the idea. Amazon's [article on health checks](https://builder.aws.com/content/3Ev53O39izHCtWLzp4XU6t8PC1O/implementing-health-checks) splits it more finely, and the split is worth adopting.

| Check | It asks | It misses |
|---|---|---|
| Liveness or shallow | Is a process answering? | Almost any real fault |
| Local | Do my own disk, memory and helper processes work? | Faults in dependencies |
| Dependency or deep | Can I use my database and other services? | Little, but see below |

A **deep check** sounds best: it tests what users need. Its flaw is that the answer is the same on every server. When the shared database stalls, all of them fail together. The balancer then removes the entire fleet, including the servers' ability to serve pages that never touch the database. Removing a server can only help if **other servers are better**. For a shared dependency, none is.

So a useful rule is: **let the balancer act on faults that belong to this server**, and send faults of shared dependencies to monitoring and alarms. Faults that a server cannot see about itself need a view from outside. Comparing servers with each other, called **anomaly detection** or outlier detection, finds the one whose error rate or latency is unlike the rest.

The same reasoning applies to restarts. In Kubernetes a failed **liveness** probe restarts the container, while a failed **readiness** probe only takes it out of the Service. The documentation warns that [incorrect liveness probes can lead to cascading failures](https://kubernetes.io/docs/concepts/workloads/pods/probes/). A liveness probe that queries the database restarts every Pod when the database is slow, which adds a reconnect storm to the original problem. [Readiness against liveness](https://sanoy24.github.io/system-design-academy-site/service-communication/index.md) has more.

### Fail open

A safety net catches checks that are wrong. When **all** backends look unhealthy, a balancer can ignore the checks and send to all of them, which is [failing open](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md#fail-open). A wrong check or a shared fault is likelier than every server being dead. Amazon states that [the AWS Network Load Balancer fails open if no servers are reporting as healthy](https://builder.aws.com/content/3Ev53O39izHCtWLzp4XU6t8PC1O/implementing-health-checks).

It is a net with holes. In this form it opens only when nothing is left, so if 1 server of 20 still passes, all the traffic goes to that one. A limit on removal is stronger. Envoy's outlier detection has a default limit on [ejection, 10% of a cluster](https://www.envoyproxy.io/docs/envoy/latest/api-v3/config/cluster/v3/outlier_detection.proto). And fail open also sends requests to a server that really is broken, as the program below shows.

### Grey failure

A **grey failure** is a part that is partly working: a link that drops a few packets, a disk that has become ten times slower, a server that answers `/health` while one kind of request fails. A crash is easy by comparison. A [2017 paper from Microsoft](https://www.microsoft.com/en-us/research/wp-content/uploads/2017/06/paper-1.pdf) argues that such failures lie behind most cloud incidents, and names their key feature **differential observability**: the failure detector sees health while applications suffer. In its words, gray failure is when at least one application finds the system unhealthy, but the observer finds it healthy.

The paper's examples are worth knowing.

- **The check takes another path.** A virtual machine's network was broken, but its heartbeat travelled through a local agent that still worked. Nothing recovered until a user complained.
- **More redundancy hurts.** If each request fans out to many back ends that pass through several core switches, one switch that silently drops packets touches almost every request. More switches mean a greater chance that one of them is sick.
- **Recovery that harms.** A storage server short of capacity was not detected as such, so it kept receiving writes, crashed, restarted and received more. Removing it at last increased pressure on the others.

The defence is to measure what users experience: error rates and latency of real requests, per server, from the client side. That is [passive checking](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md#passive-checks) and outlier detection, beside active checks and never instead of them, since an idle standby gets no real traffic to judge.

## Finding the new primary

After promotion, every client must learn where writes go now.

| Method | How clients are redirected | Catch |
|---|---|---|
| DNS | The name points to the new address | Cached answers, open connections |
| Virtual IP | The address moves to the new machine | Usually one network segment |
| Proxy | The proxy changes its backend | The proxy needs its own redundancy |
| Client list | The client tries each host | Every client must be configured |

**DNS** is simple and works across data centres. It is slowed by the [TTL and by clients that ignore it](https://sanoy24.github.io/system-design-academy-site/dns/index.md#dns-failover-and-its-limits). Amazon advises a Java virtual machine that talks to RDS to cache names for [no more than 60 seconds](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Concepts.MultiAZ.Failover.html).

A **virtual IP** is an address that is not tied to one machine. The standby takes it over, and clients keep using the same number, as with [VRRP](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md) for a pair of balancers.

A **proxy** in front of the database checks which node is primary and forwards to it. Patroni, a tool that manages PostgreSQL failover, offers an HTTP endpoint `/primary` that returns [200 only on the node that is primary and holds the leader lock](https://patroni.github.io/latest/rest_api.html), so a balancer's health check can do the routing.

A **client list** puts the choice in the driver. PostgreSQL's client library accepts several hosts and, with [`target_session_attrs=read-write`](https://www.postgresql.org/docs/18/libpq-connect.html), keeps only a server that accepts writes. You will try it below.

All four have the same gap: **connections that already exist**. A TCP connection to a machine that lost power receives no error, only silence. A query on it can wait a very long time. Set a timeout on every query, give pooled connections a [maximum lifetime](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md), and consider TCP settings such as keepalives and `tcp_user_timeout`, which [limits how long sent data may stay unacknowledged](https://www.postgresql.org/docs/18/libpq-connect.html) where the operating system supports it.

## After the failover, and before the next one

### Failback

A failover leaves you with one server. PostgreSQL's documentation calls this a [degenerate state](https://www.postgresql.org/docs/18/warm-standby-failover.html): until a new standby exists, the next fault is an outage. Rebuilding it is urgent.

**Failback** is returning the role to the original machine. It is not urgent, and it should not be automatic. The old primary comes back with data that may have diverged, so it must rejoin as a standby, for PostgreSQL by a fresh copy or [`pg_rewind`](https://sanoy24.github.io/system-design-academy-site/replication/index.md#bringing-the-old-primary-back-with-pg-rewind), and catch up first. Switching back is another interruption, so do it at a quiet hour, if at all. A system that fails back by itself to a machine with an intermittent fault will move back and forth for as long as the fault lasts.

### Maintenance

Most interruptions that you can plan should not be outages. A **switchover** is a failover that you start on purpose while the old primary is healthy: stop new writes, wait for the standby to catch up, then swap. Nothing is lost. For stateless servers, upgrade one at a time and [drain](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md#draining) each first. Google calls a server in this state a **lame duck**: it [can still serve, but asks clients to stop sending requests](https://sre.google/sre-book/load-balancing-datacenter/).

During maintenance you have one spare fewer. Tell the failover tool what you are doing, or it will treat your restart as a fault. Patroni has a [pause mode](https://patroni.github.io/latest/pause.html) in which it does not promote replicas on its own. Remember to turn it off: a paused cluster has no automatic failover.

### Drills

A failover path that has not run recently is a guess. Passwords change, a standby falls behind, a new service is given only the primary's address. PostgreSQL's documentation says [regular switching from primary to standby is useful](https://www.postgresql.org/docs/18/warm-standby-failover.html), both for maintenance and as a test of the mechanism. Google runs [a yearly company-wide disaster recovery event, DiRT](https://sre.google/sre-book/being-on-call/).

A good drill has a written aim, a time when the team is awake, a way to stop, and a measurement. Start with a planned switchover. Then kill a process. Then do the harder thing and make a server silent or slow, since that is what grey failures look like.

## Build it

### A fleet and its health checks

This program starts a fake database and four web servers. Each server has two pages: `/home` needs no database, `/orders` does. The balancer checks every server once with one policy and then sends 20 requests to each page. Save it as `fleet.py`:

```python
"""Four web servers, one database, and three kinds of health check."""
import threading
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DB_PORT = 8901
SERVER_PORTS = [8902, 8903, 8904, 8905]
db = {"down": False}
faults = {}                      # port -> "disk full" or "bad config"


class Quiet(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status):
        self.send_response(status)
        self.send_header("Content-Length", "0")
        self.end_headers()


def get(port, path):
    """Return the status code of one request."""
    url = f"http://127.0.0.1:{port}{path}"
    try:
        with urllib.request.urlopen(url, timeout=2) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code


class Database(Quiet):
    def do_GET(self):
        self.reply(503 if db["down"] else 200)


class Server(Quiet):
    def do_GET(self):
        fault = faults.get(self.server.server_port)
        disk_ok = fault != "disk full"
        if self.path == "/check/shallow":      # the process answers
            ok = True
        elif self.path == "/check/local":      # my own parts work
            ok = disk_ok
        elif self.path == "/check/deep":       # and the database
            ok = disk_ok and get(DB_PORT, "/ping") == 200
        elif self.path == "/home":             # needs no database
            ok = disk_ok
        else:                                  # /orders
            ok = (disk_ok and fault != "bad config"
                  and get(DB_PORT, "/query") == 200)
        self.reply(200 if ok else 500)


def start(port, handler):
    server = ThreadingHTTPServer(("127.0.0.1", port), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()


def run(check, fail_open):
    """Check every server once, then send 20 requests to each page."""
    healthy = [p for p in SERVER_PORTS
               if get(p, f"/check/{check}") == 200]
    targets = healthy or (SERVER_PORTS if fail_open else [])
    result = [f"{len(healthy)} healthy"]
    for page in ("/home", "/orders"):
        good = 0
        for i in range(20):
            if targets:           # otherwise the balancer says 503
                good += get(targets[i % len(targets)], page) == 200
        result.append(f"{page[1:]} {good:2}/20")
    return "   ".join(result)


start(DB_PORT, Database)
for port in SERVER_PORTS:
    start(port, Server)

scenarios = [
    ("database down", True, {}),
    ("disk full on one server", False, {8903: "disk full"}),
    ("database down + disk full", True, {8903: "disk full"}),
    ("bad config on one server", False, {8905: "bad config"}),
]
policies = [("shallow", False), ("local", False),
            ("deep", False), ("deep", True)]
for title, db_down, bad in scenarios:
    db["down"] = db_down
    faults.clear()
    faults.update(bad)
    print(title)
    for check, fail_open in policies:
        name = check + (" + fail open" if fail_open else "")
        print(f"  {name:17}{run(check, fail_open)}")
```

```text
database down
  shallow          4 healthy   home 20/20   orders  0/20
  local            4 healthy   home 20/20   orders  0/20
  deep             0 healthy   home  0/20   orders  0/20
  deep + fail open 0 healthy   home 20/20   orders  0/20
disk full on one server
  shallow          4 healthy   home 15/20   orders 15/20
  local            3 healthy   home 20/20   orders 20/20
  deep             3 healthy   home 20/20   orders 20/20
  deep + fail open 3 healthy   home 20/20   orders 20/20
database down + disk full
  shallow          4 healthy   home 15/20   orders  0/20
  local            3 healthy   home 20/20   orders  0/20
  deep             0 healthy   home  0/20   orders  0/20
  deep + fail open 0 healthy   home 15/20   orders  0/20
bad config on one server
  shallow          4 healthy   home 20/20   orders 15/20
  local            4 healthy   home 20/20   orders 15/20
  deep             4 healthy   home 20/20   orders 15/20
  deep + fail open 4 healthy   home 20/20   orders 15/20
```

1. **Database down.** No policy can save `/orders`. The deep check also destroys `/home`, which never needed the database. Fail open undoes that damage.
2. **Disk full on one server.** The shallow check keeps sending it a quarter of the traffic. Local and deep checks remove it.
3. **Both at once.** Fail open now sends traffic to the broken server too, so `/home` loses 5 requests. Only the local check gets everything that can be got.
4. **Bad configuration.** Every check passes, even the deep one: it pings the database, and the fault is in the path that real orders take. This is a grey failure. Exercise 3 catches it.

### Measuring a failover

The second program runs a primary and a standby as two real processes. A monitor checks the primary, and a client writes continuously. Then the primary **freezes**: it accepts connections and answers nothing until it wakes, like a machine in a very long pause. Promotion takes half a second here, to stand for replay. Two monitors are compared. The eager one checks every 0.2 s and needs 2 failures. The patient one checks every second and needs 3. Save it as `timeline.py`:

```python
"""Measure a failover between two real processes."""
import json
import os
import subprocess
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PRIMARY, STANDBY = 8911, 8912
REPLAY = 0.5             # seconds a standby needs before it can write


def node(port, role):
    """One database-like server, run as its own process."""
    state = {"role": role, "epoch": 1, "frozen_until": 0.0}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            path, _, value = self.path.partition("?")
            if path == "/freeze":
                wake = time.monotonic() + float(value)
                state["frozen_until"] = wake
            else:                      # a frozen process answers late
                time.sleep(max(0, state["frozen_until"]
                               - time.monotonic()))
            if path == "/promote":
                time.sleep(REPLAY)
                state.update(role="primary", epoch=int(value))
            ok = path != "/write" or state["role"] == "primary"
            body = json.dumps(state).encode()
            try:
                self.send_response(200 if ok else 503)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            except OSError:
                pass                    # the caller stopped waiting
            if path == "/quit":
                os._exit(0)

    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()


def ask(port, path, timeout):
    """Return the node's state, or None if no good answer came."""
    try:
        url = f"http://127.0.0.1:{port}{path}"
        with urllib.request.urlopen(url, timeout=timeout) as response:
            return json.load(response)
    except OSError:
        return None


def experiment(freeze, interval, timeout, fall):
    pairs = ((PRIMARY, "primary"), (STANDBY, "standby"))
    nodes = [subprocess.Popen([sys.executable, __file__, str(p), r])
             for p, r in pairs]
    for port in (PRIMARY, STANDBY):
        while ask(port, "/health", 1) is None:
            time.sleep(0.05)
    target = {"port": PRIMARY}          # where the clients are sent
    events, writes = {}, []
    stop = threading.Event()

    def monitor():
        failures = 0
        while not stop.wait(interval):
            if target["port"] != PRIMARY:
                continue
            if ask(PRIMARY, "/health", timeout):
                failures = 0
                continue
            failures += 1
            if failures == fall:
                events["detected"] = time.monotonic()
                ask(STANDBY, "/promote?2", 5)
                events["promoted"] = time.monotonic()
                target["port"] = STANDBY

    def client():
        while not stop.wait(0.05):
            sent = time.monotonic()
            ok = ask(target["port"], "/write", 0.3) is not None
            writes.append((sent, time.monotonic(), ok))

    threads = [threading.Thread(target=f) for f in (monitor, client)]
    for thread in threads:
        thread.start()
    time.sleep(1)
    fault = time.monotonic()
    ask(PRIMARY, f"/freeze?{freeze}", 1)
    time.sleep(8)
    stop.set()
    for thread in threads:
        thread.join()

    lost = [w for w in writes if w[1] > fault and not w[2]]
    last_bad = max((w[1] for w in lost), default=fault)
    back = min(w[1] for w in writes if w[2] and w[1] > last_bad)
    for name in ("detected", "promoted"):
        if name in events:
            print(f"  {name:9} after {events[name] - fault:4.1f} s")
        else:
            print(f"  {name:9} never")
    print(f"  writes work again after {back - fault:4.1f} s,"
          f" {len(lost)} failed")
    if events:
        time.sleep(max(0, fault + freeze - time.monotonic()))
        for port in (PRIMARY, STANDBY):
            s = ask(port, "/health", 2)
            if s:
                print(f"  node {port} says: {s['role']},"
                      f" epoch {s['epoch']}")
    for port in (PRIMARY, STANDBY):
        ask(port, "/quit", 40)
    for process in nodes:
        process.wait(timeout=40)


if __name__ == "__main__":
    if len(sys.argv) > 1:
        node(int(sys.argv[1]), sys.argv[2])
    fast = {"interval": 0.2, "timeout": 0.2, "fall": 2}
    slow = {"interval": 1.0, "timeout": 1.0, "fall": 3}
    for title, freeze in (("primary freezes for 10 s", 10),
                          ("primary pauses for 1.5 s", 1.5)):
        for name, settings in (("eager", fast), ("patient", slow)):
            print(f"{title}, {name} monitor")
            experiment(freeze, **settings)
```

The run takes under a minute. The times vary between runs and machines, by up to about a second:

```text
primary freezes for 10 s, eager monitor
  detected  after  0.7 s
  promoted  after  1.2 s
  writes work again after  1.5 s, 4 failed
  node 8911 says: primary, epoch 1
  node 8912 says: primary, epoch 2
primary freezes for 10 s, patient monitor
  detected  after  5.1 s
  promoted  after  5.6 s
  writes work again after  5.7 s, 15 failed
  node 8911 says: primary, epoch 1
  node 8912 says: primary, epoch 2
primary pauses for 1.5 s, eager monitor
  detected  after  0.7 s
  promoted  after  1.2 s
  writes work again after  1.5 s, 4 failed
  node 8911 says: primary, epoch 1
  node 8912 says: primary, epoch 2
primary pauses for 1.5 s, patient monitor
  detected  never
  promoted  never
  writes work again after  1.5 s, 4 failed
```

Note four things.

- **Detection dominates.** Promotion costs 0.5 s in every case. The settings decide whether the outage is 1.5 s or 5.7 s.
- **The eager monitor gains nothing on a short pause.** It restored writes no sooner than waiting did, and replaced a healthy primary to do it. In a real database that means possible lost writes, a cold cache and a standby to rebuild.
- **The patient monitor rode the pause out** and paid for it in the other scenario.
- **Two primaries.** The old node woke up and still says `primary`. It does not know it was replaced. Only the client's target changed. Any client with the old address would write to it. That is [split brain](https://sanoy24.github.io/system-design-academy-site/replication/index.md#split-brain), and the epoch helps only if whatever accepts writes [checks it](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md).

The program has one monitor, so a fault on the monitor's own network would look like a dead primary. Real tools get agreement from several places.

### Connection strings and two PostgreSQL servers

You need Docker. These commands run a primary on port 5433 and a standby on port 5434 inside one throwaway container, which keeps networking out of the way:

```bash
docker run -d --name ha-demo postgres:18 sleep infinity
docker exec -u postgres ha-demo bash -c '
  export PATH=/usr/lib/postgresql/18/bin:$PATH
  initdb -D /tmp/a >/dev/null
  pg_ctl -D /tmp/a -o "-p 5433" -l /tmp/a.log start
  pg_basebackup -p 5433 -D /tmp/b -R
  pg_ctl -D /tmp/b -o "-p 5434" -l /tmp/b.log start'
```

Now ask for any server that accepts writes. The query prints the port it reached and whether that server is a standby:

```bash
docker exec -u postgres ha-demo psql \
  "host=localhost,localhost port=5433,5434 \
   target_session_attrs=read-write connect_timeout=2" \
  -Atc "SELECT inet_server_port(), pg_is_in_recovery()"
```

```text
5433|f
```

Stop the primary, promote the standby, and run the same `psql` command again. The string does not change:

```bash
docker exec -u postgres ha-demo bash -c '
  export PATH=/usr/lib/postgresql/18/bin:$PATH
  pg_ctl -D /tmp/a stop -m immediate
  pg_ctl -D /tmp/b promote'
```

```text
5434|f
```

Now do the dangerous thing: start the old primary again, as a careless reboot would, then repeat the `psql` command:

```bash
docker exec -u postgres ha-demo bash -c '
  export PATH=/usr/lib/postgresql/18/bin:$PATH
  pg_ctl -D /tmp/a -o "-p 5433" -l /tmp/a.log start'
```

```text
5433|f
```

The client went back to the old primary. It is first in the list and it accepts writes, which is all that was asked. A connection string **finds** a writable server. It cannot know which writable server is the right one, so fencing has to stop this.

Note `connect_timeout`. It [applies separately to each host](https://www.postgresql.org/docs/18/libpq-connect.html), and when unset the library waits indefinitely, so a silent first host can stall every new connection. Remove the container with `docker rm -f ha-demo`.

## Worked example: what can a payment service promise?

A payment service has 6 stateless servers in three zones and a PostgreSQL primary with a standby in a second zone. The business asks for 99.99%, about 52.6 minutes a year. Assume, as example figures, 4 faults of the database primary a year, an automatic failover of 60 seconds and an hour for a repair by hand. Save this as `budget.py`:

```python
"""Yearly downtime of one service under different failover quality."""
FAULTS = 4               # faults of the active part, per year
MANUAL = 60 * 60         # seconds to repair it by hand
AUTO = 60                # seconds for a failover that works
BUDGET = 0.0001 * 365 * 24 * 60     # 99.99%, in minutes


def downtime_minutes(coverage, false_alarms=0):
    """coverage: share of faults that the failover really handles."""
    per_fault = coverage * AUTO + (1 - coverage) * MANUAL
    return (FAULTS * per_fault + false_alarms * AUTO) / 60


print(f"budget for 99.99%: {BUDGET:.1f} minutes a year")
rows = [
    ("no standby, repair by hand", 0.0, 0),
    ("failover works every time", 1.0, 0),
    ("works 9 times in 10", 0.9, 0),
    ("never tested: works 1 in 2", 0.5, 0),
    ("9 in 10, plus 6 false alarms", 0.9, 6),
]
for name, coverage, false_alarms in rows:
    minutes = downtime_minutes(coverage, false_alarms)
    verdict = "within" if minutes <= BUDGET else "over"
    print(f"{name:30}{minutes:7.1f} min  {verdict}")
```

```text
budget for 99.99%: 52.6 minutes a year
no standby, repair by hand      240.0 min  over
failover works every time         4.0 min  within
works 9 times in 10              27.6 min  within
never tested: works 1 in 2      122.0 min  over
9 in 10, plus 6 false alarms     33.6 min  within
```

Now decide, piece by piece.

**The web servers.** Six across three zones, sized so that four carry the peak, which covers a lost zone. Local health checks every 5 s with 2 failures to remove and 3 to return: removal in about 10 s. They are cheap to remove and return, so eager is fine.

**The health check.** It tests the process and the disk. It does not query the database, or ask whether the connection pool has room: a stalled database fills the pool on every server at once. A database alarm goes to the on-call engineer instead.

**The database.** Automatic failover with fencing, decided by three voters in three zones so that one cut link cannot cause it. Detection around 30 s, because a false alarm here is expensive.

**The data.** A synchronous standby, so that an acknowledged payment is not lost. The price is a slower commit, and if the only standby is down, writes stop. With money, that is usually the right side of [the trade](https://sanoy24.github.io/system-design-academy-site/replication/index.md#synchronous-or-asynchronous). A third copy removes that dilemma and costs a server.

**Redirection.** Multi-host connection strings or a proxy, with a query timeout and a maximum connection lifetime.

**The promise.** The table says 99.99% is reachable only if coverage is high, and coverage is a number you only know from drills. Until the team has run monthly switchovers and a few hard kills, promising 99.95% (about 4.4 hours) is honest. The other faults, releases above all, also need room in the budget.

## Trade-offs

| Choice | You gain | You pay |
|---|---|---|
| Automatic failover | Outages of seconds or minutes | False alarms, split brain if unfenced |
| Manual failover | A person judges | Outages of many minutes |
| Eager detection | Short outages | Needless switches under load |
| Deep checks | Finds broken dependencies | Can empty the fleet |
| Synchronous standby | No lost commits | Slower writes, more copies needed |
| Three zones | Survives losing one | Extra capacity, cross-zone traffic |

**When is high availability not worth it?** When the cost of an outage is lower than the cost of preventing it. An internal reporting tool used in office hours can be restored from a backup the next morning. A standby doubles the database bill, adds a failover system that must be understood and drilled, and can itself cause outages. A single well-monitored server with tested backups, a written restore procedure and a managed service's restart is a reasonable design for many products. A small team with automatic failover that it never tests can easily be less available than one with a single server.

Ask three questions. What does one hour of downtime cost? How long would a restore take today, measured? Who will maintain and drill the failover? Note that high availability is not backup: it keeps the service running, and copies your mistakes faithfully. [Disaster recovery](https://sanoy24.github.io/system-design-academy-site/disaster-recovery/index.md) deals with getting data back.

## In real systems

**Patroni and PostgreSQL.** PostgreSQL [does not provide the software to detect a failed primary](https://www.postgresql.org/docs/18/warm-standby-failover.html), so tools add it. Patroni nodes keep a leader lock in a distributed store such as etcd. The lock has a [`ttl` of 30 seconds by default, refreshed by a loop every 10 seconds](https://patroni.github.io/latest/dynamic_configuration.html). By arithmetic, when a whole node dies the lock expires about 20 to 30 seconds later, and only then does the election start. If only PostgreSQL crashes while Patroni lives, `primary_start_timeout`, [300 seconds by default](https://patroni.github.io/latest/dynamic_configuration.html), gives the primary time to recover before a failover. A [watchdog](https://patroni.github.io/latest/watchdog.html) can reset a machine whose Patroni has stopped responding, by default 5 seconds before the lock expires, which is fencing by hardware or kernel.

**The failover system's own dependency.** If a Patroni primary cannot update its lock, it [demotes PostgreSQL to read-only](https://patroni.github.io/latest/dcs_failsafe_mode.html), because it cannot tell a network split from a broken lock store. So an outage of the store can stop writes on a healthy database. The optional failsafe mode lets the primary continue if it can still reach every other member.

**Kubernetes.** By default a probe runs [every 10 seconds, times out after 1 second and needs 3 failures](https://kubernetes.io/docs/concepts/workloads/pods/probes/), so noticing takes some tens of seconds unless you change it.

**Cloudflare, November 2020.** A network switch failed [partially for six minutes](https://blog.cloudflare.com/a-byzantine-failure-in-the-real-world/): some protocols worked while traffic was dropped. The etcd cluster kept holding elections that blocked writes, and two database clusters, unable to report that their primary was healthy, promoted replicas automatically. A defect then required all replicas to be rebuilt, and one cluster needed a replica to perform well. The API and dashboard were affected for 6 hours and 33 minutes. A grey failure led to a failover that was not needed, and the cost was in recovery.

## Common mistakes

**Counting a standby as availability.** Without detection, redirection and practice, it is a spare tyre in a locked boot.

**A health check that queries the shared database.** One slow database removes every server.

**Failover without fencing.** The old primary returns and accepts writes.

**A liveness probe that tests a dependency.** The platform restarts healthy processes in a loop while the real fault is elsewhere.

**No timeout on existing connections.** The new primary is ready, and the application is still waiting for the old one.

**Automatic failback.** A flaky machine takes the role back and drops it again.

## Exercises

### 1. Fit the budget

A service targets 99.95%. Its failover takes: detection 25 s, decision 5 s, promotion 40 s, redirection 60 s, recovery 50 s. How many such failovers fit in a year? Which single change helps most?

<details><summary>Solution</summary>

99.95% allows 0.0005 × 525,600 = 262.8 minutes a year. One failover takes 25 + 5 + 40 + 60 + 50 = 180 s, or 3 minutes. So about 87 fit, and failover time is not the main risk for this target: one manual incident of two hours takes nearly half the budget. Among the phases, redirection is the largest, so a proxy or a multi-host connection string is the best single change. Testing coverage matters more than any of them.

</details>

### 2. Read the settings

A balancer checks every 10 s, with a 5 s timeout, removes after 3 failures and returns after 5 successes. Checks start every 10 s. Estimate the time to remove a silent server and to take back a recovered one. What happens to a server that fails every second check?

<details><summary>Solution</summary>

Removal: (3 − 1) × 10 + 5 = 25 s if a check starts right after the fault, up to 3 × 10 + 5 = 35 s if one has just passed. Return: the fifth success comes 40 to 50 s after recovery.

A server that fails every second check never reaches 3 failures in a row, so it is never removed, although it fails half of its checks. Consecutive-count thresholds cannot see this. A rate over a window, or comparison with other servers, can.

</details>

### 3. Catch the grey failure

Add to `fleet.py` a detector that compares servers: send 10 requests for `/orders` to each, and report servers whose failures exceed the median by more than 3. Predict its result for the bad configuration and for the database being down.

<details><summary>Solution</summary>

Add `import statistics` at the top and this function, and call it after setting up the faults:

```python
def outliers(page):
    failed = {p: sum(get(p, page) != 200 for _ in range(10))
              for p in SERVER_PORTS}
    typical = statistics.median(failed.values())
    return [p for p in SERVER_PORTS if failed[p] > typical + 3]
```

For the bad configuration it returns `[8905]`: that server has 10 failures against a median of 0. With the database down it returns `[]`: everyone has 10 failures, so no server is unusual, and removing one would not help. This is why comparison is safer than a deep check. Its limit: if most servers are broken, the median is broken and the healthy ones look odd or go unnoticed. Cap how many may be removed.

</details>

### 4. Ride out a longer pause

The patient monitor of `timeline.py` fails over for a 10 s freeze. Suppose pauses of up to 7 s are normal for your database and must not cause a failover. Change the settings, then say what you gave up.

<details><summary>Solution</summary>

With `interval` 1, `timeout` 1 and `fall` 3, a freeze of 7 s still causes a failover: detection takes about 5 to 6 s. Set `fall` to 5 and detection needs 9 to 10 s, so the 7 s pause passes. In a run on one machine, writes then returned after about 7 s, with no failover.

You gave up speed: a dead primary now takes about 10 s to detect, not about 5. Better still, find out why the database pauses for 7 s.

</details>

## Check your understanding

```quiz
? Every web server's health check runs a query on the shared database. The database stalls for 40 seconds. What is the likeliest user-visible effect?
% Scenario
+ Pages that never use the database fail too :: Yes. Every server fails its check together, so the balancer has no server left, unless it fails open.
- Only pages that use the database fail :: That would be true with a local check. The deep check removes the servers for all pages.
- The balancer restarts the database :: A balancer only chooses where to send requests.
- Nothing, since the other servers take over :: There are no unaffected servers: they all depend on the same database.
@ health checks

? A monitor checks a primary every 2 s and needs 5 failures. The team raises the number to 10 to stop false alarms. What did they trade?
% Trade-off
- Less check traffic for slower detection :: The interval did not change, so traffic did not either.
+ Fewer false alarms for longer real outages :: Yes. A truly dead primary now goes unnoticed for about twice as long.
- Faster promotion for more lost writes :: The threshold affects detection, not how promotion works.
- Nothing, as real failures never recover :: Real failures are exactly what now takes longer to act on.
@ failure detection

? After a failover, the application still cannot write for 15 minutes, although the new primary is healthy and DNS was updated within a minute. What should you examine first?
% Debugging
- Whether the new primary has enough disk :: It is healthy, and a disk shortage would show as errors from it.
+ Connections and name caches held by the application :: Yes. Open connections and cached addresses do not follow a DNS change.
- Whether the TTL is shorter than 30 seconds :: The record was updated quickly, and a minute of TTL cannot explain 15 minutes.
- Whether the old primary was promoted back :: DNS points at the new primary, so this would not explain the client's behaviour.
@ redirection

? Why is a server that answers its health check while failing one kind of request hard to handle?
+ The checker does not see what users see :: Yes. This is differential observability, the core of a grey failure.
- The server cannot be removed from the pool :: It can be removed, once something notices.
- It always causes split brain in the database :: Split brain is about two primaries, not about a failing request type.
- Health checks cannot test HTTP servers :: They do this routinely, but they test only what they were written to test.
@ grey failure

? A team sees flapping: one server leaves and returns every minute. Which change addresses it most directly?
+ Require more successes to return than failures to leave :: Yes. That is hysteresis, and it stops a borderline server from bouncing.
- Check more often with the same thresholds :: It would flap faster.
- Turn off health checks for that server :: Then a broken server receives traffic with no protection.
- Remove the server after one failure :: It would leave even more readily, with the same quick return.
@ hysteresis

? All 8 backends fail their checks at once, and the balancer sends requests to all of them. A colleague calls this a bug. What is the reasoning behind it?
% Code review
- A broken server should still receive traffic to warm its cache :: Cache warming is not why, and a broken server would not warm anything useful.
+ When all fail, a wrong check or a shared fault is likelier :: Yes. Trying is then no worse than refusing everything, and often better.
- It reduces the load on each server :: The traffic is the same, only spread instead of refused.
- It is required for fencing the old primary :: Fencing concerns who may write, not how a balancer routes.
@ fail open

? A multi-host connection string with `target_session_attrs=read-write` connected to the old primary after it rebooted. Why?
% Debugging
- The driver caches the first server for ever :: Each new connection tries the hosts again, in order.
+ It was listed first and accepted writes :: Yes. The option tests for writability, not for which node is the rightful primary.
- `connect_timeout` was set too low :: A low timeout would skip a slow host, not prefer the old one.
- The new primary had become read-only :: Nothing changed on it. The client never reached it.
@ redirection

? Explain why a standby with automatic failover can leave a system less available than you calculated from the two servers' availability.
% Design challenge
= The simple formula assumes independent faults and instant, certain switching. Real failovers take time, sometimes fail (low coverage), sometimes fire wrongly, and add parts that can fail. Both servers may share a dependency or a bad configuration.
! Think about what happens between the fault and recovery, and what both servers share.
@ redundancy

? A liveness probe calls a payment provider. The provider becomes slow. What happens in Kubernetes, and what should the probes test instead?
% Scenario
= The probe fails on every Pod, so their containers are restarted again and again, although restarting cannot fix a slow provider. Liveness should test only whether this process is stuck. Readiness can reflect local ability to serve, and the provider's state should go to alerts and a circuit breaker.
! Ask what a restart can repair.
@ health checks
```

## Summary

- **High availability** is redundancy plus everything between a fault and recovery: detect, decide, promote, redirect, recover.
- **Coverage**, the share of faults the failover really handles, often matters more than speed. Only drills measure it.
- Copies help only if they fail separately. **Shared fate** includes dependencies, software and configuration.
- Fast **detection** causes false alarms, slow detection longer outages. Use **hysteresis**, and be quicker with stateless servers than with databases.
- A **local** health check removes broken servers. A **deep** check on a shared dependency can remove them all. **Fail open** and removal limits are safety nets.
- **Grey failures** look healthy to the checker. Watch real requests and compare servers.
- Clients find a new primary through DNS, a virtual IP, a proxy or a host list, and none of these **fences** the old one.

All this handles a part that fails. It does not help when the data itself is wrong or a whole site is gone, and the standby holds the same damage as the primary. How much data can you afford to lose, and how long may recovery take? That is [disaster recovery](https://sanoy24.github.io/system-design-academy-site/disaster-recovery/index.md).

## Mastery checklist

```checklist
I can say what each layer's redundancy protects against and what it needs
I can break a failover into five phases and fit it into a yearly budget
I can estimate detection time from interval, timeout and threshold
I can explain why a deep check on a shared dependency can empty a fleet
I can give an example of a grey failure and a way to detect it
I can compare DNS, virtual IP, proxy and host list for redirection
I can explain why a connection string does not replace fencing
I can plan a failover drill and say when high availability is not worth it
```
