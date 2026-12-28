# API Gateways and Backend-for-Frontend

> What belongs in an API gateway and what does not: authentication at the edge, forged identity headers, combining answers, Backend-for-Frontend.

Source: https://sanoy24.github.io/system-design-academy-site/api-gateways/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Check at the gateway who is asking. Decide in the service that owns the data what they may do.

The shop's phone app is on a customer's handset, on a train. It wants to show a product page. It cannot look up your Pods, because it is outside your network. It should not know that the catalogue is now a separate service while orders and stock still live in one program, because next year that may change and old app versions will still be in people's pockets. And if it sends `X-User: ben`, nothing about that line proves it is Ben.

So the app gets one address. Behind it something decides where each request goes, who is asking and how often they may ask. That something is easy to add and easy to get badly wrong. This chapter is about what it should do, what it must not be trusted to do alone, and how much of the system should be allowed to depend on it.

## What you will learn

By the end of this chapter you should be able to:

- Tell an API gateway apart from a load balancer and a reverse proxy.
- Authenticate at the edge and explain why services must still authorise.
- Stop clients from forging identity headers or walking round the gateway.
- Combine several services' answers under one deadline, honestly reporting gaps.
- Decide what does not belong in a gateway, and who should own it.
- Choose between no gateway, one shared gateway and a Backend-for-Frontend.

