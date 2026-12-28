# TCP and UDP

> What UDP leaves to you, and how TCP adds sequence numbers, retransmission, flow control and congestion control. Handshake costs, TIME_WAIT and QUIC.

Source: https://sanoy24.github.io/system-design-academy-site/tcp-udp/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> TCP repairs loss and order, and makes you wait for it. UDP delivers what arrives, and leaves the rest to you.

A player in an online game presses "jump". A bank's server records a transfer. Both send a few bytes across the same internet, and both will sometimes lose a packet on the way. What should happen next?

For the transfer the answer is obvious: send it again until it arrives, exactly once, in order with everything else. For the jump it is far less obvious. By the time a resent packet lands, half a second late, the game has moved on. Delivering it now is worse than useless, and making newer positions queue behind it is worse still.

The previous chapter left you with a network that delivers packets if it can, in any order, sometimes twice, sometimes never. This chapter is about the two standard things to build on it: **UDP**, which adds almost nothing, and **TCP**, which adds a great deal. Choosing between them, and knowing what each really promises, decides how your system behaves on a bad day.

## What you will learn

Nearly every connection in a system you design (to a database, a cache, another service) is a TCP connection or something built to replace one. Its behaviour explains why the first request is slow, why throughput falls on distant links, and why a dead server can go unnoticed for minutes.

By the end you should be able to:

- Say what **UDP** provides and what it leaves to you.
- Explain how **TCP** uses **sequence numbers**, **acknowledgements** and **retransmission** to turn lossy packets into a reliable stream.
- Draw the **three-way handshake** and count its cost in **round trips**.
- Explain why a receiver limits a sender (**flow control**) and why the network does too (**congestion control**, including **slow start**).
- Recognise **head-of-line blocking**, **TIME_WAIT** and half-open connections.
- Say what **QUIC** changes and why.
- Choose a transport for a given job and defend it.

