# Relational Databases and SQL

> Tables, keys, constraints, joins and the surprises of NULL. Normalize to third normal form, then decide when duplicating data is worth its cost.

Source: https://sanoy24.github.io/system-design-academy-site/relational-sql/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Store each fact once. Then it can never disagree with itself.

A small shop keeps its orders in one big spreadsheet. Each row holds the customer's name, email and address, the product, its price, the quantity and the date. It works for a year.

Then Amina moves house. Someone updates her address on the newest rows and misses the old ones. Now the spreadsheet says she lives in two places, and nothing in it can tell you which is true. A week later someone deletes the only order for a new kettle, and with it the only record of what a kettle costs. Then two staff edit the file at once.

More care would not prevent these. They follow from the shape of the data. This chapter is about choosing a shape in which such contradictions cannot be written down, and about the language for asking questions of it.

## What you will learn

By the end of this chapter you should be able to:

- Describe data as tables, with keys and constraints that refuse bad rows.
- Read and write the SQL that system designs are discussed in: filtering, sorting, changing, joining and grouping.
- Predict what `NULL` does, including in the places where it surprises people.
- Find the duplication in a design and remove it, up to third normal form.
- Decide when to put some duplication back, and say what it will cost.
- Send user input to a database without letting it rewrite your query.

You need [inside a server](https://sanoy24.github.io/system-design-academy-site/inside-a-server/index.md), for memory, disk and processes, and [what is system design](https://sanoy24.github.io/system-design-academy-site/what-is-system-design/index.md), for state and databases. You do not need to know any SQL.

## Start with a school office

A school keeps three folders. One has a page for each pupil. One has a page for each course. The third is a list of enrolments, and each line says only: pupil number 14 takes course number 3.

When a pupil changes address, one page changes. When a course is renamed, one page changes. To print a class list, someone reads the enrolments for the course and looks up each pupil number in the first folder. Each fact is written in one place, and everything else points to it.

The price is visible: the class list takes some looking up, where a single big sheet would have had the names already. That exchange, **less duplication for more looking up**, runs through the whole chapter.

The comparison is weak in one way. A clerk would notice an enrolment for a pupil who does not exist. A database notices only if you told it the rule.

## The relational model

A **relational database** stores data as tables and lets you combine them in any way you ask. The idea comes from Edgar Codd at IBM, whose [1970 paper](https://www.ibm.com/history/edgar-codd) proposed that programs should ask for data by its content, without knowing how it is laid out in storage. PostgreSQL, MySQL, SQLite, Oracle and SQL Server are all relational.

- A **table** holds one kind of thing, such as customers.
- A **row** is one of them: one customer.
- A **column** is one property that every row has, such as the email, with a **type** that says what values it may hold: whole number, text, date and time.
- The **schema** is the description of all the tables, columns, types and rules. It is stored in the database, and the database enforces it.

A table looks like a spreadsheet, but two differences matter. Rows have **no order**: if you want them sorted, you must ask. And each column has one meaning and one type for every row.

Here is the shop again, as four tables:

```mermaid
flowchart TB
  C["customer<br/>id, email, name, city"]
  O["orders<br/>id, customer_id, created_at"]
  L["order_line<br/>order_id, product_id, quantity, unit_price"]
  P["product<br/>id, name, price"]
  C -->|one has many| O
  O -->|one has many| L
  P -->|one appears in many| L
```

1. A `customer` row exists once, however often they buy.
2. Each row of `orders` carries a `customer_id`, which points at one customer. (The table is not called `order` because `ORDER` is a word in SQL.)
3. An order can contain several products, so each product on an order is a row of its own in `order_line`.
4. `order_line` points both ways: at its order and at its product.

### Keys

To point at a row, you need a way to name it. A **primary key** is a column, or a set of columns, whose value is different in every row and never missing. `customer.id` is one.

In `order_line`, neither column is enough alone: order 1 has several lines, and product 2 appears on many orders. The **pair** `(order_id, product_id)` is unique, so it is the primary key. A key made of more than one column is a **composite key**. Choosing the pair also states a rule: a product appears at most once on an order, and buying two means a quantity of 2.

A **foreign key** is a column whose values must match a key in another table. `orders.customer_id` is a foreign key to `customer.id`. With it declared, the database will not accept an order for customer 99 if there is no customer 99, and will not let you delete a customer who still has orders. This guarantee is called **referential integrity**. You can also tell it to delete the dependent rows with their parent (`ON DELETE CASCADE`). That is convenient and dangerous: one `DELETE` can remove far more than you typed.

### Natural or surrogate?

Why give customers a number, when the email is already unique? A **natural key** is a value with a meaning outside the database, such as an email address or a product barcode. A **surrogate key** is a value with no meaning, made up to identify the row, such as a counter.

People change their email. If it is the primary key, every order that points at it must change too, and so must every copy that left the database, in logs, caches and other services. A surrogate key never has a reason to change. The usual design is a surrogate primary key **plus** a `UNIQUE` rule on the natural value, so that both promises are kept.

Surrogate keys are commonly counters or random identifiers called UUIDs. Which to pick matters for indexes, in [a later chapter of this part](https://sanoy24.github.io/system-design-academy-site/indexing/index.md), and across many machines, in [the URL shortener design](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md).

### Constraints

A **constraint** is a rule that the database checks on every write. You have met two. The common ones are:

| Constraint | Refuses |
|---|---|
| `PRIMARY KEY` | A repeated or missing identifier |
| `FOREIGN KEY` (`REFERENCES`) | A pointer to a row that does not exist |
| `NOT NULL` | A missing value |
| `UNIQUE` | A value that another row already has |
| `CHECK` | A row that fails a condition, such as `quantity > 0` |

Why check in the database when your program already checks? Your program is not the only writer: there are scripts, imports, other services and people at a console. And "look whether the email is taken, then insert it" has a gap between the two steps, in which another request can insert the same email. A `UNIQUE` constraint closes that gap, because the database does both as one step. Code in the application gives friendly messages; constraints give guarantees.

One more choice hides in the schema: money. Store it as a whole number of the smallest unit (cents) or in an exact decimal type, never in a floating-point type, which cannot represent 0.1 exactly. PostgreSQL's manual [advises its exact `numeric` type](https://www.postgresql.org/docs/current/datatype-numeric.html) for amounts of money.

## SQL: asking questions

**SQL** is the language of relational databases. It is **declarative**: you describe the result you want, and the database decides how to get it. You do not write a loop. The same query can run in different ways on a small table and a huge one, and the part of the database that chooses is the subject of [query optimization](https://sanoy24.github.io/system-design-academy-site/query-optimization/index.md).

### Reading rows

```text
SELECT name, price_cents        -- which columns
FROM product                    -- which table
WHERE price_cents < 1000        -- which rows
ORDER BY price_cents DESC       -- in what order, highest first
LIMIT 10                        -- at most this many
```

It helps to know the logical order in which the clauses apply, which is not the order you write them: `FROM` (with its joins), then `WHERE`, then `GROUP BY`, then `HAVING`, then `SELECT`, then `ORDER BY`, then `LIMIT`. That explains, for example, why `WHERE` cannot use a total that grouping has not yet computed. It is the meaning of the query, not a promise about how the work is carried out.

Without `ORDER BY`, rows come back in whatever order was convenient. It may look stable for months and then change when the table grows.

### Changing rows

```text
INSERT INTO product (name, price_cents) VALUES ('Spoon', 150);
UPDATE product SET price_cents = 500 WHERE id = 1;
DELETE FROM product WHERE id = 4;
```

Each `UPDATE` and `DELETE` changes **every row that matches** its `WHERE`. With no `WHERE`, that is every row in the table. A careful habit is to run the same condition as a `SELECT` first and look at what it returns.

Prefer to let the database do the arithmetic. `SET stock = stock - 1` is one step inside the database. Reading the number into your program, subtracting and writing it back is three, and two requests can interleave them, as in [chapter 1.1](https://sanoy24.github.io/system-design-academy-site/what-is-system-design/index.md). When several statements must succeed or fail together, such as inserting an order and its lines, you wrap them in a **transaction**, taught in [transactions and ACID](https://sanoy24.github.io/system-design-academy-site/transactions/index.md).

### NULL: the value that is not there

`NULL` means "no value here": unknown, or not applicable. It is not zero and not an empty text. Its behaviour follows from reading it as "unknown".

Is an unknown city equal to Leeds? Unknown. Is it different from Leeds? Also unknown. Is one unknown equal to another? Unknown. So SQL has three truth values: true, false and unknown, and `WHERE` keeps only the rows where the condition is **true**.

- `city = NULL` is never true. Write `city IS NULL` or `city IS NOT NULL`.
- `WHERE city <> 'Leeds'` leaves out customers whose city is `NULL`.
- `COUNT(*)` counts rows; `COUNT(city)` counts rows where `city` is not `NULL`. `SUM`, `AVG`, `MIN` and `MAX` skip `NULL` too.
- By default a `UNIQUE` column [accepts many `NULL`s in PostgreSQL](https://www.postgresql.org/docs/current/ddl-constraints.html), since one unknown does not equal another. Other databases differ.

Allow `NULL` only when "we do not know" is a real state of the world that your code will handle. Otherwise declare the column `NOT NULL`.

## Joins

The order says customer 1. The invoice needs a name. A **join** combines rows of two tables that satisfy a condition, usually "this foreign key equals that primary key".

```text
SELECT o.id, c.name
FROM orders AS o
JOIN customer AS c ON c.id = o.customer_id
```

`o` and `c` are short names for the tables. You can understand the result like this: pair every order with every customer, then keep the pairs where the `ON` condition is true. With 5 orders and 3 customers there are 15 pairs, of which 5 survive. A database does not really build all the pairs for large tables; it has much faster methods, covered with [query plans](https://sanoy24.github.io/system-design-academy-site/query-optimization/index.md). The result is the same as if it had.

### Inner and outer

An **inner join** (plain `JOIN`) keeps only matching pairs. A customer with no orders disappears from the result.

A **left outer join** (`LEFT JOIN`) keeps [every row of the left table](https://www.postgresql.org/docs/current/queries-table-expressions.html). Where nothing on the right matches, the right table's columns are filled with `NULL`. Use it when the question is about all of the left things: "each customer and how many orders they have", including those with none.

It also finds what is **missing**. Join products to order lines with a left join and keep the rows where the line is `NULL`: those products have never been sold.

A common mistake turns a left join back into an inner one. A condition on the right table placed in `WHERE` runs after the join, rejects the `NULL` rows, and the unmatched customers vanish. Put such a condition in the `ON` clause. You will see both in the exercises.

A right outer join is the mirror image, and a full outer join keeps unmatched rows from both sides.

### Many-to-many

An order has many products, and a product is on many orders. Neither table can hold the pointer, because each would need a list of them. The answer is a third table with one row per pair, often called a **junction table**. `order_line` is one, and it is also the natural home for facts about the pair: the quantity, and the price that was agreed.

## Grouping and aggregation

An **aggregate** function turns many rows into one value: `COUNT`, `SUM`, `AVG`, `MIN`, `MAX`. That is **aggregation**. `GROUP BY` says which rows belong together, and you get one result row for each group.

```text
SELECT customer_id, COUNT(*) AS orders
FROM orders
GROUP BY customer_id
HAVING COUNT(*) >= 2
```

`WHERE` filters rows before grouping; `HAVING` filters groups after it. Every selected column must either be in the `GROUP BY` or be inside an aggregate, because otherwise the database would have several values and no rule for choosing one. (PostgreSQL also allows the other columns of a table when you group by its primary key, since they cannot vary. SQLite [lets you break the rule](https://www.sqlite.org/quirks.html) and picks a value for you.)

One trap deserves attention, because it produces wrong money on real dashboards. A join **multiplies rows**. If you join customers to orders to order lines, an order with two lines appears twice. `COUNT(o.id)` now counts lines, not orders, and a `SUM` of any order-level amount counts it twice. Join only what the question needs, count with `COUNT(DISTINCT o.id)`, or total the lines per order in a subquery (a `SELECT` inside another) before joining.

## Keyset paging, revisited

[The API chapter](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md#paging-through-long-lists) showed two ways to fetch page after page. Now you can read both.

`ORDER BY id DESC LIMIT 20 OFFSET 40` produces the sorted rows and throws the first 40 away. `WHERE id < 5 ORDER BY id DESC LIMIT 3` asks for the rows beyond the last one you saw.

With two sort columns, "beyond the last one" means: created earlier, or created at the same time with a smaller id. SQL can compare the pair directly, as a **row value**, from left to right:

```text
SELECT id, created_at FROM orders
WHERE (created_at, id) < ('2026-03-02 08:15', 4)
ORDER BY created_at DESC, id DESC
LIMIT 2
```

PostgreSQL supports this, and so does SQLite [since version 3.15](https://www.sqlite.org/rowvalue.html). The id is there to break ties. You will see below what is lost without it.

This query is correct on any table. It is **fast** only if the database can jump to the starting point, and for that it needs an **index**: a separate, sorted structure that leads from a value to the rows that have it. [Database indexing](https://sanoy24.github.io/system-design-academy-site/indexing/index.md) builds on this exact query.

## Normalisation

The shop spreadsheet went wrong because one fact was written in many places. **Normalisation** is the process of rearranging tables so that each fact is stored once. Three problems, called **anomalies**, tell you that it is needed:

- **Update anomaly.** A fact is repeated, you change some copies, and the data now contradicts itself.
- **Insert anomaly.** You cannot record a fact without an unrelated one, such as a new product that nobody has ordered.
- **Delete anomaly.** Removing one thing removes another fact with it, such as the price of the kettle.

The rules are called **normal forms**. Each includes the ones before it. Here is the spreadsheet, with one row per order:

| order | customer, city | products |
|---|---|---|
| 1 | Amina, Adama | Tea 4.50 x2, Mug 9.00 x1 |
| 3 | Amina, Adama | Tea 4.50 x1 |

### First normal form: one value in each place

**1NF** asks that each column of each row holds a single value, not a list. "Tea 4.50 x2, Mug 9.00 x1" is a list inside one cell. You cannot sum it, join it or constrain it without taking the text apart. Columns named `product1`, `product2`, `product3` are the same list in disguise: what about the fourth? The fix is one row per order and product, with the key `(order, product)`:

| order, product | qty | price | customer, city |
|---|---|---|---|
| 1, Tea | 2 | 4.50 | Amina, Adama |
| 1, Mug | 1 | 9.00 | Amina, Adama |
| 3, Tea | 1 | 4.50 | Amina, Adama |

### Second normal form: depend on the whole key

**2NF** asks that every column outside the key depends on the **whole** key, not on part of it. The customer of order 1 depends on the order alone. The product does not change that. So it is repeated on each line. Move facts about the order to a table keyed by order:

- `orders(order, customer, city)`
- `order_line(order, product, qty, price)`

The quantity depends on both parts of the key, so it stays. A table whose key is a single column is automatically in 2NF once it is in 1NF.

The price needs care, and a section below returns to it.

### Third normal form: nothing through a middle column

**3NF** asks that no column depends on the key only by way of another non-key column. In `orders(order, customer, city)`, the city is a fact about the customer, and reaches the order only through them. Amina's city is stored once per order, and moving house means updating them all. Give customers their own table:

- `customer(id, name, city)`
- `orders(id, customer_id, created_at)`
- `order_line(order_id, product_id, quantity, unit_price)`
- `product(id, name, price)`

That is the schema in the diagram. Together: every column depends on the key, the whole key, and nothing but the key. Higher normal forms exist and matter rarely in application design.

### A copy that is not a duplicate

`order_line.unit_price` looks like a copy of `product.price`. It is not. The product's price is what a kettle costs **today**. The line's price is what the customer **agreed to pay** on the day. In the program below, Ben bought a kettle at 30.00 when its list price is 32.00. If the line only pointed at the product, a price rise would silently rewrite every old invoice.

Ask of any repeated value: if the original changes, should this one change too? If yes, it is duplication. If no, it is a separate fact that happened to start with the same value. Delivery addresses on orders are the other common case.

### Denormalisation: putting some back

**Denormalisation** is storing something that could be worked out or looked up, on purpose, to make reads cheaper. Examples are a `total_cents` column on an order, a `comment_count` on a post, or the customer's name copied into each order.

It is a trade, and the bill arrives at write time. Every change to the source must now change every copy, in the same transaction, in **every** piece of code that writes it. A copy that is updated by most code paths and not all will drift. A heavily updated counter also makes many writers queue for one row, a problem [isolation and locking](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md) explains.

So normalise first, measure, and denormalise the specific read that is too slow, having first tried an index. When you do, write down which value is the **source of truth** and how the copy is kept right, ideally by a job that can rebuild it.

## SQL injection

Programs build queries using input from users. Suppose a program writes the email straight into the text:

```text
sql = f"... WHERE c.email = '{email}'"
```

If someone types `nobody' OR '1'='1`, the query becomes:

```text
... WHERE c.email = 'nobody' OR '1'='1'
```

The quote mark ended the text early, and the rest became part of the command. `'1'='1'` is always true, so every row matches. This is **SQL injection**. The same hole can read other people's data, change it or destroy it.

The fix is a **parameterised query**: you write a placeholder in the SQL and pass the value separately.

```text
db.execute("... WHERE c.email = ?", (email,))
```

The database receives the command and the value as two different things, so the value can never turn into SQL, whatever characters it holds. Python's `sqlite3` manual [says to always use placeholders](https://docs.python.org/3/library/sqlite3.html), and OWASP names parameterised queries as the [primary defence](https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html). Removing quote marks yourself is not a substitute.

Placeholders stand for **values** only. A table name, a column name or `ASC`/`DESC` cannot be a parameter. When those come from a user, choose them from a fixed list in your code.

## Build it

Python comes with SQLite, a relational database that runs inside your program, so there is nothing to install. It is used here because it is easy. Most servers use a database that runs as its own process and is reached over the network.

Make a folder. Save this as `shop.py`. It creates the schema, adds a few rows and defines `show`, which prints a result:

```python
import sqlite3

db = sqlite3.connect(":memory:")            # a fresh database each run
db.execute("PRAGMA foreign_keys = ON")      # SQLite has this off

db.executescript("""
CREATE TABLE customer (
  id      INTEGER PRIMARY KEY,
  email   TEXT NOT NULL UNIQUE,
  name    TEXT NOT NULL,
  city    TEXT                       -- may be NULL: not known
);
CREATE TABLE product (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents > 0)
);
CREATE TABLE orders (
  id          INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customer(id),
  created_at  TEXT NOT NULL
);
CREATE TABLE order_line (
  order_id         INTEGER NOT NULL REFERENCES orders(id),
  product_id       INTEGER NOT NULL REFERENCES product(id),
  quantity         INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents INTEGER NOT NULL,
  PRIMARY KEY (order_id, product_id)
);

INSERT INTO customer VALUES
  (1, 'amina@example.com', 'Amina', 'Adama'),
  (2, 'ben@example.com',   'Ben',   'Leeds'),
  (3, 'chen@example.com',  'Chen',  NULL);
INSERT INTO product VALUES
  (1, 'Tea', 450), (2, 'Mug', 900), (3, 'Kettle', 3200),
  (4, 'Honey', 600);
INSERT INTO orders VALUES
  (1, 1, '2026-03-01 09:00'), (2, 2, '2026-03-01 10:30'),
  (3, 1, '2026-03-02 08:15'), (4, 1, '2026-03-02 08:15'),
  (5, 2, '2026-03-03 17:40');
INSERT INTO order_line VALUES
  (1, 1, 2, 450), (1, 2, 1, 900), (2, 3, 1, 3000),
  (3, 1, 1, 450), (4, 2, 2, 900), (5, 1, 3, 450),
  (5, 3, 1, 3200);
""")

def show(sql, params=()):
    """Run one statement and print the rows as a small table."""
    cursor = db.execute(sql, params)
    names = [column[0] for column in cursor.description]
    rows = [["NULL" if v is None else str(v) for v in row]
            for row in cursor]
    widths = [max(len(x) for x in column)
              for column in zip(names, *rows)]
    for row in [names] + rows:
        cells = (v.ljust(w) for v, w in zip(row, widths))
        print("  ".join(cells).rstrip())
    plural = "row" if len(rows) == 1 else "rows"
    print(f"({len(rows)} {plural})\n")
```

`PRAGMA foreign_keys = ON` matters: SQLite [leaves foreign key checks off](https://www.sqlite.org/foreignkeys.html) unless each connection turns them on. Times are stored as text in a form that sorts correctly, because SQLite [has no date type](https://www.sqlite.org/quirks.html).

### Filtering and joining

Save as `queries.py` in the same folder:

```python
from shop import show

show("SELECT name, price_cents FROM product "
     "WHERE price_cents < 1000 ORDER BY price_cents DESC")

show("SELECT name, city FROM customer WHERE city <> 'Leeds'")
show("SELECT name, city FROM customer "
     "WHERE city <> 'Leeds' OR city IS NULL")

show("""
SELECT o.id AS order_id, c.name, p.name AS product,
       l.quantity, l.unit_price_cents AS each
FROM orders AS o
JOIN customer   AS c ON c.id = o.customer_id
JOIN order_line AS l ON l.order_id = o.id
JOIN product    AS p ON p.id = l.product_id
WHERE o.id IN (1, 2)
ORDER BY o.id, p.id
""")
```

Run `python queries.py` (or `python3`):

```text
name   price_cents
Mug    900
Honey  600
Tea    450
(3 rows)

name   city
Amina  Adama
(1 row)

name   city
Amina  Adama
Chen   NULL
(2 rows)

order_id  name   product  quantity  each
1         Amina  Tea      2         450
1         Amina  Mug      1         900
2         Ben    Kettle   1         3000
(3 rows)
```

Chen is missing from the second result: an unknown city is not "different from Leeds". The last query rebuilds the rows of the old spreadsheet from four tables, and it is where you see that Ben paid 3000 for a kettle.

### Grouping

Save as `totals.py`:

```python
from shop import show

print("Inner join: only customers who have ordered")
show("""
SELECT c.name, COUNT(o.id) AS orders
FROM customer AS c
JOIN orders AS o ON o.customer_id = c.id
GROUP BY c.id, c.name
ORDER BY c.id
""")

print("Left outer join: every customer")
show("""
SELECT c.name, COUNT(o.id) AS orders, MAX(o.created_at) AS latest
FROM customer AS c
LEFT JOIN orders AS o ON o.customer_id = c.id
GROUP BY c.id, c.name
ORDER BY c.id
""")

print("Money per customer, big spenders only")
show("""
SELECT c.name, SUM(l.quantity * l.unit_price_cents) AS spent
FROM customer AS c
JOIN orders     AS o ON o.customer_id = c.id
JOIN order_line AS l ON l.order_id = o.id
GROUP BY c.id, c.name
HAVING SUM(l.quantity * l.unit_price_cents) > 3000
ORDER BY spent DESC
""")

print("The double counting trap")
show("""
SELECT c.name, COUNT(o.id) AS wrong,
       COUNT(DISTINCT o.id) AS orders
FROM customer AS c
JOIN orders     AS o ON o.customer_id = c.id
JOIN order_line AS l ON l.order_id = o.id
GROUP BY c.id, c.name
ORDER BY c.id
""")
```

```text
Inner join: only customers who have ordered
name   orders
Amina  3
Ben    2
(2 rows)

Left outer join: every customer
name   orders  latest
Amina  3       2026-03-02 08:15
Ben    2       2026-03-03 17:40
Chen   0       NULL
(3 rows)

Money per customer, big spenders only
name   spent
Ben    7550
Amina  4050
(2 rows)

The double counting trap
name   wrong  orders
Amina  4      3
Ben    3      2
(2 rows)
```

Chen appears only with the left join, with 0 orders, because `COUNT(o.id)` skips the `NULL`. `COUNT(*)` would have said 1, since the join did produce one row for Chen. And Amina's 4 "orders" are really 4 lines.

### Paging

Save as `paging.py`. Orders 3 and 4 were created in the same minute:

```python
from shop import show

PAGE = 2

first = """
SELECT id, created_at FROM orders
ORDER BY created_at DESC, id DESC LIMIT ?
"""
after = """
SELECT id, created_at FROM orders
WHERE (created_at, id) < (?, ?)
ORDER BY created_at DESC, id DESC LIMIT ?
"""

print("Page 1")
show(first, (PAGE,))
print("Page 2: rows older than order 4")
show(after, ("2026-03-02 08:15", 4, PAGE))

print("Wrong: the time alone loses order 3")
show("SELECT id, created_at FROM orders WHERE created_at < ? "
     "ORDER BY created_at DESC, id DESC LIMIT ?",
     ("2026-03-02 08:15", PAGE))
```

```text
Page 1
id  created_at
5   2026-03-03 17:40
4   2026-03-02 08:15
(2 rows)

Page 2: rows older than order 4
id  created_at
3   2026-03-02 08:15
2   2026-03-01 10:30
(2 rows)

Wrong: the time alone loses order 3
id  created_at
2   2026-03-01 10:30
1   2026-03-01 09:00
(2 rows)
```

The last query silently skips order 3. No error, no warning: one order is simply never shown.

### Injection and constraints

Save as `inject.py`:

```python
import sqlite3
from shop import db, show

def orders_unsafe(email):
    sql = ("SELECT o.id, c.email FROM orders AS o "
           "JOIN customer AS c ON c.id = o.customer_id "
           f"WHERE c.email = '{email}' ORDER BY o.id")
    print("SQL ends: ..." + sql[sql.index("WHERE"):])
    show(sql)

def orders_safe(email):
    show("SELECT o.id, c.email FROM orders AS o "
         "JOIN customer AS c ON c.id = o.customer_id "
         "WHERE c.email = ? ORDER BY o.id", (email,))

attack = "nobody' OR '1'='1"
orders_unsafe("ben@example.com")
orders_unsafe(attack)
print("Same text, sent as a parameter")
orders_safe(attack)

print("Constraints refuse bad data")
bad = [
    "INSERT INTO orders VALUES (6, 99, '2026-03-04 12:00')",
    "INSERT INTO customer VALUES (4, 'ben@example.com', 'B', NULL)",
    "INSERT INTO order_line VALUES (1, 4, 0, 600)",
    "DELETE FROM customer WHERE id = 1",
]
for statement in bad:
    try:
        db.execute(statement)
    except sqlite3.IntegrityError as error:
        print(f"{statement[:30]:<32}{error}")
```

```text
SQL ends: ...WHERE c.email = 'ben@example.com' ORDER BY o.id
id  email
2   ben@example.com
5   ben@example.com
(2 rows)

SQL ends: ...WHERE c.email = 'nobody' OR '1'='1' ORDER BY o.id
id  email
1   amina@example.com
2   ben@example.com
3   amina@example.com
4   amina@example.com
5   ben@example.com
(5 rows)

Same text, sent as a parameter
id  email
(0 rows)

Constraints refuse bad data
INSERT INTO orders VALUES (6,   FOREIGN KEY constraint failed
INSERT INTO customer VALUES (4  UNIQUE constraint failed: customer.email
INSERT INTO order_line VALUES   CHECK constraint failed: quantity > 0
DELETE FROM customer WHERE id   FOREIGN KEY constraint failed
```

A user who should have seen nothing saw everyone's orders. With a parameter, the same text is just an odd email address that nobody has.

### The same in PostgreSQL

SQLite is forgiving in ways that other databases are not. It will [store text in an integer column](https://www.sqlite.org/stricttables.html) unless the table is declared `STRICT`. To try a server database, with [Docker](https://docs.docker.com/reference/cli/docker/container/run/) installed, start PostgreSQL 18 and open its command line (give it a few seconds to start):

```bash
docker run --name shopdb -e POSTGRES_PASSWORD=learn -d postgres:18
docker exec -it shopdb psql -U postgres
```

Paste this. The types differ a little: the database numbers the rows itself, and there is a real type for a moment in time.

```text
CREATE TABLE customer (
  id    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email text NOT NULL UNIQUE,
  name  text NOT NULL,
  city  text
);
CREATE TABLE orders (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id bigint NOT NULL REFERENCES customer (id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO customer (email, name)
  VALUES ('amina@example.com', 'Amina');
INSERT INTO orders (customer_id) VALUES (1);
INSERT INTO orders (customer_id) VALUES (99);
```

The last line fails (the message is wrapped here):

```text
ERROR:  insert or update on table "orders" violates foreign key
        constraint "orders_customer_id_fkey"
DETAIL:  Key (customer_id)=(99) is not present in table "customer".
```

When you have finished, `docker rm -f shopdb` removes the container and its data.

## Worked example: should the total be stored?

A shop has 2 million orders after two years, with 2.5 lines each on average, so 5 million lines. The "my orders" page shows 20 orders with the total of each. A colleague proposes a `total_cents` column on `orders`. All numbers here are examples.

**The read without it.** A page needs the lines of 20 orders: 20 × 2.5 = 50 rows. With an index that finds lines by order, that is 50 small rows. At 100 page views per second, 5,000 rows a second, which a modest database handles comfortably.

**The read with it.** 20 rows. Better, but by a factor of 2.5 on a query that was already cheap.

**The cost.** Every code path that adds, removes or changes a line must update the total in the same transaction: checkout, refunds, the support tool, the import script. One forgotten path, and a customer sees a total that does not match the lines.

**Decision: do not store it.** Add the index.

**Change one fact.** Each product page now shows "units sold", and a popular product has 200,000 lines. Summing them means reading 200,000 rows per view. At 500 views per second that is 100 million rows a second for one number. Here a stored counter is justified: a view reads one row, and each sale adds one update. The new costs are that all sales of that product now update the same row one after another, and that the counter needs a way to be recomputed from the lines when it is wrong.

Now the other direction. Suppose the customer's name and email were copied into all 5 million lines, at about 60 bytes per copy: 300 MB of repetition, ignoring overheads. A business customer with 40,000 lines who changes email means 40,000 rows to rewrite, where the normalised design rewrites one.

Count rows read and written, for each design, at real rates.

## Trade-offs

| Choice | Gains | Costs |
|---|---|---|
| Normalised schema | Each fact once; easy to change and to query in new ways | Joins at read time |
| Denormalised copy | A cheaper specific read | Extra writes; the copy can drift |
| Many constraints | Bad data is stopped for every writer | A little work per write; schema changes need care |
| Surrogate key | Never has to change | An extra column; says nothing by itself |
| Natural key | Meaningful, one lookup fewer | Changes spread to every reference |

Relational databases are a strong default: related data, rules that must hold, and questions you have not thought of yet. They are a poorer fit when one table must be spread over many machines, since joins and foreign keys across machines become costly, or when the data is large blobs such as video, which belong in file or object storage with only their address in a row. The other families of database are compared in [choosing the right database](https://sanoy24.github.io/system-design-academy-site/choosing-a-database/index.md).

## In real systems

**GitHub** describes [starting with a single MySQL database](https://github.blog/engineering/infrastructure/partitioning-githubs-relational-databases-scale/) for most of its data, and after more than ten years of growth, with replicas added along the way, still having one main cluster for users, repositories, issues and pull requests. It then spent effort splitting tables into groups on separate clusters, which required first removing queries that joined across the groups. A join is free to write while the tables share a database, and becomes work when they stop sharing one.

**PostgreSQL** enforces foreign keys but [does not automatically index the referencing column](https://www.postgresql.org/docs/current/ddl-constraints.html). Deleting a customer then has to search all of `orders` for references unless you add that index. [Database indexing](https://sanoy24.github.io/system-design-academy-site/indexing/index.md) returns to this.

## Common mistakes

**Lists in a column.** `tags = 'red,large,new'` cannot be constrained or joined, and searching it means examining text. Use a row per tag.

**Relying on the application alone.** Without `UNIQUE` and foreign keys, the data collects duplicates and orphans, rows that point at nothing.

**Forgetting `NULL` in conditions.** `<>` and `NOT IN` silently lose rows.

**Counting after a fan-out join.** Totals come out too high and look plausible.

**Using `SELECT *` in application code.** It fetches columns you do not need, and changes meaning when someone adds a column.

**Building SQL from strings.** One place is enough to lose the whole database.

**Treating the order of rows as fixed** without `ORDER BY`.

**Denormalising on a guess.** You pay the write cost at once, for a read problem that may not exist.

## Exercises

### 1. Model a library

A library lends copies of books to members. The library may own several copies of one book. A book can have several authors. Record who has which copy and when it is due. List the tables, keys and one constraint that protects a real rule.

<details><summary>Solution</summary>

- `book(id, title, isbn UNIQUE)`
- `author(id, name)`
- `book_author(book_id, author_id)`, primary key both: a junction table for many-to-many.
- `copy(id, book_id → book)`: a physical object, which is what gets lent.
- `member(id, name, email UNIQUE)`
- `loan(id, copy_id → copy, member_id → member, lent_at NOT NULL, due_at NOT NULL, returned_at)`, with `CHECK (due_at > lent_at)`.

`returned_at` is `NULL` while the copy is out, a fair use of `NULL`. The key rule, "a copy has at most one open loan", needs a unique index on `copy_id` restricted to rows where `returned_at IS NULL`, called a partial index, which [database indexing](https://sanoy24.github.io/system-design-academy-site/indexing/index.md) shows. Lending the *book* and not the *copy* is the usual modelling mistake.

</details>

### 2. Predict the NULLs

With the data in `shop.py`, what do these return? (a) `SELECT COUNT(*), COUNT(city) FROM customer`; (b) `SELECT name FROM customer WHERE city NOT IN ('Leeds', NULL)`.

<details><summary>Solution</summary>

(a) **3 and 2**: Chen's `NULL` city is not counted by `COUNT(city)`.

(b) **No rows at all**, not even Amina. `x NOT IN (a, b)` means `x <> a AND x <> b`. Any comparison with `NULL` is unknown, so the whole condition can never be true. This bites when the list comes from a subquery over a column that allows `NULL`.

</details>

### 3. ON or WHERE

You want each customer with the number of orders placed on or after 3 March 2026, including customers with none. Compare putting the date condition in `ON` with putting it in `WHERE`.

<details><summary>Solution</summary>

```python
from shop import show

show("""
SELECT c.name, COUNT(o.id) AS orders
FROM customer AS c
LEFT JOIN orders AS o
  ON o.customer_id = c.id AND o.created_at >= '2026-03-03'
GROUP BY c.id, c.name ORDER BY c.id
""")
```

This returns Amina 0, Ben 1, Chen 0. With `WHERE o.created_at >= '2026-03-03'` in place of the extra `ON` condition, only **Ben 1** is returned: the `NULL` rows made by the left join fail the test, and so do all of Amina's old orders.

</details>

### 4. Name the normal form

A table `enrolment(student_id, course_id, course_title, teacher, teacher_office, grade)` has key `(student_id, course_id)`. Each course has one teacher. Which forms does it break, and what are the fixed tables?

<details><summary>Solution</summary>

It is in 1NF. It breaks **2NF**: `course_title` and `teacher` depend on `course_id`, only part of the key. After moving them out it would still break **3NF**: `teacher_office` depends on the teacher, not directly on the course.

- `enrolment(student_id, course_id, grade)`
- `course(course_id, course_title, teacher_id)`
- `teacher(teacher_id, name, office)`

</details>

### 5. Sort safely

An endpoint takes `?sort=price` or `?sort=name` and `?dir=asc`. A colleague writes `f"... ORDER BY {sort} {direction}"`. Placeholders do not work for these. Write a safe version.

<details><summary>Solution</summary>

```python
SORTS = {"price": "price_cents", "name": "name"}
DIRECTIONS = {"asc": "ASC", "desc": "DESC"}

def product_query(sort, direction):
    column = SORTS[sort]              # KeyError for anything else
    order = DIRECTIONS[direction]
    return f"SELECT * FROM product ORDER BY {column} {order}, id"
```

Only text written by you reaches the SQL. The user's input is used as a lookup key and nothing more. Catch the `KeyError` and answer `400`. The `, id` makes the order total, so that paging is stable.

</details>

## Check your understanding

```quiz
? A table of orders stores the customer's city on every order. A customer moves, and a script updates only recent orders. What has happened?
+ An update anomaly: copies of one fact now disagree :: Yes. Storing the city once, with the customer, makes this impossible.
- A delete anomaly, because old information was removed :: Nothing was deleted. The problem is that two values now contradict each other.
- A foreign key violation that the database will report :: No foreign key is involved, and the database has no rule saying the copies must match.
- Nothing wrong, since old orders should show the old city :: A delivery address might be kept deliberately, but the city here is described as a fact about the customer.
@ normalisation

? `SELECT name FROM customer WHERE city <> 'Leeds'` leaves out a customer whose city is `NULL`. Why?
- `NULL` is stored as the text "Leeds" until a value arrives :: `NULL` is the absence of a value, and is never some default text.
- The `<>` operator only works on numbers, not on text :: It compares text normally, as the row for Adama shows.
+ Comparing `NULL` gives unknown, and `WHERE` keeps only true :: Right. Ask for `city IS NULL` as well if you want those rows.
- Rows with a `NULL` column are hidden from all queries :: They appear in queries that do not test that column.
@ NULL

? A report must list every product with its number of sales, including products never sold. Which join?
% Scenario
- An inner join from product to order_line :: It drops the products that have no lines, which are exactly the ones asked for.
+ A left join with product on the left :: Yes. Every product stays, and `COUNT` of a line column gives 0 for the unsold.
- A left join with order_line on the left :: That keeps every line, and a product with no lines still does not appear.
- No join, only `GROUP BY product_id` on order_line :: A product with no lines has no rows there to form a group.
! Which table must keep all of its rows?
@ joins

? `order_line` has its own `unit_price_cents` although `product` has a price. Is this a normalisation error?
% Design challenge
! If the product's price rises tomorrow, what should last month's invoice say?
= No. They are **different facts**. The product's price is today's list price and will change. The line's price is what was agreed at the time of the order and must not change with it. Removing the column would rewrite history on every price change. It would be duplication if the line were required always to equal the product's current price.
@ normalisation

? A dashboard joins orders to order_line and then sums `orders.shipping_cents`. The total is too high. Why?
% Debugging
- `SUM` treats `NULL` as a very large number :: `SUM` skips `NULL` entirely.
- The join removes orders without lines and adds them elsewhere :: An inner join does remove them, which would lower the total.
+ Each order appears once per line, so its shipping is added repeatedly :: Right. Sum at the order level first, or do not join the lines for this figure.
- The database rounds each value up before adding :: Integer addition is exact.
! How many rows does an order with three lines produce?
@ aggregation

? Why prefer a surrogate key such as a number over an email address as the primary key?
- Numbers are unique automatically, and emails cannot be made unique :: An email column can be declared `UNIQUE`. Uniqueness is not the difference.
+ An email can change, and every reference to it would have to change :: Yes. Keep the number as the key and add a unique rule on the email.
- Text columns cannot be used in joins or foreign keys :: They can. The concern is what happens when the value changes.
- A surrogate key removes the need for any other constraint :: The email still needs its own rule, or two customers could share it.
@ keys

? User input reaches a query. Which approach prevents SQL injection?
- Remove quote characters from the input before adding it to the SQL text :: Hand-made cleaning misses cases, and it corrupts real names such as O'Brien.
- Check the input length before adding it to the SQL text :: A short input can still change the meaning of a query.
- Run the query as a user who can only read tables :: That limits damage, and is worth doing, but the attacker still reads other people's rows.
+ Pass the value as a parameter :: Right. The value travels separately from the command, so it cannot become part of it.
@ SQL injection

? Orders are paged by `created_at` only, using `WHERE created_at < ?`. What can go wrong?
- The query fails when two rows share a time :: It runs without any error, which is what makes the fault hard to notice.
- Rows are returned twice when a new order arrives :: New orders are newer than the cursor, so they do not enter the older pages.
+ Rows sharing the last row's time are skipped :: Right. Add the id as a second sort column and compare the pair.
- The page size is ignored for equal times :: `LIMIT` still applies. The problem is which rows qualify.
@ paging
```

## Summary

- A relational database holds **tables** of **rows** and **columns**, described by a **schema** that it enforces.
- A **primary key** names a row; a **foreign key** points at one. A **surrogate key** plus a `UNIQUE` rule on the natural value is a sound default. **Constraints** protect the data from every writer.
- SQL describes a result: filter with `WHERE`, combine with **joins**, collapse with `GROUP BY` and filter groups with `HAVING`.
- `NULL` means unknown. Comparisons with it are never true.
- **Normalisation** stores each fact once: single values (1NF), dependence on the whole key (2NF), nothing through a non-key column (3NF).
- **Denormalise** deliberately, for a measured read, and own the cost of keeping copies right.
- Send values as **parameters**, never as part of the SQL text.

So far a table has been an idea: rows, with no order, that you can ask about. Underneath, they are bytes in files on a disk that is slow to reach and can lose power halfway through a write. How a database stores them so that finding one is fast and a crash loses nothing is the subject of [storage engines](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md).

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can turn a description of a business into tables, keys and constraints
I can write a query with a join, a filter, a grouping and an ordering
I can say when an inner join and a left outer join give different results
I can predict how NULL behaves in comparisons and in COUNT
I can spot update, insert and delete anomalies and normalise to 3NF
I can argue for or against storing a derived value, with row counts
I can explain why a parameter stops SQL injection and string building does not
I ran the programs and can explain each result
```
