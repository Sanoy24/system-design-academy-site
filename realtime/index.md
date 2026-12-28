# Real-Time Communication: Polling, SSE and WebSockets

> Four ways to push data to a browser: the delay and cost of polling, resuming an event stream, and the WebSocket handshake and frames up close.

Source: https://sanoy24.github.io/system-design-academy-site/realtime/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Only the client can open the connection, and every connection breaks one day. Give each event a position, so that a client can ask for what it missed.

A customer is waiting for a delivery and has the tracking page open. The driver marks the parcel "two stops away". The server knows. The database knows. The page still says "out for delivery", and will go on saying it until the customer reloads.

In [HTTP](https://sanoy24.github.io/system-design-academy-site/http/index.md) the client asks and the server answers. A server with news has no one to answer. So how do chat messages appear while you watch, and how does a price change on a screen nobody touched? And when the train enters a tunnel and the connection dies, what happens to the messages sent meanwhile?

## What you will learn

By the end you should be able to:

- Explain why request and response cannot push, and compare four ways around it.
- Calculate the delay and cost of polling.
- Read the Server-Sent Events format and use it to resume after a disconnect.
- Perform the WebSocket handshake and read a frame.
- Keep many connections open without being knocked over by them.
- Explain why several servers need a way to pass messages to each other.
- Protect a WebSocket endpoint.

You need [HTTP](https://sanoy24.github.io/system-design-academy-site/http/index.md) and [connections, timeouts and retries](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md).

## Start with waiting for a parcel

You expect a parcel. You can open the front door every five minutes and look. You can stand at the open door until it arrives, then go back in, then come to stand again for the next one. You can ask the courier to leave the line open on an intercom and read out news as it happens. Or you can have a telephone call, where both of you talk whenever you like.

These are, in order, short polling, long polling, Server-Sent Events and WebSockets.

The comparison is weak in one way. You would hear a telephone line go dead. A network connection can die silently, and both ends may believe for minutes that it is still there.

## Why the server cannot just send

A server cannot normally open a connection **to** a browser or a phone. The device sits behind [NAT and firewalls](https://sanoy24.github.io/system-design-academy-site/network-basics/index.md) that let replies in but not unexpected arrivals, and its address changes as it moves. So every technique here starts the same way: **the client opens the connection**. The question is only how long it is kept and who may speak on it.

## Short polling

**Short polling** means asking again and again on a timer. The server answers at once, with news or with "nothing".

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Server
  C->>S: anything new?
  S-->>C: no
  Note over S: news arrives
  C->>S: anything new?
  S-->>C: yes, here it is
```

1. The client asks and hears "no".
2. News arrives just after. It waits on the server.
3. At the next tick the client asks again and receives it.

**The delay.** An event is as likely to happen at any moment between two polls, so on average it waits **half the interval**, and at worst the whole interval, plus the network time. With a 5 second interval: 2.5 seconds on average, 5 at worst.

**The cost.** With 100,000 pages open and a 5 second interval, the server receives 100,000 ÷ 5 = **20,000 requests per second**, whether or not anything has happened. Suppose each client gets one piece of news a minute (an example). Then about 100,000 ÷ 60 ≈ 1,700 requests each second carry news, and more than 90% carry nothing. If headers in both directions add up to 800 bytes (also an example), that is 16 MB per second to say mostly "no".

Halving the interval halves the delay and doubles the load. Still, short polling is a good answer more often than it gets credit for. It is ordinary HTTP, works through everything, keeps no connection, and lets any server answer. For a report that is ready in a few minutes, polling every 10 seconds is correct engineering. A conditional request with an [ETag](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md#two-people-one-order) makes the "nothing changed" reply small.

## Long polling

**Long polling** keeps the request and delays the answer. The server holds it until there is news or until a time limit passes. The client then immediately asks again.

With news waiting, the reply leaves at once, so delay is close to one trip across the network. A client asking with "everything after message 41" also loses nothing between two requests: whatever arrived in the gap is returned by the next one.

The limit on holding matters. Proxies and load balancers close connections that stay silent. The guidance in [RFC 6202](https://www.rfc-editor.org/rfc/rfc6202) is that 120 seconds has worked in some experiments but **30 seconds is generally safer**. When it expires, the server replies "nothing" and the client asks again.

In the example above, with a 30 second hold, a client makes one request per message or per timeout, which comes to roughly 4,200 requests per second if messages arrive at random, against 20,000, and with far less delay.

The price: each waiting client is an open connection, every message still costs a full request and response with headers, and after each reply there is a gap until the next request arrives, so a burst of messages is delivered in batches. The server must also be able to hold many waiting requests cheaply. A [thread per request](https://sanoy24.github.io/system-design-academy-site/inside-a-server/index.md) does not scale to 100,000 waits; an event loop does.

## Server-Sent Events

**Server-Sent Events** (**SSE**) keeps one response open for ever and writes events into it as they happen. Browsers have it built in as `EventSource`, and the [HTML standard](https://html.spec.whatwg.org/multipage/server-sent-events.html) defines the format. The response has the type `text/event-stream` and is plain UTF-8 text:

```text
id: 42
event: status
data: {"order": 7, "status": "packed"}

: keep-alive

retry: 3000
data: first line
data: second line
```

- A **blank line ends an event**. Without it the client keeps waiting.
- `data` is the content. Several `data` lines are joined with newlines.
- `event` names a type; without it the type is `message`.
- `id` labels the event.
- `retry` sets how many milliseconds to wait before reconnecting.
- A line starting with `:` is a comment. It is ignored, which makes it useful as a sign of life. The standard suggests one about every 15 seconds, since some proxies drop quiet connections.

In the browser:

```js
const stream = new EventSource("/orders/7/events");
stream.addEventListener("status", e => show(JSON.parse(e.data)));
```

### Reconnecting and resuming

`EventSource` **reconnects by itself** when the stream ends. It also remembers the last `id` it received and sends it back in a `Last-Event-ID` header, so the server can continue from there.

The browser does only half of the job. The **server** has to keep past events and replay the ones after that id. If it ignores the header, the events sent while the client was away are simply lost, and nothing reports it.

Two more details from the standard. A response that is not `200` with the right content type makes the browser **give up**, without retrying, so a brief `503` during a deployment can silently end the updates until the page is reloaded. Watch for the `error` event and reconnect yourself when the stream is closed for good. And to tell a browser to stop reconnecting on purpose, answer `204 No Content`.

### The HTTP/1.1 connection limit

SSE goes one way: server to client. To send something, the client makes an ordinary request.

Over HTTP/1.1 each stream occupies a whole connection, and browsers allow only a few connections to one server, commonly six, [shared by all tabs](https://developer.mozilla.org/en-US/docs/Web/API/EventSource). Six open tabs of your site, and the seventh waits for ever, along with every other request to that server. Over [HTTP/2](https://sanoy24.github.io/system-design-academy-site/http/index.md#http-2-many-streams-on-one-connection) each stream is one of many on a single connection, with 100 a typical limit. Serve SSE over HTTP/2.

## WebSockets

A **WebSocket** is a two-way channel: after it opens, either side may send a message at any time. It is defined by [RFC 6455](https://www.rfc-editor.org/rfc/rfc6455).

### The opening handshake

It begins as an HTTP request that asks to **upgrade** the connection:

```text
GET /chat HTTP/1.1
Host: shop.example
Upgrade: websocket
Connection: Upgrade
Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==
Sec-WebSocket-Version: 13
Origin: https://shop.example
```

The server agrees with:

```text
HTTP/1.1 101 Switching Protocols
Upgrade: websocket
Connection: Upgrade
Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=
```

`Sec-WebSocket-Key` is 16 random bytes in Base64. To compute the reply, the server appends a fixed string from the RFC to the key, takes the SHA-1 [hash](https://sanoy24.github.io/system-design-academy-site/tls/index.md), and encodes that in Base64. This proves only that the server understood a WebSocket request, so that an ordinary server or cache cannot agree by accident. **It is not authentication and protects nothing.**

After `101`, the connection no longer speaks HTTP. Addresses use `ws://` and, over TLS, `wss://`. Use `wss://`. There is also [a way to run WebSockets inside one HTTP/2 stream](https://www.rfc-editor.org/rfc/rfc8441).

### Frames and masking

Data travels in **frames**. The smallest header is two bytes: one says whether this is the final piece of a message and what kind it is (the **opcode**: text, binary, close, ping or pong), the other gives the length. Longer payloads use 2 or 8 extra bytes for the length.

Every frame **from a client** is **masked**: the payload is combined, byte by byte, with a random 4-byte key that is sent just before it, using exclusive or (XOR, where applying the same key twice restores the original). This is not encryption, since the key travels with the data. It stops a hostile script in a browser from choosing the exact bytes on the wire, which could [confuse an intermediate cache into storing a fake response](https://www.rfc-editor.org/rfc/rfc6455#section-10.3). Server frames are not masked.

The word "Hello" from a client costs 11 bytes: 2 of header, 4 of mask and 5 of text. A long polling exchange for the same five bytes carries hundreds of bytes of headers.

### Ping, pong and closing

A **ping** frame asks the other side to answer with a **pong** carrying the same bytes. It does two jobs: it keeps middle boxes from treating the connection as idle, and it detects a dead peer. If no pong arrives in time, close and reconnect. This is the [heartbeat](https://sanoy24.github.io/system-design-academy-site/tcp-udp/index.md) you met with TCP, done by the application.

Browser code [cannot send pings](https://websockets.spec.whatwg.org/#ping-and-pong-frames). The browser answers the server's pings by itself, so a page that needs to detect a silent connection must send its own small application messages.

To end cleanly, each side sends a **close** frame with a code: `1000` for normal, `1001` for "going away", as when a server shuts down. Code `1006` is never sent; a library reports it when the connection vanished without a close.

### What WebSockets do not give you

A WebSocket carries messages in order over one TCP connection, and that is all.

- **No reconnection.** When it closes, your code must open a new one, with [exponential backoff and jitter](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#retries). The RFC asks clients to wait a random time before the first attempt and longer after each failure.
- **No resume.** Nothing remembers what the client had received.
- **No delivery confirmation.** `send` returning means the data was queued, not that it arrived. If the application must know, the other side has to reply "received message 41".
- **No request and reply.** To match answers to questions, put an id in your messages.
- **No automatic back-pressure** in the browser's `WebSocket` object: a fast sender can [fill the receiver's memory](https://developer.mozilla.org/en-US/docs/Web/API/WebSocket). A server must likewise bound what it queues for a slow client, and drop or disconnect one that cannot keep up.

Libraries add some of this. Know which parts yours adds.

## Missed messages and resuming

Every push channel breaks sometimes: tunnels, sleeping laptops, deployments. The reliable pattern is the same for all of them.

1. The server gives every event a **position**: a number that only grows within a stream (a chat room, an order).
2. It **stores** events before pushing them.
3. The client remembers the last position it has processed.
4. On reconnecting it says so, and the server replays what came after.
5. If the position is older than what the server still keeps, it says **reset**, and the client reloads the current state.

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Server
  S-->>C: event 41
  S-->>C: event 42
  Note over C: connection lost
  Note over S: events 43 and 44 stored
  C->>S: reconnect, last was 42
  S-->>C: events 43 and 44
```

1. The client receives 41 and 42.
2. The connection drops. The server keeps storing.
3. The client reconnects and states 42.
4. The server sends everything after 42.

The push is then only a fast path. The stored log is the truth. A replay can repeat an event the client already handled, if it processed one but dropped before recording it, so clients should ignore positions they have seen.

## Many open connections

A request lasts milliseconds. A push connection lasts hours, and that changes what limits a server.

**Memory.** An idle connection still costs kernel buffers, TLS state and whatever your program keeps for it. If that is 20 KB (an example; measure yours), 100,000 connections take 2 GB before any message is sent. The server also needs permission from the operating system to hold that many open files.

**Idle timeouts.** Every box on the path may close a quiet connection. An AWS Application Load Balancer's [idle timeout is 60 seconds](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-load-balancer-attributes.html) by default, and NGINX closes a proxied WebSocket after [60 seconds without data from the server](https://nginx.org/en/docs/http/websocket.html) unless configured otherwise. Send a heartbeat comfortably more often than the shortest timeout, for example every 25 or 30 seconds. At 100,000 connections and 30 seconds that is about 3,300 small messages a second, which is itself load.

**Reconnect storms.** A server holding 100,000 connections restarts. All of them reconnect at once: 100,000 TLS handshakes, authentications and replay queries within a second or so. The new server struggles, connections time out, and the clients try again. The cure is **jitter**: each client waits a random time first. Spread over 60 seconds, the same load is about 1,700 a second.

**Draining on deploy.** Replacing a server cuts every connection on it. **Draining** means: stop giving it new connections, then close the old ones gradually, with code `1001` or an application message that says "reconnect", over a few minutes. With 10 servers of 10,000 connections replaced one at a time and each drained over two minutes, about 83 clients a second move, not 10,000 at once. [Reverse proxies and load balancers](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md) explains the balancer's part.

**Uneven load.** A new server starts with no connections, and existing ones do not move. After a scale-out the old servers stay full until connections are recycled, so give connections a maximum lifetime, with jitter.

## More than one server

With two servers, Ann's connection is on server 1 and Ben's on server 2. Ann sends Ben a message. It arrives at server 1, which has no connection to Ben.

```mermaid
flowchart TB
  A["Ann"] --> S1["Server 1"]
  S1 --> M["Message relay<br/>shared by all servers"]
  M --> S2["Server 2"]
  S2 --> B["Ben"]
```

1. Ann's message reaches server 1, which stores it.
2. Server 1 hands it to a component that all servers can reach.
3. That component passes it to server 2, which subscribed on Ben's behalf.
4. Server 2 writes it to Ben's connection.

The usual tool is **publish and subscribe**, where senders post to a named channel and everyone listening receives it. Part 6 teaches it, with [message queues](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md). Two warnings for now: a relay that only forwards to current listeners loses messages for anyone disconnected at that moment, which is why the stored log above still matters; and if every server receives every message, adding servers stops helping.

## Authentication and security

A push connection needs the same checks as a request, and two extra ones.

**Who is this?** A browser's WebSocket constructor takes only [a URL and a list of subprotocols](https://websockets.spec.whatwg.org/), so you cannot add an `Authorization` header. The options are the session cookie, which the browser sends with the handshake; a token in the first message, with nothing else accepted until it is checked; or a short-lived, single-use ticket in the URL. Do not put long-lived tokens in a URL, because [URLs end up in logs](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html).

**Which site is asking?** A page on another site may start a WebSocket to yours, and the same-origin rules that protect `fetch` replies do not protect it. If the browser attaches your session cookie to that handshake, an attacker's page can open a socket as your logged-in user and read everything. This is **cross-site WebSocket hijacking**. The main defence: check the `Origin` header against an exact list of allowed sites, and reject the handshake otherwise. Also mark the cookie [`SameSite=Lax` or `Strict`](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html), an attribute that tells the browser not to send it on requests like this from other sites. Set it yourself, because browsers differ in what they do without it. A browser sets `Origin` and a script cannot change it. A program outside a browser can send any value, so this protects your users, not your server: authentication is still required.

**Still allowed?** A connection can outlive a session. Close it on logout and expiry, and check permission for each action and subscription, not only at the handshake. Limit message size and rate, since a client can send millions of messages on a connection you authenticated once.

## Build it

Two programs, standard library only, using free ports on your own machine.

### SSE with resume

The server keeps only the last five events. Save as `sse.py`:

```python
import threading
import urllib.request
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

log = deque(maxlen=5)        # the newest events only: (id, text)
news = threading.Condition()
last_id = 0

def publish(text):
    global last_id
    with news:
        last_id += 1
        log.append((last_id, text))
        news.notify_all()

class Stream(BaseHTTPRequestHandler):
    def do_GET(self):
        seen = self.headers.get("Last-Event-ID")
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        with news:
            seen = int(seen) if seen else last_id
            oldest = log[0][0] if log else last_id + 1
        if seen < oldest - 1:          # some events are gone for good
            self.send("event: reset\ndata: reload everything\n\n")
            seen = oldest - 1
        try:
            while True:
                with news:
                    news.wait_for(lambda: last_id > seen, timeout=1)
                    fresh = [e for e in log if e[0] > seen]
                for number, text in fresh:
                    self.send(f"id: {number}\ndata: {text}\n\n")
                    seen = number
                if not fresh:
                    self.send(": keep-alive\n\n")    # a comment
        except OSError:
            pass                              # the reader has gone

    def send(self, text):
        self.wfile.write(text.encode())
        self.wfile.flush()

    def log_message(self, *args):
        pass

def read(url, count, position=None):
    """Read `count` events and hang up. Returns the last id seen."""
    headers = {"Last-Event-ID": str(position)} if position else {}
    request = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(request, timeout=5) as stream:
        event = {}
        while count:
            line = stream.readline().decode().rstrip("\n")
            if line.startswith(":"):
                continue
            if line:
                name, _, value = line.partition(": ")
                event[name] = value
                continue
            print("   ", event)          # a blank line ends an event
            position = event.get("id", position)
            event, count = {}, count - 1
    return position

server = ThreadingHTTPServer(("127.0.0.1", 0), Stream)
server.daemon_threads = True
threading.Thread(target=server.serve_forever, daemon=True).start()
url = f"http://127.0.0.1:{server.server_port}/events"

for text in ("order placed", "paid", "packed"):
    publish(text)
print("first connection, asking from event 1")
position = read(url, 2, 1)
print("offline; two more events happen")
publish("shipped")
publish("out for delivery")
print("reconnect with Last-Event-ID", position)
position = read(url, 2, position)
print("offline for a long time; six more events happen")
for n in range(1, 7):
    publish(f"update {n}")
print("reconnect with Last-Event-ID", position)
read(url, 3, position)
server.shutdown()
```

Run `python sse.py`:

```text
first connection, asking from event 1
    {'id': '2', 'data': 'paid'}
    {'id': '3', 'data': 'packed'}
offline; two more events happen
reconnect with Last-Event-ID 3
    {'id': '4', 'data': 'shipped'}
    {'id': '5', 'data': 'out for delivery'}
offline for a long time; six more events happen
reconnect with Last-Event-ID 5
    {'event': 'reset', 'data': 'reload everything'}
    {'id': '7', 'data': 'update 2'}
    {'id': '8', 'data': 'update 3'}
```

- The first reader took two events and left. It returned saying `3` and received 4 and 5: **nothing missed**, although both happened while it was away.
- The last time, six events had passed and only five are kept. Event 6 is gone. The server said so with `reset`, instead of sending 7 as if nothing were missing.

The server writes a comment each second when idle. That is far more often than needed, and lets it notice a reader that has left.

### A WebSocket by hand

Save as `ws.py`:

```python
import base64
import hashlib
import socket
import struct
import threading

MAGIC = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"   # fixed by RFC 6455
TEXT, CLOSE, PING, PONG = 1, 8, 9, 10

def accept_value(key):
    digest = hashlib.sha1((key + MAGIC).encode()).digest()
    return base64.b64encode(digest).decode()

def frame(opcode, payload, mask=None):
    """One whole message in one frame, up to 65,535 bytes."""
    head = bytes([0x80 | opcode])           # 0x80: final fragment
    masked = 0x80 if mask else 0
    if len(payload) < 126:
        head += bytes([masked | len(payload)])
    else:
        head += bytes([masked | 126]) + struct.pack("!H", len(payload))
    if mask:
        payload = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        head += mask
    return head + payload

def read_frame(stream):
    first, second = stream.read(2)
    length = second & 127
    if length == 126:
        length = struct.unpack("!H", stream.read(2))[0]
    mask = stream.read(4) if second & 128 else None
    payload = stream.read(length)
    if mask:
        payload = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
    return first & 15, payload, mask is not None

def serve(listener):
    conn, _ = listener.accept()
    with conn, conn.makefile("rb") as stream:
        headers = {}
        stream.readline()                          # request line
        while (line := stream.readline().decode().strip()):
            name, _, value = line.partition(":")
            headers[name.lower()] = value.strip()
        if headers.get("origin") != "https://shop.example":
            conn.sendall(b"HTTP/1.1 403 Forbidden\r\n\r\n")
            return
        key = headers["sec-websocket-key"]
        conn.sendall((
            "HTTP/1.1 101 Switching Protocols\r\n"
            "Upgrade: websocket\r\nConnection: Upgrade\r\n"
            f"Sec-WebSocket-Accept: {accept_value(key)}\r\n\r\n"
        ).encode())
        while True:
            opcode, payload, masked = read_frame(stream)
            if not masked:          # a client must always mask
                return
            if opcode == TEXT:
                conn.sendall(frame(TEXT, b"got " + payload))
            elif opcode == PING:
                conn.sendall(frame(PONG, payload))
            elif opcode == CLOSE:
                conn.sendall(frame(CLOSE, payload[:2]))
                return

def connect(port, origin):
    conn = socket.create_connection(("127.0.0.1", port), timeout=5)
    key = "dGhlIHNhbXBsZSBub25jZQ=="    # the RFC's sample key
    conn.sendall((
        "GET /chat HTTP/1.1\r\nHost: shop.example\r\n"
        "Upgrade: websocket\r\nConnection: Upgrade\r\n"
        f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n"
        f"Origin: {origin}\r\n\r\n").encode())
    stream = conn.makefile("rb")
    print(" ", stream.readline().decode().strip())
    while (line := stream.readline().decode().strip()):
        print(" ", line)
    return conn, stream

listener = socket.create_server(("127.0.0.1", 0))
port = listener.getsockname()[1]
for origin in ("https://evil.example", "https://shop.example"):
    threading.Thread(target=serve, args=(listener,)).start()
    print("handshake from", origin)
    conn, stream = connect(port, origin)
    if origin.startswith("https://shop"):
        mask = bytes.fromhex("37fa213d")  # must be random in real use
        sent = frame(TEXT, b"Hello", mask)
        print("client sends:", sent.hex(" "))
        for data in (sent, frame(PING, b"alive?", mask),
                     frame(CLOSE, struct.pack("!H", 1000), mask)):
            conn.sendall(data)
            opcode, payload, _ = read_frame(stream)
            print("  reply: opcode", opcode, payload)
    stream.close()
    conn.close()
listener.close()
```

Run `python ws.py`:

```text
handshake from https://evil.example
  HTTP/1.1 403 Forbidden
handshake from https://shop.example
  HTTP/1.1 101 Switching Protocols
  Upgrade: websocket
  Connection: Upgrade
  Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=
client sends: 81 85 37 fa 21 3d 7f 9f 4d 51 58
  reply: opcode 1 b'got Hello'
  reply: opcode 10 b'alive?'
  reply: opcode 8 b'\x03\xe8'
```

- The handshake from another origin got `403` before any WebSocket existed.
- The accept value equals the example in the RFC, and `81 85 37 fa 21 3d 7f 9f 4d 51 58` is the RFC's example of a masked "Hello". `81` is final fragment plus text; `85` is masked plus length 5.
- The ping came back as opcode 10, a pong, and the close was echoed with code 1000 (`03 e8`).

This is for reading, not for use. It handles one frame per message and no lengths above 65,535, assumes well-formed headers, sends no pings of its own, and has no limits. Use a maintained library.

## Worked example: a delivery tracker

A shop shows live order status. At peak, 50,000 pages are open. Each order changes about 6 times in an hour (an example).

**How much news?** 50,000 × 6 ÷ 3,600 ≈ **83 events per second**. Very little.

**Short polling every 10 s:** 5,000 requests per second, average delay 5 s. Simple, and 98% of replies say nothing (83 of 5,000 carry news).

**SSE:** 50,000 open streams, delay well under a second. Events: 83 writes a second. Heartbeats every 30 s: about 1,700 writes a second. Memory at 20 KB each: 1 GB.

**WebSocket:** the same numbers, plus reconnection and resume code to write. The page only listens, so the second direction buys nothing.

**Choice.** If a 5 second delay is acceptable to the business, poll: 5,000 cheap requests per second need no new machinery and no sticky state. If the status must move at once, use SSE over HTTP/2, with positions and replay, jittered reconnects, and a relay between servers. Choose WebSockets when the page must talk back often, as in chat.

## Trade-offs

| | Delay | Direction | Main cost |
|---|---|---|---|
| Short polling | Half the interval on average | Client asks | Empty requests |
| Long polling | About one network trip | Client asks, server waits | A request per message |
| SSE | About one network trip | Server to client | Open connections |
| WebSocket | About one network trip | Both | Connections, and your own protocol |

Also count the operational cost. Polling works with every proxy and every deploy. Persistent connections need heartbeats, draining, resume and a relay. A mobile app in the background cannot keep a socket alive reliably, so phones use the platform's push notification service for that, as in [the notification service project](https://sanoy24.github.io/system-design-academy-site/design-notifications/index.md).

## In real systems

**Discord's** [gateway](https://docs.discord.com/developers/events/gateway) is a WebSocket with everything in this chapter built on top. The server tells the client how often to send heartbeats, and the client delays its first one by a random fraction of that interval. A missing acknowledgement means the connection is dead. Events carry sequence numbers, and after a disconnect a client can **resume** from the last number and have the missed events replayed. When the session can no longer be resumed, it must identify again, which is rate limited.

**Slack** described [reconnect storms](https://slack.engineering/flannel-an-application-level-edge-cache-to-make-slack-scale/), when many clients connect at once, such as after a whole office loses its network, and built an edge cache so that those clients do not all fetch their data from the core servers.

## Common mistakes

**Assuming a connection is alive because nothing failed.** Without heartbeats, a dead one can look healthy for a long time.

**Reconnecting at once, in step with everyone else.** Add jitter.

**Pushing without storing.** Every disconnect then loses data silently.

**Forgetting `Origin`** on a WebSocket that trusts cookies.

**Testing with one server.** The missing relay shows up on the day you add the second.

**Unbounded send queues.** One phone on a slow network can consume the server's memory.

**WebSockets for everything.** Ordinary requests give you status codes, caching and balancing for free. Use the socket for what must be pushed.

## Exercises

### 1. Price the polling

10,000 dashboards poll every 2 seconds. Give requests per second and average delay. What does a 30 second interval change?

<details><summary>Solution</summary>

10,000 ÷ 2 = **5,000 requests per second**, average delay **1 s**. At 30 s: about 333 per second and 15 s average. The right interval comes from how stale the number may be.

</details>

### 2. The server restarts

In `sse.py`, event ids are a counter in memory. A client at position 11 reconnects to a restarted server that has published only 3 events. What happens?

<details><summary>Solution</summary>

`seen` is 11 and `last_id` is 3. No reset is sent, since 11 is not older than the oldest event, and nothing is "greater than 11", so the client **receives nothing** until the counter passes 11, and silently misses events 1 to 11 of the new run. Fix it by storing the log durably, or by making the id include an identifier of the run and sending `reset` when it differs. Also reset when the position is greater than `last_id`.

</details>

### 3. Find the drop

Users report that a chat socket dies after about a minute of silence, only in production. Explain and fix.

<details><summary>Solution</summary>

Something between client and server, typically a load balancer or proxy, closes idle connections at 60 seconds. Development has no such box. Send pings or application heartbeats every 25 to 30 seconds, check the configured timeouts, and still handle reconnect and resume, since connections will drop for other reasons.

</details>

### 4. Plan a deploy

20 servers hold 30,000 sockets each. Each server must be replaced. Reconnect handling costs one server 2 ms of processor time per client, and you have the equivalent of 4 spare cores. How fast may you drain?

<details><summary>Solution</summary>

4 cores give 4,000 ms of processor time per second, so 4,000 ÷ 2 = **2,000 reconnects per second** at the very most. Keeping half as headroom, drain 1,000 a second: 30 seconds per server, about 10 minutes for all 20, one at a time. Real limits may be elsewhere, such as the database answering replay queries, so measure. A client can be moved twice if it reconnects to a server that has not been replaced yet, which argues for replacing in groups or directing new connections to new servers.

</details>

## Check your understanding

```quiz
? A client polls every 8 seconds. About how long, on average, does an event wait before the client asks for it?
- 8 seconds, which is the whole polling interval :: That is the worst case, for an event just after a poll.
- No time, since polling is immediate :: The event waits on the server until the next poll.
+ 4 seconds, half the interval :: Yes. Events fall evenly between polls.
- 16 seconds, two intervals :: The next poll is never more than one interval away.
@ polling

? What does `Sec-WebSocket-Accept` prove?
- That the user making the request is logged in :: It is computed from the client's random key and a public string.
- That the traffic is encrypted :: Encryption comes from TLS, with `wss://`.
- That the page's origin is allowed :: The server has to check `Origin` itself.
+ Only that the server understood the WebSocket request :: Right. Anyone can compute it, so it protects nothing.
@ handshake

? An SSE client reconnects and sends `Last-Event-ID: 90`. The server ignores the header. What happens?
! Who holds the events that were sent while the client was away?
+ Events sent during the gap are lost without any error :: Yes. The browser only states its position. The server must replay.
- The browser fetches the missing events from its cache :: It never received them.
- The connection fails with status 400 :: An ignored header causes no error.
- TCP retransmits them on the new connection :: TCP's promise ended with the old connection.
@ resume

? A site authenticates its WebSocket with a cookie marked `SameSite=None`, which browsers may send from other sites too. It does not check `Origin`. What can another website do?
% Scenario
- Nothing, because browsers block every connection from another site :: WebSocket handshakes from other sites are allowed, and this cookie may travel with them.
- Read the cookie's value and keep it :: The page cannot read the cookie. It can only cause it to be sent.
+ Open a socket as the visiting user and read the messages :: Right. This is cross-site WebSocket hijacking.
- Only see that the server exists, without sending anything :: The socket is fully usable in both directions.
@ security

? A server holding 200,000 sockets restarts, and then keeps falling over. Clients reconnect immediately on close. What is the first fix?
% Debugging
- Send heartbeats on every socket more often :: That adds load and does nothing about the arrival spike.
+ Random delay and backoff before reconnecting :: Yes. It spreads the handshakes over time.
- Switch from WebSocket to SSE :: SSE clients reconnect too, and would arrive together.
- Make each socket's buffers larger :: Memory per connection is not what spikes here.
@ reconnect storms

? Why does a browser client mask the frames it sends?
+ So a script cannot choose the exact bytes on the wire and fool intermediaries :: Yes. The random key makes the bytes unpredictable to the script.
- To encrypt each message so that others on the network cannot read it :: The key is sent with the data, so anyone can unmask it.
- To detect corrupted data :: Masking is not a checksum.
- To compress the payload :: XOR leaves the length unchanged.
@ frames

? Two chat servers work alone, but users on different servers cannot message each other. What is missing?
% Architecture analysis
- Sticky sessions on the balancer :: They keep a user on one server, and the two users are still on different ones.
- A longer idle timeout on every connection to both of the servers :: Connections are healthy. The message has no route.
- Masking on server frames :: Server frames are not masked, and that has nothing to do with routing.
+ A way for servers to pass messages to one another :: Right, such as publish and subscribe, plus stored history.
@ several servers

? A live sports page shows scores to 2 million readers, who send nothing back. Scores change a few times a minute and a delay of 10 seconds is fine. What would you use, and why?
% Design challenge
! Can one reply be shared by many readers?
= **Short polling** of a cacheable address, about every 5 to 10 seconds. The same reply serves everyone, so a CDN or cache can answer nearly all requests and the origin sees very little. There are no connections to hold, no reconnect storms and no relay.

SSE would also work and be faster, but means 2 million open connections for a requirement that does not ask for them. WebSockets add a direction nobody uses.
@ choosing
```

## Summary

- The client must open the connection. **Short polling** asks on a timer: delay is half the interval on average, and most requests may be empty.
- **Long polling** holds the request until there is news.
- **SSE** is one long text response, with automatic reconnection and `Last-Event-ID`. Over HTTP/1.1 it uses up the browser's few connections.
- **WebSocket** is a two-way channel after an HTTP upgrade, with frames, client masking and pings, and no reconnect or resume of its own.
- Store events with positions and replay them. Heartbeat, add jitter, drain gently, and relay between servers.
- Check `Origin` and authenticate.

So far every example has had clients talking to "the server", while this chapter has already needed several of them and something in front to share out connections and drain them. That something has been doing a lot of quiet work. [Reverse proxies and load balancers](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md) is next.

## Mastery checklist

```checklist
I can calculate the delay and request rate of polling
I can explain how long polling differs from short polling
I can write an SSE event and resume with Last-Event-ID
I can describe the WebSocket handshake and read a short frame
I can name what WebSockets leave to the application
I can design resume with positions, replay and reset
I can plan for idle timeouts, reconnect storms and draining
I can protect a WebSocket with authentication and an Origin check
```
