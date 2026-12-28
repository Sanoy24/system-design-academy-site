# HTTP: The Request Lifecycle

> Read an HTTP request and response line by line: methods, status codes, headers, reused connections, and what HTTP/2 and HTTP/3 really changed.

Source: https://sanoy24.github.io/system-design-academy-site/http/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Methods and status codes are promises. Programs you do not control decide from them whether to repeat, store or give up.

Open a shop's website on your phone. In well under a second you see a page with a logo, prices and pictures. Behind it, your browser found a server, opened a connection to it, agreed how to keep the conversation private, asked for a page, read the answer, and then asked for dozens of other things the page mentioned.

Nearly every system you will design speaks this same language, between browsers and servers and between one server and another. When a page is slow, a payment is taken twice or a deployment returns errors, the explanation is usually somewhere in that conversation.

The language is **HTTP**, the Hypertext Transfer Protocol. A **protocol** is an agreement on what messages look like and who says what, when.

## What you will learn

By the end of this chapter you should be able to:

- Read an HTTP request and response byte by byte, and say what each line is for.
- Choose a method and a status code, and explain what **safe** and **idempotent** promise.
- Say what it means that HTTP is stateless, and how sites remember you anyway.
- Count the round trips in a request, and say which ones a reused connection avoids.
- Explain what HTTP/2 and HTTP/3 changed, and what they did not.
- Tell head-of-line blocking in HTTP apart from head-of-line blocking in the transport.

