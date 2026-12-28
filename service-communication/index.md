# Service Discovery and Communication

> How registries, heartbeats and leases track live instances, client-side and server-side discovery, Kubernetes Services, and what mutual TLS gives you.

Source: https://sanoy24.github.io/system-design-academy-site/service-communication/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> The list of live servers is always a little out of date. Every caller must cope with an address that no longer answers.

The shop now runs its catalogue as a separate service, in three copies. Orders calls it for names and prices. It worked on Monday. On Tuesday one machine was replaced, the new copy came up at a different address, and for several minutes one order in three failed.

In one program there was nothing to find: calling the catalogue meant calling a function. Now the callee has several addresses, they change without warning, and any of them may be dead while still looking alive. This chapter is about how one service finds another, talks to it safely, and keeps working when the list it holds is wrong.

## What you will learn

By the end of this chapter you should be able to:

- Explain how a registry, heartbeats and leases keep a list of live instances, and why the list is always a little wrong.
- Choose between client-side and server-side discovery, and DNS.
- Set deadlines and retries so that several hops do not multiply each other.
- Read how Kubernetes Services and EndpointSlices do this job.
- Say what mutual TLS gives a service, and what it does not.
- Decide whether a service mesh is worth running.

It builds on [microservices](https://sanoy24.github.io/system-design-academy-site/microservices/index.md), [RPC](https://sanoy24.github.io/system-design-academy-site/rpc-graphql/index.md), [load balancers](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md) and [leases](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md#from-a-lock-to-a-lease).

## Reaching a colleague who keeps moving desks

In a small office you know where everyone sits. In a large company where people change desks every day, you need a directory. Each person signs in when they arrive and signs out when they leave. Some go home ill without signing out, so the directory also expects a sign of life: anyone silent for an hour is struck off.

You do not look in the directory before every word. You note the desk number and use it for a while. So your note can be out of date, and you walk to an empty desk.

The comparison is weak in one way. At an empty desk you see at once that nobody is there. A program often cannot tell an empty desk from a slow colleague, and waits until its timeout.

## Where is the other service?

An **instance** is one running copy of a service. **Service discovery** is how a caller learns the addresses of the instances it can use. There are three broad answers.

| Approach | How the caller learns | Good when |
|---|---|---|
| Fixed configuration | Addresses written in a file | Few machines that rarely change |
| DNS | Looks up a name | Changes are slow enough for caching |
| Service registry | Asks, or subscribes to, a live list | Instances come and go often |

Fixed configuration is not wrong. Two instances behind one stable load balancer address, changed twice a year, need nothing cleverer.

### The registry, and who writes into it

A **service registry** is a database of which instances of which service exist now, and where. Somebody has to keep it true.

- **Self-registration.** The instance adds itself when it starts, and removes itself when it stops. Netflix's Eureka works this way: a client [sends a heartbeat every 30 seconds and is removed after 90 seconds of silence](https://github.com/Netflix/eureka/wiki/Understanding-eureka-client-server-communication). It is simple, but every service, in every language, needs the registration code.
- **Platform registration.** Whatever starts the instances also records them. Kubernetes does this, as shown later. The service contains no discovery code, and you depend on the platform knowing whether it is healthy.

A clean shutdown can remove its own entry. A crash, a pulled cable or a frozen process cannot. So the registry needs proof of life. A **heartbeat** is a small message sent at regular intervals. A **lease** is an entry that expires unless a heartbeat renews it. This is the same tool as in [coordination and locks](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md): a list of keys held by leases is a list of living workers, wrong for up to one lease time.

```mermaid
flowchart TB
  I["Catalogue instance"] -->|"1. register, then heartbeat"| R[("Registry")]
  O["Orders"] -->|"2. ask for the list"| R
  O -->|"3. call one address"| I
```

1. The instance registers, then renews its lease every few seconds. If it stops renewing, the entry disappears.
2. Orders fetches the list and keeps a copy. It refreshes on a timer, or the registry pushes changes to it.
3. Orders calls an instance from its copy. The registry is not on the path of the call.

Step 3 matters. Because the registry is not asked per call, it is not a bottleneck per call, and calls can continue for a while without it.

### Alive is not the same as able to serve

A heartbeat proves that a process runs and can reach the registry. It does not prove that the process can do its work. A catalogue instance that lost its database connection can send perfect heartbeats and fail every request.

So there are two different questions. **Is it alive?** If not, restart it. **Is it ready?** If not, send it no traffic, and leave it running. Kubernetes keeps them apart: a [readiness probe determines when a container is ready to accept traffic](https://kubernetes.io/docs/concepts/workloads/pods/probes/), while a liveness probe decides when to restart it.

Be careful with a readiness check that tests a shared dependency. If the one database fails, every instance reports "not ready" at once and the list empties. [Shallow and deep checks](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md#shallow-and-deep-checks) covers that trade.

## Who chooses the instance?

```mermaid
flowchart LR
  subgraph cs["Client-side"]
    O1["Orders + list"] --> C1["Catalogue"]
  end
  subgraph ss["Server-side"]
    O2["Orders"] --> P["Proxy + list"] --> C2["Catalogue"]
  end
```

1. With **client-side discovery**, the caller holds the list and picks an instance itself, for example in turn (round robin).
2. With **server-side discovery**, the caller sends to one stable address. A proxy or load balancer there holds the list and picks.

| | Client-side | Server-side |
|---|---|---|
| Network hops | One | Two |
| Logic lives in | Every caller, per language | One proxy |
| If the chooser fails | Only that caller | All callers of that address |
| Balances each request | Yes, if the library does | Only if it reads requests (layer 7) |

gRPC's maintainers list the same trade: client-side balancing [removes the extra hop but puts a per-language burden on every client](https://grpc.io/blog/grpc-load-balancing/). Server-side discovery moves that burden into a proxy that must itself be redundant.

### The connection that never looks at the list

Many clients and balancers choose an instance only when a **connection** is opened, not for each request and not when the list changes. A caller of that kind that keeps one connection open keeps talking to the same instance, however many new ones appear.

This bites hardest with HTTP/2 and [gRPC](https://sanoy24.github.io/system-design-academy-site/rpc-graphql/index.md#one-connection-one-server), which send many requests over one long-lived connection. A balancer that only sees connections (layer 4) then [has nothing left to balance once the connection is open](https://kubernetes.io/blog/2018/11/07/grpc-load-balancing-on-kubernetes-without-tears/). The cures are to balance each request (in the client or a layer 7 proxy), or to retire connections after a while. gRPC servers have a [`MAX_CONNECTION_AGE` setting](https://github.com/grpc/proposal/blob/master/A9-server-side-conn-mgt.md) that asks clients to reconnect.

## DNS as discovery, and its limits

Everything already speaks [DNS](https://sanoy24.github.io/system-design-academy-site/dns/index.md), so it is the tempting registry: one name, several address records. Its limit is [caching](https://sanoy24.github.io/system-design-academy-site/dns/index.md#ttl-and-caching). The record's **TTL** (time to live) says how long an answer may be reused, but the caller's software has the last word.

The Kubernetes documentation gives this as its reason for not relying on round-robin DNS: there is a [long history of DNS implementations not respecting TTLs, and some applications look a name up only once](https://kubernetes.io/docs/reference/networking/virtual-ips/). Java has its own cache setting, `networkaddress.cache.ttl`, where [-1 means "cache forever"](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/net/doc-files/net-properties.html), and the default depends on how Java is run. nginx's open-source `upstream` block needs the [`resolve` parameter](https://nginx.org/en/docs/http/ngx_http_upstream_module.html) to watch a name for address changes.

A plain address record also says nothing about load, carries no port (an SRV record does), and keeps listing a dead instance until somebody removes it. DNS is a good answer when the name points at something **stable**, such as a load balancer or a virtual address, and a poor one when it has to track short-lived instances.

## The list is always a little wrong

Put the delays in a row. An instance crashes. Its lease has to run out. Then the caller has to refresh its copy. With a lease of 10 s and a refresh every 5 s, a dead address can be in use for up to 15 s. That **stale entry** is normal operation, so callers must be built for it:

- A **connect timeout** and a request timeout, so a dead address costs little.
- **One retry on a different instance**, when the request is safe to repeat.
- **Ejecting** an address locally after failures, without waiting for the registry.
- **Clean shutdown**: leave the list first, then finish the requests in hand, then exit.

Shorter leases shrink the window and add heartbeat traffic. They also make it easier to strike off a healthy instance that paused for a moment.

### When the registry is down

If callers keep their last copy, calls to instances that are still alive carry on. What stops is **change**: new instances are not found, dead ones are not removed, and a caller that starts now gets nothing. So a good client never replaces a working list with an error or, without thought, with an empty one.

The registry can also be wrong because of the network. If it stops hearing half the instances, are they dead, or is its own link broken? Eureka's **self-preservation mode** [stops removing instances when too many stop renewing at once](https://github.com/Netflix/eureka/wiki/Server-Self-Preservation-Mode), by default more than 15% of the registry. It prefers a list with some dead entries to an empty one.

Registries are usually replicated so that one machine failing does not matter. Some store entries through [consensus](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md): etcd promises that [completed writes are durable](https://etcd.io/docs/v3.6/learning/api_guarantees/), and Consul [writes log entries to durable storage and replicates them to a quorum](https://developer.hashicorp.com/consul/docs/concept/consensus). Others, like Eureka, choose to stay answering with possibly stale data.

## Watch it: finding an instance that is still there

The visualizer shows a shop that did split stock out, so `orders` calls a separate `stock` service. The mechanism is the same for catalogue. One Step is one second and one call, the heartbeat is every 2 s, and there is at most one retry. Its registry keeps the list in memory only and restarts empty; etcd and Consul store theirs.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/service-communication/*

Predict first, then try. Press Reset before each story and use Step, not Play. Settings stay as you left them after a Reset, so return them to the defaults (client-side, Retry off, lease 4 s, refresh 5 s) unless the story says otherwise.

1. Crash stock-2, then Step five times. How many calls fail, and when does `orders` stop using the address? (One fails. The registry drops it at second 4, the copy at second 5.)
2. Turn Retry on, crash stock-2, Step six times. (None fail. Calls 2 and 4 take 2 s.)
3. Set the lease to 10 s, crash stock-2, Step ten times. (Three calls fail.)
4. Step once, Stop stock-1, then Step four times. (Call 1 is still answered. Call 4 is refused at second 5, because the copy is old even after a clean stop.)
5. Stop the registry, crash stock-2, Step ten times. (Three fail and the copy never changes. Start the registry and Step: stock-1 and stock-3 register again.)
6. Choose server-side discovery, stop the proxy, Step three times, with Retry on. (All fail: every retry goes to the same address.)

## Kubernetes as a real example

In [Kubernetes](https://sanoy24.github.io/system-design-academy-site/safe-delivery/index.md), a running copy is a **Pod**, and Pods are replaced often, each with a new IP address. A [**Service**](https://kubernetes.io/docs/concepts/services-networking/service/) is a stable name for a changing set of Pods, chosen by their labels.

```mermaid
flowchart TB
  S["Service: catalogue"] -->|selects| P["Ready Pods"]
  S -.-> E["EndpointSlices: their addresses"]
  E --> K["kube-proxy on each node"]
  K -->|forwards| P
```

1. You create a Service called `catalogue` with a selector.
2. The control plane [creates EndpointSlices](https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/) listing the matching Pods' addresses, by default at most 100 per slice, with conditions such as `ready`.
3. `kube-proxy` on each node [watches Services and EndpointSlices and sets up forwarding from the Service's virtual IP to a Pod](https://kubernetes.io/docs/reference/networking/virtual-ips/). In iptables mode it picks a Pod at random by default.
4. Orders looks up the name `catalogue` and gets the [Service's one virtual IP](https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/), which stays the same as Pods change.

This is server-side discovery without a central proxy: the forwarding happens on the caller's own node. It chooses per connection, so the gRPC problem above applies.

A **headless Service** has no virtual IP. Its name [resolves to the addresses of all the Pods](https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/), for clients that want to choose themselves.

Two details catch people. The older Endpoints API is [officially deprecated since Kubernetes 1.33](https://kubernetes.io/blog/2025/04/24/endpoints-deprecation/); use EndpointSlices. And on shutdown, the control plane updates the EndpointSlices [at the same time as the kubelet starts stopping the Pod](https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/), not before. A Pod that exits the instant it is told to can still be sent requests. It should keep serving while the news spreads, then finish its open work.

## Call, or send a message?

Discovery answers where to send. First ask whether to call at all. [Asynchronous communication](https://sanoy24.github.io/system-design-academy-site/async-communication/index.md#how-to-decide) has the full test: does the caller need the answer now to continue?

| Need in the shop | Choice | Reason |
|---|---|---|
| The current price while placing an order | Call | The order cannot be made without it |
| Product names on the order history page | Local copy | Old values are correct there |
| Tell shipping an order was paid | Message or [event](https://sanoy24.github.io/system-design-academy-site/event-driven/index.md) | Shipping may be down and can catch up |
| Update the search index | Event | Nobody is waiting |

A **local copy**, fed by events, removes a call and a failure from the request path, at the price of being somewhat out of date. A message needs a broker's address rather than the consumer's, so discovery of consumers disappears.

## Deadlines and retries across hops

One service's sensible settings can be a disaster in a chain. An earlier chapter taught [deadlines](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#deadlines) and [retries](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#retries) for one call. Here is what several hops change.

**Pass the deadline down.** A **deadline** is the moment by which the whole job must be done. Each service should work with what remains, not with its own fresh timeout. In gRPC, [no deadline is set by default](https://grpc.io/docs/guides/deadlines/), so set one. Some implementations propagate it to onward calls automatically, and they send the remaining time, not a clock reading, so that clocks which disagree do no harm.

**Retry in one place.** If each of three layers makes up to 3 attempts, the bottom can receive 3 × 3 × 3 = 27 queries for one user request, exactly when it is struggling. This is [retry amplification](https://sanoy24.github.io/system-design-academy-site/failure-handling/index.md). Pick one layer, usually the one next to the failure or the one that knows whether repeating is safe, and give it a **retry budget**: retries allowed only as a small share of normal traffic.

**Check that repeating is safe.** A timeout does not say whether the work happened. Reading a price twice is harmless. Charging a card twice is not, so a call that writes needs an [idempotency key](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#idempotency-keys) that the server remembers.

## Contracts between services

A **contract** is what a caller may rely on. It is more than field names:

- **Shape**: fields and types, in an OpenAPI file or a [Protobuf schema](https://sanoy24.github.io/system-design-academy-site/rpc-graphql/index.md#changing-a-schema-safely).
- **Errors**: which mean "do not retry" (unknown product) and which mean "try later" (overloaded).
- **Behaviour**: whether repeating a request is safe, and what an empty answer means.
- **Limits**: the expected response time and the permitted request rate.

A schema file checks the first and part of the second. The rest needs words, and tests. [Contract tests and expand and contract](https://sanoy24.github.io/system-design-academy-site/microservices/index.md#expand-and-contract) keep a change from breaking callers. A service registry tells you *where* an instance is, never *what* it promises.

## Service identity and mutual TLS

Being able to reach the payments service should not mean being allowed to use it. "It is inside our network" is weak: one compromised program inside can call everything.

A **service identity** is a name for a workload that it can prove cryptographically. SPIFFE is a standard for this: a [SPIFFE ID is a string such as `spiffe://acme.com/billing/payments`](https://spiffe.io/docs/latest/spiffe-about/spiffe-concepts/), and the workload proves it with a signed document. With [**mutual TLS**](https://sanoy24.github.io/system-design-academy-site/tls/index.md) (**mTLS**) both ends present certificates, so each knows who the other is, and the traffic is encrypted. Ordinary TLS proves only the server.

The work is not the handshake. It is issuing a certificate to every instance, rotating it before it expires, and deciding who trusts whom. Meshes automate this, with a default worth knowing: in Istio the mesh-wide mode, when unset, is [`PERMISSIVE`, which accepts both mutual TLS and plain text](https://istio.io/latest/docs/concepts/security/). Linkerd likewise [accepts plain text from sources outside the mesh by default](https://linkerd.io/2/features/automatic-mtls/). That helps migration. It also means that installing a mesh does not by itself lock anyone out. You must turn on strict mode or add authorisation rules.

Identity answers "which service is calling?" It does not answer "may this **user** see this order?" The service holding the data must still check that, as [API gateways](https://sanoy24.github.io/system-design-academy-site/api-gateways/index.md) and [authentication and authorization](https://sanoy24.github.io/system-design-academy-site/auth/index.md) explain.

## Service mesh

Timeouts, retries, mTLS, load balancing and measurements must exist in every service. A shared library does this well in one language. With several languages you maintain the same behaviour several times, and every change means releasing everything.

A **service mesh** moves that networking behaviour out of the application into proxies that handle its traffic. The proxies are the **data plane**. A **control plane** gives them the service list, rules and certificates.

```mermaid
flowchart TB
  subgraph side["Sidecar: a proxy beside each instance"]
    A["Orders"] --> PA["Proxy"]
    PB["Proxy"] --> B["Catalogue"]
  end
  PA -->|"mTLS"| PB
  CP["Control plane"] -.-> side
```

1. Orders sends an ordinary request. The proxy beside it intercepts it.
2. That proxy chooses a catalogue instance, opens mTLS to the proxy beside it, and applies timeouts and retries.
3. The receiving proxy checks identity and rules, then passes the request to the catalogue.
4. The control plane configures all proxies. If it is down, proxies can carry on with what they already have, but changes and new certificates wait.

A **sidecar** is that helper process deployed beside each instance. Istio's sidecar mode [adds an Envoy proxy to each Pod](https://istio.io/latest/docs/overview/dataplane-modes/), which it calls battle-tested, with a resource cost and operational overhead. Each call now passes through two extra proxies.

**Sidecarless** designs share proxies. Istio's **ambient mode**, [generally available since version 1.24](https://istio.io/latest/blog/2024/ambient-reaches-ga/), runs a [small proxy per node, **ztunnel**, for mTLS and other connection-level work](https://istio.io/latest/docs/ambient/overview/), which does not read HTTP. Features that need to read requests, such as per-request routing, need an extra **waypoint** proxy. When this chapter was written, Istio's [comparison of the modes](https://istio.io/latest/docs/overview/dataplane-modes/) listed some things, such as virtual machines and multi-cluster setups, as not yet available in ambient mode. Check it before choosing.

### What a mesh cannot do

- **Make a write safe to repeat.** It sees requests, not business meaning. Linkerd's documentation warns that [retrying a request that changes state can be disastrous](https://linkerd.io/2/features/retries-and-timeouts/).
- **Join traces by itself.** Istio's proxies make spans, but [applications must copy the trace headers onto their outgoing calls](https://istio.io/latest/docs/tasks/observability/distributed-tracing/overview/).
- **Replace application checks**, such as whose order this is.
- **Repair a bad design.** A chain of eight calls with mTLS is still a chain of eight calls.

It can also surprise you. Istio's [default for HTTP is to retry twice](https://istio.io/latest/docs/concepts/traffic-management/). If your code already makes 3 attempts, one hop can now send 3 × 3 = **9**. Request timeouts are [disabled by default](https://istio.io/latest/docs/reference/config/networking/virtual-service/). Decide both on purpose.

**You probably do not need a mesh** with a handful of services, one or two languages and a good library, or no team able to run and upgrade it. Platform service discovery plus TLS and sensible client timeouts is a respectable answer.

## Build it

### A registry, instances and a client with a stale copy

Save this as `discovery.py`. It starts a registry and catalogue instances as **real, separate processes**. A "crash" makes a process exit at once, saying goodbye to nobody. `Orders` is the client, with its own copy of the list. Leases last 2 s and heartbeats are sent every 0.2 s.

```python
import json, os, subprocess, sys, threading, time
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

REGISTRY = 7290
PORTS = {1: 7291, 2: 7292, 3: 7293, 4: 7294}
LEASE = 2.0        # seconds an entry lives without a heartbeat
BEAT = 0.2         # seconds between heartbeats


def fetch(port, path, connection=None):
    """GET from a local port. Raises OSError if nobody answers."""
    c = connection or HTTPConnection("127.0.0.1", port, timeout=0.5)
    c.request("GET", path)
    reply = c.getresponse()
    body = json.loads(reply.read())
    if reply.status != 200:
        raise OSError(f"status {reply.status}")
    return body


# ---------- the server processes ----------
def serve(role, port):
    entries, flags = {}, set()

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"      # keep connections open

        def do_GET(self):
            path = urlsplit(self.path)
            status, body = 200, {}
            if path.path == "/register":
                entries[int(path.query)] = time.monotonic() + LEASE
            elif path.path == "/list":
                now = time.monotonic()
                body = sorted(p for p, end in entries.items()
                              if end > now)
            elif path.path == "/item":
                status = 500 if "break" in flags else 200
                body = {"by": port}
            else:
                flags.add(path.path[1:])   # /crash /break /honest
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            if "crash" in flags:
                os._exit(0)     # die at once: no goodbye to anyone

        def log_message(self, *args):
            pass

    # On Windows, reuse would let two processes share one port
    ThreadingHTTPServer.allow_reuse_address = os.name != "nt"
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    end = time.monotonic() + 60          # never outlive the demo
    while time.monotonic() < end:
        sick = "honest" in flags and "break" in flags
        if role == "catalogue" and not sick:
            try:
                fetch(REGISTRY, f"/register?{port}")
            except OSError:
                pass              # registry away: try again later
        time.sleep(BEAT)


# ---------- the client, which holds its own copy ----------
class Orders:
    def __init__(self):
        self.copy, self.turn = [], 0

    def refresh(self):
        try:
            self.copy = fetch(REGISTRY, "/list")
        except OSError:
            pass                  # keep the old copy

    def call(self, retry):
        first = self.turn
        self.turn += 1
        for step in range(2 if retry else 1):
            port = self.copy[(first + step) % len(self.copy)]
            try:
                return fetch(port, "/item")
            except OSError:
                pass
        return None

    def six_calls(self, retry=False):
        ok = sum(self.call(retry) is not None for _ in range(6))
        return f"{ok} ok, {6 - ok} failed"


# ---------- the story ----------
processes = []


def start(role, port):
    processes.append(subprocess.Popen(
        [sys.executable, __file__, role, str(port)]))


def tell(port, command):
    try:
        fetch(port, "/" + command)
    except OSError:
        pass


def names(ports):
    return [f"c{p - 7290}" for p in ports]


def wait_listed(*wanted):
    for _ in range(100):
        try:
            if fetch(REGISTRY, "/list") == [PORTS[n] for n in wanted]:
                return
        except OSError:
            pass
        time.sleep(0.1)
    raise RuntimeError("registry never showed the expected list")


def show(what, orders, retry=False):
    try:
        listed = names(fetch(REGISTRY, "/list"))
    except OSError:
        listed = "DOWN"
    copy = names(orders.copy)
    print(f"{what}\n  registry {listed}\n  copy     {copy}")
    print(f"  6 calls: {orders.six_calls(retry)}")


def story():
    orders = Orders()
    start("registry", REGISTRY)
    for n in (1, 2, 3):
        start("catalogue", PORTS[n])
    wait_listed(1, 2, 3)
    orders.refresh()
    show("1. Three instances", orders)

    tell(PORTS[2], "crash")
    show("2. c2 has just crashed", orders)
    show("3. The same, with one retry", orders, retry=True)
    wait_listed(1, 3)
    show("4. The lease of c2 has ended", orders)
    orders.refresh()
    show("5. Orders refreshes its copy", orders)

    pinned = HTTPConnection("127.0.0.1", PORTS[1], timeout=0.5)
    fetch(None, "/item", pinned)
    start("catalogue", PORTS[4])
    wait_listed(1, 3, 4)
    orders.refresh()
    by = [fetch(None, "/item", pinned)["by"] for _ in range(6)]
    print("6. c4 joins; a client keeps one connection to c1 open")
    print(f"  copy     {names(orders.copy)}")
    print(f"  answered by: {names(by)}")
    pinned.close()

    tell(PORTS[3], "break")
    time.sleep(LEASE + 0.5)
    orders.refresh()
    show("7. c3 loses its database but keeps sending heartbeats",
         orders)
    tell(PORTS[3], "honest")
    wait_listed(1, 4)
    orders.refresh()
    show("8. c3 sends heartbeats only if it passes its check", orders)

    tell(REGISTRY, "crash")
    orders.refresh()
    show("9. The registry is down", orders)
    newcomer = Orders()
    newcomer.refresh()
    print(f"10. A client that starts now has copy {newcomer.copy}")


if __name__ == "__main__":
    if len(sys.argv) == 3:
        serve(sys.argv[1], int(sys.argv[2]))
    else:
        try:
            story()
        finally:                      # stop every process we started
            for port in [REGISTRY, *PORTS.values()]:
                tell(port, "crash")
            for p in processes:
                p.wait(timeout=70)
```

Run `python discovery.py`. It takes about 12 seconds:

```text
1. Three instances
  registry ['c1', 'c2', 'c3']
  copy     ['c1', 'c2', 'c3']
  6 calls: 6 ok, 0 failed
2. c2 has just crashed
  registry ['c1', 'c2', 'c3']
  copy     ['c1', 'c2', 'c3']
  6 calls: 4 ok, 2 failed
3. The same, with one retry
  registry ['c1', 'c2', 'c3']
  copy     ['c1', 'c2', 'c3']
  6 calls: 6 ok, 0 failed
4. The lease of c2 has ended
  registry ['c1', 'c3']
  copy     ['c1', 'c2', 'c3']
  6 calls: 4 ok, 2 failed
5. Orders refreshes its copy
  registry ['c1', 'c3']
  copy     ['c1', 'c3']
  6 calls: 6 ok, 0 failed
6. c4 joins; a client keeps one connection to c1 open
  copy     ['c1', 'c3', 'c4']
  answered by: ['c1', 'c1', 'c1', 'c1', 'c1', 'c1']
7. c3 loses its database but keeps sending heartbeats
  registry ['c1', 'c3', 'c4']
  copy     ['c1', 'c3', 'c4']
  6 calls: 4 ok, 2 failed
8. c3 sends heartbeats only if it passes its check
  registry ['c1', 'c4']
  copy     ['c1', 'c4']
  6 calls: 6 ok, 0 failed
9. The registry is down
  registry DOWN
  copy     ['c1', 'c4']
  6 calls: 6 ok, 0 failed
10. A client that starts now has copy []
```

- **2** shows a stale entry. The registry itself is still wrong.
- **3** hides it with one retry, which is safe here because the call only reads.
- **4 and 5** separate the two delays: the lease ends, and only later does Orders learn of it.
- **6** is the pinned connection. The list is right and makes no difference.
- **7 and 8**: a heartbeat from a broken instance keeps it listed for ever. Sending heartbeats only after a self-check removes it.
- **9 and 10**: the old copy keeps working without a registry. A newcomer has nothing to work with.

The program's registry holds its list in memory, has no replicas, and clients refresh only when the story tells them to. Real systems refresh on timers or receive pushes.

### Retries and deadlines over three hops

Save this as `chain.py`. It is a simulation with a pretend clock, so it gives the same numbers every time. The database fails every query after 400 ms, and the user leaves after 2 s. There are no pauses between attempts.

```python
# A simulation with a pretend clock, in milliseconds.
# gateway -> orders -> catalogue -> database. The database is sick.
QUERY_MS = 400          # every query takes this long, then fails
PATIENCE_MS = 2000      # the user gives up after this long


def run(tries, pass_deadline):
    """tries: attempts allowed at each of the three calling layers."""
    clock = 0
    queries = []                      # the time each query started

    def call(layer):
        nonlocal clock
        if layer == len(tries):       # the database itself
            queries.append(clock)
            clock += QUERY_MS
            return False
        for _ in range(tries[layer]):
            left = PATIENCE_MS - clock
            if pass_deadline and left < QUERY_MS:
                break               # no time to finish: do not start
            if call(layer + 1):
                return True
        return False

    call(0)
    late = sum(start >= PATIENCE_MS for start in queries)
    return len(queries), late, clock


heading = ("policy", "queries", "after user left", "work ends")
print("{:<27}{}  {}  {}".format(*heading))
for name, tries, deadline in [
    ("3 tries in every layer", (3, 3, 3), False),
    ("3 tries in one layer", (1, 1, 3), False),
    ("every layer, deadline", (3, 3, 3), True),
    ("one layer, deadline", (1, 1, 3), True),
]:
    total, late, end = run(tries, deadline)
    print(f"{name:<26}{total:>8}{late:>17}{end / 1000:>9.1f} s")
```

Run `python chain.py`:

```text
policy                     queries  after user left  work ends
3 tries in every layer          27               22     10.8 s
3 tries in one layer             3                0      1.2 s
every layer, deadline            5                0      2.0 s
one layer, deadline              3                0      1.2 s
```

With retries in every layer, 22 of the 27 queries start after the user has gone. A deadline removes that waste. Retrying in one layer removes the multiplication. You want both.

## Worked example

The shop runs 4 instances of catalogue. Orders calls it 200 times a second, and the user-facing request has an 800 ms deadline. These figures are examples.

**How bad is a crash?** With a 10 s lease and a 5 s refresh, a dead address can be used for up to 15 s. It receives a quarter of the calls: 200 × 1/4 × 15 = **750** calls. Without a retry they fail. With one retry on another instance, they succeed but are slower.

**How long should the try take?** Suppose 99% of catalogue reads finish within 50 ms. A timeout of 150 ms leaves room for that tail. A first try that hits the dead instance costs 150 ms, the retry about 50 ms: 200 ms of the 800, which leaves enough for the rest of the order. A 2 s timeout would use up the deadline before any retry.

**Can the others carry the load?** Four instances at 50 calls a second each become three at about 67. That is a third more. Each instance must have that headroom, or the crash becomes an overload.

**Should the retries have a limit?** If catalogue is merely slow, every try times out and each call becomes two: 400 calls a second on a struggling service. A budget of, say, 10% allows about 20 extra a second. The one crash needs about 750 ÷ 15 = 50 retries a second, more than that budget, so some calls still fail until the address is ejected. That is a real trade: a looser budget saves more calls in a crash and adds more load in an overload. Ejecting the address locally after a few failures reduces the need for retries in the first place.

**Price now, or a copy?** Placing an order calls for the current price. The order history page uses the copy stored with the order, and makes no call.

**A mesh?** Two services, one language. No. Use the platform's Service for discovery, TLS between them, a shared client with the settings above, and revisit when there are many services or several languages.

## Trade-offs

| Choice | Gain | Cost |
|---|---|---|
| Client-side discovery | No extra hop, per-request choice | Logic in every caller |
| Server-side discovery | Callers stay simple | A hop, and a proxy to keep alive |
| DNS | Already everywhere | Caching you do not control |
| Short leases | Dead entries leave sooner | More traffic, false removals |
| Library for resilience | No extra processes | One per language |
| Mesh | Same behaviour for every language | Proxies and a control plane to run |

Discovery is not needed when there is one stable address to call: a managed database, a load balancer, another company's API. It is also not needed in a monolith, which remains a fine answer.

## In real systems

**Netflix Eureka** is a registry where clients register themselves. Each client [keeps a local cache of the registry and refreshes it every 30 seconds](https://github.com/Netflix/eureka/wiki/Understanding-eureka-client-server-communication), and looks services up in that copy.

**Consul** can use a [time-to-live check](https://developer.hashicorp.com/consul/docs/register/health-check/vm): the service must report in, and if no update arrives within the TTL the check turns critical.

**Roblox** was down for 73 hours in October 2021, and its [report](https://about.roblox.com/newsroom/2022/01/roblox-return-to-service-10-28-10-31-2021) shows what a registry can take with it. Its services found each other through one Consul cluster. A newly enabled streaming feature under very high load, together with a fault in the library that Consul used to store its log, made writes slow. The report says that "the system failed because Consul was a single point of failure". Several copies of the registry did not help, because all of them carried the same load and the same software. Two lessons go beyond Consul. The same cluster also served as a key-value store and held locks, so one overload reached many jobs at once. And the monitoring systems depended on Consul too, so the team lost its view of the problem when it needed it most. What watches the registry must not need the registry.

**Kubernetes** builds registration into the platform, with EndpointSlices as the list and kube-proxy, or a client of a headless Service, doing the choosing.

**Istio and Linkerd** add a mesh on top, mainly for identity, encryption, traffic rules and measurements.

## Common mistakes

**Trusting the list.** It was true some seconds ago. Every caller needs timeouts and a plan for a dead address.

**Treating a heartbeat as health.** A broken instance with a working heartbeat receives traffic for as long as it lives.

**Throwing away the copy when the registry fails.** A registry outage then becomes a total outage.

**Relying on a short DNS TTL.** The record says 30 s, and a client library or an open connection ignores it.

**Balancing connections for gRPC.** One pod gets all the traffic and new pods stay idle.

**Retrying everywhere**, in the code, in the library and again in the mesh. The product hits the weakest service.

**Retrying writes without a key.** The customer is charged twice.

**Exiting as soon as told to stop.** Requests still arriving from callers with an old list are refused.

## Exercises

### 1. How long is it wrong?

Heartbeats are sent every 5 s, the lease is 15 s, and callers refresh every 30 s. After a crash, what are the longest and shortest times a caller may still use the dead address?

<details><summary>Solution</summary>

The lease runs from the last heartbeat, which was between 0 and 5 s before the crash, so the entry lasts another 10 to 15 s. The caller then learns of it at its next refresh, 0 to 30 s later.

Longest: 15 + 30 = **45 s**. Shortest: just over **10 s**, when the crash falls just before a heartbeat was due and the refresh comes right after the entry expires. The refresh interval is the larger part, so shorten that first, or push changes.

</details>

### 2. Count the queries

Four layers call in a chain above a database, and each makes up to 4 attempts. How many queries can one request cause? What if only the lowest layer retries?

<details><summary>Solution</summary>

4 × 4 × 4 × 4 = **256**. With retries in one layer only, **4**. A deadline would cut the first figure too, but it does not stop the multiplication while time remains.

</details>

### 3. Change the program

In `discovery.py`, give step 7 one retry by calling `show` with `retry=True`. Predict the result. Then explain why the retry does not make step 8's self-check unnecessary.

<details><summary>Solution</summary>

Step 7 becomes **6 ok, 0 failed**: the broken instance answers with status 500 and the retry goes elsewhere. But every first try to it is still wasted, forever, the retries add load, and a write could not be retried so freely. Retry hides the fault; removing the instance fixes the routing, and an alert should get the instance repaired.

</details>

### 4. One pod does all the work

A gRPC service has 6 Pods behind an ordinary Kubernetes Service. One client Pod sends 1,000 requests a second and one server Pod is at full load while five are idle. Why, and give two cures.

<details><summary>Solution</summary>

The client opened one long-lived HTTP/2 connection. kube-proxy chose a Pod when that connection opened, and every request now travels on it.

Cures: use a headless Service and let the gRPC client balance per request; or put a layer 7 proxy or mesh in front that balances requests. Setting a maximum connection age on the server helps spread connections over time, but with one client it still uses one Pod at a time.

</details>

### 5. Design challenge: add a mesh?

A company has 40 services in Java, Go and Python, on one Kubernetes cluster. An audit demands encrypted, authenticated traffic between services. Three teams have each written their own retry code. What do you propose, and what do you check?

<details><summary>Solution</summary>

This is a reasonable case for a mesh: many services, three languages, and a requirement for mTLS everywhere. Ambient mode could give encryption and identity without a sidecar per Pod, with waypoints only where request-level rules are needed, if its current limits do not affect you.

Check: that strict mode is on, since the default accepts plain text; who owns upgrades of the mesh; added latency and memory in a load test; and the retry settings. Remove or coordinate the teams' own retry code, so that the mesh and the code do not multiply. Keep idempotency keys and user authorisation in the applications.

A cheaper alternative to weigh: a certificate tool plus a shared library per language. It costs three libraries to maintain.

</details>

## Check your understanding

```quiz
? An instance crashes. Calls to it keep failing for a few seconds although the registry uses leases. Why?
% Debugging
+ Its lease has not ended and callers have not refreshed :: Right. Both delays add up before a caller stops using the address.
- The registry asks every instance for its health before each call :: The registry is not on the path of calls, and does not work that way.
- A lease removes an entry at the very moment that a process dies :: It removes it only when the lease time passes without renewal.
- DNS must be used for leases to work :: Leases are independent of DNS.
@ leases

? The registry is unreachable for ten minutes. What should a caller with a cached list do?
% Judgement
- Empty the list at once, because none of it can be verified any more :: That turns a registry outage into a total outage.
- Hold back every request until the registry can be reached again :: Most listed instances are probably still fine.
+ Keep using the copy, and cope with failed addresses :: Yes. Timeouts, retries and local ejection deal with the entries that have gone stale.
- Restart itself to get a fresh list :: A restarted caller gets nothing from an unreachable registry.
@ registry outage

? New gRPC Pods are added behind a Kubernetes Service, but existing clients send them nothing. What is the likely cause?
% Debugging
- The DNS server returns the Pod addresses in the same order each time :: A normal Service name resolves to one virtual IP, not to Pods.
+ Clients hold long-lived connections to the old Pods :: Right. The choice was made when each connection opened.
- EndpointSlices can hold only one Pod :: A slice holds many, by default up to 100.
- The new Pods send heartbeats too slowly :: Kubernetes registers them from the platform, not by application heartbeats.
@ connection pinning

? Three layers each make up to 3 attempts. The database is failing. How many queries can one user request cause?
- 9 :: That is the figure for two retrying layers.
- 6 :: Attempts multiply through layers; they do not add.
+ 27 :: Yes, 3 × 3 × 3.
- 3 :: Only if a single layer retries.
@ retry amplification

? A payment call times out. What makes a retry safe?
% Design
- Allowing a much longer timeout for the second and later attempts :: The first request may still have succeeded.
- Always sending the second attempt to a different instance of payments :: The other instance may charge again.
+ An idempotency key the server remembers :: Right. The server can return the first result without charging again.
- Turning on mutual TLS :: That proves who is calling, and does nothing about repeats.
@ retries

? What does a Kubernetes headless Service give a client?
- One virtual IP address that balances each separate request :: It has no virtual IP, and virtual IPs do not balance per request anyway.
- A proxy that adds mutual TLS :: A Service adds no encryption.
- One permanent address that always leads to the same single Pod :: Its name stands for the whole set.
+ The addresses of the Pods, to choose from :: Yes. Name lookup returns the set, and the client does the balancing.
@ kubernetes

? After installing a mesh with default settings, can a program outside the mesh still send plain text to a meshed service in Istio?
% Scenario
- No, a mesh always requires mutual TLS :: Strict behaviour has to be configured.
+ Yes, until strict mode or policy forbids it :: Right. The unset mesh-wide mode is permissive.
- No, because the control plane rejects every unknown program :: The default mode accepts it.
- Yes, and nothing can change that :: Strict mode exists for this.
@ mTLS

? Why can a mesh not decide on its own that a failed `POST /charges` is safe to retry?
= It sees the request and the failure, not what the server did or what the request means. The charge may have happened before the connection broke. Only the application can make the operation idempotent, with a key it remembers, and say that it is safe.
! What does a timeout tell you?
@ mesh limits
% Short answer

? Choose the best way for shipping to learn that an order was paid.
% Design
- Shipping polls the orders database directly :: That breaks data ownership.
- Orders calls shipping and cancels the payment whenever shipping is down :: A paid order should not depend on shipping being up.
+ Orders publishes an event that shipping consumes :: Yes. Shipping can be down and catch up later.
- Shipping is listed in DNS with a short TTL :: Finding the address does not remove the dependence on it being up.
@ call or message

? A service instance has lost its database but its process still runs and reports to the registry. What should change?
= Separate readiness from liveness: report to the registry, or pass the readiness check, only if a self-check shows it can serve. Watch that a shared dependency failing cannot empty the whole list, and alert so the instance gets repaired.
@ health
% Short answer
```

## Summary

- **Service discovery** turns a service name into live addresses. A **registry** is kept true by self-registration or by the platform, with **heartbeats** and **leases**.
- The list is **always a little stale**. Callers need timeouts, one safe retry, local ejection and a kept copy when the registry fails.
- A **heartbeat shows life, not readiness**. A **long-lived connection** ignores list changes.
- **Client-side** discovery saves a hop and spreads logic. **Server-side** centralises it behind one address. **DNS** caches beyond your control.
- Pass the **deadline** down, retry in **one layer**, and give writes an **idempotency key**.
- **mTLS** proves which service is calling. A **mesh** moves common networking into proxies, sidecar or sidecarless, and cannot supply business meaning.

All of this assumes the callers are your own services. A phone app on the internet cannot look up your Pods, should not know how you split the shop, and cannot be trusted to say who the user is. Something has to stand at the front door. [API gateways](https://sanoy24.github.io/system-design-academy-site/api-gateways/index.md) are next.

## Mastery checklist

```checklist
I can draw how an instance gets into a registry and how it leaves, including after a crash.
I can work out how long a caller may use a dead address.
I can say what to do when the registry is down, and what stops working anyway.
I can explain why one gRPC connection defeats connection-level balancing.
I can set a deadline and a retry policy across several hops.
I can describe Services, EndpointSlices and headless Services.
I can say what mTLS proves and what it leaves to the application.
I can argue for or against a service mesh for a given system.
```
