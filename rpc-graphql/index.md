# gRPC, RPC and GraphQL

> Encode a Protocol Buffers message by hand, evolve a schema safely, use gRPC deadlines and streams, and fix the GraphQL N+1 problem with batching.

Source: https://sanoy24.github.io/system-design-academy-site/rpc-graphql/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> A remote call can look like a function, but it is slower, and it can fail without telling you whether the work was done.

A developer writes `price = pricing.get_price(product)`. It looks like any other function call. It runs in the tests in a few microseconds. In production, `pricing` is another program on another machine, and one afternoon that line takes forty seconds, then fails, and nobody can say whether the other side did the work.

Should a call across a network look like a call inside a program at all? If two services exchange millions of messages an hour, is text such as JSON the right thing to send? And if one screen of a phone app needs an order, its customer and five products, why should the app make seven requests, or receive forty fields to use four?

## What you will learn

[REST APIs](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md) arrange a service around resources. This chapter looks at two other answers. **gRPC** arranges it around operations to call. **GraphQL** lets the client describe the data it wants.

By the end you should be able to:

- Explain what remote procedure calls hide, and what they cannot hide.
- Read a schema, and encode a Protocol Buffers message by hand.
- Change a message format without breaking programs that use the old one.
- Describe gRPC's four kinds of call, its deadlines and its status codes.
- Write a GraphQL query, find the N+1 problem and fix it with batching.
- Say how to limit the cost of a query, and why caching is harder.
- Choose between REST, gRPC and GraphQL for a given caller.

