# Reverse Proxies and Load Balancers

> How load balancers choose a server, how each algorithm fails, and how health checks, draining and slow start behave in practice.

Source: https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> Health checks that react fast also remove healthy servers. Slow ones keep sending people to dead ones.

A shop has one web server, and on a busy day it is full. The team buys two more. Now there are three machines, each with its own address. Which one should a customer's browser talk to?

You could publish all three addresses and let each browser pick. Then a machine that dies keeps receiving its share of customers until every browser gives up on it. You cannot take one out for an upgrade without breaking the requests it is working on. And you cannot move work away from a slow machine, because nothing in the middle can see that it is slow.

The usual answer is to put one thing in front. Customers talk to it, and it talks to the servers. That sounds simple, but it raises hard questions. How does it choose? How does it know a server is dead, and how soon? What does the server now see in place of the customer? And what happens when the thing in front dies?

## What you will learn

By the end of this chapter you should be able to:

- Say what a reverse proxy does, and how it differs from a forward proxy.
- Compare balancing at layer 4 and at layer 7 in terms of connections and packets.
- Choose a balancing algorithm, and name the way each one fails.
- Design health checks, draining and slow start, and predict how long detection takes.
- Keep the client's address across a proxy without trusting a forged one.
- Keep the balancer itself from being a single point of failure.
- Read a `502`, `503` or `504` and know where to look.
- Build a working load balancer in the lab.

