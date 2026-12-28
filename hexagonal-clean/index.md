# Hexagonal and Clean Architecture

> Ports, adapters and the dependency rule in working code. Dependency inversion against injection, and one test suite for fake and real adapters.

Source: https://sanoy24.github.io/system-design-academy-site/hexagonal-clean/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Let the details depend on the rules, never the rules on the details. Then you can test a rule without a database.

The orders module of the shop has a clean public interface. Nobody outside reaches into it. Inside it, though, one function reads the web request, runs SQL, checks that the customer has no unpaid order, and calls the card provider.

A developer wants to test one rule: "a customer with an unpaid order cannot place another". To test it, they need a web server, a database with the right tables and data, and a test account at the card provider. The test takes seconds, fails when the provider is slow, and so nobody writes it.

The rule itself is one `if` statement. How do you arrange a module so that the rule can be run, read and changed without any of those three?

## What you will learn

By the end of this chapter you should be able to:

- Explain dependency inversion and how it differs from dependency injection.
- Separate a module into a core, ports, and driving and driven adapters.
- State the dependency rule of Clean Architecture and place code in its circles.
- Write a use case that controls transactions without naming a database.
- Test one set of promises against both a fake and a real adapter.
- Keep money and data consistent when a process dies between two ports.
- Say when this structure is not worth its cost.

