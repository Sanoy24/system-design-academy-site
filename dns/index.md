# DNS and Domain Resolution

> Follow a DNS lookup through resolvers, root, TLD and authoritative servers. A, AAAA, CNAME, NS, MX and TXT records, and changing an address safely.

Source: https://sanoy24.github.io/system-design-academy-site/dns/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> Every cache keeps an old address until its time runs out. A short time makes changes quick, a long one protects you when DNS is down.

Your service runs on a machine at `203.0.113.10`. The mobile app has that number written into it, and a hundred thousand people have installed the app. Then the machine dies, and its replacement comes up at a different address.

You cannot edit a hundred thousand phones. The app should never have known the number. It should have known a **name**, such as `api.example.com`, and asked what the number is when it needed it. Then you change one entry, and every phone finds the new machine.

Not immediately, though. Some will find it in seconds, some in an hour, and a few will keep knocking on the dead machine until they are restarted. Understanding why is the difference between a calm migration and a long night.

## What you will learn

The **Domain Name System** (DNS) is how names are turned into addresses, and almost every request in every system starts with it. It is also a globally distributed database with aggressive caching, so it is your first close look at ideas that fill the rest of this course: hierarchy, replication, stale data, and failover.

By the end you should be able to:

- Read a domain name from right to left and say who is responsible for each part.
- Follow a lookup through the **stub resolver**, the **recursive resolver**, the **root**, **TLD** and **authoritative** servers.
- Recognise the common **records**: A, AAAA, CNAME, NS, MX and TXT.
- Predict, using **TTLs**, how long an old answer can survive a change, including "no such name".
- Plan a change of address without breaking users.
- Explain what **DNS failover** can do, what it cannot, and what to use alongside it.

