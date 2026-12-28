# Event-Driven Architecture

> Events against commands, thin events against events that carry state, and one flow built both ways to compare how each fails and how to trace it.

Source: https://sanoy24.github.io/system-design-academy-site/event-driven/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> Services that react to events do not need to know each other. In return, nobody notices by default when the next step never happens.

A customer writes to support: "I paid for my order three hours ago and nothing has happened." The support agent opens the order. It says `placed`. The order service did its job: it saved the order and announced it. The stock service did its job too: it reserved the goods and announced that. After that, silence.

No error page was shown. No request failed. No service was asked to take the payment and refused. The next step simply never happened, and nobody in the system is responsible for noticing, because nobody in the system knows that there *is* a next step.

This chapter is about systems built from services that react to announcements. The style lets teams add features without touching each other's code. It also moves the knowledge of "what happens next" out of any single place. You will learn how to get the first without losing control of the second.

## What you will learn

By the end of this chapter you should be able to:

- Tell an event from a command and a query, and name each so that the difference shows.
- Choose between a thin notification event and an event that carries state, and state what each costs.
- Build one flow by choreography and by orchestration, and compare how each fails.
- Find out where one order is stuck, using correlation and causation IDs.
- Prevent event loops and event storms.
- Say which coupling an event removes and which coupling stays.
- Decide when a plain call, or a module in one process, is the better design.

