> [!KEY] The key idea
> A network delivers packets one hop at a time and promises nothing: they can be lost, repeated or arrive out of order.

In the first chapter your client sent a request to `127.0.0.1`, port 8001, and a server on the same computer answered. Change one thing: put the server in a building 5,000 km away. The code hardly changes. You swap one address for another and run it again.

Behind that small edit, a lot now has to happen. Your computer is not connected to that server by any wire of its own. The message has to cross your Wi-Fi, a box in your hallway, your internet provider, several machines owned by companies you have never heard of, and a data centre's defences, and then it has to find one particular program among hundreds running on the machine at the far end. Nothing along the way has a map of the whole route.

This chapter shows how that works.

## What you will learn

Every system with more than one machine stands on what is here. When a later chapter says "the service cannot reach the database", the reason is usually something on this page: an address, a route, a port, a translation table or a firewall rule.

By the end you should be able to:

- Say what a **packet** is, and why messages are cut into them.
- Describe the four **layers**, and what each one adds to a message.
- Read IPv4 and IPv6 addresses, and work out which addresses a block such as `10.1.4.0/22` contains.
- Explain how a packet gets from one network to another, one **router** at a time.
- Say what a **private network** and **NAT** are, and why a server behind NAT cannot simply be called from outside.
- Explain what **ports** and **sockets** do, and why "address already in use" happens.
- Recognise problems caused by **MTU**, by listening on **loopback**, and by a **firewall**.
- Work through "I cannot connect" in order instead of guessing.