It builds on [proxies and load balancers](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md) and [service communication](https://sanoy24.github.io/system-design-academy-site/service-communication/index.md).

## The front desk

A large office building has a front desk. A visitor does not need to know which floor accounts moved to. They ask at the desk. The desk checks their identity, gives them a badge, sends them the right way, and turns away someone who calls every five minutes.

The desk does not decide whether this visitor may open a particular filing cabinet. The person who keeps the cabinet does. And the desk is useless if there is an unlocked side door.

The comparison is weak in one way. A person at a desk recognises a face. A gateway sees only bytes that anybody can type.

## What an API gateway is

An **API gateway** is a server that stands between outside clients and your services, and handles each request according to what API is being asked for and who is asking. It is a [reverse proxy](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md) with more opinions.

| Component | Its main question |
|---|---|
| Reverse proxy | How do I receive this on the server's behalf? |
| Load balancer | Which **copy** of one service takes it? |
| API gateway | **Which service**, for **which caller**, under what limits? |

The borders are blurred. One product can do all three, and many gateways balance load too. Name the job, not the product.

```mermaid
flowchart TB
  A["Phone app"] --> G["API gateway"]
  G --> C["Catalogue service"]
  G --> S["Shop: orders and stock"]
  G --> R["Reviews service"]
```

1. The app sends `GET /orders/17` with proof of who the user is, to one public address.
2. The gateway ends TLS, checks the proof and applies limits.
3. It matches the path against its routes and picks the service.
4. It forwards a new request inward, adding who the user is, and returns the reply.

This chapter adds a small **reviews** service to the shop, so that there is something to combine.

### Routing

**Routing** maps a request to a service, usually by host name, path and method: `/products/*` to catalogue, `/orders/*` to the shop. This hides the split. If orders moves out of the shop program next year, a route changes and the app does not.

Routing also lets one path be served by old code for most users and new code for a few, which the [strangler pattern](https://sanoy24.github.io/system-design-academy-site/strangler/index.md) and [gradual releases](https://sanoy24.github.io/system-design-academy-site/safe-delivery/index.md) rely on.

The public paths become a [contract](https://sanoy24.github.io/system-design-academy-site/service-communication/index.md#contracts-between-services) that old app versions depend on for years. Do not let it mirror your internal service names, or renaming a service breaks phones.

## Who is calling?

**Authentication** establishes who the caller is. **Authorisation** decides what that caller may do. The gateway is a good place for the first and a poor place for all of the second.

The app usually sends a **token**: a short string issued at login, sent with each request. A common format is the **JWT** (JSON Web Token), a set of signed statements called **claims**. [Authentication and authorization](https://sanoy24.github.io/system-design-academy-site/auth/index.md) teaches how they are issued. A gateway that accepts one must check more than the signature:

| Check | Without it |
|---|---|
| Signature, with an accepted algorithm and key | Anybody can write any claim |
| Issuer (`iss`): who made it | A token from someone else's login passes |
| Audience (`aud`): who it is for | A token meant for the mail service works here |
| Expiry (`exp`) | A stolen token works for ever |

The JWT best-practice document requires [validating the issuer and, where one issuer serves several applications, the audience](https://www.rfc-editor.org/rfc/rfc8725.html), and the standard says a token [must not be accepted on or after its expiry time](https://www.rfc-editor.org/rfc/rfc7519.html).

With a shared-secret signature (**HMAC**), compare the expected and received values in **constant time**, meaning the time taken does not reveal how much matched. Python's [`hmac.compare_digest` exists for this](https://docs.python.org/3/library/hmac.html). Use a tested library for real tokens. Public-key signatures are usually the better fit, because then a service that only verifies cannot create tokens.

A token that passes all checks can still have been withdrawn: the user logged out a minute ago. Short lifetimes limit that, and [authentication](https://sanoy24.github.io/system-design-academy-site/auth/index.md) covers the alternatives.

### Why the service must still authorise

The gateway can check that the caller is Ana. It usually cannot know whether order 18 belongs to Ana, because that fact lives in the shop's data. If the gateway lets any signed-in user through and the shop trusts that, Ana reads Ben's orders by changing a number.

So divide the work. The **gateway** answers "is this a valid user, and may users use this route at all?" The **service** answers "may this user do this to this record?"

## Identity headers, and how they are forged

Once the gateway knows the user, it tells the service, often in a header such as `X-User: ana`. The service believes it. That belief is safe only if **nothing a client sends can reach the service under that name**.

The obvious code deletes `X-User` from the incoming request and adds its own. It has holes:

- **Case.** Header names are case-insensitive: `x-user` is the same header. A plain dictionary lookup misses it.
- **Repeats.** A header can appear twice. Code that removes the first one leaves the second.
- **Underscores.** `X_User` is a different name in HTTP. But some server interfaces turn names into variables: CGI, for one, [upper-cases them and replaces `-` with `_`](https://www.rfc-editor.org/rfc/rfc3875.txt), so `X-User` and `X_User` both become `HTTP_X_USER`. The service cannot tell which was which.

Defaults differ between proxies. nginx [drops client headers with underscores unless `underscores_in_headers` is on](https://nginx.org/en/docs/http/ngx_http_core_module.html), while Envoy's setting for them [defaults to `ALLOW`](https://www.envoyproxy.io/docs/envoy/latest/api-v3/config/core/v3/protocol.proto).

The sound method is an **allowlist**: build the onward request from nothing, copy only the headers you know the service needs, and set identity yourself. A **denylist**, which copies everything except known bad names, must be right about every spelling, for ever.

## Walking round the gateway

All of this protects nothing if a client, or a compromised program inside, can call the shop directly and send its own `X-User`. The header is only a sentence. The service needs a reason to believe who wrote it.

| Defence | What it does |
|---|---|
| Network rules | Only the gateway can open a connection to the service |
| [Mutual TLS](https://sanoy24.github.io/system-design-academy-site/service-communication/index.md#service-identity-and-mutual-tls) | The service accepts only the gateway's identity |
| Signed internal token | The user's identity is signed, so a forger cannot make one |

Network rules need checking. In Kubernetes, [by default all inbound connections to a Pod are allowed](https://kubernetes.io/docs/concepts/services-networking/network-policies/); a NetworkPolicy restricts them, and has no effect without a network plugin that enforces it.

Mutual TLS proves the caller is the gateway, or another allowed service. A signed internal token goes further: even a permitted but compromised service cannot invent a user, if only the gateway or the login service can sign. It costs verification in every service. In the program below, a shared secret in a header stands in for these. It is the weakest of them: it must travel on every request, any service that receives it could replay it, and it must be kept out of logs.

## Aggregation: one request out, several in

A product page needs the product, its stock and its reviews. Over a mobile network, three round trips are slow. **Aggregation** lets the app ask once; the gateway calls the three services, which are close by, and joins the answers.

```mermaid
flowchart TB
  G["Gateway, 1 s budget"] -->|parallel| C["Catalogue: required"]
  G -->|parallel| S["Stock: optional"]
  G -->|parallel| R["Reviews: optional"]
```

1. The gateway sets **one deadline** for the whole request, here 1 second.
2. It calls all three at once, giving each only the time that remains.
3. When all have answered, or the deadline arrives, it builds the page from what it has.
4. If a required part is missing, the request fails. If an optional part is missing, the reply **says which**.

Three details decide whether this is honest.

**One deadline, not one timeout per call.** Three calls in a row with 1-second timeouts can take 3 seconds. Parallel calls help only if they do not depend on each other. If stock needs a warehouse number from the catalogue, those two are a chain and share the budget.

**Unknown is not empty.** "No reviews" and "the review service did not answer" are different facts. If the gateway returns `[]` for both, the app tells customers a good product has no reviews. Worse, returning `0` for unknown stock says "sold out". Send `null` and name the missing part.

**Required or optional is a product decision.** A page without reviews is useful. A page without a price is not.

Availability follows. If all three are required and each is up 99.9% of the time, independently, the page is up about 99.7%. Making stock and reviews optional brings it back to about the catalogue's 99.9%, as far as the services are concerned.

## Protocol translation

Clients and services need not speak the same way. A gateway can accept HTTP with JSON outside and call [gRPC](https://sanoy24.github.io/system-design-academy-site/rpc-graphql/index.md#grpc) inside, or serve [gRPC-Web](https://sanoy24.github.io/system-design-academy-site/rpc-graphql/index.md#browsers-and-grpc-web) to browsers.

Translation is never perfect. Status codes must be mapped, field names and large integers may change form, and streaming may not fit at all. Decide the mapping deliberately: a "not found" turned into a `500` makes clients retry something that will never appear.

## Rate limiting at the edge

The gateway sees every outside request, so it can refuse a client that sends too many, usually with `429`, before any service does work. The algorithms are the subject of [rate limiting](https://sanoy24.github.io/system-design-academy-site/rate-limiting/index.md).

One point belongs here. You will run several copies of the gateway. If each counts in its own memory, a client limited to 10 a minute can get 10 from **each**. Dividing the limit by the number of copies is wrong in the other direction when a client's requests all land on one copy. An exact limit needs a **shared counter**, for example in [Redis](https://sanoy24.github.io/system-design-academy-site/redis/index.md), which adds a network call and a new thing that can fail. Decide what happens then: refuse everything, or allow everything.

Managed products make similar trades. AWS says its API Gateway throttles and quotas are applied [on a best-effort basis and are targets, not guaranteed ceilings](https://docs.aws.amazon.com/apigateway/latest/developerguide/api-gateway-request-throttling.html).

## Retries at the edge

A gateway can retry a failed call. Two rules keep that from hurting.

First, **retries multiply**. If the gateway makes 2 attempts and the service behind makes 3 to its database, one request can cause 6 queries, or 18 if the app also tries 3 times. [Service communication](https://sanoy24.github.io/system-design-academy-site/service-communication/index.md#deadlines-and-retries-across-hops) gave the rule: retry in one layer.

Second, **do not repeat a write unless it is safe**. A lost reply looks like a failure after the order was saved. Retry only reads, or writes that carry an [idempotency key](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#idempotency-keys) which the **service** stores. The gateway passes the key through unchanged and must not invent a new one per attempt.

## What does not belong in a gateway

A gateway is tempting, because a change there affects everything at once. Keep to work that is the same for many APIs.

| Belongs | Does not belong |
|---|---|
| TLS, routing, authentication | Who may refund which order |
| Rate limits, size limits, timeouts | Prices, discounts, tax |
| Request IDs, access logs, measurements | Multi-step workflows and compensation |
| Simple shape changes for one client | A database of its own business data |

A discount rule in the gateway is a rule in two places. Internal jobs that bypass the gateway will not apply it, and the team that owns pricing cannot change it alone.

### One point of failure, and one queue

Every request passes through, so a gateway that is down means the whole shop is down. Run at least two copies behind a [load balancer](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md), keep them stateless, and set limits so that one slow service cannot use up every connection; see [containing failure](https://sanoy24.github.io/system-design-academy-site/containing-failure/index.md). Copies do not protect against a **bad configuration**, which reaches all of them at once. Roll route changes out gradually and keep a fast way back.

The second single point is human. If one platform team must write every route, every service team waits in its queue, and you have rebuilt the shared release that [microservices](https://sanoy24.github.io/system-design-academy-site/microservices/index.md) were meant to remove. Let each team own its routes, in its own repository, with automatic checks that a change cannot capture another team's paths or skip authentication.

## Backend-for-Frontend

One API for every client gets pulled in all directions. The phone wants small replies and few calls. The web page wants more. Partners want stability for years.

A **Backend-for-Frontend** (**BFF**) is a separate backend for each kind of client, with the API that client needs. Sam Newman's description is that it is [tightly coupled to one user experience and typically maintained by the same team as the user interface](https://samnewman.io/patterns/architectural/bff/), and he quotes the guideline "one experience, one BFF".

```mermaid
flowchart TB
  M["Phone app"] --> MB["Mobile BFF"]
  W["Web page"] --> WB["Web BFF"]
  MB --> S["The same services"]
  WB --> S
```

1. Each client talks only to its own BFF.
2. Each BFF calls the shared services and shapes the result for its client.
3. The mobile team changes its BFF and app together, without asking the web team.

The pattern was named at SoundCloud. Phil Calçado, who worked there, recounts that their [generic public API made one screen need many requests and that changing it needed much coordination](https://philcalcado.com/2015/09/18/the_back_end_for_front_end_pattern_bff.html). He also reports the cost: code to fetch and merge data was copied across BFFs, which showed that a service was missing.

So the warning is precise. **Presentation** may be duplicated between BFFs. **Business rules and authorisation must not**, or they drift apart. When two BFFs hold the same rule, move it into a service below them.

A BFF can sit behind a shared gateway that does TLS and authentication, or do that work itself. [GraphQL](https://sanoy24.github.io/system-design-academy-site/rpc-graphql/index.md#graphql) is another answer to "clients want different shapes": one schema from which each client selects fields. It needs no backend per client, and brings its own work on query cost and caching.

## Choosing

| You have | Start with |
|---|---|
| One application, one or two clients | A reverse proxy or load balancer |
| Several services, clients with similar needs | One shared gateway |
| Clients with very different needs and their own teams | A BFF per experience |
| Only internal service-to-service calls | No gateway; see [service mesh](https://sanoy24.github.io/system-design-academy-site/service-communication/index.md#service-mesh) |

Buy or configure a gateway for the generic work. Write code, a BFF, for the part that is shaped by one client.

### Kubernetes: Ingress and Gateway API

In Kubernetes the entrance is configured with resources. The older **Ingress** API is [frozen: it stays available, gets no new features, and the project recommends Gateway API instead](https://kubernetes.io/docs/concepts/services-networking/ingress/). The popular **Ingress NGINX** controller, a different thing from the API, was [retired in March 2026, with no further releases or security fixes after that](https://kubernetes.io/blog/2025/11/11/ingress-nginx-retirement/), and [its repository](https://github.com/kubernetes/ingress-nginx) is archived. Existing installations keep running, which is exactly why they are easy to forget.

**Gateway API** is an [add-on with resources such as `GatewayClass`, `Gateway` and `HTTPRoute`](https://kubernetes.io/docs/concepts/services-networking/gateway/): the first names the implementation, the second is the entrance, and routes attach to it, so that a platform team can own the entrance and application teams their routes. Despite its name, it describes traffic routing. Whether you also get token checks or rate limits depends on the implementation.

## Build it

### A gateway that routes, checks and combines

Save this as `gateway.py`. It starts a gateway and three small HTTP services on four local ports. They run as threads of one program to keep it short, but they share no data: each learns about a request only from what arrives on its port. The `settings` switches let the story turn protections off.

```python
import base64, hashlib, hmac, json, os, threading, time
from concurrent.futures import ThreadPoolExecutor, wait
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORTS = {"gateway": 7277, "catalogue": 7278,
         "shop": 7279, "reviews": 7280}
TOKEN_KEY = b"example key of the login service"
GATEWAY_KEY = "example secret shared by gateway and shop"
ISSUER, AUDIENCE = "https://login.shop.test", "shop-api"
BUDGET = 1.0                     # seconds for one whole request
OWNERS = {"17": "ana", "18": "ben"}      # order -> customer
settings = {"allowlist": True, "check_key": True,
            "reviews": "ok"}


# ---------- tokens: simplified and signed, not real JWTs ----------
def sign(claims, key=TOKEN_KEY):
    body = base64.urlsafe_b64encode(json.dumps(claims).encode())
    mac = hmac.new(key, body, hashlib.sha256).hexdigest()
    return body.decode() + "." + mac


def token(sub, iss=ISSUER, aud=AUDIENCE, lasts=60):
    return sign({"sub": sub, "iss": iss, "aud": aud,
                 "exp": time.time() + lasts})


def check(value):
    """Return (user, None) or (None, reason)."""
    body, _, mac = value.partition(".")
    good = hmac.new(TOKEN_KEY, body.encode(), hashlib.sha256)
    expected = good.hexdigest().encode()
    if not hmac.compare_digest(mac.encode(), expected):
        return None, "bad signature"
    claims = json.loads(base64.urlsafe_b64decode(body))
    if claims["iss"] != ISSUER:
        return None, "wrong issuer"
    if claims["aud"] != AUDIENCE:
        return None, "wrong audience"
    if time.time() >= claims["exp"]:
        return None, "expired"
    return claims["sub"], None


# ---------- plumbing ----------
def send(service, path, headers=(), timeout=BUDGET):
    """One GET. headers is a list, so a name may appear twice."""
    c = HTTPConnection("127.0.0.1", PORTS[service], timeout=timeout)
    try:
        c.putrequest("GET", path)
        for name, value in headers:
            c.putheader(name, value)
        c.endheaders()
        reply = c.getresponse()
        return reply.status, json.loads(reply.read())
    finally:
        c.close()


def start(service, handle):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            status, body = handle(self.path, self.headers)
            data = json.dumps(body).encode()
            try:
                self.send_response(status)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            except OSError:
                pass             # the caller gave up and left

        def log_message(self, *args):
            pass

    ThreadingHTTPServer.allow_reuse_address = os.name != "nt"
    address = ("127.0.0.1", PORTS[service])
    server = ThreadingHTTPServer(address, Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


# ---------- the services behind the gateway ----------
def catalogue(path, headers):
    return 200, {"name": "Kettle", "price": 30}


def reviews(path, headers):
    if settings["reviews"] == "slow":
        time.sleep(2)
    return 200, []               # this product has no reviews yet


def cgi_user(headers):
    """Some servers turn X-User and X_User into HTTP_X_USER."""
    for name, value in headers.items():
        if name.upper().replace("-", "_") == "X_USER":
            return value         # the first one wins here
    return None


def shop(path, headers):
    if settings["check_key"]:
        sent = headers.get("X-Gateway-Key", "").encode()
        if not hmac.compare_digest(sent, GATEWAY_KEY.encode()):
            return 403, {"error": "not from the gateway"}
    if path.startswith("/stock/"):
        return 200, {"units": 7}
    user, order = cgi_user(headers), path.split("/")[-1]
    if OWNERS.get(order) != user:      # the shop still authorises
        return 403, {"error": f"{user} may not see order {order}"}
    return 200, {"order": order, "seen_user": user}


# ---------- the gateway ----------
def forwarded_headers(incoming, user):
    identity = [("X-User", user), ("X-Gateway-Key", GATEWAY_KEY)]
    if settings["allowlist"]:    # copy only what is known to be safe
        keep = [(n, v) for n, v in incoming.items()
                if n.lower() in ("accept", "accept-language")]
    else:                        # copy all except the known bad name
        keep = [(n, v) for n, v in incoming.items()
                if n.lower() not in ("x-user", "x-gateway-key",
                                     "authorization", "host")]
    return keep + identity


def product_page(product, headers):
    end = time.monotonic() + BUDGET
    pool = ThreadPoolExecutor(3)

    def ask(service, path):
        left = end - time.monotonic()
        extra = [("X-Deadline-Ms", str(int(left * 1000)))]
        status, body = send(service, path, headers + extra, left)
        if status != 200:
            raise OSError(f"status {status}")
        return body

    parts = {"product": ("catalogue", f"/products/{product}"),
             "stock": ("shop", f"/stock/{product}"),
             "reviews": ("reviews", f"/reviews/{product}")}
    calls = {part: pool.submit(ask, *where)
             for part, where in parts.items()}
    wait(calls.values(), timeout=end - time.monotonic())
    pool.shutdown(wait=False)

    page, missing = {}, []
    for part, call in calls.items():
        if call.done() and call.exception() is None:
            page[part] = call.result()
        else:
            page[part] = None            # unknown, NOT empty or zero
            missing.append(part)
    if "product" in missing:             # no page without the product
        return 503, {"error": "catalogue unavailable"}
    return 200, page | {"missing": missing}


def gateway(path, headers):
    scheme, _, value = headers.get("Authorization", "").partition(" ")
    if scheme != "Bearer":
        return 401, {"error": "no token"}
    user, reason = check(value)
    if reason:
        return 401, {"error": reason}
    onward = forwarded_headers(headers, user)
    first, _, rest = path.strip("/").partition("/")
    if first == "product-page":
        return product_page(rest, onward)
    routes = {"products": "catalogue", "orders": "shop"}
    if first not in routes:
        return 404, {"error": "no route"}
    return send(routes[first], path, onward)


# ---------- the story ----------
def call(path, user_token=None, extra=(), service="gateway"):
    headers = list(extra)
    if user_token:
        headers.append(("Authorization", "Bearer " + user_token))
    status, body = send(service, path, headers, timeout=3)
    if "missing" in body:       # one part per line
        return "\n  ".join(
            [str(status)] + [f"  {k}: {json.dumps(v)}"
                             for k, v in body.items()])
    return f"{status} {json.dumps(body)}"


def show(what, result):
    print(f"{what}\n  {result}")


def main():
    for service, handle in [("gateway", gateway), ("shop", shop),
                            ("catalogue", catalogue)]:
        start(service, handle)
    review_server = start("reviews", reviews)
    ana = token("ana")

    print("== identity")
    show("no token", call("/orders/17"))
    show("ana reads her order", call("/orders/17", ana))
    show("ana reads ben's order", call("/orders/18", ana))
    for what, bad in [
        ("changed signature", ana[:-1] + "x"),
        ("expired", token("ana", lasts=-1)),
        ("for another service", token("ana", aud="mail-api")),
        ("another issuer", token("ana", iss="https://evil.test")),
    ]:
        show(what, call("/orders/17", bad))

    print("== spoofed headers: ana claims to be ben")
    forged = [("x-user", "ben"), ("X_User", "ben"),
              ("X_User", "ben")]
    settings["allowlist"] = False
    result = call("/orders/18", ana, forged)
    show("gateway removes X-User only", result)
    settings["allowlist"] = True
    result = call("/orders/18", ana, forged)
    show("gateway copies an allowlist", result)

    print("== going round the gateway")
    fake = [("X-User", "ben")]
    settings["check_key"] = False
    show("shop trusts the header",
         call("/orders/18", extra=fake, service="shop"))
    settings["check_key"] = True
    show("shop wants the gateway key",
         call("/orders/18", extra=fake, service="shop"))

    print("== product page, one deadline of 1 s")
    for what, state in [("all answer", "ok"),
                        ("reviews slow", "slow"),
                        ("reviews down", "down")]:
        settings["reviews"] = state
        if state == "down":
            review_server.shutdown()
            review_server.server_close()
        began = time.monotonic()
        result = call("/product-page/5", ana)
        in_time = time.monotonic() - began < 1.5
        show(f"{what} (under 1.5 s: {in_time})", result)


if __name__ == "__main__":
    main()
```

Run `python gateway.py`. It takes a few seconds:

```text
== identity
no token
  401 {"error": "no token"}
ana reads her order
  200 {"order": "17", "seen_user": "ana"}
ana reads ben's order
  403 {"error": "ana may not see order 18"}
changed signature
  401 {"error": "bad signature"}
expired
  401 {"error": "expired"}
for another service
  401 {"error": "wrong audience"}
another issuer
  401 {"error": "wrong issuer"}
== spoofed headers: ana claims to be ben
gateway removes X-User only
  200 {"order": "18", "seen_user": "ben"}
gateway copies an allowlist
  403 {"error": "ana may not see order 18"}
== going round the gateway
shop trusts the header
  200 {"order": "18", "seen_user": "ben"}
shop wants the gateway key
  403 {"error": "not from the gateway"}
== product page, one deadline of 1 s
all answer (under 1.5 s: True)
  200
    product: {"name": "Kettle", "price": 30}
    stock: {"units": 7}
    reviews: []
    missing: []
reviews slow (under 1.5 s: True)
  200
    product: {"name": "Kettle", "price": 30}
    stock: {"units": 7}
    reviews: null
    missing: ["reviews"]
reviews down (under 1.5 s: True)
  200
    product: {"name": "Kettle", "price": 30}
    stock: {"units": 7}
    reviews: null
    missing: ["reviews"]
```

Read the four parts.

**Identity.** Five bad requests are refused at the gateway and never reach a service. "Ana reads ben's order" passes the gateway, correctly, because Ana is a real user. The **shop** refuses it.

**Spoofed headers.** With a denylist, the gateway removed `x-user`, whatever its case, and still let `X_User: ben` through. The shop reads `X_User` and `X-User` as one name, took the first, and gave Ana Ben's order. With an allowlist none of the forgeries leave the gateway.

**Going round.** Calling the shop's port directly with `X-User: ben` works when the shop believes any header. Requiring the gateway key stops it.

**Product page.** Reviews that answer with none give `[]` and nothing missing. Reviews that are slow or down give `null` and are named. The page arrives within the budget in all three cases.

The program's limits: tokens are not real JWTs, there is one key, traffic is plain HTTP, only `GET` is handled, and a thread waiting on a slow service stays busy after the reply has gone. A real gateway also cancels that call and limits how many can wait. And if the shop is down, this gateway just drops the connection on `/orders/17`. A real one answers `502` when a service cannot be reached and `504` when it is too slow.

### Rate limits and repeated writes

Save this as `edge.py`. It is a simulation without a network.

```python
# Two things that go wrong at a gateway. A simulation: no network.

# ---------- 1. a rate limit on several copies ----------
LIMIT, COPIES, SENT = 10, 3, 60      # per client, in one minute


def passed(per_counter, choose, shared=False):
    counters = [0] * COPIES
    total = 0
    for i in range(SENT):
        c = 0 if shared else choose(i)
        if counters[c] < per_counter:
            counters[c] += 1
            total += 1
    return total


def in_turn(i):                      # requests spread over the copies
    return i % COPIES


def same_copy(i):                    # one long-lived connection
    return 0


print(f"limit {LIMIT}, {COPIES} gateway copies, {SENT} requests")
print(f"{'design':<22}{'spread':>8}{'one copy':>10}")
for name, per_counter, shared in [
    ("each counts to 10", LIMIT, False),
    ("each counts to 3", LIMIT // COPIES, False),
    ("one shared counter", LIMIT, True),
]:
    a = passed(per_counter, in_turn, shared)
    b = passed(per_counter, same_copy, shared)
    print(f"{name:<22}{a:>8}{b:>10}")


# ---------- 2. a retried write ----------
def place_order(attempts, key):
    orders, seen = [], set()
    for _ in range(attempts):
        if key is None or key not in seen:
            orders.append("kettle")  # the shop saves the order
            seen.add(key)
        # ...and the first reply is lost, so the gateway may try again
    return len(orders)


print("\nthe reply to the first POST is lost")
for name, attempts, key in [
    ("gateway does not retry", 1, None),
    ("gateway retries", 2, None),
    ("retries with same key", 2, "k-81"),
]:
    print(f"{name:<24}{place_order(attempts, key)} order(s) saved")
```

Run `python edge.py`:

```text
limit 10, 3 gateway copies, 60 requests
design                  spread  one copy
each counts to 10           30        10
each counts to 3             9         3
one shared counter          10        10

the reply to the first POST is lost
gateway does not retry  1 order(s) saved
gateway retries         2 order(s) saved
retries with same key   1 order(s) saved
```

The same "10 per minute" means 30, 10, 9 or 3 depending on how requests reach the copies and how they count. Only the shared counter gives 10 in both cases. In the second half, the key works because the shop remembers it. A real shop stores the key in the same transaction as the order.

## Worked example

The shop's product page is slow on phones. The app makes three requests one after another: product, stock, reviews. Example figures: each round trip over the mobile network costs 150 ms, and inside the data centre the services take 40 ms, 30 ms and 120 ms, plus about 1 ms of network.

**Today.** 3 × 150 + 40 + 30 + 120 = **640 ms**.

**Aggregated, one after another at the gateway.** One mobile round trip and three services in turn: 150 + 41 + 31 + 121 = **343 ms**.

**Aggregated, in parallel.** 150 + the slowest, 121 = **271 ms**.

**With a deadline.** Reviews sometimes take 2 s. Give the whole server-side work 300 ms. In a normal request nothing changes. In a bad one, the phone gets product and stock after 450 ms in total, with `"missing": ["reviews"]`, and may ask for reviews separately.

**Is a gateway enough, or do we want a BFF?** The web team is happy with separate requests on fast connections and wants fields the phone does not. A mobile BFF owned by the app team holds this combined endpoint. A shared gateway in front keeps TLS, token checks and limits. Nobody writes pricing rules in either.

**What must be true before release?** The shop refuses calls that did not come from the gateway or BFF. Orders are authorised in the shop. Retries happen in one layer. The gateway has two copies, and a route change can be undone quickly.

## Trade-offs

| Choice | Gain | Cost |
|---|---|---|
| No gateway | Fewer parts and hops | Each service exposed, and repeats the work |
| One shared gateway | One place for edge rules | A shared failure point and possible queue |
| BFF per client | Each client's API fits it | More services, some duplication |
| Aggregation | Fewer client round trips | Partial failure handled at the edge |
| Shared rate counters | Accurate limits | A call and a dependency per request |

The simplest sound choice is often enough. A monolith with a load balancer in front needs no API gateway: it can check tokens itself.

## In real systems

**SoundCloud** wrote in 2021 that it ran dozens of BFFs, which [provide gateway duties such as rate limiting, authentication, header sanitisation and cache control, with all external traffic passing through one](https://developers.soundcloud.com/blog/service-architecture-1). The same post describes feature logic drifting into BFFs and being duplicated with inconsistent results, most seriously for authorisation rules.

**Netflix Zuul** is the company's open-source [application gateway, for dynamic routing, monitoring, resiliency and security](https://github.com/Netflix/zuul).

**AWS API Gateway** can check JWTs itself for HTTP APIs, [matching the issuer and audience and requiring an expiry after the current time](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-jwt-authorizer.html). The same page notes that public keys can be cached for up to two hours, so plan key rotation with that in mind. An HTTP API also has a [maximum integration timeout of 30 seconds](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-quotas.html), which decides how long work may take before it needs an [asynchronous design](https://sanoy24.github.io/system-design-academy-site/async-communication/index.md#answering-when-the-work-is-not-finished).

**Kubernetes** users have Gateway API for the entrance, with many implementations to choose from.

## Common mistakes

**Trusting identity headers.** Any client can type one. Build onward requests from an allowlist, and make services reject callers that are not the gateway.

**Authorising only at the edge.** Every signed-in user can then read every record whose number they can guess.

**Checking the signature and nothing else.** A real token for another service, or an old one, is accepted.

**One timeout per call.** The total grows with the number of calls, and the client gives up while the gateway works on.

**Returning an empty list for a failed call.** Users and programs act on a lie.

**Retrying writes at the edge.** A lost reply becomes two orders.

**Counting rate limits in each copy** and believing the number.

**Putting business rules in the gateway.** It becomes a monolith that owns no data and that everyone must queue to change.

## Exercises

### 1. Which component?

For each need, name a load balancer, an API gateway or a BFF. (a) Spread requests over 8 identical catalogue instances. (b) Refuse calls without a valid token and send `/orders` to the shop. (c) Give the TV app one reply shaped for its home screen.

<details><summary>Solution</summary>

- **(a)** A load balancer: a choice between copies of one service.
- **(b)** An API gateway: identity and routing by API.
- **(c)** A BFF owned by the TV team, or an aggregation route if the need is tiny and stable.

</details>

### 2. Forge it

In `gateway.py`, the allowlist copies `accept` and `accept-language`. A developer adds `x-user-region` using `n.lower().startswith("x-user")`. What can a client now do? Fix it.

<details><summary>Solution</summary>

A prefix test admits every name that starts with `x-user`, including `X-User` itself. It is copied before the gateway's own `X-User`, and this shop takes the first. The client chooses the identity again. An allowlist must match **whole names**:

`if n.lower() in ("accept", "accept-language", "x-user-region")`

Also ask whether a client should set its own region at all, if anything important depends on it.

</details>

### 3. Change the product page

In `gateway.py`, make `catalogue` sleep 2 seconds. Predict the status and the time. Then explain why returning the stock and reviews alone would be wrong.

<details><summary>Solution</summary>

Add `time.sleep(2)` as the first line of `catalogue`. The product page returns **503** with "catalogue unavailable" after about 1 second, the budget, not 2. The catalogue is required: a page with stock and reviews but no name or price is not a product page, and a `200` would tell the app, and any cache, that this is a good answer.

</details>

### 4. Add up the limits

A gateway has 4 copies. Each allows 100 requests a minute per client, counted locally. A client opens many connections spread evenly. What can it send? What if the autoscaler adds 4 copies?

<details><summary>Solution</summary>

4 × 100 = **400** a minute, and **800** after scaling out. The real limit moves with the number of copies, and it rises during the traffic peaks when you least want it to. Use a shared counter, or accept and document a rough limit that only stops extreme abuse, with a tighter check in the service that needs one.

</details>

### 5. Design challenge: partners, phones and web

A company sells through a web shop, a phone app and 30 partner companies that call its API. Partners need stable versions for two years. The app and web change weekly. There are six services. Design the entrance.

<details><summary>Solution</summary>

One reasonable design: a shared gateway for TLS, routing, token checks and limits. Behind it, a **web BFF** and a **mobile BFF**, each owned by its client team and changed freely with its client. A separate **partner API**, versioned and documented, owned by a team that guards compatibility, with per-partner limits and keys.

Services authorise every record themselves, so that a partner sees only its own orders whichever door it used. Services accept calls only from known identities. Shared rules live in services, never in the three front layers. Run the gateway redundantly, release its routes gradually, and measure each front separately.

If one small team builds web and app, start with one BFF for both and split when their needs diverge.

</details>

## Check your understanding

```quiz
? Which job is particular to an API gateway, compared with a plain load balancer?
- Sending requests only to instances that are healthy :: Load balancers do this too.
+ Choosing a service according to the API and caller :: Yes. A balancer chooses between copies of one service.
- Keeping TCP connections open to the backend servers :: Proxies of many kinds do this.
- Spreading requests so that no single copy is overloaded :: That is the classic balancing job.
@ gateway and load balancer

? The gateway verified Ana's token. She requests Ben's order. Where must this be refused?
% Design
- In the phone app, which should not show the link :: A client can be changed to send anything.
+ In the service that holds the order :: Right. Only it knows who owns the record.
- Nowhere, since her token has already been checked :: Being a real user does not give access to every record.
- In the load balancer in front of the gateway :: It knows nothing about orders or ownership.
@ authorisation

? A gateway deletes the header `X-User` and adds its own. A client sends `X_User`. Why might that matter?
% Debugging
- HTTP treats the two names as the same header :: In HTTP they are different names.
- The underscore makes the request fail to parse :: It is accepted by many servers.
+ The server behind may map both to one name :: Yes. CGI-style mapping turns `-` into `_`.
- TLS removes hyphens from header names in transit :: TLS does not change the data it carries.
@ header spoofing

? Which statement about a token with a valid signature is correct?
- It is certainly meant for this service :: That needs the audience check.
- It cannot have expired :: A signature stays valid after the expiry time.
+ Issuer, audience and expiry still need checking :: Right. The signature shows only that the holder of a key wrote these claims.
- The user cannot have logged out since :: A signed token can be withdrawn without its signature changing.
@ tokens

? Reviews time out while building a product page. What should the reply contain?
% Judgement
- An empty list of reviews and nothing else :: This claims there are no reviews, which is not known.
- An error for the whole page, always :: Reviews are optional for a product page.
+ The page, with reviews marked as unavailable :: Yes. The client can show the rest and say what is missing.
- Nothing until reviews eventually answer :: One slow optional part would then stall every page.
@ partial failure

? Three sequential calls each get a 1 second timeout. The client waits 1.5 seconds. What is the problem?
- Timeouts cannot be used at a gateway :: They should be.
+ The total can reach 3 seconds, after the client left :: Right. Use one deadline and give each call what remains.
- Sequential calls are forbidden by HTTP :: HTTP says nothing of the kind.
- Every call will fail after 0.5 seconds :: Each call has its own full second here, which is the trouble.
@ deadlines

? A client is limited to 10 requests a minute. Three gateway copies each count in their own memory and traffic is spread evenly. How many get through?
- 10, since the limit is 10 :: No copy knows about the others.
- 3, since the limit is split :: Nothing here splits it.
+ 30 :: Yes, 10 at each copy.
- 60, however many are sent :: Each copy stops at its own 10.
@ rate limiting

? Why should the BFF for a phone app usually be owned by the app's team?
= The BFF's API exists to serve that one user experience, so it changes when the app changes. One team can change and release both without waiting for another. Shared business rules should still live in services below, so they are not copied between BFFs.
! Who has to release together?
@ BFF
% Short answer

? Which belongs least in a gateway?
- Ending TLS :: A normal edge job.
- A request size limit :: A generic protection for every API.
+ The rule for who gets a discount :: Right. It is a business rule that the owning service must apply.
- Adding a request ID :: A cross-cutting task that helps tracing.
@ what does not belong

? Name two ways to stop clients from bypassing the gateway and forging identity, and one limit of each.
= For example: network rules that allow only the gateway to connect (they must actually be enforced, and do not help against a compromised program that is allowed in); mutual TLS with the gateway's identity (certificates to issue and rotate); a signed internal token (every service must verify it, and the signing key must be protected).
@ bypass
% Short answer
```

## Summary

- An **API gateway** gives outside clients one address and decides by **API and caller**: routing, authentication, limits, translation.
- **Authenticate at the edge, authorise in the service** that owns the data. Check signature, **issuer, audience and expiry**.
- Build onward requests from an **allowlist**, and give services a reason to believe the gateway: network rules, **mTLS** or a signed token.
- **Aggregation** needs one **deadline**, parallel calls where possible, and replies that say what is **missing**.
- Retry in one layer, never repeat a write without a key, and remember that local counters multiply rate limits.
- Keep business rules out. The gateway is a shared point of failure and can become a team queue.
- A **Backend-for-Frontend** gives each experience its own backend, owned with its client.

The gateway lets the outside world see one shop. Inside, the catalogue now keeps its own data, while orders still need product names and prices that they no longer own. Who owns which data, and what happens to a change that spans two databases, is the subject of [data ownership across services](https://sanoy24.github.io/system-design-academy-site/service-data/index.md).

## Mastery checklist

```checklist
I can say what an API gateway decides that a load balancer does not.
I can list the checks a token needs besides its signature.
I can explain why authentication at the edge does not replace authorisation.
I can forward identity so that no client header can imitate it.
I can say what stops a caller from going round the gateway.
I can aggregate under one deadline and report missing parts honestly.
I can work out what a per-copy rate limit really allows.
I can choose between one gateway and a BFF, and say who owns it.
```
