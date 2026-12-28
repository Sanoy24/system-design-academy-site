# Designing REST APIs

> Turn data into resources with sensible addresses, page through changing lists, design useful error replies, and stop clients overwriting each other.

Source: https://sanoy24.github.io/system-design-academy-site/rest-apis/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> You cannot update your clients. Add to an API freely, but never change or remove what somebody may already use.

A shop has a mobile app, a website, and three partner companies that place orders from their own programs. All of them talk to the shop's server. One Tuesday a developer renames a field in the reply from `total` to `total_amount`, because it reads better. The website is updated the same hour. The mobile app on a few hundred thousand phones is not, and starts showing every order as costing nothing. One partner's program stops at midnight, when it next runs.

Nothing in HTTP went wrong. The requests arrived, the status codes said `200 OK`, and the server did exactly what its code said. What broke was an agreement that nobody had written down. So what should that agreement say? Which address stands for an order, which method cancels it, how do you page through ten thousand results, how do you report an error so that the caller knows whether to retry, and how do you change any of it without breaking clients you do not control?

## What you will learn

An **API** (application programming interface) is the agreement one program offers to other programs: what they may ask, in what form, and what they will get back. This chapter is about APIs carried by [HTTP](https://sanoy24.github.io/system-design-academy-site/http/index.md) in the style usually called REST.

By the end you should be able to:

- Turn the things a system stores into resources with sensible addresses, methods and status codes.
- Say what REST requires, and how that differs from "JSON over HTTP".
- Page through a changing list without skipping or repeating items.
- Design error replies that a program can act on.
- Stop two clients from silently overwriting each other.
- Handle work that takes too long for one request.
- Tell a safe change from a breaking one, version an API, and retire an old version.

You need [HTTP](https://sanoy24.github.io/system-design-academy-site/http/index.md) and [connections, timeouts and retries](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md).

## Start with a library desk

A library with a good front desk works like this. Every book has a shelf mark that does not change. A few actions, such as borrow, return and reserve, work the same way for every book. When something cannot be done, the librarian says why. And if the forms change, the old ones are accepted for a while. An API has the same four jobs: stable names, a small set of actions, honest failures, and change that strands nobody.

The comparison is weak in one way. A librarian notices when you look confused and explains again. A client program does exactly what its author wrote months ago, and nothing else.

## Resources and their addresses

A **resource** is anything the API lets a client name: an order, the list of one customer's orders, a report being prepared. A **representation** is the data sent to describe it at some moment, usually **JSON**, a text format made of named fields, lists, numbers and text. The order is the resource; the JSON is one representation of it.

Each resource gets an address, a [URL](https://sanoy24.github.io/system-design-academy-site/http/index.md). The usual pattern has two shapes, a **collection** and one member of it:

| Address | What it names |
|---|---|
| `/orders` | The collection of orders |
| `/orders/1042` | One order |
| `/customers/7/orders` | The orders of customer 7 |
| `/orders/1042/lines` | The lines of one order |

Name things, not actions: the method already says what to do, so `/orders/1042` is better than `/getOrder?id=1042`. Keep nesting shallow, since once an order has its own id a long path such as `/customers/7/orders/1042` only gives clients more to know, and breaks if an order moves. Put identity in the path and options in the query. Do not leak table names, server names or file extensions.

An **id** must never be reused. A bookmark, a log line or a page position that says 1042 must not later mean a different order. Think also about what ids reveal. If they count upwards, anyone can guess that 1043 exists, and roughly how many orders you take. Random ids hide that. Neither kind replaces the permission check: on every request, the server must confirm that this caller may see this order.

## Methods and status codes as design decisions

[HTTP](https://sanoy24.github.io/system-design-academy-site/http/index.md#methods-what-you-are-asking-for) defines what the methods promise. Designing an API means choosing which promise fits each operation.

| Operation | Request | Usual success reply |
|---|---|---|
| List | `GET /orders` | `200` with a page of orders |
| Read | `GET /orders/1042` | `200` with the order |
| Create, server picks the id | `POST /orders` | `201` and a `Location` field |
| Create or replace at a known address | `PUT /carts/7` | `201` if new, else `200` or `204` |
| Change some fields | `PATCH /orders/1042` | `200` with the result |
| Remove | `DELETE /orders/1042` | `204`, no body |

**`201 Created`** says a new resource exists, and the [`Location` field](https://www.rfc-editor.org/rfc/rfc9110#name-201-created) says where. **`PUT` replaces the whole resource**, so sending it twice has the same effect as once, and a client that does not know a newly added field may erase it.

**`PATCH` sends only a change.** It is [neither safe nor idempotent by definition](https://www.rfc-editor.org/rfc/rfc5789), and the server must apply all of it or none. "Set the item to lamp" can be repeated; "add one to the quantity" cannot. In [JSON Merge Patch](https://www.rfc-editor.org/rfc/rfc7396), one simple format, you send only the fields to change, and `null` removes a field.

**`POST` promises nothing about repeats.** When it creates something that matters, accept an [idempotency key](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#idempotency-keys).

### Status codes tell the caller what to do next

A client program reads the status code before anything else. It is often all that a proxy, a monitoring system or a retry library reads. So choose codes by asking what the caller should do.

| Code | Meaning in your API | Should the caller retry? |
|---|---|---|
| `400` | The request is malformed | No. Fix the code |
| `401` | No valid credentials | After signing in |
| `403` | Known caller, not allowed | No |
| `404` | Nothing at this address | No |
| `409` | Clashes with the current state | Only after the state changes |
| `412` | A condition on the request failed | Read again, then decide |
| `422` | Understood, but the content is invalid | No. Fix the data |
| `429` | Too many requests | Yes, later |
| `500` | The server failed | Perhaps, if safe to repeat |
| `503` | Temporarily unable to serve | Yes, later |

"Yes, later" should come with a `Retry-After` field when the server knows how long. And even where the table allows a retry, it must be [safe to do the thing twice](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#retries).

The worst choice is `200 OK` with `{"error": "out of stock"}` in the body. Every tool between your server and the caller now believes the request worked. Error rates on your dashboard stay at zero while customers fail to buy anything.

## Actions that are not resources

Cancelling an order is not reading, replacing or deleting it. There are three reasonable designs.

1. **Change a field**: `PATCH` with `{"status": "cancelled"}`. Simple, but it suggests that a client may write any status, and the rules about which changes are allowed stay invisible.
2. **Create a resource that records the action**: `POST /orders/1042/refunds`. Good when the action has its own data and history, and can happen more than once.
3. **Name the action**: `POST /orders/1042/cancel`. Each action gets its own permissions, checks and errors. Google's design rules call these [custom methods](https://google.aip.dev/136), write them with a colon (`orders/1042:cancel`), and ask that they be used only where standard operations do not fit. Stripe cancels a payment with [`POST .../payment_intents/{id}/cancel`](https://docs.stripe.com/api/payment_intents/cancel).

Either way, decide what a repeat does. Cancelling a cancelled order can simply answer `200` with the order, which makes the action safe to retry. Cancelling a shipped order is a real conflict: `409`.

## What REST actually means

**REST** (representational state transfer) is an architectural style that Roy Fielding described in [a doctoral dissertation in 2000](https://ics.uci.edu/~fielding/pubs/dissertation/rest_arch_style.htm), to explain why the web scaled. It is a set of constraints, not a file format or a list of URL rules.

| Constraint | It requires | It buys |
|---|---|---|
| Client-server | Separate the user interface from data storage | Each side can change on its own |
| Stateless | Each request carries all it needs | Any server can handle any request |
| Cache | Replies say whether they may be reused | Some requests never reach the server |
| Uniform interface | The same few rules for every resource | Generic tools work with any service |
| Layered system | A client cannot tell what is behind the next hop | Proxies and load balancers can be added |
| Code on demand (optional) | A server may send code to run | Clients can gain features |

The uniform interface has four parts of its own: resources are identified (by URLs); they are changed by exchanging representations; each message says enough to be understood by itself; and **hypermedia drives the application state**. That last phrase means that replies contain links to what the client can do next, as a web page does, and the client follows them instead of building addresses from a manual.

So a reply for an open order would carry a `cancel` link. Once the order ships the server leaves it out, and a client that shows the button only when the link is present is correct without knowing the rule.

Most APIs called "REST" skip this last part. They use resource addresses, HTTP methods and JSON, and publish documentation that tells clients which addresses to build. Fielding has [objected that an API not driven by hypertext is not REST](https://roy.gbiv.com/untangled/2008/rest-apis-must-be-hypertext-driven). The industry kept the name anyway.

So "it is RESTful" tells you little; ask what the API does. Links earn their cost when the allowed actions change often and clients are generic. A link to the next page is cheap and useful in any API. For an app written against your documentation, full hypermedia may add work that nothing uses.

The dissertation also states the price: a uniform interface is less efficient than one made for a single application. The [next chapter](https://sanoy24.github.io/system-design-academy-site/rpc-graphql/index.md) looks at two styles that make the other choice.

## Paging through long lists

`GET /orders` cannot return four million orders. It returns a **page**, and a way to ask for the next one. Decide this before the first client exists. Adding paging later is a breaking change even though no field is removed: old clients would silently receive only the first page, a point [Google's paging rules](https://google.aip.dev/158) make.

Every paged list needs a **fixed order**. Without one, "the next 20" has no meaning. PostgreSQL's manual [warns](https://www.postgresql.org/docs/current/queries-limit.html) that without an ordering that makes rows unique, different pages can give inconsistent results. If you sort by creation time, two orders may share a time, so add the id to break ties: newest first, then highest id first.

### Offset paging

The simple design is a count of rows to skip: `?limit=20&offset=40` is page three. In SQL, the query language databases use (taught in Part 3), this reads:

```text
SELECT * FROM orders ORDER BY id DESC LIMIT 20 OFFSET 40
```

In words: sort all orders newest first, throw away the first 40, and give me the next 20. It is easy, and you can jump to any page. It has two faults.

**It gets slower the deeper you go.** To skip rows the database still has to produce them. The same manual says skipped rows "still have to be computed inside the server".

**It skips and repeats rows when data changes.** An offset is a position, and positions move.

1. The client reads the first three orders, newest first: 7, 6, 5.
2. A new order, 8, is placed. Every older order moves down one position.
3. The client asks to skip 3. The three skipped are now 8, 7 and 6, so it receives 5 **again**.

Deletion does the opposite. If orders at the top are removed, the rest move up, and the skip jumps over orders the client has **never seen**. A repeated row on a screen is a nuisance. A skipped row in a nightly export to the accounting system is a missing payment that nobody notices.

### Cursor paging

The fix is to remember **where you were**, not how many you passed. The client sends back the sort value of the last row it saw:

```text
SELECT * FROM orders WHERE id < 5 ORDER BY id DESC LIMIT 3
```

In words: of the orders older than number 5, give me the newest three. New orders have higher ids, so they cannot push anything into or out of this range. Deleting orders, even order 5 itself, does not move the boundary. This is called **keyset paging**.

It is also fast, if the database has an **index** on the sort columns, a sorted lookup structure that lets it jump straight to "below 5" without reading what comes before. With two sort columns the condition is "created earlier than this time, or at the same time with a smaller id".

An API should not ask clients to build that condition. It hands them a **cursor**: one string that means "continue from here". The client treats it as **opaque**, which means it stores it and sends it back without looking inside. That leaves you free to change what is in it. Encoding it in Base64, a way of writing bytes as letters and digits, hides nothing by itself, and clients will decode it if they can gain from it. Treat a returned cursor as untrusted input: validate it, and sign or encrypt it if its contents matter.

A cursor is made for one particular query. If the client changes the filter or the sort while reusing it, reply with an error rather than an answer that looks sensible and is not.

Stripe's list calls work this way: you pass [`starting_after`](https://docs.stripe.com/api/pagination) with the id of the last object you received, a `limit` from 1 to 100 (10 by default), and the reply says `has_more`.

### What cursor paging gives up

- You cannot jump to "page 57". You can only go forwards (or backwards) from a row.
- A row whose **sort value changes** while you are paging can still be seen twice or missed. Sort by something that never changes, such as creation time or id, when completeness matters.
- It is not a snapshot. New rows that sort behind your position appear; rows added ahead of it do not.
- A slow write can become visible late, out of id order, and be missed. A job that must see everything should overlap its ranges.

Offset paging remains fine for a short, slowly changing list, such as an admin screen of 200 products where people want page numbers.

Showing "page 3 of 500" also needs a **total count**, which can mean counting every matching row on every request. Return `has_more` or a next cursor by default, and offer a total only where someone needs it.

## Filtering and sorting

Narrowing a collection belongs in the query string:

```text
GET /orders?status=open&created_after=2026-12-01&sort=-created&limit=50
```

- **Allow a fixed list** of filter and sort fields. Each may need an index, and becomes part of your promise.
- **Reject what you do not understand.** If a client writes `?stauts=open` and you ignore it, they receive every order and may act on all of them.
- **Cap the page size**, and keep secrets out of the query string, since URLs are logged.

If a search needs a large structured body, `POST /orders/search` is a fair exception. You lose the cacheability of `GET`.

## Errors a program can act on

An error reply has two readers: a program that decides what to do, and a developer who has to find the bug. [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html), *Problem Details for HTTP APIs*, defines a standard shape, sent with the media type `application/problem+json`:

```text
HTTP/1.1 409 Conflict
Content-Type: application/problem+json

{"type": "https://api.example.com/problems/already-shipped",
 "title": "Order already shipped",
 "status": 409,
 "detail": "A shipped order cannot be cancelled.",
 "instance": "/problems/occurrences/8f14e45f"}
```

The `type` is a URI naming the kind of problem, and **programs branch on it**. The `title` is a short summary of that kind, `status` copies the status code, `detail` says for a person what went wrong this time, and `instance` identifies this one occurrence, which helps support.

All are optional. If `type` is missing it means `about:blank`: nothing more than the status code says. The standard tells clients not to parse `detail`; put anything a program needs in **extension members**, extra fields of your own, such as `"field": "item"` for a validation error or a list of all the invalid fields. Clients must ignore extensions they do not know, so you can add more later.

The status code already says whether retrying makes sense. Where it is not enough, say so in the data: a distinct `type` for "the payment provider is busy" and for "the card was declined" lets a client retry one and show the other to the user.

Do not put stack traces, SQL or internal host names in errors. The RFC warns that such details help attackers. Log them on the server with an id, and send the id.

## Two people, one order

Ann and Ben both open order 3 in an admin screen. Ann corrects the item to "oak desk" and saves. Ben, still looking at the old version, changes it to "tall desk" and saves. Ann's change is gone, and neither of them is told. This is the **lost update** problem.

No single request was wrong. The mistake is that Ben's request meant "change *the version I saw*", and nothing in it said which version that was.

HTTP has a way to say it. An **ETag** (entity tag) is a label the server attaches to a representation, which changes whenever the content changes. A version number works, and so does a hash of the content. The client sends it back in **`If-Match`**, which means: do this only if the resource still has this tag.

```mermaid
sequenceDiagram
  participant A as Ann
  participant S as Server
  participant B as Ben
  A->>S: GET /orders/3
  S-->>A: 200, ETag "1"
  B->>S: GET /orders/3
  S-->>B: 200, ETag "1"
  A->>S: PATCH, If-Match "1"
  S-->>A: 200, ETag "2"
  B->>S: PATCH, If-Match "1"
  S-->>B: 412 Precondition Failed
```

1. Both read the order and receive the tag `"1"`.
2. Ann saves, quoting `"1"`. It still matches, so the change is made and the tag becomes `"2"`.
3. Ben saves, quoting `"1"`. It no longer matches. The server must not apply the change, and answers [`412 Precondition Failed`](https://www.rfc-editor.org/rfc/rfc9110#name-if-match).
4. Ben's screen reads the order again, shows him what changed, and lets him decide.

This is called **optimistic concurrency control**: nobody is locked out while they think, and a clash is detected when they save. It suits data that is read often and rarely edited by two people at once.

Three details decide whether it works:

- **The check and the write must be one step.** If the server compares the tag, and another request writes between that and the save, both succeed and the update is lost after all. A database can do both together: "change the item and set version to 2 **where id is 3 and version is 1**", then see whether any row changed.
- **A client can simply not send `If-Match`.** If unconditional writes are dangerous, require it and answer [`428 Precondition Required`](https://www.rfc-editor.org/rfc/rfc6585.html), a status code defined for this purpose.
- **Never retry a `412` by fetching the new tag and sending the same body again.** That overwrites the other change with extra steps.

There is one trap with retries. Ann's save succeeds, the reply is lost, and Ann's program sends it again with `"1"`. It gets `412` although the change is there. The client can read the order and compare. HTTP also allows the server to answer with success if it can tell that this exact change was already applied.

An ETag on a `GET` also saves bandwidth: a client can send `If-None-Match` and receive `304 Not Modified` when nothing changed. [Caching](https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/index.md) builds on that.

## Work that takes too long

A request to export a year of orders may take five minutes. Holding it open ties up a connection, and every [timeout](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#timeouts) on the way is likely to cut it first. The client then has no idea whether the export is still running.

Answer at once instead, and give the client somewhere to look.

1. The client sends `POST /exports`.
2. The server records the job, starts it in the background and replies **`202 Accepted`** with a `Location` such as `/operations/1`, the address of an **operation resource**.
3. The client asks that address for the state, waiting between attempts. `Retry-After` tells it how long.
4. When the state is `succeeded`, the reply links to the result. When it is `failed`, the reply carries a problem object.

`202` is [deliberately noncommittal](https://www.rfc-editor.org/rfc/rfc9110#name-202-accepted): the work has been accepted, not done, and it may still fail. A `200` from the status address means "here is the status", even when the status is `failed`.

The job must be saved somewhere durable before the server says `202`. A job that lives only in one process's memory disappears on restart, and the client polls for ever. State how long finished operations are kept, and accept an idempotency key so that a retried `POST` does not start a second export. Instead of being asked again and again, the server can call a URL the client registered, a **webhook**. Or it can push over an open connection, which [real-time communication](https://sanoy24.github.io/system-design-academy-site/realtime/index.md) covers.

## Changing an API without breaking people

You can redeploy your server in minutes. You cannot redeploy your callers.

A change is **backward compatible** if a client written before the change keeps working after it.

| Usually safe | Breaking |
|---|---|
| Add a new endpoint | Remove or rename an endpoint or field |
| Add an optional request parameter | Add a required parameter |
| Add a field to a reply | Change a field's type or meaning |
| Accept more values in a request | Reject values that used to be accepted |
| Add a new error `type` with an existing code | Change a status code |
| Raise a limit | Lower a limit |

The left column is safe only if clients behave. A client that rejects unknown fields breaks when you add one. So write it into your documentation from the first day: **ignore fields you do not know**.

Some changes are subtle. A new value in a `status` field, say `returned`, breaks a client whose code handles exactly three values and crashes on a fourth. Changing the default sort order breaks no schema and many programs. Making replies much slower, or starting to page a list that used to be complete, breaks clients too. GitHub lists removing or renaming fields, adding required parameters, changing types, removing enum values, adding validation and changing authentication as [breaking changes](https://docs.github.com/en/rest/about-the-rest-api/api-versions); it treats new enum values as additive, so its clients are expected to cope with them.

The cheapest version is the one you never need. Add a new field beside the old one, fill both, and remove the old one much later.

### Where the version goes

When a breaking change is unavoidable, clients need a way to say which behaviour they were written for.

| Style | Looks like | For | Against |
|---|---|---|---|
| Path | `/v2/orders` | Obvious, easy to route and test | The same order now has two addresses |
| Header | `Api-Version: 2026-03-10` | Addresses stay stable | Easy to forget, invisible in a link |
| Account setting | Stored on the server | Clients send nothing | Behaviour is invisible in the request |

GitHub uses a header, `X-GitHub-Api-Version`, with [dates as version names](https://docs.github.com/en/rest/about-the-rest-api/api-versions), and keeps a previous version for at least 24 months after a newer one appears. Stripe stores a default version on each account and lets a request override it with the [`Stripe-Version` header](https://docs.stripe.com/api/versioning).

Whatever you pick, say what happens when no version is given. "The newest" is the dangerous answer, because a client that never asked for a change receives it.

### Retiring a version

Announce a date and the replacement. Say it in the replies: the [`Deprecation`](https://www.rfc-editor.org/rfc/rfc9745.html) header field gives the time from which a resource is deprecated, as `@` and seconds since 1970; [`Sunset`](https://www.rfc-editor.org/rfc/rfc8594.html) gives the time it is expected to stop responding; a `Link` with `rel="deprecation"` points to the explanation.

```text
Deprecation: @1798761600
Sunset: Thu, 01 Jul 2027 00:00:00 GMT
```

These example values mean deprecated from 1 January 2027 and gone six months later. Then **measure who still calls it** and contact them; without this you are guessing. A short, announced outage of the old version flushes out unnoticed callers while you can still switch it back on. Finally remove it, and answer `410 Gone` with a problem that says where to go.

## Build it

Two programs, standard library only. The first is a small orders API with pages, problem replies, ETags and an action. Save as `orders_api.py`:

```python
import base64
import itertools
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

orders = {}      # id -> order. A dictionary stands in for a database.
numbers = itertools.count(1)          # an id is never used twice
lock = threading.Lock()

def add_order(item):
    number = next(numbers)
    orders[number] = {"id": number, "item": item,
                      "status": "open", "version": 1}
    return orders[number]

class Api(BaseHTTPRequestHandler):
    def send(self, status, body, **headers):
        kind = "application/json" if status < 400 else \
            "application/problem+json"
        data = json.dumps(body).encode()
        self.send_response(status)
        headers["Content_Type"] = kind
        headers["Content_Length"] = str(len(data))
        for name, value in headers.items():
            self.send_header(name.replace("_", "-"), value)
        self.end_headers()
        self.wfile.write(data)

    def problem(self, status, slug, title, detail, **extra):
        self.send(status, {
            "type": f"https://api.example.com/problems/{slug}",
            "title": title, "status": status,
            "detail": detail, **extra})

    def send_order(self, status, order, **headers):
        self.send(status, order, ETag=f'"{order["version"]}"',
                  **headers)

    def find(self, text):
        order = orders.get(int(text)) if text.isdigit() else None
        if order is None:
            self.problem(404, "no-such-order", "Order not found",
                         f"There is no order {text}.")
        return order

    def read_body(self):
        size = int(self.headers.get("Content-Length", 0))
        return self.rfile.read(size)

    def do_GET(self):
        url = urlsplit(self.path)
        query = {k: v[0] for k, v in parse_qs(url.query).items()}
        parts = url.path.strip("/").split("/")
        with lock:
            if parts == ["v1", "orders"]:
                self.list_orders(query)
            elif parts[:2] == ["v1", "orders"] and len(parts) == 3:
                if order := self.find(parts[2]):
                    self.send_order(200, order)
            else:
                self.problem(404, "no-such-path", "Not found",
                             "No resource has this address.")

    def list_orders(self, query):
        try:
            limit = int(query.get("limit", 3))
            offset = int(query.get("offset", 0))
            if not 1 <= limit <= 100 or offset < 0:
                raise ValueError
            after = None
            if "cursor" in query:
                after = int(base64.urlsafe_b64decode(query["cursor"]))
        except ValueError:
            return self.problem(
                400, "bad-page-request", "Bad page request",
                "Check limit (1 to 100), offset and cursor.")
        rows = [orders[i] for i in sorted(orders, reverse=True)]
        if after is not None:          # keyset: "older than this id"
            rows = [r for r in rows if r["id"] < after]
        page = rows[offset:offset + limit]
        more = len(rows) > offset + limit
        next_cursor = base64.urlsafe_b64encode(
            str(page[-1]["id"]).encode()).decode() if more else None
        self.send(200, {"data": page, "next_cursor": next_cursor})

    def do_POST(self):
        parts = self.path.strip("/").split("/")
        body = self.read_body()
        with lock:
            if parts == ["v1", "orders"]:
                self.create(body)
            elif parts[:2] == ["v1", "orders"] \
                    and parts[3:] == ["cancel"]:
                self.cancel(parts[2])
            else:
                self.problem(404, "no-such-path", "Not found",
                             "No resource has this address.")

    def create(self, body):
        try:
            item = json.loads(body)["item"]
            if not isinstance(item, str) or not item:
                raise ValueError
        except (ValueError, TypeError, KeyError):
            return self.problem(
                422, "invalid-order", "Invalid order",
                "Send a non-empty text field called item.",
                field="item")
        order = add_order(item)
        self.send_order(201, order,
                        Location=f"/v1/orders/{order['id']}")

    def cancel(self, text):
        order = self.find(text)
        if order is None:
            return
        if order["status"] == "shipped":
            return self.problem(
                409, "already-shipped", "Order already shipped",
                "A shipped order cannot be cancelled.")
        if order["status"] != "cancelled":   # a repeat is harmless
            order["status"] = "cancelled"
            order["version"] += 1
        self.send_order(200, order)

    def do_PATCH(self):
        parts = self.path.strip("/").split("/")
        body = self.read_body()
        with lock:                     # check and write in one step
            if parts[:2] != ["v1", "orders"] or len(parts) != 3:
                return self.problem(404, "no-such-path",
                                    "Not found", "Wrong address.")
            if not (order := self.find(parts[2])):
                return
            expected = self.headers.get("If-Match")
            if expected is None:
                return self.problem(
                    428, "if-match-required", "If-Match required",
                    "Read the order first and send its ETag.")
            if expected != f'"{order["version"]}"':
                return self.problem(
                    412, "stale-version", "Order has changed",
                    "Read it again and reapply your change.")
            try:
                changes = json.loads(body)
                if set(changes) != {"item"} \
                        or not isinstance(changes["item"], str):
                    raise ValueError
            except (ValueError, TypeError):
                return self.problem(
                    422, "invalid-change", "Invalid change",
                    "Only the text field item may be changed.")
            order["item"] = changes["item"]
            order["version"] += 1
            self.send_order(200, order)

    def log_message(self, *args):
        pass

def start(port):
    for item in "mug lamp desk chair rug clock vase".split():
        add_order(item)
    orders[2]["status"] = "shipped"
    return ThreadingHTTPServer(("127.0.0.1", port), Api)

if __name__ == "__main__":
    print("Orders API on http://127.0.0.1:8700/v1/orders")
    start(8700).serve_forever()
```

The parts that matter:

- `send` chooses the media type from the status: errors go out as `application/problem+json`.
- `list_orders` sorts newest first. With a cursor, which here is just the last id in Base64, it keeps only ids **below** it: the keyset condition. It supports `offset` too, so that you can compare the two.
- `lock` lets one request at a time read or change the data. That makes "compare the ETag, then write" a single step here.
- `numbers` hands out ids that are never reused, even after a delete.

The second program drives it, and changes the data behind the pages' backs to show what each method of paging does. Save as `demo.py` in the same folder:

```python
import json
import threading
import urllib.error
import urllib.request

import orders_api

server = orders_api.start(0)               # 0: any free port
threading.Thread(target=server.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{server.server_port}"

def call(method, path, body=None, headers={}):
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(
        BASE + path, data=data, headers=headers, method=method)
    try:
        reply = urllib.request.urlopen(request, timeout=5)
    except urllib.error.HTTPError as error:
        reply = error                  # 4xx and 5xx arrive here
    with reply:
        return reply.status, json.load(reply), reply.headers

def ids(body):
    return [order["id"] for order in body["data"]]

def show(label, status, body):
    print(f"  {label}: {status} {body.get('title', '')}".rstrip())

print("1. Paging by offset while the list changes")
_, one, _ = call("GET", "/v1/orders?limit=3&offset=0")
print("  page 1:", ids(one))
call("POST", "/v1/orders", {"item": "stool"})
_, two, _ = call("GET", "/v1/orders?limit=3&offset=3")
print("  page 2 after one insert:", ids(two))
del orders_api.orders[8], orders_api.orders[7]
_, two, _ = call("GET", "/v1/orders?limit=3&offset=3")
print("  page 2 after two deletes:", ids(two))

print("2. Paging by cursor while the list changes")
_, one, _ = call("GET", "/v1/orders?limit=3")
print("  page 1:", ids(one))
call("POST", "/v1/orders", {"item": "shelf"})
del orders_api.orders[one["data"][0]["id"]]
_, two, _ = call(
    "GET", f"/v1/orders?limit=3&cursor={one['next_cursor']}")
print("  page 2 after an insert and a delete:", ids(two))

print("3. Two people edit order 3")
_, seen_by_ann, head = call("GET", "/v1/orders/3")
ann_tag = head["ETag"]
_, seen_by_ben, head = call("GET", "/v1/orders/3")
ben_tag = head["ETag"]
print("  both read ETag", ann_tag, "and", ben_tag)
status, body, head = call(
    "PATCH", "/v1/orders/3", {"item": "oak desk"},
    {"If-Match": ann_tag})
show("Ann saves", status, body)
status, body, _ = call(
    "PATCH", "/v1/orders/3", {"item": "tall desk"},
    {"If-Match": ben_tag})
show("Ben saves", status, body)
status, body, _ = call("PATCH", "/v1/orders/3", {"item": "desk"})
show("no If-Match", status, body)
_, body, _ = call("GET", "/v1/orders/3")
print("  stored item:", body["item"])

print("4. Actions and errors")
status, body, _ = call("POST", "/v1/orders/2/cancel")
show("cancel a shipped order", status, body)
for attempt in (1, 2):
    status, body, _ = call("POST", "/v1/orders/1/cancel")
    print(f"  cancel order 1, try {attempt}:",
          status, body["status"], "version", body["version"])
server.shutdown()
```

Run `python demo.py`:

```text
1. Paging by offset while the list changes
  page 1: [7, 6, 5]
  page 2 after one insert: [5, 4, 3]
  page 2 after two deletes: [3, 2, 1]
2. Paging by cursor while the list changes
  page 1: [6, 5, 4]
  page 2 after an insert and a delete: [3, 2, 1]
3. Two people edit order 3
  both read ETag "1" and "1"
  Ann saves: 200
  Ben saves: 412 Order has changed
  no If-Match: 428 If-Match required
  stored item: oak desk
4. Actions and errors
  cancel a shipped order: 409 Order already shipped
  cancel order 1, try 1: 200 cancelled version 2
  cancel order 1, try 2: 200 cancelled version 2
```

Read the output against the list, which starts as 7, 6, 5, 4, 3, 2, 1.

- **Part 1, offset.** One insert made order 5 appear twice. Then orders 8 and 7 were deleted, and the second page began at 3: **order 4 was never shown** to a client that had seen 7, 6 and 5.
- **Part 2, cursor.** An order was added and the newest one the client had seen was deleted. Page two still continued exactly after order 4.
- **Part 3.** Ben's save was refused, and Ann's text is what is stored.
- **Part 4.** The second cancel changed nothing (the version stayed 2). The shipped order was left alone.

You can also run `python orders_api.py` by itself and explore it with `curl -i "http://127.0.0.1:8700/v1/orders?limit=2"`.

**What this leaves out.** Data is lost on stop, there is no authentication, idempotency key or limit on body size, one lock serialises everything, and the cursor is unsigned. Python advises against `http.server` in production.

## Worked example: an order API, with numbers

A shop holds 10,000 orders of one busy customer, and a partner copies all of them every night, 100 at a time. That is 100 requests.

**With offsets**, request number *n* must produce and discard 100 × (*n* − 1) rows before returning its 100. Request 1 touches 100 rows, request 2 touches 200, and request 100 touches 10,000. The total is 100 × (1 + 2 + ... + 100) = 100 × 5,050 = **505,000 rows** to deliver 10,000.

**With a cursor** and a suitable index, each request jumps to its starting point and reads 100 rows (101, to learn whether more exist). The total is about **10,000**, some fifty times less. Double the history to 20,000 orders and the offset cost roughly quadruples, to 2,010,000, while the cursor cost doubles. These are counts of rows from the arithmetic, not timings.

The nightly copy has one more need: it should not read everything every night. Give it `?updated_after=` with a sort on update time and id. Update times change, so a row can move while being paged. The partner should start each run a little before where the last one ended, and accept seeing some rows twice.

## Trade-offs

| Choice | One way | The other |
|---|---|---|
| Paging | Offset: page numbers, simple | Cursor: stable and fast when deep |
| Updates | `PUT`: repeatable, may erase new fields | `PATCH`: small, repeat may not be safe |
| Edits | No check: simple, loses updates | `If-Match`: extra read, no silent loss |
| Replies | Many small resources: cache well | Tailored replies: fewer round trips |
| Versioning | Never break: old design lingers | Versions: freedom, and code to keep alive |

The investment in compatibility grows with the number of callers you cannot reach.

## In real systems

**Stripe** publishes monthly API versions without breaking changes and keeps breaking changes for major releases [twice a year](https://docs.stripe.com/api/versioning). **GitHub** versions by date in a header, and a request without it gets an older fixed version, `2022-11-28`, not the newest ([version policy](https://docs.github.com/en/rest/about-the-rest-api/api-versions)). Both have callers they cannot update, which explains the care.

## Common mistakes

**Designing around database tables**, so that you cannot change your storage without changing your callers.

**Unbounded lists**: fine with 30 rows in testing, an outage with 3 million in production.

**Offsets for exports and sync jobs**, which lose rows where nobody is watching.

**Prose-only errors.** If a client must match an English sentence, you can never fix a typo.

**Treating documentation as the contract.** Clients depend on what the server actually does, including the order of a list nobody promised.

## Exercises

### 1. Name the resources

A library API must let members search books, reserve one, cancel a reservation, renew a loan and pay a fine. Give a method and address for each.

<details><summary>Solution</summary>

One good answer:

- `GET /books?title=...` searches.
- `POST /reservations` with the book id creates a reservation, `201`.
- `DELETE /reservations/55` cancels it. If history matters, `POST /reservations/55/cancel` keeps the record.
- `POST /loans/90/renew`: an action with rules (not if someone is waiting, then `409`). A repeat renews twice, so accept an idempotency key or send the due date you expect.
- `POST /fines/12/payments`: a payment is a thing with its own record. It needs an idempotency key.

</details>

### 2. Change without breaking

You must replace the field `"price": 12.5` with an amount in cents and a currency. You have partners you cannot force to update. Plan it.

<details><summary>Solution</summary>

1. Add `price_cents` and `currency` beside `price`, and fill all three. This is additive.
2. Accept both forms in requests. If both are sent and disagree, reject the request.
3. Document the new fields, mark the old one deprecated, and measure who still sends it. Who still *reads* it cannot be seen in your logs, so this needs a new version or a conversation.
4. Release a version without `price`. Old versions keep it.
5. Set a date, send `Deprecation` and `Sunset`, contact the remaining callers, then retire the old version.

A second currency is a change of meaning for any client that assumes the old one, so do not send other currencies to old versions.

</details>

### 3. Sort by two columns

Orders are sorted by `total`, largest first, and many share a total. The cursor stores only the last total, and the next page asks for totals **below** it. What goes wrong?

<details><summary>Solution</summary>

A page that ends inside a group of equal totals makes "below" skip the rest of the group. "Below or equal" would repeat rows, and with a group larger than a page it would never move on. Sort by total then id, store both, and ask for "total below *t*, or total equal to *t* and id below *i*".

</details>

## Check your understanding

```quiz
? A client creates an order with `POST /orders`. Which reply serves it best?
- `200` with the text "created" :: The client learns neither that a new resource exists nor where it is.
+ `201` with a `Location` field :: Yes. The status says something new exists, and the field says where.
- `202` with no body :: That says the work is not finished, and gives no way to follow it.
- `204` with the order in the body :: A 204 reply has no body.
@ methods and status codes

? A nightly job reads all orders with `limit` and `offset`. Orders are sorted newest first and are sometimes deleted while it runs. What can happen?
% Scenario
+ Some orders are never read :: Yes. Deleting a row above the position moves later rows up, so the next offset jumps over some.
- Some orders are read twice, and none are missed :: Repeats come from inserts above the position. Deletions cause the opposite.
- The job gets an error for the deleted rows :: The database just returns the rows now at those positions.
- Nothing, because each query is sorted :: Sorting fixes the order. It does not stop positions from moving between queries.
! What happens to everything below a row when it is removed?
@ paging

? Why should a client treat a page cursor as opaque?
- Because HTTPS encrypts it, so the client cannot read it :: HTTPS protects it on the way. The client still receives the text.
- Because decoding it would slow the client down too much :: Decoding a short string costs almost nothing.
- Because cursors expire after one request :: Nothing about cursors requires that.
+ So the server can change what is inside without breaking clients :: Right. Once a client builds or reads cursors, their format is part of the API.
@ paging

? Ben's `PATCH` returns `412`. What should his program do?
% Scenario
- Send exactly the same request again after waiting a short while :: The tag is still old, so the answer is still 412.
- Fetch the new ETag and resend the same body :: This overwrites the other person's change, which the check exists to prevent.
+ Read the order again and reapply or review the change :: Right. The change was based on data that is no longer current.
- Remove `If-Match` and resend :: The server may refuse, and if it accepts, the other change is lost.
@ concurrent edits

? A server compares the ETag, releases its lock, then writes. What is wrong?
% Debugging
- Nothing is wrong, since the comparison has already succeeded by then :: Its result can be out of date by the time of the write.
+ Another write can slip in between, and one update is lost :: Yes. The comparison and the write have to be one step.
- The client will receive `412` too often :: The fault lets through writes that should fail.
- The ETag will not change after the write :: It changes if the write updates the version. The trouble is the order of events.
@ concurrent edits

? Which change is most likely to break an existing client?
- Adding an optional query parameter that old clients never send :: Old clients do not send it and behave as before.
- Adding a new endpoint :: No old client calls it.
- Adding a field to a reply :: Safe if clients ignore unknown fields, as the documentation should require.
+ Starting to page a list that used to be complete :: Right. Old clients silently receive only the first page.
@ compatibility

? An export takes five minutes. What does `202 Accepted` promise?
+ Only that the request was taken on; it may still fail :: Yes. The outcome is learned from the status resource.
- That the export will succeed, although it may take several minutes :: The status is deliberately noncommittal.
- That the export is complete and ready to download :: That would be a success reply with the result.
- That the client may safely send the request again :: 202 says nothing about repeats. That needs an idempotency key.
@ long operations

? A team says their API is REST because it returns JSON over HTTP. Name two constraints of REST that this does not guarantee, and one of them that most APIs called REST leave out.
% Architecture analysis
= JSON over HTTP does not guarantee **statelessness** (the server might keep session state in memory), **cacheability** (replies may not say whether they can be reused), or a **uniform interface** (every call might be a `POST` to one address).

The part most often left out is **hypermedia as the engine of application state**: replies carrying links to the next possible actions, so that the client does not build addresses from documentation.
@ rest
```

## Summary

- Name **resources** with stable addresses and let methods say what is done. Choose status codes by what the caller should do, and send errors as **problem details**.
- **REST** is a set of constraints, and most APIs use part of it.
- **Offset** paging skips and repeats rows when data changes, and is slow when deep. A **cursor** remembers the last row.
- **ETag and If-Match** turn a silent lost update into a `412`. Long work gets **`202`** and a status resource.
- Add, do not alter. When you must break something, version it, measure who is left, and retire it with a date.

This style suits public APIs well. Between your own services, or for a screen that needs data from five places, other choices can fit better. [gRPC, RPC and GraphQL](https://sanoy24.github.io/system-design-academy-site/rpc-graphql/index.md) is next.

## Mastery checklist

```checklist
I can turn a set of requirements into resources, methods and status codes
I can explain what REST requires beyond JSON over HTTP
I can show how offset paging skips and repeats rows, and design a cursor
I can write a problem details reply that a program can act on
I can prevent a lost update with ETag and If-Match, including the atomic step
I can design a long-running operation with 202 and a status resource
I can classify a change as compatible or breaking and plan a retirement
I ran both programs and can explain each part of the output
```
