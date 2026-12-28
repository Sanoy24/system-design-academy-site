# Domain-Driven Design and Boundaries

> Build a shared language, sort subdomains, draw bounded contexts, protect your model with an anti-corruption layer, and keep aggregates small.

Source: https://sanoy24.github.io/system-design-academy-site/ddd/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Where a word changes its meaning, a boundary is near. Give each side a model of its own.

Three people at the shop are talking about "order 1042". The payments developer says it is finished, because the money arrived. The warehouse says it has not started, because nothing has been packed. Customer support says there are two of them, because it will leave in two parcels.

All three are right. The word "order" means a different thing to each. A program that tries to hold all three meanings in one `Order` class grows a status field with nineteen values, and every team must change it to add one.

Where should the line between two meanings fall? And once a module has its own meaning of "order", which objects inside it must change together, so that two requests at the same moment cannot break a rule?

## What you will learn

By the end of this chapter you should be able to:

- Build a shared language with the people who know the business, and keep it in the code.
- Sort parts of a system into core, supporting and generic subdomains.
- Draw bounded contexts and name the relationships between them.
- Protect your model from another system's model with an anti-corruption layer.
- Tell entities from value objects, and design small aggregates.
- Stop two concurrent requests from breaking an aggregate's rule.
- Test a proposed boundary before you build a service around it.