You need [Inside a Server](#/inside-a-server): processes, the operating system, and I/O. A **byte** is eight **bits**, and a bit is a single 0 or 1.

## Start with the post

Suppose you want to send a long report to a colleague in another city, but the post office only carries small envelopes. You number the pages, put a few in each envelope, and write on every envelope where it is going and where it came from. You drop them in a postbox.

No postal worker knows the whole journey. The first office only needs to know "letters for that city go on the northbound lorry". The next one knows which van serves which street. Each makes one local decision and passes the envelope on. Some envelopes may take a different road from the others, arrive out of order, or get lost.

That is very close to how the internet works:

- Each envelope is a **packet**: a small block of bytes with a **header** in front, carrying the addresses, and a **payload** behind it, the part you actually wanted to send.
- Each sorting office is a **router**.
- The street address is an **IP address**.
- The name of the person inside the building, the one who should open it, is the **port**.

The comparison breaks in two places. A post office rarely loses letters, but routers throw packets away as a matter of routine when they are busy. And nobody at a post office rewrites the return address on your envelope, while a very common device called a NAT does exactly that.

## Why packets at all?

You could imagine a different design: reserve a path between two computers and keep it for the whole conversation, the way old telephone exchanges joined two lines. The path would be yours, with a steady speed.

It would also be idle most of the time. A person reading a web page sends nothing for long stretches, and the reserved capacity cannot be used by anyone else. Packets fix that. A link carries one packet, then whichever packet is waiting next, from anyone. Thousands of conversations share one cable, each taking capacity only while it has something to send.

Small pieces help in two more ways. If one is damaged, only that piece must be sent again, not the whole file. And a short urgent message does not have to wait for somebody else's 2 GB download to finish, only for the packet currently on the wire.

The price is that the network makes no promises. When too many packets arrive at a router at once, they wait in a queue, and when the queue is full, new ones are thrown away. The sender is normally not told. This is called **best-effort delivery**: the network tries, and that is all. Making something reliable out of it is the job of the next chapter.

## The layers

A web browser should not need to know whether you are on Wi-Fi or a cable. A network card should not need to know what a web page is. So the work is split into layers, each using the one below and serving the one above.

The internet's own description (RFC 1122; an **RFC** is one of the numbered documents that define internet standards) uses four:

| Layer | Its job | Examples |
|---|---|---|
| Application | What the two programs say to each other | HTTP, DNS |
| Transport | Get data from one program to another | TCP, UDP |
| Internet | Get a packet from one machine to another, across networks | IP |
| Link | Get bytes across one local network, one hop | Ethernet, Wi-Fi |

Each layer has its own word for one unit of data: a **message** (application), a **segment** or **datagram** (transport), a **packet** (internet) and a **frame** (link).

On the way out, each layer puts its own header in front of what it was given. This is called **encapsulation**, and it is envelopes inside envelopes:

```mermaid
flowchart TB
  A["Application<br/>your request: GET /photo"] --> T["Transport adds ports<br/>TCP header + request"]
  T --> I["Internet adds IP addresses<br/>IP header + TCP header + request"]
  I --> L["Link adds local addresses<br/>Ethernet header + IP packet + checksum"]
  L --> W["Bits on the cable or radio"]
```

1. Your program hands its request to the operating system.
2. The transport layer adds a header naming the source and destination **ports**.
3. The internet layer adds a header naming the source and destination **IP addresses**.
4. The link layer adds a header for the next hop only, and a check value at the end to detect damage.
5. The network card sends the bits.

The receiver does the reverse, removing one header at each layer until your request reappears.

You will also hear layers called by number. The numbers come from an older seven-layer model called OSI. Only four are in common use: **layer 2** is the link, **layer 3** is IP, **layer 4** is TCP and UDP, and **layer 7** is the application. So a "layer 4 load balancer" decides using addresses and ports, and a "layer 7" one reads the request itself.

## IP addresses

An **IP address** identifies a network interface, which is one connection to a network. A laptop with Wi-Fi and a cable plugged in has two interfaces and two addresses. A server usually has several. "The address of a machine" is a convenient shorthand.

There are two versions of IP in use, side by side.

### IPv4

An IPv4 address is 32 bits, written as four numbers from 0 to 255 separated by dots. Each number is one byte:

```text
   192    .    0     .    2     .    44
11000000    00000000   00000010   00101100
```

Thirty-two bits allow 2³² addresses, about 4.3 billion. That sounded enormous in 1981 (RFC 791) and is far too few now. The central pool of unused IPv4 addresses ran out in [February 2011](https://www.nro.net/ipv4-free-pool-depleted). New blocks are scarce, existing ones are bought and sold, and much of the rest of this section (private ranges, NAT) exists to stretch what is left.

### IPv6

IPv6 addresses are 128 bits, written as eight groups of four hexadecimal digits:

```text
2001:0db8:0000:0000:0000:0000:0000:002c
2001:db8::2c
```

Both lines are the same address. Leading zeros in a group may be dropped, and one run of all-zero groups may be replaced by `::` (RFC 5952 gives the standard form). Only once, or you could not tell how many groups each `::` stood for.

The number of addresses, 2¹²⁸, is so large that running out is not a design concern. A single local network normally gets 64 bits of addresses to itself, four billion times the size of the whole IPv4 internet. This removes the main reason for NAT.

IPv6 is not backwards compatible: an IPv4-only machine cannot talk to an IPv6-only one without a translator in between. So many machines run both, called **dual stack**, and your program may be given both kinds of address for one name. Code that stores an address in 15 characters, or splits "address:port" at the first colon, breaks on IPv6. In a URL the address goes in square brackets: `http://[2001:db8::2c]:8080/`.

## Subnets and CIDR

Addresses are not handed out one at a time. They come in blocks that share their leading bits, so that routers can deal with a whole block with one rule.

A **subnet** is such a block. **CIDR notation** (Classless Inter-Domain Routing, RFC 4632) writes it as an address, a slash, and the number of leading bits that are fixed. That number is the **prefix length**.

In `192.168.1.0/24`, the first 24 bits (`192.168.1`) name the network and the remaining 8 bits name a host within it. So the block holds 2⁸ = 256 addresses, `192.168.1.0` to `192.168.1.255`.

The rule in general: a `/n` block of IPv4 holds 2^(32 − n) addresses.

| Prefix | Addresses | Typical use |
|---|---|---|
| `/32` | 1 | One exact machine, often in a firewall rule |
| `/28` | 16 | A very small subnet |
| `/24` | 256 | An ordinary local network |
| `/20` | 4,096 | A large subnet in a cloud network |
| `/16` | 65,536 | A whole private cloud network |
| `/0` | all | "Anywhere" |

**A longer prefix means a smaller block.** This trips people up: `/28` is smaller than `/24`.

In an ordinary IPv4 subnet two addresses cannot be given to a machine. The first is the name of the network itself, and the last is the **broadcast address**, which means "everyone on this network". So a `/24` has 254 usable addresses. Cloud providers reserve more: [AWS keeps five in each subnet](https://docs.aws.amazon.com/vpc/latest/userguide/subnet-sizing.html), leaving 251 in a `/24`.

### A block that does not end on a dot

What does `10.1.4.0/22` contain? Twenty-two bits are fixed, so 10 bits are free: 2¹⁰ = 1,024 addresses, which is four runs of 256. The third number can therefore be 4, 5, 6 or 7. The block is `10.1.4.0` to `10.1.7.255`.

To see why, write the third byte in binary. The first 16 bits are `10.1`, so 6 bits of the third byte are fixed:

```text
4 = 000001|00      5 = 000001|01
6 = 000001|10      7 = 000001|11      8 = 000010|00  (outside)
```

Python's standard library does this arithmetic for you. Save as `addresses.py`:

```python
import ipaddress

net = ipaddress.ip_network("10.1.4.0/22")
print(net.num_addresses, "addresses,", net[0], "to", net[-1])

for text in ("10.1.6.200", "10.1.8.1"):
    print(text, "inside" if ipaddress.ip_address(text) in net
          else "outside")

print("A /24 cut into four /26 subnets:")
home = ipaddress.ip_network("192.168.1.0/24")
for part in home.subnets(new_prefix=26):
    print(" ", part, "usable:", part[1], "to", part[-2])

PRIVATE = [ipaddress.ip_network(n) for n in
           ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")]

def kind(text):
    address = ipaddress.ip_address(text)
    if address.is_loopback:
        return "loopback"
    if address.is_link_local:
        return "link-local"
    if any(address in n for n in PRIVATE):
        return "private"
    return "other"

for text in ("172.31.0.9", "172.32.0.9", "127.0.0.1",
             "169.254.7.7", "203.0.113.10", "::1"):
    print(f"{text:14} {kind(text)}")

long = "2001:0db8:0000:0000:0000:0000:0000:002c"
print(ipaddress.ip_address(long))
```

It prints:

```text
1024 addresses, 10.1.4.0 to 10.1.7.255
10.1.6.200 inside
10.1.8.1 outside
A /24 cut into four /26 subnets:
  192.168.1.0/26 usable: 192.168.1.1 to 192.168.1.62
  192.168.1.64/26 usable: 192.168.1.65 to 192.168.1.126
  192.168.1.128/26 usable: 192.168.1.129 to 192.168.1.190
  192.168.1.192/26 usable: 192.168.1.193 to 192.168.1.254
172.31.0.9     private
172.32.0.9     other
127.0.0.1      loopback
169.254.7.7    link-local
203.0.113.10   other
::1            loopback
2001:db8::2c
```

Why does the program list the private ranges itself when the module has `is_private`? Because `is_private` answers a wider question, "is this not for use on the public internet?", and so it is also true for reserved ranges such as `203.0.113.0/24`, which is set aside for documentation. This course uses that range, along with `192.0.2.0/24`, `198.51.100.0/24` and `2001:db8::/32`, wherever a public address is needed, so that no example points at a real machine.

## Private networks

Three IPv4 ranges are reserved for use inside an organisation (RFC 1918):

- `10.0.0.0/8`: about 16.8 million addresses.
- `172.16.0.0/12`: `172.16` to `172.31`, about 1 million.
- `192.168.0.0/16`: 65,536, the usual choice of home routers.

Anyone may use them without asking. Routers on the public internet do not carry traffic to them, so your `192.168.1.23` and your neighbour's `192.168.1.23` never clash. A network using these addresses is a **private network**. An office is one. So is the **virtual private cloud** (VPC) you create at a cloud provider, which is a private network defined in software. IPv6 has its own private range, `fc00::/7` (RFC 4193).

Two other special ranges are worth recognising:

- `169.254.0.0/16` (and `fe80::/10` in IPv6) is **link-local**: valid only on one local network, never routed. If your computer shows such an IPv4 address, it usually failed to get a real one.
- `100.64.0.0/10` is reserved for internet providers who must put many customers behind a shared address (RFC 6598).

Putting databases and internal services on private addresses is a basic protection: there is no route to them from the internet at all. It is not the only protection you need, since anything already inside the network can still reach them.

## Getting across one network

Take a laptop with the address `192.168.1.23/24`. It wants to send a packet. Its first question is always: **is the destination on my own subnet?** It compares the first 24 bits.

**If yes**, say `192.168.1.40`, the laptop can deliver it directly. But the link layer does not use IP addresses. Ethernet and Wi-Fi interfaces have their own **MAC addresses**, such as `00:00:5e:00:53:2a`. So the laptop shouts to the local network, "who has 192.168.1.40?", the owner replies with its MAC address, and the laptop remembers the answer for a while. This is **ARP**, the Address Resolution Protocol (RFC 826). IPv6 does the same job with *Neighbor Discovery* (RFC 4861).

**If no**, say `203.0.113.10`, the laptop sends the packet to its **default gateway**, the router on its subnet, typically `192.168.1.1`. Note what goes where: the frame is addressed to the router's MAC address, while the IP header still names `203.0.113.10` as the destination. The router is the next hop, not the destination.

A machine normally learns its address, prefix length, gateway and DNS server automatically when it joins, using **DHCP** (the Dynamic Host Configuration Protocol). That is why joining a café's Wi-Fi needs no typing.

## Routers and routing

A **router** is a machine with interfaces on two or more networks that passes packets between them. For each packet it looks at the destination IP address, consults its **routing table**, and sends the packet out towards the **next hop**. Then it forgets about it.

A routing table is a list of blocks, each with where to send matching packets:

| Destination | Next hop |
|---|---|
| `10.20.0.0/16` | router A |
| `10.20.30.0/24` | router B |
| `0.0.0.0/0` | the internet provider |

A packet for `10.20.30.9` matches all three lines. Routers use the **longest prefix match**: the most specific block wins, so it goes to router B. `0.0.0.0/0` matches everything and so wins only when nothing else does. It is called the **default route**.

Here is that rule as a program, `route.py`:

```python
import ipaddress

TABLE = [
    ("10.20.0.0/16", "router A"),
    ("10.20.30.0/24", "router B"),
    ("0.0.0.0/0", "internet provider"),
]

def next_hop(destination):
    address = ipaddress.ip_address(destination)
    matches = [(ipaddress.ip_network(block), hop)
               for block, hop in TABLE
               if address in ipaddress.ip_network(block)]
    network, hop = max(matches, key=lambda m: m[0].prefixlen)
    return f"{hop:18} (rule {network}, {len(matches)} matched)"

for destination in ("10.20.30.9", "10.20.99.1", "192.0.2.44"):
    print(f"{destination:11} -> {next_hop(destination)}")
```

```text
10.20.30.9  -> router B           (rule 10.20.30.0/24, 3 matched)
10.20.99.1  -> router A           (rule 10.20.0.0/16, 2 matched)
192.0.2.44  -> internet provider  (rule 0.0.0.0/0, 1 matched)
```

Real routers do this in special hardware, because their tables are very large, but the rule is the same.

### Who fills the tables?

Inside one organisation, routers can be configured by hand or can tell each other what they reach. Between organisations, the internet is made of large independently run networks called **autonomous systems** (an internet provider, a cloud company, a university). They announce to their neighbours which blocks they can deliver to, using **BGP**, the Border Gateway Protocol (RFC 4271). Each decides which announcements to believe and prefer, based as much on business agreements as on distance.

So there is no central map, and no guarantee that the way there and the way back are the same. It also means a mistake in an announcement can make a healthy service unreachable. The DNS chapter shows a famous case.

### The hop limit

If two routers each believe the other is closer to a destination, a packet could circle for ever. To prevent that, every IP header carries a number, called **TTL** ("time to live") in IPv4 and **hop limit** in IPv6. Each router subtracts one, and the router that brings it to zero throws the packet away and sends a short error message back to the source. Those error and control messages are a protocol called **ICMP**.

The `traceroute` command (`tracert` on Windows) uses this cleverly. It sends a packet with TTL 1, then 2, then 3, and each router in turn reports back, listing the path. Try it from your own machine. Some routers do not reply, which appears as `*` and is not by itself a fault.

(DNS also has something called TTL. It is a time in seconds and unrelated to this one.)

## NAT: one address, many machines

Your home may have a dozen devices but your provider gives you one public IPv4 address. How do they all use it, when a private address cannot appear on the internet?

The router performs **NAT**, Network Address Translation. As a packet leaves, it replaces the private source address with its own public one. It usually replaces the source port too, so that two devices cannot collide, and writes the pair down in a **translation table**. When a reply arrives for that port, it looks up the table, puts the private address and port back, and forwards it inside. (Strictly this is NAPT, translating ports as well, which is what people almost always mean by NAT.)

```mermaid
sequenceDiagram
  participant L as Laptop<br/>192.168.1.23
  participant N as Router with NAT<br/>198.51.100.7
  participant S as Server<br/>203.0.113.10
  L->>N: from 192.168.1.23:50000
  Note over N: table: 198.51.100.7:61000<br/>means 192.168.1.23:50000
  N->>S: from 198.51.100.7:61000
  S->>N: to 198.51.100.7:61000
  N->>L: to 192.168.1.23:50000
```

1. The laptop sends a packet from its private address and a port it chose, 50000.
2. The router rewrites the source to its public address and port 61000, and records the pair.
3. The server sees a request from `198.51.100.7:61000`. It never learns the private address.
4. The server replies to what it saw.
5. The router finds 61000 in its table and restores the private destination.

This `nat.py` models that table:

```python
class Nat:
    def __init__(self, public_ip):
        self.public_ip = public_ip
        self.next_port = 61000
        self.out = {}   # (private, server) -> public port
        self.back = {}  # (public port, server) -> private

    def outbound(self, private, server):
        if (private, server) not in self.out:
            self.out[private, server] = self.next_port
            self.back[self.next_port, server] = private
            self.next_port += 1
        return f"{self.public_ip}:{self.out[private, server]}"

    def inbound(self, server, public_port):
        key = (public_port, server)
        return self.back.get(key, "dropped: no entry")

nat = Nat("198.51.100.7")
web = "203.0.113.10:443"

# Two devices happen to choose the same source port.
print("laptop leaves as", nat.outbound("192.168.1.23:50000", web))
print("phone leaves as ", nat.outbound("192.168.1.31:50000", web))
print("reply to 61000 ->", nat.inbound(web, 61000))
print("reply to 61001 ->", nat.inbound(web, 61001))
print("a stranger     ->", nat.inbound("192.0.2.99:5555", 61000))
```

```text
laptop leaves as 198.51.100.7:61000
phone leaves as  198.51.100.7:61001
reply to 61000 -> 192.168.1.23:50000
reply to 61001 -> 192.168.1.31:50000
a stranger     -> dropped: no entry
```

This model is one kind of NAT, the strict kind, which only lets in the server you contacted. Real devices differ in how they assign ports and whom they let back in (RFC 4787 names the behaviours).

### What NAT breaks

**Connections can only start from inside.** Until an inside machine sends something, there is no table entry, so a packet from outside has nowhere to go. To run a server at home you must add a fixed entry by hand, called **port forwarding**. This is also why two people on a video call often cannot send to each other directly, and use a relay server that both can call out to.

**Entries expire.** A NAT cannot keep every entry for ever, so it forgets quiet ones. If your connection sits idle longer than that, the next packet finds no entry. The standards ask NATs to keep an established TCP connection for at least 2 hours 4 minutes (RFC 5382) and a UDP mapping for at least 2 minutes (RFC 4787), but many real devices are less patient. An AWS NAT gateway, for instance, drops a TCP connection idle for [350 seconds](https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-troubleshooting.html). The symptom is a long-idle database connection that fails on first use.

**Entries run out.** Each public address has about 65,000 ports, and the NAT needs a distinct one for each simultaneous connection to the same destination. An AWS NAT gateway supports [up to 55,000 simultaneous connections to each unique destination](https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-basics.html) per public address. A fleet of servers that all open fresh connections to one external API can hit that limit. Reusing connections is the usual cure, and it has [its own chapter](#/connections-timeouts).

**The server sees the NAT's address.** Thousands of users may share one address, so "block this IP" or "ten requests per IP" can punish many innocent people.

NAT is often thought of as security. It does block unrequested inbound packets as a side effect, but a firewall states that intention openly, and you should not rely on the side effect.

## Ports

An IP address gets a packet to a machine. That machine may be running a web server, a database and an SSH server. A **port** is a 16-bit number, 0 to 65535, in the transport header, that says which of them the data is for. TCP and UDP each have their own set of ports.

The number space is divided into three ranges by convention (RFC 6335):

| Range | Name | Used for |
|---|---|---|
| 0 to 1023 | System (well-known) ports | Standard services. On Unix-like systems, listening here normally needs extra privilege |
| 1024 to 49151 | User (registered) ports | Applications that registered a number, and most of your own |
| 49152 to 65535 | Dynamic ports | Never assigned to a service |

Some you will meet constantly: 22 SSH, 53 DNS, 80 HTTP, 443 HTTPS, 5432 PostgreSQL, 6379 Redis. They are conventions, not laws. A web server can listen on 8001, as yours did.

The server's port must be known in advance. The client's does not matter to anyone, so the operating system picks a free one for each new connection, called an **ephemeral port**. The range it picks from depends on the system. On Linux the default is [32768 to 60999](https://docs.kernel.org/networking/ip-sysctl.html), which is not quite the range in the table.

## Sockets

A program does not build packets. It asks the operating system for a **socket**, which is the program's handle on one end of a network conversation, and reads and writes through it much as with a file.

A server does three things with a socket:

1. **bind** it to an address and port: "traffic for this address and port is mine".
2. **listen** on it: "I will accept callers".
3. **accept** callers one at a time. Each accept returns a *new* socket for that one caller, while the first keeps listening.

A client just **connects**, naming the server's address and port.

A TCP connection is identified by five values together, the **five-tuple**:

```text
(protocol, source address, source port, destination address,
 destination port)
```

This is why one server port can hold thousands of connections. They all share the destination address and port 443, and differ in the source address or source port. The server does not need a port per client.

See it on your own machine. `ends.py` runs both ends in one program, over TCP, the subject of the next chapter:

```python
import socket

listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
listener.bind(("127.0.0.1", 0))        # 0: any free port
listener.listen()
server = listener.getsockname()
print("listening on      ", server)

for name in ("first", "second"):
    client = socket.create_connection(server)
    conn, peer = listener.accept()
    print(f"{name:6} client end ", client.getsockname())
    print(f"       server sees", peer, "-> local", conn.getsockname())

other = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
try:
    other.bind(server)
except OSError as error:
    print("second bind failed:", type(error).__name__)
```

One run printed this. Your port numbers will differ:

```text
listening on       ('127.0.0.1', 54920)
first  client end  ('127.0.0.1', 54921)
       server sees ('127.0.0.1', 54921) -> local ('127.0.0.1', 54920)
second client end  ('127.0.0.1', 54922)
       server sees ('127.0.0.1', 54922) -> local ('127.0.0.1', 54920)
second bind failed: OSError
```

Three things to read from it:

- What the server calls the peer is exactly the client's own address and port. With a NAT in between, it would not be.
- Both accepted connections have the same local port as the listener. Only the client's port tells them apart.
- A second socket cannot bind the same address and port. That is the "address already in use" error you get when an old copy of your server is still running. The wording of the message differs between operating systems.

### Which address to listen on

The address you pass to `bind` decides who can reach you:

| Bind to | Who can connect |
|---|---|
| `127.0.0.1` | Only programs on the same machine |
| A specific address, such as `10.0.1.5` | Whoever can reach that interface's address |
| `0.0.0.0` (or `::` for IPv6) | Anyone who can reach any interface |

`127.0.0.1` is **loopback**. The whole block `127.0.0.0/8` (and `::1` in IPv6) means "this same machine". Packets sent there never reach a network card. The name `localhost` usually stands for it, and may mean `127.0.0.1` or `::1`, so a server listening on one and a client trying the other can fail to meet.

Loopback causes a classic surprise with containers. A container has its own network, so its `127.0.0.1` is the container itself. A server inside it that binds to loopback cannot be reached from outside, and code inside it that connects to `localhost` to find a database will not find one running on the host.

## MTU: the largest packet

Each link has a **maximum transmission unit** (MTU): the largest IP packet it can carry in one frame. On ordinary Ethernet it is 1,500 bytes. Subtract 20 bytes of IPv4 header and 20 of TCP header, and 1,460 bytes remain for your data in each packet. So a 1 MiB file (1,048,576 bytes) needs at least 719 packets.

A route crosses many links, and the smallest MTU among them is the **path MTU**. Tunnels, such as VPNs, wrap each packet in another one, which uses up some of the 1,500 bytes and lowers it.

What happens to a packet that is too big? IPv4 routers may cut it into **fragments** to be reassembled at the destination, unless the packet says "do not fragment". IPv6 routers never fragment. Fragments are fragile, since losing one loses the whole packet, so modern systems instead set "do not fragment" and discover the path MTU: a router that cannot forward a packet drops it and sends back an ICMP message saying how big it may be (RFC 1191 and RFC 8201). The sender then uses smaller packets.

Now suppose a firewall on the way blocks all ICMP. The big packet is dropped, and the message that would explain why is dropped too. The sender keeps resending the same oversized packet. The symptom is strange and worth memorising: **small requests work, large ones hang**. You can connect and log in, and then a big query or file upload freezes.

Every IPv6 link must carry at least 1,280 bytes (RFC 8200), so a sender that stays at or below that need not discover anything.

## Firewalls

A **firewall** decides which packets to let through, using rules about source and destination addresses, ports and protocol. There is usually one in the operating system, and others in the network. Cloud providers offer them as **security groups** and similar.

A typical rule set for a database server says: allow TCP port 5432 from `10.0.1.0/24`, the application subnet, and refuse everything else. Most firewalls are **stateful**: they remember connections that were allowed to start, and let the replies back without a separate rule.

A firewall can refuse in two ways, and they look different to the caller:

| The firewall | The client experiences |
|---|---|
| **Rejects**: answers "no" | An immediate error, such as "connection refused" or "unreachable" |
| **Drops**: says nothing | Silence, then a timeout after many seconds |

Dropping is the common default, because it tells a scanner nothing. It also tells *you* nothing, and you are back to the lost message of [the first chapter](#/what-is-system-design). "Refused" at once usually means you reached the machine and nothing is listening there. A hang usually means something is discarding packets: a firewall, a missing route, or a machine that is off.

## The whole journey

Now put it together. A laptop at `192.168.1.23` on home Wi-Fi sends a request to a web server at `203.0.113.10`, port 443.

```mermaid
flowchart TB
  L["Laptop<br/>192.168.1.23"] -->|"1. Wi-Fi"| H["Home router with NAT<br/>public 198.51.100.7"]
  H -->|"2. provider link"| R["Routers across the internet"]
  R -->|"3. into the data centre"| F["Firewall<br/>allows TCP 443"]
  F -->|"4. data centre network"| S["Server 203.0.113.10<br/>socket listening on 443"]
```

1. **The laptop** builds the packet: from `192.168.1.23`, port 50000, to `203.0.113.10`, port 443. The destination is not on `192.168.1.0/24`, so it asks ARP for the router's MAC address (if it does not already know it) and sends the frame there.
2. **The home router** removes the frame, subtracts 1 from the TTL, rewrites the source to `198.51.100.7:61000`, records that in its NAT table, and sends the packet to the provider.
3. **Each router** on the way removes the frame it received, finds the longest matching prefix, subtracts 1 from the TTL and builds a new frame for the next link. None of them keeps anything about your conversation.
4. **The firewall** at the data centre sees TCP to port 443, which is allowed, and notes the connection.
5. **The server's** operating system sees its own address, reads the destination port, and hands the data to the socket of the program listening on 443.

The reply is addressed to `198.51.100.7:61000`, travels by whatever route the routers choose, and is turned back into `192.168.1.23:50000` by the home router.

What changed on the way, and what did not:

| Field | Laptop to router | On the internet | Meaning |
|---|---|---|---|
| Frame's MAC addresses | laptop → router | new on every link | Only the next hop |
| Source IP and port | `192.168.1.23:50000` | `198.51.100.7:61000` | Changed by NAT |
| Destination IP and port | `203.0.113.10:443` | unchanged | The real destination |
| TTL | 64 (a common start) | one less per router | Stops loops |
| Your data | the request | unchanged | What you meant to send |

That is how a message from one machine reaches another. Every step is a small local decision, and nothing along the way promises that the packet arrives.

## When it does not work

"I cannot connect" is one of the most common problems in running systems. Work up the layers instead of guessing.

| Question | How to check | If the answer is no |
|---|---|---|
| Do I have an address and a gateway? | `ip addr`, `ip route` (Windows: `ipconfig`) | Fix the local network |
| Does the name give the right address? | `nslookup` or `dig` | A [DNS](#/dns) problem |
| Is there a route to it? | `traceroute` / `tracert` | Routing, VPN or cloud route tables |
| Is the port open? | `nc -vz host port` (Windows: `Test-NetConnection`) | Refused: nothing listening. Hang: firewall or route |
| Is the server listening, and on which address? | `ss -ltnp` on the server (Windows: `netstat -ano`) | Start it, or stop binding to loopback |
| Do small requests work but large ones hang? | try both | Suspect MTU |

`ping` asks a machine to echo a message using ICMP. A reply shows the address is reachable. No reply proves little, since many machines and firewalls ignore ping while serving requests happily.

## Trade-offs

### NAT and private addresses, or public addresses everywhere

| | Private addresses with NAT | Public addresses (usual with IPv6) |
|---|---|---|
| Addresses needed | Very few public ones | One per machine |
| Inbound connections | Impossible without extra setup | Possible, so the firewall must be right |
| Direct machine to machine | Hard | Simple |
| Extra part to run | The NAT, with its table, limits and timeouts | None |
| Seeing who called | Lost behind the shared address | Kept |

For servers that only need to call out, private addresses with a NAT gateway are a sound and common choice. Only what must be reached from outside, usually a load balancer, gets a public address.

### One large network, or several subnets

One big flat network is easy: everything can reach everything. That is also the weakness, because a single compromised machine can reach your database. Splitting into subnets (public entry, application, data) lets firewall rules say who may talk to whom, at the price of more rules to keep correct and more places for a connection to fail.

Choose block sizes with room to grow. Growing a subnet later is painful, and two networks that both picked `10.0.0.0/16` cannot easily be joined, since no router can tell which `10.0.1.5` you mean.

### IPv4 or IPv6

IPv6 removes address scarcity and most need for NAT. It also means running two sets of addresses, firewall rules and tests during the long transition. For an internal system on a private network, IPv4 is often enough. For anything public, support both if your provider makes it easy: some clients, particularly on mobile networks, reach you over IPv6 natively.

## Worked example: an address plan

A small company is setting up a cloud network. It expects at most 200 application servers, 20 database servers and a few load balancers, in two separate data centres (the cloud calls them availability zones), so that one can fail. Which blocks should it use?

**Pick the whole network.** A `/16` from the private ranges gives 65,536 addresses. Avoid `10.0.0.0/16` and `192.168.0.0/16`, which many others pick, since the company may one day need to join this network to an office or a partner. Say `10.42.0.0/16`.

**Count what each subnet needs.** There are three roles, each in two zones: six subnets. Application servers split between zones would be 100 each. But if one zone fails, the other must hold all 200. So size each application subnet for at least 200, plus room to replace servers during a release, when old and new run together: say 400. The smallest block that fits is a `/23`, with 512 addresses (507 after AWS's five). A `/24` would hold only 251.

**Do not be stingy.** Private addresses cost nothing. A `/22` per application subnet (1,019 usable) costs no more than a `/23`, and saves a painful move later.

| Subnet | Zone A | Zone B | Usable in each |
|---|---|---|---|
| Public (load balancers) | `10.42.0.0/24` | `10.42.1.0/24` | 251 |
| Application | `10.42.4.0/22` | `10.42.8.0/22` | 1,019 |
| Data | `10.42.12.0/24` | `10.42.13.0/24` | 251 |

Note why the application blocks start at 4 and 8 and not at 2: a `/22` must begin at a multiple of 4 in the third number, just as a `/24` must end its prefix on a dot.

**Then say who may talk to whom.** Internet to public subnets on 443. Public to application on the application's port. Application to data on 5432. Nothing else. Application servers reach the internet through a NAT gateway, one per zone, so that losing a zone does not cut off the other.

## In real systems

**Cloud networks are these ideas in software.** A VPC is a CIDR block you choose, cut into subnets, each with a route table matched by longest prefix, with security groups as stateful firewalls and a managed NAT gateway for outbound traffic. When a new service cannot reach an old one, the answer is usually in one of those four.

**Load balancers take the public address.** Users connect to one address, and the balancer passes the traffic to servers on private ones. Because the balancer makes its own connection to the server (or rewrites the packet), the server may see the balancer's address instead of the user's. For HTTP the original is usually passed along in a header. [Reverse Proxies and Load Balancers](#/proxies-load-balancers) covers this.

**Containers and orchestrators add more layers of the same thing.** Each container has its own loopback, address and ports, on a virtual network on the host. "Publishing" a container's port is port forwarding under another name.

## Common mistakes

**Binding to `127.0.0.1` and wondering why nobody can connect.** It works on your laptop because your browser is on the same machine.

**Binding to `0.0.0.0` without thinking.** It is the fix for the first mistake and also exposes the service on every interface, including a public one. Databases left open this way are found by scanners. Choose the address, and keep a firewall.

**Hard-coding an IP address.** Addresses change when machines are replaced. Use a name ([DNS](#/dns)).

**Assuming one IP address is one user.** NAT puts whole offices and mobile networks behind a few addresses.

**Picking overlapping private ranges.** Two networks that both use `10.0.0.0/16` cannot be connected without renumbering or awkward translation.

**Keeping idle connections and trusting them.** A NAT or firewall may have forgotten them.

**Blocking all ICMP "for security".** It breaks path MTU discovery and produces hangs that are very hard to trace.

## Exercises

Try each before opening the solution.

### 1. Read a block

For `172.20.16.0/20`: how many addresses, and what are the first and last? Is `172.20.32.5` inside it? Is it a private address?

<details><summary>Solution</summary>

20 bits are fixed, so 12 are free: 2¹² = 4,096 addresses, which is 16 runs of 256. The third number runs from 16 to 31: `172.20.16.0` to `172.20.31.255`.

`172.20.32.5` is **outside**, just past the end. It is private all the same, because all of `172.16.0.0` to `172.31.255.255` is.

</details>

### 2. Choose the route

Using the routing table in `route.py`, plus a new rule `10.20.30.128/25` to router C, where does each go: `10.20.30.200`, `10.20.30.100`, `10.21.0.1`?

<details><summary>Solution</summary>

The `/25` covers `10.20.30.128` to `10.20.30.255`.

- `10.20.30.200` is in the `/25`, the `/24`, the `/16` and the default. The longest is the `/25`: **router C**.
- `10.20.30.100` is below 128, so the `/25` does not match. **Router B**.
- `10.21.0.1` is not in `10.20.0.0/16`, so only the default matches: **the internet provider**.

Add the line to `TABLE` and run the program to confirm.

</details>

### 3. Refused or silent?

From your machine, predict and then time: (a) connecting to a port on `127.0.0.1` where nothing listens, (b) connecting to `192.0.2.1`, a documentation address that should not exist anywhere. Use `socket.create_connection(..., timeout=3)`.

<details><summary>Solution</summary>

```python
import socket, time

for address in (("127.0.0.1", 9), ("192.0.2.1", 80)):
    start = time.perf_counter()
    try:
        socket.create_connection(address, timeout=3).close()
        outcome = "connected"
    except OSError as error:
        outcome = type(error).__name__
    seconds = time.perf_counter() - start
    print(f"{address[0]:10} {outcome:24} {seconds:.1f} s")
```

On Linux and macOS, (a) usually fails immediately with `ConnectionRefusedError`: the machine answered "nothing here". On Windows it also ends refused, but typically after about two seconds, because Windows retries first. (b) usually ends in `TimeoutError` after 3 seconds, because nothing answers at all, though some networks reply "unreachable" at once, giving an `OSError` immediately. That the result depends on the system and the network is part of the lesson.

</details>

### 4. Trace a reply

In the NAT diagram, the server's reply arrives at the router 10 minutes later, after the router has removed the entry. What happens? What could the laptop's program do to avoid it?

<details><summary>Solution</summary>

The router finds no entry for port 61000, so it cannot know which inside machine is meant. It drops the packet, or answers with a reset. Neither the laptop nor the server is told why.

The program can send something small now and then to keep the entry alive (**keepalives**), at an interval shorter than the NAT's limit. It can also close idle connections before the NAT does and open new ones when needed. And it should use timeouts, because an entry can disappear anyway, for example when the router restarts.

</details>

### 5. Size a network

A company plans one subnet for up to 90 machines, one for up to 600, and one for up to 10, in a cloud that reserves 5 addresses per subnet. Give the smallest prefix for each, then place all three inside `10.9.0.0/16` without overlap.

<details><summary>Solution</summary>

- 90 + 5 = 95 addresses. `/25` has 128. (`/26` has 64, too few.)
- 600 + 5 = 605. `/22` has 1,024. (`/23` has 512.)
- 10 + 5 = 15. `/28` has 16.

Place the biggest first, so each starts on a boundary of its own size: `10.9.0.0/22` (to `10.9.3.255`), then `10.9.4.0/25` (to `10.9.4.127`), then `10.9.4.128/28` (to `10.9.4.143`).

These are exact fits with little room to grow. In practice you would go one size up, since private addresses are free.

</details>

## Check your understanding

```quiz
? Why does the internet send data as separate packets and not over a path reserved for each conversation?
+ So that links can be shared, with capacity used only by whoever is sending :: Yes. Reserved paths sit idle whenever a conversation pauses, which is most of the time.
- So that every piece is guaranteed to arrive in order :: Packets give no such guarantee. They can be lost, delayed or reordered.
- So that each conversation is given its own fixed and predictable speed from one end of the route to the other :: That is what a reserved path would give. Sharing makes speed vary.
- So that routers can remember each conversation and protect it :: Plain IP routers keep nothing about your conversation. Each packet is handled on its own.
@ packets

? A laptop at 192.168.1.23/24 sends to 203.0.113.10 through its router. What is in the frame and the IP header as it leaves the laptop?
+ Frame addressed to the router's MAC address, IP header addressed to 203.0.113.10 :: Yes. The frame covers one hop, and the IP header names the final destination.
- Frame addressed to the server's MAC address, IP header addressed to 203.0.113.10 :: The laptop cannot learn the MAC address of a machine on another network.
- Frame addressed to the router's MAC address, and IP header addressed to the router's own IP address too :: Then the router would think the packet was for itself and not forward it.
- No frame is needed, because IP addresses are enough on Wi-Fi :: Every hop needs a link-layer frame with link-layer addresses.
! Which layer only cares about the next hop?
@ layers and delivery

? A router has routes for 10.0.0.0/8, 10.5.0.0/16 and 0.0.0.0/0. A packet is for 10.5.9.9. Which route is used?
- 10.0.0.0/8, because it covers the most addresses :: The widest block is the least specific, so it loses to a narrower one.
- 0.0.0.0/0, because it matches every address and so can never fail to deliver :: It matches, but with the shortest prefix, so it is used only when nothing else matches.
+ 10.5.0.0/16, the longest matching prefix :: Right. The most specific matching block wins.
- The first one listed, whatever its size :: Order in the table does not decide. Prefix length does.
@ routing

? A new service on a server answers `curl http://localhost:8000` on that server, but every other machine gets "connection refused". What is the most likely cause?
% Debugging
! "Refused" means the machine was reached.
! Which address did the program bind to?
- A firewall between the machines is silently dropping every packet sent to the port :: Dropped packets cause a timeout, not an immediate refusal.
+ The service is listening only on the loopback address :: Yes. Local calls work, and on the other addresses nothing is listening, so the machine refuses.
- The other machines have no route to the server :: Without a route they could not reach it to be refused.
- The path MTU is too small for the request :: MTU trouble shows up as hangs on large transfers, after a connection has been made.
@ sockets and loopback

? After moving behind a VPN, users can log in to an internal tool, but uploading a large file hangs. Small requests work. What should you suspect first?
% Debugging
! What is different about large data on the wire?
- The server has run out of ports :: That would stop new connections, including small ones.
- DNS is returning a wrong address :: Then nothing would work, and login does.
+ A smaller path MTU, with the reports of it blocked :: Yes. Full-size packets vanish while small ones get through.
- The NAT in front of the users is rewriting parts of the file as it passes :: NAT changes addresses and ports, not your data.
@ mtu

? Why can a machine on the internet not normally start a connection to a laptop behind a home NAT?
+ The router has no table entry saying which inside machine an unrequested packet is for :: Right. Entries are created by outbound traffic, or by hand with port forwarding.
- The router encrypts the laptop's private address, and only the laptop holds the key that would reveal it :: NAT translates addresses. It encrypts nothing.
- Private addresses are too long to fit in a public packet :: They are ordinary 32-bit addresses. They are just not routed publicly.
- The laptop has no ports open until it has a public address :: A program can listen on a private address perfectly well. The problem is reaching it.
@ nat

? How many addresses does 10.8.0.0/22 contain?
- 256 :: That is a /24. A /22 fixes two bits fewer, so it is four times larger.
- 512 :: That is a /23.
+ 1,024 :: Yes. 32 − 22 = 10 free bits, and 2 to the power 10 is 1,024.
- 4,096 :: That is a /20.
! Count the bits that are not fixed.
@ cidr

? A server listens on port 443 and holds 20,000 connections. How does the operating system tell them apart?
- The server quietly moves each accepted connection to a new port of its own, and tells the client to use it :: Accepted connections keep the same local port. You saw this in ends.py.
+ By the full set of protocol, both addresses and both ports, which differs for every connection :: Right. The client's address or port differs even though the server's side is the same.
- By the order in which the connections were opened :: Packets carry no such order number for connections. The addresses and ports identify them.
- By the client's MAC address :: The server only sees the MAC address of its nearest router.
@ sockets and ports

? A colleague says: "Our database has a private IP address, so we do not need firewall rules or passwords for it." Explain what is right and wrong in this.
% Scenario
! Who is already inside the network?
= It is **right** that a private address is not reachable from the public internet, which removes a large class of attacks.

It is **wrong** that this is enough. Any machine inside the network, including a compromised web server, a mistaken script or anyone connected through a VPN, can reach it. So it still needs firewall rules allowing only the application subnet on the database port, and it still needs authentication. Protect it as if something inside will one day be hostile.
@ private networks
```

## Summary

- Data travels in **packets**. Each link and router handles them one at a time, and may drop them. Delivery is best effort.
- **Layers** stack headers: link (one hop), internet (machine to machine), transport (program to program), application.
- An **IP address** names an interface. **IPv4** is 32 bits and scarce, **IPv6** is 128 bits. **CIDR** `/n` fixes the first n bits.
- On your own subnet you deliver directly. Otherwise you send to a **router**, which picks the longest matching prefix and passes it one hop on.
- **Private** ranges are not routed publicly. **NAT** shares a public address by rewriting addresses and ports and remembering them in a table that fills up and expires.
- A **port** picks the program, a **socket** is the program's end, and the five-tuple identifies a connection. The address you bind decides who can reach you.
- **MTU** limits packet size. **Firewalls** reject loudly or drop silently.

You now know how a packet finds the right program on the right machine, and also that it may never get there, may arrive twice, or may arrive after the one sent behind it. Programs cannot be written comfortably on top of that. The next chapter, [TCP and UDP](#/tcp-udp), shows the two answers: repair all of it, or repair almost none of it.

## Mastery checklist

```checklist
I can explain what a packet is and why data is split into them
I can name the four layers and say what each header is for
I can work out the range and size of a CIDR block such as a /22 without a tool
I can follow a packet from a laptop to a server, saying what changes at each hop
I can explain what NAT does, and three things it breaks
I can say why many connections can share one server port
I can explain the difference between listening on 127.0.0.1, on one address and on 0.0.0.0
I can tell what "refused", a hang, and "large requests only hang" each suggest
I ran addresses.py, route.py, nat.py and ends.py and predicted the output
```
