# Design: Notification Service

> A complete notification service design: lanes for login codes, campaigns of five million, slow providers, duplicates, push tokens, quiet hours and costs.

Source: https://sanoy24.github.io/system-design-academy-site/design-notifications/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> After a crash you may not know whether a message went out. Send a login code again, and never an advertisement.

On a Friday evening the marketing team of a shop starts a campaign: five million people shall hear about a sale. In the same minute, Sam wants to sign in and asks for a login code. The code goes into the same line as the offers, behind all five million of them. It arrives eight minutes later. Sam has long given up.

Nothing was broken. Every message was sent, and no server was overloaded. The system did exactly what it was built to do, in the wrong order.

Now add what the outside world contributes. The email company answers forty times slower than usual, for an hour. The SMS company takes a message, and its answer gets lost, so nobody knows whether the message went out. A phone was sold last week, and its new owner reads the old owner's news. And somebody who turned offers off yesterday gets one today.

A notification service has almost no logic of its own. It accepts wishes from other teams, keeps them safely, and hands them to companies that it does not control. All the difficulty is in the waiting, the order, and the cases where nobody knows what happened.

## What you will learn

By the end of this chapter you should be able to:

- Turn "send the user a message" into requirements, and say how much each kind of message may wait.
- Explain how push messages, email and SMS travel, and what "accepted" does and does not mean.
- Keep a campaign of five million from delaying a login code, and prove it with numbers.
- Find every crash that makes a user get a message twice or never, and say which can be prevented.
- Decide by measurement whether a database can be the queue.
- Contain a slow company, so that its bad hour stays its own problem.
- Respect the person at the other end: choices, unsubscribing, quiet hours, limits, dead addresses.
- Work out what it costs, and which line of the bill changes the design.

