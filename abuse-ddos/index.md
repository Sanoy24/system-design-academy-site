# Abuse Prevention and DDoS

> Sort DDoS attacks by the resource they exhaust and match a defence to each. Choose what to count limits by, and what blocks honest users.

Source: https://sanoy24.github.io/system-design-academy-site/abuse-ddos/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Every request can be valid and the whole still be an attack. Make it cost more than it brings, and protect whatever can run out.

A shop's login page gets 2,000 attempts in ten minutes. Each is a well-formed request over TLS. Each sends a real email address and a password. No single one breaks a rule, no address sends more than five, and no account is tried twice. In the morning a few dozen customers report orders they did not place.

Nothing was hacked in the usual sense. The code did exactly what it was written to do, many times, for someone with bad intentions. **Abuse** is the use of a system's real features against its owner or its users. A **denial of service** (DoS) attack stops others from using the system at all; when the traffic comes from many machines it is a **distributed** one (DDoS).

The question for this chapter: how do you refuse the attacker when each request looks like a customer's?

## What you will learn

By the end of this chapter you should be able to:

- Name the common kinds of abuse and say what the attacker gains from each.
- Choose what to count a limit by, and show with numbers how each choice is evaded or harms the innocent.
- Combine signals and step-up checks, and calculate how many honest users a detector will trouble.
- Sort DDoS attacks by the resource they exhaust, and match a defence to each.
- Say what rate limiters, CDNs, firewalls and autoscaling do not do.
- Prepare for an attack before it happens.

