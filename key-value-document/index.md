# NoSQL, Key-Value and Document Stores

> What NoSQL really means, when to embed or reference documents, how to design keys from a list of queries, and how to keep duplicated data correct.

Source: https://sanoy24.github.io/system-design-academy-site/key-value-document/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> You give up asking any question you like, and get data that spreads easily over many machines. So list your queries first.

A shop keeps its shopping carts in a relational database. Every page view reads the cart. Every click on "add" writes it. Each of these operations names one customer and nothing else: give me cart 7, save cart 7. No join, no report, no question about other carts.

The database can do this. It can also join ten tables, enforce foreign keys and run transactions across all of them, and the cart needs none of that. Meanwhile the carts have grown too large for one machine, and the team has to decide how to split them. Would a store that can only do "get by name" and "put by name" be a loss, or a relief?

That question is what this chapter is about. It looks at two kinds of store that give up some of what you learned in [relational databases](https://sanoy24.github.io/system-design-academy-site/relational-sql/index.md), and at what they ask of you in return.

## What you will learn

By the end of this chapter you should be able to:

- Say what **NoSQL** means, where the word came from, and which common claims about it are wrong.
- Use a key-value store: its operations, expiry and conditional writes, and name the questions it cannot answer.
- Model data as documents, and decide what to embed and what to reference.
- Design keys from a list of queries, and handle a query that arrives later.
- Keep duplicated data correct.
- Use PostgreSQL's `jsonb` type, and judge when it is enough.

You need [partitioning and sharding](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md) and [isolation and locking](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md).

## A cloakroom and a filing cabinet

A theatre cloakroom takes your coat and gives you ticket 214. Later you hand over 214 and get your coat. It is very fast, and it works the same whether there is one rail or twenty, because the number says where to go. Now ask the attendant for "all the blue coats". They would have to walk along every rail and look.

A doctor's office works differently. There is one folder for each patient, and the folder holds notes, test results and letters. Everything about one visit is in one place. A question about all patients, such as who takes a certain medicine, means opening every folder, unless someone keeps a separate list.

The cloakroom is a **key-value store**. The folders are a **document store**. Both are quick when you know which coat or which folder you want.

The comparison is weak in one way: there is one of each coat, but a database may keep the same fact in several places.

## What NoSQL means

**NoSQL** is a loose name for databases that do not use the relational model as their main way of working. It does not describe one design. It is closer to the word "non-fiction": it says what something is not.

The word has an odd history. In the late 1990s it was the name of a relational database that did not use SQL. In June 2009 it was used as the title of a meetup in San Francisco about newer distributed, non-relational databases, and from there it spread. ([Martin Fowler's account](https://martinfowler.com/bliki/NosqlDefinition.html)) Many people now read it as "not only SQL", and several of these databases have query languages that look much like SQL.

The newer databases grew from real problems at large companies. Amazon's [Dynamo paper](https://www.allthingsdistributed.com/2007/10/amazons_dynamo.html) of 2007 observed that many of its services only ever looked data up by its primary key, and that a relational database was a poor fit for them. Those services also had to keep accepting writes during failures: an "add to cart" should never be refused. Dynamo offered two operations, get and put, and was built to spread them across many machines.

### Claims to be careful with

- **"SQL does not scale."** Relational databases scale reads with [replicas](https://sanoy24.github.io/system-design-academy-site/replication/index.md) and data with [partitioning](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md), and large systems run on them. There are also [distributed SQL databases](https://sanoy24.github.io/system-design-academy-site/distributed-sql/index.md). What is true: a join or a transaction that touches many machines is expensive in *any* database.
- **"NoSQL has no schema."** The data still has a shape. The question is only who checks it.
- **"NoSQL has no transactions."** Many offer them, with limits you must read.
- **"NoSQL is faster."** A lookup by key is fast in a relational database too.

The real trade is narrower. Many of these stores make you say, in advance, which data belongs together. In return, each common operation can be answered by one machine, so adding machines adds capacity. What you give up is the freedom to ask any question later at a reasonable price.

### The families

This chapter covers two families: **key-value** and **document** stores. The next one covers wide-column, graph and time-series databases.

## Key-value stores

### The model

A **key-value store** holds pairs: a **key**, which is a unique name, and a **value**, which the store mostly treats as a block of bytes. There are three basic operations:

```text
put(key, value)     store or replace
get(key)            fetch, or "not there"
delete(key)         remove
```

Because every operation names its key, the store can be split easily. Hash the key, and the hash says which machine holds it. That is [consistent hashing](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md) or a similar scheme. The key by which data is split is called the **partition key** in these systems. It is the same thing as the [shard key](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md) under another name.

Keys are usually built to be readable and to avoid collisions: `session:9f2c`, `user:7:cart`, `price:sku-88`. The colons mean nothing to the store. They are a naming habit.

### What it cannot ask

A plain key-value store cannot answer "which sessions belong to user 7?" or "which carts contain a kettle?". It does not look inside values. To answer, you would read every key. A hashed store also cannot efficiently give you "all keys from `a` to `c`", because hashing scatters neighbours.

If you need one of these answers, you have three choices: keep another key that holds the answer (such as `user:7:sessions`), use a store that can index values, or use a different database. Some key-value products do add indexes and lists. Then they are more than plain key-value stores, and you should learn their rules.

### Expiry

Much key-value data should not live for ever. A **time to live** (TTL) tells the store to delete a key after a given time. Sessions, one-time codes and cached results are the usual cases.

In [Redis](https://sanoy24.github.io/system-design-academy-site/redis/index.md), an in-memory data store, expired keys are removed in [two ways](https://redis.io/docs/latest/commands/expire/): when someone tries to read one, and by a background task that samples keys with a TTL. So an expired key is never returned, but its memory may be freed a little later. Other stores make different promises. Amazon DynamoDB, a managed key-value and document database, deletes expired items [typically within a few days](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html), so a program that needs exact expiry must check the time itself. Read this part of the manual before you rely on it for security.

One trap in Redis: a plain `SET` on a key [removes its TTL](https://redis.io/docs/latest/commands/set/). Code that updates a session this way makes it live for ever.

### Conditional writes

You met the [lost update](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md): two programs read 5, both subtract one, both write 4. A key-value store has the same danger, and no `SELECT ... FOR UPDATE`. Its tool is the **conditional write**: "store this only if a condition holds". The store checks and writes as one step.

- **Only if the key is absent.** Good for creating a thing once: a username, an [idempotency key](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#idempotency-keys), a simple lock.
- **Only if the value is still what I read.** This is **compare-and-set**, and it is [optimistic concurrency](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md). If it fails, read again and retry.
- **Let the store do the arithmetic.** An **atomic increment** adds to a number inside the store, so no update can be lost.

DynamoDB calls these [condition expressions](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Expressions.ConditionExpressions.html). Redis has `NX` (only if absent), `INCR`, and since version 8.4 [`IFEQ`](https://redis.io/docs/latest/commands/set/) (only if equal).

A simple lock built from `NX` and a TTL has sharp edges: the holder can be slow, lose the lock when it expires, and carry on. [Distributed coordination and locks](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md) treats this properly.

### See it in Redis

With Docker installed, start a Redis server and open its command line:

```bash
docker run -d --name kv-redis redis:alpine
docker exec -it kv-redis redis-cli
```

This session was run on Redis 8.10. A session that expires, then a lock that only one worker can take:

```text
> SET session:9f2c '{"user":7,"cart":2}' EX 1800
OK
> GET session:9f2c
"{\"user\":7,\"cart\":2}"
> TTL session:9f2c
(integer) 1800
> SET lock:report:42 worker-a NX EX 30
OK
> SET lock:report:42 worker-b NX EX 30
(nil)
> GET lock:report:42
"worker-a"
> INCR hits:2026-12-25
(integer) 1
> INCR hits:2026-12-25
(integer) 2
```

`EX 1800` sets a TTL of 1,800 seconds. The second worker gets `(nil)`, meaning nothing was written. Now compare-and-set on a price:

```text
> SET price:sku-88 100
OK
> SET price:sku-88 90 IFEQ 100
OK
> SET price:sku-88 80 IFEQ 100
(nil)
> GET price:sku-88
"90"
```

The third command expected the old price of 100 and found 90, so it changed nothing. Before version 8.4 the usual way was `WATCH`, which makes a following transaction fail if the key changed. Here a second client changes the stock in the middle:

```text
client A> SET stock:sku-88 4
OK
client A> WATCH stock:sku-88
OK
client A> GET stock:sku-88
"4"
client B> SET stock:sku-88 0
OK
client A> MULTI
OK
client A> SET stock:sku-88 3
QUEUED
client A> EXEC
(nil)
client A> GET stock:sku-88
"0"
```

`EXEC` returns `(nil)`: the transaction was thrown away. Client A must read again, and will find that nothing is left to sell. Without `WATCH`, it would have written 3 over the 0.

Remove the server when you have finished: `docker rm -f kv-redis`.

Redis keeps data in memory, and what survives a restart depends on how it is configured. Do not treat it as your only copy of anything until you have read [the Redis chapter](https://sanoy24.github.io/system-design-academy-site/redis/index.md).

## Document stores

### The model

A **document** is a structured value with named fields, which can contain lists and other documents. It is usually written as JSON. A **document store** keeps documents in **collections**, finds them by an identifier, and, unlike a plain key-value store, can query and index the fields inside them.

```json
{
  "_id": "order-7-3",
  "customer": {"id": 7, "name": "Amina"},
  "placed": "2026-12-03",
  "lines": [
    {"product": "sku-1", "name": "Kettle", "price": 30, "qty": 1},
    {"product": "sku-2", "name": "Notebook", "price": 4, "qty": 3}
  ]
}
```

In a relational design this is at least three tables and a join. Here it is one read. It also maps easily to the objects in a program.

### Embed or reference

The main design decision is what goes inside a document. To **embed** is to store related data within it, as `lines` is above. To **reference** is to store only an identifier and fetch the other document separately, or join it in the database if the database can.

| Embed when | Reference when |
|---|---|
| The parts are read together | The parts are read on their own |
| The part belongs to one parent | Many documents share it |
| The list is small and bounded | The list can grow without limit |
| You want one atomic write | It changes often and is copied widely |

Order lines pass every test on the left. A product's reviews do not: there may be 20,000 of them, and a page shows ten.

### Growth and size limits

Documents have a maximum size. In MongoDB, a widely used document database, it is [16 mebibytes](https://www.mongodb.com/docs/manual/reference/limits/), about 16.8 million bytes. In DynamoDB an item is at most [400 KB](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Constraints.html), names included.

The limit is rarely the first problem. A document that grows for ever, such as a chat room holding all its messages, gets slower long before it is refused: each read returns more, the cache holds less, and a change may mean rewriting and replicating a large value. When a list has no natural bound, give each entry its own document, or group entries into **buckets**, for example one document per room per day.

### Indexes

Without an index, finding documents by a field means reading them all, exactly as in a [relational table](https://sanoy24.github.io/system-design-academy-site/indexing/index.md). Document stores build B-tree style indexes on fields, including fields nested inside others and the elements of a list. The costs are the same ones you know: each index takes space and slows every write.

In a sharded document store there is a further cost. A query that does not include the shard key is sent to every shard: [scatter-gather](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md).

### Schema on read, and what it costs

A relational database checks **schema on write**: a row that does not fit is refused. Many document stores by default check nothing, and the code that reads a document must cope with whatever shape it finds. That is **schema on read**.

It is useful when shapes really differ, such as kettles and notebooks with different attributes, or when you add a field without changing millions of old records. The price arrives later:

- Every reader must handle every shape ever written, including mistakes.
- A price stored as the text `"12"` is not found by a query for prices below 20.
- A field renamed in the application leaves old documents with the old name.

You can have both. MongoDB can attach a [validator](https://www.mongodb.com/docs/manual/core/schema-validation/) to a collection, and you should use one for the fields your code depends on. A `schemaVersion` field in each document lets readers tell old shapes from new.

### Atomicity

In MongoDB a write to [one document is atomic](https://www.mongodb.com/docs/manual/core/transactions/): it happens completely or not at all, even if it changes several fields and list entries. That is a strong reason to embed. An order and its lines can never be half saved.

Across several documents you need a **multi-document transaction**. MongoDB has them, on replica sets since version 4.0 and across shards since 4.2. Its documentation says that in most cases they cost more than single-document writes and should not replace good data modelling. A transaction also has a [default time limit of 60 seconds](https://www.mongodb.com/docs/manual/reference/limits/). Other document stores have their own rules: DynamoDB transactions, for instance, are limited to [100 items](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Constraints.html).

### See it in MongoDB

Start a one-node replica set, which transactions require:

```bash
docker run -d --name kv-mongo mongo:7 --replSet rs0
docker exec kv-mongo mongosh --quiet --eval "rs.initiate()"
docker exec -it kv-mongo mongosh shop
```

Wait a few seconds after the first command. Then insert three products. The third was written by a careless program:

```javascript
db.products.insertMany([
 {_id:'sku-1', name:'Kettle', price:30,
  specs:{litres:1.7, watts:2200}, tags:['kitchen']},
 {_id:'sku-2', name:'Notebook', price:4,
  specs:{pages:96}, tags:['office','paper']},
 {_id:'sku-3', name:'Old lamp', price:'12', tags:'home'}
])
db.products.find({price:{$lt:20}}, {name:1, price:1})
```

```text
[
  {
    _id: 'sku-2',
    name: 'Notebook',
    price: 4
  }
]
```

The lamp costs `'12'`, which is text, so it is silently missing. No error appeared at any point. That is schema on read.

Next, look for powerful appliances, before and after indexing a nested field. `explain` reports the work done:

```javascript
db.products.find({'specs.watts':{$gt:1000}})
  .explain('executionStats').executionStats
db.products.createIndex({'specs.watts':1})
db.products.find({'specs.watts':{$gt:1000}})
  .explain('executionStats').executionStats
```

The full output is long. These are the three numbers that matter:

| | Returned | Index keys read | Documents read |
|---|---|---|---|
| Before the index | 1 | 0 | 3 |
| After the index | 1 | 1 | 1 |

Now a conditional write. The filter is the condition, and check and change happen as one step on one document:

```javascript
db.products.updateOne({_id:'sku-1'}, {$set:{stock:1}})
db.products.updateOne({_id:'sku-1', stock:{$gte:1}},
                      {$inc:{stock:-1}})
db.products.updateOne({_id:'sku-1', stock:{$gte:1}},
                      {$inc:{stock:-1}})
```

The first decrement reports `matchedCount: 1, modifiedCount: 1`. The second reports `matchedCount: 0, modifiedCount: 0`: the stock was already zero, so nobody bought a kettle that does not exist.

Finally, a transfer between two accounts, with a validator that forbids negative balances. Account `a` has 50, account `b` has 0, and we try to move 80:

```javascript
db.createCollection('accounts', {validator:{$jsonSchema:{
  required:['balance'],
  properties:{balance:{bsonType:'int', minimum:0}}}}})
db.accounts.insertMany([{_id:'a', balance:NumberInt(50)},
                        {_id:'b', balance:NumberInt(0)}])
const s = db.getMongo().startSession()
const acc = s.getDatabase('shop').accounts
s.startTransaction()
try {
  acc.updateOne({_id:'b'}, {$inc:{balance:NumberInt(80)}})
  acc.updateOne({_id:'a'}, {$inc:{balance:NumberInt(-80)}})
  s.commitTransaction()
} catch (e) { print(e.message); s.abortTransaction() }
db.accounts.find()
```

Paste it into the shell one statement at a time, or save it to a file and run it with `mongosh shop --file`. The last two outputs, with the list written on one line, are:

```text
Document failed validation
[ { _id: 'a', balance: 50 }, { _id: 'b', balance: 0 } ]
```

The credit to `b` had already been made inside the transaction. The debit failed, the transaction was aborted, and both balances are as before. Remove the server with `docker rm -f kv-mongo`.

## Model by access pattern

With tables, you first describe the things and their relations, then write whatever queries you like. In a partitioned key-value or document store, work the other way round:

1. **List the queries**, with how often each runs and how fast it must be.
2. **Choose a partition key** so that each frequent query goes to one partition, and the load spreads.
3. **Choose a sort key**, the order of items inside a partition, so that the items a query wants are next to each other.
4. **Decide what to copy**, when two queries need the same fact arranged two ways.
5. **Check the limits**: the biggest partition, the busiest key, the largest item.

A **sort key** is the second part of an item's key. All items with the same partition key live together, ordered by it. DynamoDB uses these two names, and the next chapter meets the same idea as the clustering key.

### A worked example

A shop needs these queries:

| Query | How often |
|---|---|
| Q1: a customer's profile | Every page |
| Q2: the customer's last 5 orders | Often |
| Q3: the lines of one order | Often |

Choose the keys:

| Item | Partition key | Sort key |
|---|---|---|
| Profile | `CUSTOMER#7` | `PROFILE` |
| Order | `CUSTOMER#7` | `ORDER#2026-12-03#7-3` |
| Order line | `ORDER#7-3` | `LINE#1` |

Read the sort key of an order from left to right. `ORDER#` separates orders from the profile. The date comes next, so orders are stored oldest to newest, and "the last 5" means reading five items from the end. The order number at the end makes the key unique if two orders share a date. Dates are written year first so that alphabetical order is time order.

One table holds three kinds of item. This is called **single-table design**. Its purpose is that one request can fetch a customer's profile and recent orders together. Its cost is that the table is hard to read by eye and hard to query in unplanned ways. Separate collections or tables with the same partition keys are a fine choice too.

### Build it

This program imitates a partitioned store in memory: four partitions, and in each, items kept in sort key order. It counts every item it looks at. Save it as `keys.py`:

```python
import bisect
import zlib

PARTITIONS = 4


class Table:
    """Items found by a partition key, kept in sort key order."""

    def __init__(self):
        self.parts = [{} for _ in range(PARTITIONS)]
        self.read = 0                       # items looked at

    def _partition(self, pk):
        return self.parts[zlib.crc32(pk.encode()) % PARTITIONS]

    def put(self, pk, sk, **data):
        keys, items = self._partition(pk).setdefault(pk, ([], {}))
        if sk not in items:
            bisect.insort(keys, sk)
        items[sk] = data

    def query(self, pk, prefix="", newest_first=False, limit=None):
        keys, items = self._partition(pk).get(pk, ([], {}))
        first = bisect.bisect_left(keys, prefix)
        last = bisect.bisect_left(keys, prefix + "\uffff")
        chosen = keys[first:last]
        if newest_first:
            chosen = chosen[::-1]
        chosen = chosen[:limit]
        self.read += len(chosen)
        return [(sk, items[sk]) for sk in chosen]

    def scan(self, wanted):
        found = []
        for part in self.parts:
            for pk, (keys, items) in part.items():
                for sk in keys:
                    self.read += 1
                    if wanted(sk, items[sk]):
                        found.append((pk, sk))
        return found


table = Table()
for c in range(1, 1001):                    # 1,000 customers
    customer = f"CUSTOMER#{c}"
    table.put(customer, "PROFILE", name=f"Customer {c}")
    for n in range(1, 21):                  # 20 orders each
        order = f"ORDER#2026-{n % 12 + 1:02d}-{n:02d}#{c}-{n}"
        table.put(customer, order, total=10 + n)
        for line in (1, 2, 3):              # 3 lines per order
            table.put(f"ORDER#{c}-{n}", f"LINE#{line}",
                      product=f"P{(c * n + line) % 500}", qty=1)


def show(label, result):
    print(f"{label:<28}{len(result):>6} returned "
          f"{table.read:>7} read")
    table.read = 0


show("Q1 profile of customer 7",
     table.query("CUSTOMER#7", "PROFILE"))
show("Q2 last 5 orders of 7",
     table.query("CUSTOMER#7", "ORDER#", newest_first=True, limit=5))
show("Q3 lines of order 7-3", table.query("ORDER#7-3", "LINE#"))

new = lambda sk, data: data.get("product") == "P42"
show("Q4 orders with P42: scan", table.scan(new))

# A second set of keys, arranged for the new question.
for part in table.parts:
    for pk, (keys, items) in list(part.items()):
        if pk.startswith("ORDER#"):
            for sk in keys:
                table.put("PRODUCT#" + items[sk]["product"], pk)
show("Q4 orders with P42: by key", table.query("PRODUCT#P42", "ORDER#"))
```

```text
Q1 profile of customer 7         1 returned       1 read
Q2 last 5 orders of 7            5 returned       5 read
Q3 lines of order 7-3            3 returned       3 read
Q4 orders with P42: scan       176 returned   81000 read
Q4 orders with P42: by key     176 returned     176 read
```

For the planned queries, work equals the size of the answer. That stays true with a thousand times more customers, because each query goes straight to one partition and one place in it. (`bisect` finds that place by repeated halving, much as a [B-tree](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md) does.)

### When a new query arrives

Q4, "which orders contain product P42?", was not on the list. The data is all there, but it is arranged by customer and by order. The scan read every item, 81,000 of them, to find 176. At a thousand times the size that is 81 million reads for one question.

The fix in the program is a second arrangement of the same facts, keyed by product. In real systems you have these options:

- **A secondary index kept by the database.** DynamoDB's [global secondary index](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/GSI.html) is a copy of chosen attributes under another key, maintained for you. It is updated asynchronously, so a query on it can be briefly out of date, and each update costs write capacity.
- **A second set of items written by your program.** You control it, and you must keep it right.
- **Copy the data elsewhere** for questions that are rare or analytical: a relational database or a warehouse. Often the best answer for reports.

Note the hidden work: the new arrangement starts empty. Existing data must be copied into it, a **backfill**, while new orders keep arriving. The usual order is to start writing both first, then copy the old data, then switch reads over. In a relational database the same change is one `CREATE INDEX`.

## Numbers for the worked example

Take example figures for the shop when it is large: 2 million customers, 20 orders each, 3 lines per order. Assume 500 bytes per profile, 300 per order and 150 per line.

| Items | Count | Size |
|---|---|---|
| Profiles | 2 million | 1 GB |
| Orders | 40 million | 12 GB |
| Lines | 120 million | 18 GB |

That is 31 GB of data, before indexes and replicas. It fits easily on one machine, which is a finding worth saying out loud: size alone does not yet call for a partitioned store.

**The biggest partition.** A normal customer's partition is 20 × 300 = 6,000 bytes of orders. A reseller with 500,000 orders would have 150 MB under one partition key, and all their traffic on one machine. That is a [hot shard](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md) waiting to happen. The cure is to add the year or month to the partition key, `CUSTOMER#7#2026`, at the price that "all orders ever" now needs several queries.

**The write cost.** One order is 1 order item plus 3 lines: 4 writes. With the product arrangement it is 7. At an example peak of 200 orders a second that is 800 writes a second becoming 1,400. Every new way of reading is paid for on every write.

## Duplication, and keeping copies right

Arranging data by query means storing some facts more than once. Before you copy a field, ask which kind of copy it is.

A **snapshot** records what was true at a moment. The price on an order line is what the customer paid. It must *not* change when the product's price changes, so it is not really a duplicate.

A **current copy** should follow its source. The customer's name shown on each order is one. If Amina changes her name, 1 profile and perhaps 40 orders need updating. You then need:

1. **One source of truth.** Name the item that is right when copies disagree. Here it is the profile.
2. **A way to update the copies.** In one transaction if the number is small and the store allows it. Otherwise by a background job that can be run again safely: "set the name on this order to the name in profile version 8".
3. **A version**, so a late job cannot overwrite a newer name with an older one. Apply a change only if the stored version is lower.
4. **A check.** A job that compares copies with the source and reports differences. You will have bugs, and this is how you find them.

The gap between "the profile changed" and "every copy changed" is visible to users. Decide whether that is acceptable for each copy. A name that is stale for a minute is fine. A stale permission may not be.

Getting the change reliably from one place to another, when the program may crash between two writes, is a problem of its own. [Choosing the right database](https://sanoy24.github.io/system-design-academy-site/choosing-a-database/index.md) introduces it.

## The middle way: jsonb in PostgreSQL

You do not have to choose a whole database to get flexible documents. PostgreSQL has a [`jsonb` type](https://www.postgresql.org/docs/current/datatype-json.html), which stores JSON in a binary form and can index inside it. Keep the fields you depend on as real columns, with types and constraints, and put the varying ones in one `jsonb` column.

Start PostgreSQL, wait a few seconds, then open `psql`:

```bash
docker run -d --name kv-pg -e POSTGRES_PASSWORD=sda postgres:18
docker exec -it kv-pg psql -U postgres
```

```sql
CREATE TABLE product (
  sku   text PRIMARY KEY,
  price numeric NOT NULL CHECK (price >= 0),
  attrs jsonb NOT NULL DEFAULT '{}'
);
INSERT INTO product
SELECT 'sku-' || i, 1 + i % 500,
  jsonb_build_object(
    'colour', (ARRAY['red','blue','green','black'])[1 + i % 4],
    'model', 'm' || (i % 20000))
FROM generate_series(1, 200000) AS i;
ANALYZE product;

EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, BUFFERS OFF)
SELECT sku FROM product WHERE attrs @> '{"model": "m123"}';
CREATE INDEX product_attrs ON product USING gin (attrs);
EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, BUFFERS OFF)
SELECT sku FROM product WHERE attrs @> '{"model": "m123"}';
```

`@>` means "contains". A **GIN** index is an inverted index: it maps each key and value found inside the documents to the rows that have it. The two plans, on PostgreSQL 18.4, with planning lines left out. Times will differ on your machine:

```text
Seq Scan on product (actual rows=10.00 loops=1)
  Filter: (attrs @> '{"model": "m123"}'::jsonb)
  Rows Removed by Filter: 199990
Execution Time: 72.834 ms

Bitmap Heap Scan on product (actual rows=10.00 loops=1)
  Recheck Cond: (attrs @> '{"model": "m123"}'::jsonb)
  Heap Blocks: exact=10
  ->  Bitmap Index Scan on product_attrs (actual rows=10.00 loops=1)
        Index Cond: (attrs @> '{"model": "m123"}'::jsonb)
        Index Searches: 1
Execution Time: 0.448 ms
```

Columns and JSON fields mix in one query, and the constraint on the real column still holds:

```sql
SELECT sku, price, attrs ->> 'colour' AS colour FROM product
WHERE attrs @> '{"model": "m123"}' AND price < 200
ORDER BY sku LIMIT 3;
INSERT INTO product VALUES ('bad', -1, '{}');
```

```text
    sku     | price | colour
------------+-------+--------
 sku-100123 |   124 | black
 sku-120123 |   124 | black
 sku-123    |   124 | black
(3 rows)

ERROR:  new row for relation "product" violates check constraint
"product_price_check"
DETAIL:  Failing row contains (bad, -1, {}).
```

(The long error line is wrapped here.) Now one field inside a document is changed. `ctid` is the place of the row version in the table:

```sql
SELECT ctid, attrs FROM product WHERE sku = 'sku-1';
UPDATE product SET attrs = jsonb_set(attrs, '{stock}', '7')
WHERE sku = 'sku-1';
SELECT ctid, attrs FROM product WHERE sku = 'sku-1';
```

```text
 ctid  |               attrs
-------+-----------------------------------
 (0,1) | {"model": "m1", "colour": "blue"}

   ctid    |                     attrs
-----------+-----------------------------------------------
 (2213,33) | {"model": "m1", "stock": 7, "colour": "blue"}
```

The row moved, because PostgreSQL wrote a whole new [row version](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md). Changing one field rewrites the value, and any update locks the whole row, so the [documentation advises](https://www.postgresql.org/docs/current/datatype-json.html) keeping documents to a manageable size. A counter that changes often belongs in its own column.

Remove the server with `docker rm -f kv-pg`.

`jsonb` gives you documents, joins and transactions together. What it does not give you is automatic sharding. Choose it when the data fits one primary with [replicas](https://sanoy24.github.io/system-design-academy-site/replication/index.md), which covers a great many systems.

## Trade-offs

| Store | Strong at | Weak at |
|---|---|---|
| Key-value | Very simple, fast, easy to split | Any question not by key |
| Document | Whole objects, varying shapes | Data shared by many documents |
| Relational with `jsonb` | Unplanned queries, constraints, joins | Spreading writes over many machines |

A separate store also has costs that no table shows: another system to run, back up, secure, monitor and learn. And data that must agree across two systems needs code to keep it agreeing.

**You may not need any of this** if one relational database handles your load with room to spare.

## In real systems

**Amazon** built [Dynamo](https://www.allthingsdistributed.com/2007/10/amazons_dynamo.html) for services such as the shopping cart. Its get operation can return several conflicting versions of a value, which the application must merge. That is the price it chose for accepting writes during failures. How replicas come to disagree, and what reading from a **quorum** of them guarantees, is Part 5: [quorums](https://sanoy24.github.io/system-design-academy-site/quorums/index.md) and [CAP](https://sanoy24.github.io/system-design-academy-site/cap-pacelc/index.md).

**MongoDB** offers documents, secondary indexes and transactions, and [shards a collection](https://www.mongodb.com/docs/manual/sharding/) by a key you choose. A query without that key goes to every shard.

**Redis** is very often used beside a primary database, for sessions, counters and cached results, where losing a little data is bearable.

## Common mistakes

**Choosing the store before listing the queries.** You find out which question cannot be answered after the data is in it.

**Treating a document store like tables.** One collection per table and joins in application code gives you many round trips, the [N+1 problem](https://sanoy24.github.io/system-design-academy-site/query-optimization/index.md), and none of the benefits.

**Treating it like a dumping ground.** Embedding everything makes documents that grow without bound.

**Read, change, write without a condition.** The lost update is as real here as anywhere.

**A partition key with few values.** Keying orders by country puts most of the load in one place.

**Forgetting old shapes.** A schema on read is still a schema, spread across your code.

**Copies with no owner.** If nobody can say which value is right, you cannot repair a difference.

## Exercises

### 1. Pick the keys

A forum needs: (a) one thread's posts, oldest first, 20 per page; (b) a user's own posts, newest first. Give partition and sort keys.

<details><summary>Solution</summary>

For (a): partition key `THREAD#<id>`, sort key `POST#<time>#<post id>`. A page is "the next 20 items after the last sort key I saw", which is [keyset pagination](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md).

For (b): a second arrangement, partition key `USER#<id>`, sort key `POST#<time>#<post id>`, read newest first. Make it a secondary index, or write it as a second item. The post id keeps keys unique when two posts have the same time.

A very long thread is a large partition. You could add a bucket: `THREAD#<id>#<thousand>`.

</details>

### 2. Embed or reference

A blog post has a title, body, author, up to 10 tags, and comments. Decide for each.

<details><summary>Solution</summary>

Title, body and tags: **embed**. They are read with the post, belong to it, and are bounded. Author: **reference** by id, since many posts share an author and the profile changes. Copying the display name into the post is reasonable if you have a way to update it. Comments: **reference**, one document each with the post id, indexed by it, because their number has no bound. Keeping the newest three embedded as well is a common compromise, with the duplication rules that brings.

</details>

### 3. Seats

A venue has one item per seat. Two buyers want seat A12. Write the condition, and say what the loser sees.

<details><summary>Solution</summary>

Write "set owner to me **only if** the seat has no owner" as one conditional write on the seat's key. One buyer succeeds. The other gets a failed condition and is told the seat has gone. Reading first and then writing would let both pass the check. If a buyer takes several seats at once, you need a multi-item transaction or a plan for releasing the seats already taken.

</details>

### 4. Run the scan

In `keys.py`, change the number of customers to 10,000. Predict the five "read" numbers, then run it.

<details><summary>Solution</summary>

Q1, Q2 and Q3 stay 1, 5 and 3. The scan reads 10 times as much, 810,000. The keyed Q4 still reads exactly as many items as it returns, but it returns more, because there are ten times the orders: 1,760 in a run of this program. Keys remove wasted work, not the size of the answer. An answer that large needs pagination.

</details>

### 5. Rename safely

A user's name is copied into 40 orders. A background job updates them. The user renames twice within a second, and the two jobs run at the same time. What can go wrong, and how do you prevent it?

<details><summary>Solution</summary>

The job for the first rename may finish last and leave some orders with the old name, so the orders disagree with the profile and with each other. Store a version with the name, and make each order update conditional on the stored version being lower than the job's version. Then order of arrival does not matter. A periodic check against the profile catches anything missed, such as a job that died halfway.

</details>

## Check your understanding

```quiz
? A team says, "We must use NoSQL because SQL databases cannot scale." What is the best reply?
% Scenario
- Agreed, a relational database is limited to one machine :: Replicas and partitioning spread a relational database over several machines, and distributed SQL exists.
+ Ask which queries and what load they expect :: Right. Relational databases do scale. What costs much in any database is a join or transaction spread over many machines.
- NoSQL is always slower, so never use it :: Lookups by key in these stores are fast and spread well. The claim is wrong in the other direction.
- Use both from the start, relational for some of the data and NoSQL for the rest, to be safe :: A second database adds running costs and the work of keeping two copies agreeing.
! Is the limit they describe about the query language?
@ what NoSQL means

? In a hashed key-value store holding `session:<id>` keys, how do you best support "log out all sessions of user 7"?
- Ask the store for all values containing user 7 :: A plain key-value store does not search inside values.
- Read the keys in order starting from 7 :: The keys are named by session id, and hashing scatters them anyway.
+ Keep a list of session ids for each user :: Yes. You maintain the answer yourself, and must keep it in step, for example as sessions expire.
- Give every session a short TTL and wait :: Sessions would end eventually, but not when the user asks, and everyone else would be logged out often too.
@ key-value limits

? Code updates a Redis session with a plain `SET`. The session was created with `EX 1800`. What happens?
% Debugging
- The old expiry stays, so the session ends on time :: A plain SET discards the previous time to live.
- The command fails because the key has a TTL :: SET overwrites whatever is there.
- The TTL restarts at 1800 seconds :: Redis does not remember the old duration and apply it again.
+ The key loses its expiry and can live for ever :: Right. Give the expiry again, or use the KEEPTTL option.
! What does SET do to everything about the old value?
@ expiry

? Two workers must not both create the username `amina`. Which write is safe?
+ A write that succeeds only if the key does not exist :: Yes. Check and write happen as one step inside the store.
- Read the key, and write it if it was missing :: Both can read "missing" before either writes.
- Write it, then read it back to see whose value is there :: The first worker may read its own value before the second overwrites it.
- Write it twice to make sure :: Repeating an unconditional write only overwrites again.
@ conditional writes

? Which data is the weakest candidate for embedding in a parent document?
- The three delivery addresses of a customer :: Small, bounded and read with the customer, which favours embedding.
- The lines of one order, which are written when the customer pays :: Read with the order, owned by it and written together.
+ All events ever logged for a device :: Right. The list has no bound. Use separate or bucketed documents.
- The two dimensions of a product :: A tiny fixed structure that is always read with the product.
@ embed or reference

? A report finds products under 20 but misses one priced `'12'`. Why?
% Debugging
- The index was not created, so some documents are skipped :: Without an index a query reads everything. It does not skip documents.
- The write of that product had not yet been committed when the report ran :: A single document write that returned has happened.
- Document stores return results at random when fields differ :: The behaviour is exact and repeatable.
+ Its price was saved as text, not a number :: Yes. Nothing refused the write, and without validation, every reader has to cope with every shape that was written.
! Look closely at the quotes.
@ schema on read

? In a partitioned store keyed by customer, a new screen needs "all orders containing product P". What is true?
% Architecture analysis
- The partition key makes this fast, since orders are already grouped :: They are grouped by customer. Orders with one product are spread over all partitions.
+ It needs a scan, or a second copy keyed by product :: Right. That copy must be backfilled and kept up to date. The new way of reading is paid for on every later write.
- It is impossible in such a store :: The data is there. The question is the price of finding it.
- A bigger sort key on the existing items solves it :: A sort key orders items within one partition. It cannot gather items from many.
@ access patterns

? Why must an order line keep its own copy of the price?
- To avoid a join, and it should be updated when the price changes :: Updating it would change the record of what was paid.
+ It records what was paid at that moment :: Yes. It must not follow later price changes. It is a snapshot, not a copy to keep in step.
- Document stores cannot reference other documents :: They can store an identifier and fetch it.
- To make the order atomic with the product :: Copying a value does not tie two documents into one write.
@ duplication

? In PostgreSQL, one counter inside a large `jsonb` value is increased hundreds of times a second. What is the concern?
- jsonb cannot be updated, only replaced by deleting the row :: UPDATE with jsonb_set works.
- Each increase locks the whole table, so no other product can be read :: The lock is on the row, not the table.
- A GIN index makes updates free :: An index adds work to writes.
+ Each change rewrites the whole row and locks it :: Right. The writes are costly and queue up. Give a busy counter its own column, or its own small table.
@ jsonb

? You must store orders for a shop. List two questions you would ask before choosing between a document store and a relational database, and say what each answer would change.
% Design challenge
! Think about which queries exist now, and which may appear.
= Any two of these, with their effect. **Which queries, how often?** If nearly all are by customer or order id, documents fit well; many unplanned or cross-customer questions favour relational. **What must change together?** If an order and stock and payment must change atomically, a relational transaction is simplest; if one order document holds it all, a document store is enough. **How large and how busy?** If one primary with replicas can carry the load for years, the main reason to partition is missing. **How much does the shape vary?** Very different product attributes favour documents or a `jsonb` column.
@ choosing

```

## Summary

- **NoSQL** names a mixed group of non-relational databases. The real trade is flexibility of queries for simple spreading over machines, not speed or "SQL does not scale".
- A **key-value store** gets, puts and deletes by key. It cannot ask about values. **TTLs** expire data, and **conditional writes** prevent lost updates.
- A **document store** keeps structured documents and indexes their fields. **Embed** what is read together and bounded, **reference** what is shared or unbounded.
- One document is written atomically. Transactions across documents exist, at a cost.
- With partitioned stores, **list the queries first**, then choose partition and sort keys. A new query means a scan or a second arrangement, with a backfill.
- Every copy needs a source of truth, a way to update it and a way to check it.
- PostgreSQL **`jsonb`** gives documents inside a relational database, and is often enough.

Some data has shapes that neither a key nor a document fits well: millions of messages in time order, a web of who follows whom, a torrent of sensor readings. Each has its own kind of database, and they are next: [wide-column, graph and time-series databases](https://sanoy24.github.io/system-design-academy-site/specialized-databases/index.md).

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can say what NoSQL means and correct two myths about it
I can list what a key-value store cannot answer, and a way around each
I can choose the right conditional write to prevent a lost update
I can decide what to embed and what to reference, with reasons
I can turn a list of queries into partition and sort keys
I can say what a new query will cost and how to add it
I can name the source of truth for a copied field and keep the copy right
I can say when jsonb in PostgreSQL is enough
```
