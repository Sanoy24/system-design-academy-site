# Lab: Build an Event-Driven Shop

> Write the services of a small shop in Python that react to events: undo, causes, repeated events, late joiners, and a monitor for stuck orders.

Source: https://sanoy24.github.io/system-design-academy-site/lab/event-driven-app/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-25.

## Objective

Build a small shop from services that never call each other. Each one reads a shared log of events, does its part, and announces the result. You write the reactions, the undo path, the trail of causes, protection against repeated events, a service that joins later, and a monitor that finds orders nobody is working on. You write it in six steps, and tests tell you when each step is right.

## Prerequisites

- [Event-driven architecture](https://sanoy24.github.io/system-design-academy-site/event-driven/index.md): events, commands, choreography, correlation and causation IDs. Read the chapter up to where it sends you here.
- [Kafka](https://sanoy24.github.io/system-design-academy-site/kafka/index.md): a log, and a position for each group of readers.
- [Delivery and idempotency](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md): why an event can arrive twice.
- You should be able to read Python with classes and dictionaries.

## The problem

A customer orders a mug. Stock must be reserved, the card charged, the order confirmed, and an email sent. If the card is refused, the mug goes back on the shelf.

One program could call each service in turn. This shop does it by **choreography**: no service knows the whole flow. That makes it easy to add a service, and easy to lose an order without anybody noticing. You will do both.

## What you need

Python 3.12 or newer and nothing else. No packages, no Docker, no network. On macOS and Linux, type `python3` if `python` is not found.

## The files

Press **Download the lab** at the top of the page and unpack the ZIP file. Open a terminal in the `event-driven-app` folder it contains.

| File | What it is |
|---|---|
| [app.py](https://sanoy24.github.io/system-design-academy-site/labs/event-driven-app/app.py) | Your starting point, with `TODO` comments. All your work is here |
| [eventlog.py](https://sanoy24.github.io/system-design-academy-site/labs/event-driven-app/eventlog.py) | The event log and its clock. Ready made |
| [shop.py](https://sanoy24.github.io/system-design-academy-site/labs/event-driven-app/shop.py) | Plays a story and prints the log. Ready made |
| [loader.py](https://sanoy24.github.io/system-design-academy-site/labs/event-driven-app/loader.py) | Loads your file or the solution. Ready made |
| [test_app.py](https://sanoy24.github.io/system-design-academy-site/labs/event-driven-app/test_app.py) | The tests, one group for each step |
| [solution/app.py](https://sanoy24.github.io/system-design-academy-site/labs/event-driven-app/solution/app.py) | One possible answer. Open it after you have tried |

## Start the initial version

```bash
python shop.py happy
```

```text
 id  min  order  event            caused by
 #1    0  o1     OrderPlaced      -
order o1: placed
stock: {'mug': 5, 'lamp': 1}
charges: []
emails: 0
sales: 0
stuck: []
```

The order was announced, and nobody reacted. No error is shown. In an event-driven system, a missing reaction looks exactly like this.

## How the code is arranged

- `EventLog` keeps every event in one list. Each subscriber has its own **position** in it. `log.run()` delivers events until every running service has read them all.
- Delivery is **at least once**: the position moves only after the service has finished.
- An event is a dictionary. The log adds `id` (1, 2, 3) and `at` (the time in minutes).
- A `Service` gets each event in `receive`, which calls the method `on_` plus the event type, such as `on_OrderPlaced`. If there is no such method, the service ignores the event.
- A handler changes its own service's data and **returns a list of new events**, or nothing. The log publishes them.
- Services never touch each other's data. If one needs a fact, it must be in an event.

Everything runs in one process, one event at a time, so that you can repeat each story exactly. The data of a service survives its "crash", as if it were in a database.

These are the events. Every handler you write follows this table.

| Event | Published by | Extra fields |
|---|---|---|
| `OrderPlaced` | orders | `customer`, `item`, `quantity`, `cents` |
| `StockReserved` | stock | none |
| `StockRejected` | stock | none |
| `PaymentTaken` | payment | `cents` |
| `PaymentDeclined` | payment | none |
| `StockReleased` | stock | none |
| `OrderConfirmed` | orders | `customer`, `cents` |
| `OrderCancelled` | orders | `customer`, `reason` |

Make an event with `make_event("StockReserved", order, event)`. The third argument is the event you are reacting to. Extra fields go last, by name: `cents=cents`.

## Guided steps

Run the tests of one step with, for example, `python test_app.py Step1React`. Tests of later steps fail until you get there.

### Step 1: react

Write the way to a confirmed order, and the way to a sold-out one.

1. `Stock.on_OrderPlaced`: if there is enough, reduce `self.items`, remember `(item, quantity)` in `self.reserved` and return `StockReserved`. Otherwise return `StockRejected`. An item the shop does not know counts as sold out.
2. `Payment.on_OrderPlaced`: keep the customer and the amount in `self.bills`. Return nothing.
3. `Payment.on_StockReserved`: look up the bill, add `(order, cents)` to `self.charged`, and return `PaymentTaken`.
4. `Orders.on_PaymentTaken`: set the status to `confirmed` and return `OrderConfirmed`.
5. `Orders.on_StockRejected`: set the status to `cancelled` and return `OrderCancelled` with the reason `sold out`.

Why does payment listen to `OrderPlaced`, although it charges only later? `StockReserved` does not carry the amount. Payment could ask the order service, but then it would need that service to be up. It keeps a copy instead. A test stops the order service and expects the charge to work.

**Check:** `python test_app.py Step1React`, then `python shop.py happy` and `python shop.py soldout`.

### Step 2: undo

Customer `eve` has a card that is refused.

1. `Payment.on_StockReserved`: if the customer is in `self.declined`, charge nothing and return `PaymentDeclined`.
2. `Stock.on_PaymentDeclined`: put the reserved items back and return `StockReleased`.
3. `Orders.on_StockReleased`: cancel, with the reason `payment declined`.

Orders waits for `StockReleased`, not `PaymentDeclined`. So "cancelled" means that the stock is already back.

**Check:** `python test_app.py Step2Undo`, then `python shop.py declined`. The stock shows 5 mugs again.

### Step 3: the trail of causes

Look at the last column of the log: every event says `-`.

1. In `make_event`, set `causation` to the `id` of the cause, or `None` for the first event.
2. Set `correlation` to the correlation of the cause. The first event uses the order number.
3. Write `causes`: start at one event and follow `causation` back to the first. Return the types in that order.

No handler has to change. Because every event is made in one function, no service can forget its IDs.

**Check:** `python test_app.py Step3Causes`, then `python shop.py declined`. You can now read the cancellation back to its order, line by line.

### Step 4: the same event twice

Payment now dies **after** it has published `PaymentTaken`, but before its position is saved. When it starts again, it reads `StockReserved` a second time.

```bash
python shop.py twice
```

```text
 id  min  order  event            caused by
 #1    0  o1     OrderPlaced      -
 #2    0  o1     StockReserved    #1
 #3    0  o1     PaymentTaken     #2
 #4    0  o1     OrderConfirmed   #3
 #5    0  o1     PaymentTaken     #2
 #6    0  o1     OrderConfirmed   #5
order o1: confirmed
stock: {'mug': 4, 'lamp': 1}
charges: [('o1', 900), ('o1', 900)]
emails: 0
sales: 0
stuck: []
```

Ann paid twice. Note events 3 and 5: they have **different** IDs and the same cause. The services after payment cannot see that event 5 is a repeat. The repeat must be stopped where it happens.

In `Service.receive`, remember the `id` of each event in `self.seen`, and return no new events for one you have seen. One change protects all services.

**Check:** `python test_app.py Step4Twice`, then play `twice` again. One charge, and four events.

### Step 5: join later

Now the gain. Add two services without changing any that exist.

1. `Notification.on_OrderConfirmed` and `on_OrderCancelled`: add `(customer, text)` to `self.sent`. Put the order number in the text, and the reason if it was cancelled.
2. `Sales.on_OrderConfirmed`: add the amount to `self.total`.
3. `join` adds a service to a shop that has been running for a while. Play it first:

```bash
python shop.py late
```

```text
emails: 3
  to ann: Order o1 is confirmed
  to bob: Order o2 is confirmed
  to cat: Order o3 is confirmed
sales: 3600
```

(These are the last lines before `stuck`.) The report is right: it needs all of history. But Ann and Bob, whose orders were finished before, have just received an email about them. **Change `join`** so that `notification` starts at the end of the log, `len(log.events)`, and other services at 0.

Why does `OrderConfirmed` carry the customer? A mailer that joins while an order is in progress never saw its `OrderPlaced`. One of the tests tries this.

**Check:** `python test_app.py Step5Join`, then play `late` again. One email, and the same total.

### Step 6: find what did not happen

Payment is down for 20 minutes:

```bash
python shop.py outage
```

During the outage the log ends with `StockReserved`. That is a normal event. Nothing in the log says that something is missing.

`Monitor` gets every event. It overrides `receive`, so it needs no `on_` methods.

1. In `receive`: when an order is placed, note its time (`event["at"]`) in `self.open`. When it is confirmed or cancelled, remove it. Always note the latest event type in `self.last`.
2. In `stuck(now)`: return `(order, minutes open, last event type)` for each open order that is **more than** `self.deadline` minutes old.

The monitor knows only how an order begins and ends. You can add a step in the middle of the flow without touching it.

**Check:** `python test_app.py Step6Stuck`, then play `outage` again:

```text
stuck: [('o1', 20, 'StockReserved')]
```

After the outage the list is empty: payment read the waiting event and the order went on.

## Expected behaviour

When all steps are done, `python test_app.py` ends with `OK`, and `python shop.py declined` prints this:

```text
 id  min  order  event            caused by
 #1    0  o1     OrderPlaced      -
 #2    0  o1     StockReserved    #1
 #3    0  o1     PaymentDeclined  #2
 #4    0  o1     StockReleased    #3
 #5    0  o1     OrderCancelled   #4
order o1: cancelled
stock: {'mug': 5, 'lamp': 1}
charges: []
emails: 1
  to eve: Order o1 is cancelled: payment declined
sales: 0
stuck: []
```

## Test cases

`python test_app.py` runs everything. Add `--solution` to test the solution, and to `shop.py` to play a story with it.

| Group | What it checks |
|---|---|
| `Step1React` | The normal flow, sold out, an unknown item, payment without the order service |
| `Step2Undo` | Stock comes back after a refused card, and can be sold again |
| `Step3Causes` | The correlation, the direct cause, the chain back |
| `Step4Twice` | A repeated event charges and reserves once; two equal orders are two orders |
| `Step5Join` | Emails, a report from history, no old emails, an order in progress |
| `Step6Stuck` | The deadline, finished and recovered orders, an event never published |

## Failure scenarios to try

Say what you expect before you play each one. Finish the six steps first.

1. **A crash after publishing.** `python shop.py twice`. The event is delivered again, and ignored.
2. **A long outage.** `python shop.py outage`. No event is lost, because the log keeps it. The order is late, and the monitor says so.
3. **A crash before publishing.** `python shop.py gap`. Payment saves the charge and dies before `PaymentTaken` is published:

   ```text
   order o1: placed
   stock: {'mug': 4, 'lamp': 1}
   charges: [('o1', 900)]
   emails: 0
   sales: 0
   stuck: [('o1', 20, 'StockReserved')]
   ```

   Ann has paid, and her order waits for ever. The event **is** delivered again, but step 4 ignores it, because it was already seen. Now remove your change of step 4 for a moment and play `gap` again. The order is confirmed, and Ann has paid twice. Remembering the event is not enough, and forgetting it is not either. The service must save its data **and** the events it wants to publish in one step. That is the [transactional outbox](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md).
4. **A renamed field.** In `make_event("PaymentTaken", ...)`, rename `cents` to `amount`. Do any tests fail? `Orders` takes the amount from its own row, so nothing breaks. Now rename `cents` in `OrderConfirmed`. `Sales` breaks, although you never touched it. The services do not call each other, and still depend on each other's events.

## Independent challenges

No steps and no solution. Write a test for each before you write the code.

1. **An outbox.** Let `receive` save the new events in a list inside the service, in the same step as `seen`. Let the log publish from that list after each delivery and after a restart. Then `gap` must end with one charge and a confirmed order. Which events can now be published twice?
2. **Orchestration.** Write an `Orchestrator` that sends commands such as `ReserveStock` and `ChargeCard` and keeps the state of each order. Compare the number of events, and what you must change to add a fraud check between stock and payment.
3. **A cancel button.** The customer cancels while payment is down. Which event do you publish, and what does payment do when it comes back and first reads `StockReserved`?
4. **A loop.** Add a loyalty service that gives points for `PaymentTaken` and publishes `PointsAdded`, and a service that reacts to `PointsAdded` with a gift order. Make them run for ever, then stop the loop with a hop limit in `make_event`.
5. **Two mailers.** Run two instances of `Notification` with one shared position, so that each event goes to one of them. What does `seen` have to become?

## What you learned

- In choreography, the flow exists only as the sum of the reactions. A missing reaction produces no error.
- A service that keeps its own copy of the facts it needs can work while others are down.
- An undo is a new action with its own events, not a return to the past.
- IDs for correlation and causation belong in the one function that makes events.
- A repeated event must be stopped by the service that receives it. Later services see new IDs.
- A new reader chooses where to start. Reports want history. Anything with an outside effect usually does not.
- Only a deadline finds what did not happen.
- Saving data and publishing an event are two steps, and a crash fits between them.
