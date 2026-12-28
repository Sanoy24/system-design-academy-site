# Stateless Services and Load Distribution

> Find the state hiding in a service, move it out, compute what a target tracking policy asks for, and add up the delays in autoscaling.

Source: https://sanoy24.github.io/system-design-academy-site/stateless-scaling/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> If you can kill any server and lose only the requests in progress, you can add and remove servers freely.

On 4 January 2021, [Slack](https://slack.engineering/slacks-outage-on-january-4th-2021/) had network trouble. Its web servers spent more and more of their time waiting for replies from the services behind them. A server that waits uses little processor time, so processor use fell. Slack's autoscaling looked at processor use, concluded that the web tier was too large, and removed servers.

Then the other signal took over. The servers' worker threads were all busy waiting, so the autoscaler asked for many new servers: Slack tried to add 1,200 of them in about a quarter of an hour. The system that set up new servers had to talk to other services over the same broken network. It hit its own limits, and most of the new servers never started to serve.

The autoscaler did what it had been told to do. This chapter is about what has to be true before you can add and remove servers safely, and about the machine that does it for you.

## What you will learn

By the end of this chapter you should be able to:

- Decide whether a service is really stateless, and find the state that hides in it.
- Move sessions, uploads, caches, timers, locks and open connections to a place where losing a server is cheap.
- Explain why new servers sometimes receive no traffic.
- Compute how many servers a target tracking policy asks for.
- Add up the delays in autoscaling and choose a target that survives them.
- Remove a server without breaking the requests it is serving.
- Scale workers from a queue, and notice when the real limit is somewhere else.

You need [traffic estimation](https://sanoy24.github.io/system-design-academy-site/estimation/index.md), [load balancers](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md) and [Redis](https://sanoy24.github.io/system-design-academy-site/redis/index.md). How to estimate traffic, peaks and headroom belongs to [the estimation chapter](https://sanoy24.github.io/system-design-academy-site/estimation/index.md). Here we take those numbers and keep the system matched to them while they change.

## Start with supermarket tills

A supermarket opens tills when queues grow and closes them when the shop is quiet. This works because a shopper can go to any till.

Now imagine that one cashier keeps your half-finished order in her head, and you must come back to her to complete it. You must queue for her even if other tills are free. If she goes home, your order is gone. The manager can no longer open and close tills freely.

Opening a till takes time, so a manager who waits until the queue reaches the door is too late. One who opens and closes a till at every change wears everybody out.

The comparison is weak in one way. A manager sees the whole shop. An autoscaler sees a few numbers, a little late, and believes them.

## What stateless means

A service is **stateless** when no server holds information that a later request needs and that no other server can get. [The first chapter](https://sanoy24.github.io/system-design-academy-site/what-is-system-design/index.md) introduced the idea. [Scalability](https://sanoy24.github.io/system-design-academy-site/scalability/index.md) showed that **horizontal scaling**, which means adding more servers instead of a bigger one, depends on it.

Stateless does not mean that there is no state. An online shop is full of state: baskets, orders, accounts. It means that the state lives in **backing services** (databases, caches, object stores) and not inside the processes that answer requests. The [Twelve-Factor App](https://12factor.net/processes) puts it this way: a process's memory or disk may be used as a brief cache for one transaction, and never on the assumption that anything there will be there for a later request.

A server may still keep a cache, a connection pool or a parsed configuration. The test is what happens when it disappears:

> Could you kill any server at any moment, and lose nothing except the requests it was handling right then?

If the answer is yes, the other things it keeps are only there for speed. If the answer is no, something in it is the only copy, and you cannot scale or replace it freely.

```mermaid
flowchart TB
  C[Clients] --> B[Load balancer]
  B --> S[Any of N identical servers]
  S --> K[(Shared stores: database, cache, files)]
```

1. A client sends a request to the load balancer.
2. The balancer may choose any server, because all of them can do the job.
3. The server reads what it needs from a shared store, does the work, writes the result back and forgets about it.

The price is real. Each request now pays for a trip to the store, and the store becomes something every server depends on. You have not removed the hard problem of state. You have moved it into a few systems that are built to hold it, using tools such as [replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md), and you have made everything else easy.

## Where state hides

Most services that are "stateless" on the diagram keep something somewhere. These are the usual places.

| Hidden state | What goes wrong with two servers | Where to move it |
|---|---|---|
| Login sessions in memory | Users are logged out at random | Shared store, or a signed token |
| Uploaded files on local disk | The next request cannot find the file | Object storage |
| Local caches | Servers give different answers | Shared cache, or a short lifetime |
| Timers and scheduled jobs | The job runs once per server | One scheduler, or a claim in a database |
| In-memory locks and counters | The lock protects only one process | Database constraint, shared store |
| Open connections | The connection cannot move | Keep only the connection |

### Sessions

A **session** is what a server remembers about a user between requests, such as who they are after they log in. You have two ways to take it out of the server.

**A shared session store.** The browser holds a random identifier in a [cookie](https://sanoy24.github.io/system-design-academy-site/http/index.md). Every server looks the identifier up in a store such as [Redis](https://sanoy24.github.io/system-design-academy-site/redis/index.md), with a time to live so that old sessions disappear. Logging somebody out is easy: delete the key. The cost is one extra round trip for each request, and a new dependency: if the store is down, nobody is logged in.

**A signed token.** The server puts the facts (user 42, expires at 15:00) in the token itself and signs it with a secret key. Any server with the key can check it without a lookup. The signature stops people changing the content, but it does not hide it, so put no secrets inside. The hard part is taking a token back. It stays valid until it expires, unless servers consult a shared list of cancelled tokens, which brings back the lookup you tried to avoid. Short lifetimes limit the damage.

[Sticky sessions](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md#sticky-sessions) look like a third way. They send a user back to the same server, so memory seems to work. The session is still only in one place: a crash, a deployment or a scale-in loses it. The Twelve-Factor App says [sticky sessions should never be relied upon](https://12factor.net/processes).

### Uploads and local files

A user uploads a photo to server A. The next request, to show it, goes to server B, which has never seen the file. The fix is to store files in **object storage**, a service that keeps whole files under a name and is reachable from every server.

For large files, the bytes need not pass through your servers at all. A server can create a **presigned URL**, a web address that carries permission to upload one named object for a limited time, and the browser [uploads straight to the store](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html). Your servers stay free of large, slow requests. You still have to check afterwards what was actually uploaded.

Logs are local files too. If a removed server takes its logs with it, you lose the evidence of why it misbehaved. Send logs to a central place as they are written.

### Local caches

A cache in a server's memory is allowed: losing it only makes things slower. The trouble is **disagreement**. Ten servers have ten copies, and a change that clears one leaves nine old. Either accept that answers may be old for a known time and give entries a short lifetime, or use a shared cache, or broadcast the change to all servers. [Keeping caches correct](https://sanoy24.github.io/system-design-academy-site/invalidation-consistency/index.md) covers each choice.

And a new server starts with an empty cache. Scaling out, done when the system is already busy, adds cold servers that send more load to the database.

### Timers and scheduled jobs

A program that sends a report every night at midnight works with one copy. With five copies it sends five reports. This surprises teams, because nothing fails.

Choose one of these. Run scheduled work in one separate scheduler that puts a task in a queue. Or let every server try, and let a shared store decide the winner: each tries to insert the row `(report, 2026-03-01)`, a unique constraint allows only one insert, and only the winner sends. Or elect a leader, with the care that [Distributed Locks and Leader Election](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md) asks for.

The insert has a gap of its own. A winner that crashes after the insert and before sending leaves a report that nobody will send. If that matters, record when the work finished, let another server take over unfinished claims after a time limit, and make the sending safe to repeat with an [idempotency key](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md).

### Locks and counters in memory

A lock such as Python's `threading.Lock` stops two threads in **one process** from changing something at once. With two servers there are two locks, and both can be held together. Code that was correct on one server now sells the last seat twice. Put the rule where the data is, for example a conditional update or a unique constraint in the database, as in [isolation and locking](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md).

Counters have the same flaw. "At most 100 requests a minute for each user", counted in memory, becomes 100 per server. With 8 servers that is up to 800, and the number changes each time the autoscaler acts. [Rate limiting](https://sanoy24.github.io/system-design-academy-site/rate-limiting/index.md) deals with this.

### Open connections

A [WebSocket](https://sanoy24.github.io/system-design-academy-site/realtime/index.md) is a long-lived connection. It is held by one process, and nothing can move it to another one. You cannot make this stateless. You can make it **cheap to lose**.

Keep only the connection in the server. Keep the messages and the user's position in a shared store, so that a client that reconnects to any server can continue from where it was. To deliver a message to a user connected elsewhere, servers [publish and subscribe](https://sanoy24.github.io/system-design-academy-site/realtime/index.md) through a shared system. Then killing a server costs its clients a reconnect and nothing else.

## Spreading the load

Once any server can answer any request, the [load balancer](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md) is free to choose, using round robin, least connections or two random choices. Scaling adds one problem that a fixed set of servers never shows.

**A new server only gets new work.** A balancer that works on connections (layer 4) chooses a server once, when the connection opens. Clients that keep a connection open, such as with HTTP/2, gRPC, a database driver or a WebSocket, stay where they are. You add four servers to relieve four hot ones, and the new ones sit idle while the old ones stay hot.

There are three remedies:

- Balance individual **requests** (layer 7), as explained in [why HTTP/2 needs balancing per request](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md#why-http-2-needs-balancing-per-request).
- Close connections after a maximum age, so that clients reconnect and are spread again. Add some randomness, or they all reconnect together.
- For connections that must stay, choose the least loaded server for new ones, and accept that balance returns slowly.

A new server also needs [slow start](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md#slow-start), so that it is not buried before its caches and connections are ready. And it needs a health check that passes only when it can really serve.

## Autoscaling

A fixed **fleet** (all the servers of one service) must be sized for the highest peak, so much of it is usually idle. **Autoscaling** changes the number of servers automatically, from measurements. It is a control loop:

```mermaid
flowchart TB
  M[Measure a signal] --> D[Compute wanted number]
  D --> A[Start or stop servers]
  A --> W[Wait while they start]
  W --> M
```

1. **Measure** a number from the running servers, such as average processor use.
2. **Compute** how many servers would bring it back to the wanted value, within a minimum and a maximum that you set.
3. **Act**: start new servers, or choose old ones to remove.
4. **Wait** for the change to take effect before trusting the next measurement. The loop then starts again.

The **minimum** protects you when the signal is wrong or traffic returns suddenly. Keep at least two or three, in different availability zones (separate data centres). The **maximum** protects your bill and everything behind your servers from a runaway loop. Set both on purpose.

## Choosing a signal

A good signal has one property above all: **adding servers must bring it down, in proportion**. AWS states it for its [target tracking policies](https://docs.aws.amazon.com/autoscaling/ec2/userguide/as-scaling-target-tracking.html): the metric value must increase or decrease proportionally to the number of instances.

| Signal | Works when | Fails when |
|---|---|---|
| Processor use | Requests compute | Requests mostly wait |
| Requests per second per server | Requests cost about the same | The mix of cheap and costly changes |
| Requests in progress per server | Work is bounded by threads or memory | A slow dependency raises it |
| Queue backlog per worker | Work arrives in a queue | Arrival rate is ignored |

Some numbers are poor signals. **Total requests** at the load balancer does not fall when you add a server. **Latency** rises with load, but not in proportion, and it also rises when the database is slow, which more servers cannot fix. AWS lists both as [not working for target tracking](https://docs.aws.amazon.com/autoscaling/ec2/userguide/as-scaling-target-tracking.html), along with the number of messages in a queue.

The number of requests in progress is worth a moment. By [Little's law](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md), requests in progress equal arrival rate times time per request. At 200 requests per second and 0.1 s each, a server has 20 in progress. If the database slows to 0.5 s, the same traffic gives 100. The signal says "add servers", and each new server sends more queries to the database that is already slow. Slack's second signal, busy worker threads, rose for this kind of reason.

No signal is right in every failure, so two are often combined.

## The arithmetic of target tracking

In **target tracking** you choose a signal and a value to hold it at, such as 50% processor use. The autoscaler assumes that load is shared, so the signal is inversely proportional to the number of servers. The [Kubernetes Horizontal Pod Autoscaler](https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/) (HPA), which scales **pods** (copies of your server), writes it as:

```text
desired = ceil( current x currentValue / targetValue )
```

`ceil` means round up. A few examples, with a target of 50%:

| Now | Calculation | Result |
|---|---|---|
| 10 servers at 80% | 10 x 80 / 50 = 16 | Add 6 |
| 10 servers at 30% | 10 x 30 / 50 = 6 | Remove 4 |
| 10 servers at 54% | ratio 1.08 | Do nothing |
| 3 servers at 60% | 3 x 60 / 50 = 3.6, so 4 | Add 1 |

The third row is the **tolerance**: a band around the target in which nothing happens, so that noise does not cause changes. In the HPA it is [10% by default](https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/).

With two signals, compute each and take the larger. If processor use asks for 12 servers and request rate asks for 15, start 15. The HPA [does exactly that](https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/).

The formula has a blind spot. Processor use cannot exceed 100%. When 5 servers receive work for 25, they report 100%, not 500%. With a target of 60%, the formula asks for 5 x 100 / 60 = 8.33, so 9. It learns the true size only after those arrive and are also full. A large jump therefore takes several rounds. A signal that keeps counting beyond capacity, such as requests arriving per server, does not have this problem.

**Which target?** A low target costs money. A high one leaves no room: response times climb steeply as utilization approaches 100%, as [latency and throughput](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md) shows, and there is nothing spare while new servers start. The next section turns that into a number.

## Delays

Between the moment load rises and the moment a new server helps, several things happen. These are example figures.

| Stage | Example |
|---|---|
| Metric collected and averaged | 60 s |
| Autoscaler's next decision | 15 s |
| Machine or container provisioned | 60 s |
| Process starts and loads what it needs | 45 s |
| Health check passes and slow start ramps up | 30 s |

The total is 210 s, or 3.5 minutes. Suppose traffic grows 10% a minute in the morning. In 3.5 minutes it grows by a factor of 1.1 to the power 3.5, which is about 1.40. The servers you have now must absorb 40% more work before help arrives. If they cope up to 80% processor use, your target can be at most 80 / 1.40, about **57%**.

That rule is worth keeping: **the target must leave room for the growth that happens during the delay.** You can improve either side. Start faster (a ready-made image, less work at start-up, a few spare machines kept warm), or run at a lower target. Sudden jumps, such as a notification sent to all your users, are faster than any of this, and need servers started in advance.

### Warm-up, cooldown and stabilization

Three words describe three kinds of waiting. They are often mixed up.

- **Warm-up** is the time a new server needs before its measurements mean anything. In EC2 Auto Scaling, an instance [is not counted in the group's metrics](https://docs.aws.amazon.com/autoscaling/ec2/userguide/as-scaling-target-tracking.html) until its warm-up time has passed. The HPA sets aside pods that are not yet ready, and by default [ignores a pod's processor use for up to 5 minutes](https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/) after it starts unless the pod is ready and the sample was taken wholly while it was.
- **Cooldown** is a pause after a scaling action in which no further action is taken. On AWS it applies to "simple scaling" policies, with a [default of 300 seconds](https://docs.aws.amazon.com/autoscaling/ec2/userguide/ec2-auto-scaling-scaling-cooldowns.html), and AWS recommends target tracking or step scaling instead.
- A **stabilization window** looks back instead of pausing. For scale-down, the HPA takes the **highest** recommendation of the last [300 seconds by default](https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/). It can still scale up at any moment.

Whatever the name, the loop must count servers that have been ordered and are not ready yet. If it forgets them, it sees that the signal is still high and orders the same servers again, at every decision. The first program below shows what that costs.

## Flapping

**Flapping** is adding and removing the same servers again and again. It wastes start-up time, empties caches and breaks connections.

One cause is thresholds that are too close. Say a rule adds a server above 70% and removes one below 50%. Two servers at 45% trigger a removal. The one left now has the work of both: 90%. That triggers an addition, and the circle goes on. Removing one server from n multiplies the load on each of the others by n / (n - 1). The rule is safe only if the low threshold times that factor is under the high one. With two servers the low threshold must be under 35%. With twenty, 50% is fine.

The other cause is a signal that goes up and down faster than servers can start.

The usual defences:

- A tolerance or a gap between thresholds.
- A stabilization window for scale-down.
- **Fast out, slow in.** Too many servers costs some money. Too few costs an outage. AWS target tracking [scales in more gradually](https://docs.aws.amazon.com/autoscaling/ec2/userguide/as-scaling-target-tracking.html) on purpose.
- A limit on how much may change in one step, especially downwards.

## Scaling in without breaking things

Removing a server is more dangerous than adding one, because it has work in progress. The steps are those of [draining](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md#draining), and now a machine performs them many times a day.

```mermaid
sequenceDiagram
  participant A as Autoscaler
  participant B as Balancer
  participant S as Server
  A->>B: stop sending to this server
  A->>S: please shut down
  S->>S: finish work in progress
  S->>A: exit
  A->>A: delete the machine
```

1. The balancer stops sending new requests to the chosen server.
2. The server is told to shut down.
3. It finishes its requests, hands back unfinished jobs, and closes long-lived connections so that clients reconnect elsewhere.
4. It exits. If it does not exit within a **grace period**, it is killed.

The diagram shows the order you want. The platform may not give it to you. In Kubernetes, the pod is told to stop [at the same time as](https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/) the control plane takes it out of the list of addresses that receive traffic. A request can arrive just after the server stopped listening. The common remedy is to wait a few seconds before closing: keep serving after the stop signal, or run a `preStop` hook, a command that runs before the signal is sent.

The limits must agree with each other:

- The longest normal request, say 45 s.
- The balancer's drain limit, the deregistration delay on AWS, which is [300 s by default](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-target-group-attributes.html).
- The platform's grace period, which in Kubernetes is [30 s by default](https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/).

With these numbers, Kubernetes kills the server while a 45 s request is still running, whatever the balancer would have allowed. The grace period must cover the wait before closing plus the longest request. On EC2, a [lifecycle hook](https://docs.aws.amazon.com/autoscaling/ec2/userguide/gracefully-handle-instance-termination.html) holds an instance back from termination while it cleans up, for one hour by default.

Machines also die without warning, so the rule "kill any server at any moment" matters more than a good shutdown.

## When the limit is somewhere else

Autoscaling adds copies of **one** tier. Everything that tier calls gets more callers.

The common case is database connections. Each server keeps a [connection pool](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md). PostgreSQL's `max_connections` is [typically 100 by default](https://www.postgresql.org/docs/current/runtime-config-connection.html), with 3 of them reserved for superusers, so ordinary users get 97. With a pool of 20 per server, 4 servers need 80. With the fifth the total is 100, so its last connections are refused. An autoscaler that goes to 30 servers would ask for 600.

What to do:

- Set the maximum number of servers from the limit behind them: here, `4 x 20 = 80` under 97, with room for a deployment that runs old and new servers together.
- Shrink each pool, or put a connection pooler between the servers and the database.
- Reduce the work: caching, read replicas, better queries. See [finding database bottlenecks](https://sanoy24.github.io/system-design-academy-site/database-scaling/index.md).

The same applies to a partner's API quota or your cloud account's limit on machines. Slack's set-up service hit an [open files limit and an AWS quota](https://slack.engineering/slacks-outage-on-january-4th-2021/) at the moment it was needed most. The scaling machinery is a system with limits of its own, so test it by asking for many servers at once.

## Scaling from a queue

[Workers that read a queue](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md) have no users waiting on an open connection. Processor use may say little, so people scale on the number of waiting messages, the **backlog**.

The number of messages alone is a bad signal: it does not say how many workers are already busy with it. AWS recommends the [backlog per instance](https://docs.aws.amazon.com/autoscaling/ec2/userguide/as-using-sqs-queue.html), with a target equal to the delay you accept divided by the time for one message. In its example, a message takes 0.1 s and may wait 10 s, so each worker may have 100 waiting. With 10 workers and 1,500 messages, each has 150, and the group grows to 15.

This has a gap. Messages keep **arriving**. A worker fleet that exactly keeps up has an empty queue, and an empty queue says "remove workers". A fuller calculation counts both:

```text
workers = ceil( (arrivals + backlog / deadline) / rate per worker )
```

With 800 messages a second arriving, 6,000 waiting, a deadline of 60 s and 10 messages a second per worker: (800 + 100) / 10 = **90** workers. The second program compares the two.

With no messages, a worker fleet may go to **zero**. The HPA supports this for [queue-like, external metrics](https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/), not for processor use, since no running pod is left to measure. It is on by default since Kubernetes 1.37. The first message then waits for a **cold start**, a server starting from nothing.

Removing a worker in the middle of a job is safe only if the job returns to the queue and can run twice without harm. See [delivery and idempotency](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md). Long jobs may need [protection from scale-in](https://docs.aws.amazon.com/autoscaling/ec2/userguide/as-using-sqs-queue.html) while they run.

## Build it

### Find the hidden state

Save this as `hidden_state.py`. Three objects stand in for three server processes, and an in-memory SQLite database stands in for a shared store. The same requests run twice.

```python
import itertools
import secrets
import sqlite3

store = sqlite3.connect(":memory:")  # stands in for a shared server
store.execute("CREATE TABLE sessions (token TEXT PRIMARY KEY, "
              "user TEXT)")
store.execute("CREATE TABLE job_runs (job TEXT, day TEXT, "
              "PRIMARY KEY (job, day))")
prices = {"mug": 8}                  # stands in for the database


class Server:
    def __init__(self, name, shared):
        self.name, self.shared = name, shared
        self.sessions, self.cache = {}, {}

    def login(self, user):
        token = secrets.token_hex(8)
        if self.shared:
            store.execute("INSERT INTO sessions VALUES (?, ?)",
                          (token, user))
        else:
            self.sessions[token] = user
        return token

    def whoami(self, token):
        if not self.shared:
            return self.sessions.get(token, "401")
        row = store.execute("SELECT user FROM sessions "
                            "WHERE token = ?", (token,)).fetchone()
        return row[0] if row else "401"

    def price(self, item):
        if item not in self.cache:
            self.cache[item] = prices[item]
        return self.cache[item]

    def nightly_report(self, day):
        if self.shared:
            try:  # only one insert of this key can succeed
                store.execute("INSERT INTO job_runs VALUES (?, ?)",
                              ("report", day))
            except sqlite3.IntegrityError:
                return 0
        return 1     # one email sent


for shared in (False, True):
    print("shared store" if shared else "state in each server")
    servers = [Server(n, shared) for n in "ABC"]
    turn = itertools.cycle(servers)      # round robin
    token = next(turn).login("ada")
    seen = [next(turn).whoami(token) for _ in range(3)]
    print("  three requests after login:", seen)

    del servers[0]                       # server A dies
    print("  after A dies:", [s.whoami(token) for s in servers])

    sent = sum(s.nightly_report("2026-03-01") for s in servers)
    print("  report emails sent:", sent)

print("local cache")
a, b = Server("A", True), Server("B", True)
print("  before:", a.price("mug"), b.price("mug"))
prices["mug"] = 9
a.cache.pop("mug")        # the update request happened to reach A
print("  after: ", a.price("mug"), b.price("mug"))
```

```text
state in each server
  three requests after login: ['401', '401', 'ada']
  after A dies: ['401', '401']
  report emails sent: 2
shared store
  three requests after login: ['ada', 'ada', 'ada']
  after A dies: ['ada', 'ada']
  report emails sent: 1
local cache
  before: 8 8
  after:  9 8
```

`401` means "not logged in". With state in each server, Ada is logged in only when round robin happens to return to A, and not at all after A dies. The two surviving servers each send the report. With the shared store, both problems are gone, although the server code barely changed.

The last lines are a warning. The server was stateless enough to kill, and still gave two different prices. Losing a local cache is harmless. **Trusting** it after the data changed is not.

### Simulate an autoscaler

Save this as `autoscaler.py`. It is a model, not a real autoscaler: each server serves 100 requests a second, work beyond capacity is refused, and the policy is the target tracking formula with a 60% target.

```python
import math

PER_SERVER = 100   # requests per second one server can serve
TARGET = 0.6       # wanted utilization
TOLERANCE = 0.1
EVERY = 15         # seconds between decisions


def run(load, seconds, start_delay, window=300,
        count_starting=True):
    ready = math.ceil(load(0) / PER_SERVER / TARGET)
    starting = []          # times at which new servers are ready
    history = []           # (time, recommended servers)
    refused = cost = peak = started = removed = 0
    for t in range(seconds):
        ready += sum(1 for at in starting if at <= t)
        starting = [at for at in starting if at > t]
        now = load(t)
        refused += max(0, now - ready * PER_SERVER)
        cost += ready + len(starting)
        peak = max(peak, ready + len(starting))
        if t % EVERY:
            continue
        used = min(1.0, now / (ready * PER_SERVER))  # max 100%
        ratio = used / TARGET
        want = ready
        if abs(ratio - 1) > TOLERANCE:
            want = math.ceil(ready * ratio)
        history = [(at, n) for at, n in history if t - at < window]
        history.append((t, want))
        have = ready + (len(starting) if count_starting else 0)
        if want > have:
            starting += [t + start_delay] * (want - have)
            started += want - have
        safe = max(n for _, n in history)  # highest recent wish
        if safe < ready and not starting:
            removed += ready - safe
            ready = safe
    return refused, peak, started, removed, cost / 3600


def jump(t):
    return 500 if t < 60 else 1500


def waves(t):
    return 1200 if t % 120 < 60 else 600


def show(label, result):
    refused, peak, started, removed, hours = result
    print(f"  {label:<16}{refused:>8}{peak:>6}{started:>9}"
          f"{removed:>9}{hours:>8.1f}")


HEAD = (f"  {'':<16}{'refused':>8}{'peak':>6}{'started':>9}"
        f"{'removed':>9}{'hours':>8}")

print("load jumps from 500 to 1500 requests/s")
print(HEAD)
for delay in (30, 180):
    show(f"start in {delay} s", run(jump, 900, delay))
show("180 s, forgets", run(jump, 900, 180, count_starting=False))

print("load swings between 1200 and 600 every minute")
print(HEAD)
for window in (0, 300):
    show(f"window {window} s",
         run(waves, 1800, 60, window=window))
```

```text
load jumps from 500 to 1500 requests/s
                   refused  peak  started  removed   hours
  start in 30 s      18000    25       16        0     5.9
  start in 180 s    108000    25       16        0     5.5
  180 s, forgets    108000    95       86       68    11.2
load swings between 1200 and 600 every minute
                   refused  peak  started  removed   hours
  window 0 s        168000    20       98      108     6.8
  window 300 s           0    20        0        0    10.0
```

`hours` means server-hours, which is the cost.

- **Delay.** Both of the first two runs end with 25 servers, which is 1500 / 60. Starting in 30 s refuses 18,000 requests. Starting in 180 s refuses six times as many, because the gap lasts six times as long.
- **Forgetting.** The third run ignores servers that are still starting. It orders the same ones again every 15 s, reaches 95 servers for a load that needs 25, and costs twice as much. It refused no fewer requests.
- **Flapping.** With no window, the loop started 98 servers and removed 108, and new ones were often still starting when the next wave hit. A 300 s window kept 20 servers all the time: nothing refused, and about half as much cost again. That extra cost is the price of stability, and you choose it.

### Scale workers from a queue

Save this as `queue_scaler.py`. Workers handle 10 messages a second and take 60 s to start. 200 messages arrive each second, except for a five-minute burst of 800.

```python
import math

RATE = 10          # messages per second per worker
DEADLINE = 60      # a message should wait at most this long
START = 60         # seconds until a new worker is ready
LIMIT = 100        # most workers allowed


def arrivals(t):
    return 800 if 120 <= t < 420 else 200


def by_backlog(backlog, rate_in):
    return math.ceil(backlog / (RATE * DEADLINE))


def by_flow(backlog, rate_in):
    return math.ceil((rate_in + backlog / DEADLINE) / RATE)


def run(policy, database=10_000, fixed=20):
    ready, starting = fixed, []
    arrived, done, oldest = [], 0, 0
    total = peak = worst = zero = 0
    for t in range(1200):
        ready += sum(1 for at in starting if at <= t)
        starting = [at for at in starting if at > t]
        total += arrivals(t)
        arrived.append(total)    # running total of arrivals
        done = min(total, done + min(ready * RATE, database))
        while oldest <= t and arrived[oldest] <= done:
            oldest += 1          # second whose messages are done
        worst = max(worst, t + 1 - oldest)
        peak = max(peak, ready)
        if t % 15 or policy is None:
            continue
        want = policy(total - done, arrivals(t))
        want = max(1, min(LIMIT, want))
        have = ready + len(starting)
        if want > have:
            starting += [t + START] * (want - have)
        elif want < ready and not starting:
            zero += want < arrivals(t) / RATE
            ready = want
    return worst, peak, zero


print(f"{'policy':<28}{'max wait':>9}{'peak':>6}{'too few':>9}")
for label, args in [
    ("fixed 20 workers", (None,)),
    ("backlog per worker", (by_backlog,)),
    ("arrivals plus backlog", (by_flow,)),
    ("same, database does 300/s", (by_flow, 300)),
]:
    worst, peak, few = run(*args)
    print(f"{label:<28}{worst:>7} s{peak:>6}{few:>9}")
```

```text
policy                       max wait  peak  too few
fixed 20 workers                810 s    20        0
backlog per worker               94 s   100        1
arrivals plus backlog            45 s   100        0
same, database does 300/s       520 s   100        0
```

`too few` counts the times a policy cut the fleet below what the current arrivals need.

Twenty workers match the normal rate exactly, so they never recover from the burst quickly: some message waits more than 13 minutes. The backlog rule reacts only after messages have piled up, misses the 60 s deadline, and once cut too far. Counting arrivals as well meets the deadline.

The last line is the important one. Every message writes to a database that can do 300 writes a second. Only 30 workers are useful. The policy still went to 100, because the backlog kept growing, and messages waited almost nine minutes. No autoscaling rule on the workers can fix this. A real database pushed by 100 workers would probably do **less** than 300, not the same.

## Worked example: a photo sharing service

The service has a web tier, a thumbnail worker and a PostgreSQL database. It currently runs as one server that keeps sessions in memory and files on its disk. Traffic is quiet at night, rises during the morning, and jumps when a notification goes out. The figures below are examples.

**1. Remove the state.** Sessions go to Redis with a 30-minute lifetime, because the service must be able to end a session at once when an account is stolen, which a signed token would not allow by itself. Photos go to object storage through presigned URLs, which also keeps 20 MB uploads off the web servers. The nightly clean-up moves to one scheduled task that enqueues work.

**2. Choose the web signal.** A request spends most of its 100 ms waiting on other services, so processor use is a weak signal, as at Slack. Load tests (see [the estimation chapter](https://sanoy24.github.io/system-design-academy-site/estimation/index.md)) show one server is comfortable up to 150 requests a second. Scale on requests per second per server, with a target of **100**. Keep processor use as a second signal at 60%.

**3. Check the delay.** Measured start-up to full service is 3 minutes. The morning rise is 8% a minute: 1.08 cubed is 1.26. A server at 100 would reach 126, well under 150. The target holds.

**4. Set the limits.** The normal peak is 1,200 requests a second, so 12 servers. Set the minimum to 3 (one per zone) and the maximum to 24. The database allows 97 ordinary connections. Reserve 30 for workers and other jobs, leaving 67. During a deployment old and new servers run together, say 24 + 6 = 30. A pool of 2 gives 60, which fits. If a request holds a connection for 10 ms, 100 requests a second keep 100 x 0.01 = 1 busy on average. That leaves little spare when queries slow down, so a connection pooler is the next step.

**5. Handle the notification.** It is announced in advance and multiplies traffic within a minute, faster than any reaction. Raise the minimum to 18 ten minutes before sending, and lower it afterwards. Better still, send the notification in batches over several minutes, which costs nothing.

**6. Scale in gently.** A stabilization window of 10 minutes, at most 2 servers removed at a time, a 45 s grace period for requests that are at most 30 s long plus a 10 s wait before closing.

**7. Scale the workers.** A thumbnail takes 0.5 s, so a worker does 2 a second, and users should see it within 30 s. At 40 uploads a second with 600 waiting: (40 + 600 / 30) / 2 = **30** workers.

## Trade-offs

| Choice | Gains | Pays with |
|---|---|---|
| Shared session store | Easy logout, any server | Extra round trip, new dependency |
| Signed token | No lookup | Hard to cancel before expiry |
| Low utilization target | Survives delays and jumps | Idle servers you pay for |
| Long stabilization window | No flapping | Slow to save money |

| Way to scale | Suits | Watch out for |
|---|---|---|
| Fixed fleet sized for the peak | Steady or small systems | Paying for idle time |
| Scheduled | Known daily patterns and events | Surprises |
| Reactive (target tracking) | Gradual, unplanned change | The start-up delay |
| Predictive | Repeating patterns, slow starts | Needs history, misses the new |

**Predictive** scaling forecasts load from the past and starts servers ahead of it. It is used together with reactive scaling, which catches what the forecast misses. Google's version needs [3 days of history before it can predict](https://docs.cloud.google.com/compute/docs/autoscaler/predictive-autoscaling).

**Autoscaling is often not needed.** If your peak fits on four small servers, running four all day may cost less than tuning and debugging a loop. Statelessness is still worth it, for easy deployments and survival when a machine dies.

## In real systems

**Slack**, in the opening outage, [used two signals for its web tier](https://slack.engineering/slacks-outage-on-january-4th-2021/), and each failed in turn. Broken new instances then filled the group up to its size limit. Slack disabled scale-in during the incident, and afterwards said it would load test provisioning and review its health check and autoscaling settings.

**Kubernetes** runs the loop [every 15 seconds by default](https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/). Its defaults are asymmetric: scale-up has no stabilization window and may, every 15 s, add the larger of 4 pods or 100% of the current pods. Scale-down waits for the 300 s window. When metrics are missing, it assumes values that make any change smaller.

**Amazon EC2 Auto Scaling** manages the alarms for a target tracking policy itself. With several policies, [it scales out if any of them wants to, and scales in only if all agree](https://docs.aws.amazon.com/autoscaling/ec2/userguide/as-scaling-target-tracking.html). If metric data is missing, it cannot scale until data returns, so a broken monitoring system also freezes your capacity.

**Google Cloud Run** decides the number of instances from [processor use and from concurrent requests](https://docs.cloud.google.com/run/docs/about-instance-autoscaling), the latter averaged over both 1 minute and 10 minutes, and takes the larger of those two averages, so a short dip does not remove capacity at once. It may keep idle instances for up to 15 minutes to reduce slow first requests.

## Common mistakes

**Believing the diagram.** A "stateless" service with a timer and a lock works with one copy and fails quietly with three.

**Using sticky sessions to fix state.** Errors stop until the next deployment logs users out.

**Scaling on processor use when requests mostly wait.** The fleet shrinks just when a dependency slows down.

**No maximum, or a maximum chosen at random.** A bad signal then grows the fleet until the database or the cloud quota stops it.

**A grace period shorter than the longest request.** Every scale-in and deployment cuts some requests, and it looks like random errors.

**Testing only scale-out.** Nobody checks what a removal does to requests and jobs.

## Exercises

### 1. Find the state

A service limits login attempts to 5 per account, counted in a dictionary. It writes a CSV export to `/tmp` and returns a link to download it. It refreshes exchange rates every hour on a timer. What breaks with six servers?

<details><summary>Solution</summary>

The login limit becomes up to 30 attempts, and it resets whenever a server is replaced, which is a security hole. Keep the counter in a shared store with an atomic increment and an expiry.

With round robin, the download reaches a server without the file about five times in six. Put exports in object storage and return a time-limited link.

The timer runs six times an hour. If the rates come from a paid API, that is six times the calls, and servers may hold different rates because they refresh at different moments. Refresh in one scheduled task that writes to a shared cache.

</details>

### 2. Do the arithmetic

A policy targets 60% processor use with a tolerance of 0.1. What does it do with (a) 8 servers at 90%, (b) 20 servers at 63%, (c) 12 servers at 20%, with a minimum of 6?

<details><summary>Solution</summary>

(a) 8 x 90 / 60 = 12. Add 4.

(b) The ratio is 63 / 60 = 1.05, inside the tolerance. Do nothing.

(c) 12 x 20 / 60 = 4, but the minimum is 6, so go to 6. With a stabilization window this happens only after the window holds no higher recommendation.

</details>

### 3. Break the autoscaler

In `autoscaler.py`, change `TOLERANCE` to `0` and then, separately, `TARGET` to `0.9`. Predict what happens to the jump experiment, then run it.

<details><summary>Solution</summary>

With no tolerance almost nothing changes. Only the run that forgets differs slightly: 70 servers removed instead of 68. These loads give ratios that are either on target or far from it. Tolerance matters when load is noisy around the target, so a test without noise cannot show what it is for.

With a target of 0.9, the fleet starts at 6 servers and costs much less, but it never reaches the needed size in the 15 minutes: it peaks at 16 servers with a 30 s start and 12 with a 180 s start, and refuses 117,000 and 600,000 requests. Processor use stops at 100%, so each round can multiply the fleet by at most 1 / 0.9, about 1.11. Every round also waits for a start-up. A high target makes recovery slow as well as risky.

</details>

### 4. Fix a shutdown

A server's longest request takes 25 s. The platform sends the stop signal and removes the server from the balancer at the same time, and kills it 30 s later. Traffic may keep arriving for up to 8 s. Is 30 s enough?

<details><summary>Solution</summary>

No. A request can arrive 8 s after the signal and then run for 25 s, so it ends at 33 s. The server must keep accepting for at least 8 s, then stop listening and finish. Set the grace period to more than 33 s, for example 45 s. Making requests shorter, or moving long work to a queue, is the other fix.

</details>

### 5. Size a worker fleet

Messages arrive at 120 a second. A worker handles 4 a second. The backlog is 9,000 and each message should be handled within 5 minutes. The workers write to a database that can accept 200 writes a second, one per message. How many workers, and what happens?

<details><summary>Solution</summary>

(120 + 9,000 / 300) / 4 = (120 + 30) / 4 = 37.5, so 38 workers. They would do 152 writes a second, under 200, so the database is fine and the answer works.

If the backlog were 30,000, the formula would give (120 + 100) / 4 = 55 workers, or 220 writes a second. Only 50 workers are useful, so set the maximum at 50 or less. Spare capacity is then 200 - 120 = 80 a second, and 30,000 messages drain in 375 s, later than the 5 minutes wanted. Tell the users, drop old messages that no longer matter, or make the database faster.

</details>

## Check your understanding

```quiz
? A team says its service is stateless. Which fact shows that it is not?
% Scenario
- It keeps a connection pool to the database :: A pool is rebuilt on any server, so losing it costs only time.
- It caches the country list for an hour :: Any server can load that list again.
+ It remembers, in memory, which step of checkout a user is on :: Yes. That is the only copy, and another server cannot continue the checkout.
- It reads a configuration file at start :: Every server reads the same file, so nothing is unique to one.
@ stateless services

? A service runs 8 copies. Each sends a weekly invoice email on its own timer. A developer adds `threading.Lock` around the sending code. What happens?
% Debugging
+ Each customer still gets 8 emails :: Yes. Each process has its own lock, so none of them blocks another.
- Each customer gets 1 email :: A lock in one process is invisible to the other seven.
- The copies take turns, one minute apart :: Nothing connects the locks, so there are no turns across processes.
- The processes deadlock :: Each takes only its own lock, so nothing waits in a circle.
@ hidden state

? 12 servers run at 75% processor use. The target is 50%. How many servers does target tracking ask for?
% Calculation
- 15 :: That adds the 25 point difference as 25% more servers. The rule uses the ratio 75 / 50.
+ 18 :: Yes. 12 x 75 / 50 = 18.
- 24 :: That doubles the fleet. The ratio is 1.5, not 2.
- 8 :: That divides by the ratio, which would raise processor use.
@ target tracking

? Requests spend 95% of their time waiting for a dependency. The dependency becomes slow. What does a policy on processor use alone tend to do?
% Scenario
+ Remove servers or do nothing :: Yes. Waiting uses little processor time, while threads and connections fill up.
- Add servers quickly, because requests are piling up :: Processor use does not rise when requests wait.
- Stop the slow dependency :: An autoscaler only changes the number of servers.
- Raise its own target :: The target is a setting that you choose.
@ choosing a signal

? After scaling from 4 to 8 servers, the 4 new ones receive almost no traffic. Clients use long-lived HTTP/2 connections through a layer 4 balancer. Why?
% Debugging
- The new servers have cold caches, so the balancer avoids them :: That makes them slower, not unused.
+ Open connections stay where they are :: Yes. Balancing per request, or a maximum connection age, moves the load.
- Round robin ignores new servers :: Round robin includes every healthy server for new connections.
- HTTP/2 needs sticky sessions :: It does not. The cause is that one connection carries many requests.
@ load distribution

? An autoscaler counts only ready servers. New servers take 3 minutes and it decides every 15 seconds. What happens after a jump in load?
% Scenario
- It adds too few servers, because each decision is made too early :: The signal stays high, so it keeps asking for more.
+ It keeps ordering the same servers :: Yes. Until the first order arrives, every decision sees the same shortage.
- It waits for the first order before deciding :: Only if it remembers what it ordered, which it does not.
- Nothing unusual, the maximum is checked :: A maximum only limits how far the overshoot goes.
@ delays

? A rule adds a server above 70% and removes one below 55%. Three servers run at 50%. What follows?
% Calculation
+ It removes one, then adds it back :: Yes. 3 x 50 / 2 = 75, above the upper threshold, so it flaps.
- It removes one and the fleet then stays at two servers :: The two remaining are at 75%, which triggers an addition.
- Nothing, since 50% is between the thresholds :: 50 is below 55, so the removal rule applies.
- A server is added at once :: 50% is well below the 70% that adds one.
@ flapping

? Your longest request takes 40 seconds. The platform kills a server 30 seconds after asking it to stop. Which change prevents cut requests?
% Design
- Raise the balancer's drain limit to 10 minutes :: The platform still kills the process after 30 seconds.
+ Lengthen the grace period :: Yes. It must exceed the closing wait plus 40 seconds, so the last request can end.
- Lower the autoscaling target :: That changes how many servers run, not how they stop.
- Add sticky sessions :: They decide where requests go, not how long a server may finish.
@ draining

? Workers are scaled on backlog per worker. The queue is empty while 500 messages a second arrive and are handled at once. What may the policy do?
% Scenario
- Add workers, since traffic is high :: The policy sees only the backlog, which is zero.
+ Remove workers it needs :: Yes, and a backlog then grows. Backlog says nothing about arrivals, so count them too.
- Keep the fleet as it is, since it is correct :: An empty queue is below the target, which reads as too many workers.
- Stop the producers :: A scaling policy changes the workers only.
@ scaling from a queue

? Web servers scale from 5 to 40 and the database starts refusing connections. Each server has a pool of 25 and the database allows 200. Explain the cause and give two fixes.
% Design challenge
= 40 servers with 25 connections each ask for 1,000, far above 200. Even 9 servers would exceed it. Fixes: set the maximum number of servers from the database limit, shrink the pool per server, put a connection pooler in front of the database, or reduce database work with caching and better queries. Raising the database limit helps only as far as the database can really do that much work at once.
! Multiply servers by pool size.
@ limits elsewhere
```

## Summary

- A service is **stateless** when you can kill any server and lose only the requests in progress. State moves to **backing services**; it does not vanish.
- State hides in sessions, local files, caches, timers, in-memory locks and counters, and open connections.
- **Autoscaling** is a loop: measure, compute, act, wait. The signal must fall in proportion when servers are added.
- **Target tracking** asks for `ceil(current x value / target)` servers. The target must leave room for the growth that happens during the start-up delay.
- Count servers that are still starting. Scale out fast and in slowly, or the fleet **flaps** or overshoots.
- Scale-in needs **draining**, and limits that agree: request time, drain limit, grace period.
- More servers cannot pass a limit that sits elsewhere. Set the maximum from that limit.

All of this assumed that load spreads evenly. Often one popular product or one large customer sends most of the work to a single database partition, and adding servers changes nothing. The next chapter is about [hot partitions and hot keys](https://sanoy24.github.io/system-design-academy-site/hot-spots/index.md).

## Mastery checklist

```checklist
I can test whether a service is stateless and name the state hiding in it
I can choose between a shared session store and a signed token and say what each costs
I can explain why new servers may get no traffic and fix it
I can choose a scaling signal and say when it misleads
I can compute the number of servers from a target tracking policy
I can derive a utilization target from the start-up delay and growth rate
I can set drain and grace limits so that scale-in cuts no requests
I can find the downstream limit that should cap the maximum number of servers
```
