# Shipping Safely: Containers and Deployments

> What a container is and is not, how an orchestrator replaces copies without dropping requests, and how much traffic a canary needs to mean anything.

Source: https://sanoy24.github.io/system-design-academy-site/safe-delivery/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Most incidents start with a change. Show each change to a few users first, and know how to take it back.

A team deploys a small fix at 11:00. For about a minute, some customers see errors, as they do on every deploy, so the team deploys late at night and rarely. Changes pile up. Then one night a large release goes out to every server at once, contains one bad line, and takes the whole shop down. Rolling back fails, because the database has already been changed.

Nothing here is about writing better code. Every part of it is about **how new code reaches users**: how one copy is replaced by another, how many users meet it first, how the decision to go on is made, and how to get back.

## What you will learn

By the end of this chapter you should be able to:

- Say what a container is, what it is not, and why an image reference should be a digest.
- Explain how an orchestrator keeps the right copies running, and what requests and limits do.
- Replace a running copy without dropping requests, including the shutdown race.
- Choose between rolling, blue-green and canary releases by capacity cost and rollback time.
- Judge a canary with enough traffic to mean something.
- Use feature flags to separate deploying from releasing, and clean them up.
- Change a schema or message format while two versions run, and know when rollback stops working.

You need [SLOs and incidents](https://sanoy24.github.io/system-design-academy-site/slos-incidents/index.md) and [microservices](https://sanoy24.github.io/system-design-academy-site/microservices/index.md). [Proxies and load balancers](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md#draining) introduced draining, and [service communication](https://sanoy24.github.io/system-design-academy-site/service-communication/index.md) introduced readiness and liveness.

## Repaving a road

A city does not close a whole road to repave it. It closes one lane, moves the traffic, repaves, reopens, and goes on. Drivers in the closing lane are allowed to leave it before the barrier drops. If the new surface cracks under the first few cars, the work stops with most of the road still good.

Replacing software copies is like this: take one out of traffic, let the requests on it finish, replace it, check it, move on.

The comparison is weak in one important way. Old and new lanes do not affect each other. Old and new software **run at the same time and share data**, so each must cope with what the other writes.

## Containers

A program needs more than its own code: a language runtime, libraries, system files, settings. A server set up by hand drifts from the others, and a program that runs on one fails on another. A **container** packages the program with those files and runs it in isolation.

### Images, layers and registries

An **image** is the read-only package a container starts from. It is built from a file of instructions, a `Dockerfile`:

```text
FROM python:3.13-slim
COPY requirements.txt /app/
RUN pip install -r /app/requirements.txt
COPY . /app
ENTRYPOINT ["python", "/app/server.py"]
```

Instructions that change files add a **layer**, a set of file changes on top of the one before. Layers are [reused from an earlier build when nothing they depend on has changed](https://docs.docker.com/get-started/docker-concepts/building-images/understanding-image-layers/), which is why the dependencies are copied and installed before the code: editing code does not reinstall everything. A running container gets one thin writable layer of its own, and it is thrown away with the container. Anything worth keeping must live outside, in a database or a mounted volume. This is why containers suit [stateless services](https://sanoy24.github.io/system-design-academy-site/stateless-scaling/index.md).

A **registry** stores images. An image is named by a **tag**, such as `shop/checkout:2.18`, or by a **digest**, a hash of its content, such as `shop/checkout@sha256:8ecf…`. The difference matters: [tags can be moved to point to different images, but digests are fixed](https://kubernetes.io/docs/concepts/containers/images/). If you deploy by tag, two machines that pulled at different times may run different code under one name, and a rollback to "2.17" may not give you yesterday's 2.17. Build once, then deploy the same digest to test and to production.

### What isolates a container

A container is an ordinary process (or a few) on a Linux host, with two kernel features around it.

- **Namespaces** limit what it can **see**: its own process list, network interfaces, mounted files and hostname.
- **Control groups** (**cgroups**) limit what it can **use**: processor time and memory.

| | Container | Virtual machine |
|---|---|---|
| Kernel | Shares the host's | Runs its own |
| Starts in | About as long as a process | As long as a boot |
| Size | The program and its files | A whole operating system |
| Isolation | One shared kernel | Separate kernels |

On Windows and macOS, Linux containers run inside a hidden Linux virtual machine.

A container is **not a virtual machine**, and not by itself a strong security wall. All containers on a host [share its kernel](https://docs.docker.com/get-started/docker-overview/), so a kernel flaw can let one escape. Projects such as [gVisor](https://gvisor.dev/docs/) put another kernel-like layer in between for untrusted code, and some platforms use a small virtual machine per tenant. Run the program as an ordinary user and not as root, and give the container no rights it does not need. That is [least privilege](https://sanoy24.github.io/system-design-academy-site/security-basics/index.md#four-design-principles).

### A first trap: the program never hears "stop"

To stop a container, [`docker stop` sends SIGTERM to the main process, waits, then sends SIGKILL](https://docs.docker.com/reference/cli/docker/container/stop/). **SIGTERM** is a request to shut down, which a program can handle. **SIGKILL** ends it at once. The main process is number 1 inside the container.

A `Dockerfile` can name that process in two ways. The **exec form**, `["python", "/server.py"]`, runs Python directly. The **shell form**, `ENTRYPOINT python /server.py`, runs a shell that runs Python, and the documentation warns that the shell [does not pass signals](https://docs.docker.com/reference/dockerfile/) on.

A server that exits when it receives SIGTERM was built both ways and stopped with `docker stop`, using Docker 28.3.2. One run of each:

| Entry point | Time to stop | Exit code | Handler ran |
|---|---|---|---|
| Exec form | 0.5 s | 0 | Yes |
| Shell form | 10.9 s | 137 | No |
| Exec form, no handler | 11.0 s | 137 | None |

137 means killed by SIGKILL. The shell form waited out the whole timeout and then cut off whatever was in flight. The last row is a second trap: Linux does not apply a signal's default action to process 1, so a program with no handler ignores SIGTERM there. Use the exec form **and** handle the signal.

## Orchestration

One container on one machine is easy. A hundred services with several copies each, on dozens of machines that fail, need software to place and watch them. An **orchestrator** does this. [Kubernetes](https://sanoy24.github.io/system-design-academy-site/service-communication/index.md#kubernetes-as-a-real-example) is the common one.

### The control loop

You do not tell it "start a container". You declare a **desired state**, such as three copies of checkout running a given image. A [controller](https://kubernetes.io/docs/concepts/architecture/controller/) is a loop that compares that with the **actual state** and acts on the difference, again and again.

```mermaid
flowchart LR
  D["Desired: 3 copies"] --> C["Controller compares"]
  A["Actual: 2 running"] --> C
  C --> S["Start 1 more"]
```

1. A machine dies, and a copy goes with it. Nobody sends a command.
2. The loop sees two running where three are wanted.
3. It creates a replacement, which the **scheduler** places on a machine.
4. The loop runs again and finds no difference.

The unit it places is a **Pod**, one or more containers that share an address. The benefit of a loop over a script is that it recovers from anything that leaves the state wrong, including failures of its own earlier steps. The limit: it only knows what you declared. If you declare a broken image, it keeps starting the broken image.

### Requests and limits

The [scheduler first filters out machines that cannot run the Pod, then scores the rest](https://kubernetes.io/docs/concepts/scheduling-eviction/kube-scheduler/). It decides using each container's **request**, the amount of processor and memory set aside for it. A **limit** is the most it may use. The two resources fail very differently:

- Over the **CPU limit**, the container is [throttled](https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/): the kernel makes it wait. Nothing crashes and nothing is logged by your program. Latency rises, often in the tail, while average processor use looks modest.
- Over the **memory limit**, the kernel may [kill it](https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/) for being out of memory (OOM). The enforcement is reactive, so it may not happen at once.

Requests set too low pack too many Pods onto a machine. Requests set too high leave machines idle. Set them from measurements.

Two probes, met [earlier](https://sanoy24.github.io/system-design-academy-site/service-communication/index.md), matter here. A failing **readiness** probe takes a Pod out of traffic. A failing **liveness** probe restarts its container. A liveness probe that checks a shared database will restart every copy when the database is slow, which makes things worse.

## Replacing one copy without dropping requests

A replacement has two risks: sending traffic to a new copy too early, and taking it from an old one badly.

**Too early.** A process that has started may still be loading data or opening pools. Add it to traffic only when its readiness check passes, and give a cold copy a gentle [slow start](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md) if it needs one.

**Badly.** **Graceful shutdown** means: stop taking new work, finish what is in progress, then exit. On SIGTERM a server should close its listening socket, let requests finish up to a deadline, close its connections to the database and queue, and exit. Kubernetes gives a Pod a grace period, [30 seconds by default](https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/) (`terminationGracePeriodSeconds`), and then kills it.

### The race

There is a catch. When a Pod is deleted, two things begin [at the same time](https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/): the machine starts shutting the Pod down, and the control plane removes it from the list of addresses that receive traffic.

```mermaid
flowchart TB
  X["Delete the old Pod"] --> K["Its machine sends SIGTERM"]
  X --> E["Control plane updates address list"]
  E --> L["Load balancers learn, a little later"]
```

1. SIGTERM arrives, often within milliseconds.
2. The address list is updated, and every load balancer and proxy that uses it must hear of the change.
3. Until they do, they **keep sending new requests** to a Pod that is shutting down.
4. If the server closed its socket at once, those requests are refused.

The usual remedy is to **wait before closing**: keep serving for a few seconds after being told to stop, then drain. In Kubernetes this is often a `preStop` hook that sleeps, which runs before SIGTERM is sent. The hook's time counts inside the grace period, so the period must cover the delay plus the longest request. This is the [lame duck](https://sanoy24.github.io/system-design-academy-site/high-availability/index.md) idea: still working, asking not to be chosen.

Long-lived connections need more. A WebSocket or a stream can outlast any grace period, so the server must [tell clients to reconnect](https://sanoy24.github.io/system-design-academy-site/realtime/index.md) in batches, and clients must handle it. A worker reading a queue should stop taking messages, finish or return the ones it holds, and rely on [idempotent processing](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md) for whatever is cut off.

## Release methods

With one copy replaceable, how do you replace twelve?

**Recreate**: stop all the old, start all the new. Simple, and there is an outage between them. It suits a batch job, or a change where two versions must never coexist.

**Rolling**: replace a few at a time. Two settings control it. **maxSurge** is how many extra copies may exist, and **maxUnavailable** how many may be missing. A Kubernetes Deployment [defaults to 25% for each](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/). For 12 copies that is up to 15 existing and at least 9 available.

**Blue-green**: run a complete second set (green) beside the live one (blue), test it, then switch traffic. Going back is switching again, as long as blue still runs. It needs double capacity for a while, and the switch moves every user at once.

**Canary**: send a small share of traffic to the new version, compare it with the old, and enlarge the share in steps. The name comes from the birds that warned miners of gas.

| Method | Extra capacity (12 copies) | First bad release reaches | Way back |
|---|---|---|---|
| Recreate | None | Everyone | Redeploy, with a gap |
| Rolling | Up to 3 | A growing share | Roll again, gradual |
| Blue-green | 12 | Everyone, at the switch | Switch back, fast |
| Canary | 1 or so | A few percent | Remove the canary, fast |

Two facts about Kubernetes surprise people. A rolling update only checks that new Pods become ready, so a version that starts well and returns wrong answers rolls out completely. And a rollout that gets stuck is **not undone**: after [`progressDeadlineSeconds`](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/), 600 by default, the Deployment reports `ProgressDeadlineExceeded` in its status, and a person or another tool must act.

## Judging a canary

A canary is only as good as the decision made about it.

**Compare with a control, at the same time.** The [canary](https://sre.google/workbook/canarying-releases/) is the part that gets the change, and the **control** is the rest. Comparing the new version at 14:00 with the old one at 13:00 blames the release for whatever else changed, such as lunch traffic. Better still, restart the same number of old-version copies as a control, so that both sets are equally cold.

**Choose a few measures that show user harm**: error share, latency percentiles, and one business number such as completed payments. A canary can return 200 for everything and sell nothing.

**Get enough traffic.** Suppose errors normally affect 0.5% of requests. To notice a rise to 1.5% with a reasonable chance, each group needs about 1,500 requests, as the second program below computes. At 2 canary requests a second that is 13 minutes. A rise to 0.7% would need over 3 hours. Errors from a rare path, or from one customer type, may not appear at all.

**Share by request is not share by user.** "5% canary" can mean 5% of requests or 5% of users. With 5% of requests routed at random, a user who makes 20 requests meets the new version with probability 1 − 0.95²⁰ = 64%, and bounces between versions. Route by a stable key, such as the user ID, when a user must see one version. The [API gateway](https://sanoy24.github.io/system-design-academy-site/api-gateways/index.md) or the service mesh is where this routing is usually done.

A canary does not catch what grows slowly, such as a memory leak that takes a day, or what only appears at full load.

## Deploy is not release

**Deploying** puts new code on servers. **Releasing** lets users use it. A **feature flag** is a condition checked while the program runs that separates the two:

```python
if flags.enabled("new-checkout", user_id):
    return new_checkout(order)
return old_checkout(order)
```

The code ships switched off. It is turned on for staff, then 1% of users, then more, by changing data and not code. Turning it off takes seconds, far faster than a rollback.

Pete Hodgson's [article on feature toggles](https://martinfowler.com/articles/feature-toggles.html) names four kinds, which live for different times:

| Kind | Purpose | Lives |
|---|---|---|
| Release | Hide unfinished work | Days or weeks |
| Experiment | Compare two variants | Until the result is clear |
| Ops | Switch off costly features | Often short, some long |
| Permissioning | Features for certain users | Long |

Choose who is on by **hashing** the flag name with the user ID into a fixed range. The same user gets the same answer on every server, and raising 5% to 20% only adds users. Put the flag name in the hash, or the same unlucky users are first for every feature.

Flags cost something. Each one doubles the number of paths through that code, and combinations are rarely tested. A flag that is left behind is dead code that someone may one day switch on. This is **flag debt**. Give every release flag an owner and a removal date, and delete the old path once the new one is fully on. Make sure the program has a sensible default if the flag service is unreachable.

A flag does not undo what has already happened. Turning off new checkout stops new orders going that way. Orders it already wrote are still there, in whatever form it wrote them.

## Two versions at once

During any rolling or canary release, **old and new code run together**, and after a rollback, old code reads what new code wrote. So compatibility must hold in both directions:

- new code reads old data, and old code reads new data;
- new clients call old servers, and old clients call new servers;
- new consumers read old messages, and old consumers read new ones.

Suppose a release renames the column `name` to `full_name` in one step. The moment the database changes, every old copy fails. Change it in steps with [expand and contract](https://sanoy24.github.io/system-design-academy-site/database-scaling/index.md#expand-and-contract):

| Step | Schema | Code | Safe to go back? |
|---|---|---|---|
| 1. Expand | Add `full_name` | Old, unaffected | Yes |
| 2. Write both | Both columns | Writes both, reads old | Yes |
| 3. Backfill, switch reads | Both | Writes both, reads new | Yes |
| 4. Stop writing old | Both | Uses only new | Only to step 3 |
| 5. Contract | Drop `name` | Uses only new | No |

Each step is its own release, and you wait between them. The last column is the point. After step 4 the old column goes stale, so step 2's code would read missing names. After step 5 the data is gone: a "rollback" means restoring a backup and losing later writes. Contract only when you are sure you will not go back, and often days later.

The same rule covers APIs and events: [add fields, ignore unknown ones, and remove only when nobody reads them](https://sanoy24.github.io/system-design-academy-site/microservices/index.md#expand-and-contract).

## Configuration is a release too

A changed setting, rule file or flag can break a system as thoroughly as changed code, and it often travels faster, to every machine at once, with no canary.

In its [report on 18 November 2025](https://blog.cloudflare.com/18-november-2025-outage/), Cloudflare describes a database permission change that made a generated configuration file double in size. The file was published to all machines every few minutes, and the software reading it had a size limit below the new size, so it failed. Among the follow-up steps the company lists are treating its own configuration files with the same care as user input, and more global kill switches.

CrowdStrike's [preliminary review of July 2024](https://www.crowdstrike.com/en-us/blog/falcon-content-update-preliminary-post-incident-report/) describes a content update, configuration data and not a new program, that crashed Windows machines. The fixes it lists include a staggered deployment for such updates, starting with a canary.

So give configuration the same treatment as code: validate it, keep it under version control, roll it out in steps, watch the same signals, and keep the last good version ready.

## Build it

### Rolling replacement under load

This program runs three copies of a service as separate processes, sends them requests from twelve threads through a list that plays the load balancer, and replaces each copy with a new version. It does so three ways. The balancer learns of a removal half a second late, as in the race above.

Windows has no real SIGTERM to send to a child process: [`Popen.terminate()` calls `TerminateProcess()`](https://docs.python.org/3/library/subprocess.html), which the child cannot handle. So the program asks its children to stop by writing a line to their standard input, which works everywhere. In a container you would call the same code from a SIGTERM handler. Save it as `rolling.py`. It takes about half a minute and uses ports from 18130 up:

```python
import os, subprocess, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.request import ProxyHandler, build_opener


def serve(port, version):
    """One copy of the service. It runs in its own process."""
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            time.sleep(0.1)                 # the work
            self.send_response(200)
            self.end_headers()
            self.wfile.write(version.encode())

        def log_message(self, *args):
            pass

    time.sleep(0.5)                         # warm-up before listening
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.daemon_threads = False           # close waits for requests
    threading.Thread(target=server.serve_forever).start()
    print("ready", flush=True)
    command = sys.stdin.readline().split()  # "stop 1.0" or "crash"
    if not command or command[0] == "crash":
        os._exit(1)                         # dies with work in flight
    time.sleep(float(command[1]))           # keep serving for a while
    server.shutdown()                       # stop accepting
    server.server_close()                   # finish what is running


class Copy:
    next_port = 18130

    def __init__(self, version):
        self.port, Copy.next_port = Copy.next_port, Copy.next_port + 1
        self.process = subprocess.Popen(
            [sys.executable, __file__, str(self.port), version],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)

    def wait_ready(self):
        assert self.process.stdout.readline().strip() == "ready"

    def tell(self, command):
        self.process.stdin.write(command + "\n")
        self.process.stdin.flush()


def run(method):
    copies = [Copy("v1") for _ in range(3)]
    for copy in copies:
        copy.wait_ready()
    balancer = list(copies)                 # who receives traffic
    lock, running = threading.Lock(), [True]
    counts = {"v1": 0, "v2": 0, "failed": 0}
    http = build_opener(ProxyHandler({}))
    turn = [0]

    def client():
        while running[0]:
            with lock:
                turn[0] += 1
                copy = balancer[turn[0] % len(balancer)]
            try:
                url = f"http://127.0.0.1:{copy.port}/"
                with http.open(url, timeout=5) as reply:
                    result = reply.read().decode()
            except OSError:
                result = "failed"
            with lock:
                counts[result] += 1
            time.sleep(0.02)

    def change(action, copy):
        with lock:
            action(copy)

    clients = [threading.Thread(target=client) for _ in range(12)]
    for thread in clients:
        thread.start()
    time.sleep(1)

    for old in list(copies):
        new = Copy("v2")
        if method == "kill first":
            old.tell("crash")
        else:
            new.wait_ready()                # readiness check
        change(balancer.append, new)
        # The balancer hears about the old copy leaving only later.
        threading.Timer(0.5, change, (balancer.remove, old)).start()
        if method == "stop at once":
            old.tell("stop 0")
        elif method == "stop after a delay":
            old.tell("stop 1.0")
        old.process.wait(timeout=10)
        time.sleep(1)
        copies.append(new)

    running[0] = False
    for thread in clients:
        thread.join()
    for copy in copies[3:]:
        copy.tell("stop 0")
        copy.process.wait(timeout=10)
    total = sum(counts.values())
    print(f"{method:<20}{total:>6} requests  v1 {counts['v1']:>4}"
          f"  v2 {counts['v2']:>4}  failed {counts['failed']:>3}")


if __name__ == "__main__":
    if len(sys.argv) > 1:
        serve(int(sys.argv[1]), sys.argv[2])
    else:
        methods = "kill first", "stop at once", "stop after a delay"
        for method in methods:
            run(method)
            Copy.next_port += 10
```

One run on Windows. Counts vary from run to run and between systems:

```text
kill first             153 requests  v1  107  v2   30  failed  16
stop at once           429 requests  v1  263  v2  146  failed  20
stop after a delay     954 requests  v1  494  v2  460  failed   0
```

The same three lines in a Linux container showed 159, 45 and 0 failures. The totals and failure counts differ because Windows takes about two seconds to report a refused connection on the loopback address, so each thread makes fewer attempts.

**Kill first** fails in two ways: requests in flight die, and new ones go to a copy that is not listening yet. **Stop at once** has a readiness check and a graceful server, and still fails, only because of the half second in which the balancer does not know. **Stop after a delay** loses nothing: the old copy serves until the balancer has moved on. The delay of 1 s is longer than the 0.5 s lag. That inequality is the whole fix, and in a real system you must measure the lag or allow a generous margin.

### Judging canaries

`canary.py` computes how much traffic a comparison needs, then tries two decision rules on 2,000 pairs of groups, both for a new version that is no worse and for one with three times the errors. The **z score** is the difference between two error shares divided by the size of difference that chance alone would typically produce:

```python
import math, random


def needed(base, worse):
    """Requests per group to tell two error rates apart
    (two-sided 5% significance, 80% power)."""
    mean = (base + worse) / 2
    a = 1.96 * math.sqrt(2 * mean * (1 - mean))
    b = 0.8416 * math.sqrt(base * (1 - base) + worse * (1 - worse))
    return math.ceil((a + b) ** 2 / (worse - base) ** 2)


def z_score(bad_canary, bad_control, n):
    pooled = (bad_canary + bad_control) / (2 * n)
    if pooled == 0:
        return 0.0
    spread = math.sqrt(2 * pooled * (1 - pooled) / n)
    return (bad_canary - bad_control) / n / spread


def errors(rng, n, rate):
    return sum(rng.random() < rate for _ in range(n))


print("errors rise from   requests per group   time at 2 req/s")
for base, worse in [(0.005, 0.10), (0.005, 0.015), (0.005, 0.007)]:
    n = needed(base, worse)
    minutes = n / 2 / 60
    print(f"{base:.1%} to {worse:<5.1%}{n:>22,}{minutes:>14.1f} min")

rng = random.Random(1)
print("\nshare of 2,000 trials judged 'roll back'")
print(f"{'requests':>8}  {'rule':<16}"
      f"{'same version':>13}{'3x errors':>11}")
for n in (100, 1553):
    results = {}
    for name, rate in (("same", 0.005), ("bad", 0.015)):
        higher = significant = 0
        for _ in range(2000):
            canary = errors(rng, n, rate)
            control = errors(rng, n, 0.005)
            higher += canary > control
            significant += z_score(canary, control, n) > 1.96
        results[name] = higher / 2000, significant / 2000
    for i, rule in enumerate(("canary is higher", "z above 1.96")):
        print(f"{n:>8}  {rule:<16}{results['same'][i]:>13.1%}"
              f"{results['bad'][i]:>11.1%}")
```

```text
errors rise from   requests per group   time at 2 req/s
0.5% to 10.0%                    86           0.7 min
0.5% to 1.5%                  1,553          12.9 min
0.5% to 0.7%                 23,405         195.0 min

share of 2,000 trials judged 'roll back'
requests  rule             same version  3x errors
     100  canary is higher        27.3%      62.5%
     100  z above 1.96             0.0%       3.4%
    1553  canary is higher        45.4%      99.6%
    1553  z above 1.96             2.1%      82.6%
```

"Roll back if the canary is higher" sounds careful. It rejects a **good** version 27% to 45% of the time, so people learn to override it. The statistical rule rarely rejects a good version, but with 100 requests it catches a tripled error rate only 3% of the time: a green result there means nothing. With about 1,500 it catches 83%, still not all. A canary lowers risk; it does not remove it. Real tools add a fixed ceiling ("stop at once above 5% errors") for disasters, which needs far less traffic.

### A stable percentage rollout

Save this as `flags.py`:

```python
import hashlib, random


def bucket(flag, user):
    """A stable number from 0 to 9,999 for this flag and user."""
    digest = hashlib.sha256(f"{flag}:{user}".encode()).digest()
    return int.from_bytes(digest[:8], "big") % 10_000


def enabled(flag, user, percent):
    return bucket(flag, user) < percent * 100


users = [f"user{i}" for i in range(100_000)]
at5 = {u for u in users if enabled("new-checkout", u, 5)}
at20 = {u for u in users if enabled("new-checkout", u, 20)}
other = {u for u in users if enabled("new-search", u, 5)}
print(f"on at 5%:               {len(at5):>6}")
print(f"on at 20%:              {len(at20):>6}")
print(f"on at 5% but not at 20%:{len(at5 - at20):>6}")
print(f"in both 5% rollouts:    {len(at5 & other):>6}")

# A coin toss on every request: each user makes 20 requests.
rng = random.Random(3)
touched = mixed = 0
for _ in users:
    seen = [rng.random() < 0.05 for _ in range(20)]
    touched += any(seen)
    mixed += any(seen) and not all(seen)
print("\n5% of requests, 20 requests per user")
print(f"users who met the new code:  {touched / len(users):.1%}")
print(f"users who saw both versions: {mixed / len(users):.1%}")
```

```text
on at 5%:                 4944
on at 20%:               20059
on at 5% but not at 20%:     0
in both 5% rollouts:       263

5% of requests, 20 requests per user
users who met the new code:  64.1%
users who saw both versions: 64.1%
```

Nobody who had the feature at 5% lost it at 20%. The two flags overlap in 263 users, close to 5% of 5% (250), so different people go first. With a coin toss per request, nearly two users in three met the new code, and practically all of them also saw the old.

## Worked example: a new delivery-price rule

Checkout runs 12 copies at 200 requests a second, with a 99.9% SLO. A release changes how delivery is priced, and needs a new column. All figures are invented.

**1. Schema first, on its own.** Add the column, nullable, with no code change. Old code ignores it.

**2. Canary the code, still dark.** New code writes both the old and new fields and keeps using the old price. A flag `new-delivery-price` is off. One new copy starts first, run as a small separate deployment beside the 12, so it takes about 1/13 of the traffic, 15 requests a second. In 2 minutes it sees 1,800 requests, enough to notice errors rising from 0.5% to 1.5% against the other copies as control.

**3. Roll out the code.** A rolling update with `maxSurge: 3` and `maxUnavailable: 0` keeps all 12 available, with up to 15 existing. Each copy waits 5 s before closing, inside a 30 s grace period. The longest request takes 10 s, and 5 + 10 is less than 30.

**4. Release with the flag.** Staff first, then 1% of users, then 10%, 50%, 100%, with at least an hour and one quiet-and-busy cycle where it matters. The measures are errors, latency and **completed orders**, comparing flag-on with flag-off users.

**5. At 10%, orders drop for one region.** Turn the flag off. Within seconds everyone gets the old price. No deploy, no rollback. Orders placed with the new price stay, so someone decides whether to refund the difference.

**6. Contract much later.** After weeks at 100%, remove the flag and the old code, and only then the old column.

What is the worst case in budget terms? At 1% of users with every request failing, 2 requests a second fail. The month's budget at 200 requests a second is 518,400 failures, so it would take 72 hours to spend it all. That is burn rate 10, so the 6-hour page rule fires after about 3.6 hours. At 100% with no canary, the same bug spends it in 43 minutes.

## Trade-offs

| Choice | You gain | You pay |
|---|---|---|
| Containers | Same package everywhere | A build and registry to run |
| Orchestrator | Self-repair, rollouts | A complex system to operate |
| Blue-green | Instant switch back | Double capacity |
| Canary | Small blast radius | Time, traffic, measurement |
| Feature flags | Release without deploy | Branches, debt, testing |
| Small frequent releases | Easy to find the culprit | Needs automation first |

A single server with a few users does not need Kubernetes: a process manager, a health check and a tested rollback script are enough. A canary is of little use without traffic; a short stay in a test environment plus a flag may protect more.

## In real systems

**Kubernetes** defines rolling updates through [`maxSurge` and `maxUnavailable`](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/), keeps old revisions for manual rollback, and does not judge your application's behaviour. Automatic canary analysis has to come from something else.

**Google's SRE Workbook** frames a canary as a [comparison of canary and control](https://sre.google/workbook/canarying-releases/), and shows that a bug failing 20% of requests, seen by a 5% canary, costs a 1% overall error rate. It strongly advises running one canary at a time, so that signals do not mix.

**Cloudflare** and **CrowdStrike**, described above, both turned to staged or switchable configuration changes after outages.

**Knight Capital** is the older warning. The [SEC's order](https://www.sec.gov/files/litigation/admin/2013/34-70694.pdf) says that a technician did not copy new code to one of eight servers, that no second person reviewed the deployment, and that the new code reused a flag which on the eighth server still activated old, unused code. The firm lost more than $460 million in about 45 minutes. Three lessons: automate deployment and verify every target, never reuse a flag, and delete dead code.

## Common mistakes

**Shell-form entry point.** SIGTERM never arrives and every deploy kills requests.

**Closing the socket the instant SIGTERM arrives.** Requests still being routed there are refused.

**A grace period shorter than the longest request** plus the delay. Work is cut off.

**Trusting "rollout complete".** It means the Pods were ready, not that the answers are right.

**A canary with too little traffic.** It always passes.

**Deploying by mutable tag.** You cannot say what is running or return to it.

**Schema change and code change in one step.** Old copies fail at once, and rollback is impossible.

**Flags that never die.** Dead paths wait to be switched on.

## Exercises

### 1. Capacity and speed

A service has 20 copies with `maxSurge: 25%` and `maxUnavailable: 0`. How many copies can exist, and why might you choose 0?

<details><summary>Solution</summary>

Up to 25 exist and at least 20 are available. With `maxUnavailable: 0`, capacity never drops below normal, which matters if 20 copies are only just enough. The price is room on the machines for 5 more.

</details>

### 2. Change the lag

In `rolling.py`, change the balancer's lag from 0.5 to 2.0 seconds, leaving the delay at 1.0. Predict the third line.

<details><summary>Solution</summary>

The third method now fails requests: the old copy stops accepting after 1 s, and the balancer keeps choosing it for another second. Set the delay above the lag, for example `stop 2.5`, and the failures go to zero again. In production the lag varies, so leave a margin.

</details>

### 3. Plan a rename

An event field `amount` (in euros, decimal) must become `amount_cents` (integer). Producers and consumers deploy separately. Give the order of releases.

<details><summary>Solution</summary>

Producers add `amount_cents` and keep `amount`. Consumers switch to reading `amount_cents`, falling back to `amount` for old events still in the log. Once every consumer is updated and old events have expired or are handled, producers stop sending `amount`. The fallback is removed last. Each step can be rolled back on its own until the old field stops being sent.

</details>

### 4. Judge the result

A canary served 200 requests with 3 errors. The control served 3,800 with 19 errors. Should you roll back?

<details><summary>Solution</summary>

The canary's share is 1.5% and the control's 0.5%. It looks three times worse, but 200 requests normally give about 1 error, and 3 or more happen by chance about 8% of the time. This is far below the 1,500 or so needed to detect that difference. Do not decide yet: keep the canary longer or give it more traffic. If the errors are of a new kind, such as an exception that never appeared before, investigate at once whatever the statistics say.

</details>

### 5. Design it

A video-call service holds connections for an hour. Design its deploy.

<details><summary>Solution</summary>

A grace period of 30 s cannot cover an hour. Stop sending new calls to old copies, and leave them running until their calls end, up to a limit of, say, two hours, so old and new run side by side for that long (compatibility must hold that long). For urgent fixes, support moving a call: tell the client to reconnect to a new copy and restore the session. Canary by new calls, and compare dropped-call rate and audio quality.

</details>

## Check your understanding

```quiz
? A container built with `ENTRYPOINT python app.py` takes 10 seconds to stop and loses requests. What is happening?
% Debugging
- Python closes too slowly :: It never began closing.
+ A shell gets SIGTERM and keeps it :: Yes. The shell form wraps the program. Use the exec form.
- The image is too large to stop quickly :: Image size does not affect stopping.
- Docker always waits 10 seconds :: With a working handler it stopped in under a second.
! Which process is number 1?
@ containers

? Why deploy by digest and not by tag?
- A digest makes the image smaller :: It is only a name.
+ A tag can later point elsewhere :: Yes. A digest names exact content.
- Registries delete tags after a day :: They do not do so by default.
- Tags cannot be used by Kubernetes :: They can, which is the risk.
@ images

? A service's p99 rose after a CPU limit was lowered, though average CPU use is 40%. What is the likely cause?
% Debugging
+ Throttling during short bursts :: Yes. The average hides moments when the limit is hit and the process waits.
- The kernel is killing it for memory :: That would show as restarts, and the change was to CPU.
- The request was too high :: Requests affect placement, not throttling.
- Latency and CPU are unrelated :: Less CPU time means work waits longer.
@ resources

? A server stops accepting connections as soon as it gets SIGTERM. Deploys still cause errors. Why?
- SIGTERM arrives after the Pod is gone :: It arrives while the Pod is being removed.
+ Balancers still send requests for a moment :: Yes. Removal and SIGTERM run in parallel. Keep serving briefly first.
- The grace period is too long :: A long period does not refuse requests.
- Readiness probes restart it :: Readiness controls traffic, not restarts.
@ graceful shutdown

? A rolling update's new Pods never become ready. After ten minutes, what has Kubernetes done by default?
- Rolled back to the previous version :: It does not roll back by itself.
+ Marked the rollout as not progressing :: Yes. A person or a tool must act. Old Pods that remain keep serving.
- Deleted all old Pods :: maxUnavailable stops that.
- Restarted the whole Deployment from zero :: There is no such step.
@ rolling

? Which release method gets back to the old version fastest after everyone has moved?
+ Blue-green with blue still running :: Yes. Switch the traffic back.
- Rolling, by rolling again :: It replaces copies a few at a time.
- Recreate :: It has a gap in both directions.
- Contract of the schema :: That makes going back harder.
@ release methods

? A canary at 1% shows no extra errors after 5 minutes at 1 request a second. What does that show?
% Scenario
- The release is safe to roll out fully :: About 300 requests cannot reveal a small rise.
+ Little: only a huge failure would have shown :: Yes. Get more traffic or wait longer before trusting it.
- The control group is wrong :: Nothing suggests that.
- Errors are impossible for this version :: Rare paths may not have run.
@ canary analysis

? After the old column is dropped, a bug appears in the new code. What are the options?
% Scenario
= Rolling back the code will not work, since the old code needs the column. Fix forward: turn off a flag if one covers the faulty path, or release a corrected version. Restoring the column means restoring data from a backup or rebuilding it from the new column, and writes since the backup need care. This is why contracting comes long after the new code has proved itself.
@ schema compatibility

? Design challenge: you must enable a new ranking algorithm for 10% of users, raise it later, and switch it off in seconds. How?
% Design challenge
= Put both algorithms in the deployed code behind a flag. Decide by hashing the flag name and user ID into a fixed range and comparing with the percentage, so users keep their variant and raising the share only adds users. Keep the percentage in a flag service that servers refresh often, with a safe default when it is unreachable. Compare a user-level outcome between the groups, log the variant on requests, and remove the flag once decided.
@ feature flags
```

## Summary

- A **container** is a process with its own view (**namespaces**) and limits (**cgroups**), started from a layered **image**. It shares the host's kernel.
- An **orchestrator** runs a **control loop** from actual to desired state. **Requests** place a Pod; CPU **limits** throttle and memory limits kill.
- **Graceful shutdown** needs the exec form, a signal handler, a wait while routing catches up, and a grace period that covers it all.
- **Rolling**, **blue-green** and **canary** trade capacity, reach and speed of return. Judge canaries against a control, with enough traffic.
- **Feature flags** separate deploy from release. Hash users for a stable share, and delete old flags.
- Two versions always share data. Change schemas by **expand and contract**, and know where rollback ends.
- **Configuration** changes need the same staged rollout.

A system that is deployed safely can still be attacked. Protecting it begins with [security fundamentals](https://sanoy24.github.io/system-design-academy-site/security-basics/index.md).

## Mastery checklist

```checklist
I can explain image, layer, registry, tag and digest, and what namespaces and cgroups do
I can predict what happens when a container exceeds its CPU or memory limit
I can write a shutdown sequence that drops no requests and explain each wait
I can pick a release method from its capacity cost and way back
I can estimate the traffic a canary needs and say what it cannot catch
I can roll a feature out by percentage with a stable hash and remove it afterwards
I can plan a schema change and name the step after which rollback fails
```