You need [Hexagonal and Clean Architecture](https://sanoy24.github.io/system-design-academy-site/hexagonal-clean/index.md), which left a question open: does "order" mean the same in shipping and in payments? [Transactions](https://sanoy24.github.io/system-design-academy-site/transactions/index.md) and [the lost update problem](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md#two-people-one-order) help with the middle of the chapter.

## A hospital

In a hospital, the word "patient" is used on every floor. To the ward, a patient is a person in a bed with a temperature and a medicine schedule. To the accounts office, a patient is an insurer, a list of charges and a balance. To the kitchen, a patient is a bed number and "no nuts".

Nobody tries to design one patient form with every field for everyone. Each department keeps its own record, and they share a patient number so that the records can be matched. When the ward tells accounts that something happened, it uses a short agreed message, not its whole chart.

The comparison is weak in one way. Hospital departments already exist, with walls and doors. In software you have to discover where they are, and a wrong wall costs much to move.

**Domain-Driven Design** (DDD) is an approach to building software around a model of the business. The **domain** is the area of activity the software is about. A **model** is a simplified description of it, chosen for a purpose, and written in words, diagrams and above all code. The approach was described by Eric Evans, whose free [DDD Reference](https://www.domainlanguage.com/wp-content/uploads/2016/05/DDD_Reference_2015-03.pdf) summarises its patterns.

## One language

Business experts say "we hold the goods for half an hour". The code says `updateInventoryStatus(2)`. Someone has to translate, every time, in both directions, and each translation can be wrong.

A **ubiquitous language** is Evans's name for the cure. His reference defines it as "A language structured around the domain model and used by all team members within a bounded context to connect all the activities of the team with the software." A **bounded context** is the area where one such language holds. It gets its own section below.

In practice:

1. Listen for the nouns and verbs that experts use: *reserve*, *release*, *dispatch*, *back-order*.
2. Use them as the names of classes, methods and events. `reservation.expire()`, not `set_status(3)`.
3. When two experts use one word differently, do not average them. You have found an edge.
4. When the code needs a concept that has no word, ask. Often the business has one, or has a problem nobody had named.

Take the half hour. A conversation reveals that a hold is not a status of a product. It is a thing with an owner and an end time, which can expire or be confirmed. So the model gets a `Reservation`. A column named `status` could not have told you that.

## Subdomains: where to spend effort

Not every part of a business deserves the same care. A **subdomain** is one area of the problem. Three kinds are usually named. AWS's guidance [defines them](https://docs.aws.amazon.com/prescriptive-guidance/latest/modernization-decomposing-monoliths/decompose-subdomain.html) as core, "a key differentiator for the business"; supporting, "possibly related to business but not a differentiator"; and generic, "not business-specific".

Suppose, as an example, that our shop wins customers by promising dispatch on the same day.

| Subdomain | Kind | What to do |
|---|---|---|
| Stock promises and dispatch | Core | Your best people, a rich model |
| Catalogue pages | Supporting | Build it simply |
| Payments, tax, email | Generic | Buy or use a library |

The labels depend on the business. For a company that sells payment processing, payments is the core. Evans's advice for the core is direct: "Make the core small. Apply top talent to the core domain, and recruit accordingly."

A subdomain is part of the **problem**. A bounded context is part of your **solution**. Ideally they line up, but an old system often has one context that smears across several subdomains.

## Bounded contexts

One model for the whole company sounds tidy and does not work. Martin Fowler describes [a utility company where "meter" meant subtly different things](https://martinfowler.com/bliki/BoundedContext.html) to different parts of the organisation.

A **bounded context** is an explicit boundary inside which one model and one language apply, and every term has one meaning. Evans's advice is to "Explicitly define the context within which a model applies", in terms of team organisation, use within the application, and physical forms such as code bases and database schemas.

Here is "order" in the shop. **Sales** is what the earlier chapters called the orders module. Now that three contexts have an "order", it needs a name of its own.

| Context | What an "order" is there | Its own word |
|---|---|---|
| Sales | A customer's agreed choice of goods and prices | Order |
| Payments | An amount that is owed | Charge |
| Shipping | A box with a weight and an address | Parcel |

These share one thing: the order id. They do not share a class, a table or a list of statuses. Sales can add gift messages without telling payments. Shipping can split one order into two parcels without sales changing what an order is.

Some data is copied. The price is stored in the order line **and** as the amount of the charge. This is not the mistake it looks like: they are different facts, "what we offered" and "what is owed", which happen to be equal today.

How big is a context? It is a boundary of **meaning**, not of deployment. It can be a module in a monolith, as in the last two chapters, or a [service](https://sanoy24.github.io/system-design-academy-site/microservices/index.md), or a whole legacy system. Two contexts may live in one program. In the shop, sales and stock have different words and rules, and they also change together. So they stay as two modules in one program, as [Microservices](https://sanoy24.github.io/system-design-academy-site/microservices/index.md) later concludes from their release history.

## Context maps: how contexts relate

Contexts must talk. A **context map** shows each context, who depends on whom, and how the translation is done. It records teams and politics as much as code.

In a relationship, **upstream** is the side whose changes affect the other, and **downstream** is the side that has to cope.

```mermaid
flowchart TB
  C["Catalogue"] --> S["Sales"]
  S --> P["Payments"]
  S --> H["Shipping"]
  K["Courier's system"] --> H
```

An arrow points from upstream to downstream: it shows which way the **model's influence** flows, not who calls whom. Shipping calls the courier, and still the courier is upstream, because shipping must cope with its codes.

Evans names these relationships, among others.

| Relationship | Meaning | Choose it when |
|---|---|---|
| Partnership | Two teams succeed or fail together and plan jointly | Neither can ship without the other |
| Shared kernel | A small part of the model and code is shared | Teams are close and change it together |
| Customer/supplier | Upstream plans for downstream's needs | Both are yours, with agreed priorities |
| Conformist | Downstream adopts upstream's model as it is | Upstream will not change for you |

| Relationship | Meaning | Choose it when |
|---|---|---|
| Anti-corruption layer | Downstream translates into its own model | The foreign model would damage yours |
| Open-host service | Upstream offers one protocol for all users | Many consumers |
| Published language | A documented shared format | Partners need a stable contract |
| Separate ways | No integration at all | The link costs more than it gives |

Evans also names the **big ball of mud**, a region with mixed models and no real boundaries. Draw it honestly on the map and keep its habits out of the rest.

The shared kernel is the tempting one. A `common` library with `Order`, `Customer` and `Money` in it starts small. If `Order` goes in, every context is coupled again. Keep a kernel to things that hardly change, such as `Money`.

### The anti-corruption layer

A courier reports `"OFD"`, `"DLV"` and `"RTS"`, weights in pounds and its own reference. If those codes spread through shipping, every rule there is written in the courier's language, and changing courier means changing the rules.

An **anti-corruption layer** is a translator at the edge. Evans's words: "As a downstream client, create an isolating layer to provide your system with functionality of the upstream system in terms of your own domain model." In [ports and adapters](https://sanoy24.github.io/system-design-academy-site/hexagonal-clean/index.md#ports-and-adapters) terms it lives in an adapter, with more care given to meaning.

It should translate and refuse, and not decide business matters. It costs something: Microsoft's description of the pattern lists that it [adds latency and another thing to maintain](https://learn.microsoft.com/en-us/azure/architecture/patterns/anti-corruption-layer). Skip it when the other model is good and close to yours, and conform instead.

## Entities and value objects

Inside one context, objects differ in one important way: does it matter **which one** it is?

An **entity** has an identity that lasts while its attributes change. Order `o1` is still `o1` after its address changes. Two orders with identical lines are still two orders. A **value object** is only its attributes. Any 9 euros is as good as any other, so two `Money(900, "EUR")` are equal.

(This is Evans's sense of entity. The "Entities" circle of [Clean Architecture](https://sanoy24.github.io/system-design-academy-site/hexagonal-clean/index.md#clean-architecture) is wider: it holds enterprise business rules, which in DDD terms live in entities, value objects and aggregates.)

Evans advises to "Treat the value object as immutable", meaning it is never changed, only replaced. That removes a whole family of bugs: no one can alter a price that another object also holds. It also gives rules a home. `Money` refuses to add euros to dollars, so no caller has to remember.

The same thing can be either, depending on the context. An address is a value in sales: change a letter and it is another address. A courier that manages delivery points, each with its own history, would model it as an entity. Prefer values, and add identity only when something must be followed over time.

## Aggregates

In our shop an order has at most five items, because larger ones go to the wholesale desk. Where is that rule checked? If any code can insert an order line, the answer is "wherever someone remembered".

An **aggregate** is a cluster of entities and value objects that is changed as one unit, to keep its rules true. One entity is its **root**. Outside code holds a reference to the root only, and every change goes through it.

An **invariant** is a rule that must always be true. Vaughn Vernon, in [the first part of his essay on aggregate design](https://www.dddcommunity.org/wp-content/uploads/files/pdf_articles/Vernon_2011_1.pdf), defines it as "a business rule that must always be consistent", and here he means consistent within one transaction.

```mermaid
flowchart TB
  subgraph A["Order aggregate"]
    R["Order (root)"] --> L["Lines and prices<br/>(value objects)"]
  end
  A -. "customer id" .-> C["Customer aggregate"]
  A -. "product id" .-> P["Product aggregate"]
```

Solid arrows mean "holds". Dotted arrows mean "refers to by id".

1. The order and its lines are loaded together, changed together and saved together.
2. The customer and product are other aggregates. The order keeps their **ids**, not the objects.
3. The price is copied into the line, so a later price change does not alter an old order.

Vernon's four rules of thumb are a good checklist.

| Rule | Why |
|---|---|
| Model true invariants in consistency boundaries | Cluster only what a rule binds |
| Design small aggregates | Less loading, fewer clashes |
| Reference other aggregates by identity | No accidental changes across the boundary |
| Use eventual consistency outside the boundary | One aggregate per transaction |

**By id, not by object.** If `Order` held a `Customer` object, any code with an order could change the customer, and saving "the order" would have to save the customer too. The boundary would be gone without anyone deciding to remove it. It would also stop either from moving to another database.

**Small.** A tempting design puts all of a customer's orders inside `Customer`. Then adding a line to one order loads them all, and two unrelated edits clash.

**One per transaction.** Vernon calls this limit "a rule of thumb" that "should be the goal in most cases". When two aggregates must be brought into line, the first saves and announces it, and the second follows a moment later: **eventual consistency**. He suggests [asking whose job it is](https://www.dddcommunity.org/wp-content/uploads/files/pdf_articles/Vernon_2011_2.pdf) to make the data consistent. If it is the job of the user doing this action, try one transaction. If it is another user's job, or the system's, later is fine.

The shop breaks the rule in one place. Placing an order also reserves stock in the same [transaction](https://sanoy24.github.io/system-design-academy-site/monoliths-modularity/index.md#calls-events-and-transactions-between-modules). That is a choice, made while both live in one database, and written down as future work if they are ever split.

### A rule in memory is not enough

`order.add` checks the limit. But it checks the copy in memory. Two requests can each load an order with four items, each add one, and each pass.

The fix is [optimistic concurrency](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md#two-people-one-order). The root carries a **version**. Saving says "update this order **if its version is still the one I loaded**, and raise the version". If zero rows change, someone else saved first. The whole aggregate shares the root's version, so a change to any line counts. The other fix is to lock the row when loading it, [pessimistic locking](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md), which makes the second request wait.

## Repositories and domain events

A **repository** loads and saves whole aggregates and looks, to its user, like a collection of them: `orders.get(id)`, `orders.save(order)`. There is one per aggregate root, never one for order lines, because lines saved on their own would skip the root's rules. Evans's description is "the illusion of an in-memory collection of all objects of that aggregate's root type". It is a port in the sense of the last chapter.

A repository is not the tool for every read. A sales report needs a query, not a thousand aggregates.

A **domain event** records "Something happened that domain experts care about", in Evans's words: `OrderPlaced`, not `RowUpdated`. The aggregate collects events as it changes, and the repository stores them in the same transaction as the change, which is the [outbox](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md#the-transactional-outbox). Domain events inside a context can be renamed freely. What other contexts receive is an [integration event](https://sanoy24.github.io/system-design-academy-site/event-driven/index.md#how-much-should-an-event-carry), a published contract.

## Testing a boundary

A boundary is a guess. Test it before it is expensive, with three questions.

| Question | Sign of a bad cut | How to check |
|---|---|---|
| What changes together? | Most features edit both sides | [Count joint releases](https://sanoy24.github.io/system-design-academy-site/microservices/index.md#who-really-releases-alone) or commits |
| What must be saved in one transaction? | An invariant spans both | List the rules and the data each reads |
| How chatty is it? | One action needs many calls across | Walk through real use cases |

**Chattiness** deserves arithmetic. Suppose, as an example, that showing one order with 5 lines asks another context for each product's name and then its stock. That is 10 calls. As function calls they hardly matter. As network calls of 20 ms each, one after another, they take 200 ms. Either the data is on the wrong side, or the caller should keep a copy of what it needs.

Also say each rule aloud and ask **which context owns it**. A rule that needs "ask them, then decide, and hope nothing changed" belongs where the data is.

When a boundary passes, it is a candidate for a module first. Moving a boundary between modules is a refactoring. Between services it is a migration.

## Build it

Three programs and a repository file, all standard library.

### The aggregate

Save this as `order.py`.

```python
"""The Order aggregate: one root that guards its own rules."""
from dataclasses import dataclass

MAX_ITEMS = 5  # larger orders go to the wholesale desk


class Refused(Exception):
    pass


@dataclass(frozen=True)  # a value object: no id, never changes
class Money:
    cents: int
    currency: str = "EUR"

    def __add__(self, other):
        if other.currency != self.currency:
            raise Refused("cannot add different currencies")
        return Money(self.cents + other.cents, self.currency)

    def times(self, n):
        return Money(self.cents * n, self.currency)


@dataclass(frozen=True)  # also a value object
class Line:
    sku: str           # the product, by id
    qty: int
    unit_price: Money  # the price on the day, copied


class Order:  # an entity, and the root of the aggregate
    def __init__(self, order_id, customer_id, lines=(),
                 status="draft", version=0):
        self.id, self.customer_id = order_id, customer_id
        self.status, self.version = status, version
        self._lines = list(lines)
        self.new_lines, self.events = [], []  # not yet saved

    def __eq__(self, other):
        return isinstance(other, Order) and other.id == self.id

    @property
    def lines(self):
        return tuple(self._lines)  # callers cannot append to it

    @property
    def items(self):
        return sum(line.qty for line in self._lines)

    @property
    def total(self):
        amounts = [x.unit_price.times(x.qty) for x in self._lines]
        return sum(amounts, Money(0))

    def add(self, sku, qty, unit_price):
        if self.status != "draft":
            raise Refused("a placed order cannot change")
        if qty < 1 or self.items + qty > MAX_ITEMS:
            raise Refused(f"an order holds 1 to {MAX_ITEMS} items")
        line = Line(sku, qty, unit_price)
        self._lines.append(line)
        self.new_lines.append(line)

    def place(self):
        if self.status != "draft" or not self._lines:
            raise Refused("only a draft with lines can be placed")
        self.status = "placed"
        self.events.append(("OrderPlaced", self.id, self.total.cents))


if __name__ == "__main__":
    print("Money(500) == Money(500):", Money(500) == Money(500))
    a, b = Order("o1", "ana"), Order("o2", "ana")
    for order in (a, b):
        order.add("mug", 2, Money(900))
    print("same lines:", a.lines == b.lines, "| same order:", a == b)
    try:
        a.add("mug", 4, Money(900))
    except Refused as why:
        print("refused:", why)
    a.place()
    print(a.status, a.total.cents, a.events)
```

```text
Money(500) == Money(500): True
same lines: True | same order: False
refused: an order holds 1 to 5 items
placed 1800 [('OrderPlaced', 'o1', 1800)]
```

Two `Money` values are equal by content. Two orders with identical lines are different orders, because `Order` compares ids. The sixth item is refused inside the root. Python cannot stop a caller from reaching into `_lines`, so a [boundary check](https://sanoy24.github.io/system-design-academy-site/monoliths-modularity/index.md#build-it) and review still matter.

### Two requests at once

Save this as `repository.py`.

```python
"""Load and save whole Order aggregates, on SQLite."""
import sqlite3

from order import Line, Money, Order

SCHEMA = """
CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY,
  customer_id TEXT, status TEXT, version INT);
CREATE TABLE IF NOT EXISTS lines (order_id TEXT, sku TEXT,
  qty INT, cents INT);
CREATE TABLE IF NOT EXISTS outbox (event TEXT, order_id TEXT,
  cents INT);
"""


class Conflict(Exception):
    """Someone saved this aggregate after it was loaded."""


def connect(path):
    db = sqlite3.connect(path, timeout=5, autocommit=True)
    db.executescript(SCHEMA)
    return db


class Orders:  # the repository: one per aggregate root
    def __init__(self, db, check_version=True):
        self.db, self.check_version = db, check_version

    def add(self, order_id, customer_id):
        self.db.execute(
            "INSERT INTO orders VALUES (?, ?, 'draft', 0)",
            (order_id, customer_id))

    def get(self, order_id):
        customer, status, version = self.db.execute(
            "SELECT customer_id, status, version FROM orders "
            "WHERE id = ?", (order_id,)).fetchone()
        rows = self.db.execute(
            "SELECT sku, qty, cents FROM lines WHERE order_id = ?",
            (order_id,))
        lines = [Line(s, q, Money(c)) for s, q, c in rows]
        return Order(order_id, customer, lines, status, version)

    def save(self, order):
        """Call inside a transaction."""
        sql = ("UPDATE orders SET status = ?, version = version + 1 "
               "WHERE id = ?")
        values = [order.status, order.id]
        if self.check_version:
            sql += " AND version = ?"
            values.append(order.version)
        if self.db.execute(sql, values).rowcount != 1:
            raise Conflict(order.id)
        for x in order.new_lines:
            self.db.execute(
                "INSERT INTO lines VALUES (?, ?, ?, ?)",
                (order.id, x.sku, x.qty, x.unit_price.cents))
        for event in order.events:  # same transaction as the change
            self.db.execute(
                "INSERT INTO outbox VALUES (?, ?, ?)", event)
```

The order of the two reads in `get` matters. It reads the version first and the lines second. If another request saves in between, the object holds an old version with new lines, and its own save is refused. The other way round, a new version with old lines would pass the check.

Save this as `two_edits.py`. It uses two database connections, as two requests would, and orders the steps so that both load before either saves.

```python
"""Two requests at once, on two real database connections."""
import os
import tempfile
from contextlib import contextmanager

from order import Money, Refused
from repository import Conflict, Orders, connect


@contextmanager
def transaction(db):
    db.execute("BEGIN IMMEDIATE")
    try:
        yield
    except BaseException:
        db.execute("ROLLBACK")
        raise
    db.execute("COMMIT")


def new_database(folder, name):
    path = os.path.join(folder, name)
    return connect(path), connect(path)  # one per request


def two_additions(folder, check_version):
    one, two = new_database(folder, f"items{check_version}.db")
    first, second = (Orders(db, check_version) for db in (one, two))
    with transaction(one):
        first.add("o1", "ana")
        order = first.get("o1")
        order.add("mug", 4, Money(900))
        first.save(order)

    mine, yours = first.get("o1"), second.get("o1")  # both see 4
    mine.add("pen", 1, Money(200))
    yours.add("cup", 1, Money(400))
    for db, repo, order in ((one, first, mine), (two, second, yours)):
        try:
            with transaction(db):
                repo.save(order)
            print("  saved")
        except Conflict:
            print("  conflict: load again and repeat the request")
            fresh = repo.get("o1")
            try:
                fresh.add("cup", 1, Money(400))
            except Refused as why:
                print("  refused:", why)
    print(f"  items stored: {first.get('o1').items} (limit 5)")
    one.close(), two.close()


LIMIT = 50_000  # unpaid placed orders of one customer, in cents


def placed_total(db):
    return db.execute(
        "SELECT coalesce(sum(l.qty * l.cents), 0) FROM orders o "
        "JOIN lines l ON l.order_id = o.id "
        "WHERE o.customer_id = 'ana' AND o.status = 'placed'"
    ).fetchone()[0]


def two_orders(folder, guard):
    one, two = new_database(folder, f"credit{guard}.db")
    one.execute("CREATE TABLE credit (used INT, version INT)")
    one.execute("INSERT INTO credit VALUES (0, 0)")
    requests = []
    for db, order_id in ((one, "o1"), (two, "o2")):
        repo = Orders(db)
        repo.add(order_id, "ana")
        order = repo.get(order_id)
        order.add("sofa", 1, Money(30_000))
        sql = "SELECT used, version FROM credit"
        seen = db.execute(sql).fetchone()
        requests.append((db, repo, order, placed_total(db), seen))

    for db, repo, order, total, (used, version) in requests:
        amount = order.total.cents
        try:
            with transaction(db):
                if guard:  # both requests must change this one row
                    if used + amount > LIMIT:
                        raise Refused("over the credit limit")
                    done = db.execute(
                        "UPDATE credit SET used = ?, version = ? "
                        "WHERE version = ?",
                        (used + amount, version + 1, version))
                    if done.rowcount != 1:
                        raise Conflict("credit")
                elif total + amount > LIMIT:
                    raise Refused("over the credit limit")
                order.place()
                repo.save(order)
            print(f"  {order.id} placed")
        except (Refused, Conflict) as why:
            print(f"  {order.id} {type(why).__name__}: {why}")
    print(f"  placed total: {placed_total(one)} (limit {LIMIT})")
    one.close(), two.close()


with tempfile.TemporaryDirectory() as folder:
    for check in (False, True):
        print(f"One order, version check {'on' if check else 'off'}")
        two_additions(folder, check)
    print("Two orders, limit checked by reading the other orders")
    two_orders(folder, guard=False)
    print("Two orders, limit kept in one object of its own")
    two_orders(folder, guard=True)
```

```text
One order, version check off
  saved
  saved
  items stored: 6 (limit 5)
One order, version check on
  saved
  conflict: load again and repeat the request
  refused: an order holds 1 to 5 items
  items stored: 5 (limit 5)
Two orders, limit checked by reading the other orders
  o1 placed
  o2 placed
  placed total: 60000 (limit 50000)
Two orders, limit kept in one object of its own
  o1 placed
  o2 Conflict: credit
  placed total: 30000 (limit 50000)
```

Read the four blocks.

1. **Check off.** Both saves succeed and the order holds six items. Each object obeyed the rule; the stored data does not. A transaction around each save does not help, because the decision was made before it began.
2. **Check on.** The second save finds that the version moved. It loads again, sees five items, and the rule refuses. Retrying means **running the rule again on fresh data**, not writing the old object harder.
3. **Two orders.** The limit of 500 euros covers all of a customer's open orders. Each request reads the total, finds room, and saves its **own** aggregate. Both version checks pass and the total is 600. No version on `Order` can protect a rule about several orders.
4. **One object for the rule.** The limit gets its own `credit` row with a version, and both requests must change it. The second clashes; a retry would read 300 used and refuse.

In block 4 each transaction changes two aggregates, the credit and the order, against the rule of thumb. There are alternatives. One is to read the total and save the order inside a single [serializable transaction](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md), and to retry when the database aborts it. Others are to reserve credit first and place the order in a second step, undoing the reservation if that fails, or to accept that the limit can be passed briefly and cancel afterwards. Ask the business which of these it prefers. Whatever you choose, do not write "the limit is always respected" about a rule that only one aggregate at a time enforces. In a full system the credit must also come down when an order is paid or cancelled.

### Three meanings and a translator

Save this as `contexts.py`.

```python
"""Three meanings of "order", and a layer against a fourth."""
from dataclasses import dataclass
from datetime import datetime, timezone
from enum import Enum

# What Sales publishes. Others depend on this, not on Sales' classes.
ORDER_PLACED = {
    "order_id": "o1", "total_cents": 1800,
    "address": "4 Hill Road", "lines": [{"sku": "mug", "qty": 2}]}


@dataclass(frozen=True)
class Charge:  # Payments: money owed. No products, no address.
    order_id: str
    cents: int


@dataclass(frozen=True)
class Parcel:  # Shipping: a thing to move. No prices.
    order_id: str
    address: str
    grams: int


WEIGHTS = {"mug": 350}  # Shipping's own data


def payments_view(event):
    return Charge(event["order_id"], event["total_cents"])


def shipping_view(event):
    grams = sum(WEIGHTS[x["sku"]] * x["qty"] for x in event["lines"])
    return Parcel(event["order_id"], event["address"], grams)


# Anti-corruption layer: a courier's words end here.
class Status(Enum):
    ON_THE_WAY = "on the way"
    DELIVERED = "delivered"
    RETURNING = "coming back"


COURIER_CODES = {"OFD": Status.ON_THE_WAY, "DLV": Status.DELIVERED,
                 "RTS": Status.RETURNING}


class CannotTranslate(Exception):
    pass


@dataclass(frozen=True)
class Tracking:
    order_id: str
    status: Status
    at: datetime


def from_courier(message):
    try:
        prefix, order_id = message["REF"].split("-", 1)
        if prefix != "SHOP":
            raise CannotTranslate(f"not ours: {message['REF']}")
        return Tracking(
            order_id, COURIER_CODES[message["ST"]],
            datetime.fromtimestamp(int(message["TS"]), timezone.utc))
    except (KeyError, ValueError) as error:
        why = f"bad or unknown field: {error}"
        raise CannotTranslate(why) from error


print(payments_view(ORDER_PLACED))
print(shipping_view(ORDER_PLACED))
for message in (
        {"REF": "SHOP-o1", "ST": "DLV", "TS": "1767225600"},
        {"REF": "SHOP-o1", "ST": "HLD", "TS": "1767225600"}):
    try:
        t = from_courier(message)
        print(t.order_id, t.status.value, t.at.date())
    except CannotTranslate as why:
        print("set aside:", why)
```

```text
Charge(order_id='o1', cents=1800)
Parcel(order_id='o1', address='4 Hill Road', grams=700)
o1 delivered 2026-01-01
set aside: bad or unknown field: 'HLD'
```

One published event becomes a `Charge` with no goods in it and a `Parcel` with no prices. Each context takes only what it needs and adds what it owns, here the weight. The courier's unknown code `HLD` is set aside for a person to look at. Guessing "on the way" would put a wrong fact into the model, where nothing would ever question it.

## Worked example

The shop wants **gift orders**: the buyer pays, another person receives, and the parcel must not show prices.

**1. Words.** A talk with support shows that "customer" now means two people. The model says **buyer** and **recipient**.

**2. Which contexts change?** Sales records the choice and the recipient's address. Payments does not change at all: an amount is owed by the buyer. Shipping needs a flag, "no prices on the slip". Catalogue does not change.

**3. The event.** `OrderPlaced` gains `recipient` and `hide_prices` as new optional fields, so that readers who ignore them [keep working](https://sanoy24.github.io/system-design-academy-site/microservices/index.md#which-changes-are-safe).

**4. Aggregates.** The gift message and recipient are value objects inside the order. No rule connects a gift order to anything else, so no new aggregate appears.

**5. A rule that was asked for.** "A buyer may send at most three gifts a day to one address." This spans orders. A check by query would fail as block 3 did. The team asks what happens if a fourth slips through, hears "support cancels it", and checks it **after** placing, by a handler of `OrderPlaced`. It is written down as eventually enforced, not as always true.

Two contexts changed, sales and shipping. That is a sign the cut is reasonable: the feature is about choosing and delivering. Had it needed edits in all five, the boundaries would deserve another look.

## Trade-offs

| Choice | Good at | Pays with | Suits |
|---|---|---|---|
| One model for all | No translation at first | Every change touches everyone | Small, one-team systems |
| Bounded contexts | Teams and words stay independent | Copies, translation, delay | Several areas with their own rules |
| Large aggregates | More rules held at once | Clashes, slow loading | Rarely the right choice |
| Small aggregates | Little contention | Some rules become eventual | Most systems |

**What DDD costs.** It needs time with people who know the business, and they are busy. The patterns add classes, mappers and events. For a form that saves rows, that is waste. Use the full method on the core subdomain, where the rules are hard and change often, and write simple code elsewhere.

**What it cannot do.** It does not produce the right boundaries by itself. Models that looked correct turn out wrong when the business changes. Keep boundaries cheap to move for as long as you can.

**A lighter version** is often enough: a shared glossary, one module per context, aggregates only where there is an invariant.

## In real systems

**Microsoft's** architecture guidance uses these patterns to find service boundaries, with the principle that a microservice should be [no smaller than an aggregate and no larger than a bounded context](https://learn.microsoft.com/en-us/azure/architecture/microservices/model/tactical-ddd). Its drone delivery example keeps `Delivery`, `Package`, `Drone` and `Account` as separate aggregates that refer to one another by id.

**AWS's** guidance on splitting a monolith by subdomain lists the catch next to the benefit: it [can create too many microservices, and business subdomains are difficult to identify](https://docs.aws.amazon.com/prescriptive-guidance/latest/modernization-decomposing-monoliths/decompose-subdomain.html).

**Entity Framework Core**, a .NET database library, builds in the version check. A property marked as a [concurrency token](https://learn.microsoft.com/en-us/ef/core/saving/concurrency) is added to the `WHERE` clause of an update, and if no row matches, saving throws `DbUpdateConcurrencyException`. It protects the rows that are updated. For an aggregate spread over several tables, make sure that every change also updates the root's token.

**Azure's** anti-corruption layer pattern applies Evans's idea to [migration from a legacy system](https://learn.microsoft.com/en-us/azure/architecture/patterns/anti-corruption-layer), so that the old system's semantics do not shape the new one. [The strangler pattern](https://sanoy24.github.io/system-design-academy-site/strangler/index.md) uses it in that way.

## Common mistakes

**Patterns without the language.** Classes named `OrderAggregateRoot` and no talk with an expert give the cost without the gain.

**An anaemic model.** Entities with only getters and setters, and every rule in "service" classes, let any caller skip a rule.

**One giant aggregate.** It makes all rules easy and all users collide.

**Aggregates drawn from the data model.** A foreign key is not a reason to cluster. An invariant is.

**Trusting the check in memory.** Without a version or a lock, two requests both pass.

**Retrying a conflict by saving again.** Load, run the rule, then save.

**One context per noun.** A "customer service", a "product service" and an "order service" that must all be called for anything are one model cut into pieces.

**Sharing domain classes between services.** Every change becomes a joint release.

## Exercises

### 1. Entity or value?

For the shop, classify: a price, a parcel, a colour, a reservation, a delivery time window. Say what would change your answer for one of them.

<details><summary>Solution</summary>

Values: price, colour, time window. Entities: parcel (it is tracked, and two parcels with the same content differ) and reservation (it has an owner and a life, and can expire). A time window would become an entity if drivers booked particular slots that are later moved or cancelled, because then "which one" matters.

</details>

### 2. Remove the guard

In `two_edits.py`, the update of the `credit` row ends with `WHERE version = ?`. Remove that condition, and the last value in the tuple that filled its `?`. Predict the last block.

<details><summary>Solution</summary>

Both updates change the row, each writing `used = 30000`, so both orders are placed and the stored total is 60,000 while `credit.used` says 30,000. This is a lost update, and it is worse than having no `credit` row, because a dashboard reading `used` now lies.

</details>

### 3. Size the aggregate

A warehouse keeps free units per product. A design makes `Warehouse` the root, with all 20,000 products inside, so that "total stock never exceeds floor space" can be an invariant. What happens when 50 orders for different products arrive together? Propose another design.

<details><summary>Solution</summary>

All 50 change one aggregate and share one version. One save wins and 49 conflict and retry, then one of those wins, and so on: up to 1 + 2 + … + 50 = 1,275 attempts if every retry round lets one through. Make each product's stock its own aggregate, so different products never clash. Check floor space where goods come **in**, or as an alert, since selling only lowers stock.

</details>

### 4. Place the translator

The tax provider returns amounts as decimal strings and codes such as `T1`. Where does the translation go, and what does it do with an unknown code?

<details><summary>Solution</summary>

In an adapter owned by the context that calls the provider, behind a port that speaks of `Money` and the shop's own tax categories. It converts the string to whole cents with decimal arithmetic, never with floating point, and raises an error on an unknown code. The order then waits or is refused by a rule of the core; the adapter does not invent a rate.

</details>

### 5. Judge a split

A team proposes separate "Pricing" and "Sales" services. In the last 30 releases, Pricing changed 12 times, and 11 of those also changed Sales. Placing an order asks Pricing once per line. What would you advise?

<details><summary>Solution</summary>

11 of 12 is about 92%, so they are not independent, and a call per line is chatty. Keep them as two modules in one program. If they are to be split later, first make the call ask for all lines at once, and find out why they change together: perhaps a discount rule is half in each, and moving it whole to Pricing would cut most of the joint changes.

</details>

## Check your understanding

```quiz
? Support and shipping use "dispatched" differently. What should the team do first?
% Scenario
+ Treat it as two contexts :: Yes. A word with two meanings often marks an edge.
- Agree one company-wide definition and enforce it :: Forcing one meaning hides a real difference that the code must express.
- Add a second status field to the shared class :: That keeps one model and makes it harder to read.
- Let each developer choose :: Then the code means different things in different files.
@ ubiquitous language

? Which is best modelled as a value object?
- A customer account :: It persists while its details change.
- A shipment that is tracked for weeks :: Which shipment it is matters.
+ An amount of money :: Right. Any equal amount will do, and it never changes in place.
- A support ticket :: It has a life cycle and an identity.
@ entities and value objects

? Two requests load an order with 4 items (limit 5) and each adds one, then saves in its own transaction with no version column. What can happen?
% Debugging
- The second transaction fails because the row changed :: Without a condition or a lock, the database has no reason to object.
+ Six items are stored :: Yes. Both decided on a copy that was already out of date.
- The database enforces the limit of the aggregate :: An aggregate is a design idea; the database does not know it.
- One insert is silently ignored :: Both inserts are ordinary rows and both succeed.
@ aggregates and concurrency

? A rule says a customer's open orders may total at most 500 euros. Each order is an aggregate with a version. Is the rule safe?
- Yes, since every aggregate has a version :: Two requests change two different orders, so neither version clashes.
- Yes, if each save is in a transaction :: The total was read before, and the other order is not locked by it.
+ No, it spans two of them :: Yes. Or accept that it is checked late and corrected.
- No, because versions only work for single rows :: They can guard a whole aggregate, but only that one.
@ invariants across aggregates

? Why should `Order` hold `customer_id` and not a `Customer` object?
- Ids are faster to compare :: Speed is not the point.
- Python cannot nest objects in dataclasses :: It can.
- So that the customer can never change :: The customer aggregate changes freely, on its own.
+ To keep them apart :: Yes. The boundary stays visible and each has its own transaction.
@ reference by identity

? Your shipping module must use a courier whose codes and units are odd and change often. Which relationship fits?
% Design challenge
- Conformist, using the courier's codes everywhere :: Every rule would then depend on a model you cannot control.
+ An anti-corruption layer :: Right. The rest of shipping keeps its own words.
- Shared kernel with the courier :: You cannot jointly own code with a company that does not share it.
- Separate ways :: Shipping needs the courier to deliver anything.
@ context map

? A shop's advantage is same-day dispatch. Which deserves the richest model?
- Sending receipts by email :: This is generic and can be bought.
- The login page :: Also generic in most businesses.
+ Stock promises :: Yes. This is the core subdomain in this example.
- The footer with company details :: There are no rules to model.
@ subdomains

? What is a bounded context a boundary of?
+ A model and its language :: Yes. It may be a module, a service or a whole old system.
- A network service, one for each :: Several contexts can live in one program.
- One database table :: A context usually owns many tables.
- One team's source files and nothing else :: Team boundaries often match, but the definition is about meaning.
@ bounded contexts

? In two or three sentences: a use case fails with a version conflict. Why is "read the new version number and save the same object again" wrong?
% Short answer
= The object was changed and checked against old data, so writing it with the new number overwrites the other change or breaks a rule. Load the aggregate again, apply the action to it, let the rules run, and save that.
! What did the other request change?
@ aggregates and concurrency
```

## Summary

- A **ubiquitous language** puts the experts' words into the code. Where a word changes meaning, a boundary is near.
- **Core, supporting and generic** subdomains tell you where to spend effort.
- A **bounded context** holds one model. A **context map** shows who must adapt to whom, and an **anti-corruption layer** keeps a foreign model out.
- An **aggregate** is the unit of consistency: small, referenced by **id**, saved with a **version** check through a **repository**.
- A rule across aggregates is **not** protected by them. Give it one object, or enforce it later and say so.
- Test boundaries by **joint change, shared transactions and chattiness**.

You now have modules with clear meanings, clean insides and rules that hold. When should one of those contexts become a program of its own, and what does that cost? That is the subject of [Microservices and When Not to Use Them](https://sanoy24.github.io/system-design-academy-site/microservices/index.md).

## Mastery checklist

```checklist
I can write a short glossary for one context using the experts' words
I can label subdomains as core, supporting or generic and give a reason
I can say what "order" means in two contexts and how they are matched
I can draw a context map and say what each arrow means
I can write a translator that refuses what it does not understand
I can design an aggregate around a true invariant
I can show how two requests break a rule and stop them with a version
I can spot a rule that spans aggregates and say how it is enforced
I can test a proposed boundary with three questions
```