You need [Networks, IP Addresses and Ports](https://sanoy24.github.io/system-design-academy-site/network-basics/index.md) (packets, ports, sockets, NAT) and [Latency and Throughput](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md).

## Start with two ways of sending

Imagine telling a friend directions.

You could send **postcards**, one per instruction, and forget about them. Each is complete in itself. It is cheap and quick. A postcard may go missing, or "turn left" may arrive after "turn right", and you will never know.

Or you could make a **phone call**. You first check that your friend is on the line. You speak, they say "mm-hm", and if the line crackles they say "sorry, after the bridge?" and you repeat it. If they are writing slowly, you slow down. If the line is bad, you both speak more carefully. You end by saying goodbye.

UDP is the postcard. TCP is the phone call.

The weak point of the comparison: a phone company gives your call a real line. TCP has no line. The "call" exists only as notes kept by the two machines at the ends, while the packets travel by the same best-effort network as any postcard. Keep that in mind, because it explains why a TCP connection can be dead for a long time without either end knowing.

The **transport layer** is the part of the operating system that does this work. Its first job is shared by both protocols: use **port numbers** to hand data to the right program, and a **checksum** (a number computed from the bytes) to detect most damage.

## UDP: send and forget

The **User Datagram Protocol** (RFC 768) sends a **datagram**: one self-contained message. Its whole header is 8 bytes:

```text
| source port (2) | destination port (2) |
| length (2)      | checksum (2)         |
| data ...                               |
```

UDP promises that *if* a datagram arrives, you receive it whole, as one message, with the boundaries you sent. It does not promise that it arrives, arrives once, or arrives in order. There is no set-up: the first packet carries data.

Datagrams have a size limit, 65,507 bytes over IPv4, but you should stay far below it. A large datagram is split into IP fragments, and losing any one of them loses the whole message. About 1,200 bytes is a common safe choice, under the MTU of nearly every path.

Here are a UDP server and client in one program, `udp.py`:

```python
import socket

server = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)  # DGRAM: UDP
server.bind(("127.0.0.1", 0))

client = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
for text in ("turn left", "then right", "stop"):
    client.sendto(text.encode(), server.getsockname())     # no connect

server.settimeout(1)
for _ in range(3):
    data, sender = server.recvfrom(2048)
    print(len(data), data.decode())

nobody = ("127.0.0.1", server.getsockname()[1])
server.close()
count = client.sendto(b"anyone there?", nobody)
print("sent", count, "bytes to nobody")
```

```text
9 turn left
10 then right
4 stop
sent 13 bytes to nobody
```

Two things to notice. Three sends produced three receives, each one a whole message. And sending to a port with nobody listening "succeeded": `sendto` returning means the data left your program, and nothing more. (On loopback, datagrams arrive in order and are rarely lost. Do not take that as a property of UDP.)

## Building reliability yourself

To understand what TCP does, do a little of it by hand. Suppose you must deliver four messages over UDP, and the network loses packets.

The simplest plan has three parts:

1. Give every message a number.
2. The receiver replies to each with an **acknowledgement** (ACK) naming the number.
3. The sender waits for the ACK. If it does not come in time, it sends the message again (a **retransmission**).

This is called **stop-and-wait**. `lossy.py` runs it, with a receiver that pretends the network loses two particular packets, so that every run behaves the same:

```python
import socket
import threading

server = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
server.bind(("127.0.0.1", 0))
address = server.getsockname()

def receiver():
    expected, arrivals = 1, 0
    while expected <= 4:
        data, sender = server.recvfrom(100)
        arrivals += 1
        number = int(data.split()[0])
        if arrivals == 2:                   # pretend: message lost
            print("          network loses message", number)
            continue
        if number == expected:
            print("          receiver keeps", data.decode())
            expected += 1
        else:
            print("          receiver ignores repeat of", number)
        if arrivals == 4:                   # pretend: ACK lost
            print("          network loses ACK", number)
            continue
        server.sendto(str(number).encode(), sender)
    server.settimeout(1)

thread = threading.Thread(target=receiver)
thread.start()

client = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
client.settimeout(0.3)
for number, word in enumerate(["to", "be", "or", "not"], start=1):
    while True:
        print(f"send {number}")
        client.sendto(f"{number} {word}".encode(), address)
        try:
            while int(client.recv(100)) != number:
                pass                        # an old ACK: keep waiting
            break
        except TimeoutError:
            print(f"no ACK for {number}, send again")
thread.join()
```

```text
send 1
          receiver keeps 1 to
send 2
          network loses message 2
no ACK for 2, send again
send 2
          receiver keeps 2 be
send 3
          receiver keeps 3 or
          network loses ACK 3
no ACK for 3, send again
send 3
          receiver ignores repeat of 3
send 4
          receiver keeps 4 not
```

Look closely at the two losses. When the *message* was lost, sending it again was plainly right. When only the *ACK* was lost, the sender could not tell the difference, sent it again, and the receiver got it twice. Only the number let the receiver discard the repeat. You met this in [the first chapter](https://sanoy24.github.io/system-design-academy-site/what-is-system-design/index.md): silence does not say whether the work was done, so repeating must be harmless.

Stop-and-wait is correct and very slow. It sends one message per round trip. If a round trip takes 100 ms, that is ten messages a second, however fast the link is. TCP's answer is to have many unacknowledged pieces in flight at once, and most of its complexity follows from that decision.

## Round trips: the unit of network time

The **round-trip time** (RTT) is how long it takes for something to reach the other end and an answer to return. It is the number that governs network performance.

It has a floor set by physics. Light in optical fibre travels at about 200,000 km per second, roughly two thirds of its speed in a vacuum. For two places 6,000 km apart, one way is at least 6,000 ÷ 200,000 = 0.03 s, so the RTT is at least **60 ms**. Real cables do not run straight and routers add delay, so expect more. No hardware upgrade removes it. Only moving the two ends closer does.

| Between | Typical RTT (orders of magnitude) |
|---|---|
| Two programs on one machine | well under 0.1 ms |
| Two servers in one data centre | under 1 ms |
| Two cities in one country | 10 to 50 ms |
| Two continents | 80 to 300 ms |

From here on, count costs in round trips. "It takes 3 RTTs before the first byte" means 3 ms inside a data centre and nearly half a second between continents.

## TCP: a reliable stream of bytes

The **Transmission Control Protocol** (RFC 9293 is its current specification) gives two programs a **connection**: a two-way channel where bytes written at one end come out at the other, in order, without gaps or repeats, for as long as the connection holds.

The network offers no such thing, so both ends keep state: what has been sent, what has been acknowledged, what has arrived, how fast to go. A connection *is* that pair of notes, identified by the five-tuple of the previous chapter. Routers in between know nothing about it (NATs and firewalls do keep their own record).

### Sequence numbers and acknowledgements

TCP numbers **bytes**, not messages. Each piece it sends, called a **segment**, carries the **sequence number** of its first byte. The receiver replies with an **acknowledgement number**: the next byte it is waiting for, which means "I have everything before this".

```mermaid
sequenceDiagram
  participant A as Sender
  participant B as Receiver
  A->>B: seq 1000, 500 bytes
  B->>A: ack 1500
  A--xB: seq 1500, 500 bytes (lost)
  A->>B: seq 2000, 500 bytes
  B->>A: ack 1500 again
  A->>B: seq 1500, 500 bytes, resent
  B->>A: ack 2500
```

1. Bytes 1000 to 1499 arrive. The receiver asks for 1500.
2. The next segment is lost.
3. The one after arrives, leaving a gap. The receiver keeps it aside and again asks for 1500, a **duplicate ACK**.
4. The sender resends the missing bytes. (The diagram is shortened: as described below, it normally waits for three duplicates or a timer.)
5. The gap is filled, so one ACK covers everything up to 2499.

Because ACKs are cumulative, a lost ACK often does no harm: the next one covers it. An option called **selective acknowledgement** (SACK, RFC 2018) lets the receiver also list the later blocks it holds, so the sender resends only what is missing.

The sender decides something is lost in two ways:

- **Fast retransmit.** Three duplicate ACKs in a row suggest that later data is arriving and one segment is not, so it is resent at once (RFC 5681).
- **Retransmission timeout.** If nothing is acknowledged for long enough, it resends anyway. The wait is computed from measured RTTs and doubles after each failure. Before any measurement it is 1 second (RFC 6298). The RFC also sets a 1 second minimum, though Linux uses a lower one, [200 ms](https://github.com/torvalds/linux/blob/master/include/net/tcp.h).

A timeout is far more costly than a fast retransmit. Losing the *last* segment of a response is the awkward case: nothing follows it to produce duplicate ACKs, so the sender may sit waiting for the timer. Modern stacks have extra probes for this, but it is one reason that a little packet loss shows up so clearly in [tail latency](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md).

### The handshake

Before any data, the two ends must agree that both exist and choose their starting sequence numbers. This is the **three-way handshake**.

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Server
  C->>S: SYN, my start is x
  S->>C: SYN-ACK, my start is y, got x
  C->>S: ACK, got y
  C->>S: request (may travel with the ACK)
  S->>C: response
```

1. The client sends a **SYN** (synchronise) segment with its starting number.
2. The server replies with its own SYN and acknowledges the client's.
3. The client acknowledges the server's. It may send data immediately.

Why three messages? Each direction has its own numbering, and each number must be sent and confirmed. The middle message does two jobs at once. Confirming also protects against an old, delayed SYN from a past connection: the server's reply would acknowledge a number the client no longer recognises, and the client refuses it. Starting numbers are chosen to be hard to guess, so that an outsider cannot easily inject data.

**The cost is one full round trip before the request can leave.** With a 100 ms RTT, a new connection spends 100 ms before the server hears the question. Encryption adds more ([TLS](https://sanoy24.github.io/system-design-academy-site/tls/index.md)). This is why systems keep connections open and reuse them ([Connection Pooling, Timeouts and Retries](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md)).

Failures at this stage look different from each other:

- Nothing listening on the port: the machine answers with a **reset** (RST), and you see "connection refused" immediately.
- Packets dropped or machine gone: no answer. The client resends the SYN with growing gaps, and can take a minute or more to give up unless you set a timeout.
- Server too busy: the operating system keeps a limited queue of half-finished and not-yet-accepted connections. When it is full, new attempts are dropped or delayed. An attacker can fill it on purpose with SYNs and never finish, a **SYN flood**. Linux can resist with [SYN cookies](https://docs.kernel.org/networking/ip-sysctl.html), which encode the needed information in the reply so nothing has to be stored.

### A stream has no message boundaries

This is the most common surprise in network programming. TCP carries **bytes**, not messages. If you write `hello` and then `world`, the other side may read `helloworld`, or `hel` and then `loworld`. `stream.py` shows it, and the fix:

```python
import socket
import struct
import time

def pair():
    listener = socket.create_server(("127.0.0.1", 0))
    client = socket.create_connection(listener.getsockname())
    server, _ = listener.accept()
    return client, server

# Without framing: two sends, but what does one read give?
client, server = pair()
client.sendall(b"hello")
client.sendall(b"world")
time.sleep(0.2)                       # let both arrive
print("one read got:", server.recv(100))

# With framing: each message is preceded by its length in 4 bytes.
def send_message(sock, body):
    sock.sendall(struct.pack("!I", len(body)) + body)

def read_exactly(sock, count):
    data = b""
    while len(data) < count:
        piece = sock.recv(count - len(data))
        if not piece:
            raise ConnectionError("closed in the middle of a message")
        data += piece
    return data

def read_message(sock):
    (length,) = struct.unpack("!I", read_exactly(sock, 4))
    return read_exactly(sock, length)

send_message(client, b"hello")
send_message(client, b"world")
print("framed:", read_message(server), read_message(server))

client.close()
print("after close, a read returns:", server.recv(100))
```

```text
one read got: b'helloworld'
framed: b'hello' b'world'
after close, a read returns: b''
```

The first line is what this run did. TCP is free to do otherwise: a single `recv` may return any non-empty prefix of what has arrived.

So every protocol on top of TCP must mark where messages end. The two usual ways are a **length in front**, as here, or a **delimiter**, such as the blank line that ends HTTP headers. Code that assumes "one `recv` is one message" works in testing and fails under load.

The last line matters too. An empty read means the other side has closed. It is how you learn that no more data is coming.

### What an ACK does not mean

An acknowledgement comes from the other **operating system**. It says the bytes reached its memory. It does not say the program read them, processed them or saved them. If the server process crashes just afterwards, TCP has done its job perfectly and your order is lost.

Likewise `sendall` returning means only that the bytes were handed to your own operating system. To know that work was done, the application must send its own reply, and you are back to timeouts and [safe repetition](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md).

## Flow control: do not drown the receiver

Suppose the sender is fast and the receiving program is slow. Data piles up in the receiver's memory. **Flow control** prevents it overflowing.

Every ACK carries the **receive window**: how many more bytes the receiver has room for. The sender never has more than that in flight. If the program stops reading, the window shrinks to zero and the sender stops, probing now and then to see whether it has opened. Your `sendall` then blocks. This is **backpressure**: slowness at one end travels back to the other, and you will meet the idea again with queues.

The window field is only 16 bits, so it holds at most 65,535 bytes. That matters because a sender can have at most one window in flight per round trip:

```text
throughput ≤ window ÷ RTT
65,535 bytes ÷ 0.1 s = 655,350 bytes/s ≈ 5.2 Mbit/s
```

On a 100 ms path, that would cap a connection at about 5 Mbit/s on a link of any speed. The fix is **window scaling** (RFC 7323), agreed during the handshake, which multiplies the field by a power of two. Modern systems use it automatically, though a badly configured firewall that strips the option brings the old limit back.

Turn the formula round to find how much must be in flight to fill a link. It is the **bandwidth-delay product**: at 1 Gbit/s and 100 ms, 125,000,000 bytes/s × 0.1 s = 12.5 MB.

## Congestion control: do not drown the network

The receiver may have plenty of room while a router halfway along is overflowing. The routers do not say so directly, so each sender must find out for itself how much the path can take, and share it with everyone else using it.

Without this, a network can fall into **congestion collapse**: queues overflow, senders retransmit, the extra copies fill the queues further, and very little useful data gets through although every link is busy. The problem was described for the early internet in 1984 (RFC 896), and **congestion control** is the answer built into TCP.

The sender keeps a second limit, the **congestion window** (cwnd), and may have in flight no more than the smaller of the two windows. It adjusts cwnd by watching what happens.

**Slow start.** A new connection does not know the path, so it begins small: typically [10 segments](https://www.rfc-editor.org/rfc/rfc6928), about 14 kB. Each ACK lets it enlarge the window, so that the window roughly **doubles every round trip**. Despite the name it grows fast. It is "slow" compared with blasting a full window at once.

**Congestion avoidance.** After passing a threshold, or after the first loss, growth becomes gentle: in the classic algorithm, about one segment per round trip.

**Back off on loss.** A lost packet is read as a sign of a full queue. The window is cut sharply (halved in the classic algorithm) and climbs again. The result is a sawtooth: probe upwards, hit a limit, retreat, repeat.

The classic rules are in RFC 5681. The default in Linux, Windows and Apple systems today is **CUBIC** (RFC 9438), which recovers faster on long, fast paths by growing along a cubic curve. Google's **BBR** takes another approach, estimating the path's capacity and delay rather than waiting for loss. All share the same idea: the sender's speed is discovered, not configured.

Two consequences matter for design.

**Loss is read as congestion, even when it is not.** A radio link that drops packets because of interference causes TCP to slow down, although no queue was full.

**New connections are slow connections.** The next program counts the round trips needed to send a response, assuming no loss and no other limit, `slowstart.py`:

```python
SEGMENT = 1460                      # data bytes in one segment

def round_trips(size, window_segments=10):
    sent, trips = 0, 0
    while sent < size:
        sent += window_segments * SEGMENT
        window_segments *= 2        # slow start: double each round
        trips += 1
    return trips

print(f"{'response':>9} {'round trips':>12} {'at 100 ms RTT':>14}")
for label, size in [("14 kB", 14_000), ("100 kB", 100_000),
                    ("1 MB", 1_000_000)]:
    n = round_trips(size)
    total = (1 + n) * 100           # plus one for the handshake
    print(f"{label:>9} {n:>12} {total:>11} ms")
```

```text
 response  round trips  at 100 ms RTT
    14 kB            1         200 ms
   100 kB            3         400 ms
     1 MB            7         800 ms
```

The 1 MB response takes about 800 ms on a fresh connection even if the link could carry it in a few milliseconds. The request travels with the first of those rounds, and the handshake is the extra one.

On a connection that has already grown its window, the same response can leave in far fewer rounds. A long pause can lose that advantage: the standard says to shrink the window after an idle period, and Linux does so by default (the setting is [`tcp_slow_start_after_idle`](https://docs.kernel.org/networking/ip-sysctl.html)).

This is a model. A real transfer is affected by loss, the receive window, the algorithm and delayed ACKs. Its use is to show why distance and freshness, not only bandwidth, set the speed.

## Head-of-line blocking

TCP delivers bytes strictly in order. So if segment 3 of 10 is lost, segments 4 to 10, which have arrived safely, wait in the receiver's memory until 3 is resent. At least one round trip passes with the program seeing nothing.

This is **head-of-line blocking**: the item at the front of a queue holds up everything behind it, whether or not they depend on it.

For a single file that is right, since a file with a hole is useless. It hurts when one connection carries **several unrelated things**. If a connection is carrying ten images at once, a lost segment belonging to one image stalls all ten. [HTTP/2](https://sanoy24.github.io/system-design-academy-site/http/index.md) does exactly this kind of sharing, so it meets the problem, and it is a main reason QUIC exists.

## Closing, TIME_WAIT and dead connections

Each direction is closed separately. One side sends a **FIN** ("I have no more to send"), which is acknowledged, and later the other does the same.

```mermaid
sequenceDiagram
  participant A as Closes first
  participant B as Other side
  A->>B: FIN
  B->>A: ACK
  B->>A: FIN
  A->>B: ACK
  Note over A: TIME_WAIT
```

1. A says it has finished sending.
2. B acknowledges. It may still send data.
3. B says it has finished too.
4. A acknowledges, then waits.

The side that closed first keeps the connection's record for a while in a state called **TIME_WAIT**. There are two reasons. If the last ACK is lost, B will resend its FIN and someone must still be there to answer. And a delayed packet from this connection must not be mistaken for part of a new one with the same five-tuple. The standard asks for twice the maximum segment lifetime, and Linux uses a fixed [60 seconds](https://github.com/torvalds/linux/blob/master/include/net/tcp.h).

TIME_WAIT is normal, not a fault. It becomes a problem for a program that opens very many short connections to one destination. With Linux's default range of [28,232 ephemeral ports](https://docs.kernel.org/networking/ip-sysctl.html) (32768 to 60999), if each port is unusable for 60 seconds after closing, you can sustain only about 28,232 ÷ 60 ≈ **470 new connections a second** to one server address and port. Linux has ways to reuse ports safely in some cases, so the real limit depends on settings. The sound fix is to open fewer connections and reuse them.

There is also an abrupt close: a **reset** (RST) discards the connection at once, and unsent or unread data with it. Programs see "connection reset by peer".

### The dead connection nobody noticed

Pull the power cable out of a server. It sends no FIN and no RST. The client's notes still say "connected". If the client is only **waiting to receive**, it has nothing to retransmit, so it will wait for ever. This is a **half-open connection**. A NAT or firewall that forgot an idle connection produces the same thing.

TCP has optional **keepalive** probes for this, but the default in Linux is to start after [2 hours](https://docs.kernel.org/networking/ip-sysctl.html) of silence, which is useless for most services. The practical tools are your own **timeouts** on every read, and, for long-lived connections, an application-level heartbeat every few seconds. (TCP keepalive is not the same thing as HTTP keep-alive, which is about reusing a connection and belongs to [the HTTP chapter](https://sanoy24.github.io/system-design-academy-site/http/index.md).)

## QUIC

TCP lives in operating system kernels and is inspected by countless network devices, which makes it very hard to change. **QUIC** (RFC 9000) is a newer transport that gets round this by running **on top of UDP**, implemented in the application's own libraries. UDP supplies only ports and a checksum, and QUIC builds reliability, flow control and congestion control itself.

It is not "UDP, so unreliable". It is as reliable as TCP, and differs in these ways:

- **Independent streams.** One connection carries many streams, each with its own ordering. A lost packet delays only the streams whose data it held. Head-of-line blocking *between* streams is gone. Within one stream it remains.
- **A faster start.** The transport and encryption handshakes are combined, so a new connection is normally ready after **1 RTT** where TCP plus TLS 1.3 needs 2 (RFC 9001). A client that has connected before can send data in its first flight, called **0-RTT**. Such early data can be captured and replayed by an attacker, so it is only safe for requests that may be repeated harmlessly.
- **Connection migration.** A connection is named by an identifier inside the packets, not by the five-tuple. When your phone leaves Wi-Fi for mobile data and gets a new address, the connection can continue.
- **Always encrypted**, including most of the transport details, so devices in the middle cannot depend on them, and the protocol can keep changing.

The price: more processing in the application, years less tuning than kernel TCP, and some networks block or throttle UDP, so clients need a TCP fallback. The main user of QUIC is [HTTP/3](https://sanoy24.github.io/system-design-academy-site/http/index.md).

## Trade-offs and comparisons

| | UDP | TCP | QUIC |
|---|---|---|---|
| Set-up before data | none | 1 RTT | 1 RTT, or 0 when resuming |
| Delivery | best effort | reliable | reliable |
| Order | none | one ordered stream | ordered within each stream |
| Message boundaries | kept | none | none within a stream |
| Flow and congestion control | none, your job | built in | built in |
| Encryption | none | none (add TLS) | built in |
| Survives a change of address | no connection to lose | no | yes |

**Choose TCP** when every byte matters and order matters: web requests, database connections, file transfer, anything you would not want to reinvent. It is the right default.

**Choose UDP** when late data is worthless (live voice and video, game positions), when the exchange is one small question and one answer and a handshake would double the cost (most [DNS](https://sanoy24.github.io/system-design-academy-site/dns/index.md) lookups), or when you are building a transport of your own and are prepared to handle loss *and* congestion. Sending UDP as fast as you like is not a clever trick: it starves other traffic and fills queues with your own packets.

**Choose QUIC** in practice by choosing HTTP/3, when users are on lossy or changing networks and your servers and clients support it. Inside a data centre, with sub-millisecond round trips and very little loss, its advantages shrink, and TCP's maturity usually wins.

## Worked example: why is the report slow from abroad?

A service in Europe returns a 2 MB report. Users nearby get it in a moment. Users 150 ms away complain that it takes seconds. The link is 1 Gbit/s. The team proposes a bigger link.

**Check the bandwidth argument.** 2 MB is 16 Mbit. At 1 Gbit/s that is 16 ms of sending. Even ten times the bandwidth would save under 15 ms. Bandwidth is not the problem.

**Count round trips** for a user with a new connection:

1. TCP handshake: 1 RTT.
2. TLS 1.3 handshake: 1 RTT.
3. Request and response under slow start. 2,000,000 bytes is about 1,370 segments. The rounds carry 10, 20, 40, 80, 160, 320, 640 and then 1,280 segments, for totals of 10, 30, 70, 150, 310, 630, 1,270 and 2,550. The eighth round completes it: 8 RTTs.

Total: 10 RTTs × 150 ms = **1.5 s**, assuming no loss. With loss the window is cut and it gets worse.

**Now the remedies, each tied to a term above:**

| Change | Effect | Cost |
|---|---|---|
| Keep connections open and reuse them | Saves 2 RTTs, and the window may already be large | Idle connections to manage |
| Compress the report to 400 kB | 400,000 bytes is 274 segments: 5 rounds, not 8 | Some CPU |
| Serve from a location near the user | Every RTT shrinks, say from 150 to 20 ms | More infrastructure, and the data must get there |
| Buy a bigger link | Nearly nothing here | Money |

Compression alone, on a warm-up of 2 RTTs, gives 7 RTTs, about 1.05 s. Compression plus a nearby server gives 7 × 20 = 140 ms. The lesson is the habit, not these figures: **count round trips before buying bandwidth.**

## In real systems

**Database and cache connections** are long-lived TCP connections kept in pools, both to avoid the handshake on every query and to avoid restarting slow start. See [Connection Pooling, Timeouts and Retries](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md).

**DNS** normally uses UDP, one datagram each way, and switches to TCP when an answer is too large. TCP support is required, not optional (RFC 7766).

**Video calls and games** usually send over UDP and decide for themselves what is worth resending. A missing slice of audio is concealed or skipped. A game sends the newest position, which makes an older lost one irrelevant.

**Load balancers** can work at this layer: a **layer 4** balancer forwards TCP or UDP flows by addresses and ports, without reading what is inside ([Reverse Proxies and Load Balancers](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md)).

## Common mistakes

**Assuming one send equals one receive on TCP.** Frame your messages.

**Treating "sent" as "delivered and processed".** Require a reply from the application.

**Setting no timeouts.** A half-open connection can hold a thread or a pool slot indefinitely.

**Opening a new connection for every request.** You pay a handshake and slow start each time, and may run out of ephemeral ports.

**Thinking UDP is "fast TCP".** UDP removes waiting by removing guarantees. If you need the guarantees and rebuild them, you have rebuilt TCP, often badly.

**Turning off TCP features to "tune" without measuring.** For example, **Nagle's algorithm** holds small writes back briefly to combine them, and combined with the receiver's habit of delaying ACKs it can add tens of milliseconds to chatty protocols. The `TCP_NODELAY` option disables it. That is a good choice for a protocol sending small urgent messages and a poor one for a program writing one byte at a time. Better still, write a whole message with one call.

## Exercises

### 1. Which transport?

Pick TCP or UDP and give one reason: (a) uploading a photo, (b) a sensor sending the temperature every second, where only the latest reading matters, (c) a chat message, (d) a live video call.

<details><summary>Solution</summary>

- **(a) TCP.** Every byte is needed, and it is large enough to need congestion control.
- **(b) UDP is reasonable**, since a new reading replaces a lost one. If readings also feed billing or safety records, they all matter, and then TCP, or an acknowledged protocol, is right. The requirement decides.
- **(c) TCP.** It must arrive, in order. The app still needs its own "delivered" reply.
- **(d) UDP** (or a protocol over it), since late audio is worse than missing audio.

</details>

### 2. Count the handshake

A client 80 ms RTT away sends one small request on a new TCP connection with TLS 1.3, then a second request on the same connection. How long does each take, ignoring server time and slow start? What would a new QUIC connection take for the first?

<details><summary>Solution</summary>

First request: 1 RTT for TCP, 1 for TLS, 1 for request and response: **3 × 80 = 240 ms**.

Second: the connection is ready, so **80 ms**.

QUIC, new connection: 1 RTT for the combined handshake and 1 for the request: **160 ms**.

</details>

### 3. Window limit

A connection has a 64 kB (65,535 byte) window and no window scaling, on a 40 ms path. What is its greatest throughput? How large a window is needed to fill a 200 Mbit/s link?

<details><summary>Solution</summary>

65,535 ÷ 0.04 = 1,638,375 bytes/s, about **13.1 Mbit/s**.

To fill 200 Mbit/s: 200,000,000 ÷ 8 = 25,000,000 bytes/s, × 0.04 s = **1,000,000 bytes** (about 1 MB) in flight.

</details>

### 4. Break the framing

In `stream.py`, the sender dies after sending the 4-byte length and half of the body. What does `read_message` do? What would a version without `read_exactly` (a single `recv(length)`) do? Try it.

<details><summary>Solution</summary>

```python
import socket
import struct

listener = socket.create_server(("127.0.0.1", 0))
client = socket.create_connection(listener.getsockname())
server, _ = listener.accept()

client.sendall(struct.pack("!I", 10) + b"hello")   # promised 10
client.close()

data = b""
while len(data) < 14:
    piece = server.recv(14 - len(data))
    if not piece:
        print("closed early with", len(data), "of 14 bytes:", data)
        break
    data += piece
```

It prints:

```text
closed early with 9 of 14 bytes: b'\x00\x00\x00\nhello'
```

`read_message` raises `ConnectionError`, which is correct: a half message must not be processed. A single `recv(length)` would return `b'hello'` and the program would treat half a message as whole.

The `\n` in the output is not a newline that was sent. It is how Python shows the byte with value 10, the length.

</details>

### 5. Make stop-and-wait give up

Change `lossy.py` so the sender stops after 4 attempts for one message and reports failure. After it gives up, can it know whether the receiver has the message?

<details><summary>Solution</summary>

Replace `while True:` with `for attempt in range(4):` and add an `else:` branch to the `for` that prints a failure and stops:

```python
for attempt in range(4):
    client.sendto(f"{number} {word}".encode(), address)
    try:
        while int(client.recv(100)) != number:
            pass
        break
    except TimeoutError:
        print(f"no ACK for {number}")
else:
    print(f"giving up on {number}")
```

**No, it cannot know.** The message may never have arrived, or may have arrived every time while every ACK was lost. More attempts make that less likely but never settle it. TCP is in the same position when it reports a failed connection with data unacknowledged.

</details>

## Check your understanding

```quiz
? A program sends three UDP datagrams and the receiver gets two. What happens next, as far as UDP is concerned?
+ Nothing. UDP neither notices nor resends, so any recovery is the application's job :: Right. UDP delivers what arrives and keeps no record of what did not.
- The receiving side notices the gap and, after a short timeout, asks the sender for the missing datagram again :: UDP has no acknowledgements or requests. That would have to be written by the application.
- The sender receives an error for the lost datagram :: A lost datagram is simply lost. The sender's call had already succeeded.
- The two that arrived are held until the third is resent :: That is TCP's in-order delivery. UDP hands over each datagram as it comes.
@ udp

? Why does a new TCP connection need a handshake before data flows?
- To reserve a share of bandwidth on every router along the path, so that the data of this connection cannot be dropped :: Routers reserve nothing. Only the two ends keep state for TCP.
- To encrypt the data :: TCP does not encrypt. TLS does that, with its own handshake.
+ So each end can learn and confirm the other's starting sequence number :: Yes. Both directions are numbered, and each start must be sent and acknowledged.
- To find the fastest route for the packets that follow :: Routing is IP's job and can change at any time during the connection.
@ handshake

? A server reads from a TCP socket once per request and parses whatever it gets. It works in tests but sometimes fails in production with half a message, or two joined together. Why?
% Debugging
! What does TCP promise about the pieces it delivers?
- The production network is corrupting some packets, and TCP passes on whatever is left of each message after the damage :: TCP detects damage and resends. The bytes themselves arrive correctly.
- Production uses UDP by default :: A program gets the kind of socket it asks for, in any environment.
+ TCP delivers a byte stream without message boundaries, so messages need framing :: Right. A read returns whatever has arrived, which need not match what one write sent.
- The server's buffer is too small for the sequence numbers :: Sequence numbers are handled by the operating system and never reach your buffer.
@ byte stream

? Segments 1, 2, 4, 5 and 6 arrive. Segment 3 is lost. What can the application read right away?
- Segments 1, 2, 4, 5 and 6, with a marked gap where 3 will be filled in later :: TCP never shows a gap. It would rather make the program wait.
+ Only 1 and 2, until 3 has been resent and has arrived :: Yes. This is head-of-line blocking: later data waits behind the hole.
- Nothing, because the whole group must be sent again :: Data already received is kept. With SACK only the missing part is resent.
- Segments 4 to 6 first, since they are newest :: Order is exactly what TCP guarantees, so newer data never jumps ahead.
@ head-of-line blocking

? A receiving program is busy and stops reading from its socket, while the sender keeps writing. What happens?
- The extra data is sent anyway, the network drops what does not fit, and TCP soon gives up on the connection :: The sender does not keep pushing data for the network to drop. It is told to stop.
- The receiver's memory grows without limit :: The receive window exists precisely to prevent that.
+ The receive window closes, the sender stops, and its writes eventually block :: Right. Flow control carries the receiver's slowness back to the sender.
- The congestion window halves :: Congestion control reacts to the network. A slow reader is handled by flow control.
! Which limit is about the receiver and which about the path?
@ flow control

? Two services are 120 ms apart. A 100 kB response takes about half a second on a new connection, on a 10 Gbit/s link. What is the best first change?
% Architecture analysis
! How long does it take to put 100 kB on a 10 Gbit/s wire?
- Upgrade to a 100 Gbit/s link, so the response is put on the wire ten times sooner than now :: Sending 100 kB already takes well under a millisecond. The time is in round trips.
+ Reuse connections, so the handshake and early slow start are not repeated :: Yes. The delay is made of round trips, and a warm connection needs fewer of them.
- Switch to plain UDP and send the response in one go :: A 100 kB burst without reliability or congestion control would lose data with no recovery.
- Increase the server's memory :: Nothing here is waiting for memory.
@ round trips

? A client program reads from a connection to a server whose power has just failed, and has no timeout. What happens?
% Scenario
- It gets "connection reset" within a second, because the failing server closes every connection it held on the way down :: A reset has to be sent by something. A machine without power sends nothing.
- It gets an empty read, meaning closed :: That needs a FIN from the other side, and none was sent.
- TCP retransmits until it notices, after about 200 ms :: A client that is only waiting has nothing of its own to retransmit.
+ It can wait indefinitely, because nothing tells it the other end is gone :: Right. This is a half-open connection, and a timeout or heartbeat is the cure.
@ dead connections

? Which statement about QUIC is correct?
- It gives up reliability for speed, since everything it sends travels in UDP datagrams :: QUIC adds its own acknowledgements and retransmission. UDP is only the carrier.
- It is TCP with encryption switched on :: That describes TLS over TCP. QUIC is a different transport with its own design.
+ It gives reliable, independently ordered streams in one connection over UDP :: Yes. A loss stalls only the streams whose data was lost.
- It removes the need for congestion control :: It has congestion control, specified in RFC 9002. Any well-behaved transport needs it.
@ quic

? You are designing position updates for a multiplayer game: 30 updates a second per player, and also chat and purchases. Which transport for which, and what must your UDP part handle that TCP would have?
% Design challenge
! Which data becomes worthless when late?
! What if you send faster than the player's connection can carry?
= **Positions over UDP** (or a protocol over it): a late position is useless because a newer one exists. **Chat and purchases over TCP** (or a reliable stream): they must arrive, in order, and a purchase also needs an application-level confirmation and a way to avoid charging twice.

The UDP part must handle **ordering** (number each update and ignore older ones), **loss** (tolerate it, by sending full state often), **message size** (stay under the MTU), and **congestion** (send less when loss or delay rises), since nothing else will.
@ choosing a transport
```

## Summary

- **UDP** adds ports and a checksum to IP. Messages keep their boundaries and may be lost, repeated or reordered.
- **TCP** gives a reliable, ordered **byte stream** using sequence numbers, acknowledgements and retransmission. Frame your own messages, and do not read an ACK as "the work was done".
- A new connection costs a **handshake** of one **round trip**, and starts slowly.
- **Flow control** protects the receiver. **Congestion control** protects the network, through slow start and backing off on loss.
- In-order delivery brings **head-of-line blocking**. Closing leaves **TIME_WAIT**. A vanished peer may go unnoticed without timeouts.
- **QUIC** rebuilds reliability over UDP with independent streams, a shorter handshake and encryption.

So far you have reached servers by number: `203.0.113.10`. Nobody wants to type that, and no system should depend on it, since machines are replaced and addresses change. The next chapter, [DNS and Domain Resolution](https://sanoy24.github.io/system-design-academy-site/dns/index.md), is how names become addresses, and why a change to them can take a surprisingly long time to be noticed.

## Mastery checklist

```checklist
I can say what UDP does and does not promise
I can draw the three-way handshake and say why it has three messages
I can explain how TCP detects a lost segment and recovers, in two ways
I can explain why TCP needs message framing, and write a length prefix
I can tell flow control from congestion control
I can estimate the round trips for a response on a new connection
I can explain head-of-line blocking and how QUIC changes it
I can explain TIME_WAIT and why a dead connection can go unnoticed
I can choose a transport for a requirement and name what I give up
I ran udp.py, lossy.py, stream.py and slowstart.py and predicted the output
```