You need [DNS and domain resolution](https://sanoy24.github.io/system-design-academy-site/dns/index.md), [TCP and UDP](https://sanoy24.github.io/system-design-academy-site/tcp-udp/index.md) and [latency and throughput](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md). In one line each: DNS turns a name into an IP address; TCP is a reliable, ordered stream of bytes that costs one round trip to open; a **round trip** (RTT) is the time for a message to get there and an answer to get back.

## Start with a counter and a form

Think of a government office that works only through forms. You walk up to a counter and hand over a slip. The top line says what you want done and to which record: "show me file 42", or "add this to the register". Below it are notes about you and about the slip: which language you read, how many pages are attached, your pass. Then the attachment itself, if there is one.

The clerk hands back a slip of the same shape. The top line says how it went, with a number: done, no such file, you may not see this, our system is broken. Then notes, then the document you asked for.

Two features of this office matter. First, the form is the same whatever you are asking about, so anyone who can fill it in can deal with any counter. Second, the clerk has no memory of you. Each slip has to contain everything needed to handle it, including who you are.

Where the comparison fails: a clerk can see you standing there waiting. A server cannot see the client at all. It only sees bytes, which may arrive late, in pieces, or not at all.

## Requests and responses

HTTP is a conversation of pairs. The [client](https://sanoy24.github.io/system-design-academy-site/what-is-system-design/index.md) sends a **request**, and the server sends back a **response**. A server cannot start the conversation.

Here is a complete request, as text, followed by its response:

```text
GET /notes/1 HTTP/1.1
Host: localhost

HTTP/1.1 200 OK
Content-Type: text/plain; charset=utf-8
Content-Length: 9

Buy milk
```

A message has four parts:

1. **The first line.** In a request: the **method** (`GET`), the **target** (`/notes/1`) and the version. In a response: the version, the **status code** (`200`) and a short reason phrase that is only for people.
2. **Header fields**, one per line, as `Name: value`. They are facts about the message.
3. **An empty line**, which says "the header fields end here".
4. **The content** (often called the body), if any: the bytes being carried. They can be text, a picture or anything else.

In HTTP/1.1 each line ends with two bytes, a carriage return and a line feed, written `\r\n`.

### Where does a message end?

This is less obvious than it looks. TCP delivers a stream of bytes with no message boundaries: one response might arrive in three pieces, or two responses in one. The reader needs another way to know where one message stops.

The empty line marks the end of the header fields. For the content, the message says in advance how long it is (`Content-Length: 9`), or it is sent **chunked**: in pieces, each preceded by its own length, ending with a piece of length zero. Chunked encoding lets a server start sending before it knows the total size, such as a report it is still generating. Closing the connection to mark the end also works for responses, but then nobody can tell a finished response from one that was cut off, and the connection cannot be used again.

### The parts of a URL

The request above does not contain `https://example.com/search?q=tea#results` in one piece. A URL is split up:

| Part | Example | Goes where |
|---|---|---|
| Scheme | `https` | Decides how to connect: with TLS, on port 443 unless the URL says otherwise |
| Host | `example.com` | Looked up in DNS, then sent in the `Host` field |
| Path and query | `/search?q=tea` | The target on the first line |
| Fragment | `#results` | Stays in the browser. It is never sent |

The `Host` field is required in HTTP/1.1 because one IP address often serves many sites. By the time the bytes arrive, the address has told the server nothing about which name you typed.

## Methods: what you are asking for

The method states the intention. The main ones are:

| Method | Asks the server to | Safe / idempotent |
|---|---|---|
| `GET` | Send the thing at this address | Yes / yes |
| `HEAD` | Same as GET, but send only the header fields | Yes / yes |
| `OPTIONS` | Say what can be done here | Yes / yes |
| `POST` | Process this content: create an order, send a message | No / no |
| `PUT` | Make the thing at this address be exactly this content | No / yes |
| `PATCH` | Change part of the thing at this address | No / no |
| `DELETE` | Remove the thing at this address | No / yes |

The last column is the part people skip, and the part that matters most in system design.

A method is **safe** if it is only meant to read. The client is not asking for anything to change. That is why a browser may fetch a link before you click it, and why a search engine may follow every link it finds. If your "delete account" link is a `GET`, a program that follows links can delete accounts.

A method is **idempotent** if sending the same request twice has the same intended effect on the server as sending it once. "Set the title to *Milk*" (`PUT`) can be repeated freely: the title ends up as *Milk*. "Add one carton to the basket" (`POST`) cannot: two sends give two cartons.

Two details are worth getting exactly right:

- Idempotent is about the **effect**, not the answer. The first `DELETE /notes/1` may answer `204 No Content` and the second `404 Not Found`. The note is gone either way, so `DELETE` is still idempotent.
- These are **promises that your code has to keep**. HTTP does not enforce them. A server can write to its database on `GET`, and then every retry, prefetch and crawler will trigger it.

Why does it matter so much? Recall from [the first chapter](https://sanoy24.github.io/system-design-academy-site/what-is-system-design/index.md#when-no-answer-comes) that a client which gets no answer cannot know whether its request was done. For an idempotent request it does not need to know: it can send it again. [Connections, timeouts and retries](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md) builds on exactly this, including what to do about `POST`.

## Status codes: how it went

The first digit of a status code gives its class. A client must understand the class even if it has never seen the exact number.

| Class | Means | Examples |
|---|---|---|
| 1xx | Interim: keep going | `100 Continue` |
| 2xx | It worked | `200 OK`, `201 Created`, `202 Accepted`, `204 No Content` |
| 3xx | Look elsewhere, or use what you have | `301 Moved Permanently`, `302 Found`, `304 Not Modified` |
| 4xx | The request is the problem | `400`, `401`, `403`, `404`, `409`, `429` |
| 5xx | The server failed to handle a valid request | `500`, `502`, `503`, `504` |

The ones you will meet constantly:

- `201 Created`: something new now exists. `202 Accepted`: the work has been taken on but is not finished, and may still fail.
- `304 Not Modified`: your cached copy is still good, so no content is sent.
- `401 Unauthorized`: you have not proved who you are. `403 Forbidden`: the server knows what you asked, and refuses.
- `404 Not Found`: nothing at this address. `409 Conflict`: the request clashes with the current state.
- `422 Unprocessable Content`: the format is fine but the instructions make no sense.
- `429 Too Many Requests`: you are being slowed down on purpose.
- `500 Internal Server Error`: the server hit something unexpected.
- `502 Bad Gateway`: a server in the middle got an invalid answer from the one behind it. `504 Gateway Timeout`: the one behind did not answer in time.
- `503 Service Unavailable`: temporarily unable, for example overloaded. It may say when to come back with a `Retry-After` field.

The split between 4xx and 5xx is not decoration. It tells programs what to do. A 4xx says that sending the same thing again will not help, except for a few such as `429`. A 5xx says a later try might work. Monitoring systems count 5xx responses to decide whether your service is broken, and [load balancers](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md) may stop sending to a server that returns them.

So an API that answers `200 OK` with `{"error": "database down"}` in the body is lying to every tool between you and your user. They all see success.

## Header fields: facts about the message

Header fields are how HTTP grows. New behaviour is usually added as a new field, and programs that do not know it ignore it. Field names are not case-sensitive.

| Field | Direction | Says |
|---|---|---|
| `Host` | Request | Which site is being asked |
| `User-Agent` | Request | What program is asking |
| `Accept`, `Accept-Encoding` | Request | Which formats and compressions the client can read |
| `Authorization` | Request | Proof of who is asking |
| `Content-Type` | Both | What the content is, such as `application/json` |
| `Content-Length` | Both | How many bytes of content follow |
| `Cache-Control` | Both | Who may keep a copy, and for how long |
| `Location` | Response | Where the new or moved thing is |
| `Set-Cookie` | Response | A small value to keep and send back |
| `Cookie` | Request | Values the server asked the client to keep |
| `Retry-After` | Response | How long to wait before trying again |

`Cache-Control` is the one that decides how much work never reaches your servers at all. It gets full treatment in Part 4, on caching.

## Statelessness

HTTP is **stateless**: each request can be understood by itself. The protocol does not say "as I mentioned in my last message". Even two requests on the same connection are independent as far as their meaning goes.

This is the same word you met for [stateless servers](https://sanoy24.github.io/system-design-academy-site/what-is-system-design/index.md#stateless-servers), and it is what makes them possible. If every request carries what is needed to handle it, any server can take any request, and a program in the middle can spread requests across many servers.

But you stay logged in as you move around a shop, so something is remembering. The usual answer is the **cookie**:

```mermaid
sequenceDiagram
  participant B as Browser
  participant S as Any server
  participant D as Session store
  B->>S: POST /login (name, password)
  S->>D: save session abc123 = user 7
  S->>B: 200, Set-Cookie: session=abc123
  B->>S: GET /orders, Cookie: session=abc123
  S->>D: who is abc123?
  D->>S: user 7
  S->>B: 200, user 7's orders
```

1. You log in once. The server checks your password.
2. It makes up a long random identifier, stores "this identifier means user 7", and sends the identifier back in `Set-Cookie`.
3. The browser attaches it to every later request to that site.
4. Whichever server receives the request looks the identifier up.

The protocol stayed stateless: request four carried everything needed to find out who you are. The *application* has state, and it lives in a shared store, for the reasons you saw in the first chapter. Real identifiers must be unguessable and the cookie protected, which the authentication chapter in Part 9 covers.

## Connections: the cost under each request

HTTP does not move bytes itself. It needs a connection underneath, and opening one is not free.

For a new `https` request over TCP, in order:

1. **DNS lookup**, if the address is not already cached.
2. **TCP handshake**: one round trip.
3. **TLS handshake** (the encryption setup, next section): one more round trip with TLS 1.3, the current version.
4. **The request and response**: one round trip, plus the time the server takes to do the work.

So with a 100 ms round trip and 20 ms of server work, the first response takes three round trips and the work, 320 ms, before counting DNS. A second request on the same connection takes 120 ms. Nearly two thirds of the first one was set-up.

Keeping a connection open to use it again is called a **persistent connection**, or informally **keep-alive**. In HTTP/1.0 you had to ask for it with `Connection: keep-alive`. From HTTP/1.1 it is the default, and either side says `Connection: close` when it wants to stop.

An idle connection still costs memory on both sides, so each closes connections that have been quiet for too long. The other side may not have noticed yet when it sends its next request. That race, and how to manage a set of open connections, is [chapter 2.6](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md).

(Do not confuse HTTP keep-alive with *TCP* keepalive, an optional probe that checks whether an idle TCP connection is still alive.)

## HTTPS: the same HTTP, inside TLS

Plain HTTP sends readable text. Every machine on the path, from the café's Wi-Fi router onwards, can read it and can change it.

**HTTPS** is HTTP sent over **TLS** (Transport Layer Security). The messages are the same. The channel around them adds three things:

- **Confidentiality**: others on the path cannot read the methods, paths, header fields or content.
- **Integrity**: they cannot change the bytes without being detected.
- **Server authentication**: the client can check that it is talking to a server entitled to the name in the URL.

It does not hide everything. An observer still sees which IP address you talk to, roughly how much you send and when, and usually the server name, which is sent in the clear at the start of the TLS handshake. It also says nothing about whether the server is honest: a fraudulent site can have perfectly good HTTPS. How all of this works is [the next chapter](https://sanoy24.github.io/system-design-academy-site/tls/index.md).

## HTTP/1.1, and its queue

HTTP/1.1 puts messages on the connection one after another, and responses must come back **in the order the requests were sent**. Nothing in a response says which request it answers, apart from its position.

So suppose a client needs three things, and the first takes the server 500 ms while the others take 50 ms. On one connection, the two quick ones wait behind the slow one. This is **head-of-line blocking** at the HTTP level: the item at the front of the line holds up everything behind it.

HTTP/1.1 does allow **pipelining**, sending the next request without waiting for the response. It does not remove the problem, because the responses still have to come back in order.

Browsers work around it by opening several connections to the same site, commonly six. That is six queues instead of one. It costs six handshakes, six sets of memory on the server, and six connections each separately probing how fast the network is, as described under [congestion control](https://sanoy24.github.io/system-design-academy-site/tcp-udp/index.md).

## HTTP/2: many streams on one connection

**HTTP/2** keeps the meaning of HTTP (same methods, status codes and fields) and changes how messages are written on the wire.

Instead of text, a message is cut into small binary **frames**, each labelled with a **stream** number. A stream is one request and its response. Because every frame says which stream it belongs to, frames of different streams can be mixed on one connection, and responses can finish in any order. This is **multiplexing**.

```mermaid
flowchart TB
  subgraph H1["HTTP/1.1"]
    a1["response 1<br/>(slow)"] --> a2["response 2"] --> a3["response 3"]
  end
  subgraph H2["HTTP/2"]
    b1["frame of 2"] --> b2["frame of 1"] --> b3["frame of 3"]
    b3 --> b4["frame of 1"]
  end
  H1 ~~~ H2
```

Read each group from top to bottom, in the order the bytes are sent.

1. In the HTTP/1.1 group, each box is a whole response. Response 1 has to be sent completely before response 2 can start.
2. In the HTTP/2 group, each box is one frame, marked with its stream. The responses on streams 2 and 3 are finished while stream 1 is still going.

HTTP/2 also compresses header fields, which repeat heavily from request to request, using a scheme called HPACK. And it gives each stream its own flow control, so one large download cannot take all the room. A server limits how many streams may be open at once; the specification recommends allowing at least 100.

The specification allows HTTP/2 without encryption, but no browser does that: in practice it arrives over TLS, and the two sides choose it during the TLS handshake.

### What HTTP/2 did not fix

All streams share one TCP connection, and TCP delivers bytes strictly in order. It knows nothing about streams. If one packet is lost, TCP holds back every byte that arrived after it until the lost one is sent again. A lost piece of response 1 delays responses 2 and 3, even though their bytes are sitting in the receiver's memory.

This is [transport head-of-line blocking](https://sanoy24.github.io/system-design-academy-site/tcp-udp/index.md). HTTP/2 removed the queue in HTTP and left the one in TCP. On a clean network you will not notice. On a lossy one, such as poor mobile coverage, six HTTP/1.1 connections can even do better than one HTTP/2 connection, because a loss on one of them holds up only that one.

## HTTP/3: streams the transport understands

**HTTP/3** runs on [QUIC](https://sanoy24.github.io/system-design-academy-site/tcp-udp/index.md) instead of TCP. QUIC is a transport built on UDP that provides reliability, congestion control and, unlike TCP, **streams**. Because the transport knows where each stream begins and ends, a lost packet holds up only the streams whose data it carried.

It changes the set-up cost too. QUIC has TLS 1.3 built into its own handshake, so opening the connection and agreeing the encryption happen together in **one round trip** instead of two. A QUIC connection is also identified by an ID rather than by addresses and ports, so it can survive your phone moving from Wi-Fi to mobile data.

A client has to find out that a server offers HTTP/3, since it uses UDP and not the usual TCP port. A server can announce it in a response field called `Alt-Svc` on an earlier HTTP/1.1 or HTTP/2 connection, or in a DNS record of type `HTTPS`. Some networks block UDP, so clients keep TCP as a fallback.

| | HTTP/1.1 | HTTP/2 | HTTP/3 |
|---|---|---|---|
| Transport | TCP | TCP | QUIC, over UDP |
| Format | Text | Binary frames | Binary frames |
| Concurrent requests on one connection | One at a time | Many streams | Many streams |
| A slow response delays the others | Yes | No | No |
| A lost packet delays the others | Yes | Yes, all of them | Only its own stream |
| Round trips to open, with TLS 1.3 | 2 | 2 | 1 |

Read the last row carefully. For **one request on a new connection**, HTTP/1.1 and HTTP/2 take exactly the same number of round trips, and once a connection is open, one request costs one round trip on all three. The differences appear with a new connection (HTTP/3), with many requests at once (HTTP/2 and 3), and with packet loss (HTTP/3).

## Watch a request happen

The simulation follows an HTTPS request from the DNS lookup to the last response. Its times are examples: 20 ms to ask a nearby DNS resolver that already knows the answer, 50 ms of server work, and a round trip you choose. It ignores the time to push bytes onto the wire and assumes the responses are small. Movement on screen is slowed down.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/http/*

Try these, predicting the total before you press Play:

1. **New** connection, version **2**, round trip **80**. Then change only **Connection** to **Reused**.
2. Back to **New**. Compare versions **2** and **3** at round trips of 20 and 200.
3. **Reused**, **3** requests, version **1.1**, then **2**.
4. **3** requests, **Trouble: Loss**, versions **2** and **3**. Watch which requests finish first.
5. **Trouble: Hang**, versions **1.1** and **2**.

What you should have seen:

- **Reuse** took the total at 80 ms from 310 ms to 130 ms. DNS and both handshakes vanished.
- **HTTP/3** saved exactly one round trip on a new connection: 20 ms when the round trip is 20, and 200 ms when it is 200. The further away your users are, the more it is worth.
- **Three requests** on HTTP/1.1 cost three turns, 390 ms against 130 ms. A real browser would open more connections instead, and pay a handshake for each.
- **Loss** added a round trip in every version. On HTTP/2 all three requests arrived late. On HTTP/3 only the one with the missing packet did. (The extra round trip is typical when later packets reveal the gap. Losing the very last packet takes longer to notice.)
- **Hang** ended in a timeout: the client stopped waiting. On HTTP/1.1 the other two requests were never sent. On HTTP/2 they succeeded.

## Worked example: where does a page's time go?

A user is 100 ms of round trip away from your server. A product page is one HTML document that refers to 12 small files. The browser learns their names only when the HTML arrives. The server takes 20 ms per request and the DNS lookup 20 ms. Ignore bandwidth, and assume no loss.

**The HTML, on a new connection, version 2.** DNS 20, TCP 100, TLS 100, request and response 120. That is 340 ms before the browser can ask for anything else.

**The 12 files, HTTP/1.1 on that one connection.** One after another: 12 × 120 = 1,440 ms. Total: **1,780 ms**.

**HTTP/1.1 with six connections.** The browser has one open and opens five more, which need 200 ms of handshakes before they can carry anything. The open connection fetches files at 120 ms each in the meantime. With the work shared out as connections become free, the last file arrives 440 ms after the HTML. Total: **780 ms**.

**HTTP/2.** All 12 requests go at once on the open connection: one round trip plus 20 ms. Total: 340 + 120 = **460 ms**.

**HTTP/3.** The handshake is one round trip shorter. Total: **360 ms**.

**The next page, same HTTP/2 connection.** HTML 120, files 120: **240 ms**, or less if the files are cached and not asked for at all.

Now draw conclusions, carefully. Going from one queue to concurrent requests was worth far more than anything else. Moving from HTTP/2 to HTTP/3 saved 100 ms, once, for a new visitor. And two cheaper changes are still available: fetch fewer things, and move the server closer, which shrinks *every* round trip.

These numbers flatter the protocols. With large files, bandwidth and [slow start](https://sanoy24.github.io/system-design-academy-site/tcp-udp/index.md) dominate, and the gap between the versions narrows.

## Build it

### Speak HTTP by hand

A server using Python's standard library. Save it as `raw_server.py`:

```python
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

class Notes(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"       # keep the connection open

    def do_GET(self):
        if self.path == "/notes/1":
            self.reply(200, "Buy milk\n")
        else:
            self.reply(404, "No such note\n")

    def reply(self, status, text):
        body = text.encode()
        self.send_response(status)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):       # keep the terminal quiet
        pass

ThreadingHTTPServer(("127.0.0.1", 9150), Notes).serve_forever()
```

And a client that uses no HTTP library at all, only a socket. Save it as `raw_client.py`:

```python
import socket

def read_response(stream):
    head = b""
    while not head.endswith(b"\r\n\r\n"):   # until the blank line
        line = stream.readline()
        if not line:
            raise ConnectionError("the server closed the connection")
        head += line
    length = 0
    for line in head.split(b"\r\n"):
        if line.lower().startswith(b"content-length:"):
            length = int(line.split(b":")[1])
    return head + stream.read(length)         # exactly that many bytes

with socket.create_connection(("127.0.0.1", 9150)) as sock:
    stream = sock.makefile("rb")
    for path in ["/notes/1", "/notes/2"]:   # one connection for both
        request = f"GET {path} HTTP/1.1\r\nHost: localhost\r\n\r\n"
        print("--- sent ---")
        print(request.replace("\r\n", "\n"), end="")
        sock.sendall(request.encode())
        print("--- received ---")
        response = read_response(stream).decode()
        print(response.replace("\r\n", "\n"), end="")
```

Run the server in one terminal and the client in another. This is the output of one run; the date and version will differ on your machine:

```text
--- sent ---
GET /notes/1 HTTP/1.1
Host: localhost

--- received ---
HTTP/1.1 200 OK
Server: BaseHTTP/0.6 Python/3.13.5
Date: Fri, 25 Dec 2026 08:39:22 GMT
Content-Type: text/plain; charset=utf-8
Content-Length: 9

Buy milk
--- sent ---
GET /notes/2 HTTP/1.1
Host: localhost

--- received ---
HTTP/1.1 404 Not Found
Server: BaseHTTP/0.6 Python/3.13.5
Date: Fri, 25 Dec 2026 08:39:22 GMT
Content-Type: text/plain; charset=utf-8
Content-Length: 13

No such note
```

That is all HTTP/1.1 is on the wire. The client reads lines until the empty one, then reads exactly `Content-Length` bytes and stops. If it read "until there is nothing more", it would wait for ever, because the server is keeping the connection open. This client is for learning: it does not handle chunked responses, and a real program should use a library.

### Time the phases of a real request

`trace.py` times each step of one HTTPS exchange with `example.com`, a domain reserved for examples, then repeats the request on the same connection. It uses `HEAD`, so no page content is transferred.

```python
import socket
import ssl
import time

HOST = "example.com"

def timed(label, action):
    start = time.perf_counter()
    result = action()
    print(f"{label:<22}{(time.perf_counter() - start) * 1000:7.1f} ms")
    return result

def exchange(conn, path):
    request = f"HEAD {path} HTTP/1.1\r\nHost: {HOST}\r\n\r\n"
    conn.sendall(request.encode())
    data = b""
    while b"\r\n\r\n" not in data:     # HEAD: header fields, no body
        chunk = conn.recv(4096)
        if not chunk:
            raise ConnectionError("closed early")
        data += chunk
    return data.decode().split("\r\n")[0]     # the status line

context = ssl.create_default_context()        # checks the certificate
context.set_alpn_protocols(["http/1.1"])

address = timed("DNS lookup", lambda: socket.getaddrinfo(
    HOST, 443, type=socket.SOCK_STREAM))[0][4]
raw = timed("TCP handshake", lambda: socket.create_connection(
    address[:2], timeout=5))
with timed("TLS handshake", lambda: context.wrap_socket(
        raw, server_hostname=HOST)) as conn:
    status = timed("First request", lambda: exchange(conn, "/"))
    timed("Second, same conn.", lambda: exchange(conn, "/"))
    chosen = conn.selected_alpn_protocol()
    print(status, "|", conn.version(), "|", chosen)
```

`set_alpn_protocols` tells the server which HTTP version this client speaks, using the TLS extension that browsers use to choose HTTP/2. One run printed this; yours will differ, with the distance to the server and with what is cached:

```text
DNS lookup               17.4 ms
TCP handshake            10.3 ms
TLS handshake            26.9 ms
First request            53.7 ms
Second, same conn.       13.1 ms
HTTP/1.1 200 OK | TLSv1.3 | http/1.1
```

The second request took a fraction of the whole first exchange, about 13 ms against 108 ms. It is also faster than the first *request*, although both are one round trip. From outside we cannot see why; the server may have had something to prepare the first time. Measure several times before drawing conclusions from a single trace.

### See the queue, and its removal

Node.js includes both HTTP/1.1 and HTTP/2. `versions.js` asks one server for a slow thing and two quick ones, first on a single HTTP/1.1 connection, then on a single HTTP/2 connection.

```javascript
const http = require('node:http');
const http2 = require('node:http2');

const DELAY = { '/slow': 500, '/a': 50, '/b': 50 };  // work, in ms
const paths = Object.keys(DELAY);
const handle = (req, res) =>
  setTimeout(() => res.end('ok'), DELAY[req.url]);

const started = () => {
  const t0 = performance.now();
  return path => console.log(`  ${path.padEnd(6)}done at `
    + `${Math.round(performance.now() - t0)} ms`);
};

function overHttp1() {
  return new Promise(resolve => {
    const server = http.createServer(handle).listen(9151, () => {
      // One connection only, kept open and reused.
      const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
      console.log('HTTP/1.1, one connection');
      const done = started();
      let left = paths.length;
      for (const path of paths) {
        http.get({ port: 9151, path, agent }, res => {
          res.resume().on('end', () => {
            done(path);
            if (--left > 0) return;
            agent.destroy();
            server.close(resolve);
          });
        });
      }
    });
  });
}

function overHttp2() {
  return new Promise(resolve => {
    const server = http2.createServer(handle).listen(9152, () => {
      const session = http2.connect('http://localhost:9152');
      console.log('HTTP/2, one connection');
      const done = started();
      let left = paths.length;
      for (const path of paths) {
        const stream = session.request({ ':path': path });
        stream.resume().on('end', () => {
          done(path);
          if (--left === 0) { session.close(); server.close(resolve); }
        });
      }
    });
  });
}

overHttp1().then(overHttp2);
```

One run of `node versions.js` (the milliseconds vary a little):

```text
HTTP/1.1, one connection
  /slow done at 577 ms
  /a    done at 632 ms
  /b    done at 695 ms
HTTP/2, one connection
  /a    done at 75 ms
  /b    done at 75 ms
  /slow done at 524 ms
```

With HTTP/1.1 the two quick responses waited behind the slow one. With HTTP/2 they overtook it. This example uses HTTP/2 without TLS, which Node allows and browsers do not.

## Trade-offs

| Choice | Gain | Price |
|---|---|---|
| Keep connections open | No handshakes per request | Memory for idle connections; a server that stays busy because clients stay attached |
| Many HTTP/1.1 connections | Concurrency, and a loss stalls only one | A handshake and server memory for each |
| HTTP/2 | Concurrency on one connection, smaller header fields | One lost packet stalls every stream |
| HTTP/3 | One round trip less to open, no transport queue between streams | UDP is blocked on some networks, so you must keep TCP too; newer tooling |

One consequence surprises teams. A [load balancer](https://sanoy24.github.io/system-design-academy-site/scalability/index.md) that shares out **connections** works well when clients open many short ones. A single long-lived HTTP/2 connection can carry thousands of requests, and all of them go to whichever server received the connection. Balancing has to happen per request instead, which [chapter 2.10](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md) explains.

Is HTTP/2 or HTTP/3 worth it between your own services in one data center? Round trips there are well under a millisecond and loss is rare, so the savings are small. Reusing connections matters; the version often does not. For users on phones far away, the newer versions help, and a CDN or hosting provider can usually switch them on for you.

## In real systems

**Google** described QUIC's deployment in a 2017 paper. Compared with TCP and TLS, their early version of QUIC reduced Search latency by 8.0% on desktop and 3.6% on mobile, and YouTube rebuffering by 18.0% and 15.3%. The standardised QUIC that HTTP/3 uses came later and differs in detail, but the reasons for the gain are the ones above: fewer round trips to start, and less head-of-line blocking. ([Langley et al., SIGCOMM 2017](https://research.google/pubs/the-quic-transport-protocol-design-and-internet-scale-deployment/))

**Domain sharding** shows how advice expires. Under HTTP/1.1, sites split their files across `www1`, `www2` and so on, so that a browser would open six connections to each. MDN now calls this deprecated: with HTTP/2 it brings nothing and can make things slower. ([MDN on connection management](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Connection_management_in_HTTP_1.x))

The definitions in this chapter are from the standards: [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110) for what HTTP means, [9112](https://www.rfc-editor.org/rfc/rfc9112) for HTTP/1.1, [9113](https://www.rfc-editor.org/rfc/rfc9113) for HTTP/2, [9114](https://www.rfc-editor.org/rfc/rfc9114) for HTTP/3 and [9000](https://www.rfc-editor.org/rfc/rfc9000) for QUIC.

## Common mistakes

**Changing things on `GET`.** Crawlers, prefetchers and retries assume it is safe. Use `POST`, `PUT`, `PATCH` or `DELETE` for changes.

**Answering 200 for failures.** Clients, caches and monitoring read the status, not your error message.

**Answering 500 for the client's mistake.** Invalid input is a 4xx. Otherwise your error alarms fire because someone typed a bad date, and clients retry something that can never work.

**Opening a new connection for every call.** In code, this often means creating a new HTTP client object inside the request handler. Create one and reuse it.

**Expecting HTTP/2 to fix a slow server.** Protocols reduce waiting caused by the protocol. A 2-second database query takes 2 seconds on all of them.

**Believing HTTPS means "secure site".** It means the channel is protected and the name is verified. The server can still be careless, or hostile.

**Secrets in URLs.** HTTPS encrypts the path and query on the way, but URLs are written into server logs and browser history. Put tokens in header fields.

## Exercises

### 1. Read a message

A client sends `POST /orders HTTP/1.1` with `Content-Length: 17`, and the server replies `HTTP/1.1 201 Created` with `Location: /orders/981`. What happened, and what may the client do if it receives no reply at all?

<details><summary>Solution</summary>

The client asked the server to process 17 bytes of content at `/orders`. The server created a new order, and says it lives at `/orders/981`.

With no reply, the client does not know whether an order exists. `POST` is not idempotent, so sending it again may create a second order. It should not retry automatically unless the server offers a way to recognise a repeat, which [chapter 2.6](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#idempotency-keys) builds.

</details>

### 2. Pick the status

Choose a code for each: (a) the JSON cannot be parsed; (b) a logged-in user asks for another user's invoice; (c) your payment provider did not answer your server in time, and your server is acting as a gateway to it; (d) a video was uploaded and will be converted later; (e) the server is shedding load on purpose.

<details><summary>Solution</summary>

- (a) `400 Bad Request`. Sending the same bytes again will fail again.
- (b) `403 Forbidden`. Some services answer `404` here so that nobody can find out which invoice numbers exist. That is a deliberate and legitimate choice.
- (c) `504 Gateway Timeout`. Note that the payment may still have happened.
- (d) `202 Accepted`, with some way to check progress.
- (e) `503 Service Unavailable`, ideally with `Retry-After`. If one particular client is sending too much, `429`.

</details>

### 3. Count the round trips

A mobile user has a 150 ms round trip. Your API call needs 30 ms of server work, and DNS is already cached. Give the time to the response for: (a) a new HTTP/2 connection, (b) a new HTTP/3 connection, (c) a reused connection. Then: your app makes three calls, each needing the result of the one before. How long with a new HTTP/2 connection?

<details><summary>Solution</summary>

- (a) TCP 150 + TLS 150 + exchange 180 = **480 ms**.
- (b) QUIC 150 + exchange 180 = **330 ms**.
- (c) **180 ms**.

Three dependent calls: 480 + 180 + 180 = **840 ms**. HTTP/2 cannot send them together, because each needs the previous answer. The fix is in the API's design: one call that returns what the screen needs. [REST APIs](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md) is the place where that is decided.

</details>

### 4. Change the experiment

In `versions.js`, set `maxSockets: 3` in the HTTP/1.1 agent. Predict the three finishing times, then run it. What did you pay that the output does not show?

<details><summary>Solution</summary>

All three requests go out at once on three connections, so `/a` and `/b` no longer wait for `/slow`. They finish together after their 50 ms of work plus some start-up cost (about 120 ms in one run), and `/slow` after about 570 ms: much the same shape as HTTP/2.

The price was three TCP connections and their handshakes. On your own computer a handshake takes almost no time. Across 100 ms of network, with TLS, each extra connection costs 200 ms before it carries its first request, and the server holds memory for all of them.

</details>

### 5. Design review

A team's mobile app loads its home screen with 30 separate small API calls over HTTP/1.1 and is slow on mobile networks. One engineer proposes HTTP/3, another a single endpoint that returns everything. What do you recommend?

<details><summary>Solution</summary>

Ask first how the calls depend on each other and how long the server takes for each.

If they are independent, turning on HTTP/2 or HTTP/3 at the edge is cheap and removes the six-at-a-time queueing without changing the app's code. Do that first and measure.

A combined endpoint helps when calls depend on each other, because it moves the waiting from the slow mobile network to the fast network inside your data center. It has a price: the screen waits for the slowest part, one failure may fail everything unless you design partial answers, the endpoint is tied to one screen, and caching becomes all or nothing.

HTTP/3 also helps with loss and with the handshake, but it cannot shorten a chain of dependent calls.

</details>

## Check your understanding

```quiz
? Which statement about `DELETE /carts/5/items/2` is right?
- It is safe, because sending the same delete a second time finds nothing left to remove and does no extra harm :: Safe means read-only. A delete asks for a change, so it is not safe.
+ It is idempotent but not safe :: Yes. It changes state, and repeating it has no further effect. The second attempt may answer 404.
- It is not idempotent, because the second request gets a different status code :: Idempotence is about the effect on the server, not about getting the same answer twice.
- It is both safe and idempotent, like GET :: GET only reads. DELETE removes something.
@ methods

? A service's error rate graph shows 0% while users report that checkout fails. The logs show responses `200 OK` with `{"ok": false, "reason": "db timeout"}`. What is wrong?
% Debugging
- The load balancer is caching successful responses :: The responses in the logs are the failing ones. The problem is what they claim.
+ Failures are reported with a success status, so monitoring and clients count them as successes :: Right. A server failure should be a 5xx, which tools can see without reading the body.
- The clients should retry every 200 response that they do not like :: That papers over it, and could repeat a checkout that partly worked.
- The database timeout is too short :: It may be, but that does not explain why the graph shows no errors.
@ status codes

? A shop keeps who is logged in using a session cookie. Why is HTTP still called stateless?
- Because cookies are stored only on the client, so no server keeps anything :: The server usually does keep a session record. It is the protocol that is stateless.
+ Each request can be understood by itself :: Yes. The cookie travels with each request. Where the session data lives is the application's business.
- Because each request travels on its own new connection, so nothing can be carried over from one to the next :: Connections are usually reused. That does not change what requests mean.
- Because the browser forgets cookies when a page is closed :: Many cookies outlive the page, and this has nothing to do with the protocol.
@ statelessness

? A client has an open, idle connection and sends one small request to a server far away. Roughly what does switching from HTTP/2 to HTTP/3 save on this request?
- One round trip, because QUIC combines the handshakes :: The connection is already open, so there is no handshake left to combine.
- Two round trips, the TCP and TLS handshakes :: Those were paid when the connection was opened, not on this request.
+ Practically nothing :: Right. It is one round trip in both. The gains are in opening connections and in coping with loss.
- The server work time, because HTTP/3 is binary :: HTTP/2 is binary too, and neither format changes how long your code runs.
@ versions

? Over HTTP/2, a page loads 40 images. On a train with a poor signal, all of them pause together now and then. Why?
% Architecture analysis
- HTTP/2 sends responses strictly in request order :: That is HTTP/1.1. HTTP/2 streams can finish in any order.
- The server allows only one stream at a time :: Then they would arrive one by one even with a good signal.
+ All streams share one TCP connection, which holds back later bytes until a lost packet is resent :: Yes. This is head-of-line blocking in the transport, which HTTP/3 avoids between streams.
- The browser has to look the server's name up in DNS again for each image, and a poor signal makes those lookups slow :: One lookup serves the whole connection.
! HTTP/2 removed one queue. Which layer still delivers strictly in order?
@ head-of-line blocking

? A server keeps an HTTP/1.1 connection open and sends a response with no `Content-Length` and without chunked encoding. What goes wrong?
- The client rejects it because the status line is incomplete :: The status line is unaffected.
+ The client cannot tell where the content ends, so it keeps waiting until the connection closes :: Right. The message has to say where it ends, or closing has to do it.
- TCP marks the end of the response with its own message boundary :: TCP is a stream of bytes and has no message boundaries.
- The next response overwrites the first one :: Nothing is overwritten. The client just cannot find the boundary.
! What does TCP know about where your message ends?
@ message format

? Your API offers `POST /transfers` to move money. A partner asks whether their code may resend it automatically after a network error. What do you answer, and what could you change so that the answer becomes yes?
% Design challenge
! What does POST promise about repeating?
= Not as it stands: **POST is not idempotent**, and after a network error they cannot know whether the transfer happened, so a resend may move the money twice.

To make it safe, the server must be able to **recognise a repeat**: the client creates a unique identifier for each transfer and sends it with every attempt, and the server records it and does the work only once. (Using `PUT` to an address chosen by the client, such as `/transfers/{id}`, gets the same effect, provided the server really treats a second PUT as the same transfer.)
@ methods
```

## Summary

- HTTP is **requests and responses**: a first line, header fields, an empty line and content. The message itself must say where it ends.
- The **method** says what you want. **Safe** methods only read; **idempotent** ones can be repeated without extra effect. Your code must keep those promises.
- The **status code** tells programs what happened. Use 4xx for the request's fault and 5xx for the server's.
- HTTP is **stateless**. Sessions are built on top, usually with cookies and a shared store.
- A new HTTPS connection costs round trips before the first request. **Reuse** removes them.
- **HTTP/2** multiplexes streams on one TCP connection. **HTTP/3** moves the streams into QUIC, which saves a round trip on opening and keeps a lost packet from stalling other streams.

Throughout, one step was left as a box marked "TLS": one round trip in which two strangers agree on a secret while others listen, and the client becomes sure who it is talking to. [The next chapter](https://sanoy24.github.io/system-design-academy-site/tls/index.md) opens that box.

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can write a valid HTTP/1.1 request by hand and explain each line
I can say whether a method is safe and idempotent, and what that allows a client to do
I can choose status codes so that clients and monitoring behave correctly
I can explain how a stateless protocol supports logged-in users
I can count the round trips for new and reused connections on HTTP/2 and HTTP/3
I can explain head-of-line blocking in HTTP/1.1, and what remains of it in HTTP/2
I ran the version experiment and could predict its output before running it
I can say when upgrading the HTTP version is unlikely to help
```