You need [REST APIs](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md), and it helps to remember [HTTP/2](https://sanoy24.github.io/system-design-academy-site/http/index.md#http-2-many-streams-on-one-connection).

## Start with ordering food

In a restaurant with a printed menu, you say "number 12". It is short and there is little to misunderstand, because both sides hold the same menu in advance. That is the idea of gRPC: a list of operations and message shapes agreed before anything is sent.

At a buffet counter you say "rice, beans, no sauce, two pieces of bread", and receive exactly that. That is the idea of GraphQL: the server says what exists, and the customer composes the plate.

The comparison is weak in one way. A waiter is in the same room. If your order is lost, you see that nothing is coming. A program sees only silence.

## Remote procedure calls

A **remote procedure call** (**RPC**) lets a program run a function in another process, usually on another machine, using ordinary call syntax.

```mermaid
flowchart TB
  A["Your code calls<br/>get_price(42)"]
  B["Client stub<br/>turns arguments into bytes"]
  A --> B
  B -->|network| C["Server stub<br/>turns bytes back into arguments"]
  C --> D["The real function runs"]
```

1. Your code calls a local function with the same name as the remote one. It is a **stub**: a stand-in that contains no business logic.
2. The stub turns the arguments into bytes. This is **serialization** (also called marshalling).
3. The bytes cross the network. The server's stub turns them back into values, which is **deserialization**.
4. The real function runs, and its result travels back the same way.

The stubs are tedious to write and easy to get wrong, so tools generate them from a description of the functions. That is a large and real saving. The danger is in what the syntax suggests.

### Why a remote call is not a local call

A 1994 paper from Sun, [*A Note on Distributed Computing*](https://dthain.github.io/distsys-fa21/papers/Waldo1997_Chapter_ANoteOnDistributedComputing.pdf), argued that the difference cannot be papered over, and named four reasons.

| Difference | Local call | Remote call |
|---|---|---|
| Time | Nanoseconds | Milliseconds or more: [much slower](https://sanoy24.github.io/system-design-academy-site/inside-a-server/index.md) |
| Memory | Can pass a pointer to an object | Only copies of data can be sent |
| Failure | The program fails as a whole | One side fails while the other carries on |
| Concurrency | You control the order | Other callers act at the same time |

The third row matters most. A local call returns or raises. A remote call has a third outcome, [unknown](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#a-timeout-is-not-an-answer): no reply, so the work may or may not have been done. Code that treats the stub as an ordinary function has no line for that case.

The first row changes design too. A loop that calls a local function 1,000 times is fine. A loop that makes 1,000 remote calls of 2 ms each takes 2 seconds. Remote interfaces should be **coarse**: one call that returns what is needed, not many small ones.

So good RPC keeps the convenient stubs and makes the network visible: deadlines, error codes and retry rules are part of the call.

## Schemas and serialization

A **schema** is a formal description of data: which fields exist and what type each one has. An **interface definition language** (IDL) is a language for writing schemas and the functions that use them. A compiler reads it and produces code in many languages, which is called **code generation**. The client in one language and the server in another then agree by construction, and a misspelt field fails when you build, not at midnight in production.

**JSON** carries field names as text in every message, and needs no schema to read. **Protocol Buffers** (**protobuf**), the usual format for gRPC, needs a schema, and sends field **numbers** instead of names:

```protobuf
syntax = "proto3";

message Order {
  uint64 id = 1;
  string item = 2;
  int32 quantity = 3;
}
```

The `= 1`, `= 2` and `= 3` are not default values. They are the field numbers, and they are what identifies a field on the wire. Running `protoc --python_out=. order.proto` generates a Python class for `Order`; other languages have their own output.

### The bytes, by hand

Protobuf's [encoding](https://protobuf.dev/programming-guides/encoding/) rests on one idea. A **varint** writes a whole number in as few bytes as it needs: 7 bits of the number in each byte, lowest bits first, and the top bit set to mean "another byte follows".

Take the number 1042. Divide by 128: 1042 = 8 × 128 + 18.

- First byte: the low 7 bits, 18, with the top bit set: 18 + 128 = 146 = `0x92`.
- Second byte: the rest, 8, with the top bit clear: `0x08`.

So 1042 is `92 08`. Numbers up to 127 take one byte.

Each field starts with a **tag**, itself a varint: the field number times 8, plus a **wire type** that says how to read what follows. Wire type 0 means a varint. Wire type 2 means a length, then that many bytes (used for text and nested messages).

The order `id: 1042, item: "lamp", quantity: 2` therefore becomes:

| Bytes | Meaning |
|---|---|
| `08` | Field 1, wire type 0 (1 × 8 + 0) |
| `92 08` | 1042 |
| `12` | Field 2, wire type 2 (2 × 8 + 2 = 18) |
| `04` | 4 bytes follow |
| `6c 61 6d 70` | "lamp" |
| `18` | Field 3, wire type 0 (3 × 8 + 0 = 24) |
| `02` | 2 |

That is **11 bytes**. The same data as compact JSON, `{"id":1042,"item":"lamp","quantity":2}`, is **38 bytes**.

Three consequences follow from the format:

- **Without the schema the bytes mean little.** A reader sees "field 2 is four bytes", not "item". You cannot debug by reading the traffic; you need tools that have the schema.
- **Unknown fields can be skipped**, because the wire type says how long each one is. That is the key to evolution.
- **Small field numbers are cheaper.** Numbers 1 to 15 give a one-byte tag, so [the documentation advises](https://protobuf.dev/programming-guides/proto3/) keeping them for the most frequent fields.

Negative numbers have a catch. A negative `int32` is [encoded as a very large 64-bit number](https://protobuf.dev/programming-guides/encoding/), so −1 takes 10 bytes. The type `sint32` uses **ZigZag** encoding, which maps 0, −1, 1, −2 to 0, 1, 2, 3, so small negatives stay small.

Do not take the size difference as a promise about speed. Text-heavy messages shrink little, compression narrows the gap, and whether serialization is a noticeable part of your latency is something to measure.

### Changing a schema safely

A server and its clients are never updated at the same instant. During every release, old code reads new messages and new code reads old ones. **Backward compatibility** means new code can read old data; **forward compatibility** means old code can read new data. With protobuf the [rules](https://protobuf.dev/programming-guides/proto3/) follow from the bytes.

| Change | Safe? | Why |
|---|---|---|
| Add a field with a new number | Yes | Old readers skip it; new readers see a default for old data |
| Rename a field | On the wire, yes | Only numbers are sent. Source code and JSON forms still change |
| Remove a field | Yes, if reserved | Readers must cope with it being absent |
| Change a field's number | No | It is a removal plus a new field |
| Reuse an old number | No | Old data is read with the new meaning |
| Change a type | Mostly no | A few pairs are compatible, with truncation risks |

The last-but-one row is the dangerous one. Suppose `quantity = 3` is removed and someone later adds `int32 discount_percent = 3`. A program still running the old schema receives a discount of 50 and reads it as a quantity of 50. Nothing fails. Fifty lamps are picked. Stored messages do the same damage years later. So when you remove a field, **reserve** its number, and the compiler will refuse to hand it out again:

```protobuf
message Order {
  reserved 3;
  reserved "quantity";
  uint64 id = 1;
  string item = 2;
}
```

One more subtlety: in proto3, a plain number field that is zero is not sent at all, so a reader cannot tell "set to 0" from "not set". Declare the field `optional` when the difference matters, as for "new quantity: 0".

The same discipline as in [REST](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md#changing-an-api-without-breaking-people) applies to meaning. A field that changes from pounds to pence with the same number and type passes every check and breaks everything.

## gRPC

**gRPC** is an RPC framework that uses protobuf by default and runs on HTTP/2. You declare a **service** with its methods beside the messages:

```protobuf
service Orders {
  rpc GetOrder(GetOrderRequest) returns (Order);
  rpc WatchOrder(GetOrderRequest) returns (stream OrderEvent);
  rpc UploadScans(stream Scan) returns (ScanSummary);
  rpc Chat(stream Note) returns (stream Note);
}
```

The word `stream` gives the [four kinds of call](https://grpc.io/docs/what-is-grpc/core-concepts/):

| Kind | Messages | Example |
|---|---|---|
| Unary | One in, one out | Fetch an order |
| Server streaming | One in, many out | Follow an order's status |
| Client streaming | Many in, one out | Upload scanned parcels |
| Bidirectional | Many both ways | A support conversation |

In a bidirectional call the two directions are independent: either side can write whenever it likes.

### What travels on the wire

Each call is one [HTTP/2 stream](https://github.com/grpc/grpc/blob/master/doc/PROTOCOL-HTTP2.md). The request is a `POST` to a path made of the service and method names, such as `/shop.Orders/GetOrder`. Each message is preceded by 5 bytes: one that says whether it is compressed and four giving its length. Our order costs 5 + 11 = 16 bytes, before HTTP/2's own framing and headers.

The result comes **after** the messages, in HTTP **trailers**, header fields sent at the end of a stream, as `grpc-status`. It must be there even on success. This lets a server stream a thousand messages and then report that it failed. It also means that an HTTP status of `200` says nothing about whether the call worked: monitoring must read the gRPC status.

### Status codes and deadlines

gRPC has [its own status codes](https://grpc.io/docs/guides/status-codes/). The ones that drive decisions:

| Code | Meaning | What a caller does |
|---|---|---|
| `INVALID_ARGUMENT` | Bad input | Fix the request |
| `NOT_FOUND` | No such thing | Do not retry |
| `FAILED_PRECONDITION` | Wrong state for this | Change the state first |
| `ABORTED` | Clash with another writer | Redo the whole read and write |
| `RESOURCE_EXHAUSTED` | A quota ran out | Slow down |
| `UNAVAILABLE` | Temporarily unreachable | Retry with backoff, if safe |
| `DEADLINE_EXCEEDED` | Time ran out | Outcome unknown for changes |

A **deadline** says how long the caller will wait. [gRPC sets none unless you do](https://grpc.io/docs/guides/deadlines/), so set one on every call. It travels with the request as the time remaining, and some languages pass it on to further calls automatically. When it passes, gRPC cancels the call, but your server code must notice and stop its own work, and [changes already made are not undone](https://grpc.io/docs/what-is-grpc/core-concepts/). The two sides can even disagree: the server finishes successfully while the client reports `DEADLINE_EXCEEDED`.

### One connection, one server

gRPC keeps a long-lived HTTP/2 connection and sends many calls on it. A balancer that shares out **connections** gives that whole connection to one server, so every call from this client [lands on the same machine](https://grpc.io/blog/grpc-load-balancing/), and new servers receive nothing. Calls have to be balanced one by one, which [reverse proxies and load balancers](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md) covers.

### Browsers and gRPC-Web

Code in a web page cannot speak gRPC directly, because [no browser API gives it enough control](https://grpc.io/blog/state-of-grpc-web/) over HTTP/2 requests and frames. **gRPC-Web** is a variant that a browser can use, translated by [a proxy in front of the service](https://github.com/grpc/grpc-web) (Envoy by default). It supports unary calls, and server streaming only in its text mode. Client and bidirectional streaming are not supported. For two-way traffic from a browser, see [real-time communication](https://sanoy24.github.io/system-design-academy-site/realtime/index.md).

## GraphQL

A phone screen shows an order: its status, the customer's name and the names of the products. With fixed REST replies, `GET /orders/42` returns every field of the order, most unused. That is **over-fetching**. It gives only the ids of the customer and products, so the app then asks for each of those. That is **under-fetching**, and each step costs a [round trip](https://sanoy24.github.io/system-design-academy-site/tcp-udp/index.md).

**GraphQL** is a query language for APIs. The server publishes a schema of types and fields:

```graphql
type Order {
  id: ID!
  status: String!
  customer: Customer
  lines(first: Int!): [Line!]!
}

type Query {
  order(id: ID!): Order
  orders(first: Int!): [Order!]!
}
```

`!` means the value is never `null`, and `[...]` is a list. The client sends a **query** naming exactly the fields it wants:

```graphql
query {
  order(id: "42") {
    status
    customer { name }
    lines(first: 10) { productName quantity }
  }
}
```

The reply has the same shape as the query. One request, no unused fields. Changes use a **mutation**, and a **subscription** asks for a stream of updates.

### Resolvers

Behind each field is a **resolver**, a function that produces its value. `order` loads an order; `customer`, given that order, loads its customer. The server walks the query from the top, calling resolvers as it goes. This is why a new field or a new combination needs no new endpoint.

It also creates a trap. Ask for 50 orders and each one's customer. One query loads the orders, then the `customer` resolver runs 50 times and makes 50 more: **51 database calls**. This is the **N+1 problem**. If each call takes 5 ms (an example figure) and they run one after another, that is 255 ms, against 10 ms for two calls.

The fix is **batching**: wait until the resolvers at one level have said which ids they need, then fetch them all at once. The [DataLoader](https://github.com/graphql/dataloader) library does this by collecting the loads made in one turn of the [event loop](https://sanoy24.github.io/system-design-academy-site/inside-a-server/index.md). Its documentation asks for a new loader **per request**, so that one user's cached data is never served to another. The batch function must return one result for each key, in the same order.

N+1 is not special to GraphQL. A loop that calls a service once per item does the same. GraphQL makes it easy to do by accident, because the client decides the loop.

### Partial errors

One query can touch five services, and one may fail. GraphQL can return [both data and errors](https://spec.graphql.org/October2021/):

```text
{"data": {"order": {"status": "paid", "customer": null}},
 "errors": [{"message": "customer service unavailable",
             "path": ["order", "customer"]}]}
```

The failed field is `null`, and `path` says which field the error belongs to, so a client can tell it apart from a customer who does not exist. But `null` can spread. If the failed field was declared non-null (`Customer!`), it cannot be `null`, so its **parent** becomes `null` instead, and so on upwards, possibly to the whole of `data`. Marking a field `!` is therefore a promise about failure too: use it only where the whole object is useless without that field.

Status codes change their role. Over HTTP, a reply that carries data [normally uses a 2xx status even when it lists errors](https://graphql.org/learn/serving-over-http/). Count errors from the body, or your dashboard will show no failures.

### Limiting what a query can cost

In REST the server decides how much work a request does. In GraphQL the caller does. This short query asks for up to 100 × 100 × 100 = **1,000,000** reviews:

```graphql
query {
  orders(first: 100) {
    lines(first: 100) {
      product { reviews(first: 100) { text } }
    }
  }
}
```

Batching does not save you from that. The usual [defences](https://graphql.org/learn/security/) are layered:

- **Require a page size** on every list, with a maximum.
- **Limit depth** and the number of top-level fields and repeated aliases, before running anything.
- **Estimate cost**: give fields weights, multiply by page sizes, reject queries above a limit, and charge each client's budget by cost and not by request.
- **Trusted documents**: for your own apps, register the allowed queries in advance and accept only their ids. This is the strongest, and unavailable to unknown third parties.
- **Timeouts and deadlines** as a last line.

GitHub's public GraphQL API [requires `first` or `last`](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api) on every list connection, between 1 and 100, and refuses calls that could return more than 500,000 nodes.

Authorization needs the same care. A field can be reached by many paths, so check permissions where the data is loaded, not at one entry point.

### Caching

A REST `GET` has a URL, which browsers, proxies and CDNs can use as a cache key. GraphQL requests are commonly a `POST` to one address, with the query in the body, which shared caches do not store by default. The protocol [allows `GET` for queries](https://graphql.org/learn/serving-over-http/) (never for mutations), and with trusted documents the URL can carry a short id, which restores much of HTTP caching. Otherwise caching moves into the client, which stores objects by id, and into the server, field by field. [Caching](https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/index.md) returns in Part 4.

### Evolving the schema

Clients name the fields they use, so adding fields does not disturb them, and the server can see which fields are still requested. A field to be removed can be marked [`@deprecated`](https://spec.graphql.org/October2021/) with a reason. Removing it, or making a nullable input required, still breaks clients.

## Build it

Two programs, standard library only. Neither is a protobuf or GraphQL library: each shows the mechanism in a few lines.

### The wire format

Save as `wire.py`:

```python
import json

def varint(n):
    out = bytearray()
    while n > 127:
        out.append(n & 127 | 128)   # 7 bits, and "more follows"
        n >>= 7
    out.append(n)
    return bytes(out)

def encode(fields):
    """fields: a list of (field number, int or str)."""
    out = bytearray()
    for number, value in fields:
        if isinstance(value, int):           # wire type 0: varint
            out += varint(number << 3 | 0) + varint(value)
        else:                                # wire type 2: length
            data = value.encode()
            out += varint(number << 3 | 2)
            out += varint(len(data)) + data
    return bytes(out)

def read_varint(data, at):
    n = shift = 0
    while True:
        byte = data[at]
        at += 1
        n |= (byte & 127) << shift
        if byte < 128:
            return n, at
        shift += 7

def decode(data, schema):
    """schema: field number -> name. Unknown numbers are skipped."""
    result, at = {}, 0
    while at < len(data):
        tag, at = read_varint(data, at)
        number, wire_type = tag >> 3, tag & 7
        value, at = read_varint(data, at)
        if wire_type == 2:                   # value was a length
            value, at = data[at:at + value].decode(), at + value
        elif wire_type != 0:
            raise ValueError("wire type not handled here")
        if number in schema:
            result[schema[number]] = value
    return result

order = {"id": 1042, "item": "lamp", "quantity": 2}
binary = encode([(1, 1042), (2, "lamp"), (3, 2)])
text = json.dumps(order, separators=(",", ":")).encode()
print("protobuf:", binary.hex(" "))
print(f"sizes: {len(binary)} bytes, JSON {len(text)} bytes")

V1 = {1: "id", 2: "item", 3: "quantity"}
newer = encode([(1, 1042), (2, "lamp"), (3, 2), (4, "gift wrap")])
print("old reader, new field:  ", decode(newer, V1))

reused = encode([(1, 1042), (2, "lamp"), (3, 50)])  # 3 = discount
print("old reader, reused 3:   ", decode(reused, V1))

print("-1 as int32 takes", len(varint(2**64 - 1)), "bytes;",
      "as sint32", len(varint((-1 << 1) ^ (-1 >> 31))))
```

Run `python wire.py`:

```text
protobuf: 08 92 08 12 04 6c 61 6d 70 18 02
sizes: 11 bytes, JSON 38 bytes
old reader, new field:   {'id': 1042, 'item': 'lamp', 'quantity': 2}
old reader, reused 3:    {'id': 1042, 'item': 'lamp', 'quantity': 50}
-1 as int32 takes 10 bytes; as sint32 1
```

- The first line is the eleven bytes from the table. They are what `protoc --encode` produces for this message.
- The old reader skipped field 4 and was unharmed: forward compatibility.
- With number 3 reused, the old reader reported a **quantity of 50** that was meant as a discount. No error was raised.

The decoder handles only two wire types and treats every length-delimited value as text. Real messages also have fixed-width numbers, nesting and repeated fields.

### N+1 and partial errors

Save as `resolvers.py`:

```python
import json

ORDERS = [{"id": i, "customer_id": 1 + i % 3} for i in range(1, 7)]
CUSTOMERS = {1: "Amina", 2: "Bo"}          # customer 3 is missing
calls = []                     # every trip to the "database"

def fetch_orders():
    calls.append("orders")
    return ORDERS

def fetch_customers(ids):
    calls.append(f"customers {sorted(ids)}")
    return {i: CUSTOMERS[i] for i in ids if i in CUSTOMERS}

def one_at_a_time(ids):
    """A resolver that asks once for every order."""
    return [fetch_customers([i]).get(i) for i in ids]

def batched(ids):
    """Collect the ids first, then ask once."""
    found = fetch_customers(set(ids))
    return [found.get(i) for i in ids]

def run(load_customers):
    """Answers: { orders { id customer { name } } }"""
    calls.clear()
    orders = fetch_orders()
    names = load_customers([o["customer_id"] for o in orders])
    data, errors = [], []
    for at, (order, name) in enumerate(zip(orders, names)):
        customer = None if name is None else {"name": name}
        if name is None:
            errors.append({"message": "customer not found",
                           "path": ["orders", at, "customer"]})
        data.append({"id": order["id"], "customer": customer})
    reply = {"data": {"orders": data}}
    if errors:
        reply["errors"] = errors
    return reply

for loader in (one_at_a_time, batched):
    reply = run(loader)
    print(f"{loader.__name__}: {len(calls)} database calls")
    for call in calls[:3]:
        print("   ", call)

for order in reply["data"]["orders"][:2]:
    print("result:", json.dumps(order))
for error in reply["errors"]:
    print("error:", error["message"], "at", error["path"])
```

Run `python resolvers.py`:

```text
one_at_a_time: 7 database calls
    orders
    customers [2]
    customers [3]
batched: 2 database calls
    orders
    customers [1, 2, 3]
result: {"id": 1, "customer": {"name": "Bo"}}
result: {"id": 2, "customer": null}
error: customer not found at ['orders', 1, 'customer']
error: customer not found at ['orders', 4, 'customer']
```

Six orders needed 7 calls one at a time and 2 with batching. Both strategies give the same reply, including errors for the two orders whose customer is missing, each with its own `path`. There is no query parser here: the query is fixed in the `run` function.

## Worked example: a product team chooses

A shop has a mobile app, a website, a partner API and eight internal services. The order screen needs data from four of them.

**Over a phone network.** Say a round trip is 150 ms (an example). The app needs the order before it knows which customer and products to ask for. Even if those two are fetched in parallel, that is 2 × 150 = 300 ms of travel. One request to something near the services, which makes the same calls over a data center network with 2 ms round trips, costs about 150 + 2 × 2 = **154 ms**. That something can be a GraphQL server or a REST endpoint built for the screen. The gain comes from moving the dependent calls close to the data, not from the query language.

**Between services.** Suppose the pricing service receives 5,000 calls per second and a message is 2,000 bytes as JSON and 900 as protobuf (examples, not measurements). The difference is 5,000 × 1,100 = 5.5 MB per second, about 475 GB a day. Whether that matters depends on what you pay for traffic and processor time. Often the stronger reason is the checked contract.

**The decision.**

| Caller | Choice | Reason |
|---|---|---|
| Partners | REST | Any tool can call it; cacheable; familiar |
| Mobile and web | GraphQL, or per-screen REST | Many screens, different needs |
| Service to service | gRPC | Typed contract, deadlines, streaming |

That is three styles to run, each with its own monitoring, security and tooling. A team of four with one web app should probably use REST everywhere.

## Trade-offs

| | REST over JSON | gRPC | GraphQL |
|---|---|---|---|
| Contract | Optional, by convention | Required `.proto` | Required schema |
| Readable traffic | Yes | No | Yes |
| From a browser | Directly | Needs gRPC-Web | Directly |
| HTTP caching | Natural | Not useful | Needs extra work |
| Streaming | Not built in | Four call kinds | Subscriptions |
| Main risk | Over and under fetching | Balancing, tooling | Unbounded query cost |

Each can carry the others' weaknesses: a badly designed gRPC service can be as chatty as any REST API, and a REST API can have a strict schema written in OpenAPI, a description format for HTTP APIs. Start from who calls, how often, and who controls their code.

## In real systems

**Dropbox** built its internal RPC framework on gRPC, for hundreds of services exchanging millions of requests per second. Their [account of the migration](https://dropbox.tech/infrastructure/courier-dropbox-migration-to-grpc) says they made deadlines compulsory, which fixed whole classes of reliability problems, and that reusing their existing protobuf definitions was the main reason for choosing gRPC.

**GitHub** offers both a REST API and a GraphQL API, and the latter's [published limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api) show what cost control looks like: page sizes are compulsory, the number of nodes is capped, and each user has a budget of points per hour.

## Common mistakes

**Treating a stub like a local function.** No deadline, no handling of `UNAVAILABLE`, a remote call inside a loop.

**Reusing a protobuf field number.** It corrupts data silently.

**Reading only the HTTP status** of gRPC or GraphQL, and reporting that all is well.

**Exposing GraphQL to the internet with no cost limit**, and trusting that your own app only sends small queries. Anyone can send a request without your app.

**One resolver call per item.** It passes every test with three items and fails with three hundred.

**Choosing gRPC for speed without measuring.** If a request spends 200 ms in the database, the encoding is not the problem.

## Exercises

### 1. Encode a number

Encode 300 as a varint. Then give the bytes for field 5 holding 300.

<details><summary>Solution</summary>

300 = 2 × 128 + 44. First byte: 44 + 128 = 172 = `0xac`. Second byte: `0x02`. So 300 is `ac 02`. The tag is 5 × 8 + 0 = 40 = `0x28`. The field is `28 ac 02`.

</details>

### 2. Judge the changes

For each change to a message that old and new programs share: (a) add `string coupon = 7`; (b) rename `item` to `product_name`; (c) change `quantity` from `int32` to `string`; (d) delete `item` and add `string sku = 2`.

<details><summary>Solution</summary>

- (a) Safe.
- (b) Safe in the binary format. Code that uses the name must change, and any JSON form of the message changes its key.
- (c) Unsafe: the wire type changes from varint to length-delimited.
- (d) Unsafe, and the worst, because it fails silently: both are text in field 2, so old programs show the SKU as the item name. Reserve 2 and use a new number.

</details>

### 3. Count the calls

A query asks for 20 orders, each with its customer and up to 5 lines, each line with its product. How many database calls are made with one resolver call per item, and with a batched loader per field?

<details><summary>Solution</summary>

One per item: 1 for orders, 20 for customers, 20 for lines, and up to 100 for products: **141**. Batched: one each for orders, customers, lines and products: **4**. Batching does not reduce the rows read, only the number of trips.

</details>

### 4. Add a field

In `wire.py`, give the order a field 5 holding the number 1, decode it with `V1`, then add 5 to a new schema `V2` as `priority`. What does `V2` report for the original `binary` message?

<details><summary>Solution</summary>

`V1` skips field 5. `V2` reading the old message has no `priority` key at all: the data was never sent. Real generated code would report the default, 0, which is why a new field must have a sensible meaning when it is zero or absent.

</details>

## Check your understanding

```quiz
? A remote call that charges a card returns `DEADLINE_EXCEEDED`. What does the caller know?
% Scenario
- The card was not charged, because the call failed :: The server may have finished the charge after the caller stopped waiting.
+ Only that no result arrived in time :: Yes. The charge may or may not have happened, so check or use an idempotency key.
- The server is down and will not process it :: A slow server and a dead one look the same from here.
- The request never left the client :: A deadline can expire at any stage, including after the work is done.
@ partial failure

? Which bytes does protobuf send to identify a field?
+ A tag holding the field number and wire type :: Yes. Names stay in the schema, which is why renaming is safe on the wire.
- The field's name as text, then its value :: That is how JSON works.
- The position of the field in the `.proto` file :: Order in the file has no effect. The assigned number counts.
- The name of its type and the length of the value :: The wire type is a few bits, and only some fields carry a length.
@ serialization

? A team removes field 4 and, a year later, assigns number 4 to a new field. What is the risk?
! What do old stored messages contain at number 4?
- The compiler cannot generate code for it :: Without a `reserved` line the compiler sees nothing wrong.
- Messages become larger than before :: A number this small costs one byte of tag either way.
+ Old data or old programs are read with the wrong meaning :: Right. Only the number travels, so both sides must agree on what it means.
- New programs will crash on every old message :: Often nothing crashes, which is what makes the error dangerous.
@ schema evolution

? Which gRPC call kind fits uploading 10,000 sensor readings and receiving one summary?
- Unary, with all readings in one message :: Possible, but the whole batch must be held in memory and nothing is processed until it has all arrived.
- Server streaming :: There the server sends many messages for one request.
+ Client streaming :: Yes. Many messages go up, and one reply comes back.
- Bidirectional streaming :: It works, but nothing needs to flow back during the upload.
@ grpc

? A dashboard shows every HTTP response from a gRPC service as `200`, yet users see errors. Why?
% Debugging
- gRPC retries failed calls until they return 200 :: Retries are not what turns a failure into a 200.
+ The outcome is in the `grpc-status` trailer, not the HTTP status :: Right. Monitoring has to read the gRPC code.
- The errors must be happening in the browser :: The server can report failures while the HTTP status stays 200.
- HTTP/2 has no status codes :: It keeps the same status codes as HTTP/1.1.
@ grpc

? A GraphQL query for 100 posts and their authors makes 101 database calls. What fixes it?
+ Batch the author ids and load them in one call :: Yes. A loader per request collects the ids from all resolvers.
- Ask clients to request fewer fields :: They still need the author of each post.
- Cache the whole response for every user :: It hides the cost on repeats only, and may leak data between users.
- Raise the database connection pool size :: The calls still happen, and more of them at once.
@ n plus one

? A non-null field `author: User!` fails to load inside a nullable `post: Post`. What does the reply contain?
- The post with `author` set to `null` :: A non-null field is never allowed to be null.
- The post with the `author` field left out :: Requested fields are not silently dropped.
- An HTTP 500 and no body :: The reply is still a normal GraphQL response with an errors list.
+ `post` set to `null`, with an error for the field :: Right. The null moves up to the nearest field that may be null.
@ partial errors

? A company wants outside developers, using any language and plain tools, to read a product catalogue that changes hourly. Which style would you pick first, and why?
% Design challenge
! Who calls it, and can their answers be cached?
= **REST over JSON** is the sensible default: any HTTP tool can call it, traffic is readable, and product pages can be **cached** by URL with HTTP's own rules, which suits data that changes hourly.

gRPC would require every outsider to use generated code or gRPC tooling. GraphQL would suit callers with very different data needs, at the price of **cost limits** and harder caching.
@ choosing
```

## Summary

- **RPC** makes a remote operation look like a function. Stubs are generated; latency, copies and partial failure remain.
- **Protobuf** sends field numbers and compact values. Add fields freely, never reuse a number, and reserve what you remove.
- **gRPC** runs on HTTP/2 with four call kinds, deadlines you must set, and a status in the trailers.
- **GraphQL** lets the client choose fields. Batch resolvers, expect partial errors, limit query cost and plan caching.
- Choose by caller: who they are, what they need and how often they call.

All of these, like REST, are built on a request that asks and a reply that answers. But a driver's position changes when nobody asked, and a chat message arrives while the reader is silent. How does a server speak first? [Real-time communication](https://sanoy24.github.io/system-design-academy-site/realtime/index.md) is next.

## Mastery checklist

```checklist
I can list what a remote call can do that a local call cannot
I can encode a small protobuf message by hand
I can say which schema changes break old programs, and why
I can choose among the four gRPC call kinds and set deadlines
I can explain the N+1 problem and write a batched loader
I can read a GraphQL reply that has both data and errors
I can propose limits on the cost of a public query
I can choose an API style for a caller and say what it gives up
```