You need [the outbox and sagas](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md), [containing failure](https://sanoy24.github.io/system-design-academy-site/containing-failure/index.md) and [the rate limiter service](https://sanoy24.github.io/system-design-academy-site/design-rate-limiter/index.md). When an older idea returns, this chapter says in a sentence what it is.

## Start with a post room

A large company has a post room. Every department brings letters to one counter. The clerk stamps a receipt, and from then on the letter is the post room's duty. The department goes back to work.

Behind the counter are three trays: urgent, normal, and advertising. At the back door wait the couriers of three delivery companies. The post room does not deliver anything itself. It chooses a tray, hands letters to a courier, and writes in a book what was handed over.

Two rules make it work. The receipt is stamped only when the letter is in the book. And one clerk always stays at the urgent tray, however high the advertising is piled.

The comparison breaks where it gets interesting. A courier who takes a letter nods, and you see it. A program that calls an outside company sometimes sees nothing at all, and then nobody can say whether the letter left the building.

## Your turn first

Take 30 to 45 minutes with the problem before you read on. Decide, write down your reasons, and then compare.

*Try this design yourself first: https://sanoy24.github.io/system-design-academy-site/design/#notifications*

## Understand the problem

The request is: "Other teams ask your service to tell a user something: by push message, email or SMS. Outside companies do the last step of the delivery." The brief adds four facts: 20 million notifications a day, campaigns of 5 million in ten minutes, a login code that is useless after a minute, and users who can turn off each kind of message.

Some words first. A **notification** is what a team asks for: "tell Sam that the parcel has left". A **delivery** is one notification on one **channel**: push, email or SMS. One notification can become two deliveries. A **provider** is the outside company that does the last step on a channel.

| Question | Answer we assume | What it changes |
|---|---|---|
| May a message be sent twice? | A login code yes, an offer no | What to do when nobody knows |
| May a message be lost? | Never after we said "accepted" | The answer waits for the disk |
| Who decides on which channel? | Our service, from the kind | Teams send data, not addresses |
| Can everything be turned off? | All but login codes | A check just before sending |
| How exact is "in ten minutes"? | A goal, not a promise | Offers may wait when others need the way |
| Who writes the text? | Each team, as a stored template | Text can change without a release |

**Functional requirements**: accept a notification, send it on the right channels, start and stop a campaign, let users choose, show a team what became of its message.

**Non-functional requirements**:

- **A login code is with the SMS company within 5 seconds, 99.9% of the time**, also during a campaign.
- **What we accepted is not lost**, and if it was not sent, the reason is on record.
- **Accepting works 99.95% of the time.** The teams can repeat a request, so this need not be higher.
- **A provider that is slow or away harms only its own channel.**
- **Nobody gets an offer that they turned off** before it left our servers.

Notice what is missing: a promise that a message arrives. No service like this can make it. The phone may be off for a week.

Three **kinds** of message stand for all the others. Everything that differs between them is data, a row in a table of rules, and not code:

| Kind | Channels, lane | End time | If nobody knows whether it was sent |
|---|---|---|---|
| `login_code` | SMS, urgent | 60 seconds | Send again |
| `order_shipped` | Push and email, normal | 24 hours | Send again |
| `offer` | Push, or email without a phone, bulk | 24 hours, or earlier if the campaign says so (here 4 hours) | Do not send again |

The **end time** is the moment after which a message is worth nothing. It is the most useful field of the whole design. Without it a repaired system spends its first hour sending things that nobody wants any more, before the things that people wait for.

Out of scope: writing the texts, choosing whom to send offers to, chat between users, and messages inside an open app, which [Extend the design](https://sanoy24.github.io/system-design-academy-site/design-notifications/index.md#extend-the-design) adds.

## Estimate the size

The brief gives totals. The mix is our assumption: 10 million offers a day in two campaigns, 9.7 million order messages, and 300,000 login codes. A campaign reaches 60% of its people by push and the others by email. Save this as `capacity.py`. The bytes for each row are measured later, on [the real tables](https://sanoy24.github.io/system-design-academy-site/design-notifications/index.md#measure-the-tables).

```python
DAY = 86_400
PEAK = 3                           # assumed: peak over average
CODES, ORDERS, OFFERS = 0.3e6, 9.7e6, 10e6      # a day, assumed mix
CAMPAIGN, MINUTES = 5e6, 10        # from the brief
PUSH_SHARE = 0.6                   # of a campaign, the rest is email

average = (CODES + ORDERS + OFFERS) / DAY
print(f"notifications: {average:,.0f}/s average")
asked = (CODES + ORDERS) / DAY * PEAK
print(f"requests to accept at the peak: {asked:,.0f}/s")
wave = CAMPAIGN / (MINUTES * 60)
print(f"a campaign on top of that: {wave:,.0f}/s\n")

calls = {                          # calls a second, seconds for each
    "push": (ORDERS / DAY * PEAK + wave * PUSH_SHARE, 0.1),
    "email": (ORDERS / DAY * PEAK + wave * (1 - PUSH_SHARE), 0.2),
    "sms": (CODES / DAY * PEAK, 0.3),
}
print("provider  calls/s  seconds each  in progress")
for name, (rate, seconds) in calls.items():
    print(f"{name:8} {rate:8,.0f} {seconds:13} "
          f"{rate * seconds:12,.0f}")
total = sum(rate for rate, _ in calls.values())
print(f"all      {total:8,.0f}\n")

deliveries = CODES + ORDERS * 2 + OFFERS
DELIVERY, NOTIFICATION, KEY = 614, 232, 224    # bytes, size.sql
print(f"deliveries: {deliveries / 1e6:.1f} million a day")
for name, rows, size, days in (
        ("deliveries", deliveries, DELIVERY, 30),
        ("notifications", CODES + ORDERS, NOTIFICATION, 30),
        ("request keys", CODES + ORDERS, KEY, 2)):
    print(f"{name:14}{days:3} days {rows * days / 1e6:6,.0f} million "
          f"rows {rows * days * size / 1e9:6,.0f} GB")
```

```text
notifications: 231/s average
requests to accept at the peak: 347/s
a campaign on top of that: 8,333/s

provider  calls/s  seconds each  in progress
push        5,337           0.1          534
email       3,670           0.2          734
sms            10           0.3            3
all         9,017

deliveries: 29.7 million a day
deliveries     30 days    891 million rows    547 GB
notifications  30 days    300 million rows     70 GB
request keys    2 days     20 million rows      4 GB
```

"In progress" is the number of calls that are open at the same moment. It is the rate multiplied by the seconds that each call takes, a rule known as [Little's law](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md). The seconds are examples. Measure your own providers.

Read the result as a designer:

- **Accepting is easy.** 347 requests a second at the peak.
- **The campaign is everything.** It is over 90% of the load at the peak, comes without a slow start, and is the part that matters least. The design must serve it and never favour it.
- **Login codes are ten a second.** The most important message is so rare that it costs nothing to keep room for it.
- **We wait more than we work.** 1,271 calls are open at once, all waiting for somebody else's computer. A few small machines can hold that many.
- **547 GB for a month of deliveries** fits on one database server. The number of changes is the harder question: each delivery is written, claimed and finished, 9,000 times a second. [We will measure it](https://sanoy24.github.io/system-design-academy-site/design-notifications/index.md#can-the-database-be-the-queue).

## Define the API

**Ask for a notification.**

```http
POST /v1/notifications HTTP/1.1
Host: notify.internal
Authorization: Bearer ...
Idempotency-Key: order-A-1042-shipped
Content-Type: application/json

{"user_id": 42, "kind": "order_shipped",
 "data": {"order": "A-1042", "carrier": "Quick Post"}}
```

```http
HTTP/1.1 202 Accepted
Content-Type: application/json

{"id": "01a2b7d7-a9dd-7d9a-9271-3f8c3ac0fae4",
 "status": "accepted"}
```

**202 Accepted** means that the request [has been accepted for processing, but the processing has not been completed](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.3.3). That is exactly our situation. The request names a user and a kind. It holds no phone number, no channel and no finished text. If each team chose these, each would also have to know who turned what off.

The `Idempotency-Key` is a name that the caller makes up for this piece of work and sends with every try. Here it says which order and which event, so even a program that starts again from the beginning makes the same key.

**See what became of it.**

```http
GET /v1/notifications/01a2b7d7-a9dd-7d9a-9271-3f8c3ac0fae4 HTTP/1.1
```

```http
HTTP/1.1 200 OK
Content-Type: application/json

{"id": "01a2b7d7-a9dd-7d9a-9271-3f8c3ac0fae4",
 "kind": "order_shipped",
 "deliveries": [
   {"channel": "push", "state": "delivered"},
   {"channel": "email", "state": "failed",
    "reason": "no such mailbox"}]}
```

**Let a user choose.** The settings page of the app calls this:

```http
PUT /v1/users/42/preferences HTTP/1.1
Content-Type: application/json

{"offer": {"email": false}}
```

The answer is 204. Turning off `login_code` is refused with 422, because without it the user could not sign in.

**Start a campaign, and stop it.** The list of people is uploaded first, as a file:

```http
POST /v1/campaigns HTTP/1.1
Idempotency-Key: spring-sale-2027
Content-Type: application/json

{"kind": "offer", "template": "spring-sale", "list": "list-881",
 "end": "2027-03-12T22:00:00Z"}
```

```http
POST /v1/campaigns/77/stop HTTP/1.1
```

Both answer 202. The first means "stored, and it will begin". The second means "no new offers will be made, and those that wait will not be sent". Offers that are on their way cannot be called back.

**Hear from a provider.** The companies call us when they know more, at an address for each of them: `POST /v1/callbacks/sms`. We answer 204, also when they say the same thing twice.

| Status | When | What the caller should do |
|---|---|---|
| 202 | Stored, on disk in two places | Nothing. Do not wait for the message |
| 400 | No key, unknown kind, or `data` lacks what the template needs | Fix the program |
| 401, 403 | Unknown team, or a kind that this team may not send | Ask for the right to send it |
| 401 on a callback | The signature is wrong | Nothing, if it was not the provider |
| 404 | No such notification, or older than 30 days | Stop asking |
| 422 | The key was used with a different body, or a choice that is not allowed | Fix the program |
| 429 | This team asks for more than was agreed | Wait as long as `Retry-After` says |
| 503, or no answer | We could not store it | Ask again with the **same** key |

Two details matter.

**Mistakes are found on arrival.** The service fills in the template once while the request waits. If a name is missing, the team gets a 400 in the same second, and not a broken message in ten thousand mailboxes.

**There is no 200 with "sent".** A team that needs to know can ask later. If a team wanted to wait for the provider, its own request would hang whenever the provider is slow, and the reason for having this service would be gone.

## How the last step works

You cannot design around the providers without knowing what they promise. All three channels have the same shape: you hand a message to a company, it says "accepted", and some time later the message reaches a person, or does not.

### Push

An app in the background cannot keep a connection to your servers. It would empty the battery by noon. So the maker of the system keeps **one** connection for all apps, and you send through it. For Apple's systems this is the Apple Push Notification service, **APNs**. For Android it is usually Firebase Cloud Messaging, **FCM**, which can also pass messages on to APNs.

```mermaid
sequenceDiagram
  participant A as App on the phone
  participant P as Push service
  participant S as Our service
  A->>P: register
  P-->>A: a token
  A->>S: this token belongs to user 42
  Note over S: hours or weeks later
  S->>P: token and text
  P-->>S: accepted
  P->>A: over its own connection
```

1. The app asks the push service for a **device token**, a long random name for this app on this phone. (FCM is [moving to installation IDs](https://firebase.google.com/docs/cloud-messaging/manage-tokens), which work in the same way.)
2. The app sends the token to us, and we store it with the user and the time. It does so at every start, because tokens change.
3. To send, we name the token and the text.
4. "Accepted" means that the push service has it. The phone may be off, in a tunnel, or in a drawer.

What happens to a message for a phone that is off? FCM keeps it for [a maximum period of four weeks](https://firebase.google.com/docs/cloud-messaging/customize-messages/setting-message-lifespan) if you do not say otherwise. APNs keeps it for up to 30 days, but it [stores only one notification for each app](https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns), usually the newest. So five messages to a sleeping iPhone can become one. **Push is not storage.** Whatever a user must be able to find later has to be in the app or in an email.

Three settings follow from this:

- **Pass the end time on.** Both services accept one (`ttl` in FCM, `apns-expiration` in APNs). Otherwise a phone that is switched on after a week shows last week's offer.
- **Give each message a name for replacing.** APNs calls it `apns-collapse-id`. A second push with the same name replaces the first on the screen and does not appear below it. With the delivery ID as the name, a duplicate push is hardly visible.
- **Bury dead tokens.** When an app is deleted, its token dies. FCM then answers [`UNREGISTERED` with 404](https://firebase.google.com/docs/cloud-messaging/error-codes), and APNs answers [410](https://developer.apple.com/documentation/usernotifications/handling-notification-responses-from-apns), with the time since when the token is dead. If the app has registered the same token after that time, it is alive again, so compare before you mark it. FCM also lets an Android registration expire [after 270 days without a connection](https://firebase.google.com/docs/cloud-messaging/manage-tokens).

A token belongs to a phone and not to a person. When somebody signs out, delete it. When a token arrives for a new user, remove it from the old one. Otherwise the new owner of a phone reads the old owner's messages.

### Email

"Accepted" means that the email company will try. The company of the receiver decides what happens then: inbox, spam folder, or refusal. A refusal comes back, sometimes hours later, as a **bounce**. A **hard bounce** says that the mailbox does not exist, so never write to it again. A **soft bounce**, such as a full mailbox, may pass. And a person can press "this is spam", which reaches you as a **complaint**.

The receivers keep a record of you, your **reputation**, and share it among all your mail. Amazon's email service advises [a bounce rate below 2%](https://docs.aws.amazon.com/ses/latest/dg/faqs-enforcement.html) and a complaint rate below 0.1%, and it may stop an account that stays above. Gmail asks bulk senders to [keep spam rates below 0.10% and to avoid ever reaching 0.30%](https://support.google.com/a/answer/81126). One careless campaign can therefore send next week's receipts to the spam folder. So we send offers from another address and another subdomain than receipts, and we stop a campaign whose complaints rise.

Gmail and Yahoo also demand proof of who you are, from everybody who sends in bulk: [SPF and DKIM, and a DMARC policy](https://senders.yahooinc.com/best-practices/). These say which servers may send for your domain, and sign each mail.

### SMS

A text goes from your provider to a mobile network, sometimes through others in between. Each hop only says "I have it". Many networks report the arrival, and some do not. It is by far the most expensive channel. A text is billed [for each segment of 160 characters](https://www.twilio.com/en-us/sms/pricing/us), so an elegant sentence can double the price.

Messages can wait at the provider as well. At Twilio the limit is [36,000 seconds, ten hours, unless you set `validity_period`](https://www.twilio.com/docs/messaging/api/message-resource). A login code that arrives after two hours is worse than none: the user may type it into a page that expects a newer one. So we send the seconds that are left before the end time.

### What the answers mean

| Answer | Meaning | What we do |
|---|---|---|
| 2xx | The provider has it | State `sent` |
| 429, 5xx | Not now | Try again later, never past the end time |
| Other 4xx | Never like this | State `failed`. If it is 410, gone, mark the address dead |
| Nothing for 10 seconds | **Nobody knows** | It depends. See [below](https://sanoy24.github.io/system-design-academy-site/design-notifications/index.md#what-makes-a-duplicate) |

"Later" means **backoff with jitter**: wait 2 seconds, then 4, then 8, each time a random part of that, so that a thousand failed calls [do not come back together](https://sanoy24.github.io/system-design-academy-site/failure-handling/index.md). If the provider sends `Retry-After`, obey it. Each company has its own codes, such as FCM's 404 for a dead token, so a small piece of code for each translates them into this table. FCM asks for [a timeout of at least 10 seconds, and at least 10 seconds before a retry](https://firebase.google.com/docs/cloud-messaging/scale-fcm), and for 60 after a 429 without that header. This is why our timeout is 10 seconds and not 2.

## Lanes: keep the campaign out of the way

The first question of the brief: how do you stop a campaign from delaying login codes?

The simplest service has one table of waiting messages and a group of **workers**, which take the oldest message, call the provider, and take the next. That is fair, and fairness is the problem. When five million offers are put into the table, every login code after them is number five million and something.

There are two ideas to try. The first is **lanes**: each message has a priority, and a free worker takes the most urgent one. The second is to **keep workers free**: some may never touch an offer. Save this as `lanes.py`. It is a simulation at a tenth of the real size: 100 workers and 500,000 offers, so the waiting is the same as with 1,000 workers and five million. In the second half the provider of the offers has five bad minutes, in which each call takes 30 seconds.

```python
import random
from heapq import heapify, heapreplace

WORKERS, RESERVED = 100, 10
OFFERS = 500_000            # a campaign, all put in the table at 60 s
arrive = random.Random(1)   # login codes, 10 a second, 15 minutes
CODES = sorted(arrive.uniform(0, 900) for _ in range(9_000))
ONE_LINE, LANES = "one line", "lanes"
KEPT = f"lanes, {RESERVED} kept free"


def run(design, slow):
    """How long each login code waited for a free worker."""
    rng = random.Random(4)
    kept = [0.0] * (RESERVED if design == KEPT else 0)
    shared = [0.0] * (WORKERS - len(kept))   # when each one is free
    heapify(shared)
    offers, waits = OFFERS, []
    for arrives in CODES:
        while arrives >= 60 and offers:
            start = max(shared[0], 60)
            if design != ONE_LINE and start >= arrives:
                break               # this worker takes the code first
            call = rng.uniform(0.05, 0.15)
            if slow and 180 <= start < 480:
                call = slow
            heapreplace(shared, start + call)
            offers -= 1
        pool = min((p for p in (kept, shared) if p),
                   key=lambda p: p[0])
        start = max(pool[0], arrives)
        waits.append(start - arrives)
        heapreplace(pool, start + 0.3)       # the call for the code
    return sorted(waits)


def row(name, *cells):
    print(f"  {name:22}" + "".join(f"{c:>11}" for c in cells))


for title, slow in (("Offers take 0.1 s", 0),
                    ("For five minutes, offers take 30 s", 30)):
    print(title)
    row("", "half", "99 of 100", "worst", "over 60 s")
    for design in (ONE_LINE, LANES, KEPT):
        w = run(design, slow)
        row(design, *(f"{w[int(len(w) * p)]:.1f} s"
                      for p in (0.5, 0.99)), f"{w[-1]:.1f} s",
            f"{sum(x > 60 for x in w) / len(w):.0%}")
```

```text
Offers take 0.1 s
                               half  99 of 100      worst  over 60 s
  one line                   60.2 s    490.6 s    499.8 s        50%
  lanes                       0.0 s      0.0 s      0.0 s         0%
  lanes, 10 kept free         0.0 s      0.0 s      0.0 s         0%
For five minutes, offers take 30 s
                               half  99 of 100      worst  over 60 s
  one line                  359.2 s    789.6 s    798.8 s        84%
  lanes                       0.0 s     21.3 s     29.6 s         0%
  lanes, 10 kept free         0.0 s      0.0 s      0.0 s         0%
```

Read it line by line:

1. **One line: half of the codes are useless.** The worst waited 500 seconds, which is the time that 500,000 offers take with 100 workers at 0.1 seconds each. More workers shorten it, but a limit of the provider would lengthen it again.
2. **With lanes, a code waits for one free worker.** With 100 workers and calls of 0.1 seconds, one becomes free every millisecond. The table shows zeros, and lanes look like the full answer.
3. **Then the calls get slow.** Now every worker holds an offer for 30 seconds. The code is first in the line, and nobody is there to take it. It waits up to half a minute, half of its life. **Priority decides who is next. It does not make anyone free.**
4. **Ten workers that never take an offer** remove this too. They are idle nearly all the time, and that is their job.

Setting part of a resource aside like this is a [bulkhead](https://sanoy24.github.io/system-design-academy-site/containing-failure/index.md), named after the walls inside a ship.

So we use both, and one more wall. **Each provider has its own group of workers.** SMS codes then never compete with offers at all, because offers go by push and email. Is the urgent lane still needed? Yes, for the day when somebody sends a login code by email, and for orders, which share push and email with the offers.

In our design a "worker" is not a thread but a **place**: permission to have one call open. For push and for email there are 1,200 places each, and offers may hold at most 900 of them. SMS has 60. From the estimate, offers need 500 places for push and 667 for email, so the limit does not slow a healthy campaign.

What about starvation, the danger that the lowest lane never gets a turn? Offers get what is left over, which is most of the places. If orders alone filled everything, offers would wait and expire. For offers that is right. If your lowest lane holds something that must be sent some day, keep a few places for it too.

## What makes a duplicate

The third question of the brief: what can make a user get the same message twice, and how far can you prevent it?

Go along the path of a message, and at every step ask "what if we stop exactly here?"

```mermaid
flowchart TB
  T[Team asks] --> K[We store key, notification, deliveries]
  K --> C[A sender claims a delivery]
  C --> P[The provider is called]
  P --> R[We store the result]
```

Three arrows cross from one computer to another, and each of them can break in the middle.

### Before the message is stored

A team asks, we store, and our 202 gets lost. The team asks again. The key makes this harmless, but only if the key and the deliveries are stored **together**. A **transaction** does that: all its writes happen, or none.

### After the message is claimed

Now comes the hard part. Calling the provider and writing "sent" are two steps in two different computers, and no transaction spans both. A crash between them leaves a delivery of which nobody knows whether it went out. This is an [in-doubt call](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md).

You can only choose on which side to fail. Write "sent" first, and a crash loses the message. Send first, and a crash repeats it. This program tries every place for a crash, first when accepting and then when sending. Save it as `duplicates.py`:

```python
import sqlite3


class Crash(Exception):
    pass


class Machine:
    """Dies after write number `dies`. A new one never dies."""

    def __init__(self, dies=None):
        self.dies, self.writes = dies, 0

    def wrote(self):
        self.writes += 1
        if self.writes == self.dies:
            raise Crash


class Provider:
    def __init__(self, knows_keys):
        self.knows_keys, self.seen, self.phone = knows_keys, set(), 0

    def send(self, key):
        if not (self.knows_keys and key in self.seen):
            self.phone += 1             # the user gets a message
        self.seen.add(key)


def database():
    db = sqlite3.connect(":memory:", autocommit=True)
    db.executescript("""
    CREATE TABLE keys (key TEXT PRIMARY KEY, id TEXT);
    CREATE TABLE deliveries (channel TEXT, state TEXT);""")
    return db


# --- 1. Accepting a request: a key and two deliveries

def accept(db, machine, one_transaction):
    if db.execute("SELECT 1 FROM keys WHERE key = 'k1'").fetchone():
        return                          # handled before: 202, same id
    if one_transaction:
        db.execute("BEGIN IMMEDIATE")
    try:
        for row in ("keys VALUES ('k1', 'n1')",
                    "deliveries VALUES ('push', 'pending')",
                    "deliveries VALUES ('email', 'pending')"):
            db.execute("INSERT INTO " + row)
            machine.wrote()
        if one_transaction:
            db.execute("COMMIT")
        machine.wrote()                 # 4: stored, not answered yet
    except Crash:
        if db.in_transaction:
            db.execute("ROLLBACK")      # what a restart would do
        raise


print("Accept, crash, and the caller asks again. Deliveries stored:")
for one_transaction in (False, True):
    stored = []
    for dies in (1, 2, 3, 4):
        db = database()
        try:
            accept(db, Machine(dies), one_transaction)
        except Crash:
            accept(db, Machine(), one_transaction)
        stored.append(db.execute(
            "SELECT count(*) FROM deliveries").fetchone()[0])
    how = "one transaction" if one_transaction else "on its own"
    print(f"  {how:16}crash after step 1, 2, 3, 4: {stored}")


# --- 2. Sending one delivery

def send(db, machine, provider, rule):
    def store(state):
        db.execute("UPDATE deliveries SET state = ?", (state,))
        machine.wrote()

    state = db.execute("SELECT state FROM deliveries").fetchone()[0]
    if state in ("sent", "unknown"):
        return
    if rule == "note first":
        store("sent")
        provider.send("d1")
        machine.wrote()
        return
    if state == "sending" and rule == "stop if unsure":
        return store("unknown")         # its worker never came back
    store("sending")
    provider.send("d1")
    machine.wrote()
    store("sent")


print("\nSend, crash, and another worker goes on. The user gets:")
print(f"  {'crash after':22}{'step 1':>8}{'step 2':>8}{'step 3':>8}")
for name, rule, keys in (
        ("note 'sent', then send", "note first", False),
        ("send again", "again", False),
        ("send again with a key", "again", True),
        ("stop if unsure", "stop if unsure", False)):
    got = []
    for dies in (1, 2, 3):
        db, provider = database(), Provider(keys)
        db.execute("INSERT INTO deliveries VALUES ('sms', 'pending')")
        try:
            send(db, Machine(dies), provider, rule)
        except Crash:
            send(db, Machine(), provider, rule)
        got.append(provider.phone)
    print(f"  {name:22}" + "".join(f"{n:8}" for n in got))
```

```text
Accept, crash, and the caller asks again. Deliveries stored:
  on its own      crash after step 1, 2, 3, 4: [0, 1, 2, 2]
  one transaction crash after step 1, 2, 3, 4: [2, 2, 2, 2]

Send, crash, and another worker goes on. The user gets:
  crash after             step 1  step 2  step 3
  note 'sent', then send       0       1       1
  send again                   1       2       1
  send again with a key        1       1       1
  stop if unsure               0       1       1
```

**Accepting.** Without a transaction, a crash after the first write leaves only the key. The team repeats its request, we find the key and say "accepted", and nothing will ever be sent. One step later, the push exists and the email never will. In one transaction, every crash ends with both deliveries. Step 4 is a crash after storing and before the answer, and the key takes care of it.

**Sending.** Each line of the second table is a rule, and each column a place to die:

- **"Note, then send"** loses the message if we die in between: 0.
- **"Send again"** never loses it, and sends twice if we die after the call: 2.
- **"Send again with a key"** gives 1 everywhere. The provider recognises the second call and does not send. This needs its help.
- **"Stop if unsure"** never sends twice, and sometimes not at all.

No fifth line gives 1 everywhere without the provider. That holds for every message queue, whatever "exactly once" its advertisement promises.

### So, how far can we go?

**Ask the provider for help first.** Send the delivery ID as a key with each call, and repeat with the **same** key. Some companies support this, each in its own way. [Resend](https://resend.com/docs/dashboard/emails/idempotency-keys) remembers the key of an email for 24 hours. [Bird](https://bird.com/explained/sms/how-do-i-avoid-sending-the-same-sms-twice) does it for SMS within three hours. At [Infobip](https://www.infobip.com/docs/developer-resources/api-fundamentals/idempotent-message-sending) you must ask them to switch it on. Read the page of your provider, and note how long it remembers. If it says nothing about it, assume that a second call is a second message.

**Then let the kind decide.** Without such a key, a login code and an order message are sent again, because a missing one is worse than a double one. An offer is not. It gets the state `unknown`, and we leave it alone.

**Hide what remains.** A second push with the same collapse name replaces the first on the screen. For a login code, make the second message carry the **same** code, so that it does not matter which one the user reads.

**Listen.** If the provider later reports the arrival, an `unknown` delivery becomes `delivered`, and a retry that is still planned is cancelled.

Here is the full list, from the caller to the phone:

| What happens | What prevents it | What remains |
|---|---|---|
| The team asks twice | The key, stored in the same transaction | A team that makes a new key for each try |
| A campaign continues after a crash | The offers and the position are one transaction | Nothing |
| Two senders take one delivery | A lock for the claim, then a lease | Nothing, while the lease holds |
| A sender is slower than its lease | A call may last 10 s, a lease 30 s | A machine that froze for 30 s |
| A crash or a timeout around the call | The provider's key, or the rule of the kind | **Codes and orders, now and then** |
| We change to a second provider | It cannot know the key of the first | The same |
| A network delivers one SMS twice | Nothing we can do | Out of our hands |

A **lease** is a claim with an end. A sender may hold a delivery for 30 seconds. If it has not reported by then, it is taken for dead, and another one may take the delivery over.

How many messages are in doubt when a sender crashes? The six senders together make 9,007 push and email calls a second in a campaign. With the time of the calls and 50 ms until the results are written, one sender has about 290 messages of which nobody knows. Most of them are offers, which become `unknown`. Of 5 million, that is 0.006%.

## Can the database be the queue?

A picture of a notification service nearly always contains a **message broker**, a server that keeps messages in line and hands them out, such as Kafka or RabbitMQ. Do we need one?

We need a database in any case. "What became of this notification?" must be answered for 30 days. The choices of the users are there, and so are the keys. If the waiting messages live in a broker, each request writes to two systems, and a crash between the two writes loses or doubles it. The known repair is the [outbox](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md): write to a table first, and let a program copy the table to the broker. But then the table already is a line of waiting work. So first ask whether senders can take work straight from the table.

PostgreSQL has a clause for this. `FOR UPDATE` locks the rows that a query returns. With `SKIP LOCKED`, [rows that are locked by others are skipped](https://www.postgresql.org/docs/18/sql-select.html), so twenty senders can ask at the same moment, and each gets different rows without waiting. This is what a sender does for one channel and one lane, `work.sql`. In real life the calls to the provider happen between the two statements:

```sql
WITH due AS (
  SELECT id FROM deliveries
  WHERE channel = 'push' AND lane = 'bulk'
    AND state IN ('pending', 'sending')
    AND due_at <= now()
    AND id >= (SELECT first_id(current_date - 1))
  ORDER BY due_at LIMIT :n
  FOR UPDATE SKIP LOCKED
), claimed AS (
  UPDATE deliveries d
  SET state = 'sending', attempt = attempt + 1,
      maybe_sent = maybe_sent OR state = 'sending',
      due_at = now() + interval '30 seconds'
  FROM due WHERE d.id = due.id RETURNING d.id
)
SELECT quote_literal(array_agg(id)::text) AS ids FROM claimed \gset
UPDATE deliveries SET state = 'sent', company = 'A'
WHERE id = ANY (:ids::uuid[]) AND state = 'sending';
```

1. The inner query finds rows that are due, the longest waiting first, and locks them.
2. The update marks them, counts the attempt, and moves `due_at` 30 seconds into the future. **That one column does three jobs**: when to send for the first time, when to try again, and when a lease ends. A sender that crashes needs no cleaning up after it. Its rows simply become due again.
3. `maybe_sent` becomes true if the row was already `sending`. Then its last sender never reported back, the message may have gone out, and the rule of the kind applies.
4. The second statement writes the result. (`\gset` belongs to `psql` and `pgbench`, and keeps the IDs for it.)

Is it fast enough? The estimate asks for 9,000 deliveries a second. These are measurements with `pgbench` against PostgreSQL 18 in a container, on a laptop with 14 logical processors that ran on battery. The commands are [below](https://sanoy24.github.io/system-design-academy-site/design-notifications/index.md#measure-the-tables). Two or three runs of each, and yours will vary:

| Work | Connections | Deliveries a second |
|---|---|---|
| Accept: key, notification, 2 deliveries, commit | 16 | 8,100 to 8,500, in about 4,200 requests |
| Make offers, 1,000 in a transaction | 2 | About 110,000 |
| Claim and finish, 1 at a time | 16 | 1,900 to 2,000 |
| Claim and finish, 10 at a time | 16 | 9,800 to 12,000 |
| Claim and finish, 100 at a time | 8 | 19,000 to 25,000 |

**One at a time is not enough, and in groups it is more than enough.** The reason is the commit. Each one waits until the disk has the data, about a millisecond here, and a group of 100 waits once. A database that "cannot be a queue" is often a database that was asked to commit nine thousand times a second.

We decide: **PostgreSQL is the truth and the line.** Senders claim in groups, and never more than they have free places, so that no claimed message waits inside a sender while its lease runs out.

This choice has a weak spot, and you should see it before you meet it at night. In PostgreSQL an update writes a new version of the row, and the old one [must not be deleted while it is still potentially visible to other transactions](https://www.postgresql.org/docs/18/routine-vacuuming.html). Our rows change three or four times within seconds, so the index of due rows is full of old entries, and the claim must step over them. Normally they are cleaned up at once. But if one transaction holds an old view of the data open, for whatever reason, nothing newer can be cleaned. The same test, twice, with `BEGIN ISOLATION LEVEL REPEATABLE READ; SELECT 1;` left open in another window (a long query, or a forgotten transaction that has written something, does the same):

| Claims of 100, a second | First 10 s | 10 to 20 s | 20 to 30 s |
|---|---|---|---|
| Nobody else | 203 to 249 | 215 to 228 | 210 to 223 |
| One transaction left open | 183 to 190 | 149 to 151 | 91 to 124 |

About half of the speed is gone in half a minute, and it goes on falling. A colleague who runs a long report on the primary during a campaign is enough. So reports go to another copy, `idle_in_transaction_session_timeout` ends forgotten transactions, and the age of the oldest transaction is on the dashboard.

**When is a broker right?** When the load is far above what one primary can write, when several teams want to read the same stream, or when your company already runs one well. It would not remove the table: states, keys and choices stay, and so does every duplicate from the list above.

## Grow the design, one problem at a time

Start with the least that works, find what breaks first, and add only what repairs it. New parts are outlined in amber.

### Stage 1: call the provider during the request

```mermaid
flowchart LR
  T[Teams] --> A[API server]
  A --> P[Providers]
```

A team asks, the server calls the push and the email company, and answers when both have. An order message takes 0.3 seconds. At 347 requests a second about 100 are open at once, which one server can hold.

For a small product this is fine.

**What breaks first?** Every bad moment of a provider becomes a bad moment of the shop. If the email company needs 8 seconds, 337 order emails a second mean 2,700 open requests, and checkout pages hang. And if the server dies in the middle, nobody knows what was sent.

### Stage 2: store first, send later

```mermaid
flowchart TB
  T[Teams] --> A[API server]
  A --> D[(PostgreSQL)]:::new
  D --> S[Sender]:::new
  S --> P[Providers]
```

1. The API server stores the notification and its deliveries in one transaction, and answers 202.
2. A **sender**, a separate program, claims what is due and calls the providers.

The teams no longer notice a slow provider. A crash of the sender loses nothing, because the rows are still there.

**What breaks next?** 202 is a promise, and the promise is on one disk. And one sender that takes one message at a time finishes about 1,900 a second at best, while a campaign needs 9,000.

### Stage 3: more senders, and copies of the promise

```mermaid
flowchart TB
  L[Load balancer]:::new --> A[API servers<br/>3, in 3 zones]:::new
  A --> D[("PostgreSQL primary<br/>+ 2 standbys")]:::new
  D --> S["Senders<br/>6, in 3 zones"]:::new
  S --> P[Providers]
```

Six senders claim in groups with `SKIP LOCKED`, each delivery with a lease of 30 seconds. Each sender can hold 200 push, 200 email and 10 SMS calls. That makes 1,200 places for email, and with one **zone** lost, a data centre that fails on its own, 800 remain for the 734 that the estimate asks for.

The database gets two **standbys** in other zones. The primary confirms a commit when at least one of them has it, too, which costs a millisecond or two. Now 202 means "on two disks, in two zones".

**What breaks next?** The first campaign. Codes wait up to 500 seconds, as `lanes.py` showed.

### Stage 4: lanes, and a wall for each provider

```mermaid
flowchart TB
  D[(PostgreSQL<br/>urgent, normal, bulk)]:::new
  D --> U["SMS places: 60"]:::new --> X[SMS company]
  D --> E["Email places: 1,200<br/>bulk at most 900"]:::new --> Y[Email company]
  D --> W["Push places: 1,200<br/>bulk at most 900"]:::new --> Z[Push services]
```

The table gets a column for the lane. The places are divided by provider, and offers may fill only three quarters of them.

A second limit belongs here. Providers accept only so many messages a second. FCM allows [600,000 a minute for a project](https://firebase.google.com/docs/cloud-messaging/throttling-and-quotas) by default, which is 10,000 a second. We stay at 9,000, with a sixth for each sender, 1,500. If one dies, its sixth is unused for a while. With the email company we assume an agreement for 4,000 a second.

**What breaks next?** Somebody has to create the five million offers. If the API server does it during the request, the request runs for minutes, and a crash in the middle leaves a campaign of which nobody knows who is in it.

### Stage 5: a worker that makes campaigns

```mermaid
flowchart TB
  A[API servers] -->|"one row"| D[(PostgreSQL)]
  W["Worker<br/>1,000 at a time"]:::new -->|"offers + position"| D
  D --> S[Senders]
```

A campaign is stored as **one row** and its list of people. A **worker** makes the offers, 1,000 in a transaction, and writes in the same transaction how far it has come. After a crash it continues exactly there.

It also stops itself. When 100,000 offers of one channel are waiting, it pauses. That is 20 seconds of work for push. So the table never holds five million waiting rows, and "stop the campaign" has little to clean up.

**What breaks next?** Two things that no diagram shows at first. The email company has a bad hour, and its places fill up. And we still believe that "accepted" means "arrived".

### Stage 6: a way round, and news from outside

```mermaid
flowchart TB
  S["Senders<br/>+ a breaker each"]:::new --> E1[Email company]
  S -.->|"when it is ill"| E2[Second email company]:::new
  E1 -.->|"callbacks"| A[API servers]:::new
  A --> D[(PostgreSQL)]
```

1. A **circuit breaker** for each provider watches the calls. After five failures in a row, or when most calls take over 2 seconds, it opens (429 does not count, since a company that says "slower" is healthy): for 10 seconds nobody calls, and then one trial call decides. So a sick provider does not fill our places with waiting calls.
2. While the breaker for email is open, urgent and normal emails go to a **second company**, up to 400 a second. Offers wait. SMS has a second company as well.
3. **Callbacks** from the providers tell us what arrived, what bounced and who complained.

A second provider that is only used in an emergency does not work in an emergency. Its account is not checked, its texts are not approved, and the receivers do not know its address and treat its mail as spam. So it gets 5% of the ordinary mail every day.

We stop here: no number asks for more.

## The finished design

This is the system, and it runs. Press **Step**, not Play, to follow a story one hop at a time. A campaign has three people here, and time only moves when you press **Wait 30 seconds**.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/design-notifications/*

Predict, then try. Press **Reset** before each one.

1. Start a **Campaign**, then ask for a **Login code**. Press **Send next**. Which message leaves first?
2. Ask for a **Login code** and press **Send, then crash**. Press **Send next** at once. What happens, and why? Wait 30 seconds and send again. How many codes does Sam have?
3. Do the same with **The companies know our key** set to Yes.
4. Start a **Campaign** and press **Send, then crash**. Wait 30 seconds and press **Send next** until the offers are gone. What does the table say about the first one? Then press **Company reports** until nothing new comes.
5. Stop the **SMS company**, ask for a code and press **Send next**. Then ask for **Order shipped** and send twice. Which messages suffer?
6. Go on from there: wait 30 seconds and send, then start the SMS company, wait 30 seconds and send. Why is the code not sent, although the company is back?
7. Start a **Campaign**, then **Turn offers off**, then send. Which rows change, and when?
8. Stop **PostgreSQL** and ask for a code. What is the team told? Press **Reset**, ask for **Order shipped**, stop all **API servers** and ask for a code. Press **Send next**. What still works?

In number 2, the second press finds nothing, because the delivery still belongs to the dead sender. After the lease another one takes it, and Sam gets the code twice. In number 3, once. In number 4 the offer is `unknown`, until the report says that it arrived.

### What each part does

| Part | Its job | What it holds | How many |
|---|---|---|---|
| Load balancer | Sends requests to a healthy API server | Nothing | A service, in all zones |
| API servers | Check, store, answer, take callbacks | Nothing | 3 |
| PostgreSQL | Keeps every promise, the lanes, the choices | **The truth** | 1, and 2 standbys |
| Senders | Claim, check again, call, write the result | Up to 410 open calls each | 6 |
| Worker | Makes offers, cleans up, prepares tomorrow | Nothing | 1, and 1 spare |
| Providers | The last step | Messages that we cannot call back | 2 for email, 2 for SMS, APNs and FCM |

Only one row says "the truth". Every other part of ours can be thrown away and started again. The worst that a dead sender leaves behind is some 290 messages in doubt.

### Where the parts stand

```mermaid
flowchart TB
  subgraph A[Zone A]
    a1[API 1] ~~~ a2[Senders 1, 2] ~~~ a3[(Primary)]
  end
  subgraph B[Zone B]
    b1[API 2] ~~~ b2[Senders 3, 4] ~~~ b3[(Standby)] ~~~ b4[Worker]
  end
  subgraph C[Zone C]
    c1[API 3] ~~~ c2[Senders 5, 6] ~~~ c3[(Standby)] ~~~ c4[Spare worker]
  end
```

- **Without A:** nothing is accepted and nothing is claimed until a standby takes over, about a minute. Teams repeat their requests. Codes asked for in that minute are lost to the user, and the login page must offer another way.
- **Without B:** the other standby confirms commits, and the spare worker goes on with the campaign.
- **Without C:** nobody notices, except a campaign.

In each case four senders remain, with four sixths of the provider limits. Codes and orders do not feel it. For email that is 2,667 a second, and after the orders 2,330 are left for offers, so two million of them take 14 minutes in place of 9.

## Follow each request

### Accepting a notification

```mermaid
sequenceDiagram
  participant T as Order team
  participant A as API server
  participant P as Primary
  participant R as A standby
  T->>A: POST, key
  Note over A: check, choose channels
  A->>P: key, notification, 2 deliveries
  P->>R: the change
  R-->>P: on disk
  P-->>A: committed
  A-->>T: 202
```

1. The server checks the team, the kind and the data, and fills in the template once.
2. It reads the user's choices. A channel that is turned off gets a delivery all the same, with the state `suppressed`. Otherwise nobody could later explain why the user got nothing.
3. It writes everything in one transaction:

```sql
BEGIN;
INSERT INTO request_keys (team, key, body_hash, notification_id)
VALUES (:'team', :'key', :'hash', :'id') ON CONFLICT DO NOTHING;
-- 0 rows: handled before. ROLLBACK, read the stored row, and
-- answer 202 with its id, or 422 if the body differs.

INSERT INTO notifications (id, team, user_id, kind, data, template)
VALUES (:'id', :'team', 42, 'order_shipped',
        '{"order": "A-1042"}', 7);

INSERT INTO deliveries (notification_id, user_id, kind, channel,
                        lane, end_at)
VALUES (:'id', 42, 'order_shipped', 'push', 'normal',
        now() + interval '24 hours'),
       (:'id', 42, 'order_shipped', 'email', 'normal',
        now() + interval '24 hours');
COMMIT;
```

(The parts after `:` are values from the program.) If two tries with one key arrive together, the second one waits at its first `INSERT` until the first transaction ends, and then finds the row.

**A crash before the commit** leaves nothing, and the team hears nothing or 503. **A crash after it** leaves everything, and the team hears nothing. It cannot tell the two apart and does not have to: the same key is right in both cases. All this takes about 5 milliseconds.

### Sending a login code

```mermaid
sequenceDiagram
  participant S as A sender
  participant D as PostgreSQL
  participant C as SMS company
  S->>D: claim, urgent lane
  D-->>S: delivery, attempt 1
  S->>D: choice, number, template
  D-->>S: allowed, +49...
  S->>C: text, key, 58 s left
  C-->>S: 200
  S->>D: sent, if still attempt 1
```

1. A sender with free places asks for due rows every 100 milliseconds, the urgent lane first.
2. It checks **now** what may have changed since the message was stored: the end time, the user's choice, the address, the campaign. A check only on arrival is worth little for an offer that has waited for ten minutes.
3. It calls the company with a timeout of 10 seconds, the delivery ID as the key, and the seconds that are left.
4. It writes the result, with other results of the last 50 milliseconds, on one condition: the row must still be `sending`, and the attempt must still be this one. If the sender was too slow and somebody else has the row, its late answer changes nothing.

Up to 100 ms of waiting, a few for the database, about 300 for the call: the company has the code after less than half a second. We promised five.

**A crash between 1 and 3** costs 30 seconds, and nothing was sent. **A crash between 3 and 4** costs 30 seconds, and the code goes out twice. From outside, the two look the same.

For a login code, 30 seconds are half of its life. Can the lease be shorter? Not much, since a call may take 10. The other way is better: the login page offers "send again" after 20 seconds. That is a new notification with a new key, and the same code inside.

### Making a campaign

```mermaid
sequenceDiagram
  participant W as Worker
  participant D as PostgreSQL
  loop until the list ends
    W->>D: lock the campaign row
    D-->>W: made up to person 4,000
    W->>D: next 1,000 offers, position 5,000
    D-->>W: committed
    Note over W: pause if 100,000 wait
  end
```

This is one round, run for campaign 1:

```sql
BEGIN;
SELECT last_user AS last, end_at AS stop FROM campaigns
WHERE id = 1 AND state = 'running' FOR UPDATE \gset
WITH batch AS (
  SELECT user_id FROM campaign_users
  WHERE campaign_id = 1 AND user_id > :last
  ORDER BY user_id LIMIT 1000
), made AS (
  INSERT INTO deliveries (campaign_id, user_id, kind, channel,
                          lane, end_at)
  SELECT 1, b.user_id, 'offer', way.channel, 'bulk', :'stop'
  FROM batch b CROSS JOIN LATERAL (
    SELECT a.channel FROM addresses a
    WHERE a.user_id = b.user_id AND a.dead_at IS NULL
      AND a.channel IN ('push', 'email')
      AND NOT EXISTS (
        SELECT FROM preferences p WHERE NOT p.allowed
          AND (p.user_id, p.kind, p.channel)
            = (a.user_id, 'offer', a.channel))
    ORDER BY a.channel = 'push' DESC LIMIT 1
  ) AS way
)
UPDATE campaigns SET
  last_user = coalesce((SELECT max(user_id) FROM batch), last_user),
  state = CASE WHEN EXISTS (SELECT FROM batch) THEN state
               ELSE 'done' END
WHERE id = 1;
COMMIT;
```

(`\gset` is a command of `psql` that keeps the result. A real worker does this in its own language, with the campaign's number and kind as values.)

For each person it takes push if there is a living token and the choice allows it, else email, else nothing. **The offers and the position are stored together.** If the worker dies before the commit, the next one finds the old position and no offers. If two workers run by mistake, the lock on the campaign row lets one of them wait, and then it reads the new position. In a test with 3,000 people, one crash in the middle and two workers at once, 2,749 offers were made for 2,749 different people. The other 251 had no address left that they allowed.

Stopping is one statement, `UPDATE campaigns SET state = 'stopped'`. The worker finds no running campaign, and the senders check the state of the campaign before each offer.

### Hearing back

```mermaid
sequenceDiagram
  participant C as Email company
  participant A as API server
  participant D as PostgreSQL
  C->>A: delivered, our ID, signature
  Note over A: is the signature right?
  A->>D: delivered, if not final yet
  D-->>A: 0 or 1 rows
  A-->>C: 204
```

A callback comes from the open internet, so its signature is checked first. Twilio, for example, [signs with a secret key that only you and it know](https://www.twilio.com/docs/usage/webhooks/webhooks-security). It then has to find its delivery, and that is why we give every provider our ID with each message.

```sql
UPDATE deliveries SET state = 'delivered' WHERE id = $1
  AND state IN ('pending', 'sending', 'sent', 'unknown');
```

Callbacks repeat, and they come [in no guaranteed order](https://www.twilio.com/docs/messaging/guides/track-outbound-message-status). The condition takes care of both. A second "delivered" changes no row, and a late "sent" cannot undo a "delivered". A callback can even be faster than our own sender and find the row still `sending`, which is no error.

In a campaign, 3,700 emails a second bring as many callbacks. They are written in groups, like everything else here. The API server collects for 20 ms, commits, and only then answers 204.

A delivery can be in one of eight states, and this is the whole plan:

```mermaid
flowchart TB
  P[pending] --> S[sending]
  S -->|"429, 5xx"| P
  S -->|"2xx"| T[sent] -->|"callback"| D[delivered]
  S -->|"other 4xx"| F[failed]
  S -->|"nobody knows"| U[unknown] -->|"callback"| D
  P -->|"too late"| X[expired]
  P -->|"not wanted"| Y[suppressed]
```

A bounce that comes back after `sent` also leads to `failed`. A message that may have gone out in an earlier try never ends as `expired`, `suppressed` or `failed`, but as `unknown`: we do not claim that it was not sent.

## Store the data

Start from the questions, each with its frequency:

| Question | How often | Answered by |
|---|---|---|
| What must be sent now, in this lane? | Hundreds of times a second | Index `deliveries_due` |
| Was this request handled before? | 347 a second | Primary key of `request_keys` |
| Store the result, or a callback | 9,000 and 3,700 a second, in groups | Primary key of `deliveries` |
| Where can this person be reached, and what do they allow? | 9,000 a second | Primary keys of `addresses` and `preferences` |
| What became of this notification? | When a team asks | Index `deliveries_of` |
| Whose token or number is this? | When one dies or moves | Index `addresses_by_value` |

These are the tables, `tables.sql`:

```sql
CREATE TABLE notifications (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  team       text NOT NULL,
  user_id    bigint NOT NULL,
  kind       text NOT NULL,
  data       jsonb NOT NULL,        -- fills the template
  template   int NOT NULL           -- its version on arrival
) PARTITION BY RANGE (id);
-- "Which codes must still be erased?"
CREATE INDEX codes_left ON notifications (id)
  WHERE kind = 'login_code' AND data ? 'code';

CREATE TABLE deliveries (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  notification_id uuid,             -- one of these two is set
  campaign_id bigint,
  user_id    bigint NOT NULL,
  kind       text NOT NULL,
  channel    text NOT NULL,         -- push, email, sms
  lane       text NOT NULL,         -- urgent, normal, bulk
  state      text NOT NULL DEFAULT 'pending',
  due_at     timestamptz NOT NULL DEFAULT now(),
  end_at     timestamptz NOT NULL,
  attempt    smallint NOT NULL DEFAULT 0,
  maybe_sent boolean NOT NULL DEFAULT false,
  company    text,                  -- who got the last try
  reason     text                   -- why it ended as it did
) PARTITION BY RANGE (id);
-- "What must be sent now, on this channel, in this lane?"
CREATE INDEX deliveries_due ON deliveries (channel, lane, due_at)
  WHERE state IN ('pending', 'sending');
-- "What became of this notification?"
CREATE INDEX deliveries_of ON deliveries (notification_id)
  WHERE notification_id IS NOT NULL;

CREATE TABLE request_keys (
  team       text NOT NULL,
  key        text NOT NULL,         -- the Idempotency-Key
  body_hash  bytea NOT NULL,        -- to notice another body
  notification_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team, key)
);
CREATE TABLE people (
  user_id    bigint PRIMARY KEY,
  timezone   text NOT NULL DEFAULT 'UTC',
  language   text NOT NULL DEFAULT 'en'
);
CREATE TABLE addresses (
  user_id    bigint NOT NULL,
  channel    text NOT NULL,
  address    text NOT NULL,         -- device token, email, number
  seen_at    timestamptz NOT NULL DEFAULT now(),
  dead_at    timestamptz,           -- the provider said: gone
  PRIMARY KEY (user_id, channel, address)
);
-- "Whose address is this?"
CREATE INDEX addresses_by_value ON addresses (channel, address);
CREATE TABLE preferences (          -- a row only for a choice
  user_id    bigint NOT NULL,
  kind       text NOT NULL,
  channel    text NOT NULL,
  allowed    boolean NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, kind, channel)
);
CREATE TABLE campaigns (
  id         bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  team       text NOT NULL,
  kind       text NOT NULL,
  template   int NOT NULL,
  end_at     timestamptz NOT NULL,
  state      text NOT NULL DEFAULT 'running',  -- stopped, done
  last_user  bigint NOT NULL DEFAULT 0         -- made up to here
);
CREATE TABLE campaign_users (       -- the list the team gave us
  campaign_id bigint NOT NULL,
  user_id    bigint NOT NULL,
  PRIMARY KEY (campaign_id, user_id)
);
CREATE TABLE sent_today (           -- offers, for the daily limit
  user_id    bigint NOT NULL,
  day        date NOT NULL,
  n          int NOT NULL,
  PRIMARY KEY (user_id, day)
);
```

Two rows of `deliveries` just after an order was accepted, with the IDs shortened:

```text
     id      | user_id | channel |  lane  |  state  | attempt
-------------+---------+---------+--------+---------+---------
 01a2b7de... |      42 | push    | normal | pending |       0
 01a2b7de... |      42 | email   | normal | pending |       0
```

**Why is there no address in a delivery?** It is looked up when the message is sent. So a new phone is used at once, a dead token is not used again, and a person's number stands in one place and not in a month of old rows.

**Why a partial index?** A finished delivery leaves `deliveries_due`, so it stays small.

**Why partitions by ID?** `uuidv7()` puts the time at the front of the ID, so [the order of the IDs is the order in time](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#unique-ids-across-many-machines). The table is cut into one piece for each day, along the IDs. An ID in a callback leads straight to its day, and a day that is over 30 days old disappears with one `DROP TABLE`, where deleting 30 million rows would take long and leave holes. (The database runs in UTC, so that a day means the same everywhere.) The claim looks only at yesterday, today and tomorrow, because nothing may live longer than a day.

This is `day.sql`, which finds the first ID of a day and makes the pieces:

```sql
CREATE FUNCTION first_id(day date) RETURNS uuid
LANGUAGE sql IMMUTABLE AS $$
  SELECT rpad(lpad(to_hex((extract(epoch FROM
    day::timestamp AT TIME ZONE 'UTC') * 1000)::bigint),
    12, '0'), 32, '0')::uuid
$$;
CREATE PROCEDURE make_day(day date) LANGUAGE plpgsql AS $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['notifications', 'deliveries'] LOOP
    EXECUTE format('CREATE TABLE IF NOT EXISTS %I PARTITION OF %I '
      'FOR VALUES FROM (%L) TO (%L)',
      t || to_char(day, '_YYYYMMDD'), t,
      first_id(day), first_id(day + 1));
  END LOOP;
END $$;
```

**Why a table for the keys?** A unique rule on a partitioned table must include the column that cuts it, so `(team, key)` would be unique only within a day. The keys stay for two days.

There is no Redis in this design. Every read has a primary key, and a copy of the choices would be one more place where an old choice can survive.

### Measure the tables

Start a database, and copy in the files of this chapter. `size.sql` fills the tables with 200,000 order messages and sends them all:

```sql
INSERT INTO request_keys
SELECT 'orders', gen_random_uuid()::text, sha256('body'), uuidv7()
FROM generate_series(1, 200000);
INSERT INTO notifications (team, user_id, kind, data, template)
SELECT 'orders', n, 'order_shipped', jsonb_build_object(
  'order', 'A-' || n, 'carrier', 'Quick Post',
  'track', 'https://track.example/' || md5(n::text)), 7
FROM generate_series(1, 200000) AS n;
INSERT INTO deliveries (notification_id, user_id, kind, channel, lane,
                        end_at)
SELECT id, user_id, kind, way, 'normal', now() + interval '1 day'
FROM notifications, unnest(ARRAY['push', 'email']) AS way;

UPDATE deliveries SET state = 'sending', attempt = 1,
  due_at = now() + interval '30 seconds';
UPDATE deliveries SET state = 'sent', company = 'A';
UPDATE deliveries SET state = 'delivered' WHERE channel = 'email';
VACUUM ANALYZE;

SELECT split_part(relid::regclass::text, '_2', 1) AS name,
       sum(n_live_tup) AS rows,
       round(sum(pg_total_relation_size(relid)) / sum(n_live_tup))
         AS bytes_each
FROM pg_stat_user_tables WHERE n_live_tup > 100000
GROUP BY 1 ORDER BY 1;
```

`fill.sql` prepares two million waiting offers:

```sql
TRUNCATE deliveries;
INSERT INTO deliveries (campaign_id, user_id, kind, channel, lane,
                        end_at)
SELECT 1, n, 'offer', 'push', 'bulk', now() + interval '4 hours'
FROM generate_series(1, 2000000) AS n;
VACUUM ANALYZE deliveries;
CHECKPOINT;
```

And `work.sql` is the claim [from above](https://sanoy24.github.io/system-design-academy-site/design-notifications/index.md#can-the-database-be-the-queue). `pgbench` runs it again and again:

```bash
docker run --name note-pg -e POSTGRES_PASSWORD=note \
  -p 127.0.0.1:47201:5432 -d postgres:18
docker cp . note-pg:/work
docker exec -w /work note-pg createdb -U postgres note
docker exec -w /work note-pg psql -U postgres -q note \
  -f tables.sql -f day.sql \
  -c "CALL make_day(current_date - 1)" \
  -c "CALL make_day(current_date)" \
  -c "CALL make_day(current_date + 1)"
docker exec -w /work note-pg psql -U postgres -q note -f size.sql
docker exec -w /work note-pg psql -U postgres -q note -f fill.sql
docker exec -w /work note-pg pgbench -U postgres -n \
  -c 8 -j 4 -T 10 -D n=100 -f work.sql note
```

(In PowerShell, write each command on one line. Give the database a few seconds to start before the third command.) The result of `size.sql`, in one run:

```text
     name      |  rows  | bytes_each
---------------+--------+------------
 deliveries    | 400000 |        614
 notifications | 200000 |        232
 request_keys  | 200000 |        224
```

The size of a delivery varies between runs, from about 540 to 620 bytes. This is the bad case, on purpose. Each row was written three or four times, and nothing was cleaned up in between, so the space of the old versions is included. In daily work PostgreSQL uses much of that space again. `pgbench` prints `tps`, the groups of 100 that were claimed and finished in a second.

### The jobs of the worker

| Job | How often | If it dies halfway |
|---|---|---|
| Make the offers of a campaign | Always, while one runs | Continues at the stored position |
| Make the pieces for the next days | Every hour, three days ahead | `IF NOT EXISTS`, so it can run again |
| Drop pieces older than 30 days | Every night | Runs again |
| Erase login codes whose minute is over | Every minute | Runs again |
| Delete keys and daily counts older than two days | Every hour | Runs again |
| Add up each campaign and day into a small table | Every hour, for the last two days | Writes the same sums again |

The two that erase:

```sql
UPDATE notifications SET data = data - 'code'
WHERE kind = 'login_code' AND data ? 'code'
  AND id >= (SELECT first_id(current_date - 1))
  AND uuid_extract_timestamp(id) < now() - interval '1 minute';
DELETE FROM request_keys
WHERE created_at < now() - interval '2 days';
```

The first uses the small index `codes_left`. The second reads the whole table of 4 GB, so once an hour is enough.

If the second job of the table fails for three days, no row has a place to go, and accepting stops at midnight. So an alarm says "tomorrow's piece is missing".

## Respect the person

A service could be perfect in all of this and still be hated. Five rules concern the person who gets the messages.

### Let them choose, and obey at once

The table `preferences` holds a row only for a choice that somebody made. Without one, the default of the kind applies. Whether that may be "yes" for offers is a question for a lawyer.

Offers need a way out inside the message itself. [RFC 8058](https://www.rfc-editor.org/rfc/rfc8058.html) describes **one-click unsubscribe** for email. Two header lines name an address:

```text
List-Unsubscribe: <https://notify.example/u/9f21c0.42.offer.email>
List-Unsubscribe-Post: List-Unsubscribe=One-Click
```

The mail program shows a button. When the reader presses it, their mail company sends a `POST` to that address, without cookies and without a login. So the address itself must say who and what, and must be signed so that nobody can unsubscribe others by changing a number.

Why a `POST`? Because [anti-spam software](https://www.rfc-editor.org/rfc/rfc8058.html) opens the links in a mail by itself, to look for fraud. If a plain `GET` unsubscribed people, a virus scanner would do it for thousands of them. A `GET` only shows a page with a button.

Gmail demands this for [marketing and promotional messages](https://support.google.com/a/answer/14229414) from senders of over 5,000 mails a day, and expects it to work within 48 hours. Yahoo gives [2 days](https://senders.yahooinc.com/best-practices/). We need a second, since the choice is read just before each offer is sent. Receipts and login codes need no such button.

### Let them sleep

An offer at three in the night costs you a customer. In the United States, marketing calls to homes [before 8 a.m. or after 9 p.m.](https://www.law.cornell.edu/cfr/text/47/64.1200) are forbidden, **local time at the place of the person called**. Take these hours as **quiet hours** for offers on every channel.

The trap is in "local". Store the name of a time zone, such as `America/New_York`, and never a number of hours, because the number changes twice a year. Let the database do the calendar:

```sql
CREATE FUNCTION waking_time(t timestamptz, zone text)
RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN here::time < '08:00' THEN here::date + time '08:00'
    WHEN here::time >= '21:00' THEN here::date + 1 + time '08:00'
    ELSE here
  END AT TIME ZONE zone
  FROM (SELECT t AT TIME ZONE zone AS here) AS clock
$$;
```

Three people, on 14 March 2027 at 02:30 in universal time (UTC). In New York the clocks change that night:

```text
       zone       |        local        |        send_at
------------------+---------------------+------------------------
 America/New_York | 2027-03-13 21:30:00 | 2027-03-14 12:00:00+00
 Asia/Tokyo       | 2027-03-14 11:30:00 | 2027-03-14 02:30:00+00
 Europe/Berlin    | 2027-03-14 03:30:00 | 2027-03-14 07:00:00+00
```

For New York, eight in the morning is 12:00 UTC on that day, and it was 13:00 the day before. A program that stored "minus four hours" in summer wakes people at seven all winter.

The result goes into `due_at`, when the offer is made and again when it is about to be sent. Two details: if the morning is after the end time, the offer expires, and that is right. And if everybody who waited becomes due at eight sharp, you have made a wave of your own, so add a random part of half an hour. Login codes and order messages ignore quiet hours.

### Do not send too many

Each team sends "only two a week". Eight teams make sixteen. Only this service sees them all, so the limit for a person belongs here: at most two offers a day.

"Count, then send" has the race that you know from [the rate limiter](https://sanoy24.github.io/system-design-academy-site/design-rate-limiter/index.md): two senders count 1, and both send. One statement does both:

```sql
INSERT INTO sent_today AS s (user_id, day, n)
VALUES ($1, current_date, 1)
ON CONFLICT (user_id, day) DO UPDATE SET n = s.n + 1
  WHERE s.n < 2
RETURNING n;
```

Run it three times for one user, and it returns 1, then 2, then no row. No row means `suppressed`, with the reason "daily limit". Do it only on the first attempt of a delivery, or a retry would count twice. If a crash comes between counting and sending, one offer too few is sent, which nobody will complain about.

Which two of sixteen offers should win? Teams can give each offer a value, and the service sends the best. [Uber built this](https://sanoy24.github.io/system-design-academy-site/design-notifications/index.md#in-real-systems).

### Write texts that cannot break

A **template** is the text with gaps: "Your order {order} has left with {carrier}." Teams change it on a page, without a release of anything.

- **Versions.** Each change is a new version, and a notification keeps the number that was current when it was accepted. So the data and the text always fit together.
- **Escaping.** `data` comes from users in the end. A person whose first name is `<a href=...>` must not put a link into your mail. In HTML, each value is [escaped](https://sanoy24.github.io/system-design-academy-site/security-basics/index.md). In an SMS, cut long values, or one text becomes four, and four are billed.

### Keep little, and not for long

This service knows everybody's phone number, and when they buy, sign in and move house. So:

- **The text is not stored**, only the template's number and the data, for 30 days. After that, only sums remain.
- **A login code is erased from `data`** when its end time has passed, and the API never shows it. Whoever can read codes can sign in as anybody.
- **Logs carry the ID** of a delivery, and never the text, the number or the token.
- **Deleting an account** removes the row in `people`, the addresses and the choices at once. The deliveries hold only a number that leads to nobody, and are gone after 30 days.

## Build it

The part that is most often wrong is the small set of rules around one row: claiming, late answers, reports in the wrong order. Here it is without a network, so that you can place each event where it hurts. Save this as `states.py`:

```python
import sqlite3

SEND_AGAIN = {"login_code": True, "order_shipped": True,
              "offer": False}
db = sqlite3.connect(":memory:", autocommit=True)
db.executescript("""
CREATE TABLE deliveries (id TEXT PRIMARY KEY, kind TEXT, state TEXT,
  due REAL, attempt INTEGER, maybe_sent INTEGER);""")


def add(name, kind):
    db.execute("INSERT INTO deliveries VALUES "
               "(?, ?, 'pending', 0, 0, 0)", (name, kind))


def change(name, sql, *values):
    """One statement. True if it changed the row."""
    done = db.execute(f"UPDATE deliveries SET {sql}", (*values, name))
    return done.rowcount == 1


def claim(name, now):
    """Returns the number of this attempt, or None."""
    row = db.execute(
        "SELECT kind, state FROM deliveries WHERE id = ? AND "
        "state IN ('pending', 'sending') AND due <= ?",
        (name, now)).fetchone()
    if row is None:
        return None
    kind, state = row
    if state == "sending" and not SEND_AGAIN[kind]:
        change(name, "state = 'unknown', maybe_sent = 1 WHERE id = ?")
        return None                    # its worker never came back
    db.execute("UPDATE deliveries SET state = 'sending', due = ?, "
               "attempt = attempt + 1, maybe_sent = maybe_sent OR ? "
               "WHERE id = ?", (now + 30, state == "sending", name))
    return db.execute("SELECT attempt FROM deliveries WHERE id = ?",
                      (name,)).fetchone()[0]


def accepted(name, attempt):
    return change(name, "state = 'sent' WHERE attempt = ? AND id = ? "
                  "AND state = 'sending'", attempt)


def callback(name):
    return change(name, "state = 'delivered' WHERE id = ? AND state "
                  "IN ('pending', 'sending', 'sent', 'unknown')")


def show(text, name):
    row = db.execute("SELECT state, attempt, maybe_sent FROM "
                     "deliveries WHERE id = ?", (name,)).fetchone()
    print(f"{text:38}{row[0]:10} attempt {row[1]}"
          f"{', maybe sent' * row[2]}")


add("order-1", "order_shipped")
slow = claim("order-1", now=0)         # this worker hangs for 40 s
print("a second worker, after 10 s:", claim("order-1", now=10))
second = claim("order-1", now=31)
show("another worker, after 31 s:", "order-1")
print("the slow worker's late answer counts:",
      accepted("order-1", slow))
print("the second worker's answer counts:",
      accepted("order-1", second))
show("in the end:", "order-1")

add("offer-1", "offer")
claim("offer-1", now=0)                # this worker dies
claim("offer-1", now=31)
print()
show("an offer whose worker died:", "offer-1")
callback("offer-1")
show("the company reports its arrival:", "offer-1")

add("code-1", "login_code")
n = claim("code-1", now=0)
callback("code-1")                     # faster than our own worker
print()
show("a report that came before the answer:", "code-1")
print("the answer changes it:", accepted("code-1", n))
print("the same report again changes it:", callback("code-1"))
```

```text
a second worker, after 10 s: None
another worker, after 31 s:           sending    attempt 2, maybe sent
the slow worker's late answer counts: False
the second worker's answer counts: True
in the end:                           sent       attempt 2, maybe sent

an offer whose worker died:           unknown    attempt 1, maybe sent
the company reports its arrival:      delivered  attempt 1, maybe sent

a report that came before the answer: delivered  attempt 1
the answer changes it: False
the same report again changes it: False
```

In the first story a worker hangs. After 10 seconds nobody else can have the delivery. After 31 seconds another worker takes it, with attempt 2 and the mark "maybe sent". Now the slow worker wakes up and wants to write its answer. `attempt = 1` is no longer true, so nothing happens. A number that only grows and that old holders cannot match is a [fencing token](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md).

Did the user get the message twice? Perhaps. Fencing protects **our table** from the slow worker. It cannot protect the phone. If calls regularly lasted longer than the lease, every answer would be dropped, and the message sent again and again. That is why a call may last at most 10 seconds and a lease 30.

The third story surprises most people. A report arrives while we still wait for the answer to our own call. If `callback` accepted only rows that are `sent`, it would be thrown away, and the message would stay `sent` for ever.

### The whole service

In the lab you build the service in Python, with SQLite and three unreliable companies that run on your own computer. You accept once, check just before sending, add lanes, retries, breakers and pools, and handle unknown outcomes, crashes and callbacks. Two things differ from the chapter. Offers also go by SMS there, so that they compete with codes, and only the email company knows keys.

*Lab for this chapter: https://sanoy24.github.io/system-design-academy-site/lab/notification-service/index.md*

## What it costs

`cost.py` uses list prices from 27 December 2026. An SMS inside the United States costs [$0.0083 at Twilio](https://www.twilio.com/en-us/sms/pricing/us), plus a fee of the mobile network between $0.0035 and $0.005, for which we take $0.0042. An email costs [$0.10 for a thousand](https://aws.amazon.com/ses/pricing/) at Amazon. FCM is [listed at no cost](https://firebase.google.com/pricing), and APNs sends no bill for a message. The machines are Amazon's in Virginia, from [its public price files](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/using-ppslong.html): eleven small ones with 2 processors, and a managed PostgreSQL on three machines with 8 processors each.

```python
HOURS, DAYS = 730, 30              # in a month
CODES, ORDERS, OFFERS = 0.3e6, 9.7e6, 10e6      # a day
texts = CODES * DAYS
emails = (ORDERS + OFFERS * 0.4) * DAYS
pushes = (ORDERS + OFFERS * 0.6) * DAYS

parts = {
    "SMS: 9 million at $0.0125": texts * (0.0083 + 0.0042),
    "email: 411 million at $0.0001": emails * 0.0001,
    "push: 471 million": 0,
    "3 API, 6 senders, 2 workers": 11 * 0.0725 * HOURS,
    "load balancer": 25,
    "database, 3 machines, 900 GB": 2.89 * HOURS + 3 * 900 * 0.115,
}
total = sum(parts.values())
for name, dollars in parts.items():
    print(f"{name:32}{dollars:9,.0f}  {dollars / total:4.0%}")
print(f"{'total, dollars a month':32}{total:9,.0f}")
asked = (CODES + ORDERS + OFFERS) * DAYS
print(f"for a million notifications: {total / asked * 1e6:,.0f}")

print("\nWhat would lower it, dollars a month:")
print(f"  half of the codes by push: {texts / 2 * 0.0125:,.0f}")
print(f"  order emails only for the 40% who did not open the push: "
      f"{ORDERS * DAYS * 0.6 * 0.0001:,.0f}")
```

```text
SMS: 9 million at $0.0125         112,500   72%
email: 411 million at $0.0001      41,100   26%
push: 471 million                       0    0%
3 API, 6 senders, 2 workers           582    0%
load balancer                          25    0%
database, 3 machines, 900 GB        2,420    2%
total, dollars a month            156,627
for a million notifications: 261

What would lower it, dollars a month:
  half of the codes by push: 56,250
  order emails only for the 40% who did not open the push: 17,460
```

Not included: people, support, logs, traffic, tax, and numbers and registrations for SMS. In other countries an SMS can cost ten times as much. Large senders negotiate.

Read it as a designer:

- **Login codes are 1% of the deliveries and 72% of the bill.** Everything that you build yourself is 2%.
- **So the cheapest message is the one that is not sent by SMS.** A user who has the app can get the code by push. Half of the codes moved saves $56,250 a month, 18 times the cost of all our machines. The American standards institute NIST also calls codes over the telephone network [restricted](https://pages.nist.gov/800-63-4/sp800-63b.html), because a number can be taken over. Best of all is a sign-in without codes, such as [passkeys](https://sanoy24.github.io/system-design-academy-site/auth/index.md).
- **No offers by SMS.** One campaign of 5 million would cost $62,500.
- **Two channels for one event cost money too.** Sending the order email only if the push was not opened saves $17,460. [It is a small change](https://sanoy24.github.io/system-design-academy-site/design-notifications/index.md#email-only-if-the-push-was-not-opened).
- **A bug can cost more than the whole system.** A loop that sends 10 codes a second to the wrong place burns $10,800 in a day. Limits on spending are part of the design.

### How much of it do you need?

| Size | Build | Leave out |
|---|---|---|
| **Start**, up to about 100,000 messages a day | One table in the database that you have, one sender inside your application, keys, end times, choices | Lanes, campaigns, a service of its own, second providers |
| **Growing**, several teams, first campaigns | Stages 3 to 5: lanes, places for each provider, the worker, callbacks | A second provider for email |
| **Large**, 10 times our brief | Shards by user, more senders | One table for all |

You can also buy all of this as a service, often the right choice for a small team. Keep the table of what you asked for, so that you can leave.

What must be right from the first day is small: one transaction, an end time for each kind, one place for choices, and signed unsubscribe addresses.

## Find the limits, then scale

**At 3 times the campaign**, 15 million in ten minutes, nothing of ours gives way first. FCM does. We would need 15,000 push messages a second and may send 10,000. Ask for more, weeks before. FCM also wants [a ramp from 0 to the full rate over at least 60 seconds](https://firebase.google.com/docs/cloud-messaging/scale-fcm), and no big sends within 2 minutes of a full quarter of an hour, when everybody else sends. The email company has a limit too, and the receivers distrust a sender that is suddenly three times as loud.

**Your own shop is also behind the campaign.** If 5% of five million people open the message in ten minutes, that is 417 visits a second to one page that was quiet before. Tell the team that runs the page, or slow the campaign down.

**At 10 times everything**, 90,000 changes of state a second and 5.5 TB for a month, one primary is no longer enough. Divide the tables by user over several databases, each with its own senders. Nothing joins two users, so the cut is clean. A campaign becomes one row in each shard. Before that, shorten the time that deliveries are kept, which is the cheapest way to a smaller database.

## When parts fail

| What fails | What people notice | Why, and what we do |
|---|---|---|
| Load balancer | Teams get no answer and repeat | A managed service in all zones |
| One API server | Nothing | The balancer removes it. Keys make the repeats safe |
| All API servers | No new messages | Stored ones are still sent. Callbacks come again later |
| Database primary | Nothing accepted or sent for about a minute | A standby takes over. Answers that senders hold are written afterwards |
| One standby | Nothing | The other one confirms |
| Both standbys | Nothing is accepted | No commit can finish. A person decides whether to go on without |
| One sender | Some codes 30 s late, perhaps twice | Leases end. About 290 messages are in doubt during a campaign |
| All senders | Everything waits | Codes expire. Start them, and the urgent lane goes first |
| Worker | A campaign stops growing | The spare takes the lock in the database and continues |
| Email company, slow or away | Offers late | The breaker opens. Orders go to the second company |
| SMS company | Some codes late or twice | Second company. Login page offers another way |
| Push service | Order news only by email | Nobody else can do it. Push waits, up to its end time |
| A zone | Nothing, or a minute without the primary | Four senders carry the ordinary load |

Three failures deserve more thought.

**The database dies while senders are calling.** They come back with answers and cannot write them. If they threw them away, every message would be sent again after the failover. So a sender keeps its answers and tries to write them, and after a pause all senders wait 5 seconds before they claim rows whose lease ran out. First the answers, then the new work.

**The provider says yes to everything and delivers nothing.** All calls succeed, no breaker opens, no error is logged. Examples: a blocked sender name, a network that swallows texts, an expired certificate. Only the callbacks show it. So watch the share of `delivered` for each company and country, and for codes the share that is used.

**A bad template** is accepted, sent and delivered, to two million people. Therefore a campaign starts with 1% and waits ten minutes.

## Run it every day

**Release a sender.** On the signal to stop, it claims nothing more, finishes its open calls, at most 10 seconds, writes the answers and ends. A sender that is simply killed leaves 290 doubts. Replace them one by one, and give the first a tenth of the traffic for ten minutes, watching the share of 4xx, because a sender that builds every request wrongly starts perfectly well.

**Count the connections.** Three API servers with 10 connections, six senders with 5, two workers with 2 are 64. PostgreSQL allows [typically 100](https://www.postgresql.org/docs/18/runtime-config-connection.html). A sender with 410 open calls needs 5 connections, because it talks to the database in groups and never while it waits for a provider.

**When the primary dies**, the steps are those of every PostgreSQL with standbys: notice, cut off the old one, promote the standby that is further ahead, point the others at it, open new connections. [The URL shortener](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#run-it-every-day) goes through them one by one. New here is the order afterwards: answers first, then expired leases, then new claims, urgent before all.

**After a restore from a backup, do not simply switch on the senders.** Every delivery that was sent since the backup is `pending` again. [Exercise 4](https://sanoy24.github.io/system-design-academy-site/design-notifications/index.md#4-the-restore) works out the steps. Practise them once a quarter, with providers that only pretend.

**Give each program little power.** The API server may add rows and set a state. It cannot change who gets a message:

```sql
GRANT SELECT, INSERT ON notifications, deliveries, request_keys
  TO api;
GRANT UPDATE (state, reason) ON deliveries TO api;
```

Only the senders hold the keys of the providers, in [a secret store](https://sanoy24.github.io/system-design-academy-site/security-basics/index.md#secrets). Whoever has them can write to every customer in your name.

## Know that it works

All machines can be healthy while nobody gets a message. Watch waiting time and arrivals before processors and memory. The values are examples for this design:

| Measure | Normal | Wake somebody when |
|---|---|---|
| Codes with the SMS company within 5 s | Over 99.9% | Below 99% for 5 minutes |
| Age of the oldest due message, urgent lane | Under 1 s | Over 10 s for 2 minutes |
| The same, normal lane | Under 5 s | Over 10 minutes |
| Codes that are used by somebody | About 80% | Falls by a quarter: fraud, or texts that do not arrive |
| Requests accepted | Over 99.95% | Below 99% for 5 minutes |
| A test message to our own phones, every 5 minutes on each channel | Arrives within 30 s | Two in a row missing |

**The age of the oldest message** is worth more than the number of waiting ones. A million waiting offers are normal in a campaign. One waiting code that is 20 seconds old is a fault. Measure it for each lane and each provider.

**What does 99.9% allow?** Of 9 million codes a month, 9,000 may be later than 5 seconds. One failover of a minute at the peak costs about 600 of them. A campaign in the wrong lane would use up everything in 15 minutes.

Look at these in working hours:

- **Share of `unknown`** for each provider. It should be close to zero. A rise means timeouts that are too short, or a provider in trouble.
- **Bounces and complaints**, for each campaign. Stop a campaign by itself when complaints pass 0.1%.
- **Money spent on SMS in the last hour**, for each country.
- **Age of the oldest open transaction** on the primary. [You saw why](https://sanoy24.github.io/system-design-academy-site/design-notifications/index.md#can-the-database-be-the-queue).

To follow one message, use its ID everywhere: in our logs, as the key of the provider, in the callbacks. When a customer says "I never got it", support should see the whole life of the message on one page.

## Security and abuse

This service can speak to every customer in the name of the company. For a thief that is worth more than most databases.

- **Fraud with SMS.** In **SMS pumping**, programs ask for login codes to be sent [to a range of numbers controlled by a specific mobile network operator](https://www.twilio.com/docs/verify/preventing-toll-fraud), who shares the income with the fraudster. You pay for every text. The sign is a rise of codes to one range or country, of which none is used. Allow only countries where you have customers. Limit codes for each number, user, network address and range of numbers, with the [limiter](https://sanoy24.github.io/system-design-academy-site/design-rate-limiter/index.md). This also protects a stranger whose number somebody types in a hundred times. Set a ceiling for each country and day that stops sending and wakes somebody.
- **A team's stolen key.** Each team may send only its own kinds, at its own rate. A campaign over 10,000 people needs a second person to approve it.
- **Links in texts.** Otherwise a fault in one team's page lets a stranger send a fraudulent link from your number. Only templates contain links, and only to your own domains.
- **False callbacks.** Without a check of the signature, anyone could mark all numbers as dead. Compare signatures in constant time, and accept a provider's word only for its own channel.
- **A changed address.** When an email address or a number changes, tell the **old** one. A thief who has taken over an account changes it first.

## Worked example: the email company has a bad hour

The second question of the brief: the email company answers slowly for an hour. What happens to everything else?

Take the worst case. It is the busiest hour, with 337 order messages a second on push and on email, and 10 login codes. At minute 0 every email call begins to take 8 seconds in place of 0.2. That is slow, but below our timeout of 10. At minute 10 a campaign starts, 3 million by push and 2 million by email. Save this as `hour.py`. It goes second by second through three designs:

```python
from collections import deque

SLOW = range(0, 3600)              # the email company's bad hour
BEGIN = 600                        # the campaign, ten minutes later
RATE = {("urgent", "sms"): 10, ("normal", "push"): 337,
        ("normal", "email"): 337}  # new deliveries a second
WAVE = {("bulk", "push"): 3_000_000, ("bulk", "email"): 2_000_000}
LIMIT = {"push": 9000, "email": 4000, "sms": 100, "email 2": 400}


def seconds(company, now):         # how long one call takes
    if company == "email" and now in SLOW:
        return 8
    return {"push": 0.1, "sms": 0.3}.get(company, 0.2)


def run(pools, second_company=False):
    """pools: name -> (places, the most that bulk may use)"""
    lines = {name: deque() for name in (*RATE, *WAVE)}
    free = {name: size for name, (size, _) in pools.items()}
    bulk_now = dict.fromkeys(pools, 0)
    back, waited, last = {}, dict.fromkeys(lines, 0), {}

    def serve(name, now, left, limit):
        """Sends what it can from the front. False: no more now."""
        lane, to = name
        pool = to if to in pools else "all"
        if second_company and to == "email" and 10 <= now < 3600:
            if lane == "bulk":     # the breaker is open, offers wait
                return False
            to = "email 2"
        call, room = seconds(to, now), left[pool]
        if lane == "bulk":
            room = min(room, pools[pool][1] - bulk_now[pool])
        born, size = lines[name][0]
        n = min(int(room / min(call, 1)), limit[to], size)
        if n < 1:
            return False
        limit[to] -= n
        left[pool] -= n * min(call, 1)
        if call >= 1:              # these places stay taken
            free[pool] -= n
            bulk_now[pool] += n * (lane == "bulk")
            back.setdefault(now + call, []).append((pool, lane, n))
        waited[name], last[name] = max(waited[name], now - born), now
        lines[name][0][1] -= n
        if n == size:
            lines[name].popleft()
        return True

    for now in range(3 * 3600):
        arriving = RATE | WAVE if now == BEGIN else RATE
        for name, n in arriving.items():
            lines[name].append([now, n])
        for pool, lane, n in back.pop(now, ()):
            free[pool] += n
            bulk_now[pool] -= n * (lane == "bulk")
        left, limit = dict(free), dict(LIMIT)
        for lane in ("urgent", "normal", "bulk"):
            names = {name for name in lines if name[0] == lane}
            while names := {name for name in names if lines[name]}:
                oldest = min(names, key=lambda x: (lines[x][0], x))
                if not serve(oldest, now, left, limit):
                    names.discard(oldest)
    return waited, last


def span(seconds):
    if seconds < 100:
        return f"{seconds} s"
    return f"{seconds / 60:.0f} min"


def show(title, result):
    waited, last = result
    print(title)
    print("  longest wait:  ", ", ".join(
        f"{what} {span(waited[name])}" for what, name in
        zip(("login code", "order push", "order email"), RATE)))
    print("  campaign done: ", ", ".join(
        f"{name[1]} after {span(last[name] - BEGIN)}"
        for name in WAVE))


own = {"push": (1200, 900), "email": (1200, 900), "sms": (60, 0)}
show("One pool of 2,460 for all companies",
     run({"all": (2460, 2460)}))
show("A pool for each company", run(own))
show("A breaker and a second email company as well", run(own, True))
```

```text
One pool of 2,460 for all companies
  longest wait:   login code 0 s, order push 6 min, order email 6 min
  campaign done:  push after 56 min, email after 60 min
A pool for each company
  longest wait:   login code 0 s, order push 0 s, order email 33 min
  campaign done:  push after 6 min, email after 62 min
A breaker and a second email company as well
  longest wait:   login code 0 s, order push 0 s, order email 5 s
  campaign done:  push after 6 min, email after 59 min
```

**One pool for all.** 2,460 places with calls of 8 seconds let 307 emails a second through, and 337 come in. The orders cannot keep up, and because push and email share the places, **push messages wait six minutes for a problem of the email company**. The push half of the campaign needs 56 minutes and not 6. Login codes are safe here only because their lane goes first and places become free all the time. With calls of 30 seconds they would wait too, as `lanes.py` showed.

**A pool for each company.** Push and SMS notice nothing at all. That is the answer to the brief's question, and it costs three numbers in a configuration. Email itself is worse off now: 1,200 places at 8 seconds are 150 a second. The line grows by 187 a second, to 673,000 after the hour, and an order email waits up to 33 minutes. Then the company is well again. 4,000 a second go out, the orders are through after 3 minutes, and the offers 9 minutes later.

**A breaker and a second company.** The breaker sees that most calls take over 2 seconds, and opens. Order emails go to the second company, 337 of the 400 a second that we agreed on. Nobody waits longer than the 5 seconds at the beginning. Offers wait for the first company and are finished 59 minutes after the start of the campaign. Their end time is 4 hours, so none is lost.

**What should wait and what should expire?** Look at the table of kinds once more. A login code never uses email here. An order message is still useful after an hour. An offer "for the next hour only" is not, and its team should have set the end time to an hour. Then two million offers expire, and the report to the marketing team says so.

**Why not send the offers through the second company too?** It has agreed to 400 a second and knows us from 5% of the ordinary mail. Two million offers would take 83 minutes at that speed, longer than waiting. Faster, and to the receivers it looks like fraud.

**What if the calls had taken 12 seconds and not 8?** Then each one runs into our timeout, and the outcome is unknown. The mail was probably sent. An order message would be sent again and again, and one customer could get five. So a missing answer from email is followed by a wait of 15 minutes before the retry, which gives the report from the company time to arrive and settle it.

**Decision:** separate pools from the first campaign on. The second email company comes when 33 minutes for an order email are too long for the business. For login codes, a second SMS company is worth it from the start.

## Extend the design

Three wishes come up in almost every discussion of this system.

### Ten likes, one message

"Ana likes your photo." "Ben likes your photo." After the tenth push in five minutes, people turn the app off. A **digest** collects what belongs together and sends one message: "Ana, Ben and 8 others like your photo".

A new small table holds what is being collected. The first like opens a digest and sets the time when it closes. The next ones only add a name:

```sql
CREATE TABLE open_digests (
  user_id   bigint,
  kind      text,
  items     jsonb NOT NULL,
  closes_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, kind)
);

INSERT INTO open_digests AS d
VALUES ($1, 'like', jsonb_build_array($2::text),
        now() + interval '10 minutes')
ON CONFLICT (user_id, kind) DO UPDATE
  SET items = d.items || excluded.items;
```

Every second the worker closes what is due. Closing and making the notification are one statement, so a crash can neither lose a like nor send one twice:

```sql
WITH closed AS (
  DELETE FROM open_digests WHERE closes_at <= now() RETURNING *
), asked AS (
  INSERT INTO notifications (team, user_id, kind, data, template)
  SELECT 'social', user_id, kind,
         jsonb_build_object('names', items), 3
  FROM closed RETURNING id, user_id, kind
)
INSERT INTO deliveries (notification_id, user_id, kind, channel,
                        lane, end_at)
SELECT id, user_id, kind, 'push', 'normal',
       now() + interval '24 hours'
FROM asked;
```

A like that arrives in the same moment either gets in before the delete, or waits for it and opens a new digest. The senders do not change at all. The price is that the first like is seen ten minutes later.

### Messages inside the app

The bell with a red number shows the messages of the last weeks. Nearly everything for it exists already: `notifications` holds user, kind and data. Add an index on `(user_id, id DESC)` and a small table with the ID up to which each person has read. "Unread" is then the number of newer rows, up to 99, and nobody writes a "read" mark into thirty rows.

If the app is open, [server-sent events](https://sanoy24.github.io/system-design-academy-site/realtime/index.md) can tell it to look again. What the phone threw away can still be found here.

### Email only if the push was not opened

Sending both at once is simple and annoying. Better is: push now, and an email after an hour if nobody has opened the push.

Make both deliveries at the start, in the same transaction, and give the email a `due_at` one hour later. When the app is opened from the push, it tells our API, and that ends the email:

```sql
UPDATE deliveries SET state = 'suppressed', reason = 'push opened'
WHERE notification_id = $1 AND channel = 'email'
  AND state = 'pending';
```

No timer and no new part is needed. The planned email is a row like any other, and it survives every crash. If the "opened" comes after the email was claimed, no row changes, and the user gets both. This cuts the emails for orders by 60% if 60% open the push, the $17,460 from the bill.

## Other designs you will meet

**A topic in Kafka for each channel and priority.** API servers write to `email-urgent`, `email-bulk` and so on, and groups of consumers call the providers. This is the most common drawing, and right at ten times our size or when the company lives on Kafka already. Know what it adds. A consumer reads a partition in order, so one message that must be tried again in 10 minutes needs [extra topics for retries](https://sanoy24.github.io/system-design-academy-site/failure-handling/index.md). "Stop the campaign" cannot remove what is already in the topic, so each consumer has to look up the campaign all the same. And the database stays.

**A service for each channel.** Push, email and SMS become three programs with three teams. The walls between them are then very strong. For one team, places for each provider inside one program do the same, and there is one set of rules for end times, choices and retries, not three that drift apart.

**A list in Redis.** Pushing to a list and popping from it is fast, and many job libraries work like this. But a message that is popped is gone from the list, so a crash loses it unless you use a [second list or streams](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md). Redis also answers before the data is safe on disk, with [its usual settings](https://sanoy24.github.io/system-design-academy-site/redis/index.md). For offers that may be fine. For something that we answered with 202 it is not.

**Topics of the push service.** With FCM an app can subscribe to `sale-news`, and one call reaches all subscribers. For the result of a football match this is perfect: everybody gets the same thing, at once. For offers we need choices, quiet hours and limits for each person, and the provider knows none of them.

**Everything in the calling teams.** Each team sends by itself, and no central service can fail. But nobody can count two offers a day across eight teams, and "turn off" is built eight times. The need for **one** place that knows the person is the real reason for this service.

## Questions a reviewer will ask

Answer each aloud before you open it.

<details><summary>Why is the queue in PostgreSQL? Everybody knows that a database is not a queue.</summary>

Because the numbers allow it: 9,000 deliveries a second are needed, and claiming in groups of 100 gave over twice that on a laptop. In return, storing the request and putting it in line are one commit. The saying is true for one commit per message, and for long open transactions. We avoid the first and watch the second.

</details>

<details><summary>Your lease is 30 seconds. What if a sender stops for a minute and then goes on?</summary>

Its deliveries were taken over by others. When it wakes up, its answers are refused, because the attempt number has moved on. But calls that it had prepared may still go out, and then users get a second message. To make this rarer, a sender compares its own clock with the start of the lease just before each call, and drops the call if 15 seconds have passed. Rarer is not never.

</details>

<details><summary>How do you know that messages arrive, and not only that they were accepted?</summary>

From callbacks, from a test phone and test mailbox for each provider, and from what people do: the share of codes that somebody types in. The last one is the most honest. Push tells the least. For Apple's phones we learn that the service accepted it, and only the app itself can report that it was opened.

</details>

<details><summary>What do you do about a user with three phones?</summary>

Three living tokens, so three push deliveries, each with its own token, state and end. One row for all three would raise the question what `failed` means when one of three tokens is dead. When one is opened, the app can clear the other two. The unique key at the provider is then the delivery and not the notification. Our estimate counted one phone for each person, so multiply the push numbers by your real average.

</details>

<details><summary>What is the weakest point of your design?</summary>

The database primary. Everything goes through it, and a failover costs a minute in which no code is sent. We accept that, because the login page can offer another way. If the business cannot, codes get a small path of their own: a separate database and senders that do nothing else. The second weak point is outside: for phones there is one push service each, and nobody can replace it.

</details>

## Trade-offs

| Decision | Instead of | Because | Redesign when |
|---|---|---|---|
| 202 after a commit | Wait for the provider | Teams do not hang with it | A caller must know the outcome at once |
| PostgreSQL as the line | Broker and outbox | One commit, 9,000 a second in groups | One primary cannot write it all |
| Lanes, and places kept free | One line, or priority alone | A code waits 500 s, or 30 s | Never, only the numbers change |
| Places and a breaker for each provider | One pool | Push waits 6 minutes for email | You have one provider |
| Send again when in doubt, except offers | One rule for all | A lost code hurts, a double offer annoys | All providers accept keys |
| A second email company for orders | Wait | 33 minutes for an order email | An hour's delay is acceptable |

When is none of this needed? If one application sends a few thousand emails a day, call the provider from a job queue in that application, with a key and an end time.

## In real systems

**Duolingo** showed a five-second advertisement during the Super Bowl of 2024 and [sent 4 million push notifications in the same break](https://www.infoq.com/news/2024/04/qcon-london-duolingo-super-bowl/), 95% within 3.9 seconds and 99% within 5.7. A normal campaign path could not do it: their largest push before had gone to [500,000 learners in 60 seconds](https://blog.duolingo.com/super-bowl-commercial-2024), and it caused a few crashes. The answer was preparation. The list of people and devices was uploaded before, 5,000 workers were started hours ahead, the data was loaded into memory, and rehearsals began with a million users. A queue that removes duplicates stood at the entrance, so that the button worked only once.

**Netflix** tells its devices about changes with a system called RENO. It [segments incoming events by priority and routes them to priority-specific queues](https://www.infoq.com/news/2022/03/netflix-reno) with a separate group of machines behind each, so that one can fail without its neighbours. Events that are older than a limit are not processed.

**Uber** found that teams sent push messages to the same person [within minutes and hours of each other](https://www.uber.com/en-US/blog/how-uber-optimizes-push-notifications-using-ml/), some of which contradicted each other. It built one gateway that keeps each person's marketing messages in an inbox and decides when to send which, with an end time, a time window and a limit for each day. What does not fit is dropped, the least valuable first.

**37signals**, the makers of the email service HEY, moved their background jobs from Redis into a relational database with `SKIP LOCKED`. When they published the library, it ran [about a third of roughly 18 million jobs a day](https://dev.37signals.com/introducing-solid-queue/). They name simple operation as the main gain. Their design keeps the table that workers ask as small as possible, which is what our partial index is for.

## Common mistakes

**Calling the provider inside the transaction of the order.** The provider's slowness then holds database locks, and a rollback cannot take back an SMS.

**A priority without places kept free.** It passes every test with a fast provider and fails on the day when calls hang.

**A new key for every try.** The provider sees a new message each time, and the key protects nobody.

**Checking choices only on arrival.** The offer waits for ten minutes, and the user who turned offers off in the fifth still gets it.

**Calling a timeout "failed".** The team reads "failed", sends a new request, and the user has two messages.

**No end time.** After an outage of an hour, the system first sends an hour of dead login codes.

## Exercises

### 1. A larger campaign

The brief changes: 12 million in ten minutes, 60% push. How many push and email calls a second is that, with the ordinary load? Which limit stops you first, and how many places does each provider need?

<details><summary>Solution</summary>

12 million in 600 seconds are 20,000 a second: 12,000 push and 8,000 email. With 337 orders each: 12,337 and 8,337. FCM's 10,000 a second stops push, and our agreement of 4,000 stops email, more than twice over. Places: 12,337 × 0.1 = 1,234 for push, just over our 1,200, and 8,337 × 0.2 = 1,667 for email.

Places are cheap to add, and limits take weeks to raise. At today's limits (9,000 and 4,000) the campaign needs 7.2 million / 8,663 = 14 minutes for push and 4.8 million / 3,663 = 22 minutes for email. Perhaps that is good enough.

</details>

### 2. Take the key away

In `duplicates.py`, let the provider get a new key for each call: give `send` in part 2 a counter and call `provider.send(f"d1-{count}")` with a number that grows. Predict the line "send again with a key", then run it.

<details><summary>Solution</summary>

The line becomes 1, 2, 1, the same as "send again". The provider remembers a key that never comes back. A key must name the **message** and not the **attempt**, so it is made once, when the delivery is stored, and stays the same through all retries and all senders. The ID of the delivery is such a name.

</details>

### 3. How many workers must stay free?

In `lanes.py`, codes come at 10 a second and take 0.3 seconds each. Calculate how many workers they keep busy on average. Then set `RESERVED` to 1, 3 and 6 and look at the last line. Why is the average not enough?

<details><summary>Solution</summary>

10 × 0.3 = 3 on average. With 1 kept free, the worst wait is 20.5 seconds, with 3 it is 3.4, and with 6 it is 0.2. While the offers hang, the kept workers are alone with the codes. With 1 they can do 3.3 a second and 10 come in, so the line grows until other workers return. With exactly 3 there is no room for a busy moment, and codes do not come evenly. Take two or three times the average.

</details>

### 4. The restore

The database was lost at 14:40. The backup brings it back to 14:00. In between, a campaign sent 2 million offers, and 8,000 codes and 540,000 order messages went out. Write the steps before you start the senders. Who gets something twice, and who gets nothing?

<details><summary>Solution</summary>

1. Keep the API and the senders stopped.
2. Codes: do nothing. They have expired.
3. Offers: set the campaign to `stopped`. Its position is that of 14:00, so continuing would send again to everybody who was reached after that. Ask the push and the email company for what they sent with this campaign's name, move the position, then continue. If they cannot tell, leave it.
4. Orders due before 14:40: mark them `unknown`. Callbacks and the companies' lists settle most.
5. Orders accepted after 14:00 are **not in the database at all**, though we said 202. The teams' own systems still know them. Ask the order team to send everything since 14:00 again, with the same keys. Those that we had already sent go out twice, because the keys of these 40 minutes are lost as well.
6. Start the API, then the senders, with bulk switched off for the first quarter of an hour.

The lesson is in step 5. After a restore, "never lost" depends on callers who can repeat, with a key that belongs to the event and not to the moment.

</details>

## Check your understanding

```quiz
? A team's request gets a 503 from your service. The team does not know whether the notification was stored. What should it do?
% Scenario
- Ask for the status with the ID before trying again :: It has no ID. That would have been in the answer that never came.
- Send the request again with a new key, so that it is not refused :: If the first one was stored, the user gets two messages.
+ Send the same request again with the same key :: Yes. If it was stored, the key finds it. If not, it is stored now.
- Send the message itself, directly to the provider :: Then nobody checks the user's choices, and a stored request goes out as well.
@ idempotency keys

? Your service has an urgent lane, and all workers may take from all lanes. Login codes wait 30 seconds when the push service hangs. Why?
% Debugging
! What is every worker doing at that moment?
+ Every worker holds an offer, and nobody is free to look at the urgent lane :: Yes. Priority chooses the next message. It does not end a call that is already open.
- The urgent lane is empty, because codes were put into the wrong lane :: Then they would also wait behind the offers on ordinary days.
- The lease of the codes has to run out first :: Codes that nobody has claimed have no lease.
- The database gives rows of the bulk lane first when they are older :: The claim asks for one lane at a time, the urgent one first.
@ lanes

? A sender calls the SMS company and gets no answer within 10 seconds. The company does not support keys. The message is a login code. What is right?
- Mark it as failed, because no answer means that it was not sent :: No answer means that you do not know. It was often sent.
+ Send the same code once more if its minute is not over :: Yes. Two equal codes harm nobody, and a missing one locks the user out.
- Mark it as unknown and never send it again :: That is the rule for offers. Here the user is waiting.
- Wait for the callback, however long it takes :: The code is useless after 60 seconds.
@ unknown outcomes

? Why does the worker store the position of a campaign in the same transaction as the offers?
- So that the offers can be sent before the transaction ends :: Nobody can see the offers before the commit.
- Because a transaction with two tables is faster than two transactions :: Speed is a small bonus. It is not the reason.
- So that no other worker can run at the same time :: The lock on the campaign's row does that.
+ So that a crash cannot leave offers without the position, or the position without offers :: Yes. Otherwise the next worker would make 1,000 offers twice, or leave out 1,000 people.
@ campaigns

? The claim of due rows gets slower and slower during a campaign, although fewer rows are waiting. The processors of the database are busy. What do you look for first?
% Debugging
! What stops PostgreSQL from removing old versions of rows?
- A missing index on the state of the delivery :: The claim was fast ten minutes ago with the same index.
+ A transaction that somebody left open :: Yes. While it is open, old versions of the changed rows cannot be removed, and each claim steps over them.
- Too many senders that wait for each other's locks :: SKIP LOCKED passes over locked rows without waiting.
- Partitions that have not been dropped yet :: The claim looks only at the last days, and old partitions have no waiting rows.
@ database as a queue

? APNs answered 200 for a push message, and the user says that nothing arrived. Name two ways in which both can be true.
= 200 means that Apple's service accepted the message. The phone may be off or without a connection, and the message is kept only until its end time. While the phone was away, a newer message of the same app may have replaced it, because only one is stored for each app. Or the user has switched off notifications for the app in the phone's settings. The message should also be found inside the app.
@ push

? An email company answers each call in 8 seconds for an hour. You have 1,200 places for email, and 337 order emails arrive each second. What happens?
% Scenario
- Nothing, because 8 seconds are below the timeout of 10 :: No call fails, but each one blocks a place 40 times longer than usual.
- The calls run into the timeout and are sent twice :: They end before the timeout, so each has a clear answer.
+ 150 go out in a second, and the line grows by 187 :: Yes. 1,200 / 8 = 150. After an hour 673,000 are waiting.
- The breaker sends all of them back to the teams :: The teams got their 202 long ago. The messages wait in the table.
@ slow providers

? Your unsubscribe link works with a plain GET. After a campaign to a large company's staff, 9,000 people are unsubscribed within a minute. What happened?
% Debugging
- The campaign was so bad that everybody left :: 9,000 people do not read and click within one minute.
- Somebody guessed the signed addresses :: Signed addresses cannot be guessed, and nobody would need 9,000 of them.
- The mail program sent the one-click POST by itself :: A mail program must not send it without the user's wish.
+ The company's mail scanner opened every link :: Yes. Scanners fetch links to look for fraud. Only a POST may act.
@ unsubscribing

? A callback says "delivered" for a delivery that is still "sending" in your table. What should the program do?
- Refuse it with 409, so that the provider sends it again later :: It would come back, but there is no reason to refuse a true report.
- Ignore it, because only "sent" can become "delivered" :: The report would be lost, and the row would stay "sent" for ever.
+ Store "delivered", and let the sender's own late answer change nothing :: Yes. The report was faster than the answer. A state never moves backwards.
- Store "sent" first and "delivered" a second later :: The step in between has no use, and a crash could stop there.
@ callbacks
```

## Summary

- A notification service accepts wishes and fulfils them later. **202** is a promise, so it is given only after one **transaction** has stored the key, the notification and its deliveries.
- **Lanes** decide what goes next, and **places kept free** make sure that somebody is there to take it. A campaign needs both to stay out of the way of login codes.
- Each **provider** has its own places and its own **breaker**. A slow company then harms only its own channel.
- Between the call and the written result lies a gap that no design closes. The provider's **key** helps, otherwise the **kind** decides: codes and orders again, offers never. `unknown` is an honest state.
- An **end time** for each message throws the useless away, and lets the system recover from an outage in the right order.
- The database can be the line: `SKIP LOCKED`, a **lease** in `due_at`, a partial index, and groups. Its enemy is the transaction that somebody left open.
- "Accepted" is not "arrived". **Callbacks**, dead addresses and complaints flow back and change what is sent next.
- Choices, quiet hours and limits are checked **just before sending**. And at list prices, 1% of the messages, the SMS codes, make up most of the bill.

Our messages were a line of text, and other companies carried them. What if people hand you the bytes themselves, three megabytes at a time, two million times a day, and each photo is then looked at from all over the world? That is [image hosting](https://sanoy24.github.io/system-design-academy-site/design-image-hosting/index.md).

## Mastery checklist

```checklist
I can explain how a push message reaches a phone, and three ways in which "accepted" does not mean "seen".
I can show with numbers why priority alone does not protect login codes from slow calls.
I can name every place where a crash loses or repeats a message, and what prevents or decides each.
I can explain why no design can send exactly once without help from the provider.
I can claim work from a table with SKIP LOCKED and a lease, and say what an open transaction does to it.
I can make a campaign of millions that continues after a crash and stops when told.
I can calculate how a line grows while a provider is slow, and when it is empty again.
I can build unsubscribing, quiet hours and a daily limit without a race or a wrong time zone.
I can handle callbacks that repeat, arrive early or carry a wrong signature.
I can estimate the monthly cost, name the largest line, and say what it changes in the design.
I can bring the service back after a restore without sending everything again.
```
