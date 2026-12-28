# Monoliths and Modular Monoliths

> What gets harder as a monolith grows, how to design modules around small interfaces, remove dependency cycles, and enforce the boundaries.

Source: https://sanoy24.github.io/system-design-academy-site/monoliths-modularity/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> One program is not the problem. Parts that know too much about each other are, and splitting them over a network does not cure that.

An online shop has been running as one program for four years. A developer is asked for something small: customers should be able to add gift wrapping to an order. The change takes an afternoon to write and three weeks to ship.

The order code reads the stock tables directly, so the stock team has to review it. The shipping code copies the whole order record, so a new field breaks a label printer test. The payment code and the order code call each other, so nobody can test one without the other. Nothing in that list is caused by the shop being one program. All of it is caused by the parts inside the program knowing too much about each other.

How do you build one program whose parts can still be changed one at a time? And how do you keep it that way when a deadline makes a shortcut tempting?

## What you will learn

By the end of this chapter you should be able to:

- Say what gets harder as a monolith grows, and why.
- Design a module around a small public interface that hides its decisions.
- Name the kinds of coupling in a piece of code and in a set of tables.
- Find dependency cycles and remove them.
- Build a check that fails on a forbidden import, and state what it cannot see.
- Decide when to use a call, an event or one transaction between modules.
- Judge when a modular monolith is no longer enough.

