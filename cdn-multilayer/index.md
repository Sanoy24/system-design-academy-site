# CDNs and Multi-Layer Caching

> Follow a request through the layers of a CDN. Set Cache-Control, ETag and Vary correctly, choose between purging and versioned URLs, avoid data leaks.

Source: https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> You cannot call back a copy from somebody's browser. Give changed content a new address instead.

A company publishes a new logo at noon. At three, some customers still see the old one. Support says "clear your browser cache". Some do, and still see it. The developers purge the content delivery network, and a few still see it an hour later.

Between your server and a person's screen there may be five or six caches. You run some of them, you rent some, and one is inside a device you will never touch. Each decides for itself whether to ask you again, using a few lines of text that you sent along with the response, perhaps weeks ago.

This chapter is about those lines, the caches that read them, and what happens when they are wrong. Wrong can mean slow, out of date, or one customer's account shown to another.

## What you will learn

By the end of this chapter you should be able to:

- Explain what a **CDN** is and follow a request through its layers.
- Set `Cache-Control`, `ETag` and `Vary` so that each kind of response is cached correctly.
- Explain freshness, age, revalidation, stale-while-revalidate and heuristic caching.
- Choose between purging and versioned URLs.
- Recognise the ways a shared cache leaks private data, and prevent them.
- Combine the layers from browser to database, and debug which one answered.