You need [authentication](https://sanoy24.github.io/system-design-academy-site/auth/index.md), [rate limiting](https://sanoy24.github.io/system-design-academy-site/rate-limiting/index.md) and [CDNs and caching](https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/index.md).

## An everyday comparison

A shop can throw out a man who breaks a window. It has a harder time with a crowd of a thousand polite people who fill the aisles, ask long questions and buy nothing. Or with someone who tries one stolen voucher at each till, never twice at the same one.

The shop responds with several things at once: a limit per customer, a guard who watches for patterns, a check of identity for large purchases, and a plan for when the queue reaches the street. It also accepts that a strict guard will sometimes stop an honest person.

The comparison understates one thing. In a shop you can see that the thousand people are one gang. On a network one operator can look like a thousand unrelated strangers, and pay very little for it.

## Kinds of abuse

| Abuse | What happens | The attacker gains |
|---|---|---|
| **Credential stuffing** | Name and password pairs leaked from other sites are tried | Accounts |
| **Password spraying** | A few common passwords, tried on very many accounts | Accounts |
| Fake account creation | Sign-ups by script | Free offers, spam senders |
| Scraping | Your catalogue or profiles are copied page by page | Data, a rival's price list |
| Coupon and gift card guessing | Codes are tried until one works | Money |
| **SMS pumping** (toll fraud) | Your form is made to send texts to numbers that earn a fee | A share of your SMS bill |
| Free tier abuse | Compute or storage given away is collected at scale | Mining, hosting, relays |
| Enumeration | Responses reveal which accounts or records exist | A target list |

OWASP keeps a catalogue of such [automated threats](https://owasp.org/projects/automated-threats-to-web-applications). SMS pumping shows the pattern well: Twilio describes fraudsters who [submit phone numbers into a form that sends one-time codes](https://www.twilio.com/docs/glossary/what-is-sms-pumping-fraud), where the fees flow to a mobile operator that shares them. Your *send me a code* button spends money each time, so it needs limits of its own: per number, per number range, per account and in total, only the countries you actually serve, and an alarm when codes are sent but not used.

The first two rows differ in what they defeat. Stuffing uses **the right password for that person**, if they reused it, so it needs very few tries per account. Spraying turns a limit per account on its head: one try each.

## What to count by

Every [rate limiter](https://sanoy24.github.io/system-design-academy-site/rate-limiting/index.md) needs a **limit key**. Against abuse, the attacker chooses how their requests map to your keys.

| Key | How it is evaded | Who it hurts by mistake |
|---|---|---|
| Account | One try per account | The owner, if others can use up the limit |
| IP address | Many addresses: botnets, proxy services | Everyone sharing the address |
| Device cookie or fingerprint | Clear or forge it | Privacy-minded users |
| Network (ASN) or country | Use proxies inside allowed ones | All other users there |

**IP addresses** fail in both directions. An internet provider may put [many subscribers behind one public IPv4 address](https://www.rfc-editor.org/rfc/rfc6888.txt) (carrier-grade NAT), so one block can cut off a neighbourhood. And attackers rent access to large pools of home connections, so that each address makes only a few requests. OWASP says blocking addresses [should not be the sole or primary defense](https://cheatsheetseries.owasp.org/cheatsheets/Credential_Stuffing_Prevention_Cheat_Sheet.html).

**IPv6** needs a different rule. A limit per full address (/128) is useless: an ordinary network segment is a /64 with 2^64 addresses, and devices [change theirs over time](https://www.rfc-editor.org/rfc/rfc8981.txt) for privacy. Count by **prefix**. Providers may give a home [more than one /64](https://www.rfc-editor.org/rfc/rfc6177.txt): a /56 holds 256 of them and a /48 holds 65,536. A common approach is to count per /64, with a second, looser limit per shorter prefix.

An **ASN** (autonomous system number) identifies a network operator. It helps to tell a data centre from a home provider, since few customers log in from a rented server. Blocking a whole country or network is blunt: it stops travellers and leaves the attacker who uses a proxy inside. It can be a short emergency measure, or a sensible scope limit (no SMS to countries you do not serve).

So use **several keys at once**, each catching what another misses, plus totals for the whole endpoint: failed logins per minute across the site is one number that no amount of spreading out can hide.

### Lockout as a weapon

"Lock the account after 5 failures" lets anyone who knows your email address lock you out. If the window is 15 minutes, an attacker needs 5 requests every quarter of an hour, 480 a day, to keep you out for good.

Ways to limit guessing without handing over that weapon:

- Slow down, rather than lock: a growing delay per account.
- Count **known** and **unknown** browsers separately. A signed cookie set at a successful login marks a known one. Guessing from unknown ones then cannot shut out the owner on their own laptop.
- Ask for more proof (a second factor or an emailed link) in place of refusing.
- Never let password reset be blocked by the same counter.

The NIST limit of [100 consecutive failures](https://sanoy24.github.io/system-design-academy-site/auth/index.md#what-to-ask-of-users) disables only the authenticator concerned, and the account needs another way in.

## Make the attack not worth it

An attack is a trade. It continues while what the attacker earns exceeds what it costs. You rarely need to stop every request. Raise **their** cost, lower their gain, and keep **your** cost per refusal small.

Lower the gain: with [MFA or passkeys](https://sanoy24.github.io/system-design-academy-site/auth/index.md#more-than-one-factor) a correct password is not enough, which OWASP calls [by far the best defense](https://cheatsheetseries.owasp.org/cheatsheets/Credential_Stuffing_Prevention_Cheat_Sheet.html) against most password attacks. Refuse passwords already known from breaches. The Pwned Passwords service lets you check by sending [only the first 5 characters of the password's hash](https://haveibeenpwned.com/API/v3), so the password is not disclosed.

Watch your own cost. A login request is tiny to send, and each one can make your server run a [deliberately slow password hash](https://sanoy24.github.io/system-design-academy-site/auth/index.md#store-a-slow-salted-hash). Run the cheap checks (limits, known-bad signals) **before** the expensive work, and cap how many hashes run at once.

### Signals, scores and step-up

A **signal** is a fact that makes abuse more or less likely: a known browser, a data-centre network, many accounts tried from one source, typing that takes no time, a password that is on a breach list. A **risk score** combines them, and the score picks a response:

```mermaid
flowchart TB
  R[Request] --> S[Score the signals]
  S --> L[Low: let through]
  S --> M[Medium: step up]
  S --> H[High: refuse]
```

1. Collect cheap signals before doing expensive work.
2. Score them by rules or a model.
3. Low risk passes with no friction, which is most people.
4. Medium risk gets a **step-up challenge**: an extra proof, such as a code, a passkey or a browser check.
5. High risk is refused or delayed.

Signals collected in the browser can be forged, and OWASP warns that [fingerprinting and JavaScript challenges may be spoofed](https://cheatsheetseries.owasp.org/cheatsheets/Credential_Stuffing_Prevention_Cheat_Sheet.html). Treat them as evidence, not identity. Avoid telling the attacker which signal gave them away, and consider the privacy rules for what you collect.

| Challenge | Limits |
|---|---|
| **CAPTCHA** (a puzzle for humans) | Excludes people; often no longer effective |
| Invisible browser check | Depends on signals that can be faked; fails some honest browsers |
| Emailed or app code | Needs that channel; adds a delay |
| **Proof of work** | A botnet has free processors; slow phones suffer |

The W3C's note on the subject says interactive CAPTCHAs [inherently exclude many people with disabilities](https://www.w3.org/TR/turingtest/), and that many popular kinds are no longer particularly effective or secure. If you challenge, offer a route that does not depend on sight, hearing or speed. **Proof of work** makes the client compute before it is served: cheap for one visitor, costly at volume. Tor uses it for onion services as a [priority queue that is off until the service is stressed](https://blog.torproject.org/introducing-proof-of-work-defense-for-onion-services/).

### How many honest users will you stop?

Suppose, as an example, 1,000,000 logins a day, of which 1,000 are abuse. A detector catches 99% of abuse and wrongly flags 1% of honest logins.

- Abuse caught: 99% of 1,000 = 990.
- Honest logins flagged: 1% of 999,000 = 9,990.
- Of everything flagged, only 990 / 10,980 = **9%** is abuse.

"99% accurate" means nine honest people stopped for each attacker. This is the **base rate** effect: when the thing you look for is rare, false alarms outnumber true ones. So the response to a weak signal must be mild (step up, not ban), and you must measure how many challenged users give up. During an attack the base rate moves. With 500,000 abusive logins on top of 999,000 honest ones, the same detector flags 495,000 + 9,990, of which 98% is abuse. A stricter setting that was wrong yesterday can be right tonight.

### The other kinds, one by one

Logins get the most attention, but each row of the first table needs its own answer.

- **Fake accounts.** Make an account worth little until it has earned trust: verify the email or phone, give new accounts small quotas, and delay benefits such as sending messages or claiming a bonus. Then look for groups: many sign-ups that share a device, a payment card, a name pattern or a minute. Remove the group, not one member.
- **Free tier abuse.** The free allowance is the prize, so limit what it can do (no outbound mail, small machines, low quotas), require a payment method for the parts that cost you most, and watch for use that only an abuser needs, such as processors busy day and night.
- **Coupons and gift cards.** Make guessing hopeless with long random codes, make each usable once, and check and spend it in one [atomic step](https://sanoy24.github.io/system-design-academy-site/transactions/index.md), or two requests at once can both use it.
- **Scraping.** Anything a visitor can read, a patient program can read. Decide which data is worth protecting. Limit pages per account and per source, give real partners an API with a key, and return less to strangers. Blocking every robot also blocks search engines you want.
- **Enumeration.** Answer the same way whether the account or record exists, [including in timing](https://sanoy24.github.io/system-design-academy-site/auth/index.md#do-not-reveal-who-has-an-account), use identifiers that cannot be counted through, and check ownership on every object.

These share a pattern: limit **the valuable action** (a bonus claimed, a message sent, a record viewed), not only the HTTP requests, and count it against every key you have.

## Denial of service

Every system has something finite. A DDoS attack finds the one that is easiest to exhaust.

| Layer | What runs out | Examples |
|---|---|---|
| **Volumetric** | Bandwidth of your links | UDP floods, reflection |
| **Protocol** | Connection tables, packet processing | SYN floods |
| **Application** | CPU, threads, database, money | HTTP floods, slow requests, costly queries |

The first two hit [network and transport layers](https://sanoy24.github.io/system-design-academy-site/network-basics/index.md) and are recognisable by their shape. The third uses requests that look real.

### Reflection and amplification

In a **reflection** attack the attacker sends requests to other people's servers with **your** address forged as the source. The replies go to you. It works over UDP, which needs no handshake. **Amplification** is when the reply is much bigger than the request.

AWS gives an amplification factor for DNS of [28 to 54](https://docs.aws.amazon.com/whitepapers/latest/aws-best-practices-ddos-resiliency/udp-reflection-attacks.html): a 64 byte request can produce over 3,400 bytes at the victim. Cloudflare reported [a 15 byte request to an exposed memcached server returning 750 kB](https://blog.cloudflare.com/memcrashed-major-amplification-attacks-from-port-11211/), a factor of 51,200. At a factor of 50, an attacker who can send 2 Gbps makes 100 Gbps arrive.

The root fix lies with networks that refuse to send packets with forged source addresses, known as ingress filtering ([BCP 38](https://www.rfc-editor.org/rfc/rfc2827.txt)). Your part is not to be a reflector: do not expose UDP services such as memcached or an open DNS resolver.

Sizes keep growing. Cloudflare's report for late 2025 described a [record 31.4 Tbps attack](https://blog.cloudflare.com/ddos-threat-report-2025-q4/). Most are far smaller: in [its report for July to September 2026](https://blog.cloudflare.com/ddos-threat-report-2026-q3/), 98% of network-layer attacks stayed under 1 Gbps, which is still more than many single servers can take, and 96% ended in under 10 minutes.

### SYN floods and SYN cookies

In the [TCP handshake](https://sanoy24.github.io/system-design-academy-site/tcp-udp/index.md) the server, on receiving a SYN, normally remembers a half-open connection while it waits for the final ACK. A **SYN flood** sends many SYNs, often from forged addresses, and never answers. The queue fills and real clients are refused.

A **SYN cookie** removes the memory. The server computes its starting sequence number from the connection details and a secret. A real client returns that number plus one in its ACK, and the server can check it and only then create the connection. A forged source never sees the reply, so it cannot answer. The [program below](https://sanoy24.github.io/system-design-academy-site/abuse-ddos/index.md#syn-cookies) shows the idea.

It has costs. The number has only 32 bits, so information from the SYN, such as [some TCP options, can be lost](https://www.rfc-editor.org/rfc/rfc4987.txt). Linux enables cookies by default only for [when the SYN queue overflows](https://docs.kernel.org/networking/ip-sysctl.html), and its documentation warns that they are a fallback, not a way to serve heavy legitimate load. They save memory, not bandwidth: a flood that fills your link is untouched.

### Application-layer attacks

**HTTP floods** send ordinary-looking requests. Aimed at cached pages they are cheap to absorb. So attackers look for what is expensive: a search, a report, a login, a large export. With an example of a search that holds a database connection for 2 seconds, only 10 requests a second keep 10 × 2 = [20 connections](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md) busy. A limit counted in requests misses this; count **cost**, and cap how many expensive operations run at once.

**Cache busting** adds a changing query string so that [each request misses the CDN](https://docs.aws.amazon.com/whitepapers/latest/aws-best-practices-ddos-resiliency/application-layer-attacks.html) and reaches your origin. Ignore parameters you do not use when building the [cache key](https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/index.md).

**HTTP/2 Rapid Reset** (CVE-2023-44487) used a protocol feature. A client may open many streams on one connection and cancel any of them. The attack opened a request and cancelled it at once, over and over. Cancelled streams stop counting against the limit of concurrent streams, but the server had already started work. Cloudflare saw a peak of [201 million requests per second from about 20,000 machines](https://blog.cloudflare.com/technical-breakdown-http2-rapid-reset-ddos-attack/), and noted that the concurrency limit alone could not stop it. Cloudflare expected web server vendors to ship patches. A server can, for example, count resets on each connection and close one that does it too much. The lesson: limit the **rate of work a client causes**, not only what is open at one moment, and patch the software that speaks to the internet.

**Slow requests** (the best-known tool is Slowloris) do the reverse of a flood. Many connections each send a request a few bytes at a time and hold a slot for a long time. A server with a [thread per connection](https://sanoy24.github.io/system-design-academy-site/inside-a-server/index.md) runs out first. Timeouts must be chosen with care. In nginx the header timeout covers the whole header, but the body timeout applies [only between two successive reads](https://nginx.org/en/docs/http/ngx_http_core_module.html), so a trickle can keep it alive. Apache's `mod_reqtimeout` can require a [minimum data rate](https://httpd.apache.org/docs/2.4/mod/mod_reqtimeout.html). Also cap connections per client and the body size.

## Defences

No single device covers the three layers. They are arranged so that each cheap filter protects the dearer thing behind it.

```mermaid
flowchart TB
  A[Traffic] --> E["Edge network: absorbs volume"]
  E --> W["Edge rules: filter and limit"]
  W --> C["Cache: answers what it can"]
  C --> O["Origin: admission control, app limits"]
```

1. **Spread and absorb.** With [anycast](https://sanoy24.github.io/system-design-academy-site/dns/index.md), one address is announced from many places, so a botnet's traffic is split among them. A **scrubbing** service takes your traffic, discards attack packets and forwards the rest. Both need far more capacity than you are likely to own, which is why this is bought from a provider.
2. **Filter at the edge.** Drop protocols and ports you do not serve. Apply rules and limits there. A **web application firewall** (WAF) matches requests against rules. It helps against known patterns. It cannot tell that a valid login is someone else's password.
3. **Cache.** A response served from the [edge](https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/index.md) costs your origin nothing. Have a cacheable version of popular pages, even a slightly stale one.
4. **Protect the origin.** What gets through meets [load shedding with priorities](https://sanoy24.github.io/system-design-academy-site/async-overload/index.md#the-least-important-first), so that checkout outlives recommendations, and [degradation](https://sanoy24.github.io/system-design-academy-site/containing-failure/index.md#graceful-degradation).

### Hide the origin

All of this is bypassed if the attacker can reach your servers directly. Old DNS records, mail headers and certificates can reveal the address. Cloudflare advises proxying DNS records, reviewing the others and [changing the origin addresses after onboarding](https://developers.cloudflare.com/fundamentals/security/protect-your-origin-server/), because history is kept. Hiding is not enough on its own: make the origin **refuse** traffic that does not come through the edge, by firewall rules, a private tunnel or [mutual TLS](https://sanoy24.github.io/system-design-academy-site/tls/index.md). An address list shared by all the provider's customers admits traffic sent through another customer's account, so check something that identifies **your** configuration.

### Always on, or on demand

**On demand** means traffic is diverted to the protection only when an attack is seen. It costs less and adds no delay in normal times, but detection plus switching takes minutes, and many attacks are shorter than that. Cloudflare's report argues that for the shortest ones there is [no practical window for human intervention](https://blog.cloudflare.com/ddos-threat-report-2026-h1/). **Always on** filters everything all the time: automatic, at the price of cost and a permanent dependency on the provider.

### Blackholing

Under a huge flood, a network operator can ask upstream networks to drop all traffic to the attacked address, called a **remotely triggered black hole** (RFC 7999 defines a [signal for it](https://www.rfc-editor.org/rfc/rfc7999.txt)). It protects the rest of the network. For that address it **completes the attack**: the standard technique drops attack and [legitimate traffic alike](https://www.rfc-editor.org/rfc/rfc5635.txt), taking the target offline. It is a last resort for protecting neighbours.

### Have the plan before the attack

Write down and rehearse: who decides, the provider's contacts, the steps to switch protection on, which features to turn off and in what order, what the status page says, and how to get in if your own login is under attack. Set up and test the protection in advance, since onboarding in the middle of a flood is slow. [SLOs and incidents](https://sanoy24.github.io/system-design-academy-site/slos-incidents/index.md) covers running the response.

### When autoscaling pays the attacker's bill

[Autoscaling](https://sanoy24.github.io/system-design-academy-site/stateless-scaling/index.md) sees an HTTP flood as demand and adds machines. The site stays up and the invoice grows, along with bandwidth, per-request and per-message charges. This is sometimes called **economic denial of sustainability**. Set a maximum fleet size, budgets and alarms on spend and on unit costs, and filter before the parts that bill per use. Some providers offer credit: AWS Shield Advanced customers can [request it for certain charges, including instances added by autoscaling during an attack](https://docs.aws.amazon.com/waf/latest/developerguide/ddos-request-service-credit.html), under conditions, and only as credit for Shield Advanced.

## Attack or popularity?

A sudden rise may be a news mention or a sale. Refusing those visitors does the attacker's work.

| Look at | Popular event | More like an attack |
|---|---|---|
| What is requested | The new or promoted pages | One costly URL, random queries |
| Sessions | Load assets, move around, some buy | One request, repeated |
| Sources | Your usual networks and countries | Unusual networks, data centres |
| Success | Normal ratios | Failed logins or errors surge |

No row is proof. Botnets use home connections and can imitate browsing. Ask marketing what is running, keep a baseline of normal ratios in your [metrics](https://sanoy24.github.io/system-design-academy-site/observability/index.md), and prefer responses that are harmless if you are wrong: cache harder, queue, challenge, before blocking.

## Build it

Two programs. Both simulate traffic in memory and send nothing over a network.

### Comparing login limits

Save this as `login_guard.py`. In each ten-minute run, 400 real people log in: 300 from home and 100 from one office address. One in eight mistypes once. Against them run 1,000 hostile guesses in one of four styles. The `layered` defence has a loose address limit, a separate account counter for known browsers, and, once the site has seen 100 failures, a step-up for unknown browsers that bots here cannot pass.

```python
# Ten minutes at a login endpoint. Every run is the same.
from collections import Counter

WINDOW = 600


def legitimate():
    """300 people at home and 100 behind one office address."""
    for n in range(400):
        ip = "office" if n >= 300 else f"home-{n}"
        t = (n * 7919) % WINDOW
        known = n % 5 != 0                  # a browser seen before
        if n % 8 == 0:                      # mistypes once first
            yield (t, ip, f"user{n}", False, known, "real")
        yield (t + 1, ip, f"user{n}", True, known, "real")


def attack(kind):
    """1,000 guesses, spread over the window."""
    for n in range(1000):
        t = n * WINDOW / 1000
        if kind == "stuffing, 1 address":
            yield (t, "bad", f"leak{n}", n % 100 == 50, False, "bad")
        if kind == "stuffing, 500 addresses":
            yield (t, f"bot{n % 500}", f"leak{n}", n % 100 == 50,
                   False, "bad")
        if kind == "spraying, 200 addresses":
            yield (t, f"bot{n % 200}", f"acct{n}", n % 200 == 60,
                   False, "bad")
        if kind == "guessing one account":
            yield (t, f"bot{n}", "user7", n == 900, False, "bad")


def run(kind, ip_limit=None, account_limit=None, layered=False):
    fails = Counter()
    got_in, taken, challenged = set(), 0, set()
    for t, ip, user, right, known, who in sorted(
            list(legitimate()) + list(attack(kind))):
        # Layered: known browsers have their own account counter.
        account = (user, known) if layered else user
        if ip_limit and fails["ip", ip] >= ip_limit:
            continue
        if account_limit and (
                fails["account", account] >= account_limit):
            continue
        if layered and not known and fails["site"] >= 100:
            if who == "bad":
                continue                    # cannot pass the step-up
            challenged.add(user)
        if not right:
            fails["ip", ip] += 1
            fails["account", account] += 1
            fails["site"] += 1
        elif who == "real":
            got_in.add(user)
        else:
            taken += 1
    return taken, 400 - len(got_in), len(challenged)


DEFENCES = {
    "no limit": {},
    "per address (10)": {"ip_limit": 10},
    "per account (5)": {"account_limit": 5},
    "both": {"ip_limit": 10, "account_limit": 5},
    "layered": {"ip_limit": 100, "account_limit": 5, "layered": True},
}
for kind in ["stuffing, 1 address", "stuffing, 500 addresses",
             "spraying, 200 addresses", "guessing one account"]:
    print(f"{kind}\n  {'defence':18}{'taken':>6}{'locked out':>12}"
          f"{'challenged':>12}")
    for name, settings in DEFENCES.items():
        taken, blocked, asked = run(kind, **settings)
        print(f"  {name:18}{taken:6}{blocked:12}{asked:12}")
```

```text
stuffing, 1 address
  defence            taken  locked out  challenged
  no limit              10           0           0
  per address (10)       0          19           0
  per account (5)       10           0           0
  both                   0          19           0
  layered                1           0          79
stuffing, 500 addresses
  defence            taken  locked out  challenged
  no limit              10           0           0
  per address (10)      10          19           0
  per account (5)       10           0           0
  both                  10          19           0
  layered                1           0          79
spraying, 200 addresses
  defence            taken  locked out  challenged
  no limit               5           0           0
  per address (10)       5          19           0
  per account (5)        5           0           0
  both                   5          19           0
  layered                1           0          79
guessing one account
  defence            taken  locked out  challenged
  no limit               1           0           0
  per address (10)       1          19           0
  per account (5)        0           1           0
  both                   0          20           0
  layered                0           0           0
```

`taken` counts accounts the attacker entered, `locked out` the real users who never got in, and `challenged` those asked for extra proof.

- **Per address** stops the single noisy source and nothing else. In every run it locked out 19 office workers, whose typing mistakes shared one counter.
- **Per account** stops guessing at one account and nothing else, and there it locked out the victim.
- **Both** adds the harms together.
- **Layered** did best, and was not perfect. In the two stuffing runs and the spraying run one account fell before the site-wide alarm triggered. It also challenged 79 honest people in those runs.

This is a model with invented traffic, so its numbers prove nothing about your site. Its bots cannot pass the step-up and do not forge a known browser. Real ones may do either.

### SYN cookies

Save this as `syn_cookie.py`. It shows the idea, not the Linux format.

```python
# The idea of a SYN cookie, not the real Linux encoding.
import hashlib
import hmac

SECRET = b"known only to the server"


def cookie(client, port, client_seq, minute):
    """The server's starting number, computed instead of stored."""
    text = f"{client}|{port}|{client_seq}|{minute}".encode()
    mac = hmac.new(SECRET, text, hashlib.sha256).digest()
    return int.from_bytes(mac[:4], "big")


def on_ack(client, port, client_seq, ack, minute):
    for m in (minute, minute - 1):          # allow one minute of age
        if ack == (cookie(client, port, client_seq, m) + 1) % 2**32:
            return "connection opened"
    return "ignored"


BACKLOG = 1024                              # room for half-open ones
remembered = {}


def ordinary_syn(client, port, client_seq):
    """A server that must store each half-open connection."""
    if len(remembered) >= BACKLOG:
        return "refused, queue full"
    remembered[client, port] = client_seq
    return "stored, waiting for the ACK"


for n in range(100_000):                    # spoofed SYNs, no ACK
    ordinary_syn(f"10.0.{n % 250}.{n % 199}", 40000, n)
print("ordinary server, entries held:", len(remembered))
print("  real client:   ", ordinary_syn("203.0.113.5", 51000, 1234))

print("with SYN cookies, nothing is stored")
real = ("203.0.113.5", 51000, 1234)
reply = cookie(*real, minute=7)
right = (reply + 1) % 2**32
print("  real client:   ", on_ack(*real, right, 7))
print("  guessed ACK:   ", on_ack(*real, 42, 7))
print("  5 minutes late:", on_ack(*real, right, 12))
```

```text
ordinary server, entries held: 1024
  real client:    refused, queue full
with SYN cookies, nothing is stored
  real client:    connection opened
  guessed ACK:    ignored
  5 minutes late: ignored
```

The ordinary server filled its 1,024 places after about 1% of the flood, and then refused a real client. (A real one also frees old entries after a timeout, which a steady flood fills again.) With cookies there is no queue to fill: `on_ack` works out the expected number again from the packet and the secret. A guess failed, and so did a correct answer that came too late.

## Worked example

The shop from the opening, and its search page, under attack.

**The login.** The team adds, in this order: MFA offered and required when the browser is new; a breached-password check at login, forcing a reset; an account counter split by known and unknown browser; a per-address limit set loosely (100 failures in 10 minutes); and an alarm on the site-wide failure rate. Normal is, say, 20 failures a minute. The alarm at 100 a minute turns on step-up for unknown browsers. Accounts that were entered are found in the [audit log](https://sanoy24.github.io/system-design-academy-site/security-basics/index.md#supply-chain-audit-logs-and-private-data), signed out, reset and told.

**The coupons.** Codes get 12 random characters from 32 symbols, about 10^18 possibilities. With a million valid codes, one guess succeeds about once in a million million. That is a better control than any limiter. A limit of attempts per account and per order stays, to catch scripts.

**The flood.** A week later, 30,000 requests a second hit `/search?q=` with random words. Normal is 300. Capacity is 1,000.

1. The edge challenges search requests from unknown browsers. Home, product and checkout stay open.
2. Search results are cached for 60 seconds by the normalised query. Random words still miss, so this is not enough alone.
3. At the origin, at most 50 searches run at once; the rest get a quick `503` with `Retry-After`.
4. Autoscaling stops at its maximum of 20 machines.

Search is degraded, and checkout works. Some real visitors see the challenge. The team removes the rules when the traffic ends, because a forgotten emergency rule becomes next month's mystery.

## Trade-offs

| Measure | Gains | Pays with |
|---|---|---|
| Strict limits | Fewer guesses | Honest users behind shared addresses |
| MFA | Stolen passwords stop working | Sign-up and recovery friction |
| CAPTCHA or checks | Raises cost of automation | Accessibility, abandoned sessions |
| Always-on provider | Fast, automatic | Fee, dependency, it sees your traffic |
| Generous autoscaling | Rides out peaks | You pay for attack traffic |

A small internal tool behind a VPN needs none of the DDoS machinery. A small public site is usually well served by a CDN with protection switched on, sensible limits and MFA. Buy more when the threat model says an outage or a taken account is worth more than the price.

## In real systems

- **GitHub** was hit on 28 February 2018 by a memcached reflection attack that [peaked at 1.35 Tbps and 126.9 million packets per second](https://github.blog/news-insights/company-news/ddos-incident-report/). Monitoring raised an alert, and the team moved traffic to Akamai's larger edge network.
- **Cloudflare** built its mitigation to [act without human intervention](https://blog.cloudflare.com/ddos-threat-report-2026-q3/), and offers [Turnstile](https://developers.cloudflare.com/turnstile/), a check that works without showing a CAPTCHA.
- **AWS** advises serving from its edge services, such as CloudFront and Route 53, to get [protection against infrastructure layer attacks](https://docs.aws.amazon.com/whitepapers/latest/aws-best-practices-ddos-resiliency/mitigation-techniques.html).
- **Tor** added [proof of work](https://blog.torproject.org/introducing-proof-of-work-defense-for-onion-services/) that gives priority to clients that do more work, only under stress.
- **Twilio** offers fraud blocking for verification messages and advises [switching off countries you do not send to](https://www.twilio.com/docs/glossary/what-is-sms-pumping-fraud).

## Common mistakes

**One limit, on one key.** The attacker picks the direction you did not count.

**Locking accounts after a few failures.** You have given strangers a button that locks out your customers.

**Trusting `X-Forwarded-For` from the client.** It can say anything. Take the address from [the last proxy you control](https://sanoy24.github.io/system-design-academy-site/proxies-load-balancers/index.md).

**"We have a WAF."** It does not absorb a flood larger than your link, and does not know a stolen password from a real one.

**Protection in front, origin still open.** The attacker goes round.

**Unlimited endpoints that cost money.** Text messages, email, AI calls and exports spend it.

**Blocking without watching the blocked.** You learn about false positives from angry customers, or never.

## Exercises

### 1. Name it

Which kind of abuse, and which first control? (a) One IP tries `Summer2026!` on 40,000 accounts. (b) Sign-up sends 9,000 texts an hour to one country with no users. (c) A script reads every product page hourly.

<details><summary>Solution</summary>

(a) Password spraying: a site-wide failure alarm and a per-source limit on **distinct accounts**, plus MFA. (b) SMS pumping: disable that country, cap sends per range and in total. (c) Scraping: decide whether it harms; serve from cache, limit per source, offer an API, challenge only if needed.

</details>

### 2. Break the layered defence

In `login_guard.py`, the attacker buys cookies that make bots look like known browsers. In the loop over `attack(kind)`, that means `known` is true. Predict `taken` for the distributed stuffing run under `layered`, then try it by changing the `False` in that attack's tuple.

<details><summary>Solution</summary>

`taken` becomes 10. The step-up applies only to unknown browsers, each bot address makes 2 attempts and each account 1, so nothing stops them. The bots' failures still trigger the alarm, so 79 honest people are challenged, for no benefit. So the "known" mark must be bound to **that account** (a cookie set after a successful login to it), not to the browser in general. The program's per-user `known` flag skips that detail.

</details>

### 3. Base rate

A bot detector flags 0.5% of honest requests and catches 90% of bot requests. Of 10 million requests, 1% are bots. What share of flagged requests are honest?

<details><summary>Solution</summary>

Bots: 100,000, caught 90,000. Honest: 9,900,000, flagged 49,500. Flagged in total 139,500, of which 49,500 / 139,500 = **35%** are honest. Blocking outright would refuse almost 50,000 real requests a day, so use a challenge.

</details>

### 4. Which layer?

For each, name the layer and one defence: (a) 80 Gbps of DNS replies you never asked for; (b) 500,000 SYNs a second from random addresses; (c) 3,000 connections each sending one header line every 30 seconds.

<details><summary>Solution</summary>

(a) Volumetric: upstream capacity, anycast or scrubbing; a server cannot help once the link is full. (b) Protocol: SYN cookies, or a proxy or edge that completes handshakes for you. (c) Application: a header timeout or minimum rate, connection caps per source, an event-driven proxy in front.

</details>

### 5. Design challenge

A ticket seller releases 50,000 seats at noon. Scalpers use bots, and half a million people arrive at once. Design the defence.

<details><summary>Solution</summary>

Cache the event page at the edge. Require accounts created before the sale, with a verified phone or a payment method, which makes mass accounts costly. A **waiting room** at the edge admits people at the rate the booking system can serve, in random order among those present at noon, so speed gives bots no advantage. Limit seats per account, card and device. Score signals and step up, never silently ban. Review orders afterwards and cancel linked groups. Reserve capacity in advance instead of relying on autoscaling. State the costs: friction, some bots still win, and honest people sharing a card or address may be caught, so give them a way to appeal.

</details>

## Check your understanding

```quiz
? Failed logins rise from 20 to 900 a minute. Each address and each account appears once. Which signal still shows the attack?
% Scenario
- The failure counters kept for each client address :: Each holds one failure.
- The failure counters kept for each account name :: Each holds one failure too.
+ The site-wide failure count :: Yes. Spreading requests out cannot hide the total.
- The WAF's injection rules :: The requests contain no attack pattern.
@ limit keys

? A service limits sign-ups to 5 per IPv6 address. Why does this fail?
% Debugging
- IPv6 client addresses cannot be read by a server behind a CDN :: Edges can pass the client address on.
+ One subscriber has very many addresses :: Yes. Count by prefix, such as /64 and a looser shorter one.
- IPv6 users all share one address :: That is closer to the problem of IPv4 behind carrier NAT.
- The limit should be in bytes :: Sign-ups are counted per action.
@ IPv6

? Accounts lock for 15 minutes after 5 wrong passwords. What new attack does this create?
% Scenario
+ Anyone can lock a chosen user out :: Yes. A few requests per window are enough.
- Attackers can now test many more passwords against that account :: Guessing one account is indeed slower.
- Password spraying becomes possible :: Spraying was possible already and avoids the lock.
- The lock exposes password hashes :: A lock reveals nothing about stored data.
@ lockout

? A detector is 99% right both ways and only 1 request in 1,000 is abusive. What follows for the response?
% Design
- Ban flagged users, since it is 99% accurate :: About nine in ten flagged users are honest.
+ Challenge, do not ban :: Yes. Most flags are false alarms.
- Turn the detector off :: It still narrows a million requests to a small suspicious set.
- Lower the threshold to catch the last 1% :: That raises false alarms further.
@ base rate

? What do SYN cookies protect?
% Design
- The bandwidth of the network link that leads to your server :: The flood still arrives.
+ The memory for half-open connections :: Yes. No state is kept until a valid ACK returns.
- The application from HTTP floods :: Those complete the handshake normally.
- The server from forged DNS replies :: That is reflection, handled upstream.
@ SYN flood

? Your site is behind a DDoS protection service, yet an attack is hitting the servers directly. What was missed?
% Scenario
- A much larger maximum size for the autoscaling group behind it :: That pays for the attack.
+ The origin accepts direct traffic :: Yes. Restrict it and change the known address.
- A CAPTCHA on every page :: Direct traffic never meets the edge's challenge.
- A longer DNS time to live :: The attacker is using the address, not your DNS.
@ origin protection

? An operator blackholes the attacked address. What is the effect?
% Design
- Only the packets that belong to the attack are dropped :: Dropping by destination cannot tell them apart.
+ That address is unreachable for everyone :: Yes. It saves other systems at the target's expense.
- Traffic is cleaned and forwarded :: That is scrubbing.
- The attacker's address is blocked :: This method filters by destination.
@ blackholing

? A flood of search requests arrives and autoscaling keeps the site healthy. Why is that not a success?
= The attacker's requests are being served and billed. Cost rises with the attack and can continue without limit, so set a maximum, alarm on spend, and filter or challenge the traffic before it reaches billed resources.
@ economic denial of sustainability

? A shop gives new accounts a discount code. Scripts create thousands of accounts. What helps most?
% Design
- A stricter limit on requests per address for the whole site :: The scripts use many addresses, and shoppers share some.
+ Delay and tie the reward to something costly :: Yes. A verified payment method or a first real order removes the profit.
- A longer minimum password length on the sign-up form :: A script can produce a password of any length.
- Hiding the sign-up page from search engines :: The attacker already knows the address.
@ fake accounts

? Why does slowing password guessing need more than a counter per account?
= Attackers spread tries across accounts (spraying, stuffing), so each counter stays low, and a strict counter lets them lock owners out. It needs several keys, a site-wide view, breached-password checks, MFA or step-up, and separate treatment of known browsers.
@ guessing
```

## Summary

- **Abuse** uses real features with bad intent; **DDoS** exhausts something finite.
- Every **limit key** can be evaded and can hurt the innocent. Combine several, watch site-wide totals, and do not let **lockout** become a weapon.
- Change the economics: **MFA** lowers the gain, step-ups raise the cost, cheap checks come before expensive work.
- The **base rate** means most flags can be false, so respond gently.
- Attacks are **volumetric**, **protocol** or **application** layer. Absorb the first with someone else's capacity, handle the second with techniques like **SYN cookies**, and meet the third with cost limits, caching and shedding.
- Protect the origin, decide **always on or on demand**, cap autoscaling, and rehearse the plan.

This closes the chapters on running a system that stays up and stays safe. The next part goes inside agreement between machines, starting with [Raft in depth and Paxos](https://sanoy24.github.io/system-design-academy-site/raft-paxos/index.md).

## Mastery checklist

```checklist
I can tell credential stuffing from password spraying and say which limit each one avoids.
I can choose limit keys, including for IPv6, and say whom each may wrongly block.
I can limit guessing without letting strangers lock users out.
I can calculate the share of flagged requests that are honest.
I can name the resource each kind of DDoS attack exhausts and a matching defence.
I can explain SYN cookies and their costs, and why HTTP/2 Rapid Reset beat a concurrency limit.
I can protect an origin, plan for an attack and limit what it can cost.
```
