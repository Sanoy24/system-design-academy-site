# Data Ownership Across Services

> Give every fact one owner, choose between a frozen value, a refreshed copy and a call, and count what replacing a cross-database join costs.

Source: https://sanoy24.github.io/system-design-academy-site/service-data/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Every fact has one owner, the only one that may change it. Everybody else holds a copy, and must know how old it may be.

The shop's catalogue now runs as its own service, with its own database. The team did the split carefully. Then the first bug report arrives from the orders team: the "My orders" page is empty of product names. It used to get them with a join, one SQL query across the orders table and the products table. The products table is now in another database.

A developer offers a quick fix: ask the catalogue for each product's name and price when the page is drawn. It passes testing. A week later, marketing raises the price of the blue mug from 12 to 15. A customer opens an order from last month and sees that she paid 15. She did not.

Then a bigger problem. Placing an order must record the order **and** take a unit out of stock. If those two records ever live in two databases, what happens when the program dies between the two writes?

All three ask one question: **which service owns each piece of data, how do the others see it, and what happens to a change that needs two owners?**

## What you will learn

By the end of this chapter you should be able to:

- Name one owner for every fact in a system, and say what the others may hold.
- Choose how strongly to separate data: tables, schema, database or server.
- Decide between a shared database and a database for each service.
- Choose between a value frozen at purchase, a refreshed copy and a call.
- Replace a join that now spans two databases, and count what it costs.
- Rebuild a copy without losing changes made while you rebuild it.
- Recognise when to move a boundary to avoid a change across two databases.