You need [distributed caching](https://sanoy24.github.io/system-design-academy-site/distributed-caching/index.md), [reverse proxies](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md), [HTTP](https://sanoy24.github.io/system-design-academy-site/http/index.md) and [DNS](https://sanoy24.github.io/system-design-academy-site/dns/index.md).

## Start with a newspaper

A newspaper is printed once and delivered to shops all over the country. You buy it two streets away, not at the printing works. That is fast, and the works is not crowded.

It has two weaknesses. A mistake that has been printed is in ten thousand shops, and correcting it means collecting every copy. And the copies at people's homes cannot be collected at all. The printed date is all a reader has to judge how old the news is.

On the web the date is replaced by rules sent with each copy: how long it may be used, and how to check whether it is still right.

## Private and shared caches

HTTP caching is defined in [RFC 9111](https://www.rfc-editor.org/rfc/rfc9111.html). It separates two kinds of cache, and the difference matters for safety.

- A **private cache** serves one user. The cache inside a browser is one.
- A **shared cache** serves many users. A reverse proxy or a CDN is one. What it stores for one person it may give to the next.

The server that has the real content is the **origin**.

## CDNs

A **content delivery network (CDN)** is a set of cache servers in many places, run so that users are served from one near them. Each place is a **point of presence (PoP)**, and the servers that face users are **edge** servers. A user is led to a near one by [DNS](https://sanoy24.github.io/system-design-academy-site/dns/index.md) answers or by **anycast**, where many places share one network address.

```mermaid
flowchart TB
  U["User"] --> E["Edge<br/>near the user"]
  E -->|miss| S["Shield<br/>one middle tier"]
  S -->|miss| O["Origin<br/>your servers"]
```

1. The browser connects to a nearby edge. The TLS connection ends there, so the handshake is short.
2. If the edge holds a fresh copy, it answers. Your servers never hear of the request.
3. If not, it asks a **shield**: one chosen cache between all the edges and the origin.
4. Only if the shield also misses does the request reach the origin.

The shield matters because each PoP has its own cache. With 200 PoPs, a new or purged file can be requested from the origin up to 200 times. With a shield, all of them ask one place, which can collapse them into one request. Amazon calls this [Origin Shield](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/origin-shield.html); Cloudflare calls its hierarchy [Tiered Cache](https://developers.cloudflare.com/cache/how-to/tiered-cache/). The price is one more hop on a miss.

Even responses that cannot be cached often go through a CDN, for the near TLS handshake, kept-open connections to the origin, and filtering of hostile traffic.

### Pull and push

In a **pull** CDN, the edge fetches from the origin when first asked, as in the diagram. You upload nothing, and the first visitor in each place pays the delay. In a **push** setup, you upload files to the CDN's storage in advance. That suits large releases whose timing you know, and leaves you to manage what is stored. Most websites use pull.

### The cache key

A cache files each response under a **cache key**, usually built from the method, host, path and query string. Two requests with the same key get the same answer.

Everything that changes the response must be in the key, or else the response must not be shared. In the other direction, everything in the key that does *not* change the response splits the cache: tracking parameters such as `?ref=mail42` can give each visitor a private copy and a hit ratio near zero. Most CDNs let you choose which parameters and headers count.

A header that is **not** in the key but **does** change the response opens an attack called **web cache poisoning**. An attacker sends a crafted header, the origin echoes it into the page, and the cache serves that page [to everyone else](https://portswigger.net/web-security/web-cache-poisoning). Do not build responses from headers your key ignores.

## The headers that control caching

### Freshness: Cache-Control

A stored response is **fresh** for a period, and while it is fresh the cache may use it without asking anyone. After that it is **stale**.

```text
Cache-Control: public, max-age=60, s-maxage=600
```

| Directive | Meaning for a response |
|---|---|
| `max-age=N` | Fresh for N seconds |
| `s-maxage=N` | For shared caches: replaces `max-age`, and never serve stale |
| `public` | Shared caches may store it |
| `private` | Shared caches must not store it |
| `no-store` | No cache may store it |
| `no-cache` | May store, must check with the origin before each use |
| `must-revalidate` | Once stale, never use without checking |
| `immutable` | Will not change while fresh |

The names mislead in one place. **`no-cache` does not mean "do not cache".** It means "keep it, but ask me every time". To keep something out of caches, use `no-store`. RFC 9111 also warns that `no-store` is [not a reliable or sufficient mechanism for privacy](https://www.rfc-editor.org/rfc/rfc9111.html#section-5.2.2.5): it instructs well-behaved caches, and cannot force a bad one.

`immutable` comes from [RFC 8246](https://www.rfc-editor.org/rfc/rfc8246.html). It tells a browser that it need not check the file even when the user reloads. Not every browser or cache acts on it.

`Expires` is the older way to give an end time. `max-age` takes priority over it.

### Age

A shared cache adds an **`Age`** header: the estimated seconds since the response was generated or last checked at the origin. The next cache counts it. A response with `max-age=600` that arrives with `Age: 500` has 100 seconds left, not 600. So HTTP caches in a chain do not simply add their lifetimes together.

This has a side effect. With `max-age=30, s-maxage=300`, a CDN may hand out a copy that is already 200 seconds old. To the browser it is past its 30 seconds on arrival, so the browser checks again at its next use. That is safe, but the browser cache then saves less than the header suggests.

### Heuristic freshness: silence is not "no"

If a response gives no lifetime at all, a cache [may still keep it and guess one](https://www.rfc-editor.org/rfc/rfc9111.html#section-4.2.2), for status codes such as 200 that allow it. The RFC suggests no more than a fraction of the time since `Last-Modified`, typically 10%. A file last changed 100 days ago might be reused for 10 days.

So **say what you want on every response**. No header is not the same as no caching.

### Revalidation: ETag and 304

When a copy goes stale, it is often still right. The cache can ask "has it changed?" and receive only a short answer.

```mermaid
sequenceDiagram
  participant C as Cache
  participant O as Origin
  C->>O: GET /product
  O-->>C: 200, ETag "1", body
  Note over C: copy goes stale
  C->>O: GET, If-None-Match "1"
  O-->>C: 304 Not Modified
  Note over C: fresh again, same body
```

1. The origin sends the response with an **`ETag`**, a label that changes when the content changes. You met it in [API design](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md).
2. When the copy is stale, the cache sends the label back in `If-None-Match`.
3. If it still matches, the origin answers [`304 Not Modified`](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.4.5) with no body, and the copy is fresh again.
4. If not, it answers `200` with the new content.

`Last-Modified` with `If-Modified-Since` works the same way, with a one-second resolution. Revalidation saves bandwidth, **not the round trip**, and the origin still does work unless making the label is cheap.

Two practical points. A label that differs between your servers, for example one based on a file's local time, makes every revalidation fail behind a load balancer. And an ETag written `W/"..."` is **weak**: it means "the same for practical purposes", not byte for byte.

### Vary

One address may have several forms: compressed or not, English or French. **`Vary`** names the request headers that the response depended on, and the cache may reuse a copy only for requests where those headers match.

```text
Vary: Accept-Encoding, Accept-Language
```

Each distinct value makes another copy. `Vary: User-Agent` or `Vary: Cookie` can produce so many that the cache is useless, and `Vary: *` means never reuse. CDNs do not all honour `Vary`: Cloudflare, for example, [ignores it by default](https://developers.cloudflare.com/cache/concepts/cache-control/) except for `Accept-Encoding` unless you configure more. Check yours before relying on it for correctness.

### Serving stale

[RFC 5861](https://www.rfc-editor.org/rfc/rfc5861.html) adds two directives:

```text
Cache-Control: max-age=60, stale-while-revalidate=300
```

With **`stale-while-revalidate`**, for 300 seconds after going stale the cache may answer at once with the old copy and check in the background. Nobody waits. **`stale-if-error`** allows the old copy when the origin fails. These are the [serve stale](https://sanoy24.github.io/system-design-academy-site/distributed-caching/index.md#serve-stale) idea written as headers. The person who triggers a refresh still receives the old copy.

There is a trap. `s-maxage`, like `must-revalidate`, also [forbids a shared cache to serve a stale copy](https://www.rfc-editor.org/rfc/rfc9111.html#section-5.2.2.10) before checking it. Cloudflare follows this and documents that [`s-maxage` disables `stale-while-revalidate`](https://developers.cloudflare.com/cache/concepts/cache-control/). Vercel's CDN does the opposite and [recommends the two together](https://vercel.com/docs/caching/cache-control-headers). So read your CDN's page, and test what it does. Using `max-age` with `stale-while-revalidate` avoids the conflict.

## Purging and versioned URLs

A **purge** tells a CDN to drop copies before they expire: by address, by a tag you attached to responses, by prefix, or everything. Products differ in which they offer, how fast they are, and how often you may call them ([Cloudflare's options](https://developers.cloudflare.com/cache/how-to/purge-cache/), for example).

A purge **cannot reach browsers**. RFC 9111 makes a cache drop its own copy of an address when a successful `POST`, `PUT` or `DELETE` [passes through it](https://www.rfc-editor.org/rfc/rfc9111.html#section-4.4), and that affects only the caches on that path. A browser that was told `max-age=86400` will not ask you for a day.

The way out is to change the address when the content changes. A **versioned URL** contains a version or a hash of the content:

```text
/assets/app.3f2a9c.js      Cache-Control: max-age=31536000, immutable
/index.html                Cache-Control: no-cache
```

The file under one name never changes, so it can be cached for a year. A new release has new names. The small HTML page that names them is checked every time. No purge is needed, and old and new pages each get matching files. Keep the old files available for a while, because open pages still ask for them.

This is the [versioned key](https://sanoy24.github.io/system-design-academy-site/invalidation-consistency/index.md#by-versioned-key) again, and it works here because something fresh, the HTML, carries the current version.

## What must never be cached publicly

Treat a shared cache as something that will hand your response to a stranger.

Never let a shared cache store: pages or API answers that depend on who is asking, responses that set a session cookie, tokens, password reset pages, and anything about a person. Send `Cache-Control: private, no-store` on them.

How it goes wrong:

1. **A personal response marked public**, often by one rule applied to the whole site.
2. **A CDN rule that overrides your headers**, such as "cache everything under this path for an hour". Cloudflare by default does not cache a response marked `private` or `no-store`, or one with `Set-Cookie`, but [an Edge Cache TTL rule can override](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/) the origin's headers.
3. **A key that ignores the login.** nginx's [default cache key](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_cache_key) is the scheme, the backend name from `proxy_pass` and the path with its query. It holds no cookie, and not the host name the visitor typed.
4. **Web cache deception.**

RFC 9111 forbids a shared cache to reuse a response to a request with an `Authorization` header unless the response [explicitly allows it](https://www.rfc-editor.org/rfc/rfc9111.html#section-3.5) (`public`, `s-maxage` or `must-revalidate`). That protects token-based APIs from conforming caches. It does **nothing for cookies**, which are how most websites know their users.

### Web cache deception

Many CDNs cache by file extension: `.css`, `.js`, `.jpg` are assumed to be public. Cloudflare, for instance, [decides by extension by default](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/) and does not cache HTML. Suppose your application is forgiving and serves the account page for `/account/anything`.

1. The attacker sends the victim a link to `/account/x.css`.
2. The victim, logged in, opens it. The origin ignores the extra part and returns **their account page**.
3. The cache sees `.css` and stores it.
4. The attacker requests the same address and receives the victim's page.

The flaw is that the cache and the origin [read the same URL differently](https://portswigger.net/web-security/web-cache-deception). Defences, together: return `404` for paths that do not exist; send `private, no-store` on personal pages and make sure the CDN obeys it; and cache by the response's real content type, which Cloudflare offers as [Cache Deception Armor](https://developers.cloudflare.com/cache/cache-security/cache-deception-armor/). You will reproduce the attack below on your own machine.

### On the user's device

A private cache is still a file on a computer that may be shared. Use `no-store` for sensitive pages. After logout you may send [`Clear-Site-Data: "cache"`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Clear-Site-Data) over HTTPS, and browsers differ in what exactly they clear, so it is an extra, not the protection.

Browsers also differ in when they reuse a stored page, for example on the Back button, where [`max-age` does not guarantee a new check](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cache-Control). Test security behaviour in the browsers you support.

## Dynamic content

"Dynamic" does not mean uncacheable.

- **Split the page.** Cache the shared shell for long, and fetch the personal parts with separate `private` requests.
- **Cache for a very short time.** One second on a public page asked for 5,000 times a second turns 5,000 origin requests into about one per second per cache, if the cache also [collapses](https://sanoy24.github.io/system-design-academy-site/distributed-caching/index.md#single-flight) simultaneous misses.
- **Revalidate**, so that unchanged answers are small.

**GraphQL** usually sends queries with `POST`, which shared caches generally do not serve from store. With **persisted queries**, the client sends a short hash that stands for the query, in a `GET`. In Apollo's [automatic persisted queries](https://www.apollographql.com/docs/apollo-server/performance/apq), a server that does not know the hash says so, and the client sends the full query once. Caches can then work on the URL, and the response still needs correct headers: a query for "my orders" is as private as any other. The automatic form registers any query a client sends, so do not treat it as a list of permitted queries.

## Build it

An origin and a small shared cache, standard library only. The cache handles only the parts of RFC 9111 that the demonstration needs: it is for learning, not for use.

### The origin

Save as `origin.py`:

```python
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

product = {"price": 30, "version": 1}
NAMES = {"en": "kettle", "fr": "bouilloire"}

class Origin(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/assets/app.3f2a.js":
            return self.reply(200, "console.log('v1')", {
                "Cache-Control":
                    "public, max-age=31536000, immutable"})
        if self.path == "/product":
            language = self.headers.get("Accept-Language", "en")
            language = "fr" if language.startswith("fr") else "en"
            headers = {
                "Cache-Control": "public, max-age=3, "
                                 "stale-while-revalidate=30",
                "ETag": f'"{product["version"]}-{language}"',
                "Vary": "Accept-Language"}
            if self.headers.get("If-None-Match") == headers["ETag"]:
                return self.reply(304, "", headers)
            text = f"{NAMES[language]} {product['price']} EUR"
            return self.reply(200, text, headers)
        if self.path.startswith("/account"):     # too generous
            cookie = self.headers.get("Cookie", "")
            user = cookie.removeprefix("user=") or "nobody"
            return self.reply(200, f"account of {user}",
                              {"Cache-Control": "private, no-store"})
        self.reply(404, "not found", {})

    def do_POST(self):                           # a new price
        size = int(self.headers.get("Content-Length", 0))
        product["price"] = int(self.rfile.read(size))
        product["version"] += 1
        self.reply(200, "saved", {})

    def reply(self, status, text, headers):
        body = (text + "\n").encode() if text else b""
        self.send_response(status)
        for name, value in headers.items():
            self.send_header(name, value)
        if status != 304:
            self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        tag = self.headers.get("If-None-Match")
        note = f" if-none-match {tag}" if tag else ""
        print(f"origin: {self.command} {self.path}{note} -> {args[2]}",
              flush=True)

ThreadingHTTPServer(("127.0.0.1", 17741), Origin).serve_forever()
```

It has four things to notice: a versioned script marked `immutable`; a product with a short lifetime, an `ETag` and `Vary`; an account page that wrongly answers for any path starting with `/account`; and a `POST` that changes the price.

### The shared cache

Save as `edge.py`:

```python
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ORIGIN = "http://127.0.0.1:17741"
BY_EXTENSION = "--by-extension" in sys.argv      # a risky rule
store, lock = {}, threading.Lock()         # path -> list of copies
COPIED = ("Content-Type", "Cache-Control", "ETag", "Vary")

def directives(text):
    pairs = (part.strip().partition("=") for part in text.split(","))
    return {name.lower(): value for name, _, value in pairs if name}

def fetch(path, headers, data=None):
    request = urllib.request.Request(ORIGIN + path, data, headers)
    try:
        with urllib.request.urlopen(request, timeout=5) as reply:
            return reply.status, reply.headers, reply.read()
    except urllib.error.HTTPError as error:      # includes 304
        return error.code, error.headers, error.read()

def lifetime(path, asked, status, got):
    """(fresh seconds, stale-while-revalidate), or None: keep out."""
    if status != 200:
        return None
    if BY_EXTENSION and path.endswith((".css", ".js", ".png")):
        return 60, 0                    # ignores what origin says
    rules = directives(got.get("Cache-Control", ""))
    if "private" in rules or "no-store" in rules:
        return None
    if "Set-Cookie" in got or "Authorization" in asked:
        return None
    age = rules.get("s-maxage", rules.get("max-age"))
    if age is None:
        return None
    stale = int(rules.get("stale-while-revalidate", 0))
    if {"no-cache", "must-revalidate", "s-maxage"} & rules.keys():
        stale = 0                       # must check before reuse
    return 0 if "no-cache" in rules else int(age), stale

def keep(path, asked, status, got, body):
    life = lifetime(path, asked, status, got)
    if life is None:
        return None
    names = [n.strip() for n in got.get("Vary", "").split(",") if n]
    copy = {"vary": {n: asked.get(n) for n in names}, "body": body,
            "headers": {n: got[n] for n in COPIED if n in got},
            "at": time.monotonic(), "life": life, "busy": False}
    with lock:
        others = [c for c in store.get(path, [])
                  if c["vary"] != copy["vary"]]
        store[path] = others + [copy]
    return copy

def revalidate(path, asked, copy):
    """Asks the origin whether the copy is still right."""
    headers = dict(asked)
    headers.pop("If-None-Match", None)
    if "ETag" in copy["headers"]:
        headers["If-None-Match"] = copy["headers"]["ETag"]
    status, got, body = fetch(path, headers)
    if status == 304:
        copy.update(at=time.monotonic(), busy=False)
        return "REVALIDATED", copy, 200, copy["headers"], copy["body"]
    new = keep(path, asked, status, got, body)
    if new is None:
        with lock:
            store.pop(path, None)
    shown = {n: got[n] for n in COPIED if n in got}
    return "MISS", new, status, shown, body

class Edge(BaseHTTPRequestHandler):
    def asked(self):
        wanted = ("Accept-Language", "Authorization", "Cookie",
                  "If-None-Match")
        return {n: self.headers[n] for n in wanted
                if n in self.headers}

    def do_GET(self):
        asked = self.asked()
        with lock:
            found = next((c for c in store.get(self.path, [])
                          if all(asked.get(n) == v
                                 for n, v in c["vary"].items())), None)
        if found is None:
            origin_asked = dict(asked)
            origin_asked.pop("If-None-Match", None)
            status, got, body = fetch(self.path, origin_asked)
            copy = keep(self.path, asked, status, got, body)
            headers = {n: got[n] for n in COPIED if n in got}
            label = "MISS" if copy else "PASS"
            return self.send(label, status, headers, body, 0)
        fresh, stale = found["life"]
        age = time.monotonic() - found["at"]
        if age < fresh:
            return self.send("HIT", 200, found["headers"],
                             found["body"], age)
        if age < fresh + stale:           # answer now, check later
            with lock:
                start, found["busy"] = not found["busy"], True
            self.send("STALE", 200, found["headers"],
                      found["body"], age)
            if start:
                job = threading.Thread(target=revalidate,
                                       args=(self.path, asked, found))
                job.start()
            return
        label, _, status, headers, body = revalidate(
            self.path, asked, found)
        self.send(label, status, headers, body, 0)

    def do_POST(self):
        size = int(self.headers.get("Content-Length", 0))
        status, _, body = fetch(self.path, self.asked(),
                                self.rfile.read(size))
        if status < 400:
            with lock:
                store.pop(self.path, None)
        self.send("PASS", status, {}, body, 0)

    def send(self, label, status, headers, body, age):
        tag = headers.get("ETag")
        if tag and self.headers.get("If-None-Match") == tag:
            status, body = 304, b""
        self.send_response(status)
        for name, value in headers.items():
            self.send_header(name, value)
        self.send_header("Age", str(int(age)))
        self.send_header("X-Cache", label)
        if status != 304:
            self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass

ThreadingHTTPServer(("127.0.0.1", 17742), Edge).serve_forever()
```

- `lifetime` is the decision to store. It refuses `private`, `no-store`, cookies being set and authorized requests, and anything with no stated lifetime. (A real cache may guess one.)
- `keep` files a copy under the path, with the request headers named by `Vary`.
- `do_GET` answers from a fresh copy (`HIT`), from a stale one while checking (`STALE`), or by asking the origin.
- `--by-extension` switches on the dangerous rule.

### Run it

Start `python origin.py` in one terminal and `python edge.py` in a second. In a third, save a file named `w.txt` with exactly this line. It tells `curl` to add the status, the cache's verdict and the age after each body (`%header{...}` needs curl 7.84 or later):

```text
  [%{http_code} %header{x-cache}, age %header{age}]\n
```

In Windows PowerShell type `curl.exe` wherever these commands say `curl`, and in the command with `If-None-Match` write `\"1-en\"`, because PowerShell 5.1 removes plain inner quotes. Dates and ages will differ on your machine.

**A miss, then a hit.** `-i` shows the headers:

```bash
curl -s -i 127.0.0.1:17742/product
curl -s -w "@w.txt" 127.0.0.1:17742/product
```

```text
HTTP/1.0 200 OK
Server: BaseHTTP/0.6 Python/3.13.5
Date: Fri, 25 Dec 2026 12:07:20 GMT
Cache-Control: public, max-age=3, stale-while-revalidate=30
ETag: "1-en"
Vary: Accept-Language
Age: 0
X-Cache: MISS
Content-Length: 14

kettle 30 EUR
kettle 30 EUR
  [200 HIT, age 0]
```

**Stale, then checked.** Wait 4 seconds, past `max-age=3`. Run the command again, then once more a second later:

```bash
curl -s -w "@w.txt" 127.0.0.1:17742/product
```

```text
kettle 30 EUR
  [200 STALE, age 4]
kettle 30 EUR
  [200 HIT, age 1]
```

The first answer came at once from the old copy, 4 seconds old. Behind it, the cache asked the origin with `If-None-Match`, got `304`, and the second answer is a fresh hit.

**Another language, and a client with its own copy.**

```bash
curl -s -w "@w.txt" -H "Accept-Language: fr" 127.0.0.1:17742/product
curl -s -w "@w.txt" -H "Accept-Language: fr" 127.0.0.1:17742/product
curl -s -w "@w.txt" -H 'If-None-Match: "1-en"' 127.0.0.1:17742/product
```

```text
bouilloire 30 EUR
  [200 MISS, age 0]
bouilloire 30 EUR
  [200 HIT, age 0]
  [304 HIT, age 1]
```

French got its own copy. The last client already held version `1-en`, so it received `304` and no body.

**A change through the cache, then behind it.** The first command posts a new price through the cache. The third posts straight to the origin, as an admin tool might:

```bash
curl -s -w "@w.txt" -d 25 127.0.0.1:17742/product
curl -s -w "@w.txt" 127.0.0.1:17742/product
curl -s -w "@w.txt" -d 20 127.0.0.1:17741/product
curl -s -w "@w.txt" 127.0.0.1:17742/product
```

```text
saved
  [200 PASS, age 0]
kettle 25 EUR
  [200 MISS, age 0]
saved
  [200 , age ]
kettle 25 EUR
  [200 HIT, age 0]
```

The first change was visible at once, because the `POST` passed through the cache, which dropped its copy. The second went round it, and the cache still says 25. (The empty verdict is because that answer came from the origin.) Wait 4 seconds and ask twice more, a second apart:

```text
kettle 25 EUR
  [200 STALE, age 4]
kettle 20 EUR
  [200 HIT, age 1]
```

The origin's terminal shows what really reached it. Hits are missing from it:

```text
origin: GET /product -> 200
origin: GET /product if-none-match "1-en" -> 304
origin: GET /product -> 200
origin: POST /product -> 200
origin: GET /product -> 200
origin: POST /product -> 200
origin: GET /product if-none-match "2-en" -> 200
```

**Two users.**

```bash
curl -s -w "@w.txt" -H "Cookie: user=ann" 127.0.0.1:17742/account
curl -s -w "@w.txt" -H "Cookie: user=ben" 127.0.0.1:17742/account
```

```text
account of ann
  [200 PASS, age 0]
account of ben
  [200 PASS, age 0]
```

`PASS` both times: `private, no-store` was obeyed.

### Web cache deception, reproduced

Stop `edge.py` and start it as `python edge.py --by-extension`. Ann opens a crafted link. Then someone with **no cookie** asks for the same address:

```bash
curl -s -w "@w.txt" -H "Cookie: user=ann" 127.0.0.1:17742/account/x.css
curl -s -w "@w.txt" 127.0.0.1:17742/account/x.css
```

```text
account of ann
  [200 MISS, age 0]
account of ann
  [200 HIT, age 0]
```

The second request came from nobody, and got Ann's account. The origin said `private, no-store`, and the rule ignored it.

## Multi-layer caching

One request can meet all of these:

| Layer | Who it serves | How you invalidate |
|---|---|---|
| Browser | One user | Cannot; change the URL |
| CDN | Everyone near a PoP | Purge |
| Reverse proxy | Everyone | Purge or reload |
| In-process cache | One server process | TTL, or a message to all |
| Shared cache | All servers | Delete the key |
| Database buffer pool | The database | Automatic, always correct |

The last is the [buffer pool](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md): pages held in the database's memory. It needs nothing from you, because the database manages the only copy of the truth.

### How hit ratios combine

Each layer sees only what the layers above missed. So the share that gets through everything is the **product of the miss ratios**. Example: 1,000 reads, a 40% browser hit ratio, then 80% at the CDN and 90% in the shared cache.

- 1,000 × 0.6 = 600 reach the CDN.
- 600 × 0.2 = 120 reach your servers.
- 120 × 0.1 = **12** reach the database.

The overall miss ratio is 0.6 × 0.2 × 0.1 = 1.2%. Two warnings. A lower layer gets the requests that were hard to cache, so its hit ratio is lower than it would be alone, and you must measure each where it stands. And a layer that hides 99% of traffic is now **load bearing**: lose the CDN and your servers meet five times their usual load in this example (600 against 120).

Adding a layer is worth it when it catches enough misses to pay for one more thing to invalidate and debug.

### How staleness adds up

HTTP caches pass `Age` along, so a chain of them that follows the rules counts one lifetime. Layers that are **not** HTTP caches start a new clock. Example: a value is kept 60 s in Redis, the server keeps it 30 s in process memory, and then sends it with `max-age=120`. A change can stay invisible for up to about 60 + 30 + 120 = **210 seconds**, because each layer may have taken the old value just before the one below dropped it. `stale-while-revalidate` adds more, and so does a CDN rule with its own TTL.

Write the sum down for important data, and compare it with what the product can accept.

### Which layer answered?

1. **Read the headers.** `Age` above zero means a shared cache held it. Many products add their own verdict, such as `X-Cache` or Cloudflare's [`CF-Cache-Status`](https://developers.cloudflare.com/cache/concepts/cache-responses/). [RFC 9211](https://www.rfc-editor.org/rfc/rfc9211.html) defines a standard `Cache-Status` header.
2. **Check the origin's log.** If the request is not there, something in front answered.
3. **Bypass one layer at a time:** a private browser window, `curl` (which keeps no cache), a request straight to the origin, a query of the cache key, a query of the database.
4. **Do not rely on adding `?x=123`.** It creates a new key, so it shows what the origin says, not what users are being served.

A CDN can also tell caches apart from browsers: the [`CDN-Cache-Control`](https://www.rfc-editor.org/rfc/rfc9213.html) header of RFC 9213 gives CDNs their own instructions.

## Worked example: a shop's headers

| Response | Header | Why |
|---|---|---|
| `/assets/app.3f2a.js` | `public, max-age=31536000, immutable` | Name changes with content |
| `/index.html` | `no-cache` | Must name current files |
| `/api/products/42` | `public, max-age=30, s-maxage=300` | Shared; CDN purged on change |
| `/api/cart` | `private, no-store` | One user's |
| `/search?q=` | `public, s-maxage=10` | Popular queries repeat |
| `/reset-password` | `no-store` | Secret |

Check the product line. A price changes and the CDN is purged: the edges are right at once, but a browser may show the old price for up to 30 seconds. That is acceptable **because checkout reads the price from the database**, not from the page.

Now the load. 3,000 product requests per second, 95% served by the CDN as an example: the origin sees 3,000 × 0.05 = **150** per second. If someone adds a tracking parameter to every product link and the key includes it, the hit ratio falls toward zero and the origin gets close to **3,000**.

## Trade-offs

| Choice | Gains | Costs |
|---|---|---|
| Long lifetime | Fewer requests, faster | Changes show late |
| `no-cache` with ETag | Always current, small replies | A round trip each time |
| Purge | Fast change at the edge | Not browsers; origin load after |
| Versioned URL | Instant and safe | Build step; old files kept |
| Stale-while-revalidate | Nobody waits | Older data |
| Shield tier | Fewer origin requests | An extra hop on a miss |

A CDN is not needed for a small internal tool with users in one building. It adds another place where things can be stale, and another configuration that can leak data.

## In real systems

**Cloudflare** documents that it caches by file extension, does not cache HTML or JSON by default, and respects `private` and `no-store` [unless a rule overrides them](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/).

**Amazon CloudFront** offers [Origin Shield](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/origin-shield.html) as an extra layer in front of the origin.

**nginx** can cache as a reverse proxy, taking lifetimes from `Cache-Control` and `Expires`, and [does not cache responses that set a cookie](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_cache_valid) by default.

## Common mistakes

**Reading `no-cache` as "do not cache".**

**Sending no header** and being surprised by heuristic caching.

**A long `max-age` on a URL that does not change.** There is no way to take it back from browsers.

**Rules by path or extension that override the origin**, on a site with logged-in pages.

**Forgetting `Vary`**, so a compressed or translated copy goes to someone who did not ask for it.

**`Vary: User-Agent`**, which destroys the hit ratio.

**Purging everything** at peak time: the origin receives the whole load at once.

**Debugging only in your own browser**, which has its own cache.

## Exercises

### 1. Write the headers

Give a `Cache-Control` for: (a) a hashed CSS file; (b) a news front page that may be 30 seconds old, should never make readers wait, and must survive an origin outage for an hour; (c) a bank statement.

<details><summary>Solution</summary>

- (a) `public, max-age=31536000, immutable`.
- (b) `public, max-age=30, stale-while-revalidate=60, stale-if-error=3600`, if your cache supports the last two.
- (c) `private, no-store`.

</details>

### 2. How old can it be?

A response is sent with `max-age=300` and arrives at a browser with `Age: 280`. How long will the browser use it without asking? What would you expect if the CDN did not send `Age`?

<details><summary>Solution</summary>

About **20** seconds. Without `Age` the browser would think it was new and use it for up to 300 seconds, so it could be about 580 seconds old in all.

</details>

### 3. Break the cache

In `edge.py`, delete the line that collects the `Vary` names (make `names` an empty list). Predict what a French request receives after an English one, then try it.

<details><summary>Solution</summary>

```python
names = []
```

The French request gets a `HIT` with `kettle 30 EUR`. The English copy matches every request, because nothing says language matters. The same mistake with a cookie in place of a language shows one user's page to another.

</details>

### 4. Close the deception hole

Change the origin so that the attack fails even with `--by-extension`. Then explain why you would still not keep that rule.

<details><summary>Solution</summary>

In `origin.py`, match the account page exactly: use `if self.path == "/account":` in place of `startswith`. Other paths get `404`, which the edge does not store (it stores only `200`).

The rule still ignores `private`, so any personal response whose path ends in `.css`, `.js` or `.png` would be shared: for instance a generated avatar or an export. A cache should follow the origin's headers.

</details>

### 5. Count the layers

A browser hit ratio of 50%, CDN 90%, shared cache 80%. Of 10,000 reads, how many reach the database? What if the CDN fails and requests go to the origin directly?

<details><summary>Solution</summary>

10,000 × 0.5 × 0.1 × 0.2 = **100**. Without the CDN: 10,000 × 0.5 × 0.2 = **1,000**, if the shared cache keeps its 80% (it would likely do better, since it now sees easier requests). Your application servers go from 500 requests to 5,000, ten times more.

</details>

## Check your understanding

```quiz
? A response carries `Cache-Control: no-cache`. What may a cache do?
- Never store it :: That is `no-store`.
+ Store it, and check with the origin before each use :: Yes. A matching check returns a small `304`.
- Use it freely until the browser closes :: It may not be used without validation.
- Store it only in shared caches :: The directive says nothing of the kind.
@ directives

? A page is personal, and the site knows users by a session cookie. It is sent with `max-age=60` and no `private`. What can happen behind a CDN that caches it?
% Scenario
- Nothing, since caches never store requests with cookies :: HTTP has no such general rule. The `Authorization` rule does not cover cookies.
- Only the same user can receive the copy :: A shared cache does not know who the user is unless the key says so.
+ One user's page is served to another :: Right. Mark it `private, no-store`.
- The CDN returns an error :: It has no way to know the page was personal.
@ private data

? `max-age=600` arrives with `Age: 450`. How long is it still fresh?
- 600 seconds :: That ignores the time it already spent in caches.
- 450 seconds :: That is the time already used.
+ 150 seconds :: Yes. 600 minus 450.
- 1,050 seconds :: Age is subtracted, not added.
@ age

? A logo at `/logo.png` was sent with `max-age=86400`. It changed, and you purged the CDN. Some visitors still see the old one. Why?
% Debugging
- The CDN purge takes a day :: Purges are not normally that slow, and it would not explain only some users.
- The origin refuses to serve the new file :: Visitors without a stored copy see the new one.
+ Their browsers still hold a fresh copy and do not ask :: Right. A purge cannot reach them. Versioned URLs avoid this.
- `max-age` applies only to the CDN :: It applies to browsers too.
@ purge and versions

? What does a `304 Not Modified` save?
- The whole round trip :: A request is still sent and answered.
+ Sending the body again :: Yes. The cache keeps the body it has.
- All work at the origin :: The origin must still work out the current label.
- The TLS handshake :: That depends on the connection, not on the status.
@ revalidation

? A response has `Last-Modified` from long ago and no `Cache-Control` or `Expires`. What is true?
- No cache may store it :: Silence is not a ban.
+ A cache may reuse it for a period it estimates :: Right. This is heuristic freshness.
- It expires immediately :: A cache is allowed to assign a lifetime.
- Only shared caches can store it :: Browsers may apply heuristics too.
@ heuristic freshness

? Which attack needs the cache and the origin to read a URL differently?
+ Web cache deception :: Yes. The cache sees a static file, the origin serves a private page.
- A cache stampede :: That is many misses on one key, with no URL confusion.
- Cache penetration :: That is requests for items that do not exist.
- A late fill :: That is a race between a read and a write.
@ deception

? A product page is kept 20 s in Redis and then sent with `max-age=40`. About how old can a price on screen be?
- 40 seconds :: The value may already have spent time in Redis, which HTTP does not count.
- 20 seconds :: The browser may then keep it for another 40.
- 30 seconds :: Lifetimes are not averaged.
+ 60 seconds :: Yes. The two clocks are separate, so they can add.
@ layers

? After an email campaign adds `?user=...` to every link, origin load rises tenfold. The likely reason?
% Architecture analysis
= Each address with a different parameter has a **different cache key**, so every visit misses at the CDN and reaches the origin. Remove parameters that do not change the response from the cache key (or do not add them to the link), while keeping those that do.
@ cache key

? Which layer's copies can your purge call never remove?
- The CDN edge :: Purge exists for exactly this.
- The shield tier :: It belongs to the CDN and is purged with it.
- Your reverse proxy :: You run it and can clear it.
+ The user's browser :: Right. Only the URL or the lifetime you sent controls it.
@ layers
```

## Summary

- A **CDN** serves copies from **edges** near users, often with a **shield** before your origin. The **cache key** decides which requests share a copy.
- `Cache-Control` sets who may store and for how long. `no-cache` means check first; `no-store` means do not keep. Say something on every response.
- **ETag** and `304` renew a copy cheaply. **Vary** separates forms of one address. **Stale-while-revalidate** hides the refresh.
- **Versioned URLs** beat purging, which never reaches browsers.
- A shared cache gives your response to strangers unless the headers, the key and the CDN rules all prevent it.
- Across layers, **miss ratios multiply** and **staleness can add**.

This ends the part on caching. One theme ran through it: there are now several copies of the same fact on several machines, a message between them can be late or lost, and one machine cannot tell what another knows. Caches make that easy to live with, because a copy may be thrown away. What happens when every copy matters, and the machines must agree? That is Part 5, which starts with [what makes a system distributed](https://sanoy24.github.io/system-design-academy-site/distributed-challenges/index.md).

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can follow a request through browser, edge, shield and origin
I can choose Cache-Control values and explain each directive
I can explain ETag revalidation, Age, Vary and heuristic freshness
I can choose between purging and versioned URLs
I can list how private data leaks from a shared cache and prevent it
I can combine hit ratios and add up staleness across layers
I can find which layer served a response
I ran the origin and the cache and reproduced every output
```