You need [HTTP](https://sanoy24.github.io/system-design-academy-site/http/index.md), [TLS](https://sanoy24.github.io/system-design-academy-site/tls/index.md), [scalability](https://sanoy24.github.io/system-design-academy-site/scalability/index.md) and [reliability basics](https://sanoy24.github.io/system-design-academy-site/reliability-basics/index.md).

## Start with a restaurant host

At a busy restaurant, guests do not wander in and pick a table. A host stands at the door. The host knows which waiters are working, seats each party with one of them, and stops seating guests with a waiter who is about to go home. That waiter finishes the tables they have.

A good host does more than rotate. One waiter may have a table of twelve, so counting tables is not the same as measuring work. A waiter who has collapsed in the kitchen has no guests waiting at the pass, and a careless host may think "that one is free" and send them everyone.

A host can look across the room. A load balancer cannot see inside a server: it knows only what it has sent and what has come back.

## Proxies: a middleman with a side

A **proxy** is a program that receives a request and makes another request on someone's behalf. Where it stands decides its name.

A **forward proxy** works for the **client**. A company may require that all web traffic from its offices goes through one, to filter or record it. The client is configured to use it, and the server sees the proxy's address.

A **reverse proxy** works for the **server**. It owns the public name and address. Clients believe they are talking to the site itself, and need no configuration. Behind it sit the real servers, called **backends** or **upstreams**.

```mermaid
flowchart TB
  C["Client"] -->|"connection 1"| P["Reverse proxy<br/>shop.example"]
  P -->|"connection 2"| A["Backend A"]
  P -->|"connection 3"| B["Backend B"]
```

1. The client looks up `shop.example` and gets the proxy's address.
2. It opens a connection to the proxy and sends a request.
3. The proxy opens its own connection to a backend, or reuses one, and sends the request on.
4. The response travels back the same way.

The important fact is in the picture: there are **two connections**, not one. Each has its own timeouts, its own protocol version, and possibly its own encryption. Most of the proxy's powers and most of its problems come from this split.

A **load balancer** is a proxy, or a network device, whose job includes choosing between several backends. In practice one program, such as nginx, HAProxy or Envoy, is both.

## What a reverse proxy does for the servers

### TLS in one place

Decrypting HTTPS needs the site's private key. [The TLS chapter](https://sanoy24.github.io/system-design-academy-site/tls/index.md) promised the choices, and there are three.

| Choice | What happens | What you gain and lose |
|---|---|---|
| **Terminate** | The proxy decrypts and sends plain HTTP inward | Certificates in one place, full routing. The inner hop is readable |
| **Re-encrypt** | The proxy decrypts, then opens a new TLS connection to the backend | Full routing and an encrypted inner hop. Certificates to manage inside, and more processor work |
| **Pass through** | The proxy forwards encrypted bytes without decrypting | Only the backend holds the key. The proxy cannot read paths or headers |

With pass through, the proxy can still choose by the server name, because the first TLS message usually carries it in the clear (SNI). With re-encryption, check that the proxy verifies the backend's certificate. Encryption without verification stops a listener, but not an impostor.

### Routing

A proxy that reads HTTP can send `/api/` to one group of backends, `/images/` to another, and `admin.example` to a third. This is also how releases are tried out: send 1% of requests to the new version and watch.

### Buffering against slow clients

A phone on a poor connection may need ten seconds to receive a page that the server built in 20 ms. If the server sends it directly, a worker or thread is tied up for those ten seconds. A proxy can take the whole response from the backend at once, free it, and then feed the phone at the phone's speed. It does the same in the other direction: it collects a slow upload before it bothers a backend. This is called **buffering**. nginx [buffers both requests and responses by default](https://nginx.org/en/docs/http/ngx_http_proxy_module.html).

Buffering is wrong for streams. A live feed sent with [server-sent events](https://sanoy24.github.io/system-design-academy-site/realtime/index.md), where the server keeps a response open and writes to it over time, would sit in the proxy's buffer. Such routes need buffering turned off.

### Compression and caching

A proxy can compress responses, so backends do not have to. It can also **cache** them: keep a copy and answer the next request itself. Caching has many ways to go wrong, such as showing one user's page to another, so it gets a whole part of this course, starting at [why caching works](https://sanoy24.github.io/system-design-academy-site/caching-basics/index.md).

A proxy is also one more hop to configure, monitor and fail. One small server may still want one, for TLS and buffering.

## Layer 4 and layer 7

[The networking chapter](https://sanoy24.github.io/system-design-academy-site/network-basics/index.md) numbered the layers: 4 is transport (TCP and UDP), 7 is the application (HTTP). A balancer is named after the highest layer it reads.

### Layer 4: balancing connections

A **layer 4 balancer** reads addresses and ports, and does not look inside. Its unit is the **flow**, identified by the [five-tuple](https://sanoy24.github.io/system-design-academy-site/network-basics/index.md): protocol, source address and port, destination address and port. It chooses a backend when the first packet of a connection (the TCP SYN) arrives, records the choice in a **connection table**, and sends every later packet of that flow the same way.

There are three common ways to move the packets.

- **Address rewriting (NAT).** The balancer changes the destination address to the chosen backend and forwards the packet. Replies come back through it, and it changes the source address back. The client sees one TCP connection, and so does the backend.
- **Proxying.** The balancer accepts the TCP connection itself, opens a second one, and copies bytes between them. This is simple, and the backend now sees the balancer's address.
- **Direct return.** The balancer forwards the request, and the backend answers the client directly.

Direct return deserves a picture, because web responses are usually far larger than requests.

```mermaid
flowchart TB
  C["Client"] -->|"1. small request"| B["Balancer"]
  B -->|"2. same packet, new<br/>destination MAC"| S["Backend<br/>also holds the public IP"]
  S -->|"3. large response"| C
```

1. The request arrives at the public address, which the balancer announces.
2. The balancer changes only the destination hardware (MAC) address, so the frame reaches the chosen backend on the same local network. The IP packet is unchanged.
3. The backend accepts it because it also has the public address configured, set up so that it does not answer ARP for it. It replies straight to the client.

The balancer never sees the responses, so it can handle much more traffic. In exchange it cannot inspect or change them, it cannot see from the replies whether the backend is well, and in this form the machines must share a local network. The [Linux Virtual Server description](http://www.linuxvirtualserver.org/VS-DRouting.html) walks through it. Other forms wrap the packet inside another one to cross networks.

### Layer 7: balancing requests

A **layer 7 balancer** is a full reverse proxy. It finishes the TCP and TLS handshakes, reads each HTTP request, and only then chooses. It can route on the path, host, method or a cookie, add and remove headers, retry a failed request, and report status codes and latency for each backend.

| | Layer 4 | Layer 7 |
|---|---|---|
| Chooses | Once per connection | Once per request |
| Can see | Addresses, ports, bytes | Methods, paths, headers, status codes |
| Works for | Any TCP or UDP protocol | The protocols it understands |
| Cost per byte | Low | Higher: parsing and usually TLS |

### Why HTTP/2 needs balancing per request

[The HTTP chapter](https://sanoy24.github.io/system-design-academy-site/http/index.md) warned about this. An HTTP/2 client opens one connection and sends many requests over it at the same time. So does [gRPC](https://sanoy24.github.io/system-design-academy-site/rpc-graphql/index.md), a way of calling functions on another machine that runs on HTTP/2. A layer 4 balancer chooses once, when the connection opens. Every request on it goes to the same backend for as long as it lives.

Take a busy service that calls another over 2 such connections, with 4 backends. At least 2 backends receive nothing, however much traffic there is. Adding backends changes nothing until new connections are made.

A layer 7 balancer ends the client's connection and chooses a backend for **each request** on it. The other cures are to have clients open several connections and close them after a while, or to let the client balance by itself from a list of backends. The same problem affects any long-lived connection, including [WebSocket](https://sanoy24.github.io/system-design-academy-site/realtime/index.md), which stays on one backend by nature.

## How the balancer chooses

### Round robin

Take the backends in turn: A, B, C, A, B, C. **Weighted round robin** gives a bigger machine more turns. It needs no information about the backends, which is its strength and its weakness. If requests differ a lot in cost, or one server is slow, it keeps handing that server its share while work piles up there.

### Least connections

Send the request to the backend with the fewest requests in progress. A slow backend holds its requests longer, so its count stays high and it receives less. No one had to tell the balancer it was slow.

Its trap is the opposite case. A broken server may fail instantly, for example with a missing setting that turns every request into a `500`. It finishes its requests faster than anyone, so its count is always the lowest, and it attracts **more** traffic than the healthy servers. Google's SRE book calls this [sinkholing](https://sre.google/sre-book/load-balancing-datacenter/) and suggests counting recent errors as if they were requests still in progress. Amazon's engineers describe the same [black hole](https://builder.aws.com/content/3Ev53O39izHCtWLzp4XU6t8PC1O/implementing-health-checks).

### Two random choices, and stale information

Looking for the smallest count assumes the counts are correct now. Often they are not. With 20 balancers, each sees only its own requests, and a backend that reports its load does so from time to time. With old information, "send to the least loaded" goes badly: every decision made before the next report picks the **same** server. It is flooded, then avoided while another is flooded. This is **herd behaviour**.

The **power of two choices** is the fix that is used widely: pick two backends at random and take the less loaded of the two. The randomness means that not everyone picks the same one, and the comparison keeps the worst servers from being chosen often. Michael Mitzenmacher's study [How useful is old information?](https://www.eecs.harvard.edu/~michaelm/abstracts/tpds2000.html) found that going to the apparently least loaded server can significantly hurt performance, while a choice between two works well. Envoy's least request policy [samples two by default](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/upstream/load_balancing/load_balancers) when weights are equal, and nginx offers [`random two`](https://nginx.org/en/docs/http/ngx_http_upstream_module.html).

### Hashing

Sometimes the same input should always reach the same backend, for example so that each backend's cache holds its own users. A **hash function** turns a key, such as the client's address or a user number, into a large number that looks random but is always the same for the same key. With `n` backends, send the request to backend number `hash(key) mod n` (the remainder after dividing by `n`).

Two things go wrong. Keys are not equally busy: one large company behind one address can swamp one backend. And when `n` changes, most keys move. Going from 10 backends to 11 with this formula moves about 91% of keys, so most caches become useless at the same moment. **Consistent hashing** moves only about the share that has to move. It is taught in Part 3, in [consistent hashing](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md).

### Which to use

| Your situation | Start with |
|---|---|
| Short requests of similar cost, equal servers | Round robin |
| Costs vary, or servers differ, with one or a few balancers | Least connections |
| Many balancers, or load figures that arrive late | Two random choices |
| The same key should reach the same server | Hashing, ideally consistent |

These are starting points. Whatever you choose, watch the share of requests and the error rate **of each server**, not only the average over all of them. Every failure described above shows up there first, and an average hides it.

## Watch it work

The simulation has a balancer and up to four servers. A healthy server needs 550 ms for a request and a slow one 3 seconds. A batch sends 24 requests, 100 ms apart. These times are examples, and the movement is not to scale. Each server card shows what the balancer **believes** beside what is **true**.

Try these in order, and predict each result first. **Reset** puts the servers right and keeps your two settings, so press it between experiments.

1. With **Round robin**, press **Send 24**. Each server gets 8.
2. Reset. Make Server 2 **Slow** and send 24. Each still gets 8, and Server 2 has 8 in flight at once while the others have 2.
3. Reset, choose **Least connections**, make Server 2 Slow and send 24. The servers get 11, 3 and 10, and none has more than 3 in flight. Reset, choose **Two random** and do the same: Server 2 gets 4.
4. Reset. **Break** Server 2, so it fails at once, and send 24 with each algorithm, resetting in between. Round robin loses 8 requests. Least connections loses **16**.
5. Reset, keep Least connections, choose the **Deep** health check, Break Server 2, press **Wait 1 s** twice, and send 24. Server 2 is out, and nothing fails.
6. Choose **Shallow** again and **Round robin**, then Reset. **Stop** Server 2 and send 24. 7 requests fail before two health checks have failed. Send 24 more: none fails.
7. Start Server 2 and press Wait 1 s twice. It returns after its second passing check.
8. Reset, send 24, and while they are under way press **Drain** on Server 3. Nothing fails. Then Reset, send 24 and press **Remove one** instead: the requests on that server are cut off.
9. Reset and choose **Client hash**. Note which clients each server has. Press **Add server** and Wait 1 s twice. 5 of the 8 clients have moved.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/*

In step 4, the clever algorithm did worse than the simple one, because it took speed as a sign of health. In step 6, requests failed between the death and its discovery. No algorithm removes that gap. Shorter checks and retries shrink it.

## Knowing which servers are alive

### Active checks

An **active health check** is a request the balancer sends on its own, for example `GET /health` every 5 seconds. A **threshold** stops one lost packet from removing a server: it takes, say, 3 failures in a row to remove it and 2 passes in a row to return it. A server that keeps crossing the line, in and out, is **flapping**, and higher thresholds calm it.

The settings set the speed of detection. With checks every 5 s, 3 failures needed and a 2 s timeout, a server that goes silent is removed between 12 and 17 s later. Checking more often detects sooner, and costs more test requests, multiplied by the number of balancers and backends.

### Passive checks

A **passive health check** watches real requests. If several fail, the backend is set aside for a while. It reacts at the speed of traffic and sees failures that a test request misses, but real users pay for the discovery. In open source nginx this is the built-in kind: by default [one failed attempt](https://nginx.org/en/docs/http/ngx_http_upstream_module.html) sets a server aside for 10 seconds, and the periodic active checks are part of the commercial product. Many systems use both.

### Shallow and deep checks

A **shallow check** asks only "is the process answering?". A **deep check** makes the server use what it depends on, such as querying its database.

The simulation showed the shallow check's weakness: a broken server passed it. The deep check has a worse one. Suppose every server checks the shared database, and the database is slow for 20 seconds. Every server fails at once, and the balancer removes **all of them**, including for pages that never touch the database. A small problem has become a total outage. Amazon's article warns that dependency checks can cause [cascading failure](https://builder.aws.com/content/3Ev53O39izHCtWLzp4XU6t8PC1O/implementing-health-checks).

A reasonable middle: check things that are broken **for this server only**, such as a full disk or missing configuration. Report shared dependencies to your monitoring, not to the balancer.

### Fail open

What should the balancer do when every backend fails its checks? Answering `503` to everyone is **failing closed**. Ignoring the checks and sending to all of them is **failing open**. If the checks are wrong, or all servers share one problem that only affects some requests, failing open keeps much of the site working. AWS load balancers [fail open](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-target-group-attributes.html) when there are not enough healthy targets. Envoy starts ignoring health when the healthy share of hosts falls under its [panic threshold, 50% by default](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/upstream/load_balancing/panic_threshold).

## Taking servers out and putting them in

### Draining

To stop a server for an upgrade, first tell the balancer to send it nothing new, and wait for what it has to finish. This is **draining**. Set a limit, or one long download keeps you waiting for ever. AWS calls the limit the deregistration delay, [300 seconds by default](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-target-group-attributes.html).

The server can also take part. On a shutdown signal it starts failing its health check while it keeps serving, waits until the balancer has noticed, finishes its requests and exits. If it exits first, the balancer finds out from failed requests. Long-lived connections never finish by themselves, so the server must close them and let clients reconnect elsewhere.

### Slow start

A server that has just started has empty caches and no open database connections. Under least connections it also has a count of zero, so everything goes to it at once, and it may fall over. **Slow start** raises its share gradually. AWS offers it [as a linear ramp](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-target-group-attributes.html), and documents that it cannot be combined with its least outstanding requests algorithm, so check what your balancer supports.

## Sticky sessions

With **sticky sessions** (also called session affinity) the balancer sends a given user to the same backend every time, usually by setting a [cookie](https://sanoy24.github.io/system-design-academy-site/http/index.md) that names the backend, or by hashing the client's address. You met the idea in [the first chapter](https://sanoy24.github.io/system-design-academy-site/what-is-system-design/index.md).

It lets a server keep a user's session in memory, and it costs you in four places.

- Load becomes uneven, since some users do far more than others.
- A new server gets only new users, so scaling out helps slowly.
- Draining takes as long as the longest session.
- When a server dies, its users lose whatever only it knew.

Hashing by address has another problem: a whole office can share one address. Prefer servers that keep no session, with the data in a shared store. Keep stickiness for cases that earn it, such as a warm cache, and make sure a moved user is only slower, not broken.

## Who is the client now?

With two connections, the backend sees the proxy's address as the source. Logs, rate limits and fraud checks then see one very busy "user". [The networking chapter](https://sanoy24.github.io/system-design-academy-site/network-basics/index.md) promised the fix, and there are three.

**`X-Forwarded-For`** is a header that each proxy appends to. It is not in an HTTP standard, but it is everywhere.

```http
X-Forwarded-For: 203.0.113.9, 10.0.0.7
```

Here `203.0.113.9` was added by the first proxy and `10.0.0.7` by the second, each recording who connected to it. But a client can send this header itself, with anything in it, and a proxy that appends will keep the invented part on the left. So the **leftmost value is the least trustworthy**. Count from the right: with exactly one proxy of your own in front, the last value is the address your proxy saw. With more, skip your known proxies from the right. And if the backend can be reached without going through your proxy, [no part of the header can be trusted](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/X-Forwarded-For). Block that path, or have the outermost proxy overwrite the header instead of appending.

**`Forwarded`** is the standard form, [RFC 7239](https://www.rfc-editor.org/rfc/rfc7239.html), for example `Forwarded: for=203.0.113.9;proto=https`. It can also carry the original host. It can be forged in the same way, and the RFC says so.

**The PROXY protocol** works below HTTP, so a layer 4 balancer can use it, even with TLS passing through. The proxy writes a short line at the start of the connection, before any other byte:

```text
PROXY TCP4 203.0.113.9 10.0.0.5 56324 443
```

The receiver must be configured to expect it, and [must not guess](https://www.haproxy.org/download/1.8/doc/proxy-protocol.txt) whether it is there, or a direct client could write its own. Accept it only from your proxies. There is also a binary version 2, which [AWS Network Load Balancers use](https://docs.aws.amazon.com/elasticloadbalancing/latest/network/edit-target-group-attributes.html). Some layer 4 setups need none of this because they keep the client's address on the packet.

Forwarding headers correctly has one more rule. Some headers describe a single connection, such as `Connection`, `Keep-Alive` and `Upgrade`. A proxy must not copy them to the other side; [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html#section-7.6.1) calls for removing `Connection` and every header it names.

## When the balancer is the single point of failure

You added a balancer so that one dead server does not matter. Now one dead balancer takes everything with it. You need at least two, and a way for traffic to find the living one.

**A pair with a shared address.** Two balancers share a **virtual IP address**. One is active and answers for it. The other listens for its regular announcements and takes the address over when they stop. **VRRP** is the standard protocol for this ([RFC 9568](https://www.rfc-editor.org/rfc/rfc9568.html), designed for routers; announcements default to every second). It works within one local network. Connections open on the dead machine break unless the pair also copies its connection table.

**DNS with several addresses.** Publish one address per balancer. It is easy and works across sites, but clients cache answers, so moving away from a dead one is slow. See [DNS failover](https://sanoy24.github.io/system-design-academy-site/dns/index.md).

**Anycast and ECMP.** Several balancers announce the **same** address to the network. With **anycast**, routing takes each client to one of the places announcing it ([RFC 4786](https://datatracker.ietf.org/doc/html/rfc4786)). Inside a data center, a router with several equal paths uses **ECMP** (equal-cost multi-path): it hashes each flow's addresses and ports to pick one of the balancers, so all of them work at once.

```mermaid
flowchart TB
  R["Router<br/>hashes each flow"] --> L1["Layer 4<br/>balancer 1"]
  R --> L2["Layer 4<br/>balancer 2"]
  L1 --> P["Layer 7 proxies"]
  L2 --> P
  P --> S["Application servers"]
```

1. All layer 4 balancers announce the public address. The router splits flows between them.
2. When one dies, it stops being announced and the router uses the others.
3. The catch: the router may now send a flow to a balancer that never saw it.
4. So every balancer chooses by consistent hashing of the flow, and arrives at the same proxy without sharing a table.

Google's [Maglev](https://research.google/pubs/maglev-a-fast-and-reliable-software-network-load-balancer/) is built this way: ECMP from the routers, consistent hashing and connection tracking in the balancers.

With a cloud load balancer this is done for you. Ask what happens to open connections when one of its machines is replaced.

## Timeouts, retries and error codes

### Timeouts

A proxy has two sets of timeouts, one for each side. Toward backends, set a short **connect** timeout and a **response** timeout that fits your slowest honest request. nginx's [defaults are 60 seconds](https://nginx.org/en/docs/http/ngx_http_proxy_module.html), and its read timeout is between two reads, not a total: far more than most APIs want.

Idle connections have a rule you saw in [the pool chapter](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md): the side that reuses a connection should give up first. If a backend closes an idle connection after 5 s and the balancer keeps it for 60, the balancer will one day send a request into a closing connection, and the user gets a `502`.

### Retries

The balancer is well placed to retry, since it can try a **different** server. The rules from [the retry section](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md) still hold. If the connection could not be made, nothing was sent, and any request may go elsewhere. If it was sent and the connection broke, only repeat idempotent requests. nginx, by default, [does not pass a sent `POST` to the next server](https://nginx.org/en/docs/http/ngx_http_proxy_module.html). Limit attempts, and do not let the client, the proxy and the service all retry.

### 502, 503 and 504

| Status | The proxy is saying | Look at |
|---|---|---|
| `502 Bad Gateway` | I got an invalid response from the server behind me | Crashes, resets, mismatched idle timeouts or protocols |
| `503 Service Unavailable` | I cannot handle this now | No healthy backends, overload, maintenance |
| `504 Gateway Timeout` | The server behind me did not answer in time | Slow code or database, a blocked network path |

[RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.6.3) defines them in these terms, and products differ in the details. AWS lists its [exact causes](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-troubleshooting.html). First find out **who** produced the status: your proxy's log or your application's. If the application logged nothing, the proxy made it up. And a `504` does not mean the work was not done.

## A first look at API gateways

When many services sit behind one entrance, teams want more from that entrance: check who is calling, limit how often, route `/orders` and `/users` to different services, sometimes change the shape of requests or join several answers. A layer 7 proxy with these duties is called an **API gateway**.

Everything passes through it, so keep business rules out of it. A load balancer chooses among copies of one service. A gateway also decides what a caller may do and which service serves it. Part 7 teaches [API gateways](https://sanoy24.github.io/system-design-academy-site/api-gateways/index.md) in full.

## Build it: compare the algorithms

This program is a simulation, separate from the lab. There are 10 servers, one of them five times slower. 600 requests arrive each second, at random moments. Each server handles one request at a time, and others wait in line. Every algorithm gets exactly the same traffic. Save as `compare.py`:

```python
import random
from collections import deque

SERVERS = 10
RATE = 600                  # requests arriving per second
REQUESTS = 60_000
SERVICE = [0.050] + [0.010] * 9     # server 0 is five times slower

def simulate(choose, refresh=0.0):
    rng = random.Random(1)          # the same traffic for every run
    pick = random.Random(2)         # the algorithm's own dice
    queues = [deque() for _ in range(SERVERS)]   # finish times
    seen = [0] * SERVERS            # what the balancer believes
    now, next_look, waits, to_slow = 0.0, 0.0, [], 0
    for number in range(REQUESTS):
        now += rng.expovariate(RATE)
        work = rng.expovariate(1.0)     # 1.0 is an average job
        for q in queues:                # forget finished requests
            while q and q[0] <= now:
                q.popleft()
        if not refresh:
            seen = [len(q) for q in queues]     # always current
        elif now >= next_look:
            seen = [len(q) for q in queues]     # a periodic report
            next_look = now + refresh
        i = choose(number, seen, pick)
        start = queues[i][-1] if queues[i] else now
        finish = start + work * SERVICE[i]      # one at a time
        queues[i].append(finish)
        waits.append(finish - now)
        to_slow += i == 0
    waits.sort()
    p50 = waits[len(waits) // 2] * 1000
    p99 = waits[len(waits) * 99 // 100] * 1000
    return to_slow / REQUESTS, p50, p99

def rand(number, seen, pick):
    return pick.randrange(SERVERS)

def round_robin(number, seen, pick):
    return number % SERVERS

def least(number, seen, pick):
    best = min(seen)
    return pick.choice([i for i, n in enumerate(seen) if n == best])

def two_choices(number, seen, pick):
    a, b = pick.sample(range(SERVERS), 2)
    return a if seen[a] <= seen[b] else b

def show(title, refresh):
    print(title)
    print("  algorithm     to slow   p50 ms   p99 ms")
    for f in (rand, round_robin, least, two_choices):
        share, p50, p99 = simulate(f, refresh)
        name = f.__name__
        print(f"  {name:<13}{share:>8.1%}{p50:>9.0f}{p99:>9.0f}")

show("Counts always current", 0.0)
show("Counts updated every 200 ms", 0.2)
```

`rng.expovariate` gives random gaps and job sizes with many small values and a few large ones. The random numbers have fixed seeds, so you should see these numbers:

```text
Counts always current
  algorithm     to slow   p50 ms   p99 ms
  rand            10.0%       20   180456
  round_robin     10.0%       13   180368
  least            3.1%        8       76
  two_choices      3.4%       12      145
Counts updated every 200 ms
  algorithm     to slow   p50 ms   p99 ms
  rand            10.0%       20   180456
  round_robin     10.0%       13   180368
  least            3.2%       55     1076
  two_choices      3.3%       25      430
```

Read `p50` as the wait of a typical request and `p99` as the wait that 1 request in 100 exceeds ([percentiles](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md)).

- **Random and round robin** send the slow server 60 requests a second. It can finish 20. Its line grows for the whole run, and the 99th percentile reaches **three minutes**. The median looks fine, which is why an average would hide this. A longer run would give a bigger number.
- **Least connections** with current counts gives the slow server about 3% and keeps the slowest 1% under 80 ms.
- **With counts 200 ms old**, least connections gets about 14 times worse at p99, because of the herd. Two choices gets worse too, but stays well ahead.

The model is small: one balancer, one job at a time per server, and no failures. Trust the shape of the result, not the exact figures.

## Now build a real one

You have read enough to write a load balancer yourself. The lab starts from a program that forwards everything to one server. In six steps you add correct headers, round robin, health checks, least connections, safe retries and draining, with tests for each.

*Lab for this chapter: https://sanoy24.github.io/system-design-academy-site/lab/load-balancer/index.md*

## Worked example: a shop's front door

A shop expects 3,000 requests a second at its peak. Load tests show that one application server handles 400 a second while staying fast enough. These are example numbers.

**How many servers?** 3,000 ÷ 400 = 7.5, so 8 carry the peak. Add one that may be drained for a release and one that may fail: **10**. With 8 working, each gets 375 a second, still under 400.

**How long does a dead server hurt?** Checks every 5 s, 3 failures to remove, 2 s timeout. A server that goes silent is removed after 12 to 17 s. With 10 servers its share is 300 requests a second, so in the worst case 300 × 17 = **5,100** requests are sent to a machine that will never answer.

**What saves them?** A 1 s connect timeout and a retry on another server. A silent machine accepts no new connection, so those requests were never sent and are safe to repeat, `POST` included. They succeed about 1 s late. (A **hung program** on a living machine is worse: the operating system still accepts the connection, so the request is sent and only the response timeout ends the wait. Then only idempotent requests may be repeated.) Passive checks would cut the window to a few seconds.

**What is not saved?** Requests already on the dead server. At 40 ms each there are about 300 × 0.04 = 12 of them. Their outcome is unknown. A repeated `GET` is harmless. A payment needs an [idempotency key](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md).

**And the balancer?** Two of them, each able to carry all 3,000 alone.

## Trade-offs

| Decision | One way | The other way |
|---|---|---|
| Layer | 4: cheap, any protocol, keeps TLS end to end | 7: per request, routing, retries, better metrics |
| Health checks | Frequent and strict: fast removal, more false alarms | Slow and lenient: stable, more failed requests |
| Stickiness | On: warm caches, sessions in memory | Off: even load, easy draining |
| All unhealthy | Fail open: survives a wrong check | Fail closed: never sends to a known bad server |

Sometimes the right answer is no balancer of your own. One server with a fast restart may meet your [availability target](https://sanoy24.github.io/system-design-academy-site/reliability-basics/index.md), and a managed balancer saves you the pair and the failover tests. Balancing inside the client avoids the extra hop, but every client then needs the server list and the logic, as [service communication](https://sanoy24.github.io/system-design-academy-site/service-communication/index.md) discusses.

## In real systems

**Google** describes [Maglev](https://research.google/pubs/maglev-a-fast-and-reliable-software-network-load-balancer/), a layer 4 balancer in software on ordinary Linux machines, in production since 2008. You add capacity by adding machines.

**AWS Application Load Balancers** use [round robin by default](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-target-group-attributes.html), and also offer least outstanding requests and weighted random.

## Common mistakes

**One health check that tests everything.** A shared dependency fails and the balancer empties the pool.

**A health check that tests nothing.** It returns `200` from a fixed string while every real request fails.

**Trusting the first value of `X-Forwarded-For`.** Anyone can write it, and then dodge your rate limit.

**Layer 4 balancing for gRPC.** A few connections carry all the traffic to a few servers.

**Stopping a server without draining it.** Every release then causes a small burst of errors.

## Exercises

### 1. Read the header

Your proxy at `10.0.0.2` is the only proxy, and it appends to `X-Forwarded-For`. A backend receives `X-Forwarded-For: 127.0.0.1, 198.51.100.23`. What is the client's address? What was the client trying to do?

<details><summary>Solution</summary>

The address your proxy saw is the last one, **`198.51.100.23`**. The client sent `127.0.0.1` itself, hoping the application would take the first value and treat the request as coming from the machine itself, which some programs trust. This holds only if nobody can reach the backend without going through the proxy.

</details>

### 2. Weights

In `compare.py`, the slow server should get one turn for every five that each fast server gets. Write `weighted`, predict its p99, and run it with current counts.

<details><summary>Solution</summary>

```python
TURNS = [*range(1, 10)] * 5 + [0]    # 45 fast turns, 1 slow turn

def weighted(number, seen, pick):
    return TURNS[number % len(TURNS)]
```

Add `weighted` to the tuple in `show`. The slow server gets 2.2% of requests, the p50 is 13 ms and the p99 is **98 ms**: close to least connections, with no knowledge of load. The catch is that you chose the weights by knowing which server is slow. When a different one becomes slow, the weights are wrong.

</details>

### 3. Older news

Change `0.2` in the last line to `1.0`. Predict which of `least` and `two_choices` suffers more.

<details><summary>Solution</summary>

With counts updated every second, `least` reaches a p99 of about **13,800 ms** and `two_choices` about **1,600 ms**. For a whole second every request goes to whichever servers looked empty at the last report. Sampling two keeps the choices spread out. The older the information, the less weight a decision should put on it.

</details>

## Check your understanding

```quiz
? A service calls another with gRPC through a layer 4 balancer. One of five backends does almost all the work. What is the cause?
% Debugging
- The health checks of the other four are failing :: Possible in general, but then the balancer would report them unhealthy. The protocol explains this pattern.
- Round robin in the balancer is only able to make use of one or two backends when there are several of them :: It works for any number. The question is how often it gets to choose.
+ Few long-lived connections carry all requests, and the choice is made only when a connection opens :: Yes. Balance per request with a layer 7 proxy or in the client.
- The other backends are slower, so least connections avoids them :: Nothing says they are slow, and a layer 4 count is of connections, not of the requests inside them.
! How many times does a layer 4 balancer choose during the life of a connection?
@ layer 4 and 7

? One backend answers every request with an error in 2 ms. The others take 300 ms. Which algorithm is likely to send the broken one the most traffic?
- Round robin :: It gives each backend an equal share, broken or not.
+ Least connections :: Right. The broken server is always the least busy, because it finishes at once.
- Hash of the user number :: Its share depends on which users hash to it, not on how fast it answers.
- Random choice :: It gives each backend an equal share on average.
! Which one reads speed as a sign that a server is free?
@ algorithms

? Twenty balancers each receive server load reports once a second. They all send each request to the least loaded server. What happens?
% Architecture analysis
- Load evens out, because each of the twenty balancers is now making the best possible choice for every request :: The choice is best only for information that is current.
- Only one balancer is used, because they all agree :: Balancers receive the traffic. It is the servers that they agree on.
+ They flood the same server until the next report, then another one :: Yes. This is herd behaviour, and picking the better of two random servers avoids it.
- Nothing changes compared with round robin :: Round robin spreads requests evenly. This rule concentrates them.
@ algorithms

? A health check on every web server queries the shared database. The database stalls for 30 seconds. What is the main risk?
% Scenario
- Health checks overload the balancer :: A few small requests are not much work for a balancer.
- Users see old data :: Nothing here serves stored copies. The risk is about which servers receive traffic.
- The balancer retries every POST :: Health checks do not cause requests from users to be repeated.
+ All servers fail at once and are removed, so even pages without the database stop :: Right. A shared dependency in the check turns a partial fault into a total one.
@ health checks

? Checks run every 10 s, 3 failures in a row remove a server, and each check times out after 2 s. A server goes silent just after passing a check. About how long until it is removed?
- 2 seconds :: That is one check's timeout, and three checks must fail first.
- 10 seconds :: That is the time to the first failing check only.
+ 32 seconds :: Yes. Checks fail at 10, 20 and 30 s, and the third is declared failed 2 s later.
- 60 seconds :: That would take six intervals. Three are needed.
! When does the third check start, and when does it give up?
@ health checks

? A backend sees `X-Forwarded-For: 10.1.1.1, 192.0.2.44` behind exactly one trusted proxy that appends. Which address should a rate limiter use?
- `10.1.1.1`, because the first value in the list is by definition the original client that started the request :: The client can write the first value itself, so a limit on it is easy to avoid.
+ `192.0.2.44`, because your own proxy added it :: Right. Count from the right, past only the proxies you trust.
- Both, counted as two clients :: One request came from one connection. The extra value is only a claim.
- The connection's source address :: That is the proxy's own address, the same for every user.
@ client address

? A load balancer logs `502` for some requests, at random, mostly after quiet periods. The application logs no error. What is a likely cause?
% Debugging
+ The backend closes idle connections sooner than the balancer stops reusing them :: Yes. A request sometimes lands on a closing connection. Make the balancer give up first.
- The application's database query has become so slow that the balancer gives up waiting for the answer :: That would show as a `504`, and the application would log the request.
- All backends are marked unhealthy :: That would affect every request, usually as a `503`, not random ones after quiet.
- The client's certificate has expired :: The TLS handshake would fail before any status code was sent.
! What is different about the first request after a quiet period?
@ error codes

? A site keeps each user's basket in server memory with sticky sessions. Name two things that go wrong, and propose a better design.
% Design challenge
! What happens during a release, and what happens after a crash?
= A crash loses the baskets of every user on that server. A release must wait for sessions to end or lose them. Load can also be uneven, and new servers only receive new users.

Better: keep the basket in a shared store (a database or an in-memory store) and keep the servers stateless, so any server can handle any request. Stickiness can then be dropped, or kept only to warm caches, where a moved user is slower but loses nothing.
@ sticky sessions
```

## Summary

- A **reverse proxy** stands in for the servers and splits one path into two connections. That lets it handle TLS, routing, slow clients, compression and caching.
- **Layer 4** chooses once per connection and sees addresses and bytes. **Layer 7** chooses per request and sees HTTP, which HTTP/2 traffic needs.
- **Round robin** ignores load. **Least connections** follows it, but can be fooled by a server that fails fast. **Two random choices** copes with old information. **Hashing** keeps a key on one server, at the price of uneven load and moves.
- **Health checks** trade speed of detection against false alarms. Deep checks can remove every server at once. **Failing open** is the safety net.
- **Drain** before stopping, and ramp up after starting.
- The client's address travels in `X-Forwarded-For`, `Forwarded` or the PROXY protocol, and is only as good as the proxy that wrote it.
- The balancer needs redundancy too: a shared address, DNS, or anycast with ECMP.
- `502` is a bad reply from behind, `503` is nobody able, `504` is too slow.

This ends Part 2. You can now get a request from a browser, across networks, through TLS and a balancer, to one of many servers. And nearly every one of those servers then asks the same thing of the same place: the database, where the state lives. Part 3 starts there, with [relational databases and SQL](https://sanoy24.github.io/system-design-academy-site/relational-sql/index.md).

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can draw both connections of a reverse proxy and say what each timeout covers
I can choose between layer 4 and layer 7 and explain the HTTP/2 case
I can name how round robin, least connections and hashing each fail
I can explain why two random choices beats picking the smallest count when counts are old
I can work out how long a dead server receives traffic, and which requests retries save
I can say why a deep health check can cause an outage
I can find the real client address in a forwarding header and say when not to trust it
I can describe two ways to remove the balancer as a single point of failure
I finished the lab and all its tests pass
```
