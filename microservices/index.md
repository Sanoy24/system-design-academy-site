# Microservices and When Not to Use Them

> Test whether a service is really independent, use Conway’s law, count the cost of each extra service, and recognise a distributed monolith.

Source: https://sanoy24.github.io/system-design-academy-site/microservices/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> Services let teams release alone, if the boundaries are right. You pay for the network, the operations and the testing in any case.

The online shop has grown to thirty developers, and last spring they cut their one program into five services: catalogue, stock, orders, payments and shipping. Each team would release on its own.

Today the Stock team wants to rename one field in a reply. They cannot release until the Orders team releases too, so both teams book a slot on Thursday evening. Placing an order now crosses the network three times. A fault that used to appear as one stack trace is now spread over five logs. The shop has five services, and it can still only change them together.

So what did they buy? This chapter is about what makes a service a **microservice**, what that costs every week, and how to tell whether the price is worth paying.

## What you will learn

By the end of this chapter you should be able to:

- Test whether a part of a system is really an independent service.
- Explain Conway's law, and use it when drawing service boundaries.
- Change an interface between two services without releasing them together.
- List the running costs that each extra service adds.
- Recognise a distributed monolith from its release history.
- Decide with measured numbers whether to split, stay, or merge back.

It builds on [bounded contexts](https://sanoy24.github.io/system-design-academy-site/ddd/index.md) and on [calls and messages between programs](https://sanoy24.github.io/system-design-academy-site/async-communication/index.md). The words monolith, partial failure and distributed monolith come from [chapter 1.7](https://sanoy24.github.io/system-design-academy-site/trade-offs/index.md#one-program-or-many).

## A food hall and a restaurant

A restaurant has one kitchen. The cooks share the fridges and the stoves. Passing a sauce to a colleague takes a second. Changing the menu means everyone agrees, and if the gas fails, nothing gets cooked.

A food hall has five stalls. Each has its own fridge, its own menu and its own staff. The noodle stall can change its recipes on Monday without asking anybody. If its fryer breaks, the other four keep serving.

The price is easy to see. Five fridges, five tills, five sets of cleaning. A meal that needs food from three stalls means three queues. And if the noodle stall cannot make any dish without walking to the sauce stall first, then you have paid for two stalls and got one slow kitchen.

The comparison is weak in one way. A customer in a food hall can see that a stall is closed. A program that calls a closed service may wait a long time and learn nothing.

## What makes a service a microservice

A **service** is a program that other programs use over the network. That alone says nothing about microservices. James Lewis and Martin Fowler describe the style as small services, each in its own process, [built around business capabilities and "independently deployable by fully automated deployment machinery"](https://martinfowler.com/articles/microservices.html). A **business capability** is something the business does, such as taking payment or shipping parcels. To **deploy** is to put a new version into the running system.

Three properties matter. Size is not one of them.

| Property | The test | If it is missing |
|---|---|---|
| Independent deployment | Can this team release today, alone? | Releases queue behind each other |
| Own data | Does only this service read and write it? | A table change breaks strangers |
| One owning team | Who is woken when it fails? | Nobody, or three teams arguing |

```mermaid
flowchart TB
  C["Catalogue<br/>team A"] --> CD[("Product data")]
  O["Orders<br/>team B"] --> OD[("Order data")]
  O -->|"reserve"| S["Stock<br/>team C"]
  S --> SD[("Stock data")]
  O -->|"charge"| P["Payments<br/>team D"]
  P --> PD[("Payment data")]
```

1. Each box is one program, owned by one team, with its own stored data.
2. Orders does not read the stock table. It asks Stock to reserve units, over the network.
3. Stock may rebuild its tables tonight. Orders cannot tell, because it only knows the messages Stock answers.
4. To keep the picture small, one arrow is missing. Orders reads the product name and price from Catalogue once, at the moment of purchase, and keeps its own copy in the order. [Data ownership](https://sanoy24.github.io/system-design-academy-site/service-data/index.md) treats such copies properly.

The three properties support each other. Without its own data, a service cannot deploy alone, because a schema change touches its neighbours. Without one owner, nobody can decide to release.

**Own data** does not require a separate database server. Separate schemas on one server, each with its own login, give ownership. They still share a machine that can fail for all of them.

### How small is small?

The word "micro" misleads. There is no useful limit in lines of code. Lewis and Fowler report a [wide range in practice](https://martinfowler.com/articles/microservices.html), from a team of about a dozen people for one service to half a dozen people looking after half a dozen services.

Better questions than "how many lines?" are these:

- **Can one team understand all of it?** If not, it may be too big for one owner.
- **Does a typical change stay inside it?** If most features touch three services, the cuts are in the wrong places, or there are too many.
- **Does it have a reason to exist that a colleague can state in one sentence?** "It takes payments" passes. "It handles the database access for orders" does not.

The usual starting candidate is a [bounded context](https://sanoy24.github.io/system-design-academy-site/ddd/index.md): an area where the words and rules hold together. Cutting finer than that tends to produce services that cannot do anything without each other.

## Conway's law

In April 1968 the magazine *Datamation* published Melvin Conway's paper *How Do Committees Invent?* Its [stated thesis](https://www.melconway.com/Home/Committees_Paper.html) is that "organizations which design systems (in the broad sense used here) are constrained to produce designs which are copies of the communication structures of these organizations." This is now called **Conway's law**.

The reason is practical. Two parts of a system that must fit together need their authors to agree on how. People who talk every day can agree on a detailed, shifting connection. People in different departments, who meet once a month, will settle on a narrow, formal one, or on none. The boundaries in the software settle where conversation is expensive.

Picture the shop organised by technical layer: a screen team, a server team and a database team. "Add gift wrapping" now needs all three, in order, with two handovers. You should expect the system to grow as three layers, whatever the diagram on the wall says.

Conway drew a further conclusion. "[The very act of organizing a design team means that certain design decisions have already been made](https://www.melconway.com/Home/Committees_Paper.html), explicitly or otherwise." The first design is almost never the best one, so it will need to change, and so, he wrote, "flexibility of organization is important to effective design."

### The inverse Conway manoeuvre

If structure follows communication, you can arrange the teams to get the structure you want. This is the **inverse Conway manoeuvre**: in Fowler's words, you ["deliberately alter the development team's organization structure to encourage the desired software architecture"](https://martinfowler.com/bliki/ConwaysLaw.html). For the shop, that means a payments team with its own screen, server and database skills, instead of three layer teams.

It has limits. Fowler warns that with an existing, rigid system, [changing the organisation is not an instant fix](https://martinfowler.com/bliki/ConwaysLaw.html): the new teams face old code that ignores their boundaries, and the mismatch adds friction. Teams that are reorganised while the software stays tangled have new meetings and the old coupling.

It also works in reverse as a warning. **Five services owned by one team of six** give you the costs of five programs without any of the independence, because one group was never going to coordinate less with itself. A service without a team of its own needs another reason, such as very different resource needs.

## Independent deployability

Independent deployment is the property that pays for everything else, and the easiest to lose. It means: **the new version of one service works with the versions of the others that are running now.**

Note the word "running". During a gradual release, the old and new versions of one service run side by side. After a failed release, you go back to the old one. So a change has to survive old caller with new server, new caller with old server, and data written by either.

### Which changes are safe

The rules for [API compatibility](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md) and [message schemas](https://sanoy24.github.io/system-design-academy-site/ordering-delivery/index.md#safe-and-unsafe-changes) apply here. Think about who reads what:

| Change | Safe? | Why |
|---|---|---|
| Server adds a reply field | Yes, if callers ignore unknown fields | Old callers never look |
| Server removes or renames a reply field | No | A caller may read it |
| Server demands a new request field | No | Old callers do not send it |
| A field keeps its name and changes meaning | No, and no tool notices | Cents read as euros |

A caller that takes only the fields it needs and ignores the rest is called a [**tolerant reader**](https://martinfowler.com/bliki/TolerantReader.html). It makes the first row safe. It does nothing for the others.

### Expand and contract

You will still need to rename and remove things. **Expand and contract**, also called parallel change, [splits an incompatible change into three phases: expand, migrate and contract](https://martinfowler.com/bliki/ParallelChange.html). For Stock renaming `available` to `units_free`:

```mermaid
flowchart TB
  E["1. Expand: Stock sends both fields"] --> M["2. Migrate: Orders reads the new one"]
  M --> W["3. Wait: every caller has moved"]
  W --> K["4. Contract: Stock drops the old field"]
```

1. **Expand.** Stock releases alone and sends `available` and `units_free`. Old callers carry on.
2. **Migrate.** Orders releases alone, whenever it likes. It reads `units_free`, and falls back to `available` in case Stock is rolled back.
3. **Wait.** This is the step that gets skipped. You need proof that nobody reads the old field: a list of callers, and a measurement of which versions still run. A forgotten nightly report is a caller too.
4. **Contract.** Stock removes `available`. From now on, rolling Orders back to the old code breaks it.

One risky release on a shared evening has become three or four dull releases on any day. The price is time and a temporary duplicate that somebody must remember to delete.

A **contract test** helps with step 3: the caller writes down which requests it sends and which reply fields it needs, and the server's build checks every new version against that. This is often called [consumer-driven contracts](https://martinfowler.com/articles/consumerDrivenContracts.html). It only covers callers that wrote a contract. [Service communication](https://sanoy24.github.io/system-design-academy-site/service-communication/index.md) returns to contracts.

## What every extra service costs

Fowler calls this the **microservice premium**. His advice is blunt: ["don't even consider microservices unless you have a system that's too complex to manage as a monolith."](https://martinfowler.com/bliki/MicroservicePremium.html) The premium is paid every week, on six bills.

**1. Deployment.** Each service needs its own build, tests, release pipeline, configuration, secrets and rollback. Five services, three environments each, is 15 running copies to keep current, before counting spares. A library with a security fix is now five upgrades and five releases. [Shipping safely](https://sanoy24.github.io/system-design-academy-site/safe-delivery/index.md) covers containers and release methods.

**2. Observability.** **Observability** is the ability to tell from outside what a system is doing. One program gives you one log and one stack trace. Five services need logs collected in one place, an identifier that travels with each request, measurements per service and [tracing](https://sanoy24.github.io/system-design-academy-site/observability/index.md) to see the path of one request. Without these, "checkout is slow" has five suspects and no evidence.

**3. Testing.** Within one program, one test run checks the version you will ship. With services, the versions that meet in production were built at different times. Ten services, each possibly on its old or new version, give 2¹⁰ = **1,024** combinations. You cannot test them all. You test each service alone, test each connection with contracts, keep a few end-to-end tests for the paths that earn money, and watch carefully after each release.

**4. Version compatibility.** Every change to an interface needs the care of the previous section, for ever. A rename that an editor does in seconds inside one program becomes several releases over days.

**5. Local development.** A developer who could start the shop with one command now needs five programs, their databases and a broker. Teams end up with stand-ins for other services, which drift from the real ones, or with a shared test environment where one team's broken build stops everyone.

**6. On-call.** **On-call** means being the person who must respond when production breaks, at any hour. Services do not automatically need more people, but separate ownership does: a team that runs its own service around the clock needs enough members to share the nights. Google's site reliability book works out a [minimum of eight engineers for a single-site team](https://sre.google/sre-book/being-on-call/), with two people on call at once and a cap on how much of their time it takes. Your rules may differ. Four two-person teams cannot each run a humane 24-hour rota.

To these add the runtime costs that [chapter 1.7](https://sanoy24.github.io/system-design-academy-site/trade-offs/index.md#what-a-network-call-costs) worked out: each hop adds latency, a chain of required services multiplies their availability down, and there is [no single database transaction](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md) across two services.

### What you need before you start

Fowler lists three abilities that a team should have [before using microservices](https://martinfowler.com/bliki/MicroservicePrerequisites.html): **rapid provisioning** (a new server in hours), **basic monitoring** (technical problems and business ones, such as a drop in orders) and **rapid application deployment** to test and production. If releasing the monolith takes a week of manual steps, splitting it gives you that week several times over. Fix the release first. It helps either way.

## The distributed monolith, and its signs

A **distributed monolith** is a set of services that cannot change, deploy or survive independently. It has both bills: the network costs of distribution and the coordination costs of one program.

| Sign | What it shows |
|---|---|
| Releases of A regularly require releasing B | The interface is not compatible across versions |
| Two services read and write the same tables | No data ownership |
| A shared library of business rules forces joint upgrades | One program, copied |
| One request needs a long chain of calls to succeed | No independence at run time |
| Developers need everything running to change anything | Boundaries do not hold |
| Most features need tickets for several teams | Cuts do not match the business |

One sign alone may be an accident. Several together mean the boundaries are wrong. The cures are, in order of cost: make the interface compatible, move the misplaced logic or data to its owner, turn a synchronous call into an [event or message](https://sanoy24.github.io/system-design-academy-site/event-driven/index.md) where the answer is not needed now, or **merge the two services**. Merging is a normal design move and no disgrace.

A shared technical library, for logging say, is fine. A shared library containing the rules for what an order may cost is the problem: when the rule changes, every holder must be rebuilt and released together.

## Deciding with numbers

"Should we split off payments?" is hard to argue and fairly easy to estimate. Compare what the split would save each week with what it would cost each week.

1. **Measure the pain.** Over a month, record the hours the team lost waiting for other people's releases, rolling back because of others' changes, or queuing for a shared test environment. Ask also whether one part needs far more machines, or must survive the others' failures.
2. **Ask whether something cheaper removes it.** Faster tests, release automation, or [firm module boundaries](https://sanoy24.github.io/system-design-academy-site/monoliths-modularity/index.md) with feature switches often remove most of the waiting.
3. **Estimate the premium** from the six bills, in hours per week, plus the one-off hours to split.
4. **Compute payback**: one-off hours divided by weekly net saving. A negative net saving never pays back.
5. **Write down what would prove you wrong**, such as "release waiting has not halved after three months".

The estimates will be rough. They still turn "microservices are modern" into "we lose 40 hours a week waiting, and expect to win most of it back for 12 hours of extra work", which can be checked. The worked example runs these numbers.

## Build it

Two programs show the two ideas that are easiest to say and hardest to believe: one rename can force two teams to release together, and release history tells you who is really independent.

### One rename, four release plans

Save this as `deploy.py`. It runs Stock and Orders as **two separate processes**, each listening on its own port, with no shared memory or files. "Releasing" a service stops that one process and starts a new version. The other keeps running. After each release, the program places one order.

```python
import json, subprocess, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.request import urlopen

PORTS = {"stock": 7281, "orders": 7282}

# What the Stock service sends, in each of its releases
STOCK = {
    "old":  {"available": 7},
    "both": {"available": 7, "units_free": 7},
    "new":  {"units_free": 7},
}

# How the Orders service reads it, in each of its releases
ORDERS = {
    "old":     lambda r: r["available"],
    "lenient": lambda r: r.get("available", 0),
    "strict":  lambda r: r["units_free"],
    "either":  lambda r: r["units_free"] if "units_free" in r
                         else r["available"],
}


def url(service, path):
    return f"http://127.0.0.1:{PORTS[service]}{path}"


def get(address):
    with urlopen(address, timeout=2) as reply:
        return json.load(reply)


def serve(service, version):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            status = 200
            if self.path == "/stop":
                body = {"stopping": True}
            elif service == "stock":
                body = STOCK[version]
            else:
                try:
                    units = ORDERS[version](get(url("stock", "/")))
                    body = {"result": "accepted" if units > 0
                            else "out of stock"}
                except KeyError as missing:
                    status = 500
                    body = {"result": f"no field {missing}"}
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            if self.path == "/stop":
                self.server.stopping = True

        def log_message(self, *args):
            pass

    address = ("127.0.0.1", PORTS[service])
    server = ThreadingHTTPServer(address, Handler)
    server.stopping = False
    server.timeout = 0.05
    while not server.stopping:
        server.handle_request()
    server.server_close()


running = {}


def stop(service):
    get(url(service, "/stop"))
    running.pop(service).wait(timeout=10)


def deploy(service, version):
    """Release ONE service. The other one keeps running untouched."""
    if service in running:
        stop(service)
    running[service] = subprocess.Popen(
        [sys.executable, __file__, service, version])
    for _ in range(100):
        if running[service].poll() is not None:
            break               # it exited: is the port taken?
        try:
            if service == "stock":
                get(url("stock", "/"))
            else:
                urlopen(url("orders", "/"), timeout=2).close()
            return
        except HTTPError:
            return              # it is up, even if it answers 500
        except URLError:
            time.sleep(0.05)
    raise RuntimeError(f"{service} did not start")


def order():
    try:
        return "200 " + get(url("orders", "/"))["result"]
    except HTTPError as error:
        return f"{error.code} " + json.load(error)["result"]


def plan(title, stock, orders, releases):
    print(title)
    deploy("stock", stock)
    deploy("orders", orders)
    state = {"stock": stock, "orders": orders}

    def show(what):
        print(f"  {what:<15} stock={state['stock']:<4}"
              f" orders={state['orders']:<7} {order()}")

    show("start")
    for service, version in releases:
        deploy(service, version)
        state[service] = version
        show(f"release {service}")
    for service in list(running):
        stop(service)


if __name__ == "__main__":
    if len(sys.argv) == 3:
        serve(sys.argv[1], sys.argv[2])
    else:
        plan("A. Rename the field, release Stock first",
             "old", "old", [("stock", "new")])
        plan("B. Rename the field, release Orders first",
             "old", "old", [("orders", "strict")])
        plan("C. Same as A, but Orders assumes 0 if missing",
             "old", "lenient", [("stock", "new")])
        plan("D. Expand, migrate, contract",
             "old", "old", [("stock", "both"), ("orders", "either"),
                            ("stock", "new"), ("orders", "old")])
```

Run `python deploy.py`:

```text
A. Rename the field, release Stock first
  start           stock=old  orders=old     200 accepted
  release stock   stock=new  orders=old     500 no field 'available'
B. Rename the field, release Orders first
  start           stock=old  orders=old     200 accepted
  release orders  stock=old  orders=strict  500 no field 'units_free'
C. Same as A, but Orders assumes 0 if missing
  start           stock=old  orders=lenient 200 accepted
  release stock   stock=new  orders=lenient 200 out of stock
D. Expand, migrate, contract
  start           stock=old  orders=old     200 accepted
  release stock   stock=both orders=old     200 accepted
  release orders  stock=both orders=either  200 accepted
  release stock   stock=new  orders=either  200 accepted
  release orders  stock=new  orders=old     500 no field 'available'
```

Read it plan by plan.

- **A and B** fail in opposite orders. No order of release works, so the two must go out at the same instant. That is lockstep deployment, and these two "services" are one unit.
- **C is the worst one.** Nothing crashes. Every reply is `200`, error graphs stay flat, and the shop sells nothing, because a missing field was read as zero. Invented defaults hide broken contracts.
- **D** works at every step, each release touching one service.
- **The last line of D** is the price of contracting. Once `available` is gone, rolling Orders back to its old code fails. Contract only after you no longer expect to go back that far.

The program restarts a service while nobody is calling it. A real system also has to replace running copies without dropping requests, which [safe delivery](https://sanoy24.github.io/system-design-academy-site/safe-delivery/index.md) explains.

### Who really releases alone?

Save this as `coupling.py`. It takes a list of releases, here example data, and asks how often two services went out together. In a real team, build the list from the deployment history, counting services released for the same change.

```python
from itertools import combinations

# Example release log: the services that went out in each release,
# oldest first. In real life, build this from your deployment history.
LOG = """
catalogue
orders stock
payments
orders stock
catalogue
orders stock shipping
payments
orders
catalogue
orders stock
shipping
payments
orders stock
catalogue
orders stock payments
catalogue
shipping
orders stock
catalogue
payments
"""

releases = [set(line.split()) for line in LOG.strip().splitlines()]
services = sorted(set().union(*releases))


def count(*names):
    return sum(set(names) <= release for release in releases)


print("service     releases  alone")
for name in services:
    alone = sum(release == {name} for release in releases)
    print(f"{name:<12}{count(name):>8}{alone:>7}")

print("\npair                  together  share  verdict")
rows = []
for a, b in combinations(services, 2):
    both = count(a, b)
    if both:
        share = both / min(count(a), count(b))
        rows.append((share, both, f"{a} + {b}"))
for share, both, pair in sorted(rows, reverse=True):
    verdict = "look closer" if share > 0.5 else "ok"
    print(f"{pair:<22}{both:>8}{share:>6.0%}  {verdict}")
```

Run `python coupling.py`:

```text
service     releases  alone
catalogue          6      6
orders             8      1
payments           5      4
shipping           3      2
stock              7      0

pair                  together  share  verdict
orders + stock               7  100%  look closer
shipping + stock             1   33%  ok
orders + shipping            1   33%  ok
payments + stock             1   20%  ok
orders + payments            1   20%  ok
```

The **share** is the number of joint releases divided by the releases of whichever service releases less often. Catalogue always went out alone. **Stock never did**: all 7 of its releases included Orders. Whatever the diagram says, Orders and Stock behave like one unit joined by a network.

The threshold of 50% is a choice, not a standard. The number is a prompt to read those changes, because two services can share a release by habit, on a fixed release day, without depending on each other.

## Worked example

Suppose the thirty developers from the opening had kept one program, and now ask which part, if any, to take out. They measured a month of waiting and estimated the premium of one extra service at 12 hours a week, plus 240 hours to do a split.

Save this as `decide.py`. Every number in it is an example.

```python
# Every number below is an example. Measure your own.
# Hours of developer time per week, unless the name says otherwise.

# Extra work that one more service brings, every week
running_cost = {
    "pipeline and upgrades": 4,
    "on-call and alerts": 3,
    "debugging across services": 3,
    "keeping versions compatible": 2,
}
SETUP_HOURS = 240          # one-off work to do the split


def judge(name, developers, hours_waiting_each):
    saved = developers * hours_waiting_each
    cost = sum(running_cost.values())
    net = saved - cost
    line = f"{name:<26}{saved:>5}{cost:>6}{net:>5}  "
    if net <= 0:
        print(line + "never pays back")
    else:
        weeks = SETUP_HOURS / net
        print(line + f"pays back in {weeks:.0f} weeks")


print("candidate                 saved  cost  net")
judge("payments, waits 3 h", developers=6, hours_waiting_each=3)
judge("payments, waits 1 h", developers=6, hours_waiting_each=1)
judge("shipping, waits 2 h", developers=4, hours_waiting_each=2)
judge("catalogue, waits 5 h", developers=8, hours_waiting_each=5)
```

Run `python decide.py`:

```text
candidate                 saved  cost  net
payments, waits 3 h          18    12    6  pays back in 40 weeks
payments, waits 1 h           6    12   -6  never pays back
shipping, waits 2 h           8    12   -4  never pays back
catalogue, waits 5 h         40    12   28  pays back in 9 weeks
```

The model is generous to splitting: it assumes the split removes **all** the waiting. Now decide case by case.

**Catalogue.** Eight developers each lose 5 hours a week. It is also read far more than anything else, so it can gain from running more copies than the rest, and if its search crashes, checkout should survive. Payback in 9 weeks, and two further reasons. **Split it first.**

**Payments.** At 3 hours each, payback takes 40 weeks. If the split removes only two thirds of the waiting, the saving is 12 hours, equal to the cost, and it never pays back. On time alone this is too thin. A different reason could still carry it: keeping card data in a small, separately audited program. That is a requirement, so write it down as one rather than hiding it in the hours. **Not yet.**

**Shipping.** Four developers lose 2 hours. **Stay.** Make it a clean module, so that a later split is cheap.

**Orders and Stock.** `coupling.py` showed they change together. **Do not separate them.** Placing an order and reserving stock can then stay one database transaction.

The result is not "microservices" or "a monolith". It is one program with most of the shop in it, and one service beside it. Then check the prediction: after three months, how much waiting is left in the catalogue team, and what did the new service really cost?

## Trade-offs

| Shape | Good at | Pays with | Suits |
|---|---|---|---|
| Monolith with modules | Simple releases, transactions, tests | One release train, one failure domain | Most new and mid-sized systems |
| Monolith plus workers | Isolating slow background work | A queue to run | Email, images, reports |
| A few services | Freeing the parts that hurt | The premium, a few times | Some teams blocked, others fine |
| Many microservices | Many teams releasing alone | Platform staff, the premium many times | Large organisations |

A **failure domain** is the set of things that go down together.

**What services really give you**, when the three properties hold: a team releases without booking anyone, one part can run on more or bigger machines, a crash or memory leak stays in one process, and a boundary is enforced by the network where discipline might have slipped.

**What they do not give by themselves.** A crash stays contained only if callers cope with it, using deadlines and [circuit breakers](https://sanoy24.github.io/system-design-academy-site/containing-failure/index.md). Otherwise [one slow service takes the rest down](https://sanoy24.github.io/system-design-academy-site/async-communication/index.md#how-one-slow-service-takes-the-others-down). Scaling helps only if the split part was the bottleneck, and ten services writing to one overloaded database scale nothing.

**When not to use them.** One or two teams. A new product whose boundaries are still guesses. No automated releases or monitoring. Features that constantly cross the proposed cut. Data that must change together correctly, such as a ledger. In all of these, keep one program and spend the effort on its [internal structure](https://sanoy24.github.io/system-design-academy-site/monoliths-modularity/index.md).

## In real systems

These are single organisations with their own pressures. None of them proves which shape is better.

**Uber** reported [around 2,200 critical microservices](https://www.uber.com/blog/microservice-architecture/) in 2020. The company kept the gains, such as independent deployment and clear ownership, and also reported the costs: to find one root cause, "engineers had to work through around 50 services across 12 different teams", and it warned that services which look independent can end up having to be deployed together. Its answer was to group services into larger **domains** with a defined entry point, so that others deal with a domain and not with each service inside it.

**SoundCloud** split a large Ruby application without rewriting it. A [big-bang refactoring had hurt them before](https://developers.soundcloud.com/blog/building-products-at-soundcloud-part-1-dealing-with-the-monolith), so they stopped adding anything new to the old program, built new features as services, and moved old code out when a feature needed large changes anyway. That gradual route is the [strangler pattern](https://sanoy24.github.io/system-design-academy-site/strangler/index.md).

**Istio**, a tool for managing traffic between services, merged its own control components into one program called `istiod`. The project's [explanation](https://istio.io/latest/blog/2020/istiod/) is a good checklist: the components were usually run by a single team, they were always released at the same version at the same time, and there was little value in scaling them separately. The reasons for microservices did not apply.

**Amazon Prime Video** wrote in 2023 about **one audio and video quality monitoring service**, not about all of Prime Video. Built from separate serverless components, it [hit a hard scaling limit at around 5% of the expected load](https://web.archive.org/web/2023/https://www.primevideotech.com/video-streaming/scaling-up-the-prime-video-audio-video-monitoring-service-and-reducing-costs-by-90), and it cost too much. The two most expensive operations were the orchestration workflow and passing data between the components. Moving the components into one process cut that service's infrastructure cost by over 90%. The lesson is narrow and useful: do not put a network between steps that exchange a lot of data.

**Segment**, whose [merge of more than 140 services back into one](https://www.twilio.com/en-us/blog/developers/best-practices/goodbye-microservices/) appeared in chapter 1.7, also reported what it gained. It counted 32 improvements to its shared libraries while the old design was in place, and 46 one year later. These are its own counts, with no control group, so read them as a sign and not as proof.

## Common mistakes

**Splitting by technical layer.** A "database service", a "logic service" and a "web service" means every feature touches all three.

**Splitting before the boundaries are known.** Moving a function between modules takes an afternoon. Moving it between services means interfaces, data migration and two teams. Fowler's [MonolithFirst](https://martinfowler.com/bliki/MonolithFirst.html) argument rests on this.

**Sharing the database "for now".** The tables become an interface that nobody versioned and everybody depends on. "For now" often lasts years.

**Reading a missing field as zero or empty.** As plan C showed, it turns a loud failure into wrong business results with a healthy status code.

**Releasing everything together because it is safer.** It feels careful, and it guarantees that compatibility is never tested, until a partial rollout or a rollback tests it in production.

**One service per noun.** A product service, a price service and a picture service, all needed to draw one page, form a chain with no independence.

**Counting services as progress.** The goal is teams that can change their part safely. Fewer services can meet it better.

## Exercises

### 1. Is it independent?

For each, say which of the three properties is missing. (a) Shipping reads the orders table directly. (b) The same six people own all five services, and release them together every Friday. (c) Payments has its own repository, database and team, but every release of it needs a new release of Orders.

<details><summary>Solution</summary>

- **(a)** Own data. Orders can no longer change that table alone, so it also loses independent deployment.
- **(b)** No separate ownership, and no independent deployment in practice. The services may be *able* to deploy alone, but nothing forces or checks compatibility. One team might do better with one program.
- **(c)** Independent deployment. Separate repositories and databases do not help if the interface is not compatible across versions.

</details>

### 2. Plan the change

Orders calls `POST /charges` on Payments with `{"amount": 1999}`, in cents. Payments must now require a `currency` field. Both services deploy on different days. Write the releases in order, and say what can be rolled back after each.

<details><summary>Solution</summary>

1. **Expand.** Payments accepts an optional `currency` and assumes the old currency when absent. The assumption is safe here because it is what the old requests always meant. Either service can be rolled back.
2. **Migrate.** Orders sends `currency`. It can be rolled back, since Payments still accepts requests without it. Rolling Payments back is now safe only if its old version ignores a field it does not know.
3. **Wait** until Payments' measurements show no request without `currency`, including retries of old requests and rarely run jobs.
4. **Contract.** Payments requires the field. Rolling Orders back past step 2 would now fail.

Payments must go first in step 1. If Orders sent the new field first, a strict old server might reject an unknown field.

</details>

### 3. Break the program

In `deploy.py`, add a fifth plan: start with `stock="both"` and `orders="either"`, then release Stock back to `"old"`. Predict the result. Then predict what happens if Orders is `"strict"` instead.

<details><summary>Solution</summary>

Add:

`plan("E. Roll Stock back", "both", "either", [("stock", "old")])`

With `either`, the order is still **accepted**: Orders falls back to `available`. With `"strict"` it **fails with a 500**, no field `'units_free'`. This is why the migrating caller keeps the fallback: the server's rollback is a real event, and the caller must survive it.

</details>

### 4. Count the combinations

A shop has 8 services. During a release, a service may be on its old or new version. How many combinations of versions exist, and how many pairs of services are there? Which number would you base your testing on, and why?

<details><summary>Solution</summary>

Combinations: 2⁸ = **256**. Pairs: 8 × 7 / 2 = **28**, and fewer that really call each other.

Base testing on the connections that exist: for each, the caller against the old and new server, checked by contracts. That relies on services interacting only through those connections. Behaviour that needs three particular versions at once would slip through, which is a reason to keep changes small and watch each release.

</details>

### 5. Design challenge: split or not?

A company of 12 developers in two teams runs a ticket-selling site as one program. Twice a year, a famous concert goes on sale and the seat-selection page gets 50 times its normal traffic, which slows the whole site, including account pages and the staff's admin tools. A release takes 20 minutes and nobody complains about waiting. What do you propose?

<details><summary>Solution</summary>

The pain is **load isolation**, not team coordination, so the case for many services is weak.

First, cheaper moves: run more copies of the whole program before a sale, cache what does not change, and limit or queue visitors. Or run the **same program twice**, with one group of copies receiving only sale traffic and another the rest. This needs no code split, though both still share the database.

If that is not enough, extract **seat reservation** as one service with its own data, because it has a different load and a strict correctness rule. Keep seats and reservations together in it. Do not split accounts, admin and email into services as well.

Say what you would measure in a load test before the next sale: whether the other pages stay fast while the sale runs.

</details>

## Check your understanding

```quiz
? Stock and Orders have separate repositories and pipelines, but each release of Stock has needed an Orders release for three months. What best describes this?
% Scenario
+ They are one deployable unit joined by a network :: Right. Independence is judged by what has to be released together, not by where the code lives.
- They are good microservices, since they have separate pipelines :: A separate pipeline is useless if both must run at the same time.
- They need a faster network between them :: Latency does not cause joint releases.
- They should share one database to stay in step :: That adds a second coupling and removes data ownership.
@ distributed monolith

? A server renames a reply field. Releasing the server first breaks old callers. Does releasing the caller first fix it?
% Debugging
- Yes, the caller will be ready when the server changes :: The new caller reads a field the old server does not yet send.
+ No, unless the caller can read both names :: Yes. Without a transition state, no release order works.
- Yes, if both releases happen on the same day :: Between them there is still a mismatched pair, and a rollback recreates it.
- No, because renaming is impossible between services :: It is possible in stages, with expand and contract.
@ compatibility

? In which order does expand and contract change a reply field?
% Recall
- Remove the old field, add the new one, move callers :: Callers would break at the first step.
- Move callers, add the new field, remove the old one :: Callers cannot read a field that is not sent yet.
+ Add the new field, move callers, remove the old one :: Right. Old and new exist together while callers move.
- Add the new field, remove the old one, move callers :: Callers still reading the old field would fail.
@ expand and contract

? After a release, checkout answers 200 to every request but no order succeeds. The callee renamed `available`. What is the likely bug?
% Debugging
- The callee is down :: A down service would cause errors or timeouts, not successful replies.
+ The caller reads the missing field as zero :: Yes. A default turned a broken contract into a normal-looking business answer.
- The load balancer is caching errors :: Nothing here points to a cache, and the replies are not errors.
- The database transaction was rolled back :: The stated change was the field name, which explains the result by itself.
@ compatibility

? What does Conway's 1968 paper claim?
- Small teams always write better software than large ones :: The paper is about the shape of designs, not their quality by team size.
+ A design copies the communication structure of its organisation :: Right. That is the stated thesis.
- A system needs one service for each team member :: The paper says nothing about services per person.
- The first design of a system is usually the best one :: Conway argued the opposite, which is why organisations need flexibility.
@ Conway's law

? A company wants independent checkout releases, but has a screen team, a server team and a database team. What does the inverse Conway manoeuvre suggest?
% Design
- Add a fourth team to coordinate the other three :: That adds a handover and keeps the layers.
- Create a service for each of the three layers :: This copies the current structure and keeps every feature crossing all three.
+ Form a checkout team with all three skills :: Yes. The teams are shaped like the structure that is wanted, though existing code will not follow at once.
- Ask the three teams to meet more often :: More meetings may help delivery, but the boundaries stay where they are.
@ Conway's law

? A new company has four developers and a product idea that changes weekly. A founder asks for twelve services. What is the strongest objection?
% Judgement
- Twelve programs cannot run on one cloud account :: There is no such limit at this size.
+ The boundaries are guesses, and moving them across services is costly :: Right. They would pay the premium and still have to redraw the cuts.
- Microservices cannot be written by fewer than eight people :: Nothing forbids it. The question is whether it pays.
- A monolith is always faster than services :: Services do add network calls, but speed is not the main risk for a product that changes weekly.
@ when not to

? Ten services may each be running an old or new version during releases. How do you keep testing affordable?
= Do not try to test all 1,024 combinations. Test each service alone, check each real connection with contract tests against old and new versions, keep a few end-to-end tests for the most important paths, release one service at a time and watch it, with a way to go back.
! Count connections, not combinations.
@ testing
% Short answer

? Which finding argues most strongly for extracting one part into its own service?
% Judgement
- Its code is hard to read :: Splitting a tangle gives a tangle with network calls. Clean it up first.
- It changes in the same release as two other parts :: That argues for keeping them together.
+ It needs far more machines and must not take checkout down :: Yes. Two concrete needs that a separate program can serve.
- Another well-known company runs it as a service :: Their pressures and staff may be nothing like yours.
@ deciding

? Name three costs that a second service adds even when no user traffic increases.
= Any three of: its own build and release pipeline; monitoring, logs and alerts; on-call responsibility; keeping the interface compatible across versions; contract and end-to-end testing; a harder local development setup; library and security upgrades done twice.
@ running costs
% Short answer
```

## Summary

- A **microservice** is defined by three properties more than by size: it can be **deployed alone**, it **owns its data**, and **one team** owns it.
- **Conway's law** says designs copy the communication structures of the organisations that make them. The **inverse Conway manoeuvre** shapes teams to get an architecture, and does not rewrite old code by itself.
- Independence depends on **compatible changes**. Use tolerant readers, **expand and contract**, and contracts. Never invent a default for a missing field that matters.
- Every service pays a **premium**: deployment, observability, testing, versions, local development and on-call, plus network latency and partial failure.
- A **distributed monolith** pays for distribution and gets no independence. Release history shows it.
- **Decide with numbers**: measured pain against estimated running cost, after trying cheaper fixes. Merging services is a legitimate outcome.

The shop has decided to run its catalogue as a separate service, in several copies that come and go as machines are replaced. So a new question appears that a monolith never had to ask: how does Orders find out where Catalogue is right now? [Service discovery and communication](https://sanoy24.github.io/system-design-academy-site/service-communication/index.md) answers it.

## Mastery checklist

```checklist
I can test a proposed service for independent deployment, data ownership and a single owner.
I can explain Conway's law and what the inverse manoeuvre can and cannot do.
I can plan an incompatible interface change as separate releases, and say what each can roll back.
I can explain why reading a missing field as zero is dangerous.
I can list the running costs of one more service without looking.
I can find signs of a distributed monolith in a release history and a design.
I can estimate the payback of a split and name what would prove the estimate wrong.
I can give a situation where merging two services is the right choice.
```