You need [Trade-offs](https://sanoy24.github.io/system-design-academy-site/trade-offs/index.md), which introduced the monolith, the modular monolith and the distributed monolith, and showed [what a network call costs](https://sanoy24.github.io/system-design-academy-site/trade-offs/index.md#what-a-network-call-costs). [Transactions](https://sanoy24.github.io/system-design-academy-site/transactions/index.md) helps with the last third.

The example in this chapter and the next two is one online shop with five parts: **catalogue** (what is for sale), **stock** (how many are free), **orders**, **payments** and **shipping**.

## A restaurant kitchen

A restaurant kitchen is one room with one gas supply and one team. It is divided into stations: grill, pastry, cold starters. Each station has its own fridge and its own way of arranging it. The grill cook does not open the pastry fridge to take cream. They ask at the pastry station. The pastry cook can then rearrange that fridge, change supplier or switch to another brand, and the grill does not notice.

It is still one kitchen: if the gas fails, every station stops. Nobody builds five kitchens in five buildings so that cooks stop opening each other's fridges.

The comparison is weak in one way, and it matters. A fridge has a door that you can see, and a cook reaching into it is noticed. In a program, reaching into another part is one line that looks like any other line. Without a tool that checks it, the walls between stations exist only in people's memory.

## The monolith, and what gets hard

A **monolith** is an application that is built, tested and deployed as **one unit**. To **deploy** is to put a new version into service. You may run many identical copies of the unit, so a monolith is not limited to one machine.

```mermaid
flowchart TB
  U["Shoppers"] --> LB["Load balancer"]
  LB --> A["Copy 1: all five modules"]
  LB --> B["Copy 2: all five modules"]
  A --> D["One database"]
  B --> D
```

The arrows mean "sends requests to".

1. A load balancer spreads requests over the copies.
2. Every copy holds all of the code: catalogue, stock, orders, payments and shipping.
3. All copies use one database, so one [transaction](https://sanoy24.github.io/system-design-academy-site/transactions/index.md) can cover changes made by several modules.

This shape has real strengths. There is one thing to build, deploy and watch. A call between parts is a function call, a stack trace shows the whole path of a request, and a refactoring tool can rename a function everywhere at once.

The difficulties appear as the program and the number of people grow. Each has a cause, and the cause tells you whether better structure can fix it.

| What gets hard | Why | Does structure help? |
|---|---|---|
| Changing one thing safely | Unknown code depends on it | Yes, mostly |
| Build and test time | Every change tests everything | Partly: test what depends on the change |
| Releasing | All changes share one release | Partly |
| Scaling | Every copy carries every part | No |
| Containing faults | One process, shared memory and threads | No |
| Upgrading the language or a framework | All code moves at once | No |

**Releasing** deserves a number. Suppose, as an example, that each change has a 2% chance of breaking the release, and changes fail independently. A release with 10 changes is clean with probability 0.98¹⁰, about 82%. A release with 50 changes is clean with probability 0.98⁵⁰, about 36%. So roughly two releases in three are stopped or rolled back, and 49 good changes wait for the one bad one. Releasing more often makes each release smaller and helps a great deal. It does not remove the fact that everyone shares one queue.

**Containing faults** means this: a memory leak in the code that resizes product photos fills the memory of the whole process, and checkout dies with it. More copies do not help, because every copy has the leak.

**Scaling** means this: if image work needs a lot of processor time and checkout needs little, you still have to add whole copies. Each copy loads all five modules, with their memory and their database connections.

The first row is a pure problem of structure. The rest of this chapter is about fixing it.

## Modules and information hiding

A **module** is a part of a program with a name, a responsibility and a boundary. In Python it is usually a package, meaning a folder of files. A folder alone is not a boundary.

The boundary comes from a **public interface**: the small set of functions and types that other modules are allowed to use. Everything else is **internal**, and its owner may change it without asking anyone.

Why hide things at all? Every detail that another module can see is a detail it can depend on, and then you cannot change it without changing that module too. David Parnas made this argument in 1972 in [a paper on how to divide systems into modules](https://www.cse.sc.edu/~mgv/csce590f20/ParnasCriteria.pdf). The common habit was to make one module for each step of the processing. He proposed something else: "We propose instead that one begins with a list of difficult design decisions or design decisions which are likely to change. Each module is then designed to hide such a decision from the others." This idea is called **information hiding**.

Take the stock module. Today it stores one number per product, "free units". Next year the warehouse needs to track individual serial numbers. Compare two interfaces.

```python
# Leaks the decision: callers do the arithmetic on the column
row = stock.get_row(sku)
if row["free"] >= qty:
    stock.set_free(sku, row["free"] - qty)

# Hides it: callers ask for what they need
if not stock.reserve(sku, qty):
    raise OutOfStock(sku)
```

With the first interface, every caller knows that stock is a number that goes down. Each of them must change for serial numbers, and each of them can get the arithmetic wrong. With the second, only the inside of `reserve` changes.

Python has no private modules that the language enforces. A leading underscore is a [convention, not a lock](https://docs.python.org/3/tutorial/classes.html#private-variables). So a project has to choose a rule and check it. This chapter uses one rule: **from outside, a module may be imported only through its `api` submodule**, for example `shop.stock.api`.

A good interface is small and speaks about the business, not about storage: `reserve`, `release`, `free_units`. An interface with forty functions, most of which read and write single fields, hides almost nothing.

## Coupling and cohesion

**Coupling** is how much one part depends on another: how likely it is that a change in one forces a change in the other. You cannot have none. Modules that share nothing do not form a program. The aim is to keep the coupling **visible, small and pointed at things that rarely change**.

These are the common kinds, roughly from worst to mildest.

| Kind | Example in the shop | Safer form |
|---|---|---|
| Internal | Orders changes `stock.store.FREE` itself | Call `stock.reserve()` |
| Shared data | Orders and stock both write `stock_items` | One owner per table |
| Control | `notify(order, is_refund=True)` | Two functions, two names |
| Whole record | Shipping receives the whole `Order` | Pass order id and address |
| Data | `reserve(sku, qty)` | This is the goal |

```python
# Control coupling: the caller steers the insides of the callee
def notify(order, is_refund, is_gift, skip_email):
    ...

# Whole record: shipping now depends on every field of Order
def create_parcel(order: Order): ...

# Data coupling: shipping depends on exactly what it uses
def create_parcel(order_id: str, address: Address): ...
```

**Control coupling** is bad because the caller must know which branches exist inside the function. Each new flag multiplies the cases that someone has to test.

Two kinds of coupling do not show up as an import at all.

- **Coupling through meaning.** Orders sends `900` and payments reads it as 900 cents, but a new caller sends 900 dollars. The types match and the program is wrong.
- **Coupling in time.** One part needs the other to be working right now. [Asynchronous Communication](https://sanoy24.github.io/system-design-academy-site/async-communication/index.md#what-a-call-ties-together) covers this between services.

### Coupling through shared tables

The database is the easiest place to couple modules without noticing.

```sql
-- Inside the orders module
SELECT o.id, o.qty, s.free, p.name
FROM orders_orders o
JOIN stock_items s ON s.sku = o.sku
JOIN catalogue_products p ON p.sku = o.sku;
```

This query is short and fast. It also means that stock cannot rename `free`, split its table or move to serial numbers without breaking the orders screen. The database is now a second public interface that nobody designed, made of every column of every table.

The fix is a rule: **each table has one owning module, and only that module reads or writes it.** A name prefix such as `stock_` or one database schema per module makes the owner visible. Other modules ask through the interface. The join above becomes three steps: orders loads its rows, asks stock for the free units of those products in one call, asks catalogue for the names in one call, and combines them. Ask for all products at once. One call per row turns 50 orders into 100 extra queries.

That is more code and often more queries than the join. It is the price of being able to change the stock table. For a heavy report across modules, a common compromise is a read-only database view that each owner publishes and promises to keep stable. Such a view is part of the module's public interface.

### Cohesion

**Cohesion** is how strongly the things inside one module belong together. High cohesion means they change for the same reasons. It is the other half of the same goal: put together what changes together, and separate what does not.

A practical test is to look at recent changes. If adding gift wrapping means editing orders, shipping and payments, and this happens for most features, the boundaries cut across the way the business actually changes. [Domain-Driven Design](https://sanoy24.github.io/system-design-academy-site/ddd/index.md) gives better tools for finding boundaries that match.

## Dependency direction and cycles

Module A **depends on** module B when A's code needs B's code: it imports it, names its types or calls its functions. Then a change in B's interface can break A, and A cannot be tested without B or a stand-in.

Direction matters. Stock should not need to know that orders exist. Stock is simple and many things may need it, while the rules for orders change often. Dependencies should point from the parts that change often towards the parts that change rarely.

```mermaid
flowchart TB
  S["shipping"] --> O["orders"]
  O --> C["catalogue"]
  O --> K["stock"]
  O --> P["payments"]
```

Here an arrow means "depends on", and it is the only meaning in this diagram.

1. Orders uses catalogue for prices, stock to reserve units and payments to ask for money.
2. Those three depend on no other module. Each can be tested alone.
3. Shipping depends on orders, because it reacts to orders being placed. Orders does not know that shipping exists.

A **dependency cycle** is a path that leads back to where it started: orders depends on stock, and stock depends on orders. Then neither can be understood, tested or later moved alone. They are one module with two names. In Python a cycle between files can also fail at start-up with an import error that depends on which file was loaded first.

Cycles usually arrive for a good local reason: "when stock runs out, stock should cancel the waiting orders". There are three usual ways to remove one.

| Way | What changes |
|---|---|
| Return a result | `reserve` answers "no", and orders decides what to cancel |
| Publish an event | Stock announces "out of stock", and listeners depend on stock |
| Pass the behaviour in | Stock accepts a function to call, and names no module |

The third is the seed of [dependency inversion](https://sanoy24.github.io/system-design-academy-site/hexagonal-clean/index.md), the subject of the next chapter. The second needs care: an event removes the import from stock to orders, but orders still has to understand the event, and the flow is now harder to follow.

## Layers or features

There are two common ways to arrange the folders of a program.

```text
Layered (by technical role)     Feature-based (by business area)

shop/                           shop/
  web/       orders.py            orders/    api.py web.py
             stock.py                        rules.py store.py
  services/  orders.py            stock/     api.py web.py
             stock.py                        rules.py store.py
  database/  orders.py            shipping/  api.py web.py
             stock.py                        rules.py store.py
```

In a **layered** structure, code is grouped by what it does technically, and each layer may use the one below. It is easy to learn and suits a small program. Its boundaries run sideways. A feature such as gift wrapping touches every folder, and nothing stops `services/orders.py` from using `database/stock.py`.

In a **feature-based** structure, code is grouped by business area, and each area can have layers inside it. A feature usually stays in one folder, and the folder matches something a team can own.

The two are not opposites. Martin Fowler writes that once a layer gets too big, [you should split the top level into "domain oriented modules which are internally layered"](https://martinfowler.com/bliki/PresentationDomainDataLayering.html).

## Calls, events and transactions between modules

Modules can talk in two ways, both inside one process.

With a **call**, orders uses a function in payments' interface and gets an answer. The flow is easy to read, and errors come straight back.

With an **in-process event**, orders announces "order placed" to a small dispatcher, and the dispatcher calls every function that asked to hear it. Orders does not name shipping. [Event-Driven Architecture](https://sanoy24.github.io/system-design-academy-site/event-driven/index.md) taught events between services. Inside one process the difference is important: **the dispatcher is just a list of functions in memory**. Nothing is saved, nothing is retried, and if the process stops, a pending event is gone.

| Use a call when | Use an event when |
|---|---|
| The caller needs the answer | The caller does not care who listens |
| The step must succeed for the action to succeed | The step may happen a little later |
| There is one receiver with a clear owner | Several modules react, and more may follow |

### One transaction, and the price later

Placing an order writes three things: a reservation in stock, a row in orders and a payment request in payments. In a modular monolith all three can go in one database transaction. Either all happen or none.

To do this, the module that handles the use case opens the transaction and passes the connection to the others. Each module still writes only its own tables.

A transaction protects **the database only**. It cannot take back an email, or a charge sent to a card provider. So payments records that money is wanted, and a worker makes the charge after the commit, with an [idempotency key](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md) so that trying again is safe.

The price appears if you later move payments into its own service with its own database. The transaction cannot follow it. You then need an [outbox and a saga](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md), with states such as "payment pending" that customers can see. Every place where modules share a transaction is a future piece of that work. Keep a list of them. It costs little and it is the most honest estimate of what a split would cost.

## Build it

Three programs, each using only the standard library.

### One transaction across three modules

Save this as `one_transaction.py`. It places an order through three modules. It stops the work after each step, once with a single transaction around all three and once with each step committing alone.

```python
"""One shop, several modules, one database and one transaction."""
import os
import sqlite3
import tempfile


class Crash(Exception):
    """Stands for the process dying at this line."""


# Each module owns the tables that start with its name.
def stock_reserve(db, sku, qty):
    done = db.execute(
        "UPDATE stock_items SET free = free - ? "
        "WHERE sku = ? AND free >= ?", (qty, sku, qty))
    return done.rowcount == 1


def payments_request(db, order_id, cents):
    db.execute("INSERT INTO payments_requests VALUES (?, ?)",
               (order_id, cents))


def orders_create(db, order_id, sku, qty):
    db.execute("INSERT INTO orders_orders VALUES (?, ?, ?)",
               (order_id, sku, qty))


def connect(path):
    return sqlite3.connect(path, timeout=5, autocommit=True)


def new_shop(folder, free):
    path = os.path.join(folder, "shop.db")
    if os.path.exists(path):
        os.remove(path)
    db = connect(path)
    db.executescript("""
        CREATE TABLE stock_items (sku TEXT PRIMARY KEY, free INT);
        CREATE TABLE orders_orders (id TEXT, sku TEXT, qty INT);
        CREATE TABLE payments_requests (order_id TEXT, cents INT);
    """)
    db.execute("INSERT INTO stock_items VALUES ('mug', ?)", (free,))
    db.close()
    return path


def place_order(db, order_id, one_transaction, crash_after=0):
    steps = [
        lambda: stock_reserve(db, "mug", 1),
        lambda: orders_create(db, order_id, "mug", 1),
        lambda: payments_request(db, order_id, 900),
    ]
    if one_transaction:
        db.execute("BEGIN IMMEDIATE")
    try:
        for number, step in enumerate(steps, start=1):
            if step() is False:
                raise ValueError("out of stock")
            if number == crash_after:
                raise Crash()
        if one_transaction:
            db.execute("COMMIT")
    except BaseException:
        if one_transaction:
            db.execute("ROLLBACK")
        raise


def state(path):
    db = connect(path)
    free = db.execute("SELECT free FROM stock_items").fetchone()[0]
    count = "SELECT count(*) FROM "
    orders = db.execute(count + "orders_orders").fetchone()
    pays = db.execute(count + "payments_requests").fetchone()
    db.close()
    return (f"free={free} orders={orders[0]} "
            f"payment requests={pays[0]}")


with tempfile.TemporaryDirectory() as folder:
    for one_transaction in (True, False):
        print("ONE TRANSACTION" if one_transaction
              else "EACH STEP COMMITS ON ITS OWN")
        for crash_after in (1, 2, 3):
            path = new_shop(folder, free=5)
            db = connect(path)
            try:
                place_order(db, "o1", one_transaction, crash_after)
            except Crash:
                pass
            db.close()
            print(f"  crash after step {crash_after}: {state(path)}")
```

```text
ONE TRANSACTION
  crash after step 1: free=5 orders=0 payment requests=0
  crash after step 2: free=5 orders=0 payment requests=0
  crash after step 3: free=5 orders=0 payment requests=0
EACH STEP COMMITS ON ITS OWN
  crash after step 1: free=4 orders=0 payment requests=0
  crash after step 2: free=4 orders=1 payment requests=0
  crash after step 3: free=4 orders=1 payment requests=1
```

**One transaction.** Wherever the crash happens, the database looks as if the order was never started.

**Each step on its own.** After a crash at step 1 a unit is reserved for an order that does not exist. After step 2 there is an order that nobody will be asked to pay for. These are the states that a split system must handle on purpose.

The `UPDATE` in `stock_reserve` tests and changes in one step (`WHERE free >= ?`). If a module reads the stock first and writes later, two buyers can both get the last unit, even with a transaction around the write. A transaction does not protect a decision taken outside it, and [isolation levels](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md) decide what it protects inside.

A raised exception stands in for a crash in this program. The next one kills a real process.

### What an in-process event can lose

Save this as `events.py`. Orders publishes "order placed" and shipping creates a parcel. The program tries publishing inside the transaction and after the commit, each with a working handler, a handler with a bug and a process that dies while handling.

```python
"""In-process events: what each way of publishing can lose."""
import os
import sqlite3
import subprocess
import sys
import tempfile

handlers = []  # functions that want to hear about a placed order


def publish(db, order_id):
    for handler in handlers:
        handler(db, order_id)


def shipping_on_order(db, order_id):
    db.execute("INSERT INTO shipping_parcels VALUES (?)", (order_id,))


def shipping_broken(db, order_id):
    raise RuntimeError("bug in the shipping module")


def shipping_dies(db, order_id):
    os._exit(1)  # the process stops here: no cleanup, no retry


def place_order(db, order_id, inside):
    db.execute("BEGIN")
    try:
        db.execute("INSERT INTO orders_orders VALUES (?)",
                   (order_id,))
        if inside:
            publish(db, order_id)
        db.execute("COMMIT")
    except Exception:
        db.execute("ROLLBACK")
        raise
    if not inside:
        publish(db, order_id)


def connect(path):
    return sqlite3.connect(path, autocommit=True)


def run_child(path, mode, handler_name):
    handlers.append(globals()[handler_name])
    try:
        place_order(connect(path), "o1", mode == "inside")
    except RuntimeError as error:
        print(f"  the buyer sees an error: {error}", flush=True)


def scenario(folder, title, mode, handler_name):
    path = os.path.join(folder, "shop.db")
    if os.path.exists(path):
        os.remove(path)
    db = connect(path)
    db.execute("CREATE TABLE orders_orders (id TEXT)")
    db.execute("CREATE TABLE shipping_parcels (order_id TEXT)")
    db.close()
    print(title, flush=True)
    child = subprocess.run(
        [sys.executable, __file__, path, mode, handler_name])
    db = connect(path)
    orders = db.execute("SELECT count(*) FROM orders_orders")
    parcels = db.execute("SELECT count(*) FROM shipping_parcels")
    died = " (process died)" if child.returncode else ""
    print(f"  orders={orders.fetchone()[0]} "
          f"parcels={parcels.fetchone()[0]}{died}")
    db.close()


if len(sys.argv) > 1:
    run_child(*sys.argv[1:])
else:
    with tempfile.TemporaryDirectory() as folder:
        for mode in ("inside", "after"):
            where = f"published {mode} the transaction" if (
                mode == "inside") else "published after the commit"
            for label, handler in (
                    ("handler works", "shipping_on_order"),
                    ("handler has a bug", "shipping_broken"),
                    ("process dies in handler", "shipping_dies")):
                scenario(folder, f"{where}, {label}", mode, handler)
```

```text
published inside the transaction, handler works
  orders=1 parcels=1
published inside the transaction, handler has a bug
  the buyer sees an error: bug in the shipping module
  orders=0 parcels=0
published inside the transaction, process dies in handler
  orders=0 parcels=0 (process died)
published after the commit, handler works
  orders=1 parcels=1
published after the commit, handler has a bug
  the buyer sees an error: bug in the shipping module
  orders=1 parcels=0
published after the commit, process dies in handler
  orders=1 parcels=0 (process died)
```

**Inside the transaction**, the order and the parcel succeed or fail together. That is consistent, but a bug in shipping now stops the shop from selling. It only works because the handler writes to the same database through the same connection. A handler that sends an email inside the transaction has sent it even if the transaction rolls back.

**After the commit**, shipping cannot block a sale. But the last two cases leave an order with no parcel, and nothing will ever retry. The buyer with the bug sees an error although the order exists, and may order again.

If the reaction must happen, record the event in a table in the same transaction and have a worker process it until it succeeds. That is the [outbox](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md#the-transactional-outbox) pattern, and it is useful inside a monolith too.

### A boundary checker

Save this as `check_boundaries.py`. It writes a small copy of the shop into a temporary folder, then reads every file with Python's `ast` module, which turns source code into a tree without running it. It reports imports that skip a public interface, imports that are not allowed, and cycles. Then it tries twelve ways for orders to reach into stock. The column `runs` shows whether Python itself accepts each one.

```python
"""Fail on forbidden imports and on cycles between modules."""
import ast
import subprocess
import sys
import tempfile
from pathlib import Path

# Which modules each module may use. Missing means "may not".
ALLOWED = {
    "catalogue": set(),
    "stock": set(),
    "payments": set(),
    "shipping": {"orders"},
    "orders": {"catalogue", "stock", "payments"},
    "main": {"catalogue", "stock", "payments", "shipping", "orders"},
}


def module_name(path, root):
    parts = list(path.relative_to(root).with_suffix("").parts)
    if parts[-1] == "__init__":
        parts.pop()
    return ".".join(parts)


def imported_names(path, root, known):
    """Yield (line, full dotted name) for every import statement."""
    tree = ast.parse(path.read_text(encoding="utf-8"), str(path))
    package = module_name(path, root).split(".")
    if path.name != "__init__.py":
        package.pop()
    for node in ast.walk(tree):  # also finds imports inside functions
        if isinstance(node, ast.Import):
            for alias in node.names:
                yield node.lineno, alias.name
        elif isinstance(node, ast.ImportFrom):
            base = []
            if node.level:  # relative: 1 dot is this package
                base = package[:len(package) - (node.level - 1)]
            if node.module:
                base = base + node.module.split(".")
            for alias in node.names:
                longer = ".".join(base + [alias.name])
                # "from a import b": b may be a module or a plain name
                yield node.lineno, (
                    longer if longer in known else ".".join(base))


def find_cycle(graph):
    done, path = set(), []

    def visit(node):
        if node in path:
            return path[path.index(node):] + [node]
        if node not in done:
            path.append(node)
            for other in sorted(graph.get(node, ())):
                if cycle := visit(other):
                    return cycle
            path.pop()
            done.add(node)
        return None

    for node in sorted(graph):
        if cycle := visit(node):
            return cycle
    return None


def check(root):
    files = sorted(root.glob("shop/**/*.py"))
    known = {module_name(f, root) for f in files}
    problems, graph = [], {}
    if not files:
        return ["no files found: is the path right?"]
    for path in files:
        parts = module_name(path, root).split(".")
        source = parts[1] if len(parts) > 1 else None
        where = path.relative_to(root).as_posix()
        for line, name in imported_names(path, root, known):
            target = name.split(".")
            if target[0] != "shop":
                continue  # standard library or third party
            other = target[1] if len(target) > 1 else None
            if other is not None and other == source:
                continue  # a module may import its own files
            if target[1:] != [other, "api"] or other not in ALLOWED:
                problems.append(f"{where}:{line} imports {name}, "
                                "which is not a public interface")
            if source in ALLOWED and other in ALLOWED:
                graph.setdefault(source, set()).add(other)
                if other not in ALLOWED[source]:
                    problems.append(f"{where}:{line} {source} "
                                    f"may not use {other}")
        if source is not None and source not in ALLOWED:
            problems.append(f"{where}: '{source}' is not a module")
    if cycle := find_cycle(graph):
        problems.append("cycle: " + " -> ".join(cycle))
    return sorted(set(problems))


FILES = {
    "shop/__init__.py": "",
    "shop/main.py": "from shop.orders import api\n",
    "shop/stock/__init__.py": "",
    "shop/stock/store.py": "FREE = {'mug': 5}\n",
    "shop/stock/api.py": (
        "from . import store\n\n\n"
        "def free(sku):\n    return store.FREE[sku]\n"),
    "shop/orders/__init__.py": "",
    "shop/orders/api.py": (
        "from shop.stock import api as stock\n\n\n"
        "def can_sell(sku):\n    return stock.free(sku) > 0\n"),
}
for empty in ("catalogue", "payments", "shipping"):
    FILES[f"shop/{empty}/__init__.py"] = ""
    FILES[f"shop/{empty}/api.py"] = ""

# Ways for orders to reach into stock. Each replaces one file.
ATTEMPTS = [
    "import shop.stock.store",
    "import shop.stock.store as s",
    "from shop.stock import store",
    "from shop.stock.store import FREE",
    "from ..stock import store",
    "from ..stock.store import FREE",
    "from shop import stock",
    "def f():\n    from shop.stock import store  # in a function",
    "import importlib\n"
    "s = importlib.import_module('shop.stock.store')",
    "s = __import__('shop.stock.store')",
    "from shop.stock import api\napi.store.FREE['mug'] = 0",
    "SQL = 'UPDATE stock_items SET free = 0'",
]


def write(root, files):
    for name, text in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")


def runs(root, name):
    code = ("import sys; sys.path.insert(0, sys.argv[1]); "
            f"import {name}")
    done = subprocess.run(
        [sys.executable, "-B", "-c", code, str(root)],
        capture_output=True)
    return done.returncode == 0


with tempfile.TemporaryDirectory() as folder:
    root = Path(folder)
    write(root, FILES)
    print("clean shop:", check(root) or "no problems")

    print("\nOne way at a time, in shop/orders/sneaky.py")
    sneaky = root / "shop/orders/sneaky.py"
    for attempt in ATTEMPTS:
        sneaky.write_text(attempt + "\n", encoding="utf-8")
        verdict = "caught" if check(root) else "MISSED"
        works = runs(root, "shop.orders.sneaky")
        shown = attempt.strip().splitlines()[-1].strip()
        ran = "yes" if works else "no "
        print(f"  {verdict}  runs={ran}  {shown}")
    sneaky.unlink()

    print("\nstock starts to call orders:")
    back = "\n\ndef notify():\n    from shop.orders import api\n"
    api = "shop/stock/api.py"
    write(root, {api: FILES[api] + back})
    for problem in check(root):
        print(" ", problem)
    sys.exit(0)
```

```text
clean shop: no problems

One way at a time, in shop/orders/sneaky.py
  caught  runs=yes  import shop.stock.store
  caught  runs=yes  import shop.stock.store as s
  caught  runs=yes  from shop.stock import store
  caught  runs=yes  from shop.stock.store import FREE
  caught  runs=yes  from ..stock import store
  caught  runs=yes  from ..stock.store import FREE
  caught  runs=yes  from shop import stock
  caught  runs=yes  from shop.stock import store  # in a function
  MISSED  runs=yes  s = importlib.import_module('shop.stock.store')
  MISSED  runs=yes  s = __import__('shop.stock.store')
  MISSED  runs=yes  api.store.FREE['mug'] = 0
  MISSED  runs=yes  SQL = 'UPDATE stock_items SET free = 0'

stock starts to call orders:
  cycle: orders -> stock -> orders
  shop/stock/api.py:9 stock may not use orders
```

Three details make the difference between a check and a false sense of safety.

1. `from shop import stock` and `from shop.stock import store` look alike. In the syntax tree both are "from X import name". The checker asks whether `X.name` is a module of the project, and if so treats that as the real target.
2. Relative imports arrive as a number of dots (`level`) and a partial name. The [`ast` documentation](https://docs.python.org/3/library/ast.html#ast.ImportFrom) says that level 0 means an absolute import. The checker rebuilds the full name from the file's own package.
3. `ast.walk` visits the whole tree, so an import hidden inside a function is found.

Now the four misses, which all run happily.

- `importlib.import_module` and `__import__` take a **string**. The checker looks only at import statements. A string can also be assembled while the program runs, and then no reading of the source can know it.
- `api.store.FREE` uses a **legal import** and then walks further. `shop.stock.api` imports `store` for its own use, and Python makes that name visible as an attribute.
- The SQL statement is **just text** to Python.

So state what the check guarantees: no `import` or `from` statement crosses a boundary in the wrong way. It does not guarantee that no module touches another's internals. Run it in your automated build so that a failing check blocks the change. A rule that runs only on a developer's machine will be skipped.

To adopt such a check in an old program, do not fix thousands of violations first. Record the existing ones in a file, fail only on new ones, and shrink the file over time.

### Table ownership needs its own check

The import checker cannot read SQL, so table ownership needs a different guard. One option is the database itself. In PostgreSQL, [users cannot by default access objects in schemas they do not own](https://www.postgresql.org/docs/current/ddl-schemas.html), so a schema and a login per module makes a forbidden query fail. The catch is that such a permission belongs to the login or role of a connection, while a shared transaction lives on one connection. Strict separation by role and easy cross-module transactions pull in opposite directions.

A lighter option is a test that records which tables each module's code touches and fails on a foreign one. Whichever you choose, try it with a query that should be refused. A guard that has never rejected anything may not be switched on.

## Worked example

The shop team receives four requests. Here is how each is decided.

**1. Show "only 3 left" on the product page.** Catalogue needs a number that stock owns. A direct join is the quick way. The team adds `free_units(skus)` to stock's interface instead, taking a list, so that a page of 24 products costs one call and one query and not 24. Catalogue now depends on stock. Stock does not depend on catalogue, so no cycle appears. The allowed list gains one line, and that line is reviewed like any design change.

**2. Email the customer when an order ships.** Shipping knows when. Sending mail is slow and can fail, and a parcel must not be held back because the mail server is down. So shipping records a "parcel sent" event in a table in its own transaction, and a worker sends the mail and retries. A retry can send the same mail twice, which is better than none. A plain in-process event would lose mails at every restart.

**3. Cancel unpaid orders after 30 minutes and free the stock.** Orders owns the rule. A scheduled job in orders finds them, and in one transaction marks each order cancelled and calls `stock.release`. The update must test again that the order is still unpaid, because a payment can arrive between the search and the change. If a charge is already on its way to the card provider, a cancelled order may still need a refund. Stock learns nothing about orders, payments or half hours.

**4. A sales report across all five modules.** It needs names, quantities, payments and delivery times. Fetching it all through five interfaces means a lot of code and slow loops. The team lets each module publish one read-only view and builds the report on the views.

The pattern is the same each time: ask who **owns the rule**, call through the owner's interface, and write down the exception when you make one.

## Trade-offs

| Approach | Good at | Pays with | Suits |
|---|---|---|---|
| Unstructured monolith | Speed at the very start | Every change can break anything | Prototypes, throwaway tools |
| Layered monolith | Simple to learn | Features spread over all layers | Small programs, one team |
| Modular monolith | Clear owners, one deployment | Discipline, extra interface code | Most growing products |
| Separate services | Independent release, scaling, faults | Network failures, no shared transaction | Needs a modular design first |

**Boundaries cost something.** An interface is more code than a direct access. Data is copied or fetched in two steps. A wrong boundary is worse than none, because every feature now has to cross it. With two developers and a product that changes direction every month, a few folders and no rules may be the right choice. Add rules when changes start to surprise people.

### When a modular monolith is not enough

Structure fixes problems of **knowing**. It cannot fix problems of **running**. Consider a separate service when you can point to one of these.

- One part needs very different resources, such as video processing on special hardware, and paying for it in every copy is expensive.
- One part must keep working when the rest fails, or must not be able to take the rest down.
- Many teams are blocked by the shared release even after releases are frequent and automated.
- One part needs another language or runtime, or must be kept apart for security or legal reasons.

Try the cheaper step first. A slow job can move to a [worker](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md) built from the same code. A read-heavy screen may need only a [cache](https://sanoy24.github.io/system-design-academy-site/caching-basics/index.md) or a [read replica](https://sanoy24.github.io/system-design-academy-site/replication/index.md). A noisy feature can run on its own set of copies of the same monolith, with the load balancer sending only its requests there.

When a part does need to leave, a modular monolith is the best starting point. Its interface becomes the service's API, its tables are already its own, and your list of shared transactions says what must become a saga. It is still real work: calls gain timeouts and failures, and data must be moved while the shop keeps running. [The strangler pattern](https://sanoy24.github.io/system-design-academy-site/strangler/index.md) covers how to move a piece at a time, and [Microservices](https://sanoy24.github.io/system-design-academy-site/microservices/index.md) covers the shape you would move to.

## In real systems

**Shopify** reported in 2020 that its main monolith had [over 2.8 million lines of Ruby and 37 components](https://shopify.engineering/shopify-monolith), and that it used a tool called Packwerk to check references between them in the automated build. The same post says that almost no component yet had a complete, strong boundary. Packwerk [reads references to constants](https://github.com/Shopify/packwerk), such as class names, so method calls and objects passed around are outside what it sees. It records existing violations in [todo files](https://github.com/Shopify/packwerk/blob/main/USAGE.md) to be worked off over time.

In 2024 Shopify published [a look back at Packwerk](https://shopify.engineering/a-packwerk-retrospective). It reports that checking privacy had turned the tool into "an API design tool", which was not its purpose, and that privacy checks were removed in version 3.0. The lesson is useful for any checker: a green result says the rule you wrote holds, not that the design is good.

**Spring Modulith** is a Java toolkit for this style. Its [verification step](https://docs.spring.io/spring-modulith/reference/verification.html) rejects cycles between modules and references into another module's internal packages, and can also enforce a list of allowed dependencies. Its documentation on events describes the [same loss as in `events.py`](https://docs.spring.io/spring-modulith/reference/events.html): a listener that runs after the transaction can fail or never start. Its answer is an event publication registry, a log written in the original transaction, from which unfinished publications can be resubmitted.

**Python projects** can use [Import Linter](https://import-linter.readthedocs.io/en/stable/contract_types/) in place of a home-made script. It offers contract types for forbidden imports, layers, independent modules, private modules and cycles. Its forbidden contract [checks indirect imports by default](https://import-linter.readthedocs.io/en/stable/contract_types/forbidden/) too, which the program above does not.

## Common mistakes

**Folders called modules.** Five folders that import each other freely are one module. Without a check, the structure decays one shortcut at a time.

**A shared `common` package that grows.** Business rules end up in it, everyone depends on it, and no one owns it. Allow only small, stable, business-free helpers, or duplicate a few lines.

**Using events to hide a cycle.** If orders waits for stock to answer by event, the two still depend on each other, and now no tool sees it.

**Splitting into services to get boundaries.** The tangle survives, with network calls in it: a [distributed monolith](https://sanoy24.github.io/system-design-academy-site/trade-offs/index.md#the-two-shapes-compared).

## Exercises

### 1. Close one hole

In `check_boundaries.py`, make the checker catch `importlib.import_module("shop.stock.store")` and `__import__("shop.stock.store")`. Which hole stays open however much code you add?

<details><summary>Solution</summary>

Add this branch to the loop in `imported_names`, after the `ImportFrom` branch.

```python
        elif isinstance(node, ast.Call):
            called = (getattr(node.func, "attr", None)
                      or getattr(node.func, "id", None))
            names = ("import_module", "__import__")
            if called in names and node.args:
                first = node.args[0]
                if isinstance(first, ast.Constant):
                    yield node.lineno, str(first.value)
```

Both attempts are now caught. A name built while the program runs, such as `"shop." + module + ".store"`, is not a constant and stays invisible.

</details>

### 2. Swallow the error

A colleague dislikes that the buyer sees an error when shipping fails. In `events.py`, they wrap each handler call in `try` and ignore any exception. Predict the output for "published inside the transaction, handler has a bug".

<details><summary>Solution</summary>

It changes from `orders=0 parcels=0` with an error to `orders=1 parcels=0` with no error at all. The exception no longer reaches `place_order`, so it commits. Publishing inside the transaction has lost its one advantage, and nobody is told. A handler that had written half of its rows before failing would have that half committed too.

</details>

### 3. A module with its own connection

In `one_transaction.py`, change `payments_request` so that it opens its own connection to the same file and inserts through that. Run `place_order` once with `one_transaction=True`. What happens, and what would a database server do?

<details><summary>Solution</summary>

The transaction belongs to the first connection, which holds SQLite's write lock. The second connection waits for the 5-second timeout and fails with `database is locked`. The first transaction is then rolled back, so nothing is saved. Close the second connection in a `finally` block, or Windows cannot delete the file.

A database server usually lets two connections write different tables at once, so the insert would commit on its own and survive a rollback of the order, with no error. A module that takes part in a transaction must use the connection it is given.

</details>

### 4. Break the cycle

Requirement: when stock of a product reaches zero, waiting orders for it must be flagged. Today `stock` imports `orders` to do this. Give a design with no cycle, and say what happens if the process dies.

<details><summary>Solution</summary>

Either stock records an "out of stock" event in its own table inside the reserving transaction, and a worker in orders reads it through stock's interface and flags the orders. Or orders, which calls `reserve`, gets back "that was the last one" and flags the orders itself, in the same transaction.

The second is simpler and atomic, if only orders reserves stock. If several modules reserve stock, the event is better, because only stock knows about all of them. With a stored event a crash delays the flag until the worker runs again.

</details>

### 5. Read the history

In the last 60 changes to the shop, orders was changed 30 times, shipping 20 times, and both in the same change 16 times. Catalogue was changed 25 times, and together with orders twice. What do these numbers suggest?

<details><summary>Solution</summary>

16 of the 20 shipping changes (80%) also changed orders. Only 2 of the 25 catalogue changes (8%) did. Orders and shipping change together, so something that belongs to one boundary is probably spread across two, for example shipping receiving the whole order record. Look at what the 16 changes actually edited before moving code: a single large rename would inflate the number. Do not make them separate services while they behave like this.

</details>

## Check your understanding

```quiz
? A team runs twelve identical copies of one program behind a load balancer. All its features are released together. What is it?
- A distributed set of services, since there are twelve processes :: The copies are the same unit. No feature is released or runs apart from the rest.
+ A monolith :: Yes. One unit of release, however many copies run.
- A modular monolith, because it is scaled out :: The number of copies says nothing about the structure inside.
- Microservices with a shared database :: Microservices are different programs with separate releases.
@ monolith

? Orders does: read free units, check that there are enough, then in a transaction write the new number. Two buyers want the last item. What can happen?
% Debugging
- Nothing bad, since each write is inside a transaction :: The decision was taken from a value read before the transaction.
+ Both succeed and the item is sold twice :: Yes. Both read 1, and both write 0. Put the check inside the update, or lock what you read.
- The second transaction rolls back by itself :: Nothing tells the database that the write depended on the earlier read.
- The number in stock becomes negative :: Both write the value 1 minus 1, so the column reads 0.
@ transactions across modules

? An "order placed" event is published to in-process handlers after the commit. The process is killed before shipping's handler runs. What happens at restart?
- The dispatcher runs the handler again :: A list of functions in memory keeps no record of pending events.
- The database rolls the order back :: The order was committed before the event was published.
+ The order exists and no parcel is ever made :: Right. Unless the event was stored, nothing knows that it is owed.
- Python replays the event from its import cache :: The import cache holds loaded modules, not events.
@ in-process events

? A boundary checker passes. Which statement is justified?
% Scenario
- No module uses another module's internals :: Attribute access, strings given to importlib and SQL can all get past it.
+ No import statement it reads breaks the rules it was given :: Yes. That is exactly what it examined.
- The modules could become services without changes :: Shared transactions and shared tables are not visible to an import check.
- The boundaries match the business well :: A badly chosen boundary can be followed perfectly.
@ enforcing boundaries

? Which design couples two modules most tightly?
- Orders calls `stock.reserve(sku, qty)` :: Only what is needed is passed, through the public interface.
- Shipping receives an order id and an address :: This passes just the data shipping uses.
+ Orders and stock both update the same table :: Yes. Each depends on the other's storage and rules, and neither can change them alone.
- Shipping listens for an event published by orders :: Shipping depends on the event's shape, but not on how orders stores anything.
@ coupling

? Stock must cancel waiting orders when a product runs out, but stock may not import orders. Which change removes the cycle?
% Design challenge
- Move the import inside the function that needs it :: The program may start, but stock still depends on orders.
- Import orders through importlib so the checker is quiet :: This hides the cycle from the tool and keeps it in the design.
+ Have reserve report it, and let orders decide :: Yes. Stock answers a question and names no other module.
- Put both into a common package :: That merges the two without removing what each knows about the other.
@ dependency cycles

? What did Parnas propose as the starting point for dividing a system into modules?
- The steps of the processing, as in a flowchart :: He described this as the common approach and argued against it.
+ Difficult or changeable design decisions to hide :: Yes. Each module hides one such decision from the others.
- The database tables :: Tables are often the very decision that should be hidden.
- The number of developers available :: Team size matters in practice but was not his criterion.
@ information hiding

? A team wants to move payments into its own service. Orders, stock and payments currently commit in one transaction. What must they plan for?
- Nothing, if payments already has its own `api` module :: The interface helps with code, not with atomic writes across two databases.
- A larger transaction timeout :: A local transaction cannot span the other service's database at all.
+ Intermediate states and steps that undo work :: Yes. The atomic step becomes a saga, with an outbox to send messages reliably.
- A foreign key to the payments database :: Foreign keys do not reach across separate databases in separate services.
@ transactions across modules

? In two or three sentences: why can a module that hides its code well still be tightly coupled to another?
% Short answer
= Coupling also runs through things an import does not show. Two modules that read and write the same tables depend on each other's storage design, and modules that must agree on the meaning of a value, such as its unit, depend on each other even with a clean interface.
! Think about what an import checker never reads.
@ coupling
```

## Summary

- A **monolith** is one unit of deployment. Its problems of **knowing** can be fixed with structure. Its problems of **running** (scaling, faults, shared releases) mostly cannot.
- A **module** has a small **public interface** and hides the decisions most likely to change. This is **information hiding**.
- Keep **coupling** small and visible, and **cohesion** high: put together what changes together.
- **Each table has one owner.** Dependencies point one way, with **no cycles**.
- An automated **boundary check** keeps the structure from decaying, but sees only what it reads.
- **In-process events** are not stored. **One transaction** across modules is simple now and becomes a saga after a split.

This chapter drew boundaries between business areas. Inside one of them, the order rules are still tied to the database, the web framework and the card provider, so testing a rule means starting all three. How do you arrange one module so that its rules depend on none of them? That is the subject of [Hexagonal and Clean Architecture](https://sanoy24.github.io/system-design-academy-site/hexagonal-clean/index.md).

## Mastery checklist

```checklist
I can explain what gets harder as a monolith grows, and which of it structure can fix
I can design a module interface that hides a decision likely to change
I can name the kind of coupling in a function signature or a shared table
I can find a dependency cycle and remove it without hiding it
I can write an import check and list what gets past it
I can say what an in-process event loses when the process dies
I can list which writes share a transaction and what a split would turn them into
I can give a concrete reason for or against extracting a service
```