You need [TCP and UDP](https://sanoy24.github.io/system-design-academy-site/tcp-udp/index.md) (datagrams, round trips, timeouts) and [Networks, IP Addresses and Ports](https://sanoy24.github.io/system-design-academy-site/network-basics/index.md).

## Start with asking around

You want the direct phone number of Dr. Haile at a large hospital group, and you have never called them. You ask a helpful receptionist at your own office. The receptionist does not know either, but knows how to find out:

1. A national directory says: "For hospital groups, ask the health registry."
2. The health registry says: "That group runs its own switchboard. Here is its number."
3. The group's switchboard says: "Dr. Haile is on extension 4417."

The receptionist gives you the number and, sensibly, writes it down, along with the switchboard's number. Next week a colleague asks for the same doctor and gets an answer at once. A colleague who asks for a *different* doctor at the same group skips the first two calls.

The catch: if Dr. Haile changes extension on Tuesday, the receptionist's note is now wrong, and nobody will tell the receptionist. So the switchboard says with every answer how long it may be trusted: "good until Friday".

That is DNS. The receptionist is a **recursive resolver**, the organisations asked are **DNS servers**, and "good until Friday" is the **TTL**. Where the comparison falls short: the receptionist might doubt an old note, but a resolver follows the countdown exactly as told, and some software ignores it altogether.

## Names and zones

A **domain name** is a series of **labels** separated by dots, and it reads from right to left, from general to specific:

```text
   api . example . com .
    |       |       |  └─ the root (the final dot, usually left out)
    |       |       └──── top-level domain (TLD)
    |       └──────────── a domain registered under it
    └──────────────────── a name inside that domain
```

The names form a tree. No single organisation could keep all of it up to date, so responsibility is handed down it, which is called **delegation**. The root hands `com` to one organisation to run. That organisation records that `example.com` belongs to you and which servers answer for it. Below that point you create whatever names you like without asking anyone.

A **zone** is one portion of the tree that is managed as a unit and served by the same set of servers. `example.com` is usually one zone, holding `www.example.com` and `api.example.com`. If you delegate `eu.example.com` to a separate team with its own servers, it becomes a zone of its own.

You get a domain by registering it through a **registrar**, a company that sells names under a TLD. The registrar passes your list of name servers to the TLD.

## The cast

Five roles take part in a lookup.

| Role | What it does | Where it is |
|---|---|---|
| **Stub resolver** | Asks one question, waits for the final answer | A library in your operating system |
| **Recursive resolver** | Does the legwork, and caches what it learns | Run by your internet provider, company, cloud, or a public service |
| **Root servers** | Know which servers run each TLD | Worldwide |
| **TLD servers** | Know which servers are authoritative for each domain under `.com`, `.org`, ... | Worldwide |
| **Authoritative servers** | Hold the actual records of a zone, and are the source of truth | Yours, or your DNS provider's |

The split between the two kinds of server matters. A **recursive** resolver does not own any of the answers. It fetches and remembers. An **authoritative** server owns its zone's answers and never goes asking elsewhere on your behalf. It is the **source of truth** of [the first chapter](https://sanoy24.github.io/system-design-academy-site/what-is-system-design/index.md), and everything else holds copies.

There are only 13 root server *names*, `a` to `m.root-servers.net`, run by 12 organisations, but each name is served by many machines. As of late 2026 there are [about 2,000 instances](https://root-servers.org/). Many machines share one IP address, and BGP routing delivers each query to a nearby one. This is called **anycast**, and large public resolvers and DNS providers use it too.

## A lookup, step by step

You type `www.example.com`, and nothing has it cached.

```mermaid
sequenceDiagram
  participant D as Stub resolver
  participant R as Recursive<br/>resolver
  participant U as Root and<br/>.com servers
  participant A as Authoritative
  D->>R: www.example.com?
  R->>U: asks a root server
  U->>R: ask the .com servers
  R->>U: asks a .com server
  U->>R: ask example.com's servers
  R->>A: www.example.com?
  A->>R: 203.0.113.10, TTL 300
  R->>D: 203.0.113.10, TTL 300
```

1. Your program asks the operating system for the address. The stub resolver sends the question to the recursive resolver it was configured with (often by DHCP).
2. The resolver asks a **root** server. The root does not know the address, and replies with a **referral**: "the servers for `com` are these".
3. The resolver asks a **`.com`** server, which refers it to the name servers of `example.com`.
4. The resolver asks an **authoritative** server for `example.com`, which answers with the address and a TTL.
5. The resolver caches the answer *and* the referrals, then replies to your device.

The stub asks a **recursive** query ("get me the answer"). The resolver asks **iterative** queries ("tell me what you know, or who to ask next").

One puzzle: a referral says "ask `ns1.example.com`". To find the address of that server you would have to ask `example.com`'s servers, which is the thing you are trying to reach. The parent zone breaks the circle by including the address in the referral, an extra piece called **glue**.

Read the diagram as the *worst* case. A busy resolver almost always has the referral for `com` already, since [its TTL is 172,800 seconds](https://www.internic.net/domain/root.zone), two days. Popular names it has outright. Most lookups are a single round trip to the resolver, or none at all.

## Records

A zone is a list of **resource records**. Each has a name, a type, a TTL and a value. Written in the standard **zone file** form:

```text
$ORIGIN example.com.
$TTL 3600
@        IN SOA   ns1 admin (2026122501 7200 900 1209600 300)
@        IN NS    ns1.example.net.
@        IN NS    ns2.example.net.
@        IN A     203.0.113.10
@        IN MX    10 mail
@        IN TXT   "v=spf1 mx -all"
www      IN CNAME example.com.
api  300 IN A     203.0.113.20
api  300 IN A     203.0.113.21
api  300 IN AAAA  2001:db8::20
mail     IN A     203.0.113.30
```

`@` means the zone's own name, `example.com`, called the **apex**. Names without a final dot have `example.com.` added. `IN` means the internet class, and you can ignore it.

| Type | Holds | Used for |
|---|---|---|
| **A** | An IPv4 address | The basic name-to-address mapping |
| **AAAA** | An IPv6 address | The same, for IPv6 |
| **CNAME** | Another name | "This name is an alias. Look that one up" |
| **NS** | A name server | Which servers are authoritative for a zone |
| **MX** | A mail server and a preference number (lowest first) | Where to deliver email for the domain |
| **TXT** | Free text | Proving you own a domain, and email sender rules |
| **SOA** | Facts about the zone | Its main server, serial number and timers |

**Several records of one name and type** are normal. `api` above has two A records, and the answer includes both.

**CNAME** has two rules that catch people. A name with a CNAME may have no other records, since the alias stands for everything about it. It follows that the apex cannot be a CNAME, because it must have its SOA and NS records. So `www.example.com` can point at `shops.provider.example`, but `example.com` itself cannot. Many DNS providers offer their own non-standard record (often called ALIAS or ANAME) that looks up the target themselves and answers with addresses.

A CNAME also costs extra work: the resolver must now resolve the target, possibly in another zone with its own walk.

## TTL and caching

Every record carries a **time to live**: how many seconds it may be cached. (This has nothing to do with the hop-limit TTL of [IP packets](https://sanoy24.github.io/system-design-academy-site/network-basics/index.md).) The owner of the zone chooses it.

Caches exist at several layers: often in the application or its runtime, in the operating system, and in the recursive resolver. A resolver that answers from cache gives the *remaining* time, not the original. If it has held a 300 second record for 200 seconds, your device is told 100.

The consequence is the single most important fact about DNS:

> When you change a record, nothing is pushed anywhere. Each cache keeps the old answer until its own countdown ends.

People call the wait "propagation", as if the change were spreading. It is not spreading. Old copies are expiring, one by one, each on its own clock. The longest you should need to wait is the **old** TTL, the one that was on the record when the copies were made.

### Watch it work

The simulation has a laptop and a phone sharing one recursive resolver. TTLs count down when you press a wait button, and the time for the messages themselves is ignored by that clock. Times shown in the log are examples, and the movement is not to scale. Try these in order, predicting each result first.

1. Press **www** on the laptop, then **www** on the phone. Compare how far each request travels.
2. Press **Move www**, then **www** on the phone. Then **Wait 30 s** twice and try again.
3. Press **api** on the phone. Press **Create api**, then **api** on the laptop.
4. Press **Reset**, look up **www**, then press **Stop DNS server**. Ask again at once, then wait past the TTL and ask once more. Then choose **Yes** for serving expired answers, press **Reset**, and repeat.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/dns/*

What you should have seen:

**In step 1** the first lookup visited root, `.com` and the authoritative server. The second stopped at the resolver. One person's lookup speeds up everyone who shares the cache.

**In step 2** the authoritative server had the new address at once, and the devices went on getting the old one until the countdown ended. When it did, the resolver did not start again at the root. It still remembered who was authoritative.

**In step 3** `api` still "did not exist" after you had created it.

**In step 4** the failure was invisible while copies lasted, and then every lookup failed. With expired answers allowed, the resolver kept serving the old address.

## "No such name" is cached too

If a name does not exist, the authoritative server says so (the response code is **NXDOMAIN**). Resolvers cache that as well, which is **negative caching** (RFC 2308). Without it, every typo and every broken script would walk to the authoritative server each time.

How long? The zone's SOA record sets it: the smaller of the SOA record's own TTL and its last number, called *minimum*. In the zone file above that is 300 seconds.

The trap is a real one during deployments. You create a new name. Someone, or some eager program, asks for it a moment too early. Their resolver now holds "no such name" for five minutes, while the colleague next to them sees it fine. Create the record first, and only then start the things that will look it up.

A **failure** to get any answer is different from "no such name": the server is down or broken. Resolvers must remember that too, briefly, between 1 second and 5 minutes (RFC 9520), so that an outage does not turn into a flood of retries against the broken server.

## On the wire

DNS messages usually travel as one [UDP](https://sanoy24.github.io/system-design-academy-site/tcp-udp/index.md) datagram each way to port 53, which avoids a handshake. A message has a small header (an ID to match answers to questions, flags and counts) and then sections: the question, the answers, referrals to other servers, and extras such as glue.

The original limit for UDP was 512 bytes. An extension called EDNS(0) lets the two sides agree on more. If an answer still does not fit, the server marks it **truncated**, and the resolver asks again over TCP. Both transports are required (RFC 7766), and a firewall that allows only UDP port 53 causes failures that appear only for large answers.

Plain DNS is neither encrypted nor authenticated. Anyone on the path can read your questions, and a forged answer that arrives first can be believed. Two separate tools address these:

- **DNS over TLS** (DoT) and **DNS over HTTPS** (DoH) encrypt the link between your device and the resolver.
- **DNSSEC** signs records, so a resolver can check that an answer really came from the zone's owner and was not changed. It does not hide anything, and a mistake in the signing keys can make a whole domain unresolvable.

In most systems your real protection against a forged address is that the client then checks the server's identity with [TLS](https://sanoy24.github.io/system-design-academy-site/tls/index.md).

## Build it

This program contains a toy authoritative server, a client that speaks the real message format, and a cache with TTLs. It runs on loopback, so it touches no real DNS. Time is a variable we move by hand, so that the results are the same every run. Save it as `tinydns.py`:

```python
import socket
import struct
import threading

# The authoritative zone: name -> (IPv4 address, TTL in seconds)
ZONE = {"www.example.com": ("203.0.113.10", 60)}
NEGATIVE_TTL = 30          # how long "no such name" may be cached

def encode_name(name):     # "www.example.com" -> 3www7example3com0
    labels = name.split(".")
    parts = [bytes([len(x)]) + x.encode() for x in labels]
    return b"".join(parts) + b"\0"

def serve(sock):
    while True:
        query, sender = sock.recvfrom(512)
        query_id = query[:2]
        question = query[12:]                       # after the header
        labels, i = [], 0
        while question[i]:
            labels.append(question[i + 1:i + 1 + question[i]].decode())
            i += 1 + question[i]
        record = ZONE.get(".".join(labels))
        code = 0 if record else 3                   # 3 = NXDOMAIN
        flags = 0x8400 | code               # response, authoritative
        reply = query_id + struct.pack("!HHHHH", flags, 1,
                                       1 if record else 0, 0, 0)
        reply += question
        if record:
            address, ttl = record
            reply += struct.pack("!HHHIH", 0xC00C,  # name: see byte 12
                                 1, 1, ttl, 4)       # type A, class IN
            reply += socket.inet_aton(address)
        sock.sendto(reply, sender)

server = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
server.bind(("127.0.0.1", 0))
threading.Thread(target=serve, args=(server,), daemon=True).start()

def ask(name):
    """Send one A query. Returns (address or None, ttl)."""
    header = struct.pack("!HHHHHH", 0x1234, 0, 1, 0, 0, 0)
    query = header + encode_name(name) + struct.pack("!HH", 1, 1)
    client = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    client.settimeout(1)
    client.sendto(query, server.getsockname())
    reply = client.recv(512)
    client.close()
    if reply[3] & 0x0F == 3:
        return None, NEGATIVE_TTL
    ttl = struct.unpack("!I", reply[-10:-6])[0]
    return socket.inet_ntoa(reply[-4:]), ttl

cache = {}                 # name -> (address or None, expires at)

def resolve(name, now):
    if name in cache and cache[name][1] > now:
        address, expires = cache[name]
        source = f"cache, {expires - now} s left"
    else:
        address, ttl = ask(name)
        cache[name] = (address, now + ttl)
        source = f"asked the server, TTL {ttl}"
    answer = address or "no such name"
    print(f"t={now:3}  {name:16} {answer:14} ({source})")

print("question for www:", encode_name("www.example.com"))
resolve("www.example.com", 0)
resolve("www.example.com", 20)
ZONE["www.example.com"] = ("198.51.100.20", 60)   # the record moves
resolve("www.example.com", 40)
resolve("www.example.com", 61)
resolve("api.example.com", 70)
ZONE["api.example.com"] = ("198.51.100.30", 60)   # created just after
resolve("api.example.com", 80)
resolve("api.example.com", 101)
```

```text
question for www: b'\x03www\x07example\x03com\x00'
t=  0  www.example.com  203.0.113.10   (asked the server, TTL 60)
t= 20  www.example.com  203.0.113.10   (cache, 40 s left)
t= 40  www.example.com  203.0.113.10   (cache, 20 s left)
t= 61  www.example.com  198.51.100.20  (asked the server, TTL 60)
t= 70  api.example.com  no such name   (asked the server, TTL 30)
t= 80  api.example.com  no such name   (cache, 20 s left)
t=101  api.example.com  198.51.100.30  (asked the server, TTL 60)
```

What to notice:

- A name is sent as labels, each preceded by its length. `\x03www` is "three bytes follow: www". A final zero is the root.
- At t=40 the zone already holds the new address, and the answer is still the old one.
- The toy takes short cuts that a real implementation cannot: it reads the answer from fixed positions, does not check the ID or the sender, ignores the query type, and uses a constant for the negative TTL instead of an SOA record. Use your system's resolver or a maintained library in real code.

To look at real DNS, use `dig www.example.com` or `nslookup www.example.com`. Run `dig` twice and watch the TTL fall on the second answer. (Some resolvers are really a group of machines with separate caches, so it may jump.) `dig +trace www.example.com` walks from the root itself. The addresses you see will be real ones and will differ from the examples here.

Your programs normally use the stub resolver through one call, `socket.getaddrinfo(host, port)` in Python. It returns a *list* of addresses. Good clients try the next one if the first does not connect, and clients that handle IPv4 and IPv6 well try both nearly at once (RFC 8305, known as *Happy Eyeballs*).

## DNS as a traffic tool

Because the authoritative server chooses what to answer, DNS is used to steer users.

- **Round robin.** Publish several addresses and rotate their order. It spreads load roughly. You do not control which address a client picks, and one resolver's cached answer may serve a million users.
- **Weighted answers.** Give a new data centre 10% of answers, then more. Useful for gradual moves, with the same imprecision.
- **Location-based answers.** Answer with the data centre near the asker. The server usually sees the *resolver's* address, not the user's, so a far-away resolver can mislead it.

## DNS failover and its limits

**DNS failover** means: a health checker watches your servers, and when one fails, the authoritative server stops handing out its address, or starts handing out a standby's. Managed DNS services offer this, for example [Amazon Route 53 health checks](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/dns-failover.html).

It is valuable, because it can move traffic between whole data centres, which nothing inside one data centre can do. It is also slow and blunt. Suppose the checker tests every 10 seconds, declares failure after 3 misses in a row, and the TTL is 60 seconds:

| Phase | Time |
|---|---|
| Detection | about 30 s (3 × 10 s) |
| Old answers still cached | up to 60 s more |
| **Typical worst case** | **about 90 s** |

And that assumes every client behaves. These do not:

- **Clients that keep their own copy.** Some applications and runtimes resolve once at start-up, or cache longer than the TTL. Java, for instance, has its own cache controlled by the [`networkaddress.cache.ttl`](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/net/doc-files/net-properties.html) setting.
- **Open connections.** DNS is consulted when a connection is *made*. A pool of long-lived connections keeps using the old address until the connections break or are recycled ([Connection Pooling, Timeouts and Retries](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md)).
- **Resolvers that serve stale data** when they cannot reach your servers (RFC 8767). This is usually a kindness, but the address they serve may be the dead one.

So DNS failover is the outer, coarse layer. Within one site, use a [load balancer](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md): clients keep one address, and the balancer drops a dead server in seconds without any client learning anything. Use DNS to choose between sites, and test the failover, since an untested standby is a hope and not a plan.

## When DNS itself fails

If clients cannot resolve your name, your servers might as well be off, however healthy they are. DNS is a [single point of failure](https://sanoy24.github.io/system-design-academy-site/reliability-basics/index.md) that is easy to forget.

A well-documented case: on 4 October 2021, a maintenance command disconnected the backbone linking Facebook's data centres. Their authoritative DNS servers were designed to withdraw their BGP route announcements if they could not reach the data centres, taking this to mean something was wrong with their location. With the backbone gone, they all did. The DNS servers were still running, but nobody could reach them, so the company's names stopped resolving. The same loss broke internal tools needed to investigate ([Meta's account](https://engineering.fb.com/2021/10/05/networking-traffic/outage-details/)).

The lessons are general. A safety mechanism that acts on every copy at once is not a safety mechanism. The tools you repair a system with must not depend on the system. And the standard asks for at least two authoritative servers, which only helps if they can fail independently.

## Trade-offs

### Short or long TTL?

| | Short (30 to 60 s) | Long (hours to a day) |
|---|---|---|
| A change takes effect | Quickly | Slowly |
| Queries reaching your servers | Many | Few |
| Users waiting on lookups | More often | Rarely |
| If your DNS is unreachable | Copies run out in a minute | Copies carry users for hours |

The last row is the one people forget. A short TTL buys agility by giving up insurance.

A sound habit: long TTLs for records that rarely change (NS, MX), moderate ones for addresses, and short ones only for names that take part in failover. Cloud load balancers often use 60 seconds: [AWS does](https://docs.aws.amazon.com/elasticloadbalancing/latest/userguide/how-elastic-load-balancing-works.html), so that it can change the balancer's addresses.

### Your own DNS servers or a provider?

Running your own authoritative servers gives full control, and makes you responsible for keeping them reachable from everywhere through attacks and floods of traffic. A managed provider has anycast and capacity you are unlikely to match, for a fee and a dependency. Most teams should use one. A very exposed service may use two providers, at the cost of keeping two sets of records identical.

### DNS for finding internal services?

Inside a system, services also find each other by name, and internal DNS is the simplest way: everything already speaks it. Its weakness is the caching you have just seen. Where instances come and go every few seconds, teams use a **service registry** that pushes changes, or a fixed virtual address that forwards to whichever instances are alive.

## Worked example: moving a site without an outage

Your site at `www.example.com` moves from `203.0.113.10` to `198.51.100.20`. The record's TTL is 86,400 seconds (one day). The move is planned for Friday at 10:00.

**The naive way.** Change the record on Friday and switch off the old server. A resolver that cached the old address on Friday at 09:59 keeps it until Saturday at 09:59. For up to a day, a shrinking share of users reach a machine that is off.

**The planned way:**

| When | Step | Why |
|---|---|---|
| By Wednesday 10:00 | Lower the TTL to 300 s | Copies made before this still have a 1 day TTL |
| Thursday 10:00 onwards | All copies now carry 300 s | The last 1 day copy has expired |
| Friday, before 10:00 | New server running and tested by its IP address | Never point a name at something untested |
| Friday 10:00 | Change the record | Well-behaved clients follow within 300 s |
| Friday 10:05 onwards | Keep the old server serving, and watch its traffic | Some clients ignore TTLs |
| When old traffic has stopped | Turn the old server off, raise the TTL again | Restores the insurance |

The step that people get wrong is the first. Lowering the TTL on Friday morning does nothing, because the copies already out there were told "one day". The TTL must be lowered at least one *old* TTL before the move.

Both servers serve at once during the changeover, so they must share their [state](https://sanoy24.github.io/system-design-academy-site/what-is-system-design/index.md). If each had its own database, orders placed through one would be missing from the other.

**How many queries will the low TTL cause?** Suppose 20,000 resolvers ask for the name, each as soon as its copy expires. At TTL 300 that is at most 20,000 ÷ 300 ≈ 67 queries a second. At TTL 86,400 it is about 0.23. Both are trivial for a DNS provider. If you are billed per query, the difference is worth knowing.

## In real systems

**Content delivery networks** answer the same name differently by location, often combining that with anycast, so users reach a nearby copy ([CDNs and Multi-Layer Caching](https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/index.md)). You typically hand your name to the CDN with a CNAME.

**Cloud databases** are reached by a name, not an address. During a failover to a standby, the provider repoints the name. The application reconnects and finds the new machine, provided it looks the name up again and does not hold a cached address or a dead connection.

**Container orchestrators** run an internal DNS so that code can call `http://orders/` wherever the instances happen to be.

## Common mistakes

**Saying "DNS propagation" and waiting vaguely.** Read the TTL. That is how long you wait.

**Lowering the TTL at the moment of the change.** Too late. Do it one old TTL earlier.

**Looking a name up before creating it.** Negative caching keeps the "no" for minutes.

**Resolving once at start-up.** The program then never notices a move until restarted.

**Hard-coding IP addresses** in code or configuration. You give up the one indirection that lets you replace machines.

**Putting a CNAME at the apex**, or adding other records beside a CNAME.

**Treating DNS failover as instant**, or as a load balancer.

**Letting a domain registration expire.** Everything that depends on the name stops. Turn on automatic renewal and protect the registrar account as carefully as production.

## Exercises

### 1. Read a name

In `mail.eu.shop.example.org.`, which label is the TLD? What is the longest possible number of zones this name could pass through, counting the root?

<details><summary>Solution</summary>

The TLD is `org`. The labels from the right are root, `org`, `example`, `shop`, `eu`, `mail`. Each dot *could* be a delegation, so at most six zones: the root, `org`, `example.org`, `shop.example.org`, `eu.shop.example.org` and `mail.eu.shop.example.org`. Commonly there are just three: root, `org`, and `example.org` holding all the rest.

</details>

### 2. How stale can it be?

A record has TTL 600. A resolver fetches it at 12:00. You change the record at 12:04. A device asks that resolver at 12:07. What does it get, with what TTL? When does the device see the new value?

<details><summary>Solution</summary>

At 12:07 the resolver's copy is 420 s old, so it returns the **old** value with **180 s** left. The device caches it until 12:10. From 12:10 a lookup fetches the new value. A program that already holds an open connection to the old address stays on it beyond that.

</details>

### 3. Write the records

You must set up `example.com`: the website at `203.0.113.50`, `www` showing the same site, mail handled by `mx1.mailhost.example`, and a status page hosted by a company that tells you to point `status` at `pages.host.example`. Which records?

<details><summary>Solution</summary>

```text
@       IN A     203.0.113.50
www     IN CNAME example.com.
@       IN MX    10 mx1.mailhost.example.
status  IN CNAME pages.host.example.
```

The apex uses an A record, because it cannot be a CNAME. `www` may be a CNAME to the apex, or a second A record. The final dots matter: without one, `.example.com` would be appended.

</details>

### 4. Make the resolver serve stale

Change `tinydns.py` so that if the server does not answer and an expired copy exists, the copy is returned. Test by making the server stop answering.

<details><summary>Solution</summary>

In `resolve`, catch the timeout around `ask`:

```python
try:
    address, ttl = ask(name)
    cache[name] = (address, now + ttl)
    source = f"asked the server, TTL {ttl}"
except TimeoutError:
    if name not in cache:
        raise
    address = cache[name][0]
    source = "server silent: serving the expired copy"
```

To make the server silent, add a flag `down = False` near the top, `if down: continue` as the line after `recvfrom` in `serve`, and set `down = True` before a later call. The call then takes one second (the client's timeout) before falling back. Real resolvers refresh in the background and limit how old a stale answer may be, so that a removed record does not live for ever.

</details>

### 5. Failover budget

You must restore service within 2 minutes of losing a data centre. Health checks run every 30 seconds and need 3 failures. The TTL is 300 seconds. Does DNS failover meet the goal? Propose a change.

<details><summary>Solution</summary>

No. Detection takes about 90 s and cached answers may last 300 s more: about **390 s**.

Check every 10 s with 3 failures (30 s) and use a TTL of 60 s: about **90 s**, which meets it for clients that respect the TTL. Say clearly that some will not. If 2 minutes must hold for every client, a single address announced from both sites (anycast), or a global load balancer, moves traffic without waiting for any cache, at more cost and complexity. Also check that the *data* can fail over in that time. Moving traffic to a site with no database helps nobody.

</details>

## Check your understanding

```quiz
? Which server gives the final, authoritative address for www.example.com?
- A root server :: Root servers only refer you to the servers of the top-level domain.
- A .com server, since it is responsible for every name that ends in .com :: It only refers you to the name servers of example.com. It does not hold the address record.
+ An authoritative server for example.com :: Yes. It owns the zone, so its records are the source of truth.
- The recursive resolver :: It fetches and caches answers, but owns none of them.
@ resolution

? A resolver received a record with TTL 300 and has held it for 250 seconds. What TTL does it give a device that asks now?
- 300, because the TTL is part of the record and is what the zone owner chose for it :: Then copies could live far longer than the owner intended.
+ 50, the time remaining :: Right. The countdown is passed on, so no cache outlives the original promise by design.
- 0, because the copy must not be cached twice :: Devices are allowed to cache it for the time left.
- 250, the time it has been cached :: The TTL says how long the copy may still be used, not how old it is.
@ ttl

? You lower a record's TTL from one day to 60 seconds and change the address in the same edit. Some users reach the old address for hours. Why?
% Debugging
! What TTL did the copies that already exist receive?
- The root and top-level servers need up to a day to learn about the change and pass it on :: The root servers do not hold your address records at all.
+ Caches made before the edit were told one day, and they are never notified :: Yes. The new TTL applies only to copies fetched after the edit.
- A TTL of 60 is below the minimum, so resolvers ignore it :: Sixty seconds is an ordinary TTL.
- The users' computers are using TCP instead of UDP :: The transport has no effect on how long answers are cached.
@ ttl

? A new hostname works for you but a colleague gets "no such host" for several more minutes. The colleague tried it just before you created it. What is happening?
- The colleague's computer has been given the wrong IP address of its own by the network :: Then nothing else would work either.
+ Their resolver cached the "does not exist" answer :: Right. Negative answers are cached for a time set by the zone's SOA record.
- The record has not yet been copied to the root servers :: Ordinary records are never copied to the root.
- Their resolver only refreshes once an hour :: Resolvers follow TTLs, not a fixed refresh schedule.
! Is "no" also an answer that can be remembered?
@ negative caching

? Which of these is not allowed?
- Two A records for api.example.com :: That is normal, and the answer lists both.
- A CNAME from www.example.com to a name in another domain :: That is a common way to point at a hosting provider.
+ A CNAME record at example.com itself, the apex of the zone :: Correct. The apex must have SOA and NS records, and a CNAME cannot sit beside other records.
- An MX record at example.com alongside an A record :: Different types at the same name are fine when neither is a CNAME.
@ records

? A team relies on DNS failover with a 60 second TTL. After a server dies, one internal service keeps calling the dead address for an hour. What is the likeliest reason?
% Scenario
! When is DNS consulted?
- The authoritative server is ignoring the health check and still handing out the dead server's address :: Then every client would be affected, not one service.
- A TTL of 60 seconds means 60 minutes :: TTLs are in seconds.
+ That service resolved once and holds the address, or keeps reusing old connections :: Yes. DNS changes only affect clients that look the name up again and open new connections.
- The dead server is still answering DNS queries :: The application server is not the DNS server.
@ failover

? What is the main cost of choosing a very short TTL for your records?
- Changes take longer to reach users, because every cache has to be told about them more often :: A short TTL makes changes take effect sooner.
+ More queries, and little protection if your DNS servers become unreachable :: Right. Copies expire within seconds, so an outage reaches users almost at once.
- The addresses can no longer be IPv6 :: TTL and address type are unrelated.
- Records must be signed with DNSSEC :: Signing is independent of the TTL.
@ ttl trade-off

? A query for a large record set works from your laptop and fails from a server behind a strict firewall that allows only UDP port 53. Why might that be?
% Architecture analysis
! What happens when an answer does not fit in a datagram?
- DNS only works over TCP from servers :: Servers use UDP for DNS as everyone else does.
+ The answer is truncated and the retry over TCP port 53 is blocked :: Yes. Both UDP and TCP must be allowed for DNS.
- The record set is too large to be stored in a zone :: The zone holds it, since it works from elsewhere.
- UDP cannot carry answers from authoritative servers :: It carries most of them.
@ transport

? Your company will move its API to a new provider next month. The record has a TTL of 3,600 seconds. Write the plan, and say what you would do if the new system fails an hour after the switch.
% Design challenge
! What has to happen before the day of the switch?
! How long would going back take?
= At least an hour (the old TTL) before the switch, **lower the TTL**, say to 60 s. Have the new system running and tested directly. Switch the record. **Keep the old system running** and watch traffic on both, and raise the TTL only once the old one is quiet and you are confident.

To **roll back**, point the record at the old address again: clients return within about 60 s, as long as the old system is still running and has the data written since the switch. That last condition is the hard part, so decide before the switch how the two share or copy data.
@ migration
```

## Summary

- A **domain name** is read right to left, and responsibility is **delegated** down the tree. A **zone** is what one set of authoritative servers answers for.
- A **stub resolver** asks a **recursive resolver**, which follows referrals from **root** to **TLD** to **authoritative** servers, and caches what it learns.
- **A** and **AAAA** give addresses, **CNAME** an alias, **NS** the name servers, **MX** mail, **TXT** text.
- A change is not pushed. Old copies expire by **TTL**, and "no such name" is cached too.
- Lower a TTL one old TTL *before* a change, and keep the old server running afterwards.
- **DNS failover** moves traffic between sites in minutes or less, for well-behaved clients. It does not replace a load balancer.
- A short TTL trades safety during a DNS outage for speed of change.

You can now turn a name into an address, open a connection to it, and send bytes that arrive in order. But bytes are not a conversation. What should the client send first, how does the server say "not found" or "try later", and where does one message end? The answer used by most of the systems you will build is [HTTP](https://sanoy24.github.io/system-design-academy-site/http/index.md), next.

## Mastery checklist

```checklist
I can explain what each of the five roles in a DNS lookup does
I can walk through a lookup with an empty cache and with a warm one
I can choose between A, AAAA, CNAME, NS, MX and TXT records
I can work out how long an old or missing answer can survive
I can plan an address change, including when to lower the TTL
I can explain why DNS failover is not immediate and name three reasons
I can argue for a short or a long TTL for a given record
I ran tinydns.py and can explain every line of its output
```