It builds on [microservices](https://sanoy24.github.io/system-design-academy-site/microservices/index.md), [the outbox and sagas](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md) and [event sourcing and CQRS](https://sanoy24.github.io/system-design-academy-site/event-sourcing-cqrs/index.md).

## The filing cabinets and the receipt

A small company has sales, warehouse and accounts offices. Each has a filing cabinet that only its own staff open.

When sales needs to know how many mugs are left, it does not walk in and open the warehouse cabinet. It phones. So the warehouse can reorganise its cabinet on a quiet Friday, and sales never notices.

Sales also keeps a price list, photocopied from the product office each Monday. It is handy and it can be a week old. Everyone knows it is a copy.

And then there is the receipt. It says "Blue mug, 12". When the shelf price changes to 15, nobody goes round correcting old receipts. A receipt is not an old copy of the price. It records a different fact: what this customer agreed to pay.

The comparison is weak in one way. A person who gets no answer on the phone can walk down the corridor. A service cannot even tell whether the other side heard the question.

## One owner for each fact

The **owner** of a piece of data is the one service that may create and change it. All other services ask the owner, or keep a **copy** that they never change on their own.

The test for who should own a fact is not who reads it most. It is **whose rules decide when it may change**. "A price must not be below cost" is a catalogue rule, so the catalogue owns the price. "Stock cannot go below zero" is a stock rule, so stock owns the count.

Why only one writer? With two, each can overwrite the other, each must know the other's rules, and nobody can say which code made a value wrong.

Watch for words that hide two facts. "The price of the mug" can mean the **current price**, which the catalogue owns, or the **price on order 81**, which orders owns. "The customer's address" can mean where she lives now, or where parcel 17 was sent. [Bounded contexts](https://sanoy24.github.io/system-design-academy-site/ddd/index.md) give these different names, and then the ownership argument often disappears.

```mermaid
flowchart TB
  C["Catalogue service<br/>owns names and current prices"] --> CD[("catalogue data")]
  C -->|"events: product changed"| O["Orders service<br/>owns orders and prices paid"]
  O --> OD[("orders data<br/>plus a copy of names")]
```

1. Only the catalogue writes catalogue data.
2. When a product changes, the catalogue publishes an event, a message saying what happened.
3. Orders writes orders. It also keeps a copy of product names, changed only by those events.
4. No arrow goes from Orders into the catalogue's database.

## Database per service

**Database per service** means that a service's data is private: no other service reads or writes it except through the owner's interface. It does **not** require one database server per service. Chris Richardson's [description of the pattern](https://microservices.io/patterns/data/database-per-service.html) lists private tables per service, a schema per service and a database server per service as ways to do it.

| Level | What it stops | What is still shared | Cost |
|---|---|---|---|
| Own tables, by agreement | Nothing by itself | Everything | None |
| Own schema and login | Reading others' tables | Server, processor, disk, restarts | Little |
| Own database, one server | Also joins (PostgreSQL) | Server, processor, disk, restarts | A little more |
| Own server | Sharing of load and failure | Network, and your own habits | A server to run, back up, pay for |

A **schema** is a named group of tables inside one database. In PostgreSQL, [a connection can only reach one database](https://www.postgresql.org/docs/18/ddl-schemas.html), so a query cannot join tables from two databases without an extra tool. Two schemas in one database can be joined, if the login is allowed to read both.

Choose by the problem you have. If the trouble is people changing each other's tables, a schema and a login solve it. If the trouble is that one service's heavy report slows everybody, only separate servers, or a separate copy for reports, will help.

### Let the database enforce it

A rule kept by agreement lasts until the first urgent bug. Give each service its own login and let the database refuse. Save this as `owners.sql`.

```sql
DROP DATABASE IF EXISTS shop_owners;
CREATE DATABASE shop_owners;
\c shop_owners
DROP ROLE IF EXISTS catalogue_svc, orders_svc;
CREATE ROLE catalogue_svc LOGIN PASSWORD 'example-only-1';
CREATE ROLE orders_svc LOGIN PASSWORD 'example-only-2';
CREATE SCHEMA catalogue AUTHORIZATION catalogue_svc;

SET ROLE catalogue_svc;
CREATE TABLE catalogue.products
  (sku text PRIMARY KEY, name text, cents int);
INSERT INTO catalogue.products VALUES ('mug', 'Blue mug', 1200);

\echo --- orders reads the table
SET ROLE orders_svc;
SELECT name FROM catalogue.products;

\echo --- catalogue publishes a view
SET ROLE catalogue_svc;
CREATE VIEW catalogue.product_names AS
  SELECT sku, name FROM catalogue.products;
GRANT USAGE ON SCHEMA catalogue TO orders_svc;
GRANT SELECT ON catalogue.product_names TO orders_svc;

SET ROLE orders_svc;
SELECT * FROM catalogue.product_names;
\echo --- orders reads the table again
SELECT cents FROM catalogue.products;
```

With Docker, start a throwaway PostgreSQL, wait until the second command succeeds, then run the script. The script uses `SET ROLE` to act as each service in turn. In PowerShell, replace the last line with `Get-Content owners.sql | docker exec -i shop-pg psql -U postgres -q`.

```sh
docker run -d --name shop-pg -e POSTGRES_PASSWORD=pw postgres:18
docker exec shop-pg pg_isready -h 127.0.0.1 -U postgres
docker exec -i shop-pg psql -U postgres -q < owners.sql
```

The first run also prints notices that there was nothing to drop. The rest:

```text
--- orders reads the table
ERROR:  permission denied for schema catalogue
LINE 1: SELECT name FROM catalogue.products;
                         ^
--- catalogue publishes a view
 sku |   name   
-----+----------
 mug | Blue mug
(1 row)

--- orders reads the table again
ERROR:  permission denied for table products
```

Remove the container afterwards with `docker rm -f -v shop-pg`. The three results show three things.

1. Without permission on the schema, the table is out of reach.
2. A **view**, a stored query that reads like a table, can publish chosen columns. By default PostgreSQL [checks access to the underlying table with the view owner's permissions](https://www.postgresql.org/docs/18/sql-createview.html), so Orders needs no right to the table.
3. The view grants the columns it names and no more. The price stays private.

A published view is a real but limited interface. The catalogue can rename columns underneath it. But it works only inside one database, and Orders' queries still load the catalogue's tables. Treat it as a step on the way, or as a permanent answer for a [modular monolith](https://sanoy24.github.io/system-design-academy-site/monoliths-modularity/index.md#coupling-through-shared-tables).

### What you give up: foreign keys

Inside one database, a **foreign key** guarantees that an order line points at a product that exists. Across two databases there is no such guarantee. Plan for it:

- The owner does not erase records that others refer to. It marks them "discontinued".
- The referring service stores what it needs to stand alone, such as the name at purchase.
- Code that receives an unknown identifier shows a sensible fallback, and does not crash.

## The shared database

A **shared database** is one set of tables that several services read and write. It is often called an anti-pattern. See what it buys and what it costs.

It buys a lot. One local transaction covers any change. Joins work. Foreign keys work. There is one thing to back up and watch. The [pattern description](https://microservices.io/patterns/data/shared-database.html) names the familiar ACID transactions and the simpler operation as its benefits.

It costs in two ways, which the same page calls development time coupling and runtime coupling.

- **Changing.** A column rename needs every team that reads it. Nobody knows all the readers. Martin Fowler calls this an [integration database](https://martinfowler.com/bliki/IntegrationDatabase.html) and describes it as a point of coupling between the applications.
- **Running.** One service's long transaction can hold locks that another waits for. One service's slow query uses the disk and memory that all depend on. One service that leaks connections can use up the server's limit.

So several services on shared, freely written tables give you the costs of a distributed system and keep the main cost of a monolith. That is a [distributed monolith](https://sanoy24.github.io/system-design-academy-site/microservices/index.md). Still, it is reasonable for a short time during a migration, or where one team owns both programs, such as a web server and its background worker. Two programs released together by one team are, for this purpose, one service.

## Three kinds of copy

Once data is private, other services often need some of it. Three kinds of stored value behave differently.

| Kind | Meaning | Changes later? | Example |
|---|---|---|---|
| **Snapshot** | What was true when something happened | Never | Price paid on an order line |
| **Refreshed copy** | What the owner says now, slightly late | On each change | Product names for search |
| **Reference data** | Small, shared, rarely changing values | Rarely | Currency and country codes |

A **snapshot at purchase** is copied once, on purpose, and is now owned by the copier. The catalogue has no right to "update" it. A **refreshed copy** still belongs to the source. It exists for speed or availability, and being out of date is a defect to keep small.

Mixing them up causes the opening bug. The developer treated the price paid as something to look up. The reverse mistake also happens: an order page that freezes the delivery company's tracking status at purchase would be wrong for ever.

To tell them apart, ask: **if the source changes tomorrow, should this value change?** For a receipt, no. For a search index, yes.

### Reference data

**Reference data** is what many services read and almost none change: currencies, countries, units, a list of warehouses. Calling a service for the list of countries on every request is wasteful. Three usual answers:

- **Ship it with the code**, as a library or a file. Simple, but a change needs every service to be released, and for a while they disagree.
- **Copy it from an owner**, by events or a periodic fetch. Changes spread without releases.
- **Call the owner and cache the answer**, with an expiry time. Good when it is read seldom.

Be careful with values that look fixed and are not. A tax rate changes on a date. Give it a validity period, and copy the rate applied onto the order: that is a snapshot again.

## Queries that used to be joins

The "My orders" page needs order data and product data. There are three ways to bring them together.

```mermaid
flowchart TB
  subgraph A["1. API composition"]
    P1["Page code"] --> O1["Orders"]
    P1 --> C1["Catalogue"]
  end
  subgraph B["2. Local copy"]
    P2["Page code"] --> O2["Orders database<br/>orders plus product copy"]
  end
  subgraph C["3. Separate read store"]
    P3["Report"] --> R["Reporting store<br/>fed by both owners"]
  end
  A ~~~ B ~~~ C
```

1. In the first, two answers are combined in memory at request time.
2. In the second, the data was brought together earlier, and the query is one join.
3. In the third, it was brought together in a third place, built only for reading.

### API composition

**API composition** means a piece of code, the composer, calls each owner and joins the results in its own memory. It is the [simplest replacement for a join](https://microservices.io/patterns/data/api-composition.html), and the data is current. It has four limits.

- **Call count.** One call per row turns a page of 20 lines into 20 calls. Ask for all identifiers in one call.
- **Availability.** The page now needs every owner to be up. Decide which parts are [required and which are optional](https://sanoy24.github.io/system-design-academy-site/api-gateways/index.md).
- **Filtering and sorting.** The first 20 order lines sorted by product name cannot be answered by asking either side for 20. The composer must fetch everything and sort it. The pattern description warns of [inefficient in-memory joins of large datasets](https://microservices.io/patterns/data/api-composition.html).
- **No common moment.** The two answers are read at different times. There is no transaction over both, so a total can include an order whose product has just changed.

### A local copy fed by events

The asking service keeps the columns it needs in its own database and updates them when the owner publishes a change. Fowler calls this [Event-Carried State Transfer](https://martinfowler.com/articles/201701-event-driven.html): the event carries the data, so the receiver does not need to call back. The page works while the catalogue is down, and can filter and sort with an ordinary join.

The price is that the copy is late, takes space, and must be kept correct. [Call or copy](https://sanoy24.github.io/system-design-academy-site/service-communication/index.md) compares the two choices per use.

### A read model or reporting store

For questions that cross many services, such as weekly revenue by product category, neither approach fits. Feed a separate store from all the owners and query that. It is a [projection](https://sanoy24.github.io/system-design-academy-site/event-sourcing-cqrs/index.md#projections) built from several sources. Fowler's [reporting database](https://martinfowler.com/bliki/ReportingDatabase.html) has its own schema, shaped for the questions, and its queries add no load to the operational databases. Its downside, on the same page, is that it must be kept up to date.

Do not let ordinary request handling read it and then write decisions back. It is late by design. A stock check against a reporting store sells goods that are gone.

## Keeping a copy, and rebuilding it

A copy is easy to start and hard to keep right. The events arrive through a broker, so they can be [delivered twice and out of order](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md). The owner must publish them without a [dual write](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md#the-dual-write), usually with an [outbox](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md#the-transactional-outbox) or [change data capture](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md#change-data-capture), which reads changes from the database's log.

The receiver follows four rules.

1. Each event carries the record's **new state** and a **version** that the owner increases on every change.
2. Apply an event only if its version is higher than the stored one. A duplicate or a late event then does nothing.
3. A deletion is stored as a **tombstone**: a row that says "deleted, at version 4". If the row were removed, a late older event would bring the product back.
4. Record progress in the same transaction as the write, or after it, never before. A crash then repeats an event, which rule 2 makes harmless.

Rule 2 works because the event holds the whole state. An event that says "add 3" cannot be skipped or repeated safely, and needs every message exactly once and in order.

### Rebuilding

Sooner or later you must rebuild the copy: a new column is needed, a bug wrote wrong values, or a new service starts from nothing. Replaying events works only if every event since the beginning is still kept. Usually they are not, so you read all of the owner's current rows, then apply the changes made since. This full read is also called a snapshot, a second meaning of the word.

The order of the two readings decides whether it is correct.

```mermaid
sequenceDiagram
  participant O as Owner
  participant R as Rebuild job
  R->>O: 1. what is your feed position?
  O-->>R: position 3
  R->>O: 2. send all current rows
  O-->>R: rows (changes keep happening)
  R->>O: 3. send events after position 3
  O-->>R: events, applied by version
```

1. **Note the position first.** It says where to start replaying.
2. **Copy the rows.** This may take minutes, and the data moves underneath you.
3. **Replay from the noted position.** Some events are already reflected in the rows. The version check ignores them. No change is missed.

Taken the other way round, a change made after a row was copied but before the position was read is in neither. It is lost, silently, until that record happens to change again.

Build the new copy **beside** the old one, let it catch up, compare the two, then switch readers to it. The old one serves until then, and you can switch back. Very large tables are copied in chunks while the stream keeps running, which needs care so that an old row from a chunk does not overwrite a newer event. The version rule handles that here.

### Check it, because it will drift

Bugs, lost messages and manual fixes make copies differ. Compare owner and copy on a schedule, by count and by checksums of ranges, and repair from the owner. The general method, **reconciliation**, belongs to [data consistency across services](https://sanoy24.github.io/system-design-academy-site/cross-service-consistency/index.md).

One case deserves a warning. If the owner's database is **restored from an old backup**, its versions go backwards. The copies hold higher versions, so they ignore the owner's next changes. After restoring an owner, rebuild its copies, or include in every event a generation number that a restore increases.

Also keep a list of who copies what. The owner needs it to change its events safely, and to delete personal data everywhere it went.

## A change that needs two databases

Now the hardest case. Placing an order writes an order and takes a unit from stock. In one database that is one [transaction](https://sanoy24.github.io/system-design-academy-site/transactions/index.md): both happen or neither. In two databases there are two commits, and the program can die between them. Swapping their order only changes which half survives. `boundary.py` below shows it.

A **distributed transaction** is one that commits across several databases together. The usual protocol, [two-phase commit](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md#two-phase-commit), needs every participant to support it, and a participant that has agreed must hold its locks until it hears the decision. It belongs to [atomic commit](https://sanoy24.github.io/system-design-academy-site/atomic-commit/index.md). Before using it, or a saga, ask whether the boundary is wrong.

```mermaid
flowchart TB
  Q["A change writes two services' data"] --> R{"Must a rule hold<br/>at every moment?"}
  R -->|"yes"| M["Put both in one database,<br/>as two modules of one service"]
  R -->|"no"| F{"Can the second step<br/>be refused?"}
  F -->|"yes"| S["Saga with compensation"]
  F -->|"no"| E["Outbox and an idempotent consumer"]
```

1. An **invariant** is a rule that must always be true, such as "never sell a unit that does not exist". If it spans both writes, the simplest correct answer is one database. That is why the shop keeps orders and stock in one program.
2. If the rule may be broken briefly, and the second step can fail for business reasons (the card is declined), use a [saga](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md#sagas): local transactions with actions that undo them.
3. If the second step cannot be refused (add this order to the report), publish an event and retry until it is done.

Signs that a boundary is wrong: two services change together on most requests, a saga exists only to imitate a transaction, or one team must always release both. Moving a table, or merging two services, is not a failure. A boundary is a guess, and this is how you correct it.

## Build it

Four programs use separate SQLite databases, with services as functions and classes. The network is left out so that the data behaviour is easy to see.

### A receipt, or a lookup?

`prices.py` draws the same order history two ways.

```python
import sqlite3


def database(script):
    db = sqlite3.connect(":memory:")
    db.executescript(script)
    return db


# Two connections, two databases. Neither can read the other.
catalogue = database("""
CREATE TABLE products (sku TEXT PRIMARY KEY, name TEXT, cents INT);
INSERT INTO products VALUES ('mug', 'Blue mug', 1200),
                            ('pan', 'Frying pan', 3000);
""")
orders = database("""
CREATE TABLE lines (order_id INT, sku TEXT, qty INT,
                    name_then TEXT, cents_then INT);
""")


def lookup(sku):  # stands for a call to the Catalogue service
    return catalogue.execute(
        "SELECT name, cents FROM products WHERE sku = ?",
        (sku,)).fetchone()


def buy(order_id, sku, qty):
    name, cents = lookup(sku)
    orders.execute("INSERT INTO lines VALUES (?,?,?,?,?)",
                   (order_id, sku, qty, name, cents))


def show(title):
    print(title)
    rows = orders.execute("SELECT * FROM lines").fetchall()
    for order_id, sku, qty, name_then, cents_then in rows:
        now = lookup(sku)
        live = (f"{now[0]}, {qty * now[1] / 100:.2f}"
                if now else "no such product")
        kept = f"{name_then}, {qty * cents_then / 100:.2f}"
        print(f"  order {order_id}  now: {live:28}"
              f"then: {kept}")


buy(1, "mug", 2)
buy(2, "pan", 1)
show("On the day of purchase")

catalogue.execute("UPDATE products SET cents = 1500,"
                  " name = 'Blue mug XL' WHERE sku = 'mug'")
catalogue.execute("DELETE FROM products WHERE sku = 'pan'")
show("A month later")
```

```text
On the day of purchase
  order 1  now: Blue mug, 24.00             then: Blue mug, 24.00
  order 2  now: Frying pan, 30.00           then: Frying pan, 30.00
A month later
  order 1  now: Blue mug XL, 30.00          then: Blue mug, 24.00
  order 2  now: no such product             then: Frying pan, 30.00
```

On the first day the two designs agree, which is why the bug passes testing. A month later the lookup has rewritten history and lost a product. Money is kept in whole cents to avoid rounding.

### Composition against a local copy

`compose.py` counts the calls. The catalogue accepts at most 100 identifiers in one call, as real interfaces usually set some limit.

```python
import sqlite3


class Catalogue:
    """Stands for a remote service. Each call is one round trip."""

    def __init__(self, count):
        self.names = {n: f"Product {n * 7919 % count:05d}"
                      for n in range(count)}
        self.calls = 0
        self.up = True

    def get_many(self, ids):
        self.calls += 1
        if not self.up:
            raise ConnectionError("catalogue is down")
        if len(ids) > 100:
            raise ValueError("at most 100 ids in one call")
        return {i: self.names[i] for i in ids}


catalogue = Catalogue(5000)
orders = sqlite3.connect(":memory:")
orders.execute("CREATE TABLE lines (id INTEGER PRIMARY KEY,"
               " product INT, name_then TEXT)")
orders.executemany(
    "INSERT INTO lines (product, name_then) VALUES (?, ?)",
    [(n, catalogue.names[n]) for n in range(5000)])
page = [row[0] for row in orders.execute(
    "SELECT product FROM lines ORDER BY id DESC LIMIT 20")]


def report(label):
    print(f"  {label:34}{catalogue.calls:3} calls")
    catalogue.calls = 0


def all_names(ids):
    found = {}
    for start in range(0, len(ids), 100):
        found |= catalogue.get_many(ids[start:start + 100])
    return found


print("Page of 20 order lines, with today's names")
one_by_one = [catalogue.get_many([i]) for i in page]
report("one call for each line")
all_names(page)
report("one call for the whole page")

print("First 3 of all 5,000 lines, sorted by today's name")
ids = [r[0] for r in orders.execute("SELECT product FROM lines")]
names = all_names(ids)
top = sorted(names.values())[:3]
report("compose in the Orders service")

orders.execute("CREATE TABLE product_copy"
               " (id INTEGER PRIMARY KEY, name TEXT)")
orders.executemany("INSERT INTO product_copy VALUES (?, ?)",
                   catalogue.names.items())
joined = [r[0] for r in orders.execute(
    "SELECT c.name FROM lines l JOIN product_copy c"
    " ON c.id = l.product ORDER BY c.name LIMIT 3")]
report("join with a local copy")
print("  same answer:", top == joined)

print("Catalogue goes down")
catalogue.up = False
try:
    all_names(page)
except ConnectionError as error:
    print("  composed page:", error)
    kept = orders.execute("SELECT name_then FROM lines"
                          " ORDER BY id DESC LIMIT 1").fetchone()
    print("  fallback to the names kept at purchase:", kept[0])
```

```text
Page of 20 order lines, with today's names
  one call for each line             20 calls
  one call for the whole page         1 calls
First 3 of all 5,000 lines, sorted by today's name
  compose in the Orders service      50 calls
  join with a local copy              0 calls
  same answer: True
Catalogue goes down
  composed page: catalogue is down
  fallback to the names kept at purchase: Product 02081
```

For one page, one batched call is cheap. For sorting over all lines, the composer moved 5,000 names to show 3, and that grows with the data. The last lines show a third benefit of the snapshot: it is something to show when the owner is away.

### A copy that survives late events and rebuilding

`product_copy.py` has an owner that writes each change and its event in one transaction, and a copy that applies them. First the events arrive late and twice. Then the copy is rebuilt while the owner keeps changing.

```python
import sqlite3


class Catalogue:
    """The owner. A change and its event commit together."""

    def __init__(self):
        self.db = sqlite3.connect(":memory:")
        self.db.executescript("""
        CREATE TABLE products (sku TEXT PRIMARY KEY, cents INT,
                               version INT, deleted INT);
        CREATE TABLE feed (pos INTEGER PRIMARY KEY, sku TEXT,
                           cents INT, version INT, deleted INT);
        """)

    def set(self, sku, cents, deleted=0):
        with self.db:  # one transaction
            row = self.db.execute(
                "SELECT version FROM products WHERE sku = ?",
                (sku,)).fetchone()
            new = (sku, cents, row[0] + 1 if row else 1, deleted)
            self.db.execute("INSERT OR REPLACE INTO products"
                            " VALUES (?,?,?,?)", new)
            self.db.execute("INSERT INTO feed (sku, cents,"
                            " version, deleted) VALUES (?,?,?,?)",
                            new)

    def snapshot(self):
        return self.db.execute("SELECT * FROM products").fetchall()

    def position(self):
        return self.db.execute(
            "SELECT coalesce(max(pos), 0) FROM feed").fetchone()[0]

    def events(self, after=0):
        return self.db.execute(
            "SELECT * FROM feed WHERE pos > ? ORDER BY pos",
            (after,)).fetchall()


class Copy:
    """A read-only copy inside the Orders database."""

    def __init__(self, check_version=True):
        self.db = sqlite3.connect(":memory:")
        self.db.execute("CREATE TABLE copy (sku TEXT PRIMARY KEY,"
                        " cents INT, version INT, deleted INT)")
        self.where = ("WHERE excluded.version > copy.version"
                      if check_version else "WHERE true")

    def apply(self, sku, cents, version, deleted):
        with self.db:
            self.db.execute(
                "INSERT INTO copy VALUES (?,?,?,?)"
                " ON CONFLICT (sku) DO UPDATE SET"
                " cents = excluded.cents,"
                " version = excluded.version,"
                " deleted = excluded.deleted " + self.where,
                (sku, cents, version, deleted))

    def show(self):
        rows = self.db.execute("SELECT sku, cents FROM copy"
                               " WHERE deleted = 0 ORDER BY sku")
        return dict(rows.fetchall())


def truth(shop):
    return {s: c for s, c, v, d in sorted(shop.snapshot()) if not d}


shop = Catalogue()
shop.set("mug", 1200)
shop.set("pan", 3000)
shop.set("mug", 1500)
shop.set("pan", 3000, deleted=1)

print("The owner says      ", truth(shop))
e1, e2, e3, e4 = [e[1:] for e in shop.events()]
late_and_twice = [e2, e4, e1, e3, e1, e2]
for check in (False, True):
    copy = Copy(check)
    for event in late_and_twice:
        copy.apply(*event)
    label = "with version check" if check else "last one wins     "
    print(f"Copy, {label}", copy.show())


def rebuild(position_first):
    shop = Catalogue()
    for sku, cents in [("cup", 500), ("mug", 1200), ("pan", 3000)]:
        shop.set(sku, cents)
    copy = Copy()
    start = shop.position() if position_first else None
    rows = shop.snapshot()
    shop.set("cup", 700)  # changes while we are loading
    if not position_first:
        start = shop.position()
    for row in rows:
        copy.apply(*row)
    shop.set("mug", 1500)
    for event in shop.events(after=start):
        copy.apply(*event[1:])
    return copy.show(), truth(shop)


for first, label in [(False, "snapshot, then position"),
                     (True, "position, then snapshot")]:
    got, want = rebuild(first)
    wrong = [s for s in want if got.get(s) != want[s]]
    print(f"Rebuild, {label}: wrong rows {wrong}")
```

```text
The owner says       {'mug': 1500}
Copy, last one wins      {'mug': 1200, 'pan': 3000}
Copy, with version check {'mug': 1500}
Rebuild, snapshot, then position: wrong rows ['cup']
Rebuild, position, then snapshot: wrong rows []
```

Without the version check the copy has an old mug price and a deleted pan. With it, the same messages give the right answer. Reading the position after the rows loses the cup's new price.

One simplification matters. SQLite lets one writer commit at a time, so feed positions appear in order. On a database with many concurrent writers, a position can become visible after a higher one. That is the [late-commit gap](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md#polling-relays-two-traps), and a real rebuild must start from a position that accounts for it.

### A crash between two commits

`boundary.py` places an order and takes one unit of stock. It runs each attempt in a child process that dies at a chosen point, with `os._exit`, so that nothing gets a chance to tidy up. Then it opens the databases again and counts.

```python
import os
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path

STOCK = "CREATE TABLE stock AS SELECT 10 AS free;"
ORDERS = "CREATE TABLE orders (qty INT);"
TAKE = "UPDATE stock SET free = free - 1"
ORDER = "INSERT INTO orders VALUES (1)"


def place_order(layout, crash_at, folder):
    """Runs in a child process. os._exit stands for a crash."""
    def step(n):
        if n == crash_at:
            os._exit(1)

    if layout == "one database":
        db = sqlite3.connect(folder / "shop.db")
        step(1)
        with db:  # one transaction for both tables
            db.execute(ORDER)
            step(2)
            db.execute(TAKE)
            step(3)
        step(4)
    else:
        orders = sqlite3.connect(folder / "orders.db")
        stock = sqlite3.connect(folder / "stock.db")
        writes = [(orders, ORDER), (stock, TAKE)]
        if layout == "stock first":
            writes.reverse()
        step(1)
        for number, (db, sql) in enumerate(writes):
            db.execute(sql)
            step(2 + number * 2)  # written, not committed
            db.commit()
            step(3 + number * 2)  # committed


def read(path, sql):
    db = sqlite3.connect(path)
    value = db.execute(sql).fetchone()[0]
    db.close()
    return value


def trial(layout, crash_at):
    with tempfile.TemporaryDirectory() as name:
        folder = Path(name)
        one = layout == "one database"
        stock_file = folder / ("shop.db" if one else "stock.db")
        order_file = folder / ("shop.db" if one else "orders.db")
        for path, script in [(stock_file, STOCK),
                             (order_file, ORDERS)]:
            db = sqlite3.connect(path)
            db.executescript(script)
            db.close()
        subprocess.run([sys.executable, __file__, layout,
                        str(crash_at), name])
        orders = read(order_file, "SELECT count(*) FROM orders")
        taken = 10 - read(stock_file, "SELECT free FROM stock")
        return orders, taken


if len(sys.argv) > 1:
    place_order(sys.argv[1], int(sys.argv[2]), Path(sys.argv[3]))
else:
    for layout, points in [("order first", 5), ("stock first", 5),
                           ("one database", 4)]:
        print(layout)
        for crash_at in range(1, points + 1):
            orders, taken = trial(layout, crash_at)
            verdict = "ok" if orders == taken else "BROKEN"
            print(f"  crash at point {crash_at}: orders {orders},"
                  f" units taken {taken}  {verdict}")
```

```text
order first
  crash at point 1: orders 0, units taken 0  ok
  crash at point 2: orders 0, units taken 0  ok
  crash at point 3: orders 1, units taken 0  BROKEN
  crash at point 4: orders 1, units taken 0  BROKEN
  crash at point 5: orders 1, units taken 1  ok
stock first
  crash at point 1: orders 0, units taken 0  ok
  crash at point 2: orders 0, units taken 0  ok
  crash at point 3: orders 0, units taken 1  BROKEN
  crash at point 4: orders 0, units taken 1  BROKEN
  crash at point 5: orders 1, units taken 1  ok
one database
  crash at point 1: orders 0, units taken 0  ok
  crash at point 2: orders 0, units taken 0  ok
  crash at point 3: orders 0, units taken 0  ok
  crash at point 4: orders 1, units taken 1  ok
```

With two databases there is a window between the commits, and no ordering closes it. Repairing it later needs a durable record of what was intended, which is what an outbox or a saga adds.

## Worked example

The shop decides, fact by fact. All numbers here are examples.

**Product name and description.** Owner: catalogue. The order history page shows the name **as bought**, so orders stores a snapshot and needs no call. Search shows the **current** name, so search keeps a refreshed copy.

**Price.** Current price: catalogue. Price paid: orders, a snapshot. When placing an order, orders calls the catalogue for the current price, because charging a price from a stale copy would be a business error. If the price may have changed since the customer saw it, show the new one and ask again.

**Stock level.** Owner: the stock module, in the same database as orders, because "never sell what you do not have" must hold at every moment. Product pages may show "in stock" from a copy a few seconds old. The checkout checks the real number.

**Delivery address.** The customer's address book belongs to the account module. The address for a parcel is a snapshot on the order. Changing your home address must not redirect last week's parcel by itself.

**Currency codes.** Reference data, shipped with the code.

**Weekly sales by category.** A reporting store, fed by orders and catalogue.

Is the refreshed copy affordable? With 100,000 products at about 200 bytes each, the copy is 100,000 × 200 = 20 MB. With 2,000 product changes a day, there are 2,000 / 86,400 ≈ **0.023** events a second. A rebuild at 2,000 rows a second takes 50 seconds. That is tiny.

Is composing affordable for the history page? Suppose 500 views a second with 20 lines each. Batched, that is 500 calls a second to the catalogue. Unbatched, 10,000. And suppose each service is available 99.9% of the time and they fail independently. A page that needs both is available 0.999 × 0.999 ≈ 99.8%, which in a 30-day month is about 86 minutes of failure instead of 43. Real failures are often not independent, so treat this as a guide. With names snapshotted at purchase, the history page needs neither the call nor the copy. The cheapest solution came from asking which fact the page really wants.

## Trade-offs

| Choice | Good at | Pays with | Suits |
|---|---|---|---|
| Shared database | Transactions, joins | Coupled releases and load | One team, or a migration step |
| API composition | Current data, little machinery | Calls, availability, no sorting across | Small pages, lookups by id |
| Local copy | Works alone, joins and sorts | Staleness, upkeep, rebuilds | Frequent reads of slow-changing data |
| Reporting store | Heavy questions | Delay, a pipeline to run | Analysis, dashboards |
| Snapshot at purchase | Correct history | Cannot be "fixed" by the source | Records of agreements |

A monolith with one database needs almost none of this. It needs [table ownership](https://sanoy24.github.io/system-design-academy-site/monoliths-modularity/index.md#coupling-through-shared-tables) between modules, plus snapshots for history. Do not create copies and events before there is a second service that needs them.

## In real systems

**GitHub** ran much of its data on one MySQL cluster and, from 2019, [first split it virtually, in the code](https://github.blog/engineering/infrastructure/partitioning-githubs-relational-databases-scale/). Tables were grouped into "schema domains". One linter, a tool that inspects code for rule breaks, rejected queries that used tables from two domains, and another looked for transactions that did. Joins that crossed a boundary were replaced, for example by two queries combined in the application. Only when a domain had no violations was it ready to move to another cluster. GitHub reported a 50% load reduction in 2021 on the database hosts housing the data that had once been on that cluster.

**Netflix** built DBLog to copy changes out of databases. Its authors note that [transaction logs typically do not contain the full history of changes](https://arxiv.org/abs/2010.12597), so a copy also needs the current rows. DBLog uses markers, which they call watermarks, to interleave rows read from tables with events from the log, without locking the tables. The 2020 paper says it was in production use by tens of microservices.

**Debezium**, a change data capture tool, offers [incremental snapshots](https://debezium.io/documentation/reference/stable/connectors/postgresql.html) based on the same idea. It reads a table in chunks, by default 1024 rows, while streaming continues, and resolves collisions between a row read by the snapshot and a change to the same key arriving from the log.

**Apache Kafka** can keep a topic [compacted](https://docs.confluent.io/kafka/design/log_compaction.html): old values for a key may be removed, but a reader starting from the beginning still sees at least the final state of every key. That lets a new copy be built from the topic alone. There is a catch: tombstones are eventually removed too, after 24 hours by default, so a reader that lags further behind can miss a deletion.

**PostgreSQL** has [logical replication](https://www.postgresql.org/docs/18/logical-replication.html), in which a database publishes table changes and others subscribe. It can maintain a copy without application code, but [schema changes are not replicated](https://www.postgresql.org/docs/18/logical-replication-restrictions.html), and subscribing to a table ties you to the owner's table design, not to an interface. Note also that its point-in-time recovery [restores a whole database cluster, not a subset](https://www.postgresql.org/docs/18/continuous-archiving.html): schemas or databases sharing one server cannot be rewound separately by that method.

## Common mistakes

**Looking up history.** Showing the current price or address for an old order rewrites what the customer agreed to.

**Separate databases, shared login.** A service gets another's password "for one report", and ownership is gone.

**Copying whole tables.** Every copied column is a promise the owner can no longer break. Copy what is used.

**Writing to a copy.** A support tool "corrects" a name in the copy. The next event overwrites it. Change it at the owner.

**Deleting on delete.** Removing the row instead of keeping a tombstone lets a late event bring it back.

**No way to rebuild.** The first bug in a copy is then fixed by hand.

**A saga for two tables that always change together.** That is one boundary in the wrong place, with a lot of code added to hide it.

**Restoring one database from backup and stopping there.** Other services now refer to records that no longer exist, and copies hold versions from the future. A restore plan must say how the others are brought into line.

## Exercises

### 1. Sort the facts

The shop adds product reviews, as a service of its own. A review shows the reviewer's display name, the product name, a star rating and a "verified purchase" badge. For each, say the owner, and whether the reviews service should snapshot it, keep a refreshed copy or call.

<details><summary>Solution</summary>

- **Star rating and text:** reviews owns them.
- **Display name:** the account service owns it. A refreshed copy, so that a changed or deleted name is followed. A deletion request must reach this copy.
- **Product name:** catalogue. Usually no copy is needed on a product page, which already has it. For "my reviews", a refreshed copy or a batched call.
- **Verified purchase:** the fact "this person bought this" comes from orders. The badge is a snapshot taken when the review is written, from an event or a call. A later refund might remove it: decide that rule explicitly, and if so it is a refreshed value, not a snapshot.

</details>

### 2. Remove the tombstone

In `product_copy.py`, change `apply` so that a deletion removes the row: when `deleted` is true, run `DELETE FROM copy WHERE sku = ?` and return. Predict what the "with version check" line prints, then run it.

<details><summary>Solution</summary>

It prints `{'mug': 1500, 'pan': 3000}`. The deletion (version 2) removes the pan. Later the old creation event (version 1) arrives again. There is no row, so there is no version to compare with, and it is inserted. The deleted product is back. The tombstone exists to remember the version of something that is gone.

</details>

### 3. Repair job

A team keeps orders and stock in two databases and proposes a job that runs every minute: for every order without a matching stock movement, take the units. Name two things that must be true for it to be correct, and one thing it cannot fix.

<details><summary>Solution</summary>

First, taking the units must be idempotent: record the order identifier with the stock movement, with a unique constraint, in the same stock transaction. Otherwise the job and a slow original request can both take units. Second, the job must be able to find the intent: the order row must say what to take, and very new orders should be left alone, or handled safely by the idempotency rule. It cannot fix the case where there is no stock left. The order was accepted against a rule that was not enforced, so the business must now cancel or back-order. Note also that this is a small saga, written without the name.

</details>

### 4. Design challenge

The shop introduces loyalty points. Customers earn points on each paid order and can spend them at checkout. A new team wants a "points service" with its own database. Design the data ownership and the changes across services. State what can go wrong.

<details><summary>Solution</summary>

Points balance: owned by the points service. **Earning** cannot be refused and may be late, so orders publishes `OrderPaid` from an outbox, and points adds them, ignoring repeats by order identifier. Refunds publish an event that takes them back, and the balance may need a rule for going negative.

**Spending** has a rule that must hold, "do not spend points you do not have", and the order depends on it. The points service can keep that rule alone: a **reserve** call that reduces the available balance under an idempotency key, then confirm or release, as steps of a saga. Release must also happen if the orders side dies, for example after an expiry.

Costs: checkout now depends on the points service when points are used, so make spending optional when it is down. If the team does not actually need separate releases, a points module in the orders database is far simpler, with one transaction. Say which you chose and why.

</details>

## Check your understanding

```quiz
? Which question best decides which service should own a fact?
- Which service reads it most often? :: Heavy readers can keep a copy. Reading often gives no knowledge of when a change is valid.
+ Whose rules decide when it changes? :: Yes. The service that enforces those rules must be the only writer.
- Which service was built first? :: History explains where data sits today, not where it belongs.
- Which database has most room? :: Storage space is an operations matter and says nothing about who may change a value.
@ ownership

? An order page shows each item's price by calling the catalogue when the page is drawn. All tests pass. What is wrong?
% Debugging
- The call should be cached for an hour :: A cache makes the wrong value arrive faster and changes it an hour later.
- Orders should read the catalogue's table directly :: That gives the same current value and adds shared-table coupling.
+ It shows today's price for a past agreement :: Yes. The price paid must be stored on the order when it is placed.
- The catalogue should reject calls for old orders :: The catalogue cannot know why it is asked, and the page still needs the price.
@ snapshots

? Two services use separate schemas on one PostgreSQL server, each with its own login and no grants to the other. Which statement is true?
- This is not database per service, which requires two servers :: The pattern is about private access. A schema per service is one accepted way.
- Both are now protected from each other's load :: They share processor, memory, disk and restarts.
+ Ownership is enforced, but load and failure are shared :: Yes. Permissions stop access, and the server is still common.
- A foreign key still works with no extra permission :: Referring to another owner's table needs a privilege that was not granted.
@ database per service

? A page lists order lines from Orders, sorted by the product's current name, 20 per page. There are 200,000 lines. Why does API composition fit badly?
+ Sorting needs all the names before the first 20 are known :: Yes. Neither side alone can pick the first 20, so everything must be fetched.
- A composer cannot make more than one call :: It can make many, which is exactly the cost.
- Names cannot be sent over a network API :: Sending names is ordinary. The volume and the sorting are the problem.
- Composition needs two-phase commit for reads :: Reads need no commit protocol. The problem is data movement.
@ api composition

? A copy applies every event as it arrives. An update and a later deletion of one product are delivered in the wrong order. What protects the copy?
- A longer broker retention time :: It keeps messages longer and does nothing about their order at the receiver.
- A single consumer process :: One consumer can still receive redeliveries after a failure.
+ A version check, with deletions kept as tombstones :: Yes. The older update loses against the higher version stored in the tombstone.
- Deleting the row as soon as the deletion arrives :: The older update then finds no row and recreates the product.
@ keeping a copy

? A rebuild copies all rows, then reads the feed position, then replays events after it. What can happen?
+ A change made during the copying is lost :: Yes. If it came after its row was copied and before the position was read, neither has it.
- Events are applied twice and totals double :: With the whole state and a version check, repeats are harmless. Here the problem is a gap.
- The copy can never catch up :: It can catch up. It just never learns of the changes in the gap.
- Nothing, since the version check covers it :: A version check can reject old data, but cannot supply an event that was never read.
@ rebuilding

? The catalogue database was restored from last night's backup. Afterwards some price changes never appear in the order service's copy. Why is that likely?
% Scenario
- The broker deletes events after a restore :: A database restore does not by itself remove messages from a broker.
+ Its versions went back, so new events look old :: Yes. The copy holds higher versions. Rebuild it, or carry a generation number.
- The copy has a foreign key to the catalogue :: There are no foreign keys between two databases.
- Tombstones block all later events :: A tombstone affects only its own record.
@ rebuilding

? Every "place order" request writes to the Orders database and the Stock database, and stock must never be oversold. A team proposes a saga. What should be considered first?
% Design
- Committing stock before orders, which closes the window :: Either order leaves a window between two commits.
- Retrying both writes until they succeed :: Retries die with the process unless the intent is recorded, and they can apply twice.
+ Putting both tables in one database :: Yes. The invariant spans both writes and they change together, so one transaction is simplest.
- Copying the stock table into Orders :: Decisions against a late copy are exactly how goods get oversold.
@ moving a boundary

? Give an example of data that should be a snapshot and data that should be a refreshed copy, and state the test that separates them.
= The test: if the source changes tomorrow, should this stored value change? A price paid or a delivery address on an order is a snapshot and must not change. Product names used by search are a refreshed copy and should follow the source.
! Think of a receipt and a search index.
@ snapshots

? A colleague says: "We split the databases, so reports are impossible now." Answer in a few sentences.
= Cross-service questions move to a store built for reading: each owner publishes its changes, by events or change data capture, and a reporting database combines them in its own schema. It is late by some amount, so it is right for analysis and wrong for decisions that must be current. It needs a way to be rebuilt.
! Who could feed a third database?
@ reporting
```

## Summary

- Each fact has one **owner**, the only writer. It is the service whose rules decide when it may change.
- **Database per service** means private data. A schema and a login can be enough. Separate servers buy separate load and failure.
- A **shared database** gives transactions and joins, and couples releases and performance.
- A **snapshot** records what was true at a moment. A **refreshed copy** follows the owner. Ask whether it should change when the source does.
- Joins become **API composition**, a **local copy** or a **reporting store**.
- A copy needs versions, **tombstones**, and a rebuild that reads the feed position **before** the rows.
- If a rule must hold across two writes, move the boundary before reaching for a **distributed transaction**.

This chapter assumed you could choose boundaries. Usually you start with a monolith that is running, with customers, one large database and no chance to stop for a rewrite. How do you move data to a new owner while both old and new code are serving traffic? That is [migrating with the strangler pattern](https://sanoy24.github.io/system-design-academy-site/strangler/index.md).

## Mastery checklist

```checklist
I can name one owner for each fact in a system and justify it by its rules
I can choose between tables, schema, database and server separation
I can state what a shared database gives and what it costs
I can tell a snapshot from a refreshed copy and from reference data
I can replace a cross-database join and count the calls and failures it adds
I can make a copy safe against duplicates, late events and deletions
I can rebuild a copy without losing changes made during the rebuild
I can say when to move a boundary instead of using a saga or two-phase commit
```
