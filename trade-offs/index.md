# Architectural Trade-offs: Monolithic or Distributed

> How to state a trade-off precisely, compare options against requirements instead of fashion, and write a decision record others can follow.

Source: https://sanoy24.github.io/system-design-academy-site/trade-offs/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> Every design gains something and pays for it. Say what you gain, what it costs, and when the exchange is worth it.

A team of six runs an online shop as one program. A new developer joins and says, "This should really be microservices. Each team could release on its own, and a crash in one part would not take down the rest." An older developer replies, "Then every function call becomes a network call, and we get to debug across twelve programs at night."

Both of them are right. That is the uncomfortable part. If one were simply wrong, you could look up the answer. Instead someone has to choose, knowing that either choice gives something up, and someone else will ask in two years why it was done that way.

## What you will learn

This chapter closes Part 1. It is about deciding when every option has a price, and it uses the biggest such decision most teams face as its example.

By the end you should be able to:

- State a **trade-off** precisely: what you gain, what you pay, and under which conditions.
- Compare options against requirements instead of against fashion.
- Explain what a **monolith** and a **distributed application** are, and what changes when a call crosses a network.
- Decide which of the two fits a given situation, and say what would change your mind.
- Write a **decision record** that a stranger can understand a year later.

You need [Scalability](https://sanoy24.github.io/system-design-academy-site/scalability/index.md) and [Availability and Reliability](https://sanoy24.github.io/system-design-academy-site/reliability-basics/index.md). This chapter introduces the monolith question only. [Part 7](https://sanoy24.github.io/system-design-academy-site/monoliths-modularity/index.md) treats it in depth, with how to draw the boundaries and how to move from one shape to the other.

## Packing for a walk

You are packing a bag for three days in the hills. A tent is safer than a sheet of plastic, and heavier. A stove gives hot food, and needs fuel. A second pair of boots would be nice, and you will leave it at home.

No bag is the best bag. The best one for August is wrong for January. You choose by asking about *this* walk: how cold, how long, how far from help. And you notice that most items protect against one trouble by making another slightly worse, because weight tires you.

Good walkers also remember why they packed something. "The heavy coat, because last time the forecast was wrong." When the conditions change, they can tell which items to drop.

Where this stops being true: you repack a bag in ten minutes. Some choices in software take months to undo, such as how data is split between programs. Spend your care according to how hard a choice is to reverse.

## What a trade-off is

A **trade-off** is a choice where getting more of one good thing means accepting less of another, or paying more.

You have met several already:

| Choice | You gain | You pay |
|---|---|---|
| Keep state in a database instead of memory | It survives and is shared | An extra trip on every request |
| Scale out instead of up | A higher ceiling, and spares | A load balancer and stateless servers |
| Add a standby | Less downtime | Money, and a failover that must work |
| Use a short timeout | Failures noticed sooner | Healthy but slow servers judged dead |

"Use a cache, it is faster" is not yet a trade-off statement. A useful one has three parts: **what you gain, what you pay, and when the exchange is worth it**. "A cache will cut most reads from the database, at the price of sometimes showing data up to a minute old, which is fine for a product description and not for an account balance."

### A way to decide

Good decisions follow from the requirements of [chapter 1.3](https://sanoy24.github.io/system-design-academy-site/requirements/index.md), not from the options.

```mermaid
flowchart TB
  A["1. Problem,<br/>in numbers"] --> B["2. Qualities<br/>that matter"]
  B --> C["3. Two or more<br/>options"]
  C --> D["4. Gains and<br/>costs of each"]
  D --> E["5. Choose and<br/>record why"]
  E --> F["6. What would<br/>change it"]
```

1. Say what is wrong or needed, with figures where you have them.
2. Pick the two or three **quality attributes** that matter most here. If everything is top priority, nothing is.
3. Find at least two real options. "Do nothing" often deserves to be one.
4. For each, write what it costs as honestly as what it gives.
5. Choose, and record the reason.
6. Say which new fact would make you look again.

Some people score options in a table, giving each quality a weight. It can help a group see where they disagree. But the totals are only the guesses you put in, so do not let a sum of 37 against 35 decide for you.

It also helps to ask of any decision: **how hard is it to undo?** A choice of library behind a small interface can be changed in a week, so decide quickly and learn. Splitting one database into several may take a year to reverse, so go slowly.

## One program or many

### The monolith

A **monolith** is an application built, tested and released as **one unit**. Its features call each other as ordinary functions inside one running program, and they usually share one database.

"Monolith" does not mean one machine. You can run ten copies behind a load balancer. It does not mean messy either. A **modular monolith** is one unit with firm internal boundaries: the ordering code may use the stock code only through the functions that stock offers.

### The distributed application

A **distributed application** is split into parts that run as **separate programs**, usually on separate machines, and cooperate by sending messages over a network. When the parts are small services, each owned and released separately, the style is called **microservices**.

```mermaid
flowchart TB
  subgraph one["Monolith: one unit"]
    O["Orders"] --> S["Stock"]
    O --> P["Payments"]
  end
  one --> D1[("One database")]
```

1. Orders, stock and payments are parts of one program.
2. When an order needs stock, it calls a function. This takes well under a microsecond (a millionth of a second) and cannot get lost.
3. All three can change the database in one step, so an order and its stock change both happen or neither does.
4. Releasing any one of them means releasing all of them.

```mermaid
flowchart TB
  O["Orders<br/>and its data"] -->|network| S["Stock"]
  O -->|network| P["Payments"]
  S --> D2[("Stock data")]
  P --> D3[("Payments data")]
```

1. Each service is its own program, released on its own.
2. When an order needs stock, it sends a request across the network, which may be slow, or lost, or never answered.
3. Each service keeps its own data. Others must ask it, and may not read its tables.
4. An order and a stock change are now two separate saves on two machines. One can succeed and the other fail, and your code has to handle that.

An application like the one in [chapter 1.1](https://sanoy24.github.io/system-design-academy-site/what-is-system-design/index.md), with a server and a database on two machines, is already a small distributed system. The question here is about **your own logic**: whether to cut *it* into separately running pieces.

## What a network call costs

Here is the same small job done both ways: find the price of an item, first by calling a function, then by asking another server over HTTP. Both run on one computer, so there is no distance involved at all. Save it as `calls.py`:

```python
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.request import urlopen

PRICES = {"tea": 300, "cake": 450}

def price(item):                              # inside the same program
    return PRICES[item]

class PriceService(BaseHTTPRequestHandler):   # the same, as a service
    def do_GET(self):
        body = json.dumps(price(self.path.strip("/"))).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass

server = ThreadingHTTPServer(("127.0.0.1", 8203), PriceService)
threading.Thread(target=server.serve_forever, daemon=True).start()

def remote_price(item):
    url = f"http://127.0.0.1:8203/{item}"
    with urlopen(url, timeout=2) as response:
        return json.loads(response.read())

def time_calls(function, times):
    start = time.perf_counter()
    for _ in range(times):
        assert function("tea") == 300
    seconds = time.perf_counter() - start
    return seconds / times * 1_000_000          # microseconds

local = time_calls(price, 1_000_000)
network = time_calls(remote_price, 500)
print(f"function call: {local:8.2f} microseconds")
print(f"network call:  {network:8.0f} microseconds")
print(f"ratio:         {network / local:8.0f} times")

server.shutdown()
server.server_close()
print("price service stopped")
print("function call:", price("tea"))
try:
    remote_price("tea")
except OSError:
    print("network call:  no answer")
```

The server runs on a second thread of the same script, to keep it to one file. The requests still travel through the operating system's networking. `json.dumps` turns the answer into text to send, and `json.loads` turns it back. That work, which is called **serialisation**, is part of the price of every network call.

One run on Windows printed:

```text
function call:     0.15 microseconds
network call:      9290 microseconds
ratio:            63071 times
price service stopped
function call: 300
network call:  no answer
```

A second run gave 0.21 and 6,136 microseconds. Your figures will be different, and may be far lower: this code opens a new connection for every call, uses a simple server, and runs on one machine's operating system. Real services reuse connections and are much quicker. They also sit on separate machines, which adds travel. The exact ratio is not the lesson. A call that costs next to nothing inside a program costs **thousands of times more** across a network, and it can fail.

The last lines show the other difference. Once the price service stopped, the function still worked, because it is part of the program that calls it. The network call did not. A caller must now decide what to do when there is no answer: wait, try again, use an old price, or refuse the order. That is called a **partial failure**: some parts of the system work while others do not, and the working ones have to cope.

### Chains add up

Suppose a page needs five services, one after another.

- **Latency adds.** Five calls of 10 ms make 50 ms before any useful work.
- **Availability multiplies.** At 99.9% each, the chain is 0.999⁵ = 99.5%, as in the last chapter.
- **Slow calls pile up.** If each call is slow 1 time in 100, independently, then a page is hit by at least one slow call 1 − 0.99⁵ = about 4.9 times in 100. This is **tail latency** from [chapter 1.4](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md), made worse by the number of parts.

## The two shapes compared

| | Monolith | Distributed |
|---|---|---|
| Calls between features | Function calls | Network calls that can be slow or fail |
| Changing data in two features | One database step | Extra design so the two stay consistent |
| Releases | All together | Each service on its own, if their interfaces hold |
| Scaling | Copy the whole program | Copy only the busy service |
| A crash or memory leak | Can take every feature down in that copy | Can stay inside one service, if callers cope |
| Finding a fault | One log, one stack trace | Follow a request across many programs |
| What you must run | One deployment pipeline, few parts | Many pipelines, service addresses, tracing |
| Many teams | Get in each other's way as it grows | Can work more independently |

Read the "if" in two of those rows. Services that must always be released together have the costs of distribution and none of the independence. A service that everyone calls, and nobody can work without, spreads its crash just as well as a monolith does. People call the bad version a **distributed monolith**.

### Reasons that hold, and reasons that do not

Reasons that can justify splitting a part off:

- It needs very **different resources**, such as heavy CPU work beside ordinary page requests.
- It must **scale far more** than the rest, and copying the whole program is wasteful.
- A **separate team** needs to release it on its own schedule, and keeps being blocked.
- Its failure **must not** take down something more important, such as a report crashing checkout.
- It has a **different requirement**: stricter security, or another programming language.

Reasons that do not: "it is modern", "big companies do it", or "the code is messy". Splitting a tangle gives you a tangle with network calls in it. Untangle it inside one program first, where moving a function is easy.

A sensible default for a new product is a well-organised monolith. Martin Fowler [argues for starting that way](https://martinfowler.com/bliki/MonolithFirst.html): good boundaries are hard to guess before you know the problem, and moving code between services is much harder than moving it inside one program. He also says the evidence is thin and that others disagree, which is the right tone for this question.

## Writing it down

A year from now someone will ask, "Why on earth is image processing a separate program?" If the answer lives only in somebody's memory, the team can either obey a decision it does not understand or undo it without knowing what it protected.

A **decision record**, often called an **architecture decision record** or **ADR**, is a short text file that records one important decision and why it was made. Michael Nygard [described the format](https://cognitect.com/blog/2011/11/15/documenting-architecture-decisions) in 2011. It has five parts:

- **Title**: a short name, with a number.
- **Context**: the facts and pressures at the time, stated neutrally.
- **Decision**: what you will do, in full sentences.
- **Status**: proposed, accepted, or replaced by a later record.
- **Consequences**: what follows, the bad as well as the good.

Keep it to a page or two, keep it in the repository next to the code, and do not edit history. If you change your mind, write a new record and mark the old one as replaced. The old reasoning is still worth knowing.

Write one for decisions that are costly to reverse or that people will argue about again. The name of a variable needs none.

## Worked example: the shop with slow evenings

Back to the team of six. Their shop is a monolith. Shoppers complain that pages are slow in the evening, which is also when sellers upload product photos. Each upload is resized into several versions by the same program.

**The problem, with numbers.** Suppose 20,000 photos arrive a day, each needing 2 seconds of CPU. That is 40,000 CPU-seconds a day, which spread evenly is under half a core. But uploads bunch up: at ten times the average, image work needs about **4.6 cores**. Page requests peak at 200 a second and need 20 ms of CPU each, which is **4 cores**. Resizing is **CPU-bound** work ([chapter 1.2](https://sanoy24.github.io/system-design-academy-site/inside-a-server/index.md)), so during the peak it competes directly with shoppers.

**What matters most.** Page latency for shoppers, and keeping the system simple enough for six people. A photo appearing a minute late is acceptable. A slow checkout is not.

**Options.**

| Option | Gives | Takes |
|---|---|---|
| A bigger server | No code change | Money. Images can still crowd out pages at a larger peak |
| More copies of the whole program | Easy if stateless | Image work still shares a CPU with page requests |
| A separate **worker** for images | Pages are protected, and each side is sized alone | A list of waiting jobs to manage, and a second thing to watch |
| Full microservices | Independent releases | Months of work, network calls everywhere, a problem they do not have |

**The choice.** The third: keep the monolith, and run image resizing as a **worker**, a second program built from the same code that takes jobs from a list and runs on its own machine. One part is split off, for one stated reason.

```mermaid
flowchart TB
  U["Shoppers and sellers"] --> W["Shop<br/>the monolith"]
  W --> D[("Database<br/>and job list")]
  I["Image worker<br/>same code, own machine"] --> D
```

1. A seller uploads a photo. The shop saves the file where both programs can reach it, adds a job to the list, and answers at once.
2. The worker takes the next job when it has a free core.
3. It resizes the photo and marks the job done.
4. If the worker stops, shopping carries on. Jobs wait in the list until it returns.

**The record.**

```text
ADR 7: Resize images in a separate worker

Status: accepted

Context: Pages are slow in the evening. Resizing runs inside the web
program and at peak needs about as much CPU as serving pages (estimate:
4.6 cores against 4). Six developers. Photos may appear a minute late.

Decision: We will keep one codebase and one database. We will add a job
table, and run resizing in a worker process on its own machine.

Consequences: Page requests no longer share a CPU with resizing. We now
run and monitor two programs, and must handle a job that fails halfway
or runs twice. Photos appear a little later. Look again if job waiting
time passes one minute, or teams start blocking each other's releases.
```

The last line matters. It turns "we chose this" into "we chose this while these things are true".

## In real systems

**Shopify** had grown one very large program, worked on by more than a thousand developers. By 2016 the lack of internal boundaries hurt: changes broke unrelated things, and new developers had to learn far too much. Instead of microservices, they chose a [modular monolith](https://shopify.engineering/deconstructing-monolith-designing-software-maximizes-developer-productivity): one codebase and one application, with enforced boundaries between areas such as orders, shipping and billing. They expected services to bring many pipelines to maintain, slower and less reliable calls, and changes that had to be coordinated between teams.

**Segment**, a company that forwards customer data to other companies' systems, went the other way and then came back. It split its system into a service and a queue per destination, so that one slow destination would not delay the rest. That worked, until there were more than 140 services and a small team spent its time keeping them alive. They [merged them into one service](https://segment.com/blog/goodbye-microservices/). Their own list of what this cost is worth reading: a crash in one destination could now take down the service for all, caching in memory worked less well, and updating a shared library could break several destinations at once.

Neither story says which shape is better. Each team named the pain it had, chose, and accepted a cost on purpose.

## Common mistakes

**Arguing about options before agreeing what matters.** Two people who rank speed of release and reliability differently will never agree on the design. Settle the ranking first.

**Listing only the good side of your favourite.** If you cannot name what your choice costs, you have not understood it yet.

**Copying another company's answer.** Their team size, load and history are not yours.

**Splitting by technical layer.** A "database service", a "logic service" and a "screen service" mean that every new feature changes all three. Splits that work follow business areas.

**Sharing one database between services.** It feels easy, and then no service can change its tables without breaking others.

**Treating a decision as permanent, or as free to remake daily.** Write it down, with the condition that would reopen it.

## Exercises

### 1. Make it a trade-off

Rewrite each as a full statement of gain, price and condition. (a) "We should add a second server." (b) "Let's keep logins in the server's memory."

<details><summary>Solution</summary>

Answers vary. For example:

- **(a)** "A second server keeps the site up when one fails, at the price of running a load balancer and moving logins out of memory. It is worth it if an hour's outage costs more than that work."
- **(b)** "Logins in memory avoid a database read on each request, but users are signed out whenever the server restarts, and we cannot easily add a second server. That is acceptable for a prototype and not for a shop."

</details>

### 2. Monolith or not?

Which of these are distributed applications in this chapter's sense? (a) One program, four copies behind a load balancer, one database. (b) A web program and a separate program that sends emails, talking through a list in the database. (c) One program organised into twenty well-separated folders.

<details><summary>Solution</summary>

- **(a)** A monolith. There are several copies of one unit. It does share some challenges of distributed systems, since the copies and the database talk over a network.
- **(b)** Distributed, in a small way: two programs that cooperate and can fail separately. If they come from one codebase and are released together, many people would still call it a monolith with a worker. The label matters less than knowing which parts can fail alone.
- **(c)** A monolith, perhaps a good modular one. Folders are boundaries in the code, not at run time.

</details>

### 3. Count the cost of a split

A request is handled inside one program in 40 ms and is available 99.9% of the time. You split it into four services called one after another. Each network hop adds 3 ms, there are three hops between the services, and each service is 99.9% available with independent faults. What are the new latency and availability?

<details><summary>Solution</summary>

Latency: the same work plus three hops, 40 + 3 × 3 = **49 ms**, if the work itself is unchanged.

Availability: all four are needed, 0.999⁴ = **99.6%**. Downtime goes from about 8.8 hours a year to about 35.

The split could still be right if it lets one busy service scale, or if some of the four become optional so that the request survives their failure.

</details>

### 4. Soften a dependency

Change `calls.py` so that when the price service does not answer, the caller uses the last price it saw, and says so. When is that acceptable?

<details><summary>Solution</summary>

Remember each answer:

```python
last_seen = {}

def safe_price(item):
    try:
        last_seen[item] = remote_price(item)
        return last_seen[item], "fresh"
    except OSError:
        if item in last_seen:
            return last_seen[item], "may be out of date"
        raise
```

Call `safe_price("tea")` once before stopping the server and once after. You get `(300, 'fresh')` and then `(300, 'may be out of date')`. An item never seen before still fails.

It is acceptable for showing a price in a list, when prices change rarely. It is risky at the moment of charging money: the shop should then check the real price, or promise to honour the one it showed. That is a business decision, which is why it belongs in a decision record.

</details>

### 5. Write a record

A school app for 800 pupils has two developers. A teacher asks for a chat feature. One developer wants a separate chat service in another language. Write the decision record you would propose, with at least one honest bad consequence.

<details><summary>Solution</summary>

One reasonable answer:

```text
ADR 3: Build chat inside the existing app

Status: proposed

Context: Teachers want class chat. About 800 pupils, two developers, one
application and one database. We have no measurement showing that chat
would exceed what the current server can do.

Decision: We will add chat as a module in the app, with its own tables,
reached by the rest of the code only through a small set of functions.

Consequences: One thing to release and watch. A fault in chat can affect
homework pages, since they share a process. If open chat connections
become the main load on the server, we will move the module out, which
the narrow interface should make easier.
```

A record that argues for the separate service can also be good, if its context holds a fact that demands it. Judge the record by whether its reasons are checkable and its costs are stated.

</details>

## Check your understanding

```quiz
? Which is the most useful statement of a trade-off?
- Caching is much faster than a database, so we should use it for every read :: It names a gain and no price, and no condition.
+ A cache cuts database reads, but data may be stale for a minute :: Yes. It names what is gained and what is paid, so someone can judge whether the price is acceptable.
- Every design has pros and cons, so it all depends :: True and empty. It does not say which pros, which cons, or on what.
- Big companies use caches, so ours should have one :: Their needs are not evidence about yours.
@ trade-offs

? What should you settle before comparing architecture options?
- Which option the team finds most interesting :: Interest is not a requirement of the system.
- How each option is drawn as a diagram :: Diagrams help describe options, after you know what they must achieve.
+ Which qualities matter most for this problem :: Right. Without that, there is nothing to compare the options against.
- Which option has the fewest drawbacks overall :: Drawbacks cannot be weighed until you know which ones matter here.
@ deciding

? What makes an application a monolith?
- It runs as a single copy on exactly one machine :: Many copies of a monolith can run on many machines.
- Its code has no internal structure :: A modular monolith is well organised and still a monolith.
- It stores everything in memory :: Where data lives is a separate matter.
+ Its features are released as one unit :: Right. One program, built, tested and released together, calling itself through ordinary functions.
@ monolith and distributed

? A feature that used to be a function call is now a call to another service. What new problem must the caller handle?
+ The call may get no answer, though the caller is fine :: Yes. This is partial failure, and someone has to decide what happens then.
- The result may arrive as a different type of value than the caller expects :: Data types are a matter of agreement in either design.
- The function can no longer take any arguments :: A request can carry data.
- The caller must now run on a bigger machine :: A network call mostly waits, which needs little extra capacity.
! What can happen to a message that cannot happen to a function call?
@ partial failure

? A team splits its program into eight services. Every release still needs all eight changed and deployed together. What have they got?
% Architecture analysis
- Independent services with the usual benefits :: The services cannot be released on their own, which was the main benefit.
- A modular monolith, with firm boundaries between its parts :: A modular monolith is one unit with calls inside one program. This has network calls.
+ The costs of distribution without its independence :: Right. This is often called a distributed monolith.
- A system that can no longer fail partially :: Eight programs on a network can certainly fail separately.
@ monolith and distributed

? A request passes through five services in a row, each 99.9% available with independent faults. About how available is it?
- 99.9%, the same as each :: That ignores the downtime added by the other four.
+ 99.5%, lower than each :: Yes. All five are needed, so the availabilities multiply.
- 99.99%, higher than each :: Availability rises with spare copies, not with extra steps.
- 95%, since each adds 1% :: Each adds about 0.1% of downtime, not 1%.
@ cost of distribution

? Which is the strongest reason to move video conversion out of a web application?
% Scenario
- Services are the modern way to build things :: A fashion is not a property of your system.
- The conversion code is hard to understand :: Moving tangled code across a network leaves it tangled.
- The team would like to try a new language :: A wish, unless the work needs what that language offers.
+ It uses heavy CPU and slows other requests :: Right. It needs different resources, and separating it protects page requests.
@ when to split

? A team reverses a decision recorded in ADR 4. What should they do with the records?
- Edit ADR 4 in place, so that it now states the new decision :: That loses the old reasoning, which explains much of the existing code.
- Delete ADR 4 so nobody follows it by mistake :: A status line prevents that without losing history.
+ Write a new record and mark ADR 4 as replaced :: Yes. A reader sees both the current decision and why it changed.
- Leave the records alone and tell the team :: Memory fades and people leave, which is why the records exist.
@ decision records

? A founder with two developers and no users yet wants "microservices from day one so we can scale". What do you advise, and what would change your advice?
% Design challenge
! What do they not know yet about their own product?
= Start with **one well-organised program** and a database, with clear module boundaries. They have no load to scale, little idea where the boundaries should be, and two people to run everything. Services would slow the thing they most need: trying ideas quickly.

The program can still be **scaled up, or copied behind a load balancer** if it is stateless.

Change the advice on facts: one part needs very different resources, teams multiply and block each other, or one failure must be kept away from something critical. Write this in a decision record.
@ deciding
```

## Summary

- A **trade-off** states a gain, a price and the conditions under which the exchange is worth it.
- Decide from requirements: rank the qualities, compare at least two options, record the choice.
- A **monolith** is one unit of release. A **distributed application** is several programs cooperating over a network.
- A network call costs thousands of times more than a function call and can fail on its own.
- Distribution buys independent scaling, release and failure isolation, **if** the boundaries are good. It costs latency, consistency work and operations.
- Split for a reason you can state. A modular monolith is a sound default.
- A **decision record** keeps the context, the choice and its consequences, so it can be revisited fairly.

That ends Part 1. You can now describe a system, state what it must do, measure its speed and load, grow it, keep it running through faults, and choose between designs.

One thing has been taken for granted in every chapter: that a message from one machine can reach another. Part 2 opens that up, starting with [Networks, IP Addresses and Ports](https://sanoy24.github.io/system-design-academy-site/network-basics/index.md).

## Mastery checklist

```checklist
I can state a trade-off with its gain, its price and its condition
I can rank the quality attributes for a given problem and explain the ranking
I can explain monolith, modular monolith and distributed application, with an example of each
I can list what changes when a function call becomes a network call
I ran calls.py and saw the function keep working after the service stopped
I can name good and bad reasons to split a part off
I can write a one-page decision record that states what would make me change my mind
```