You need [Monoliths and Modular Monoliths](https://sanoy24.github.io/system-design-academy-site/monoliths-modularity/index.md), which gave each module of the shop an `api` file and a rule about who may import what. [Transactions](https://sanoy24.github.io/system-design-academy-site/transactions/index.md) helps with the second half.

## A job description

A bakery needs deliveries. It can write "Ahmed will drive his blue van to the shops", or it can write "we need someone who can take 40 trays to an address before 7 a.m.". With the first, a broken van or a holiday means rewriting the plan. With the second, any driver, a courier firm or a cargo bicycle can do the job, and a new one can be tried without touching the baking schedule.

Notice who writes the description: the bakery, in its own words, about what it needs. The courier firm does not dictate it.

The comparison is weak in one way. A human replacement notices what the description forgot, such as that the trays must stay level. A program does exactly and only what the code does. Much of this chapter is about what a written description leaves out.

## The problem in the direction of the arrows

Here is the shape of the function from the opening.

```python
def place_order(request):
    body = json.loads(request.body)              # web framework
    db = psycopg.connect(DSN)                    # database driver
    if db.execute(OPEN_ORDERS_SQL, ...).fetchone():
        return Response(409)                     # the actual rule
    cardco.Client(API_KEY).charge(...)           # provider library
    db.execute(INSERT_ORDER_SQL, ...)
```

The code that matters most to the business, the rule, depends on three things that change for reasons that have nothing to do with the business: a new framework version, a new column, a new provider. It also cannot run without them.

A first step is to move the SQL into a `store.py` file and the provider calls into a `payments.py` file. This is tidier, but the order logic still imports `store.py`, which imports the database driver. Loading the rule still loads the database. The arrow of dependency points the wrong way: from what is important and stable to the detail that changes.

## Dependency inversion

Robert C. Martin stated the **Dependency Inversion Principle** in [a 1996 article](https://cs.utexas.edu/~downing/papers/DIP-1996.pdf) in two parts: "High level modules should not depend upon low level modules. Both should depend upon abstractions." and "Abstractions should not depend upon details. Details should depend upon abstractions."

A **high level** module holds the policy: what the business does. A **low level** module holds a mechanism: how bytes are stored or sent. An **abstraction** here means a description of what can be asked for, without saying who does it: an interface.

The important part is not the interface itself but **where it lives**. The order logic declares what it needs, in its own words. The database code then imports that declaration's vocabulary and satisfies it.

```mermaid
flowchart TB
  subgraph before["Before: source depends on"]
    S1["order logic"] --> D1["SQL store"]
  end
  subgraph after["After: source depends on"]
    D2["SQL store"] --> P2["order logic<br/>and its interface"]
  end
```

Every arrow in this diagram means "imports, or uses the names of". It does not show calls.

1. Before, the order logic names the store. It cannot be loaded without it.
2. After, the store names the types declared beside the order logic. The order logic names no store.
3. At run time the call still goes from the order logic to the store. Only the source dependency turned round. That is the inversion.

This is the full form of "pass the behaviour in" from the [previous chapter](https://sanoy24.github.io/system-design-academy-site/monoliths-modularity/index.md#dependency-direction-and-cycles). The stock module can accept a function to call and name no other module. Orders can accept "something that reserves stock" and "something that takes payment" in the same way.

### It is not dependency injection

The two names are alike and are often mixed up.

**Dependency injection** is a way of handing an object its collaborators from outside, usually as constructor arguments, so that it does not create them itself. Martin Fowler's [article that gave it the name](https://martinfowler.com/articles/injection.html) compares it with a **service locator**, an object that the code asks for what it needs.

| | Inversion | Injection |
|---|---|---|
| Question | Who depends on whom in the source? | How does the object get its collaborator? |
| Seen in | Imports and declared types | Constructor or parameters |

You can have either without the other. A service whose constructor takes a `SqliteStore`, by that name, has injection and no inversion: it still depends on SQLite. A core that declares its own interface and asks a locator for an implementation has inversion and no injection. Used together they work well: inversion decides the interface, injection delivers the object.

No framework is needed for injection. Passing an argument is injection.

## Ports and adapters

Alistair Cockburn described **Hexagonal Architecture**, also called **Ports and Adapters**, in [an article dated 2005](https://alistair.cockburn.us/hexagonal-architecture/). Its stated intent is to "Allow an application to equally be driven by users, programs, automated test or batch scripts, and to be developed and tested in isolation from its eventual run-time devices and databases."

The application sits inside. It talks to the outside only through ports. Cockburn writes that "A port identifies a purposeful conversation": taking orders is one, storing them another. An **adapter** translates between a port and one particular technology. One port can have several adapters.

There are two sides.

- A **driving** (or primary) actor starts the conversation: a person at a browser, a test, a scheduled job. Its adapter, such as a web handler, calls into the application.
- A **driven** (or secondary) actor is one the application calls, to get an answer or to notify: a database, a card provider. Its adapter implements a port that the application declares.

```mermaid
flowchart LR
  W["Web adapter"] -- calls --> C["Core:<br/>use cases, rules"]
  C -- calls through<br/>a port --> S["Database<br/>adapter"]
```

These arrows mean "calls at run time". In the source code, **both** adapters depend on the core, and the core depends on neither. So on the right the source dependency points against the call, and on the left it points the same way.

The drawing is a hexagon for no deep reason. Cockburn says that "The hexagon is not a hexagon because the number six is important", but to leave room to draw as many ports and adapters as needed. He also writes that "What exactly a port is and isn't is largely a matter of taste", and favours a small number.

His rule for keeping the sides apart is that "code pertaining to the inside part should not leak into the outside part". An SQL row, an HTTP status code or a provider's error class belongs outside. An adapter translates each into the core's own terms.

## Clean Architecture

In 2012 Martin published [The Clean Architecture](https://blog.cleancoder.com/uncle-bob/2012/08/13/the-clean-architecture.html), which draws this and several related designs as concentric circles.

```mermaid
flowchart TB
  F["Frameworks and drivers"] --> A["Interface adapters"]
  A --> U["Use cases"]
  U --> E["Entities"]
```

Each arrow means "may depend on", and points inward.

1. **Entities** hold rules that would be true even without this application, such as what an order is and which state changes are legal.
2. **Use cases** hold what this application does: "place an order" is check, reserve, save, charge.
3. **Interface adapters** convert between the form that suits the inside and the form that suits a database or the web.
4. **Frameworks and drivers** are the web server, the database and their libraries.

The one rule that holds it together is the **Dependency Rule**: "source code dependencies can only point inwards." The article adds that "Nothing in an inner circle can know anything at all about something in an outer circle." That includes data formats. A row object from a database library should not travel inwards; simple data in the inner circle's form should.

The number of circles is not the point. Martin writes that "There’s no rule that says you must always have just these four."

For one module of the shop, a few files are enough.

| File | Circle | May import |
|---|---|---|
| `rules.py` | Entities | nothing of ours |
| `api.py` | Use cases and ports | `rules` |
| `store.py`, `web.py`, `fakes.py` | Adapters | `api`, `rules` |
| `main.py` | Composition root | everything |

`api.py` stays the module's public interface, as before. That table is also a set of allowed imports, so the [boundary checker](https://sanoy24.github.io/system-design-academy-site/monoliths-modularity/index.md#build-it) from the last chapter enforces it with a different list.

Two terms in the table need a definition. A **use case** is one thing an actor wants done, written as a function or a method that carries out the steps. The **composition root** is the one place that creates the concrete adapters and hands them to the core. Mark Seemann [describes it](https://blog.ploeh.dk/2011/07/28/CompositionRoot/) as "a (preferably) unique location in an application where modules are composed together", as close as possible to the entry point.

## Transactions without naming the database

Placing an order reserves stock and saves a row. Both must happen or neither. But the core may not say `BEGIN`.

The usual answer is one more port, often called a **unit of work**: a block inside which all changes happen or none do.

```text
with self.unit_of_work() as tx:
    if not tx.stock.reserve(sku, qty):
        raise Refused("out of stock")
    tx.orders.add(order)
```

The use case decides **where** the transaction begins and ends, because that is a business matter. The adapter decides **how**: `BEGIN` and `COMMIT` for SQLite, something else elsewhere.

The port must also say what it promises about two blocks at once. "All or none" is not enough. A rule that reads and then writes, such as refusing a second unpaid order, is only safe if nobody else can act between the read and the write. The core relies on that, so the port has to state it, and every adapter has to deliver it. PostgreSQL's [default level is Read Committed](https://www.postgresql.org/docs/current/transaction-iso.html), under which a plain `BEGIN` does not stop two transactions from both counting zero. [Isolation and locking](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md) explains the choices.

### A crash between two ports

The card charge is a second port, and no unit of work covers it. A provider cannot be rolled back.

| Order of steps | Process dies in between | Result |
|---|---|---|
| Charge, then save | After the charge | Money taken, no order |
| Save, then charge | Before the charge | Order saved, not paid |

The second is better, because something is left that says what still has to be done. So the use case works in three steps.

1. In one unit of work, check the rules, reserve the stock and save the order as **pending**.
2. With no unit of work open, charge the card, using the order id as an [idempotency key](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md).
3. In a second unit of work, mark the order paid, or cancel it and release the stock.

If the process dies, a recovery job finds pending orders and runs steps 2 and 3 again. The key makes the provider answer with the first result instead of charging twice.

Step 2 is outside the transaction on purpose. A network call inside it would hold locks for as long as the provider takes to answer.

## Build it

Nine small files using only the standard library. Put them in one folder. In the full shop they would live in `shop/orders/`.

### The core

Save this as `rules.py`. It imports nothing of ours.

```python
"""Business rules of the orders module. Imports nothing of ours."""
from dataclasses import dataclass

OPEN_LIMIT = 1  # unpaid orders one customer may have


class Refused(Exception):
    """A business rule said no."""


@dataclass
class Order:
    id: str
    customer: str
    sku: str
    qty: int
    cents: int
    status: str = "pending"

    def settle(self, paid):
        if self.status != "pending":
            raise Refused(f"order is already {self.status}")
        self.status = "paid" if paid else "cancelled"


def check_new_order(qty, open_orders):
    if qty < 1:
        raise Refused("quantity must be at least 1")
    if open_orders >= OPEN_LIMIT:
        raise Refused("pay your open order first")
```

Save this as `api.py`. It declares the ports with `Protocol` and holds the use case.

```python
"""Use cases of the orders module, and the ports they need."""
from typing import Protocol

from rules import Order, Refused, check_new_order


class Duplicate(Exception):
    """An order with this id exists already."""


class Orders(Protocol):
    def add(self, order: Order) -> None: ...  # may raise Duplicate
    def get(self, order_id: str) -> Order | None: ...  # a copy
    def update(self, order: Order) -> None: ...
    def open_count(self, customer: str) -> int: ...
    def pending_ids(self) -> list[str]: ...


class Stock(Protocol):
    def reserve(self, sku: str, qty: int) -> bool: ...
    def release(self, sku: str, qty: int) -> None: ...


class UnitOfWork(Protocol):
    """All changes inside one 'with' block happen, or none do.
    Two blocks never act on the same data at the same moment."""
    orders: Orders
    stock: Stock

    def __enter__(self) -> "UnitOfWork": ...
    def __exit__(self, *error) -> None: ...


class Payments(Protocol):
    def charge(self, key: str, cents: int) -> bool:
        """False means declined. One key is charged at most once."""


class OrderService:
    def __init__(self, unit_of_work, payments, price_of):
        self.unit_of_work = unit_of_work  # makes a UnitOfWork
        self.payments = payments
        self.price_of = price_of          # a function: sku -> cents

    def place(self, order_id, customer, sku, qty):
        with self.unit_of_work() as tx:
            check_new_order(qty, tx.orders.open_count(customer))
            price = self.price_of(sku)
            if price is None:
                raise Refused("unknown product")
            if not tx.stock.reserve(sku, qty):
                raise Refused("out of stock")
            tx.orders.add(Order(order_id, customer, sku,
                                qty, price * qty))
        return self.finish(order_id)

    def finish(self, order_id):
        """Charge a pending order. Safe to call again."""
        with self.unit_of_work() as tx:
            order = tx.orders.get(order_id)
        if order.status != "pending":
            return order.status
        # No unit of work is open while we wait for the provider.
        paid = self.payments.charge(order.id, order.cents)
        with self.unit_of_work() as tx:
            order = tx.orders.get(order_id)  # read again
            if order.status == "pending":
                order.settle(paid)
                if not paid:
                    tx.stock.release(order.sku, order.qty)
                tx.orders.update(order)
        return order.status

    def recover(self):
        """Run at start-up and on a timer."""
        with self.unit_of_work() as tx:
            waiting = tx.orders.pending_ids()
        return {i: self.finish(i) for i in waiting}
```

The ports are written in the words of the business: `reserve`, `open_count`, `charge`. None mentions a table or a URL. `price_of` is a port too, as small as a function, so orders does not name the catalogue module.

Python's `Protocol` allows [structural subtyping](https://docs.python.org/3.13/library/typing.html#typing.Protocol): an adapter matches by having the right methods, without importing or inheriting the protocol. Python does not check this while the program runs. Run a type checker in your build, or a missing method appears only when it is called.

### A fake, and the rules run alone

A **test double** is anything that stands in for a real collaborator in a test. Fowler's [list of kinds](https://martinfowler.com/bliki/TestDouble.html) includes the **stub**, which gives canned answers, the **mock**, which is set up to expect certain calls, and the **fake**, which has a working implementation that takes a shortcut. Save this as `fakes.py`.

```python
"""Adapters that live in memory, for tests."""
import copy
import threading

from api import Duplicate


class Memory:
    """A careful fake: it copies, rolls back and takes turns."""

    def __init__(self, stock):
        self.rows, self.free = {}, dict(stock)
        self.lock = threading.Lock()

    def __call__(self):
        return MemoryUnit(self)


class MemoryUnit:
    def __init__(self, data):
        self.data = data
        self.orders = self.stock = self

    def __enter__(self):
        self.data.lock.acquire()
        self.before = copy.deepcopy((self.data.rows, self.data.free))
        return self

    def __exit__(self, kind, error, trace):
        if kind is not None:
            self.data.rows, self.data.free = self.before
        self.data.lock.release()

    def add(self, order):
        if order.id in self.data.rows:
            raise Duplicate(order.id)
        self.data.rows[order.id] = copy.copy(order)

    def get(self, order_id):
        return copy.copy(self.data.rows.get(order_id))

    def update(self, order):
        self.data.rows[order.id] = copy.copy(order)

    def open_count(self, customer):
        return sum(o.customer == customer and o.status == "pending"
                   for o in self.data.rows.values())

    def pending_ids(self):
        return [i for i, o in self.data.rows.items()
                if o.status == "pending"]

    def reserve(self, sku, qty):
        if self.data.free.get(sku, 0) < qty:
            return False
        self.data.free[sku] -= qty
        return True

    def release(self, sku, qty):
        self.data.free[sku] += qty


class FakePayments:
    def __init__(self, decline_over=10_000):
        self.decline_over = decline_over
        self.answers, self.money_taken = {}, 0

    def charge(self, key, cents):
        if key not in self.answers:  # the same key pays once
            self.answers[key] = cents <= self.decline_over
            if self.answers[key]:
                self.money_taken += cents
        return self.answers[key]
```

Save this as `try_core.py`.

```python
"""The rules, run with no database, web server or card provider."""
from api import OrderService
from fakes import FakePayments, Memory
from rules import Refused

store = Memory({"mug": 3, "sofa": 1})
prices = {"mug": 900, "sofa": 45_000}
service = OrderService(store, FakePayments(), prices.get)


def attempt(label, *order):
    try:
        print(f"{label:16}{service.place(*order)}")
    except Refused as why:
        print(f"{label:16}refused: {why}")


attempt("two mugs", "o1", "ana", "mug", 2)
attempt("two more mugs", "o2", "ben", "mug", 2)
attempt("nothing", "o3", "ben", "mug", 0)
attempt("card declined", "o4", "cam", "sofa", 1)


class ProviderDown:
    def charge(self, key, cents):
        raise TimeoutError("no answer from the card provider")


service.payments = ProviderDown()
try:
    attempt("provider silent", "o5", "dee", "mug", 1)
except TimeoutError as error:
    print(f"{'provider silent':16}error: {error}")
attempt("dee tries again", "o6", "dee", "mug", 1)
print("stock left:", store.free)
```

```text
two mugs        paid
two more mugs   refused: out of stock
nothing         refused: quantity must be at least 1
card declined   cancelled
provider silent error: no answer from the card provider
dee tries again refused: pay your open order first
stock left: {'mug': 0, 'sofa': 1}
```

No database, no server, no card account, and the whole run takes milliseconds. `ProviderDown` is a tiny stub, and it lets you test a case that is hard to cause with a real provider. The order stays pending, its mug stays reserved, and the customer is refused a second order until it is resolved.

### The real adapters and the composition root

Save this as `store.py`. It is the driven adapter for the database.

```python
"""Driven adapter: Orders, Stock and UnitOfWork on SQLite."""
import sqlite3
from dataclasses import astuple

from api import Duplicate
from rules import Order

SCHEMA = """
CREATE TABLE IF NOT EXISTS orders_orders (id TEXT PRIMARY KEY,
  customer TEXT, sku TEXT, qty INT, cents INT, status TEXT);
CREATE TABLE IF NOT EXISTS stock_items (
  sku TEXT PRIMARY KEY, free INT);
"""


class SqliteStore:
    def __init__(self, path, stock=()):
        self.path = path
        db = sqlite3.connect(path, autocommit=True)
        db.executescript(SCHEMA)
        db.executemany(
            "INSERT OR IGNORE INTO stock_items VALUES (?, ?)",
            dict(stock).items())
        db.close()

    def __call__(self):
        return SqliteUnit(self.path)


class SqliteUnit:
    begin, end = "BEGIN IMMEDIATE", "COMMIT"

    def __init__(self, path):
        self.path = path
        self.orders = self.stock = self

    def __enter__(self):
        self.db = sqlite3.connect(
            self.path, timeout=5, autocommit=True)
        self.db.execute(self.begin)  # take the write lock now
        return self

    def __exit__(self, kind, error, trace):
        if self.db.in_transaction:
            self.db.execute(self.end if kind is None else "ROLLBACK")
        self.db.close()

    def add(self, order):
        try:
            self.db.execute("INSERT INTO orders_orders VALUES "
                            "(?, ?, ?, ?, ?, ?)", astuple(order))
        except sqlite3.IntegrityError:
            raise Duplicate(order.id) from None

    def get(self, order_id):
        row = self.db.execute(
            "SELECT * FROM orders_orders WHERE id = ?",
            (order_id,)).fetchone()
        return Order(*row) if row else None

    def update(self, order):
        self.db.execute("UPDATE orders_orders SET status = ? "
                        "WHERE id = ?", (order.status, order.id))

    def open_count(self, customer):
        return self.db.execute(
            "SELECT count(*) FROM orders_orders WHERE customer = ? "
            "AND status = 'pending'", (customer,)).fetchone()[0]

    def pending_ids(self):
        return [row[0] for row in self.db.execute(
            "SELECT id FROM orders_orders WHERE status = 'pending'")]

    def reserve(self, sku, qty):
        return self.db.execute(
            "UPDATE stock_items SET free = free - ? WHERE sku = ? "
            "AND free >= ?", (qty, sku, qty)).rowcount == 1

    def release(self, sku, qty):
        self.db.execute("UPDATE stock_items SET free = free + ? "
                        "WHERE sku = ?", (qty, sku))
```

It translates in both directions: rows become `Order` objects, and SQLite's `IntegrityError` becomes the core's `Duplicate`. In the full shop, `reserve` would call the stock module's `api` with this connection, because stock owns its table. It is inlined here to keep the program small.

Save this as `web.py`, the driving adapter. It turns a request into a call and the outcome into a status code.

```python
"""Driving adapter: turns HTTP into a call on the use case."""
import json

from api import Duplicate
from rules import Refused


def make_app(service):
    def app(environ, start_response):
        try:
            size = int(environ.get("CONTENT_LENGTH") or 0)
            body = json.loads(environ["wsgi.input"].read(size))
            order = (str(body["id"]), str(body["customer"]),
                     str(body["sku"]), int(body["qty"]))
        except (ValueError, KeyError, TypeError):
            code, answer = "400 Bad Request", {"error": "bad request"}
        else:
            try:
                status = service.place(*order)
                code, answer = "201 Created", {"status": status}
            except Refused as why:
                code, answer = "409 Conflict", {"error": str(why)}
            except Duplicate:
                code = "409 Conflict"
                answer = {"error": "id already used"}
        start_response(code, [("Content-Type", "application/json")])
        return [json.dumps(answer).encode()]
    return app
```

Save this as `main.py`. It is the only file that names every concrete class.

```python
"""Composition root: the one place that knows every concrete class."""
import io
import json
import os
import tempfile

from api import OrderService
from fakes import FakePayments  # stands in for the card provider
from store import SqliteStore
from web import make_app

PRICES = {"mug": 900}


def build(database_path):
    store = SqliteStore(database_path, stock={"mug": 3})
    service = OrderService(store, FakePayments(), PRICES.get)
    return make_app(service)


def post(app, body):
    """Call the web app as a server would, with no socket."""
    data = body.encode()
    environ = {"CONTENT_LENGTH": str(len(data)),
               "wsgi.input": io.BytesIO(data)}
    seen = []
    answer = app(environ, lambda code, headers: seen.append(code))
    print(seen[0], answer[0].decode())


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        app = build(os.path.join(folder, "shop.db"))
        order = {"id": "o1", "customer": "ana",
                 "sku": "mug", "qty": 1}
        post(app, json.dumps(order))
        post(app, json.dumps(order))
        post(app, json.dumps(order | {"id": "o2"}))
        post(app, "not json")
```

```text
201 Created {"status": "paid"}
409 Conflict {"error": "id already used"}
201 Created {"status": "paid"}
400 Bad Request {"error": "bad request"}
```

The second request repeats the first and is refused by the database's primary key, three layers in, and reported in web terms. The stock reserved before the failing insert was rolled back. A real client retrying after a lost reply would want the first answer again, not an error: that needs [stored request keys](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md).

### One contract for every adapter

The core was tested against a fake. That is only worth something if the fake behaves like the real thing. A **contract test** is a set of checks of the promises of a port, run against **every** adapter. Fowler uses the term for checks that [test doubles give the same results as the real service](https://martinfowler.com/bliki/ContractTest.html).

Save this as `contract.py`. It runs five promises against four adapters: a first-attempt fake, the careful fake, SQLite, and SQLite with each call committing alone.

```python
"""One list of promises, run against every adapter."""
import os
import tempfile
import threading

from api import Duplicate
from fakes import Memory, MemoryUnit
from rules import Order
from store import SqliteStore, SqliteUnit


class NaiveUnit(MemoryUnit):
    """A first attempt at a fake: a dictionary and nothing more."""
    def __enter__(self):
        return self

    def __exit__(self, *error):
        pass

    def add(self, order):
        self.data.rows[order.id] = order

    def get(self, order_id):
        return self.data.rows.get(order_id)


class AutocommitUnit(SqliteUnit):
    """The real database, with each call committing on its own."""
    begin = end = "SELECT 1"


def order(order_id="o1", customer="ana"):
    return Order(order_id, customer, "mug", 1, 900)


def saves_and_reads(new):
    with new() as tx:
        tx.orders.add(order())
    with new() as tx:
        return tx.orders.get("o1") == order()


def refuses_a_duplicate(new):
    try:
        with new() as tx:
            tx.orders.add(order())
            tx.orders.add(order())
    except Duplicate:
        return True
    return False


def error_undoes_all(new):
    try:
        with new() as tx:
            tx.orders.add(order())
            raise RuntimeError("something failed")
    except RuntimeError:
        pass
    with new() as tx:
        return tx.orders.get("o1") is None


def unsaved_change_is_lost(new):
    with new() as tx:
        tx.orders.add(order())
    with new() as tx:
        tx.orders.get("o1").status = "paid"  # no update() call
    with new() as tx:
        return tx.orders.get("o1").status == "pending"


def two_callers_take_turns(new):
    """Both count, then add. Only one of them may see zero."""
    seen = []
    a_looked, b_looked = threading.Event(), threading.Event()

    def buyer(order_id, mine, theirs):
        with new() as tx:
            count = tx.orders.open_count("ana")
            seen.append(count)
            mine.set()
            theirs.wait(timeout=0.5)  # give the other time to look
            if count == 0:
                tx.orders.add(order(order_id))

    threads = [
        threading.Thread(target=buyer, args=(name, mine, theirs))
        for name, mine, theirs in (("o1", a_looked, b_looked),
                                   ("o2", b_looked, a_looked))]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    return sorted(seen) == [0, 1]


CHECKS = [saves_and_reads, refuses_a_duplicate, error_undoes_all,
          unsaved_change_is_lost, two_callers_take_turns]


def naive():
    data = Memory({"mug": 3})
    return lambda: NaiveUnit(data)


def careful():
    return Memory({"mug": 3})


def sqlite(unit):
    def make():
        folder = tempfile.mkdtemp(dir=scratch)
        path = SqliteStore(os.path.join(folder, "shop.db")).path
        return lambda: unit(path)
    return make


with tempfile.TemporaryDirectory() as scratch:
    adapters = [("naive", naive), ("careful", careful),
                ("sqlite", sqlite(SqliteUnit)),
                ("autocommit", sqlite(AutocommitUnit))]
    print(f"{'promise':24}" + "".join(f"{n:11}" for n, _ in adapters))
    for check in CHECKS:
        cells = "".join(f"{'ok' if check(make()) else 'FAIL':11}"
                        for _, make in adapters)
        label = check.__name__.replace("_", " ")
        print(f"{label:24}{cells}".rstrip())
```

```text
promise                 naive      careful    sqlite     autocommit 
saves and reads         ok         ok         ok         ok
refuses a duplicate     FAIL       ok         ok         ok
error undoes all        FAIL       ok         ok         FAIL
unsaved change is lost  FAIL       ok         ok         ok
two callers take turns  FAIL       ok         ok         FAIL
```

Read the columns.

- **naive** passes the only test that most people write first. It silently overwrites a duplicate, keeps data after an error, saves changes nobody asked it to save (the caller holds the stored object itself) and lets two buyers both see zero.
- **careful** and **sqlite** agree on all five.
- **autocommit** is the real database, used wrongly. Each call is correct and the promises about the block are broken. A test against "a real database" proves nothing if the adapter's transaction handling is not the one in production.

Two passing columns mean that the adapters agree **on these five promises**. They still differ elsewhere. The fake makes every block wait for every other, for ever. SQLite gives up after 5 seconds with `database is locked`. A server database runs blocks side by side and may abort one with a serialization error, which someone must retry. When production shows a difference, add it to the contract, then make both adapters obey.

### The process dies

Save this as `crash.py`. It compares "charge, then save" with the three steps, killing the flow just before and just after the charge. The provider object lives outside the flow, as a real provider would.

```python
"""The process dies between the two sides of a payment."""
import os
import tempfile

from api import OrderService
from fakes import FakePayments
from rules import Order
from store import SqliteStore


class Crash(BaseException):
    """Stands for the process stopping at this line."""


class Dying:
    """The provider, seen by a process that dies around the call."""

    def __init__(self, provider, when):
        self.provider, self.when = provider, when

    def charge(self, key, cents):
        if self.when == "before the charge":
            raise Crash
        self.provider.charge(key, cents)
        raise Crash  # charged, but the answer is never used


def charge_then_save(service):
    """The tempting version: one port call, then the other."""
    service.payments.charge("o1", 900)
    with service.unit_of_work() as tx:
        tx.stock.reserve("mug", 1)
        tx.orders.add(Order("o1", "ana", "mug", 1, 900, "paid"))


def save_first(service):
    service.place("o1", "ana", "mug", 1)


def show(label, store, provider):
    with store() as tx:
        order = tx.orders.get("o1")
    status = order.status if order else "none"
    print(f"  {label:15}order={status:8}money taken="
          f"{provider.money_taken}")


with tempfile.TemporaryDirectory() as folder:
    for flow in (charge_then_save, save_first):
        for when in ("before the charge", "after the charge"):
            print(f"{flow.__name__}, crash {when}")
            name = f"{flow.__name__}{len(when)}.db"
            path = os.path.join(folder, name)
            store = SqliteStore(path, stock={"mug": 3})
            provider = FakePayments()  # outside, so it survives
            dying = OrderService(store, Dying(provider, when),
                                 lambda sku: 900)
            try:
                flow(dying)
            except Crash:
                pass
            show("after crash", store, provider)
            restarted = OrderService(store, provider, lambda sku: 900)
            restarted.recover()
            show("after recovery", store, provider)
```

```text
charge_then_save, crash before the charge
  after crash    order=none    money taken=0
  after recovery order=none    money taken=0
charge_then_save, crash after the charge
  after crash    order=none    money taken=900
  after recovery order=none    money taken=900
save_first, crash before the charge
  after crash    order=pending money taken=0
  after recovery order=paid    money taken=900
save_first, crash after the charge
  after crash    order=pending money taken=900
  after recovery order=paid    money taken=900
```

With charge-then-save, the second case takes 900 cents and leaves no trace. No recovery job can find an order that was never written. With save-first, both cases end with one paid order and 900 cents taken once. An exception stands in for the crash here; the [previous chapter](https://sanoy24.github.io/system-design-academy-site/monoliths-modularity/index.md#what-an-in-process-event-can-lose) kills a real process.

Three limits remain.

- **Keys expire.** Stripe, for example, [may remove a key once it is at least 24 hours old](https://docs.stripe.com/api/idempotent_requests), and then treats a reuse as a new request. A recovery that runs later must first ask the provider what happened.
- **No answer is not "no".** A timeout leaves the order pending. Cancelling it at once could release goods that were paid for.
- **Recovery can overlap** a request that is still running. Both use the same key, and step 3 reads the status again inside its unit of work, so the stock is released once. A real provider may reject the second concurrent call, which is one more "no answer".

## Worked example

Four changes arrive. Where does each go?

**1. "Orders over 500 euros need a phone number."** A business rule about an order. It goes in `rules.py`, with a test that needs no adapter at all. The web adapter only has to pass the field on.

**2. "Also accept orders from a partner's nightly file."** A second driving adapter. A script reads the file and calls `OrderService.place` for each line. The rules are not copied, so the two channels cannot drift apart. The script must decide what a refused line means, which is its job and not the core's.

**3. "Change card provider."** A new driven adapter for `Payments`. Run the payment contract against the new provider's test environment and against the fake. If the new provider cannot charge at most once per key, the port's promise cannot be kept by the adapter alone: the change reaches the core, and it is better to learn that from the port's wording than from a double charge.

**4. "Show a page of 50 orders with product names."** Forcing this through `Orders.get` means 50 calls. Add a query port that returns exactly the rows the page needs, implemented with one query. It reads only and enforces no rules, so it does not need entities.

The pattern: a new **decision** goes in the core, a new **technology** goes in an adapter, and the composition root changes to wire it.

## Trade-offs

| Structure | Good at | Pays with | Suits |
|---|---|---|---|
| One function per request | Very fast to write | Rules testable only end to end | Scripts, simple forms |
| Layers over the database | Familiar, little ceremony | Core still depends on storage | Data in, data out |
| Ports around the main risks | Testable rules, little extra | Some discipline | Most modules with real rules |
| Full circles everywhere | Strict separation | Many files and conversions | Large, long-lived, rule-heavy cores |

**When it is too much.** A screen that saves a form into a table has no rule to protect. A port, a fake, a data class on each side and two conversions then add work and hide nothing. AWS's guidance on the pattern says that the extra adapter code is [justified only if the component has several inputs and outputs, or they have to change over time](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/hexagonal-architecture.html). That is a stricter test than many teams use, who also count testable rules as a reason. Decide module by module. In the shop, orders and payments have rules worth isolating; a catalogue of product descriptions may not.

**What this structure cannot hide.** A port can hide the syntax of a technology. It cannot hide its behaviour.

- **Transactions and isolation.** The core depends on them, as the contract showed.
- **Failure.** A method on a port can be slow, fail, or leave you not knowing. A local fake never does unless you make it.
- **Cost.** A loop over a port can be a loop of queries.
- **Power.** A port written for any database cannot use one database's special features without saying so.
- **Existing data.** A new adapter does not move the old rows.

So "we can swap the database at any time" is not a promise this design makes. What it gives reliably is smaller and very useful: rules that run alone, one place to translate each technology, and a change of technology that is contained, though still real work.

## In real systems

**Stripe** provides both halves that a payment adapter needs. Its API accepts an [idempotency key](https://docs.stripe.com/api/idempotent_requests) so that a retried request does not perform the operation twice, and a [sandbox](https://docs.stripe.com/sandboxes), an isolated environment where payments are not sent to card networks. A contract test for the adapter can run there.

**Testcontainers** is a library that [starts real dependencies in containers for tests](https://testcontainers.com/getting-started/). Its guide gives the reason: "In-memory services may not have all the features of your production service and behave slightly differently." That is the fake-against-real problem, and the usual answer is both: fakes for the many rule tests, the real service for the adapter's own tests.

**Django** shows a framework's way to run work after a transaction. `transaction.on_commit` runs a function [only after a successful commit](https://docs.djangoproject.com/en/stable/topics/db/transactions/), and drops it on rollback. It is convenient, and code that calls it now depends on Django. The function is held by the running process, so it is not a durable record. A core that wants neither dependency nor loss records the work through a port and lets a worker do it, the [outbox](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md#the-transactional-outbox).

**AWS** publishes [prescriptive guidance for this pattern](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/hexagonal-architecture.html), with a serverless function as the example: a Lambda function holds the business logic, and an adapter class writes to DynamoDB.

## Common mistakes

**An interface for every class.** A port belongs at a boundary where the outside world, or another module, begins. Interfaces between two parts of the core only add files.

**Ports shaped like the technology.** `execute(sql)` or `put_item` as a port means the core still speaks database. Name what the business asks for.

**Framework types in the core.** A use case that takes a request object or returns a response can only be driven by the web.

**Rules in adapters.** A limit enforced in the web handler does not apply to the nightly file.

**Mocking every call.** A test that expects `add` and then `update` breaks on every harmless rearrangement. Check the outcome with a fake, and keep mocks for effects that cannot be seen otherwise.

**A fake nobody tests.** It drifts from the real adapter, and the tests keep passing while production fails.

**A network call inside the unit of work.** Locks are held while a stranger's server thinks, and a rollback cannot undo what it did.

**Believing the layers make you safe.** The diagram says nothing about two buyers or a crash.

## Exercises

### 1. Which way?

For each line, say whether it breaks the Dependency Rule. (a) `store.py` imports `Order` from `rules.py`. (b) `rules.py` imports `sqlite3` to store amounts. (c) `api.py` calls `self.payments.charge(...)`. (d) `api.py` raises an HTTP 409 error.

<details><summary>Solution</summary>

(a) No. An adapter depends inward. (b) Yes. The innermost circle now needs a database library. (c) No. It is a call outward at run time, through a port declared in `api.py`, so the source dependency does not point outward. (d) Yes. HTTP belongs to the web adapter, even if no web library is imported. The core raises `Refused`, and `web.py` chooses the code.

</details>

### 2. Break the careful fake

In `fakes.py`, remove the two lines that acquire and release the lock. Which rows of `contract.py` change? Then restore them and replace `copy.deepcopy(...)` with a plain tuple of the two dictionaries. Which row changes now?

<details><summary>Solution</summary>

Without the lock, only "two callers take turns" fails for `careful`. All single-caller tests still pass, so a suite without a concurrency check would call this fake correct. Without the deep copy, only "error undoes all" fails: the saved "before" state is the same dictionaries that are then changed, so there is nothing to go back to.

</details>

### 3. A second driving adapter

Write `cli.py`, which places one order from the command line arguments `order_id customer sku qty`. What do you have to change in `rules.py` and `api.py`?

<details><summary>Solution</summary>

Nothing. The script builds a `SqliteStore` and an `OrderService` as `main.py` does, then translates text into the call and the outcome into text.

```python
def run(service, argv):
    order_id, customer, sku, qty = argv
    try:
        print(service.place(order_id, customer, sku, int(qty)))
    except Refused as why:
        print("refused:", why)
```

A full version also reports a non-number for `qty` and a `Duplicate`. Those are translation jobs, like the status codes in `web.py`.

</details>

### 4. Move the charge inside

In `api.py`, call `self.payments.charge(order_id, cents)` inside the first unit of work, after `add`. Predict the "save_first, crash after the charge" case of `crash.py`, and name a second problem.

<details><summary>Solution</summary>

The crash rolls back the unit of work, so the result is `order=none money taken=900`, and recovery finds nothing. Saving first is not enough; the save must be **committed** first. The second problem: the SQLite adapter holds the write lock during the whole call to the provider, so every other buyer waits, and fails if the provider takes longer than 5 seconds.

</details>

### 5. Design: a voucher used once

A voucher code may be used by one order only. Design the port, say where the rule is enforced, and add the line for the contract test.

<details><summary>Solution</summary>

A method such as `claim(code, order_id) -> bool` on a port inside the unit of work. It is one action, not `is_used` followed by `mark_used`. The SQLite adapter keeps a table with `code` as primary key and returns `False` on the integrity error, so the guarantee holds even between two processes. A cancelled order needs `release(code, order_id)`. The contract: a second claim of the same code returns `False`, and a claim in a block that raised is free again. The rule "one use" is the business's, written in the port's promise; the adapter is what makes it true.

</details>

## Check your understanding

```quiz
? A service class receives a `PostgresOrderStore` in its constructor and declares it with that type. Which statement is true?
% Scenario
+ It uses injection but has not inverted the dependency :: Yes. The object is passed in, and the source still names a database class.
- It has inverted the dependency, since nothing is created inside :: Inversion is about which source depends on which, not about who calls the constructor.
- It uses neither, since no framework is involved :: Passing a collaborator in is injection, with or without a framework.
- It follows the Dependency Rule, since the store is injected :: The service still has to import an outer circle's name.
@ dependency inversion

? In a ports and adapters design, the use case calls the database adapter. In the source code, which depends on which?
- The use case imports the adapter, following the call :: Then the core could not be loaded without the database.
+ The adapter depends on the port that the core declares :: Right. The call goes outward and the source dependency points inward.
- Neither depends on the other, because of the port :: The adapter must still know the types and the promises it implements.
- Both import a shared database module :: The core would then depend on the database after all.
@ ports and adapters

? Why does Cockburn draw the application as a hexagon?
- Each side stands for one of six standard ports :: The article names no fixed set of six.
- Six is the largest number of adapters allowed :: There is no such limit.
+ To have room to draw ports, with no meaning in the six :: Yes. He says the number is not important.
- Three sides drive the application and three are driven :: There are two kinds of side, but no required count for either.
@ hexagonal architecture

? All tests pass against an in-memory store. In production two customers both get the last voucher. What is the most likely gap?
% Debugging
- The composition root created two services :: Several service objects are normal and safe if the store enforces the rule.
- The use case should not have been unit tested :: The unit tests are useful; they just could not show this.
+ No test checks two callers at once against the real adapter :: Yes. The fake took turns or was never tried concurrently, and the real adapter may let both read before either writes.
- The port should have returned database rows :: That moves storage details inward and fixes nothing about concurrency.
@ contract tests

? A use case charges the card and then saves the order. The process stops between the two. What is the state?
- The charge is rolled back with the unit of work :: A provider's charge is not part of any database transaction.
+ The money is taken and there is no order to recover :: Right. Commit a pending order first, then charge with a key.
- The order is saved as pending and retried :: Nothing was saved, so nothing is retried.
- The provider refunds it when no order is saved :: The provider knows nothing about your tables.
@ crash between ports

? Which belongs in the composition root?
- The rule that limits unpaid orders :: That is a business rule for the core.
- Turning a `Refused` into a status code :: That is the web adapter's job.
- The SQL for reserving stock :: That is inside the database adapter.
+ Creating the SQLite store and passing it to the service :: Yes. It is where concrete classes are chosen and connected.
@ composition root

? A team has a screen that lets staff edit product descriptions. There are no rules beyond required fields. What is the sensible choice?
% Design challenge
- Four circles, so every module looks the same :: Uniformity costs files and conversions that protect nothing here.
+ Keep it simple, and add ports when rules appear :: Yes. There is little logic to isolate or test.
- Put the description rules in the database adapter :: Rules in adapters get skipped by other ways in.
- A port for each table column :: That is the storage design published through more code.
@ when not to use it

? What does the Dependency Rule in Clean Architecture restrict?
+ Which way source code dependencies point :: Yes, inward only. Control at run time may flow either way.
- Which way data flows at run time :: Data goes both ways, to the database and back.
- How many circles a program may have :: Martin says the four are not required.
- Which programming language each circle uses :: The article says nothing of the kind.
@ clean architecture

? In two or three sentences: why is it not enough that the database adapter passes each method's test on its own?
% Short answer
= The core also relies on promises about several calls together: that a unit of work is undone as a whole and that two of them do not interleave. An adapter that commits every call separately passes each single test and breaks both promises.
! Think about the autocommit column.
@ contract tests
```

## Summary

- **Dependency inversion** puts the interface with the policy, so that details depend on rules. **Injection** is only how the object arrives.
- **Ports** are the conversations the core has; **adapters** translate them. **Driving** adapters call in, **driven** ones are called.
- The **Dependency Rule** points all source dependencies inward. The **composition root** wires it up.
- A **unit of work** port lets a use case place a transaction without naming a database, and it must state its isolation promise.
- Run one **contract test** on the fake and on the real adapter, with errors and concurrent callers.
- Commit what you intend to do before calling the outside world.

The code of one module is now well arranged. But `Order` and `Refused` were chosen without asking much about the business. Is an order in shipping the same thing as an order in payments? Where should the boundaries between modules fall, and which objects must change together? That is the subject of [Domain-Driven Design](https://sanoy24.github.io/system-design-academy-site/ddd/index.md).

## Mastery checklist

```checklist
I can explain dependency inversion and injection, and give one without the other
I can sort adapters into driving and driven
I can tell a call arrow from a dependency arrow in a diagram
I can write a use case that imports no framework, driver or provider library
I can write a port that states what happens with two callers
I can run the same contract on a fake and a real adapter
I can order the steps of a payment so that a crash leaves a record
I can argue against adding ports to a module
```