You need [order and delivery](https://sanoy24.github.io/system-design-academy-site/ordering-delivery/index.md) and [failure handling](https://sanoy24.github.io/system-design-academy-site/failure-handling/index.md). Calls, queues and the reasons to send a message at all are in [asynchronous communication](https://sanoy24.github.io/system-design-academy-site/async-communication/index.md).

## A noticeboard and a task list

In one office, the manager hands out tasks: "Ben, book the room. Carla, order lunch." The manager knows the whole plan. If lunch does not arrive, there is one person to ask.

In another office there is a noticeboard. Someone pins up a note: "A visitor arrives on Friday." Ben reads it and books a room. Carla reads it and orders lunch. Next month a new colleague, Dia, starts printing visitor badges. She does it by reading the board. The person who pins up the note changes nothing and may never learn that Dia exists.

That is the gain. The price appears on the day the visitor gets no badge. The note was pinned up. Who was supposed to react to it? The board does not say.

The comparison is weak in one way. People walking past a board notice that a note has been hanging there for a week. A program notices only what somebody wrote code to notice.

## Events, commands and queries

Services send each other three kinds of message. The difference is in what the sender means.

| Kind | Meaning | Who decides | Example name |
|---|---|---|---|
| **Command** | Please do this | The receiver may refuse | `ReserveStock` |
| **Event** | This has happened | Nothing to refuse | `StockReserved` |
| **Query** | Tell me something | Changes nothing | `GetStockLevel` |

A **command** is addressed to one service, which owns the thing to be changed. It can fail or be rejected, and the sender usually cares about the answer.

An **event** is a statement that something already happened. It is published for whoever is interested, including nobody. A receiver cannot reject it: the stock is already reserved. A receiver can only react, or not.

A **query** asks for information and changes nothing. It is nearly always a plain request and reply.

An **event-driven architecture** is a design in which services mainly react to events, instead of being told what to do by the service that noticed the change.

**Name events in the past tense and commands in the imperative.** `OrderPlaced`, `PaymentDeclined` and `AddressChanged` are facts. `ChargeCard` and `SendReceipt` are requests. [Microsoft's guidance on domain events](https://learn.microsoft.com/en-us/dotnet/architecture/microservices/microservice-ddd-cqrs-patterns/domain-events-design-implementation) says that the class name of an event "should be represented as a past-tense verb".

The grammar is a test of the design. Suppose the order service publishes an event called `ReceiptShouldBeSent`. It is published like an event, but its meaning is an order to one particular receiver. The publisher depends on somebody acting, and nothing guarantees that anybody does. Martin Fowler describes this as [an event "used as a passive-aggressive command"](https://martinfowler.com/articles/201701-event-driven.html). If you need something done, send a command, and handle its failure.

Good names also say what happened in the language of the business. `OrderRowUpdated` tells a reader only that a table changed. Every consumer then has to compare fields to guess why. `OrderCancelledByCustomer` tells them.

### Who owns the contract

A message has a shape and a meaning, and somebody must be allowed to change them. That set of promises is the **contract**.

- An **event** belongs to its **publisher**. It describes the publisher's own facts, so the publisher defines it and consumers adapt.
- A **command** belongs to its **receiver**. The receiver says what it can be asked to do, and senders adapt.

Give each event type exactly one publisher. When two services publish `CustomerUpdated`, a consumer cannot tell which one is right, and no team can change the schema alone. [CloudEvents](https://raw.githubusercontent.com/cloudevents/spec/v1.0.2/cloudevents/spec.md), a common format for event envelopes, requires every event to carry an `id`, a `source`, a `specversion` and a `type`, and says that producers must ensure that `source` + `id` is unique for each distinct event. Those few fields already tell a consumer who sent an event and whether it has seen it before, which [deduplication](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md) needs.

## How much should an event carry?

The stock service needs to know what was ordered. The shipping service needs the address. There are two ways to give it to them.

A **notification event** (or thin event) says that something happened and gives an identifier: order `o1` was placed. A consumer that needs more **calls back** to the publisher.

**Event-carried state transfer** puts the data itself in the event: the lines, the name, the address. The consumer needs no call, and it may keep its own copy for later.

```mermaid
flowchart TB
    P[Order service] -->|1. event with id only| C[Shipping service]
    C -->|2. GET order o1| P
    P -->|3. current address| C
```

1. The publisher announces the order with an identifier and nothing else.
2. The consumer asks for the details.
3. The publisher answers with what is true **now**. With a fat event, steps 2 and 3 disappear, and the consumer uses what was true **then**.

The program below, `payloads.py`, builds both events and gives them to three consumers. Then the customer moves house, and then the order service goes down.

```python
import json

customers = {"c7": {"name": "Ada Obi", "email": "ada@example.com",
                    "address": "1 Old Road"}}
orders = {"o1": {"customer": "c7", "lines": [["mug", 2, 900]]}}
calls, source_up = 0, True


def fetch(order_id):
    """The call that a thin event forces on every consumer."""
    global calls
    if not source_up:
        raise ConnectionError("order service is down")
    calls += 1
    order = orders[order_id]
    return {**order, **customers[order["customer"]]}


def thin_event(order_id):
    return {"type": "OrderPlaced", "order": order_id}


def fat_event(order_id):
    order = orders[order_id]
    return {"type": "OrderPlaced", "order": order_id, **order,
            **customers[order["customer"]]}


def shipping(event):
    data = event if "address" in event else fetch(event["order"])
    return data["address"]


thin, fat = thin_event("o1"), fat_event("o1")
for label, event in (("thin", thin), ("fat", fat)):
    calls = 0
    for consumer in range(3):          # shipping, email, analytics
        shipping(event)
    size = len(json.dumps(event))
    print(f"{label:<5} {size:>3} bytes, {calls} calls back")

customers["c7"]["address"] = "9 New Street"     # the customer moves
print("after the move, thin ships to:", shipping(thin))
print("after the move, fat  ships to:", shipping(fat))

source_up = False
print("order service down, fat  ships to:", shipping(fat))
try:
    shipping(thin)
except ConnectionError as error:
    print("order service down, thin fails:", error)

print("personal data copied into the fat event:",
      [key for key in ("name", "email", "address") if key in fat])
```

```text
thin   38 bytes, 3 calls back
fat   156 bytes, 0 calls back
after the move, thin ships to: 9 New Street
after the move, fat  ships to: 1 Old Road
order service down, fat  ships to: 1 Old Road
order service down, thin fails: order service is down
personal data copied into the fat event: ['name', 'email', 'address']
```

Every line is a cost, and the right answer differs from case to case.

- **Calls back.** Three consumers made three calls for one order. At 200 orders a second and six consumers that is 200 × 6 = 1,200 extra requests a second on the order service, which the events were meant to leave alone.
- **Staleness.** Neither address is wrong. "Where does this order go?" wants the address at the time of ordering, so the fat event is correct. "Where do we send next month's catalogue?" wants the current one. Decide which you mean, field by field.
- **Availability.** The fat event still works when the publisher is down. The thin one has put a synchronous dependency back.
- **Size.** The fat event here is about four times larger. Every byte is stored once per topic and replica, and sent once to each consumer group.
- **Privacy.** A name, an email and an address are now in a broker's log and in every consumer's storage. Deleting a customer means finding all of them.

[Stripe](https://docs.stripe.com/event-destinations) offers both shapes to the programs that receive its events. A thin event carries the event type and the resource ID, and the receiver can fetch the latest state. A snapshot event carries a copy of the resource, and Stripe warns that it can be stale by the time it is processed. For new integrations Stripe recommends thin events.

A useful middle way is to carry **what was true at the moment of the event and is part of the fact** (prices paid, quantities, the shipping address chosen for this order), plus identifiers for everything else. Include a version number of the entity, so that a consumer can tell an old event from a new one.

Fowler names the trade exactly: with state transfer you gain resilience and lower latency, at the price of [lots of data "schlepped around and lots of copies"](https://martinfowler.com/articles/201701-event-driven.html).

### Domain events and integration events

Two audiences listen to events, and they need different promises.

A **domain event** is a fact used inside one service or one business area. The code that saves an order raises `LineAdded`, and another part of the same program updates a total. You can rename or reshape it in one commit, because you own every listener.

An **integration event** is published for other services. It is a public contract. Changing it means coordinating with teams you may not know well.

[Microsoft's guidance](https://learn.microsoft.com/en-us/dotnet/architecture/microservices/microservice-ddd-cqrs-patterns/domain-events-design-implementation) draws the same line and adds that integration events should be published only when the change has been saved: "otherwise it's as if the entire operation never happened". Keeping "saved" and "published" together is a problem of its own, solved by the [outbox](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md).

Do not publish internal events directly. Translate them: many small domain events become one integration event such as `OrderPlaced`, with a schema you intend to keep. Where one business area ends and the next begins is the subject of [domain-driven design](https://sanoy24.github.io/system-design-academy-site/ddd/index.md).

## Choreography and orchestration

A business process has several steps in several services. Placing an order means: reserve stock, take payment, confirm the order, send an email. If the card is refused, release the stock and cancel. Something has to make step 2 follow step 1.

With **choreography**, no service is in charge. Each one reacts to the events it cares about and publishes its own. The flow exists only as the sum of the subscriptions.

```mermaid
flowchart TB
    O[Orders: OrderPlaced] --> S[Stock: StockReserved]
    S --> P[Payment: PaymentTaken]
    P --> C[Orders: OrderConfirmed]
    C --> E[Email: EmailSent]
```

1. The order service publishes `OrderPlaced`.
2. Stock is subscribed to it, reserves, and publishes `StockReserved`.
3. Payment is subscribed to that, charges, and publishes `PaymentTaken`.
4. The order service is subscribed to that and confirms.
5. Email is subscribed to the confirmation.

With **orchestration**, one component, the **orchestrator**, holds the flow. It sends each service a command, waits for the resulting event, and decides what comes next.

```mermaid
flowchart TB
    R[Orchestrator<br/>holds the state] -->|commands| S[Stock]
    R -->|commands| P[Payment]
    R -->|commands| E[Email]
    S -->|events| R
    P -->|events| R
```

1. `OrderPlaced` reaches the orchestrator, which records "waiting for stock" and sends `ReserveStock`.
2. Stock replies with the event `StockReserved`.
3. The orchestrator records "waiting for payment" and sends `ChargeCard`.
4. Each further reply moves the recorded state one step, until the flow ends.

The services still publish events, and others may listen to them. What moved is the decision about what happens next.

## Build it

### The same flow, both ways

`flows.py` contains a tiny in-process event log and both designs. The services' actions are identical in the two. Only the wiring differs. Order `o1` succeeds, order `o2` has its card refused, and before order `o3` the payment service dies.

A dead subscriber here simply never handles the message. A real broker keeps the message and delivers it when the consumer returns, but while it is down the effect you see is the same: the order waits.

```python
import itertools
import textwrap
from collections import deque


class Bus:
    """An in-process event log and a queue of undelivered messages."""

    def __init__(self):
        self.log, self.pending = [], deque()
        self.handlers, self.down = {}, set()
        self.ids = itertools.count(1)

    def on(self, kind, service, handler):
        self.handlers.setdefault(kind, []).append((service, handler))

    def publish(self, kind, order, cause=None):
        msg = {"id": next(self.ids), "kind": kind, "order": order,
               "cause": cause["id"] if cause else None}
        self.log.append(msg)
        self.pending.append(msg)

    def run(self):
        while self.pending:
            msg = self.pending.popleft()
            for service, handle in self.handlers.get(msg["kind"], []):
                if service not in self.down:  # dead: nothing
                    handle(msg)


DECLINED = {"o2"}                              # this card is refused


def reactions(bus):
    """What each service can do, with no idea of the whole flow."""
    say = bus.publish
    return {
        "reserve": lambda m: say("StockReserved", m["order"], m),
        "release": lambda m: say("StockReleased", m["order"], m),
        "charge": lambda m: say(
            "PaymentDeclined" if m["order"] in DECLINED
            else "PaymentTaken", m["order"], m),
        "confirm": lambda m: say("OrderConfirmed", m["order"], m),
        "cancel": lambda m: say("OrderCancelled", m["order"], m),
        "email": lambda m: say("EmailSent", m["order"], m),
    }


def choreography(bus):
    do = reactions(bus)
    bus.on("OrderPlaced", "stock", do["reserve"])
    bus.on("StockReserved", "payment", do["charge"])
    bus.on("PaymentTaken", "orders", do["confirm"])
    bus.on("PaymentDeclined", "stock", do["release"])
    bus.on("StockReleased", "orders", do["cancel"])
    bus.on("OrderConfirmed", "email", do["email"])
    bus.on("OrderCancelled", "email", do["email"])


def orchestration(bus):
    do = reactions(bus)
    state = {}                             # the flow, in one place
    steps = {   # event: (command to send next, what we then wait for)
        "OrderPlaced": ("ReserveStock", "stock"),
        "StockReserved": ("ChargeCard", "payment"),
        "PaymentTaken": ("ConfirmOrder", "confirmation"),
        "PaymentDeclined": ("ReleaseStock", "stock release"),
        "StockReleased": ("CancelOrder", "cancellation"),
        "OrderConfirmed": ("SendEmail", "done: confirmed"),
        "OrderCancelled": ("SendEmail", "done: cancelled"),
    }

    def decide(event):
        command, waiting = steps[event["kind"]]
        state[event["order"]] = waiting
        bus.publish(command, event["order"], event)

    for kind in steps:
        bus.on(kind, "orchestrator", decide)
    bus.on("ReserveStock", "stock", do["reserve"])
    bus.on("ReleaseStock", "stock", do["release"])
    bus.on("ChargeCard", "payment", do["charge"])
    bus.on("ConfirmOrder", "orders", do["confirm"])
    bus.on("CancelOrder", "orders", do["cancel"])
    bus.on("SendEmail", "email", do["email"])
    return state


def story(bus, order):
    return [m["kind"] for m in bus.log if m["order"] == order]


for style in (choreography, orchestration):
    bus = Bus()
    state = style(bus)
    for order in ("o1", "o2", "o3"):
        if order == "o3":
            bus.down.add("payment")            # payment dies here
        bus.publish("OrderPlaced", order)
        bus.run()
    print(f"== {style.__name__}: {len(bus.log)} messages")
    for order in ("o1", "o2", "o3"):
        line = order + " " + " > ".join(story(bus, order))
        print(textwrap.fill(line, 66, subsequent_indent="     "))
    if state is None:
        print("o3 last event:", story(bus, "o3")[-1])
    else:
        print("o3 is waiting for:", state["o3"])

print("== why was o2 cancelled? follow the causes back")
bus = Bus()
choreography(bus)
bus.publish("OrderPlaced", "o2")
bus.run()
by_id = {m["id"]: m for m in bus.log}
msg = next(m for m in bus.log if m["kind"] == "OrderCancelled")
while msg:
    number, kind, cause = msg["id"], msg["kind"], msg["cause"]
    print(f"  #{number} {kind:<16} caused by #{cause}")
    msg = by_id.get(msg["cause"])
```

```text
== choreography: 13 messages
o1 OrderPlaced > StockReserved > PaymentTaken > OrderConfirmed >
     EmailSent
o2 OrderPlaced > StockReserved > PaymentDeclined > StockReleased >
     OrderCancelled > EmailSent
o3 OrderPlaced > StockReserved
o3 last event: StockReserved
== orchestration: 24 messages
o1 OrderPlaced > ReserveStock > StockReserved > ChargeCard >
     PaymentTaken > ConfirmOrder > OrderConfirmed > SendEmail >
     EmailSent
o2 OrderPlaced > ReserveStock > StockReserved > ChargeCard >
     PaymentDeclined > ReleaseStock > StockReleased > CancelOrder
     > OrderCancelled > SendEmail > EmailSent
o3 OrderPlaced > ReserveStock > StockReserved > ChargeCard
o3 is waiting for: payment
== why was o2 cancelled? follow the causes back
  #5 OrderCancelled   caused by #4
  #4 StockReleased    caused by #3
  #3 PaymentDeclined  caused by #2
  #2 StockReserved    caused by #1
  #1 OrderPlaced      caused by #None
```

Read the two `o3` lines, because they are the support ticket from the start of the chapter.

In the choreographed design the log says that the last thing to happen to `o3` was `StockReserved`. It does not say that anything is wrong. To turn that fact into "payment has not answered", a person or a monitoring program must know that `StockReserved` is normally followed by a payment event. That knowledge is a second copy of the flow, kept outside the services, and it goes stale when the flow changes.

In the orchestrated design the state table says `waiting for: payment`. Add the time of the last change and one query finds every order that has waited too long. The orchestrator can also act: retry the command, give up and release the stock, or call for a person.

The price is visible too: 24 messages instead of 13, and a component that must be written, run, and protected against losing its state. This toy keeps `state` in memory, so a restart would forget every order in progress. A real orchestrator saves it in a database, and [outbox, sagas and distributed transactions](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md) shows how to save it so that a crash between "record" and "send" loses neither.

| Question | Choreography | Orchestration |
|---|---|---|
| Where is the flow written? | Spread over the subscribers | In one component |
| Add a step in the middle | Change who listens to what | Change the orchestrator |
| Add a passive observer | Subscribe, nothing else | Subscribe, nothing else |
| Who notices a stuck order? | Only what you build for it | The orchestrator, with a timer |

### Finding where an order is stuck

Two identifiers make a flow of messages readable.

- A **correlation ID** is the same on every message that belongs to one piece of work. It answers "show me everything about this checkout". You met it in [request and reply](https://sanoy24.github.io/system-design-academy-site/async-communication/index.md). In `flows.py` the order number plays this part.
- A **causation ID** is the `id` of the message that directly caused this one. It answers "why did this happen?" and turns a flat list into a chain or a tree, as the last part of the output shows.

The rule is mechanical: when handling message M, every message you publish copies M's correlation ID and sets its causation ID to M's `id`. Put this in the shared publishing function, so that no handler can forget it. [KurrentDB](https://kurrentdb.kurrent.io/blog/eventstoredb-visualise-tab/), a database built for events, uses the metadata names `$correlationId` and `$causationId` for exactly this, and can draw the resulting graph.

For tracing across HTTP calls as well as messages, the W3C [Trace Context](https://www.w3.org/TR/trace-context/) standard defines a `traceparent` header that describes the position of a request in its trace graph. Carry it in the message headers too. [Observability](https://sanoy24.github.io/system-design-academy-site/observability/index.md) covers tracing tools.

Identifiers let you *read* a flow. They do not *detect* a missing step, because a missing message leaves no trace. For that you need one of these:

1. An orchestrator with a deadline on each state.
2. A monitor that subscribes to the start and end events and reports every order that has started but not finished after, say, 15 minutes.
3. A scheduled query over the services' own data: orders still `placed` after 15 minutes.

The second keeps choreography intact and knows only the two ends of the flow, so it survives changes in the middle. Add one of the three on the day the flow is built, not after the first complaint.

## Cycles and event storms

Services react to events by publishing events. Nothing stops that chain from returning to where it began.

A common case is two systems keeping the same data in step. The shop publishes "name changed", the customer system stores it and publishes "name changed", and the shop stores that. `loop.py` shows the loop, the obvious repair, and how the repair fails.

```python
from collections import deque
from itertools import count


def run(only_on_change, stamped=False, max_hops=50):
    """Two services keep a customer name in step with each other."""
    clock = count(1)
    rows = {"shop": {"name": "Ada"}, "crm": {"name": "Ada"}}
    other = {"shop": "crm", "crm": "shop"}
    queue = deque()

    def store(service, name, hops):
        new = {"name": name}
        if stamped:
            new["updated_at"] = next(clock)     # set on every write
        if only_on_change and rows[service] == new:
            return                              # nothing to announce
        rows[service] = new
        queue.append((other[service], name, hops + 1))

    store("shop", "Ada Obi", 0)                 # one edit by a person
    events = 0
    while queue:
        service, name, hops = queue.popleft()
        events += 1
        if hops >= max_hops:
            return f"stopped by the hop limit after {events} events"
        store(service, name, hops)
    return f"quiet after {events} events"


print("announce every write:    ", run(False))
print("announce only changes:   ", run(True))
print("same, with a timestamp:  ", run(True, stamped=True))
```

```text
announce every write:     stopped by the hop limit after 50 events
announce only changes:    quiet after 2 events
same, with a timestamp:   stopped by the hop limit after 50 events
```

"Announce only real changes" works until the comparison includes something that differs on every write: a timestamp, a version number, a value one side reformats differently from the other. Then every echo looks like news.

Defences, strongest first:

1. **One owner per piece of data.** Only the owner publishes changes to it. Others keep read-only copies and send commands when they want a change. The loop cannot form. See [data ownership](https://sanoy24.github.io/system-design-academy-site/service-data/index.md).
2. **Mark the origin.** Each event says where the change started, and a service ignores echoes of its own changes.
3. **Limit the hops.** Carry a counter, increase it on every publish, and stop and alert at a limit. This does not fix the design. It caps the damage.

Loops are real enough that [AWS Lambda detects some of them](https://docs.aws.amazon.com/lambda/latest/dg/invocation-recursion.html): when a function is invoked about 16 times in the same chain of requests through supported services, Lambda stops the next invocation. The same page says that loops through other services, such as DynamoDB, are not detected.

An **event storm** is a burst of events large enough to hurt, even without a loop. A nightly job changes 200,000 prices and publishes one `PriceChanged` for each. With thin events and four consumers that call back, that is 800,000 requests to the catalogue. At 500 requests a second they take 800,000 / 500 = 1,600 seconds, about 27 minutes, during which ordinary shoppers compete with the job. Options: publish one `PriceListReplaced` event that points to a file, carry the price in the event, or let consumers read at a limited rate. [Failure handling](https://sanoy24.github.io/system-design-academy-site/failure-handling/index.md) covers backpressure.

## A new consumer, and the coupling that stays

The main promise of events is this: a loyalty-points service can subscribe to `PaymentTaken` next month, and the payment service is not changed or redeployed. With a log such as [Kafka](https://sanoy24.github.io/system-design-academy-site/kafka/index.md) it can even read past events, as far back as they are kept.

The publisher no longer knows who consumes. That removes its need to call them, but three dependencies remain.

- **Schema.** Consumers depend on the field names and types.
- **Meaning.** They depend on what `amount` counts and on when the event is emitted: before or after fraud checks, once per order or once per parcel.
- **Timing.** They assume it arrives soon, roughly in order per entity, and sometimes twice.

`contract.py` is the loyalty service and three versions of the publisher.

```python
def payment_taken_v1(order, cents):
    return {"type": "PaymentTaken", "order": order, "amount": cents}


def payment_taken_renamed(order, cents):
    return {"type": "PaymentTaken", "order": order, "total": cents}


def payment_taken_dollars(order, cents):      # same name, new unit
    return {"type": "PaymentTaken", "order": order,
            "amount": cents / 100}


def loyalty(event, points):
    """A consumer added later: 1 point for every 100 cents."""
    points[event["order"]] = int(event["amount"] // 100)


def contract_test(producer):
    """The consumer's example, run against the producer's code."""
    points = {}
    try:
        loyalty(producer("o1", 4200), points)
    except KeyError as missing:
        return f"FAIL, no field {missing}"
    if points != {"o1": 42}:
        return f"FAIL, expected 42 points, got {points['o1']}"
    return "pass"


for producer in (payment_taken_v1, payment_taken_renamed,
                 payment_taken_dollars):
    print(f"{producer.__name__:<22} {contract_test(producer)}")
```

```text
payment_taken_v1       pass
payment_taken_renamed  FAIL, no field 'amount'
payment_taken_dollars  FAIL, expected 42 points, got 0
```

The rename fails loudly, and a schema check would catch it. The change of unit passes every schema check that only looks at names and "is a number", and gives every customer zero points without an error. Put units in names (`amount_cents`), never change the meaning of a field, and add a new field when the meaning changes. [Order and delivery](https://sanoy24.github.io/system-design-academy-site/ordering-delivery/index.md) covers how schemas evolve.

### Testing

Event-driven code is easy to test in small pieces and hard to test as a whole.

- **One service:** given these past events, when this message arrives, expect these events out. No broker is needed. Deliver the message twice and expect the same result.
- **The contract:** as above, each consumer's example runs in the publisher's test suite, so the publisher learns about a break before deploying it.
- **The flow:** a few end-to-end tests with a real broker, including one consumer that is stopped and restarted. These are slow and fragile, so keep them few.

## What the user sees

The customer presses "Place order". The order service saves it, publishes, and answers. Stock and payment have not run yet. For some seconds, or for hours during an outage, different parts of the system disagree. This is [eventual consistency](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md), and the interface has to be honest about it.

- **Show the state you have.** "Order received. We are checking payment." Never "confirmed" before the confirmation exists.
- **Give a way to hear the rest**: the page polls or receives a push, and an email follows. [Asynchronous communication](https://sanoy24.github.io/system-design-academy-site/async-communication/index.md) compares these.
- **Show the user's own write.** After an edit, a list built by another service may not include it yet. The page can display what the user just typed, marked as pending, or read that one screen from the service that owns the data.
- **Keep the slow part out of the decision** when the user needs an answer now. If the shop must not accept an order without stock, reserve with a call during checkout, and use events for everything after.
- **Plan the late "no".** An order can be cancelled after it was accepted. That needs a message to the customer, written by someone who knows it will be read.

## When a call or a module is better

Events are a poor fit when:

- **The caller needs the answer to continue.** A price for the checkout page is a query. Make the call.
- **One action has one receiver and the sender cares if it fails.** That is a command. A call, or a command on a queue, says so clearly.
- **The whole program is one deployable unit.** Modules that call functions can share one database [transaction](https://sanoy24.github.io/system-design-academy-site/transactions/index.md). Nothing is eventual, a stack trace shows the flow, and the debugger steps through it. An in-process event dispatcher can still separate modules.
- **The process is strict, with deadlines and undo steps.** Plain choreography hides it. Use an orchestrator, or a [workflow engine](https://sanoy24.github.io/system-design-academy-site/schedulers-workflows/index.md).
- **The team cannot yet trace a message or replay a failed one.** Build those first.

### The lab

The lab for this chapter is an order application in standard-library Python. It has an in-process event log, and services for orders, stock, payment and notification that react to events.

*Lab for this chapter: https://sanoy24.github.io/system-design-academy-site/lab/event-driven-app/index.md*

## Worked example

A shop is about to split its order process. Take the interactions one at a time.

**Show the delivery price on the checkout page.** The customer is waiting and cannot continue without it. **A query**, a plain call with a timeout. If it fails, show a standard price rather than a blank page.

**Reserve stock at checkout.** The business does not want to sell what it does not have, and the customer should hear "sold out" now. **A command as a synchronous call.** The price: checkout is unavailable when stock is. The team accepts that, and says so.

**Take payment and confirm.** Several steps, money, undo actions, and a support desk that will ask "where is it?". **Orchestration**, with saved state and a deadline of 15 minutes per step. At an example peak of 20 orders a second and 3 seconds per flow, only 20 × 3 = 60 flows are open at once, so the state table is small. The risk is in the stuck ones, not in the volume.

**Send the confirmation email, update analytics, award points.** None of these affects whether the order stands, and more will be added. **Events**: the order flow publishes `OrderConfirmed` and knows none of them. At 20 orders a second and 3 consumers that is 60 deliveries a second.

**What goes in `OrderConfirmed`?** Order ID, customer ID, lines with the prices paid, total in cents, shipping address for this order, order version. Not the customer's email: it can change, and only the email service needs it, so that service keeps its own copy from `CustomerChanged` events. The analytics team then holds no email addresses.

**The address change screen.** One service, one row, one reader. **No events needed** beyond announcing `CustomerChanged` afterwards.

The result is mixed, and that is normal. Calls where the answer is needed, an orchestrator where the process must complete, events where others may care.

## Trade-offs

| Choice | Good at | Pays with | Suits |
|---|---|---|---|
| Plain call | Immediate answer, simple errors | Both must be up | Queries, urgent commands |
| Notification event | Small, little duplicated data | Calls back, needs source up | Rare changes, sensitive data |
| State in the event | Independence, low latency | Copies, staleness, size | Many or remote readers |
| Choreography | Easy to add reactions | Flow is invisible | Few steps, independent reactions |
| Orchestration | One place to see and control | One more component | Money, deadlines, undo |

Events buy independence between teams and tolerance of short outages. They cost immediate consistency, a simple stack trace, and the ability to read the process in one file. Buy that only where the independence is worth something.

## In real systems

**Netflix** explained [why it built an orchestrator, Conductor](https://www.infoq.com/news/2016/12/netflix-conductor), after running processes by publish and subscribe: there was "tight coupling and assumptions around input/output, SLAs, etc.", and almost no systematic way to say how far a given process had got.

**AWS's guidance** on [saga choreography](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/saga-choreography.html) says it is suitable when there are only a few participants, and that with more participants it becomes harder to track the dependencies. It lists cyclic dependencies and harder end-to-end monitoring among the problems.

**Zalando**, an online fashion shop, publishes [the rules its teams follow for events](https://opensource.zalando.com/restful-api-guidelines/#events). Events are part of a service's interface, equal in standing to its REST API. Every event type has an owning application, a schema and a declared compatibility mode. Events of one business process share an identifier and can name the events that caused them, which are the correlation and causation IDs of this chapter. Personal data stays out unless the business needs it, and consumers must cope with duplicates.

## Common mistakes

**Commands dressed as events.** `EmailShouldBeSent` has one intended receiver and a failure the publisher cares about, but no way to hear about it.

**"Something changed" events.** `OrderUpdated` with no reason forces every consumer to guess from the fields, and each guesses differently.

**Publishing table rows.** Consumers now depend on your database layout, and you cannot change a column without breaking them.

**Choreography with no stuck-order detection.** The first report of a lost order comes from the customer.

**Believing the services are decoupled.** The publisher does not know the consumers, so it changes a meaning with confidence and breaks them.

**Assuming events arrive once and in order.** Redelivery and reordering are normal. Consumers must be [idempotent](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md) and compare versions.

**Events for a question.** Publishing `PriceRequested` and waiting for `PriceCalculated` is a slow function call with more failure modes.

## Exercises

### 1. Command, event or query?

Classify each, and repair bad names: `UpdateInventory`, `InvoicePaid`, `IsUserPremium`, `UserShouldBeNotified`, `ProductRowChanged`.

<details><summary>Solution</summary>

`UpdateInventory` is a command, though `ReserveStock` or `ReceiveStock` would say what is wanted. `InvoicePaid` is an event. `IsUserPremium` is a query. `UserShouldBeNotified` is a command pretending to be an event: send `NotifyUser` to the notification service, or publish the real fact (`PasswordChanged`) and let that service decide to notify. `ProductRowChanged` is an event at the wrong level: publish `PriceChanged` or `ProductDiscontinued`.

</details>

### 2. Add a consumer twice

In `flows.py`, add a loyalty service that publishes `PointsAwarded` after each successful payment. Do it for both designs. Which existing lines change?

<details><summary>Solution</summary>

Add to `reactions` the entry `"award": lambda m: say("PointsAwarded", m["order"], m),` and to both wiring functions `bus.on("PaymentTaken", "loyalty", do["award"])`. No existing subscription and no orchestrator step changes, in either design: a passive observer subscribes to an event. The designs differ when the new step must be **part** of the flow, for example "do not confirm until the points are booked". Then choreography changes who listens to what, and orchestration changes the `steps` table.

</details>

### 3. A stuck-order monitor

For the choreographed design, write a function that reports unfinished orders using only `OrderPlaced`, `OrderConfirmed` and `OrderCancelled`. Why not check each intermediate event?

<details><summary>Solution</summary>

```python
def stuck(log):
    open_orders = []
    for msg in log:
        if msg["kind"] == "OrderPlaced":
            open_orders.append(msg["order"])
        elif msg["kind"] in ("OrderConfirmed", "OrderCancelled"):
            open_orders.remove(msg["order"])
    return open_orders
```

On the log of the choreographed run in `flows.py` it returns `['o3']`. A real monitor also stores when each order opened and reports only those older than a deadline. Watching only the ends means that adding or moving a middle step does not require changing the monitor. To say which step is missing, print the last event of each order it finds.

</details>

### 4. Break the loop properly

In `loop.py`, the stamped version loops. Change the comparison so that it stops, without removing the timestamp. Is the system now safe?

<details><summary>Solution</summary>

Compare only the business field: `rows[service]["name"] == name`. Both runs that use `only_on_change` are then quiet. It is safer, not safe: if one side trimmed or upper-cased names differently and the other undid it, the values would differ on every round again. Only one owner for the field removes the possibility. Keep a hop limit as well.

</details>

### 5. Design the price event

A catalogue changes about 200,000 prices each night. Search, the cart, the recommendation service and a partner feed need the new prices. Design the events.

<details><summary>Solution</summary>

Publish `PriceChanged` carrying product ID, new price in cents, currency, the time it takes effect and a version, so that nobody calls back. Key it by product ID, which keeps each product's changes in order. Keep only the latest per key with [compaction](https://sanoy24.github.io/system-design-academy-site/kafka/index.md) so that a new consumer can load all current prices. Let consumers pull at their own pace, and alert on lag, since a consumer that is hours behind shows old prices. The cart must not trust its copy for the final charge: it asks the catalogue at checkout. The partner is outside the company, so give it a separate integration event without internal fields. A single "file is ready" event is also reasonable if every consumer reloads everything anyway.

</details>

## Check your understanding

```quiz
? The payment service publishes `InvoiceShouldBeEmailed` and marks its work as finished. What is the main problem?
- The name is too long for most brokers :: Length is not the issue.
+ It is a command disguised as an event :: Right. It needs one receiver to act, yet the publisher cannot learn that nobody did.
- Events must never cause emails :: An email service reacting to `InvoicePaid` is a normal design.
- It should be a query :: Nothing is being asked for.
@ events and commands

? A shipping service gets a thin `OrderPlaced` event, then calls the order service for the address. The order service is down for ten minutes. What happens?
% Scenario
- Shipping continues, because events remove the dependency :: The thin event brought a call back with it.
- The event is lost :: A broker or log keeps it, and the consumer can retry.
+ Shipping cannot process orders until it can call :: Yes. Carrying the address in the event would have removed this dependency.
- Shipping uses the address from the event :: A thin event carries no address.
@ notification and state transfer

? A receipt must show the price the customer paid. Which design is safest?
- A thin event, then fetch the current product price :: The price may have changed since the sale.
+ The event carries the prices paid :: Right. That is part of the fact that happened.
- Each consumer keeps the latest price list :: The latest price is not the price paid.
- A query to the catalogue when the receipt is opened :: It returns today's price.
@ notification and state transfer

? In a choreographed flow, orders sometimes stay `placed` and no errors are logged. What would help most?
% Debugging
- Publishing each event twice :: Duplicates do not reveal a step that never ran.
- A larger broker :: Nothing says the broker is slow or full.
+ A check for orders started but not finished in time :: Yes. A missing message leaves no trace, so something must compare starts with ends.
- Renaming the events in the past tense :: Good practice, and it detects nothing.
@ choreography and orchestration

? Message M2 is published while handling message M1. What should M2 carry?
- A new correlation ID and M1's causation ID :: The correlation ID must stay the same across one piece of work.
+ M1's correlation ID, and M1's id as causation ID :: Right. One groups the work, the other records the direct cause.
- M1's id as both IDs, at every step :: That would replace the correlation ID at each hop.
- Only a timestamp :: Timestamps from different machines do not show cause.
@ correlation and causation

? Two services sync a contact record and each publishes after every real change. The record includes `updated_at`, set on each write. What happens after one edit?
- One event each way, then silence :: The echo writes a new timestamp, so it counts as a change.
+ They can echo events back and forth without end :: Yes. Compare business fields, or better, give the record one owner.
- The broker removes the duplicate :: The two messages have different content and are not duplicates to a broker.
- The second write is rejected :: Nothing here rejects it.
@ cycles and storms

? The payment service starts sending `amount` in dollars instead of cents, under the same name. What is the likely result?
- Every consumer raises an error at once :: The field exists and is still a number.
- Nothing, because the publisher owns the event :: Ownership gives the right to define it, and consumers still depend on the meaning.
+ Consumers compute wrong results with no error :: Right. Meaning is coupling that a name and type check cannot see.
- The broker converts the unit :: A broker does not understand your data.
@ coupling

? When is a plain synchronous call the better choice?
- When a new team may want to react later :: That is a reason to publish an event.
+ When the caller cannot continue without the answer :: Yes. Sending a message and waiting for a reply only adds parts.
- When the receiver is often down :: A queue would absorb that better.
- When several services care about the fact :: That is the case events serve.
@ choosing a style

? A user edits their profile and the next page, built by another service from events, shows the old name. Give two ways to handle it.
% Design challenge
= Show the value the user just submitted, marked as pending if needed, or read that screen from the service that owns the profile. Another option is to return a version number with the write and have the reading side wait, or poll, until it has reached that version.
! Think about which data the user is certain to check.
@ eventual consistency
```

## Summary

- A **command** asks, a **query** reads, an **event** states what happened. Past tense for events, imperative for commands.
- A **notification event** is small and sends consumers back to the source. **Event-carried state transfer** frees them, at the cost of copies, staleness, size and spread of personal data.
- **Domain events** stay inside. **Integration events** are public contracts.
- **Choreography** spreads the flow over subscribers. **Orchestration** keeps it, and its state, in one place.
- **Correlation** and **causation IDs** explain what happened. Only a deadline or a monitor shows what did not.
- Guard against **cycles** and **storms** with one owner per field, hop limits and calm publishing.
- Events remove the publisher's need to know consumers. Coupling through **schema, meaning and timing** stays.

So far events have been announcements, and each service still stored its current state as usual. A stronger idea is to store the events *as* the state, and to work out everything else from them. What does that buy, and what does it cost? [Event sourcing and CQRS](https://sanoy24.github.io/system-design-academy-site/event-sourcing-cqrs/index.md) answers.

## Mastery checklist

```checklist
I can tell commands, events and queries apart and name each correctly.
I can choose what an event carries and state the cost of that choice.
I can draw one process both as choreography and as orchestration.
I can say how I would find an order that stopped half way.
I can set correlation and causation IDs and read a chain from them.
I can find a possible event loop in a design and remove it.
I can name the coupling that remains after introducing events.
I can argue for a plain call or a module when events would add nothing.
```
