# Design: Chat, Then WhatsApp Scale

> Design a chat app step by step: message order, lost messages, presence, read ticks, sharding, end-to-end encryption, and what changes at WhatsApp scale.

Source: https://sanoy24.github.io/system-design-academy-site/design-messaging/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> A fast message may get lost. Number the messages of each chat, and every phone can find out what it missed.

Ana is on a train and writes to a group: "Shall we meet?" The train enters a tunnel. Ben answers, Cem answers, somebody else leaves the group. Ana's phone has sent the message and has heard nothing back. Did it arrive? Should the phone send it again, and will the group then read it twice?

Two minutes later the train comes out of the tunnel. Ana's phone has a new connection, to another server than before. It must now find out what it missed, including the very last message, about which nobody will ever tell it again. And all five phones must show the same conversation in the same order.

A chat system is the answer to one question: **what does each phone do when it is not sure?** We design it for ten million people, and then at the size of WhatsApp.

## What you will learn

By the end of this chapter you should be able to:

- Say what "in order" means in a group, who decides it, and prove that a row lock keeps the promise.
- Bring a message from one server to another in milliseconds, and still lose nothing when that path fails.
- Make a phone that finds every message it missed, also the last one, and never shows one twice.
- Price presence, "typing" and the ticks, and cut each to a size that you can pay for.
- Say what each part of the system receives in the ten seconds after a server with 50,000 connections dies.
- Store chat history so that a unique rule, an archive and a delete work together.
- Explain what end-to-end encryption changes in a design, and what the server still sees.

You need [real-time communication](https://sanoy24.github.io/system-design-academy-site/realtime/index.md), [notifications](https://sanoy24.github.io/system-design-academy-site/design-notifications/index.md), [specialized databases](https://sanoy24.github.io/system-design-academy-site/specialized-databases/index.md) and [authentication](https://sanoy24.github.io/system-design-academy-site/auth/index.md). When an older idea returns, this chapter says in a sentence what it is.

## Start with a shared notebook

A small club has a notebook on a table. Whoever wants to say something writes it on the next free line. Lines are numbered. There is one pen, so two people cannot write on the same line, and nobody asks whose watch is right: the line decides.

Members who are in the room are called over: "Look, a new line!" Sometimes they do not hear it. That does no harm, because each member remembers the last line they have read. When they come by, they read on from there.

The comparison breaks in two places. Our members are never in the room: each one has a copy at home, on several phones, and we must keep the copies equal. And one notebook has one table, while we have hundreds of millions of notebooks. That second difference is good news. **Two notebooks never need the same pen**, so order costs us almost nothing, as long as we promise it only inside one chat.

## Your turn first

Take 30 to 45 minutes with the problem before you read on. The three questions of the brief are the ones that divide good designs from weak ones.

*Try this design yourself first: https://sanoy24.github.io/system-design-academy-site/design/#chat*

## Understand the problem

The request is: "People write to each other and in groups of up to 200. Messages arrive at once if the other person is online, and wait for them if not." The brief adds the numbers: 10 million people a day with 40 messages each, 1.5 million connected at once, several devices for each person, and history for as long as the account exists.

| Question | Answer we assume | What it changes |
|---|---|---|
| In which order do people see messages? | The same order for everybody in one chat | One place decides, for each chat |
| What does one tick promise? | The message is stored and will not be lost | We answer after the commit, on two machines |
| Does a new device see old messages? | Yes, all of them | The server keeps the history, not the phone |
| What does a new member of a group see? | Only what is written after they joined | Reading needs a rule for each member |
| Can we read the messages? | Yes, for now. They are encrypted on the way and on our disks | Search and previews are possible. [Later](https://sanoy24.github.io/system-design-academy-site/design-messaging/index.md#what-if-we-must-not-be-able-to-read-the-messages) we take this away |
| May "online" be wrong for a while? | Yes, up to 90 seconds | Presence may live in memory only |

**Functional requirements**: write to one person or a group, on several devices; see everything that was missed; edit and delete; ticks for "received" and "read"; "online" and "typing"; a notification for people who are away.

**Non-functional requirements:**

- **A message with a tick is never lost**, and never shown twice.
- **Under half a second** from one phone to another, when both are connected.
- **Sending works 99.95% of the time.** That is 22 minutes of failure in a month.
- **Whatever breaks, all devices end with the same chat**, normally within five minutes after they are connected again.

Out of scope: calls, a list of people to follow, channels with a million readers. A feed is [the next design](https://sanoy24.github.io/system-design-academy-site/design-social-feed/index.md). Photos go straight to object storage with a signed address, [as in the last chapter](https://sanoy24.github.io/system-design-academy-site/design-image-hosting/index.md#define-the-api), and the message carries only the key of the file.

### Words

| Word | Meaning here |
|---|---|
| **Entry** | One line in the log of a chat: a message, an edit, a delete, a join or a leave |
| **`seq`** | The number of an entry in its chat: 1, 2, 3, without gaps |
| **Position** | The highest `seq` up to which a device has everything |
| **Head** | The highest `seq` that exists in a chat |
| **Gateway** | A server that holds WebSockets and little else |
| **Registry** | Who is connected to which gateway, in Redis |
| **Fast path** | The direct way from a chat server to the gateways of the others |
| **Mark** | How far a person has received, or read, in one chat |

An edit and a delete are entries too. So a phone that is behind learns of them in the same way as of messages, and we need no second mechanism.

## Estimate the size

`size.py` does the arithmetic. Four of its inputs are ours, not from the brief: the peak is 3 times the average, one message in five goes to a group with 20 other members, a phone keeps 30 active chats, and a person opens the app 20 times a day.

```python
DAY, PEAK = 86_400, 3
PEOPLE, EACH, CONNECTED = 10e6, 40, 1.5e6
RECEIVERS = 0.8 * 1 + 0.2 * 20           # 1 message in 5 to a group
GATEWAYS, SHARDS, ENTRY = 48, 16, 291    # bytes, measured below


def show(name, value, unit="a second"):
    print(f"{name:47}{value:>10,.0f} {unit}")


sent = PEOPLE * EACH / DAY
show("messages sent, average", sent)
show("messages sent, peak", sent * PEAK)
show("copies for other people, peak", sent * PEAK * RECEIVERS)
print()
show("connections that say 'I am here', every 30 s", CONNECTED / 30)
checks = CONNECTED / 300
show("phones that compare positions, every 5 minutes", checks)
show("  chats in these questions, 30 for each phone", checks * 30)
print()
marks = sent * PEAK * (RECEIVERS + 1)    # the author's devices too
batches = GATEWAYS * SHARDS / 2
show("marks one by one, received and read: commits", 2 * marks)
show("marks in batches of 2 s: commits", batches)
show("  rows in each batch, at most", marks / batches, "")
print()
changes = PEOPLE * 20 * 2 / DAY         # opens the app 20 times a day
show("people who come or go", changes)
show("tell 100 contacts: lookups", changes * 100)
show("  notices", changes * 100 * CONNECTED / PEOPLE)
watching = CONNECTED / 3                 # have a chat on the screen
show("tell only those who look: lookups", watching / 30)
show("  notices", changes * watching / PEOPLE)
print()
rows = PEOPLE * EACH * 105               # a row lives about 105 days
show("entries in the database, billions", rows / 1e9, "")
for shards in (4, 8, 16, 32):
    show(f"with {shards:2} shards, in each",
         rows * ENTRY / shards / 1e9, "GB")
```

```text
messages sent, average                              4,630 a second
messages sent, peak                                13,889 a second
copies for other people, peak                      66,667 a second

connections that say 'I am here', every 30 s       50,000 a second
phones that compare positions, every 5 minutes      5,000 a second
  chats in these questions, 30 for each phone     150,000 a second

marks one by one, received and read: commits      161,111 a second
marks in batches of 2 s: commits                      384 a second
  rows in each batch, at most                         210 

people who come or go                               4,630 a second
tell 100 contacts: lookups                        462,963 a second
  notices                                          69,444 a second
tell only those who look: lookups                  16,667 a second
  notices                                             231 a second

entries in the database, billions                      42 
with  4 shards, in each                             3,056 GB
with  8 shards, in each                             1,528 GB
with 16 shards, in each                               764 GB
with 32 shards, in each                               382 GB
```

Read it as a designer:

- **Messages are few.** 13,900 a second is work for a handful of machines. Everything around them is larger.
- **One message has 4.8 receivers.** The copies are 67,000 a second at the peak.
- **The safety net is louder than the messages.** Phones that ask "did I miss something?" bring 150,000 chats a second. We will see that the database can carry it, but it must be planned.
- **Marks would be the largest load of all**, 161,000 commits a second for grey and blue ticks. Collected for 2 seconds they become 384. The rows are still up to 80,600 a second.
- **Presence for everybody costs more than the chat.** 463,000 lookups a second, on average, to tell people something that they mostly do not look at. For those who look, 17,000 are enough.
- **Entries of 105 days are 12 TB.** That does not fit on one machine, and it decides the number of shards. Why 105 days, and why not all of them? See [the archiver](https://sanoy24.github.io/system-design-academy-site/design-messaging/index.md#stage-6-old-messages-move-out).

With 16 shards each primary stores 870 messages a second at the peak, and 764 GB.

## Define the API

A phone holds one WebSocket: a connection on which both sides may speak at any time. [An earlier chapter](https://sanoy24.github.io/system-design-academy-site/realtime/index.md#websockets) explains it, and how the handshake proves who is there. Each frame is one JSON object with a `type`.

| Frame from the phone | Answer | Meaning |
|---|---|---|
| `send` | `sent` | Store this message, please |
| `got` | None | I have everything up to here |
| `read` | None | The person has seen everything up to here |
| `sync` | `entries` | These are my positions. What do I miss? |
| `open`, `typing` | `online`, `typing` | This chat is on my screen now |

Sending and receiving look like this:

```json
{"type": "send", "chat": 7, "body": "Shall we meet?",
 "id": "0b9e4c1e-7a51-4d0c-9d55-02c1f6f0a3aa"}

{"type": "sent", "chat": 7, "seq": 812,
 "id": "0b9e4c1e-7a51-4d0c-9d55-02c1f6f0a3aa",
 "at": "2026-12-27T10:15:02.114Z"}

{"type": "entry", "chat": 7, "seq": 812, "from": 1, "kind": "message",
 "id": "0b9e4c1e-7a51-4d0c-9d55-02c1f6f0a3aa",
 "at": "2026-12-27T10:15:02.114Z", "body": "Shall we meet?"}

{"type": "got", "chat": 7, "seq": 812}
```

- `id` is made by the phone, once for each message, and stays the same for every attempt. The server cannot make it, because then a repeated message would look like a new one.
- `seq` and `at` come from the server. The phone's own clock appears nowhere.
- Edits and deletes are sent as `send` with `"kind": "edit"` or `"delete"` and a `target`, the `seq` of the entry that they change.

A phone that connects asks about all its chats in one frame. The answer brings at most 100 entries for each chat, and `more` if there are others:

```json
{"type": "sync", "have": {"7": 812, "31": 90, "44": 5}}

{"type": "entries", "chat": 31, "list": ["..."], "head": 93,
 "more": false, "receipt": {"delivered": 93, "read": 88}}
```

Everything that is long or rare uses plain HTTP:

```text
POST   /v1/chats                          201, or 200 if it exists
GET    /v1/chats/{id}/entries?before=700&limit=100              200
GET    /v1/chats/{id}/entries?after=812&limit=100               200
POST   /v1/chats/{id}/entries             201, a repeat gets 200
POST   /v1/chats/{id}/members             201
DELETE /v1/chats/{id}/members/{user}      204
```

The fourth line is for a network that blocks WebSockets. It does exactly what `send` does, with the same `id`.

Errors say what the phone should do:

| Code in a frame | HTTP | What the phone does |
|---|---|---|
| `not_member` | 403 | Stops, removes the text field |
| `too_long`, over 4,000 characters | 413 | Tells the person. Never repeats |
| `slow_down`, over 20 messages in 10 s | 429 | Waits, then repeats with the **same** `id` |
| `try_again` | 503 | The same, with a random wait that doubles |
| No answer at all | None | The same. This is the common case |

**How long does it repeat?** The phone shows a clock beside the message and tries for one day. Then it shows "not sent", and the person decides. The server recognises a repeat by the row of the first attempt, and [the archiver deletes rows](https://sanoy24.github.io/system-design-academy-site/design-messaging/index.md#the-unique-rule-and-the-archive) that are over 90 days old. A phone that repeated a message for ever could, one day, have it stored twice.

**A chat between two people must exist once.** If Ana and Ben write to each other for the first time in the same second, two requests arrive. The server draws a number for the chat and inserts it under the key (smaller user, larger user). The second insert finds the first row, and returns its number. That row is on the shard of the smaller user, and the chat on its own shard is made next, if it is not there. If the server dies between the two, the next request finds the pair and makes the chat.

## Hard decision 1: who decides the order?

"In order" sounds like a fact of nature. It is a choice. Let three phones show the same three messages by three rules. In `order.py`, Ben's clock is four minutes slow, and each message needs a different time to each phone.

```python
# Writer, text, true time in seconds, error of the writer's clock.
SENT = [("Ana", "Shall we meet?", 0.0, 0),
        ("Ben", "Yes, at six", 4.0, -240),      # 4 minutes slow
        ("Ana", "Or at seven?", 4.1, 0)]
# Seconds from each writer to each phone, and to the server.
WAY = {("Ana", "Ana"): 0.0, ("Ana", "Ben"): 0.9, ("Ana", "Cem"): 0.2,
       ("Ben", "Ana"): 0.3, ("Ben", "Ben"): 0.0, ("Ben", "Cem"): 0.6,
       ("Ana", "server"): 0.2, ("Ben", "server"): 0.05}


def show(rule, phone, key):
    texts = [m[1] for m in sorted(SENT, key=key)]
    print(f"{rule:10}{phone:5}{' | '.join(texts)}")


for phone in ("Ana", "Ben", "Cem"):
    show("arrival", phone, lambda m: m[2] + WAY[m[0], phone])
for phone in ("Ana", "Ben", "Cem"):
    show("sent at", phone, lambda m: m[2] + m[3])
stored = sorted(SENT, key=lambda m: m[2] + WAY[m[0], "server"])
number = {m: seq for seq, m in enumerate(stored, 1)}
for phone in ("Ana", "Ben", "Cem"):
    show("number", phone, lambda m: number[m])
```

```text
arrival   Ana  Shall we meet? | Or at seven? | Yes, at six
arrival   Ben  Shall we meet? | Yes, at six | Or at seven?
arrival   Cem  Shall we meet? | Or at seven? | Yes, at six
sent at   Ana  Yes, at six | Shall we meet? | Or at seven?
sent at   Ben  Yes, at six | Shall we meet? | Or at seven?
sent at   Cem  Yes, at six | Shall we meet? | Or at seven?
number    Ana  Shall we meet? | Yes, at six | Or at seven?
number    Ben  Shall we meet? | Yes, at six | Or at seven?
number    Cem  Shall we meet? | Yes, at six | Or at seven?
```

1. **By arrival**, Ben sees another conversation than Ana and Cem. "Yes, at six" stands before or after "Or at seven?", and those are two different agreements. Nobody notices until six o'clock.
2. **By the clock of the sender**, all phones agree, and all are wrong: Ben answers a question that has not been asked. [Clocks of phones](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md) are wrong by seconds or minutes, and people set them back on purpose.
3. **By a number that one place gives**, all agree, and an answer always comes after its question. Ben can only answer an entry that has a number already, so the answer gets a larger one.

So in one chat, **order means `seq`**, and the chat server gives it when it stores the entry. What it does not promise:

- Nothing between two chats.
- Nothing about who pressed the button first. In the example, Ben and Ana wrote 0.1 seconds apart. The number says who reached the server first.
- One person's own messages could still change places, if the first is lost and repeated after the second. So a phone sends the next message of a chat only when the last one is answered. Until then they wait in line, with clocks.

The time `at` comes from the server too, and is only for display. If a server's clock jumps back, the time of an entry is set to at least the time of the one before.

### A number is not enough

The obvious tool is a sequence, the counter that PostgreSQL offers for this. Part A of `order.sql` shows why it is wrong here. The extension `dblink` lets one script hold two connections, so the story is the same at each run. The tables come from [the data section](https://sanoy24.github.io/system-design-academy-site/design-messaging/index.md#the-tables), and `send_entry` is the function that we will really use.

```sql
CREATE EXTENSION dblink;
\t on
\pset format unaligned
SET client_min_messages = warning;
SELECT dblink_connect('ana', 'dbname=chat user=postgres')
    || dblink_connect('ben', 'dbname=chat user=postgres') \g /dev/null
CREATE TABLE simple (seq bigserial PRIMARY KEY, body text);
INSERT INTO chats VALUES (7);
INSERT INTO chat_members VALUES (7, 1, 0), (7, 2, 0);

\echo A. a sequence gives the number, Ana commits after Ben
SELECT dblink_exec('ana', 'BEGIN') \g /dev/null
SELECT dblink_exec('ana', $$INSERT INTO simple (body)
  VALUES ('Ana: at six?')$$) \g /dev/null
SELECT dblink_exec('ben', $$INSERT INTO simple (body)
  VALUES ('Ben: hello')$$) \g /dev/null
SELECT 'a phone that has 0 gets '
    || string_agg(seq || ' ' || body, ', ')
FROM simple WHERE seq > 0;
SELECT dblink_exec('ana', 'COMMIT') \g /dev/null
SELECT 'later it asks after 2 and gets ' || count(*) || ' entries'
FROM simple WHERE seq > 2;

\echo B. the row of the chat gives the number
SELECT dblink_exec('ana', 'BEGIN') \g /dev/null
SELECT 'Ana has number ' || number FROM dblink('ana',
  $$SELECT number FROM send_entry(7, 1, gen_random_uuid(), 'six?')$$)
  AS t(number bigint);
SELECT dblink_send_query('ben', $$SELECT number
  FROM send_entry(7, 2, gen_random_uuid(), 'hello')$$) \g /dev/null
SELECT pg_sleep(0.3) \g /dev/null
SELECT 'Ben waits: ' || (dblink_is_busy('ben') = 1)
    || ', a phone gets ' || count(*) || ' entries' FROM entries;
SELECT dblink_exec('ana', 'COMMIT') \g /dev/null
SELECT 'Ben has number ' || number
FROM dblink_get_result('ben') AS t(number bigint);
SELECT count(*) FROM dblink_get_result('ben') AS t(n int) \g /dev/null

\echo C. Ben leaves, and a message of Ben waits for the lock
SELECT dblink_exec('ana', $$BEGIN;
  UPDATE chats SET last_seq = last_seq + 1 WHERE chat_id = 7;
  UPDATE chat_members SET left_seq = 3
  WHERE chat_id = 7 AND user_id = 2$$) \g /dev/null
SELECT dblink_send_query('ben', $$UPDATE chats
  SET last_seq = last_seq + 1 WHERE chat_id = 7 AND EXISTS (
    SELECT 1 FROM chat_members
    WHERE chat_id = 7 AND user_id = 2 AND left_seq IS NULL)
  RETURNING last_seq$$) \g /dev/null
SELECT pg_sleep(0.3) \g /dev/null
SELECT dblink_exec('ana', 'COMMIT') \g /dev/null
SELECT 'one statement: Ben left with 3 and got number ' || number
FROM dblink_get_result('ben') AS t(number bigint);
SELECT count(*) FROM dblink_get_result('ben') AS t(n int) \g /dev/null

\set ON_ERROR_STOP off
SELECT number FROM dblink('ben',
  $$SELECT number FROM send_entry(7, 2, gen_random_uuid(), 'hi')$$)
  AS t(number bigint);
```

```text
A. a sequence gives the number, Ana commits after Ben
a phone that has 0 gets 2 Ben: hello
later it asks after 2 and gets 0 entries
B. the row of the chat gives the number
Ana has number 1
Ben waits: true, a phone gets 0 entries
Ben has number 2
C. Ben leaves, and a message of Ben waits for the lock
one statement: Ben left with 3 and got number 4
ERROR:  not_member
```

**A. The number and the commit are two moments.** Ana takes 1, Ben takes 2, and Ben commits first. A phone asks, gets 2, and remembers "I have up to 2". Then Ana's entry becomes visible, with number 1, and this phone will never ask for it. No error, no gap that lasts, one message missing on one phone. Sequences also [cannot be used to obtain "gapless" sequences](https://www.postgresql.org/docs/current/functions-sequence.html), and we want gaps to mean something.

**B. One row does both.** The next number stands in the row of the chat. Whoever wants it must lock that row, and the lock lasts until the commit. So Ben waits, and gets 2 only when 1 is visible for everybody. The lock is the pen of the notebook.

What does it cost? Messages of one chat are stored one after the other, each with a full commit. `again.sql` lets 16 connections write into **one** chat:

```sql
\set n random(1, 20000)
SELECT send_entry(8, 1, md5(:n::text)::uuid, 'message ' || :n);
```

One run of 10 seconds with `pgbench`, on a laptop that ran on battery, against PostgreSQL 18 in a container: 407 sends a second. Your numbers will vary, and in production the wait for a replica is added. A group of 200 that writes **two messages a second** is a very loud group, so the limit is far away. Different chats do not feel each other.

The same run tests the repeats. The `id` is drawn from 20,000, so some come twice:

```text
 last_seq | count | max  | ids  
----------+-------+------+------
     3707 |  3707 | 3707 | 3707
```

4,080 sends, 3,707 entries. The 373 repeats got the old number, and **no number was used up**. If repeats left holes, phones would search for entries that never existed.

**C. A lock protects only what you look at afterwards.** Somebody removes Ben, and at the same moment a message of Ben is on its way. The clever version puts everything into one `UPDATE` with `EXISTS`: "add one if Ben is a member". It waits for the lock, wakes up, and stores Ben's message **after** Ben has left. PostgreSQL documents why: a command that waited sees the new version of the row it updates, but [it does not see effects of those commands on other rows](https://www.postgresql.org/docs/current/transaction-iso.html). So lock first, and look in the next statement, which starts with a fresh view. This is what `send_entry` does, and it refuses.

## Hard decision 2: how does a message cross?

Ana is connected to gateway 1 and Ben to gateway 2. How does the message get from one to the other? Four answers:

| Way | How | Price |
|---|---|---|
| Every gateway hears everything | One channel for all | Each of 48 gateways gets all 13,900 messages a second, and needs few of them |
| A channel for each person | Gateways subscribe in Redis for those they hold | 1.5 million subscriptions. Simple. Lost if nobody listens |
| **Ask where the person is, then call that gateway** | A registry, then one direct call | One lookup for each member |
| A durable queue for each device | A broker keeps what is not taken | Millions of queues, and a second copy of the truth |

We take the third. Each device has an entry in the **registry**, written when it connects. The gateway writes it again every 30 seconds, and it ends 90 seconds after the last time. The chat server reads the entries of all members in one call, and sends each gateway one frame with the devices it is for. We use the second way for things that may be lost.

Now look at what can go wrong between the lookup and the phone. The registry is up to 90 seconds old. The gateway may have died. The phone may be in a tunnel, with a connection that both sides still believe in. The gateway may restart with the frame in its memory. **You can make each step safer, and there is always one more.**

So decide the other way round: **nothing may depend on the fast path.** The entry is in the database before the fast path begins. The phone knows its position. All that is needed is a phone that asks. When should it ask?

`paths.py` is a small model. Five phones, 40 entries, a fast path that loses one in ten, and phones that go offline and come back. It counts phones whose log is not complete at the end.

```python
import random

LOSS, WORLDS = 0.10, 2000


class Phone:
    def __init__(self):
        self.log, self.early, self.asked = [], {}, 0

    def receive(self, seq, text, may_ask, server):
        """An entry has arrived over the fast path."""
        self.early[seq] = text
        if seq > len(self.log) + 1 and may_ask:
            self.sync(server)                 # something is missing
        self.take()

    def take(self):
        while len(self.log) + 1 in self.early:
            self.log.append(self.early.pop(len(self.log) + 1))

    def sync(self, server):
        self.asked += 1
        for seq in range(len(self.log) + 1, len(server) + 1):
            self.early[seq] = server[seq - 1]
        self.take()


def world(rng, gaps, positions):
    server, phones = [], [Phone() for _ in range(5)]
    offline = [rng.random() < 0.2 for _ in phones]
    for n in range(1, 41):
        server.append(f"entry {n}")
        for i, phone in enumerate(phones):
            if rng.random() < 0.05:           # a tunnel, or out of it
                offline[i] = not offline[i]
                if not offline[i] and positions:
                    phone.sync(server)        # connected again
            if not offline[i] and rng.random() > LOSS:
                phone.receive(n, server[-1], gaps, server)
    if positions:                             # within 5 minutes
        for phone in phones:
            phone.sync(server)
    return server, phones


RULES = [("the fast path alone", False, False),
         ("ask when there is a gap", True, False),
         ("and compare positions", True, True)]
print("phones that end without the complete log:")
for name, gaps, positions in RULES:
    rng, wrong, asked = random.Random(7), 0, 0
    for _ in range(WORLDS):
        server, phones = world(rng, gaps, positions)
        wrong += sum(p.log != server for p in phones)
        asked += sum(p.asked for p in phones)
    print(f"  {name:25}{wrong:6,} of {5 * WORLDS:,}"
          f"   questions each {asked / 5 / WORLDS:.1f}")
```

```text
phones that end without the complete log:
  the fast path alone       9,977 of 10,000   questions each 0.0
  ask when there is a gap   5,471 of 10,000   questions each 2.6
  and compare positions         0 of 10,000   questions each 3.7
```

1. **The fast path alone** fails for nearly every phone.
2. **Asking at a gap**: the phone has 7 and receives 9, so 8 is missing. It asks for all that comes after 7, and shows 9 after 8. This repairs every hole that has something behind it. But over half of the phones still end wrong. **The last entry leaves no gap.** If "come home, now" is the last thing that was written, the phone cannot know that anything is missing.
3. **Comparing positions** closes it. The phone says "in chat 7 I have up to 812", and the server compares that with the head. This happens on each connect, on each push, and every 5 minutes while connected.

The price is in the last column: 3.7 questions for each phone.

How late can the last entry be? The phone may be connected and the fast path lost it. After 5 seconds [the pusher](https://sanoy24.github.io/system-design-academy-site/design-messaging/index.md#stage-3-reach-people-who-are-away) sees that Ben's delivered mark is too low, and sends a push. A push wakes the app, and the app asks. If the push is lost too, or if it is a browser tab that gets none, the next comparison comes within 5 minutes. That is the bound in our requirements, and it needs only the phone, the database and one gateway.

The heads are in Redis for 60 seconds, written after each commit and never moved backwards. A chat without one is read from the shard. If a chat server dies between the commit and Redis, the head is too low for at most those 60 seconds, and one comparison may miss. Only if the push is lost as well does the entry wait for the next one, up to 10 minutes.

The phone's part has three more rules. An entry that it has already is ignored, by `seq`. After each connect, first the answer to `sync`, then the messages that still wait. In that answer the phone may find its own waiting message, which was stored while the answer got lost. And what it holds back behind a gap survives a restart of the app, or it asks again.

## Grow the design, one problem at a time

Start with the least that works, find what breaks first, and add only what repairs it. New parts are outlined in amber.

### Stage 1: one server

```mermaid
flowchart LR
  P[Phones] --> S[Chat server<br/>holds all sockets]
  S --> D[(PostgreSQL)]
```

One program holds the connections in a dictionary, stores each message with `send_entry`, and writes it to the sockets of the others. No registry, no second path. The number, the `id` and the position are there from the first day, because they are cheap now and very hard to add later.

For a few thousand people this is the whole answer.

**What breaks first?** A release. Each new version of the program cuts every connection. And one server does not hold 1.5 million.

### Stage 2: gateways apart from the logic

```mermaid
flowchart TB
  P[Phones] --> G[Gateways<br/>48, in 3 zones]:::new
  G <--> C[Chat servers<br/>21, no state]:::new
  G --> R[(Redis<br/>registry, heads)]:::new
  C --> R
  C --> D[(PostgreSQL)]
```

1. A **gateway** ends TLS, holds sockets, answers pings, and passes frames on. It knows no rules about chats, so it changes a few times a year.
2. A **chat server** checks, stores and passes on. It holds nothing, so it can be released ten times a day, and nobody loses a connection.
3. Redis has the registry and the heads. Both can be lost: the first comes back within 30 seconds, the second is read from the database.

How many gateways? We allow 50,000 connections each. 30 would be exactly enough for 1.5 million, and a third of them stand in one **zone**, a data centre that can fail on its own. With 48, the 32 that remain hold 1.6 million. On a normal day each has about 31,000.

Could one hold more? Certainly: WhatsApp reported [over 2 million connections](https://blog.whatsapp.com/1-million-is-so-2011) on one server in 2012. The limit is not what a server can hold. It is how many people notice a crash.

**What breaks next?** Ben closes the app. A connection that does not exist cannot carry a message.

### Stage 3: reach people who are away

```mermaid
flowchart TB
  C[Chat servers] --> D[("PostgreSQL<br/>+ push jobs")]
  D --> U[Pushers<br/>6]:::new
  U --> N[Notification service<br/>of 11.4]:::new
  N --> P[Phones]
```

1. `send_entry` stores a **push job** in the same transaction, due in 5 seconds. So there is no entry without its job.
2. After 5 seconds a **pusher** takes the job and reads the marks of the members. Who has received the entry needs nothing.
3. For the others it asks the [notification service](https://sanoy24.github.io/system-design-academy-site/design-notifications/index.md) to send a push, with the key `chat/seq/user`, so that a repeated request sends nothing twice.

Why wait 5 seconds, and why not ask the registry "is Ben online"? Because the registry can be wrong for 90 seconds, and that would be exactly the case of the tunnel. The pusher does not ask where Ben is. It asks **whether Ben has the entry**. So the same small rule covers people who are away, a lost fast path, a dead gateway and a wrong registry. The price is that a push comes 5 seconds late. If that is too long for your product, send it at once to those without any registry entry, and keep the job for the rest.

**What breaks next?** 12 TB of entries, and a tick that rests on one disk.

### Stage 4: shards, and two copies of the promise

```mermaid
flowchart TB
  C[Chat servers] --> M["Map: chat → shard"]:::new
  M --> S1[("Shard 1<br/>primary, 2 replicas")]:::new
  M --> S2[("Shard 2 to 15")]:::new
  M --> S3[("Shard 16<br/>primary, 2 replicas")]:::new
```

A **shard** is a database that holds a part of the data. We choose it by `chat_id`, so everything that one message touches is in one place: the counter, the members, the entry, the job. That is why one transaction is enough. If we chose it by person, each entry of a group would have to be stored up to 200 times, or be read from 200 places.

One question goes the other way: "which chats does Ana have?" For it there is a second table, `user_chats`, on the shard of the **person**. It changes only when somebody joins or leaves, and not with each message.

Each commit waits until one of the two replicas has it, too: `synchronous_standby_names = 'ANY 1 (r1, r2)'`. One tick now means "on two machines, in two zones".

Why 16? For 764 GB each a restore takes hours and not days, and a third of the disk stays free. By work alone, 4 would do. **The number comes from the size and not from the traffic**, and the last stage will use that.

**What breaks next?** The ticks. 161,000 commits a second are 10,000 for each shard.

### Stage 5: collect the marks, and tell only those who look

```mermaid
flowchart TB
  P[Phones] -- "got, read" --> G[Gateways<br/>collect 2 s]:::new
  G -- "one batch" --> C[Chat servers]
  C --> D[(Shards)]
  C -. "receipt" .-> R[Redis<br/>publish, subscribe]:::new
  R -. "for open chats" .-> G
```

A **mark** is one number for a person in a chat: "received up to 812". If Ben receives 30 entries in 2 seconds, only the last number matters, so the gateway keeps the highest and sends a batch every 2 seconds. A batch has 210 rows at most, and 24 of them reach each shard in a second. On the laptop above, PostgreSQL took over 300 such batches a second.

If the gateway dies, up to 2 seconds of marks are gone. The phones send their positions on the next connect, and the marks are right again.

**One rule for the ticks**, for two people and for 200: grey two when the lowest `delivered` of all members is at or above the `seq`, blue when the lowest `read` is. Every device answers `got`, also those of the author, so that nobody needs a special case. It follows that one member whose phone is in a drawer keeps the whole group on one tick. WhatsApp describes [the same rule for its groups](https://faq.whatsapp.com/665923838265756/?cms_platform=android). When that member leaves, the lowest value rises and the ticks appear.

**Presence** is "online now" and "typing". Telling all contacts would cost [463,000 lookups and 69,000 notices a second](https://sanoy24.github.io/system-design-academy-site/design-messaging/index.md#estimate-the-size), more than the chat itself, and nearly all of it for chats that nobody has open. Three rules make it small:

1. **Online is not stored anywhere new.** It means: there is an entry in the registry.
2. **Only those who look are told.** When Ana opens the chat with Ben, the phone sends `open`. The gateway reads Ben's entry, subscribes to Ben's channel in Redis, and reads the entry again every 30 seconds while the chat is open. That is 17,000 reads and 230 notices a second.
3. **It ends by itself.** The answer is `{"type": "online", "user": 2, "for": 71}`: seconds that remain in the registry. If nothing newer comes, Ana's phone removes "online" after 71 seconds. It counts them itself and never compares two clocks.

So a phone that closes the app is offline at once, since the gateway removes the entry and publishes it. A phone that vanishes in a tunnel looks online for **up to 90 seconds**. Could we be quicker? A beat every 10 seconds and an end after 30 cost three times the writes, 150,000 a second, and more battery on each phone.

"Typing" goes the same way, on a channel of the chat. It is never stored. The phone repeats it every 3 seconds, and the others remove it after 6. In groups we show who is typing, and not who of 200 is online.

Receipts use the same channel, for the phones that have the chat open. Others get them with the next `sync`.

**What breaks next?** Nothing, for three months. Then the disks are full.

### Stage 6: old messages move out

```mermaid
flowchart LR
  D[(Shards<br/>about 105 days)] --> A[Archiver<br/>3]:::new
  A --> O[(Object storage<br/>all older months)]:::new
```

People read the last screen of a chat, and nearly never what stood there two years ago. So an **archiver** moves old months out. When the last day of a month is more than 90 days ago, it writes all entries of one chat in that month as one compressed object, reads it back, compares, and only then deletes the rows. A row lives between 90 and 121 days, about 105 on average.

Without this, five years would be 193 TB in the databases, and [`cost.py`](https://sanoy24.github.io/system-design-academy-site/design-messaging/index.md#what-it-costs) will show the price. With it the databases **stop growing**, as long as the traffic does not.

## The finished design

Press **Step** to follow a message one hop at a time. The buttons above the map act for Ana and Ben, the buttons in the parts stop them, and "What goes wrong" chooses an accident for the next message.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/design-messaging/*

Predict, then try. Press **Reset** before each one, and leave "What goes wrong" at **Nothing** unless the line says otherwise.

1. **Go offline** on Ben's phone, **Ana writes**, **Go online**. When does Ana see two ticks?
2. **Stop** on Pushers. Choose **Fast path loses it**, **Ana writes**. Choose **Nothing**, **Ana writes**. What does Ben's phone do with the second message?
3. **Stop** on Pushers. Choose **Fast path loses it**, **Ana writes**, **Wait 1 min**, **Wait 5 min**. When does Ben have it?
4. Choose **Answer to Ana is lost**, **Ana writes**. Choose **Nothing**, **Ana sends again**. Which number does the second attempt get?
5. Choose **Ben's network vanishes**, **Ana writes**, **Wait 1 min**, **Wait 1 min**. How long does the registry believe that Ben is there?
6. **Stop** on Redis, **Ana writes**, **Wait 5 min**. Does Ben get the message without Redis? Does Ana learn of it?
7. **Ana writes**, **4 months pass**, **Stop** on Object storage, **Ben reads old history**, **Start**, **Ben reads old history**. What is the answer each time?

<details><summary>What happens</summary>

1. After **Go online**. The push could not reach the phone, but the phone compares its position when it connects, gets entry 1, and answers `got`.
2. It has 0 and receives 2: a gap. It asks, and gets 1 and 2 together. The gap repaired the loss.
3. After one minute the phone is still empty, because a last entry leaves no gap. The comparison after 5 minutes finds it. With the pushers running it would have taken 5 seconds.
4. The number 1 again. Ana sees a clock although Ben has the message. The repeat finds the row, and no second entry is made.
5. One minute later the entry is still there, two minutes later it is gone. A push was sent all the same, because the pusher looks at the mark. The phone gets it with its next network.
6. Ben gets it by the push. Ana stays at one tick, since the receipt travels over Redis. With the comparison after 5 minutes Ana's phone gets the receipt, too.
7. First 503: the entry is in an archive that does not answer. Nothing is lost. After **Start** it is there.
</details>

### What each part does

| Part | Its job | What it holds | How many |
|---|---|---|---|
| Gateways | Sockets, pings, batches of marks | Connections, 2 s of marks | 48, up to 50,000 each |
| Chat servers | Check, store, pass on, answer `sync` | Nothing | 21 |
| Redis | Registry, heads, channels | Can all be lost | 3 primaries, a spare each |
| PostgreSQL shards | Give the number, keep the entries | **The truth** of 105 days | 16, with 2 replicas each |
| Pushers | Ask for a push where a mark is too low; keep `user_chats` right | Nothing | 6 |
| Notification service | The last step to a sleeping phone | Its own lanes | [From 11.4](https://sanoy24.github.io/system-design-academy-site/design-notifications/index.md) |
| Archiver | Old months out, late deletes | Nothing | 3 |
| Object storage | Keeps the old months | **The truth** of all before | A service |

**Why 21 chat servers?** 13,900 messages a second at the peak, and 5,000 comparisons. We assume, as in [the first design](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#stage-2-several-app-servers), that a server does 1,500 requests a second. That needs 13. Without one zone, 14 of the 21 are left.

**Why 3 primaries for Redis?** 50,000 beats, about 80,000 registry reads for messages, 14,000 heads written and 150,000 heads asked are 294,000 commands a second at the peak, about 98,000 for each. `redis-benchmark` on the same laptop, with 16 commands in a packet, gave 210,000 `HSETEX` and 515,000 `HGETALL` a second. So there is room.

### Where the parts stand

```mermaid
flowchart TB
  subgraph A[Zone A]
    direction LR
    a1[16 gateways, 7 chat] ~~~ a2[(6 primaries,<br/>10 replicas)]
  end
  subgraph B[Zone B]
    direction LR
    b1[16 gateways, 7 chat] ~~~ b2[(5 primaries,<br/>11 replicas)]
  end
  subgraph C[Zone C]
    direction LR
    c1[16 gateways, 7 chat] ~~~ c2[(5 primaries,<br/>11 replicas)]
  end
  A ~~~ B ~~~ C
```

Each zone also has 2 pushers, 1 archiver, and one primary and one spare of Redis. If a zone is lost:

- **A third of the phones** lose their connection, about 500,000. They come back to the other 32 gateways. A gateway accepts at most 300 new connections a second, so this takes 52 seconds, and not a flood.
- **5 or 6 of the 16 shards** have no primary until a replica takes over, usually a minute or so. Their chats get `try_again`, and show clocks. The other chats feel nothing.
- **14 chat servers** can do 21,000 requests a second, and the peak has 18,900.

Nothing with a tick is lost, because each commit was in two zones.

## Follow each request

### A message, from pen to ticks

```mermaid
sequenceDiagram
  participant A as Ana's phone
  participant G as Gateways
  participant C as Chat server
  participant D as Shard
  A->>G: send, id
  G->>C: send
  C->>D: send_entry
  Note over D: lock, look, check,<br/>number, entry, job
  D-->>C: seq 812
  C-->>A: sent: one tick
  C->>G: entry 812, for Ben
  Note over G: Ben's phone stores it,<br/>answers got
  G->>C: marks, after 2 s
  C->>D: delivered = 812
  C-->>A: receipt: two ticks
```

1. The phone makes the `id`, stores the message on its own disk, and shows it with a clock. Then it sends.
2. The gateway adds who is speaking, from the login at the handshake. It believes nothing that the frame says about that.
3. `send_entry` does six steps in one trip to the database, so the lock on the chat is held for one commit only.
4. The chat server writes the head to Redis, looks up the members, and calls their gateways. The answer to Ana does not wait for this.
5. The sender's other devices get the entry too, over the same path.

Expect 30 to 100 ms on each radio link and under 10 ms between our machines, so Ben has the message well within half a second.

Stop anybody anywhere:

| It stops after | What is left | What happens next |
|---|---|---|
| The phone stored it | A clock | Sent when the app runs again |
| The commit, before `sent` | Entry and job | Ana's phone repeats, or finds its own entry with `sync`. Same number |
| `sent`, before the fast path | Ben knows nothing | Push after 5 s, or the comparison |
| The frame reached a dead socket | The same | The same |
| Ben's phone stored it, before `got` | A mark that is too low | One push too many, collapsed on the screen. The next `got` repairs the mark |

### A gateway dies

A gateway with 50,000 connections restarts without warning. Each phone notices that the connection is gone, waits **a random time between 0 and 10 seconds**, and connects to any other gateway. The 30 chats of a phone lie on about 14 of the 16 shards, and nearly all of them are quiet, so we count no help from the heads in Redis. Then each part receives:

| In one second | If nobody waits | With 0 to 10 s |
|---|---|---|
| TLS handshakes, each of 47 gateways | 1,064 | 106 |
| Writes in the registry, lists of chats read | 50,000 of each | 5,000 of each |
| Heads looked up | 1.5 million | 150,000 |
| Questions for each of 32 replicas | 21,400 | 2,140 |

**The first ten seconds:**

- **TLS is not the problem.** 106 handshakes a second for each gateway. A single core of the laptop makes about 15,000 of the signatures that a handshake needs from a server (`openssl speed ecdsap256`).
- **The registry** gets 5,000 writes a second more, on top of 50,000 beats.
- **The database is the problem**, and in the left column a deadly one. After a connect comes the comparison. Without the random wait, each replica would get 21,400 questions in one second.
- With the wait it is 2,140 a second, which is as much as the comparisons bring in **every** normal second. The laptop answered about 70,000 such questions a second, all from memory.
- **Messages keep flowing.** Those for the 50,000 are stored, and their fast path fails. Phones find them when they connect. Whoever is not back after 5 seconds gets a push as well.

Whoever is refused waits up to 20 seconds, then up to 40. And comparisons read from the **replicas**, so that a storm of questions does not slow down the primaries. A replica that is some milliseconds behind may miss an entry once. The next comparison, or the push, brings it.

A planned restart is gentler. The gateway stops accepting, and asks 500 phones a second to move, with close code 1001. In 100 seconds it is empty. For all 48, four at a time, a release takes 20 minutes.

### Somebody is removed

```mermaid
sequenceDiagram
  participant C as Chat server
  participant D as Chat's shard
  participant P as Pusher
  participant U as Ben's shard
  C->>D: lock chat, left_seq,<br/>leave, list job
  D-->>C: committed
  C-->>C: fast path<br/>to all
  P->>D: take the list job
  P->>U: not a member
  P->>D: delete the job
```

1. The leave is an entry with a number, 813. Everything before it, Ben may still read, for ever. Everything after it, never.
2. A message of Ben at the same moment waits for the same lock. It gets 812 or lower, and everybody sees it, or it comes after 813 and gets `not_member`. A message **for** the group is treated alike: with 814, Ben is not among the receivers.
3. The list of Ben's chats is on another shard, so one transaction cannot change both. The job closes this: it is repeated until it is done. Until then Ben's list shows a chat that answers 403 for everything new. The truth about access is only in `chat_members`.

Can Ben be prevented from reading what is already on the phone? No. Say so, and do not promise "removed from all devices".

## Store the data

| Question | How often at the peak | Answered by |
|---|---|---|
| Store this message, or tell me its number | 13,900 a second | `chats`, then two unique keys |
| Who is in this chat? | 13,900 a second | The key of `chat_members` |
| Move these marks forward | 384 batches a second | The same |
| What is the head of these chats? | 5,000 questions, 150,000 chats | Redis, or `chats` on a replica |
| What comes after 812? What came before 700? | After each gap, each scroll | The key of `entries` |
| Which jobs are due? | Each pusher, each second | An index on `due_at` |

### The tables

`tables.sql` creates what one shard holds:

```sql
CREATE TABLE chats (
  chat_id     bigint PRIMARY KEY,
  is_group    boolean NOT NULL DEFAULT false,
  last_seq    bigint NOT NULL DEFAULT 0,
  last_at     timestamptz NOT NULL DEFAULT now(),
  archived    bigint NOT NULL DEFAULT 0,   -- up to here in objects
  oldest_at   timestamptz,                 -- of the rows still here
  era         int NOT NULL DEFAULT 0,      -- see "restore"
  era_from    bigint NOT NULL DEFAULT 0
) WITH (fillfactor = 70);
CREATE INDEX chats_to_archive ON chats (oldest_at);

CREATE TABLE chat_members (
  chat_id     bigint NOT NULL REFERENCES chats,
  user_id     bigint NOT NULL,
  joined_seq  bigint NOT NULL,
  left_seq    bigint,                      -- empty: still a member
  delivered   bigint NOT NULL DEFAULT 0,
  read        bigint NOT NULL DEFAULT 0,
  muted       boolean NOT NULL DEFAULT false,
  PRIMARY KEY (chat_id, user_id, joined_seq)
) WITH (fillfactor = 70);
CREATE UNIQUE INDEX one_stay ON chat_members (chat_id, user_id)
  WHERE left_seq IS NULL;

CREATE TABLE entries (
  chat_id     bigint NOT NULL,
  seq         bigint NOT NULL,
  sender      bigint NOT NULL,
  id          uuid NOT NULL,               -- made by the device
  at          timestamptz NOT NULL,
  kind        smallint NOT NULL DEFAULT 1, -- message, edit, delete,
  target      bigint,                      -- join, leave
  body        text,
  PRIMARY KEY (chat_id, seq),
  UNIQUE (chat_id, sender, id)
) PARTITION BY HASH (chat_id);

CREATE TABLE push_jobs (
  chat_id     bigint NOT NULL,
  seq         bigint NOT NULL,
  due_at      timestamptz NOT NULL,
  PRIMARY KEY (chat_id, seq)
);
CREATE INDEX push_due ON push_jobs (due_at);

CREATE TABLE list_jobs (                   -- for user_chats
  chat_id     bigint NOT NULL,
  user_id     bigint NOT NULL,
  is_member   boolean NOT NULL,
  seq         bigint NOT NULL,
  due_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chat_id, user_id, seq)
);
CREATE INDEX list_due ON list_jobs (due_at);

CREATE TABLE erase_jobs (                  -- deletes in the archive
  chat_id     bigint NOT NULL,
  target      bigint NOT NULL,
  due_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chat_id, target)
);
CREATE INDEX erase_due ON erase_jobs (due_at);

CREATE TABLE direct_chats (                -- one chat for each pair
  low_user    bigint NOT NULL,
  high_user   bigint NOT NULL,
  chat_id     bigint NOT NULL,
  PRIMARY KEY (low_user, high_user)
);

CREATE TABLE user_chats (                  -- on the shard of the user
  user_id     bigint NOT NULL,
  chat_id     bigint NOT NULL,
  is_member   boolean NOT NULL,
  seq         bigint NOT NULL,             -- of the join or leave
  PRIMARY KEY (user_id, chat_id)
);

SELECT format('CREATE TABLE entries_%s PARTITION OF entries
  FOR VALUES WITH (MODULUS 64, REMAINDER %s)', n, n)
FROM generate_series(0, 63) AS n \gexec
```

Some example rows, after Ana wrote twice and Ben left:

```text
chats:         7 | group | last_seq 813 | archived 640
chat_members:  7 | Ana 1 | joined 0 | left -   | got 813 | read 813
               7 | Ben 2 | joined 0 | left 813 | got 812 | read 790
entries:       7 | 811 | 1 | 0b9e4c1e... | 10:15:02 | 1 | - | Hello
               7 | 812 | 1 | 7be2090d... | 10:15:09 | 1 | - | At six?
               7 | 813 | 2 | c1a7fe22... | 10:15:11 | 5 | 2 | -
push_jobs:     7 | 812 | due 10:15:14
```

Four decisions stand in these lines:

- **A stay, not a member.** Who leaves and comes back has two rows, each with its own `joined_seq` and `left_seq`. Reading allows exactly these ranges. A new row starts with both marks at `joined_seq`. With 0, one new member would remove everybody's ticks.
- **`fillfactor = 70`** leaves room in each page, so that a change of a mark or a counter can write the new version beside the old one and touch no index. This is a [HOT update](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md). In the test below all 2 million changes of marks were of this kind. `chats` has an index on `oldest_at`, which changes only when the archiver has worked.
- **`push_jobs` and the others are tables**, and the same transaction fills them. A message broker would need a second commit, and a crash between the two would lose a push.
- **`user_chats` carries the `seq`** of the join or leave. A late job with an older number changes nothing.

`send.sql` has the function from the first hard decision:

```sql
CREATE FUNCTION send_entry(c bigint, who bigint, msg uuid, txt text,
                           OUT number bigint, OUT stored timestamptz,
                           OUT again boolean)
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM FROM chats WHERE chat_id = c FOR UPDATE;      -- 1

  SELECT seq, at, true INTO number, stored, again       -- 2
  FROM entries WHERE chat_id = c AND sender = who AND id = msg;
  IF FOUND THEN RETURN; END IF;

  PERFORM FROM chat_members                             -- 3
  WHERE chat_id = c AND user_id = who AND left_seq IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_member'; END IF;

  UPDATE chats SET last_seq = last_seq + 1,             -- 4
    last_at = greatest(last_at, clock_timestamp()),
    oldest_at = coalesce(oldest_at, clock_timestamp())
  WHERE chat_id = c
  RETURNING last_seq, last_at, false INTO number, stored, again;

  INSERT INTO entries (chat_id, seq, sender, id, at, body)
  VALUES (c, number, who, msg, stored, txt);            -- 5
  INSERT INTO push_jobs
  VALUES (c, number, now() + interval '5 seconds');     -- 6
END $$;
```

1. The lock. Everything after it sees what the holder before has committed.
2. A repeat gets its first answer, even if the sender has left in the meantime. The message **was** stored.
3. Only then the question whether this person may write.
4. The number. If anything below fails, the transaction ends and the number was never given.
5. The entry. The unique key on `id` is a net under step 2. With the lock it should never catch anything.
6. The promise that somebody will look after 5 seconds.

### The unique rule and the archive

Here a common design fails, so try it. Tables that lose old rows are usually partitioned by month, because dropping a whole partition is free. But we need `id` to be unique:

```sql
CREATE TABLE try (chat_id bigint, sender bigint, id uuid,
  at timestamptz, UNIQUE (chat_id, sender, id))
PARTITION BY RANGE (at);
```

```text
ERROR:  unique constraint on partitioned table must include all
        partitioning columns
```

Each partition has an index of its own, and PostgreSQL [cannot look into the others](https://www.postgresql.org/docs/current/ddl-partitioning.html) to keep a rule. Adding `at` to the key makes the error go away, and the rule with it: the repeat has another time, so it counts as new. The primary key has the same trouble.

So we partition **by the hash of the chat**, into 64 tables. All entries of a chat are in one of them, so both keys are true rules. The price is that old rows must be deleted one by one, 400 million a day over all shards, 290 a second for each. In 64 tables of 12 GB instead of one of 764, `VACUUM`, the work that makes the space usable again, takes minutes at a time and not hours.

Both ways share one limit. **The rule lasts only as long as the row.** After the archiver has deleted it, a repeat would be stored as new. This is why phones stop after a day. Anything well below 90 days would do.

### Measure the tables

`fill.sql` makes 30,000 chats with 100 entries each. The texts are random in length, 100 bytes on average.

```sql
SET synchronous_commit = off;
INSERT INTO chats (chat_id, last_seq)
SELECT n, 100 FROM generate_series(100001, 130000) AS n;
INSERT INTO chat_members
SELECT chat_id, m, 0 FROM chats, generate_series(1, 2) AS m
WHERE chat_id > 100000;
INSERT INTO chat_members
SELECT chat_id, m, 0 FROM chats, generate_series(3, 21) AS m
WHERE chat_id > 100000 AND chat_id % 10 = 0;

INSERT INTO entries (chat_id, seq, sender, id, at, body)
SELECT 100000 + c, s, s % 2 + 1, gen_random_uuid(), now(),
       repeat('x', 20 + (random() * 160)::int)
FROM generate_series(1, 100) AS s, generate_series(1, 30000) AS c;
VACUUM ANALYZE;

SELECT 'entries' AS name, 3000000 AS rows,
  round(sum(pg_table_size(relid)) / 3e6) AS table_bytes,
  round(sum(pg_indexes_size(relid)) / 3e6) AS index_bytes
FROM pg_partition_tree('entries') WHERE isleaf
UNION ALL
SELECT relname, n_live_tup,
  round(pg_table_size(relid)::numeric / n_live_tup),
  round(pg_indexes_size(relid)::numeric / n_live_tup)
FROM pg_stat_user_tables WHERE relname IN ('chats', 'chat_members');
```

```bash
docker run --name chat-pg -e POSTGRES_PASSWORD=chat \
  -p 127.0.0.1:47517:5432 -d postgres:18
docker cp . chat-pg:/work
docker exec chat-pg createdb -U postgres chat
docker exec chat-pg psql -U postgres -q chat -f /work/tables.sql
docker exec chat-pg psql -U postgres -q chat -f /work/send.sql
docker exec chat-pg psql -U postgres -q chat -f /work/order.sql
docker exec chat-pg psql -U postgres -q chat \
  -c "INSERT INTO chats VALUES (8)" \
  -c "INSERT INTO chat_members VALUES (8, 1, 0)"
docker exec chat-pg pgbench -U postgres -n -c 16 -j 4 -T 10 \
  -f /work/again.sql chat
docker exec chat-pg psql -U postgres -q chat -f /work/fill.sql
```

(In PowerShell, write each command on one line. Give the database a few seconds to start before the third. Remove everything with `docker rm -f chat-pg`.) The last one took about two minutes. Bytes for each row, which vary a little:

```text
     name     |  rows   | table_bytes | index_bytes 
--------------+---------+-------------+-------------
 entries      | 3000000 |         187 |         104
 chats        |   30002 |         102 |          30
 chat_members |  117003 |         110 |         105
```

**An entry costs 291 bytes** for 100 bytes of text. More than a third is the two indexes, and most of that is the price of the unique rule.

And is one shard fast enough? Three kinds of work, two or three runs each with `pgbench` on the laptop, on battery, in a database that fits in memory:

| Work | Measured, a second | Needed for each shard |
|---|---|---|
| `send_entry`, many chats, 16 connections | 4,700 to 5,100 | 870 |
| A batch of 210 marks, 4 connections | 310 to 340 | 24 |
| Heads of two chats, 16 connections | 69,000 to 78,000 | 4,300, on two replicas |

A server in production also waits for its replica and reads old chats from its disk. Even so, the work is not the reason for 16 shards.

### The statements that are easy to get wrong

**Marks.** Two gateways may bring marks of the same person at once, for the phone and the laptop. If two batches lock the same rows in a different order, each waits for the other: a deadlock. So sort first:

```sql
WITH new AS (
  SELECT * FROM unnest($1::bigint[], $2::bigint[], $3::bigint[],
                       $4::bigint[]) AS n(chat_id, user_id, got, seen)
), line AS (
  SELECT chat_id, user_id, joined_seq, got, seen
  FROM chat_members m JOIN new USING (chat_id, user_id)
  WHERE left_seq IS NULL AND (delivered < got OR read < seen)
  ORDER BY chat_id, user_id FOR UPDATE OF m
)
UPDATE chat_members m SET delivered = greatest(delivered, got),
                          read = greatest(read, seen)
FROM line l WHERE (m.chat_id, m.user_id, m.joined_seq)
              = (l.chat_id, l.user_id, l.joined_seq);
```

`greatest` is why a mark never moves back, when batches overtake each other. The last line joins by the key and not by `ctid`, the place of a row, which many examples use. With two batches at once, our `ctid` version waited for the first and then lost the second mark without an error: the row had moved. Then one query gives the ticks of these chats:

```sql
SELECT chat_id, min(delivered), min(read) FROM chat_members
WHERE chat_id = ANY ($1) AND left_seq IS NULL GROUP BY chat_id;
```

**Take push jobs**, up to 500 at a time, each for 30 seconds:

```sql
UPDATE push_jobs SET due_at = now() + interval '30 seconds'
WHERE (chat_id, seq) IN (
  SELECT chat_id, seq FROM push_jobs WHERE due_at <= now()
  ORDER BY due_at LIMIT 500 FOR UPDATE SKIP LOCKED)
RETURNING chat_id, seq;
```

[`SKIP LOCKED`](https://sanoy24.github.io/system-design-academy-site/design-notifications/index.md#can-the-database-be-the-queue) lets several pushers take different jobs. Then who needs a push? One for each person and chat, for the newest entry:

```sql
SELECT m.user_id, m.chat_id, max(e.seq) AS seq
FROM entries e JOIN chat_members m USING (chat_id)
WHERE (e.chat_id, e.seq) IN (SELECT * FROM unnest($1::bigint[],
                                                  $2::bigint[]))
  AND e.seq > m.joined_seq AND m.delivered < e.seq
  AND m.user_id <> e.sender AND m.left_seq IS NULL AND NOT m.muted
GROUP BY 1, 2;
```

When the notification service has accepted them, the jobs are deleted. If the pusher dies before, another one takes them after 30 seconds, and the service recognises the keys.

**Read history**, only what this person may see:

```sql
SELECT DISTINCT e.seq, e.sender, e.id, e.at, e.kind, e.target, e.body
FROM entries e JOIN chat_members m USING (chat_id)
WHERE e.chat_id = $1 AND m.user_id = $2 AND e.seq < $3
  AND e.seq > m.joined_seq
  AND e.seq <= coalesce(m.left_seq, e.seq)
ORDER BY e.seq DESC LIMIT 100;
```

**Edit and delete.** One transaction takes the next number, adds an entry of kind `edit` or `delete`, and changes the body of the target as well. The entry is for phones that have the old text. The change is for everybody who reads later: a phone that scrolls back should not have to search for corrections that stand 5,000 lines further down. Edits are allowed for a day, deletes always.

### In Redis, and in object storage

| Where | Key | Lives |
|---|---|---|
| Redis | `conn:{user}`: device → gateway | 90 s for each device, renewed each 30 s |
| | `head:{chat}`: the highest `seq` | 60 s, set only if higher |
| | Channels `user:{id}` and `chat:{id}` | Not stored at all |
| Gateway | Marks that wait | 2 s |
| Object storage | `a/{chat}/{month}/{first}-{last}.gz` | Until the chat or account ends |

Redis can give each field of a hash its own end with [`HSETEX`](https://redis.io/docs/latest/commands/hsetex/), so one key holds all devices of a person:

```text
HSETEX conn:2 EX 90 FIELDS 1 phone gw2/8812
HGETALL conn:2
```

The value names the gateway **and the connection**. Ben's phone changes from gateway 1 to 2, and a second later gateway 1 notices that its old connection is dead and wants to remove the entry. A script removes it only if it still has the old value. Without this check, Ben would be connected and unreachable until the next beat.

The name of an archive object contains its first and last `seq`, so the names of a chat are its table of contents. No row in a database has to remember where old entries are.

### The jobs in the background

| Job | Who, how often | If it dies halfway |
|---|---|---|
| Push jobs, list jobs | Pushers, each second | Due again after 30 s. Both can be repeated |
| Archive a month of a chat | Archiver, always | The object is written again under the same name. No row is gone before |
| Deletes in the archive | Archiver, each hour | The job stays until the object is right |
| Count holes in a sample of chats | Archiver, each night | Runs again |

One archiver works on a shard at a time, with a lock of the database (`pg_try_advisory_lock`). It finds its work by the index on `oldest_at`:

```sql
SELECT chat_id, archived, oldest_at FROM chats
WHERE oldest_at < date_trunc('month', now() - interval '90 days')
ORDER BY oldest_at LIMIT 100;
```

It reads the entries of that month, writes the object, reads it back and compares the number of entries and a checksum. Then:

```sql
BEGIN;
SELECT FROM chats WHERE chat_id = $1 FOR UPDATE;
DELETE FROM entries WHERE chat_id = $1 AND seq BETWEEN $2 AND $3;
UPDATE chats SET archived = $3, oldest_at = (
  SELECT at FROM entries WHERE chat_id = $1 AND seq > $3
  ORDER BY seq LIMIT 1)
WHERE chat_id = $1;
COMMIT;
```

A reader who asks for entries up to `archived` is sent to the objects, and for later ones to the table. Both change in one commit, so nobody finds a hole. The first line keeps one order of locks everywhere: the chat, then its entries. Without it, the archiver and a person who deletes an old message can wait for each other: a deadlock.

**The race.** The archiver has read the rows. Now Ana deletes a message in them. The body in the row is emptied, and then the row is deleted, while the object keeps the text for ever. So a delete of anything **older than 80 days** also adds a row to `erase_jobs`, in the same transaction. For targets at or below `archived`, the archiver writes the object again without the text and removes the job. While the job exists, the chat servers leave that body out when they read the object. Ten days of overlap cost nothing.

And the nightly check for holes, which must always give nothing:

```sql
SELECT chat_id FROM entries WHERE chat_id = ANY ($1)
GROUP BY chat_id HAVING count(*) <> max(seq) - min(seq) + 1;
```

### Should this be a wide-column store?

Many designs put messages into Cassandra or ScyllaDB. The shape fits as if made for it: the chat and a [time bucket](https://sanoy24.github.io/system-design-academy-site/specialized-databases/index.md#large-partitions-and-time-bucketing) as the partition, the message number as the order inside. Discord does it. Compare:

| | 16 shards of PostgreSQL | Wide-column cluster |
|---|---|---|
| Lock, number, entry and job together | One transaction | No. The number must come from elsewhere |
| More machines | Shards are split, by us | Add a node, the cluster moves the data |
| Machines for 12 TB, three copies | 48 | About 10, at 4 TB each |
| Old entries | Deleted by the archiver | Can stay, disks are cheap there |
| Deletes | A changed row | A tombstone, [which costs reads later](https://sanoy24.github.io/system-design-academy-site/specialized-databases/index.md#tombstones) |

The third row is the strongest argument against us, the first the reason why we stay. With several copies that may each accept a write, "the next number" needs a round of agreement for each message, or a single owner for each chat. Discord first saw [an edit and a delete of the same message at the same time](https://discord.com/blog/how-discord-stores-billions-of-messages) leave a row without its author, which our lock excludes.

**When would we change?** When the shards are split because of disks again and again. At **five times our traffic** we would need 80 shards, 240 machines, and about $200,000 a month for them. Then we would move only `entries` to such a cluster, and leave `chats`, members and jobs in PostgreSQL, on few and small shards. The price: number and entry are now two writes. The entry goes first into a small table beside the counter, and a worker copies it over.

## Build it

The phone is the part that is most often wrong. `chat.py` is a whole chat in one file, with real sockets and lines of JSON in place of WebSockets. It has two gateways, a store with the unique rule, a fast path that loses three of ten entries, and answers that get lost as often. Five devices of three people write 40 messages each. In the middle, gateway 1 is killed. The five minutes are half a second here.

```python
import asyncio
import json
import random
import sqlite3
import uuid

LOSS = 0.3                     # of the fast path, and of the answers
MEMBERS = {"Ana": 2, "Ben": 2, "Cem": 1}                 # and devices
gateways, registry = {}, {}      # name: Gateway, (user, device): name
count = dict.fromkeys(("fast path", "sync", "repeats", "connects"), 0)

db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE chats (chat_id INTEGER PRIMARY KEY, last_seq INTEGER);
CREATE TABLE entries (chat_id, seq, sender, id, body,
  PRIMARY KEY (chat_id, seq), UNIQUE (chat_id, sender, id));
INSERT INTO chats VALUES (7, 0);
""")


# --- The chat server ----------------------------------------------
def send(user, id, body):
    """One transaction. A repeat gets its first number."""
    with db:                     # SQLite allows one writer at a time
        old = db.execute("SELECT seq FROM entries WHERE sender = ? "
                         "AND id = ?", (user, id)).fetchone()
        if old:
            count["repeats"] += 1
            return old[0]
        seq, = db.execute("UPDATE chats SET last_seq = last_seq + 1 "
                          "RETURNING last_seq").fetchone()
        db.execute("INSERT INTO entries VALUES (7, ?, ?, ?, ?)",
                   (seq, user, id, body))
    entry = {"seq": seq, "from": user, "id": id, "body": body}
    for who, name in list(registry.items()):              # fast path
        if random.random() > LOSS and name in gateways:
            gateways[name].push(who, {"type": "entry",
                                      "entry": entry})
    return seq


def after(seq):
    rows = db.execute("SELECT seq, sender, id, body FROM entries "
                      "WHERE seq > ? ORDER BY seq LIMIT 100", (seq,))
    return [dict(zip(("seq", "from", "id", "body"), r)) for r in rows]


# --- A gateway: sockets, and nothing that would be missed ----------
class Gateway:
    async def start(self, name):
        self.name, self.sockets = name, {}
        self.server = await asyncio.start_server(
            self.serve, "127.0.0.1", 0)
        self.port = self.server.sockets[0].getsockname()[1]
        gateways[name] = self

    def push(self, who, frame):
        if who in self.sockets:
            line = json.dumps(frame).encode() + b"\n"
            self.sockets[who].write(line)

    async def serve(self, reader, writer):
        who = tuple(json.loads(await reader.readline()))
        self.sockets[who], registry[who] = writer, self.name
        try:
            while line := await reader.readline():
                f = json.loads(line)
                if f["type"] == "send":
                    seq = send(who[0], f["id"], f["body"])
                    if random.random() > LOSS:
                        self.push(who, {"type": "sent", "id": f["id"],
                                        "seq": seq})
                elif f["type"] == "sync":
                    self.push(who, {"type": "entries",
                                    "list": after(f["after"])})
        except ConnectionError:
            pass
        finally:
            if self.sockets.get(who) is writer:
                del self.sockets[who]
            writer.close()

    def die(self):
        del gateways[self.name]
        self.server.close()
        for writer in list(self.sockets.values()):
            writer.transport.abort()


# --- A device -----------------------------------------------------
class Device:
    def __init__(self, user, number):
        self.who = (user, number)
        self.log, self.early, self.waiting = [], {}, {}

    def write(self, body):
        self.waiting[str(uuid.uuid4())] = body            # a clock
        self.resend()

    def resend(self):
        for id, body in self.waiting.items():
            self.tell({"type": "send", "id": id, "body": body})

    def tell(self, frame):
        if self.writer:
            self.writer.write(json.dumps(frame).encode() + b"\n")

    def take(self, entry, way):
        seq = entry["seq"]
        if seq <= len(self.log) or seq in self.early:
            return                                        # known
        count[way] += 1
        self.early[seq] = entry
        while len(self.log) + 1 in self.early:
            entry = self.early.pop(len(self.log) + 1)
            self.log.append(entry)
            self.waiting.pop(entry["id"], None)        # ours: a tick
        if self.early:                                    # a gap
            self.tell({"type": "sync", "after": len(self.log)})

    async def live(self):
        while True:
            self.writer = None
            await asyncio.sleep(random.random() * 0.2)
            gate = random.choice(list(gateways.values()))
            try:
                reader, self.writer = await asyncio.open_connection(
                    "127.0.0.1", gate.port)
                count["connects"] += 1
                self.tell(self.who)
                await self.talk(reader)
            except OSError:
                pass

    async def talk(self, reader):
        while True:                  # first what we missed, then ours
            self.tell({"type": "sync", "after": len(self.log)})
            try:
                async with asyncio.timeout(0.5):      # "5 minutes"
                    while line := await reader.readline():
                        f = json.loads(line)
                        if f["type"] == "entry":
                            self.take(f["entry"], "fast path")
                        elif f["type"] == "sent":
                            self.waiting.pop(f["id"], None)
                        else:
                            for entry in f["list"]:
                                self.take(entry, "sync")
                            self.resend()
                return                   # the gateway is gone
            except TimeoutError:
                pass


async def main():
    for name in ("gateway 1", "gateway 2"):
        await Gateway().start(name)
    devices = [Device(user, n) for user, many in MEMBERS.items()
               for n in range(many)]
    lives = [asyncio.create_task(d.live()) for d in devices]
    await asyncio.sleep(0.5)
    for n in range(1, 41):
        for d in devices:
            d.write(f"{d.who[0]} {d.who[1]}: {n}")
        await asyncio.sleep(0.02)
        if n == 20:
            gateways["gateway 1"].die()
            print("gateway 1 is dead")
    await asyncio.sleep(2)                                # at rest
    last, = db.execute("SELECT last_seq FROM chats").fetchone()
    stored, = db.execute("SELECT count(*) FROM entries").fetchone()
    print(f"written {len(devices) * 40}, stored {stored}, "
          f"last number {last}")
    equal = all(d.log == devices[0].log for d in devices)
    print("equal logs:", equal,
          "| complete:", len(devices[0].log) == stored,
          "| still waiting:", sum(len(d.waiting) for d in devices))
    print(count)
    for life in lives:
        life.cancel()


asyncio.run(main())
```

One run. The last line varies:

```text
gateway 1 is dead
written 200, stored 200, last number 200
equal logs: True | complete: True | still waiting: 0
{'fast path': 696, 'sync': 304, 'repeats': 11, 'connects': 6}
```

Read `Device`:

- `write` puts the message into `waiting` before it sends. A message leaves `waiting` in two ways: by `sent`, or by seeing it in the log. The second way is what saves a lost answer.
- `take` accepts an entry from anywhere: fast path or sync, early, late or twice. There is one place where the log grows, and it grows only by the next number.
- `talk` asks before it sends again. It does this every half second, and not only after a new connection. That one `timeout` is what finds the lost last entry.
- The `registry` still names the dead gateway for a while. The program does not care, and this is the point.

200 messages were written and 200 stored, although some were sent more than once. About 300 of 1,000 entries came by `sync`, as they should, when three in ten are lost.

## What it costs

`cost.py` uses the list prices of Amazon in Virginia, from [its public price files](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/using-ppslong.html), read on 27 December 2026: load balancer as published on 10 December, storage on 14 December, traffic on 16 December, databases on 18 December, machines and Redis on 24 December. A [unit of the load balancer](https://aws.amazon.com/elasticloadbalancing/pricing/) carries 100,000 open TCP connections. Our own assumptions: a frame of 400 bytes, 1.3 connected devices for each receiver, 100 bytes for a beat, 120 bytes for an archived entry after compression, and 120 million active chats a month.

```python
HOURS, G = 730, 2**30                    # a month; Amazon's "GB"
SENT, MONTH = 400e6 / 86_400, 730 * 3600
MESSAGES = SENT * MONTH


def tiers(amount, steps):
    total, start = 0, 0
    for end, price in steps:
        total += max(0, min(amount, end) - start) * price
        start = end
    return total


OUT = [(10_240, .09), (51_200, .085), (153_600, .07),
       (float("inf"), .05)]
copies = SENT * 5.8 * 1.3 * 400 * MONTH / G      # to 1.3 devices each
beats = 50_000 * 100 * MONTH / G
archive = MESSAGES * 120 / G                     # new in each month
parts = {
    "48 databases, 8 cores, 64 GB": 48 * .956 * HOURS,
    "  their disks, 1,200 GB each": 48 * 1200 * .115,
    "48 gateways": 48 * .145 * HOURS,
    "21 chat servers, 6 pushers, 3 archivers":
        30 * .0725 * HOURS,
    "6 Redis servers, 13 GB": 6 * .219 * HOURS,
    "network load balancer": (.0225 + 15 * .006) * HOURS,
    f"bytes to phones, {(copies + beats) / 1024:.0f} TB":
        tiers(copies + beats, OUT),
    "archive: 120 million new objects": 120e6 * 5e-6,
    "archive: storage after a year": archive * 12 * .023,
}
total = sum(parts.values())
for name, dollars in parts.items():
    print(f"{name:42}{dollars:8,.0f}")
print(f"{'together, dollars a month':42}{total:8,.0f}")
print(f"{'for a million messages':42}"
      f"{total / MESSAGES * 1e6:8.2f}\n")

five = 400e6 * 365 * 5 * 291 / G
print(f"entries of five years: {five / 1024:,.0f} TB")
print(f"  in the databases, three copies, disks alone: "
      f"{five * 3 * .115:8,.0f}")
print(f"  in object storage:                           "
      f"{tiers(archive * 60, [(51_200, .023), (2e6, .022)]):8,.0f}")
```

```text
48 databases, 8 cores, 64 GB                33,498
  their disks, 1,200 GB each                 6,624
48 gateways                                  5,081
21 chat servers, 6 pushers, 3 archivers      1,588
6 Redis servers, 13 GB                         959
network load balancer                           82
bytes to phones, 45 TB                       3,996
archive: 120 million new objects               600
archive: storage after a year                  375
together, dollars a month                   52,804
for a million messages                        4.34

entries of five years: 193 TB
  in the databases, three copies, disks alone:   68,255
  in object storage:                              1,846
```

Not included: people, support, logs, backups, traffic between zones, pushes, tax and discounts.

- **Three quarters of the bill are the databases**, and their number comes from the size of the entries. This is the line to work on. A smaller window than 90 days, or `id` stored in 8 bytes less, is worth more than any faster chat server.
- **A million messages cost $4.34.** One person costs half a cent a month. For a free service, that is what a user must bring in.
- **Without the archiver** the disks alone would cost $68,000 a month after five years, more than everything together today, and each shard would have 12 TB. In object storage it is $1,800.

### How much of it do you need?

| Size | Build | Leave out |
|---|---|---|
| **Start**, up to some 10,000 people | One or two servers with sockets and logic together, one managed PostgreSQL with a standby, pushes through the provider directly | Redis, gateways, shards, archive |
| **Growing**, towards a million | Gateways apart, the registry, pushers, batches of marks | Shards, until the entries pass about a terabyte |
| **Large**, our brief | All of it | A wide-column store |

What must be right from the first day, because it is hard to change later: the number from the row of the chat, the `id` from the phone, positions and `sync`, edits and deletes as entries, `chat_id` in every key, and presence only for open chats.

If you do not want to build it at all, several companies sell chat as a service, and [Matrix](https://spec.matrix.org/latest/) is an open protocol with finished servers.

## Find the limits, then scale

**The first limit is not ours.** Suppose half of the copies find nobody connected. Then 33,000 pushes a second leave at the peak, and half of them go to Android. FCM allows [600,000 a minute for a project](https://firebase.google.com/docs/cloud-messaging/throttling-and-quotas) by default, which is 10,000 a second. Ask for more before you start. The next step is one push for each person and chat in a minute, with a count in place of the text.

That page has a second trap. Android messages with a collapse key are limited to a burst of 20 for each app and device, and then one every 3 minutes. A lively group reaches that at once. So there we send them without a key, and the app itself replaces the notification of the same chat. On iPhones the collapse name is the chat.

**The second is the space.** At twice the traffic, 32 shards. A shard is split by using its replicas: one becomes the primary of the second half, the map says so, and each side deletes what is not its own, table by table, since each of the 64 holds a fixed set of chats. For this the map knows 1,024 small parts, and a machine holds 64 of them, [as always with logical shards](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md).

**The third is a chat that everybody writes in.** One lock takes about 400 entries a second here. 200 people cannot type that. A group of 100,000 with a robot can. See [Extend the design](https://sanoy24.github.io/system-design-academy-site/design-messaging/index.md#what-if-a-group-is-very-large).

## When parts fail

| What fails | What people notice | Why, and what we do |
|---|---|---|
| Phone, no network | Clocks beside their own messages, old chats readable | After a day "not sent". On connect: first `sync`, then what waits |
| Phone lost or broken | Nothing is lost for the others | A new one reads the history. Close the old login, delete its token |
| One gateway | Up to 50,000 are offline for some seconds. "Online" is wrong for up to 90 s | Random wait, other gateways. Up to 2 s of marks come again |
| Chat servers, one | Nothing, or one `try_again` | The gateway asks another |
| Chat servers, all | Clocks. No history | `try_again`, 503. Nothing with a tick is touched |
| Redis | Messages come 5 s late, by push. No "online", no "typing", ticks are late | No fast path. Push, then comparison. Heads come from the replicas |
| Pushers | People who are away hear nothing | Jobs wait in the shard. Phones that connect find everything |
| Notification service | The same | Jobs come back every 30 s |
| Primary of a shard | A sixteenth of the chats show clocks for a minute or so | A replica takes over. Reading goes on |
| A whole shard | These chats: `try_again` and 503 | All others work. The other tables of a person are on other shards |
| Object storage | 503 for months that are archived | Archiver waits, nothing is deleted. Newer history works |
| Archiver | Nothing, for weeks | The rows stay, but disks grow by 7 GB a day for each shard |
| A zone | See [where the parts stand](https://sanoy24.github.io/system-design-academy-site/design-messaging/index.md#where-the-parts-stand) | |
| A bad release of the phone app | Wrong marks, strange repeats | The unique rule and `greatest` hold. A limit for each device stops a loop |

**Redis away** deserves a second look. All fast paths fail at once, so for each message a push goes out, also to people who are connected: twice as many as usual. And all comparisons go to the replicas. Try it one night.

**So does a bad app.** You can take back a server in a minute. An app stays on phones for years. So the server must be able to say "stop": a limit for each device, a longer pause in the answer to `sync`, and a smallest version that may connect.

## Run it every day

The general part is in [the first design](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#run-it-every-day). This is special here:

**Old apps live for years.** An app that receives a `kind` it does not know must count it, keep it, and show "please update". If it drops the entry, its log has a hole for ever, and it will ask for that number again and again.

**A failover** of a shard loses nothing with a tick, if the new primary is a replica that has confirmed everything. With `ANY 1` of two, that may be either one. Whatever does the switch must compare how far both are, and take the one that is ahead. Otherwise phones have seen entries that the server no longer knows.

**Restore a shard to an earlier time.** This is the dangerous case, for a reason that few plans mention. You go back from 10:05 to 9:55. Chat 7 had 820 entries, and now it has 800. **The phones have 820.** The next message gets number 801, and the phones ignore it, because they have an 801 already. The steps:

1. Stop the chat servers for this shard. People see clocks.
2. Restore to a new machine. Delete all heads in Redis.
3. For every chat: `UPDATE chats SET era = era + 1, era_from = last_seq`. The **era** says "after a restore, count again from here". It is part of every `sync` and `entries` frame.
4. A phone that has a lower era keeps its log up to `era_from`, and takes everything above out of it. Its own messages among them wait again, with the same `id`. Those of others it shows as "only on this phone".
5. `user_chats` on other shards may be ahead. Make list jobs for all stays that began or ended since 9:55, in the backup and in the log of the chat servers.

The era costs two columns, and it cannot be added to phones afterwards.

**Rights.** Chat servers may insert entries and change `chats`, marks and bodies, and may not delete rows. Only the archiver may delete entries and write to the archive. The pusher reads members and changes jobs. No program may list all chats of all people.

## Know that it works

| Measure | Normal | Wake somebody when |
|---|---|---|
| `send` answered with `sent` or a refusal that is right | Over 99.95% | Below 99.5% for 5 minutes |
| **Test pair**: two devices on two gateways write to each other each 10 s | Under 0.5 s | Over 5 s for 3 minutes |
| **Test phone without a fast path** | Has every entry within 5 minutes | **At the first one missing** |
| Oldest push job that is due | Under a second | Over 60 s |
| Holes in the nightly sample | **0** | At the first one |
| Connections lost, a second | Hundreds | Over 5,000 for 10 s, without a release |

**The third line is the one that nobody has.** When the fast path works, a broken `sync` is invisible. So one test phone has its fast path switched off, always, and must still end with the full log.

**What does 99.95% allow?** 22 minutes in a month, or 6 million of 12 billion messages with a clock that lasts.

Look at these in working hours:

- **Share of entries that arrive by `sync`** on connected phones. Near zero. If it rises, the fast path is losing, and people feel it only as slowness.
- **Age of the oldest row** in each shard. Over 125 days means that the archiver stands still.

## Security and abuse

**Ask for the member each time.** Who may read a chat is not decided at login. `sync`, history, `open`, and each `typing` look at `chat_members`. The classic hole is `GET /v1/chats/8/entries` with somebody else's number.

**A connection lives longer than a login.** When a person signs out a lost phone, the registry says where it is connected. Tell that gateway to close, delete the push token, and refuse the login. All three.

**Other sites can open a socket to you.** Check the `Origin` in the handshake, [as explained before](https://sanoy24.github.io/system-design-academy-site/realtime/index.md#authentication-and-security).

**Presence is a tool for stalkers.** A script that opens a chat with a stranger learns when that person sleeps. So `open` answers only for people who have both written in the chat, and each person can switch it off, which also hides the others from them.

**Strangers and spam.** The first message to somebody who has never answered lands apart, without a push and without a preview of links. Limit new chats for each account: 20 a day are plenty for a person. If Ben blocks Ana, Ana's messages are stored, but Ben gets no push, and Ben's phones hide them and send no `got`. In a chat of two, Ana keeps seeing one tick.

## Worked example: midnight on New Year's Eve

At 23:59 traffic is at its usual peak. At 00:00 everybody writes at once: five times the peak, **69,000 messages a second**, for ten minutes. At 00:02 gateway 12 dies. What happens?

| Part | Needs at midnight | Has |
|---|---|---|
| Gateways | 1.5 million sockets, 330,000 copies a second, 6,900 each | Fine |
| Chat servers | 69,000 and 5,000 comparisons a second: 50 servers | 21 |
| Shards | 4,340 sends a second each | About 5,000 on the laptop |
| Marks | 24 batches a second as before, with up to 1,050 rows | Five times the rows |
| Pushes | Up to 167,000 a second | Far above any quota |

**The chat servers break first.** 21 servers do 31,500 a second. The others get `try_again`, and phones repeat after 1, 2, 4 seconds. Without the random wait that doubles, each refused message would come back at once, and the servers would only refuse. But they hold nothing, and we know the date. Start 60 servers in the afternoon.

**The shards cannot be doubled in an afternoon.** 4,340 a second is close to what the test could do. So take away what is not a message. On that evening, by a switch that was tried before:

1. "Typing" and "online" are off from 23:55.
2. Marks are collected for 10 seconds in place of 2. The ticks come late, and a row changes once and not five times.
3. Phones compare positions every 15 minutes. The answer to `sync` says so.
4. Push jobs are due after 30 seconds, and one push for each person says "12 new messages".
5. Archiver and nightly checks are off until the 2nd of January.

**Gateway 12 dies at 00:02.** Its 50,000 phones come back within ten seconds, about 5,000 in each. Their questions go to the replicas. What was written meanwhile is found by `sync`.

**What would have broken it?** A design that tells all contacts who is online: at midnight 10 million people open the app. Or ticks one by one: 805,000 commits a second.

## Extend the design

### What if we must not be able to read the messages?

**End-to-end encryption** means: only the devices of the people in a chat have the keys. The server carries closed envelopes. A [paste](https://sanoy24.github.io/system-design-academy-site/design-pastebin/index.md) could put its key into the link. Here the keys belong to people, and each person has several devices.

**Do not invent the cryptography.** Not the algorithms, not the order of the steps, not "a small simplification". The protocols below were examined for years. Use a library that others also examine, such as [Signal's own](https://github.com/signalapp/libsignal), and design only what is around it.

**Keys.** Each device makes an **identity key**, a pair of a private and a public half. The private half never leaves it. The server keeps a directory with the public half of each device, and a stock of **one-time prekeys**: public keys, each for the start of one conversation. They are there so that Ana can begin while Ben's phone is off. PQXDH, the Signal protocol for this step, is [designed for asynchronous settings](https://signal.org/docs/specifications/pqxdh/) of exactly this kind. The server gives each one-time key away once:

```sql
DELETE FROM one_time_keys
WHERE (user_id, device_id, key_id) IN (
  SELECT user_id, device_id, key_id FROM one_time_keys
  WHERE user_id = $1 AND device_id = $2
  LIMIT 1 FOR UPDATE SKIP LOCKED)
RETURNING key_id, key;
```

Phones fill up their stock when it gets low. If it is empty, a conversation still starts with a reusable signed key, and is a little less protected at its first message. So limit how many bundles one account may take, or a stranger empties the stock.

**Messages between two people.** From the shared secret, the [Double Ratchet](https://signal.org/docs/specifications/doubleratchet/) makes a new key for each message, and both sides delete it after use. **Forward secrecy** means: who steals the keys of today cannot open the envelopes of yesterday, because those keys no longer exist. (The texts on the stolen phone are open, of course.) The ratchet also mixes in new secrets with each answer, so that a thief who only copied the keys is locked out again after a while. It copes with lost and late messages, which suits us.

**Several devices.** An envelope fits one device. Ana writes to Ben, who has a phone and a laptop, and Ana has a laptop too: **three envelopes for one message**. [Sesame](https://signal.org/docs/specifications/sesame/), Signal's rules for this, keeps a mailbox for each device. If Ana's list of Ben's devices is old, the server refuses, says what has changed, and the phone encrypts again. In our API this is one more error, `devices_changed`, repeated with the same `id`.

**Groups.** A group of 200 with 1.3 devices each has about 260 devices. 260 envelopes for each "ok" would be too much for a phone. With **sender keys**, each device makes one key for its own messages in this group and sends it once to every other device, in single envelopes. After that, one ciphertext serves all, and the server makes the copies, as before.

The price comes when somebody leaves. Everybody must throw away their sender key, because the one who left knows it, [as WhatsApp's white paper describes](https://www.whatsapp.com/security/WhatsApp-Security-Whitepaper.pdf). If all 199 others write again, that is 199 × 259 = 51,500 envelopes for one leave. The newer standard **MLS**, [RFC 9420](https://www.rfc-editor.org/rfc/rfc9420.html), arranges the keys of a group in a tree, "with costs that scale as the log of the group size". For groups of thousands that is the way.

Our order helps here. The leave has a number, and a phone that sees entry 813, "Ben left", makes new keys before it writes again.

**A new device** has no old keys. For it the server's history is a pile of envelopes that were closed for others. So the old phone packs the recent chats, encrypts them for the new device, and sends the package through object storage. Older messages stay on the old phone, or in a backup whose key only the person has. If that key and the phone are lost, **the history is gone, and nobody can help**. This contradicts the brief: "history is kept for as long as the account exists". You cannot have both without such a backup. Say so before you promise either.

**A swapped key.** The server hands out the public keys. A dishonest or hacked server could give Ana a key of its own in place of Ben's, and read along. The protocol cannot see this alone: without a check, the parties [receive no cryptographic guarantee as to who they are communicating with](https://signal.org/docs/specifications/pqxdh/). So the app shows a number or a QR code made from the identity keys of both, which the two compare when they meet, and it writes a line into the chat when a key changes. Few people compare, so WhatsApp added **key transparency**: a public record of all key changes that [clients check automatically](https://engineering.fb.com/2023/04/13/security/whatsapp-key-transparency/), and in which a server cannot quietly show two people different keys.

**What the server still sees:** who writes to whom, when, how often, how long the text is, from which address, who is in which group, and how many devices everybody has. Signal hides the sender of a message [even from its own server](https://signal.org/blog/sealed-sender/), but not the receiver.

**What changes in our design:**

| Part | With end-to-end encryption |
|---|---|
| `entries` | Keep number, author, time. No `body` |
| New: `mailbox`, one row for each device and entry | The envelope. Deleted after `got` from that device |
| Archive and server history | Gone. A backup that the person encrypts |
| Search | On the phone, over what the phone has |
| Previews of links | Made by the sender, inside the envelope |
| Push text | "New message". On iPhones a small part of the app may [decrypt it before it is shown](https://developer.apple.com/documentation/usernotifications/modifying-content-in-newly-delivered-notifications), in about 30 seconds |
| Delete for all | A request to the other phones. We cannot check it |
| Spam and crime | We see patterns, not texts. Reports come from a receiver, who sends the open text along |
| A browser tab | A device with keys of its own |

What does not change is nearly everything else: gateways, registry, `seq`, `sync`, marks, pushers, the lock. Order and delivery never needed the text.

### What if we become as large as WhatsApp?

In 2020 WhatsApp delivered [roughly 100 billion messages a day](https://techcrunch.com/2020/10/29/whatsapp-is-now-delivering-roughly-100-billion-messages-a-day), and in 2025 it had [more than 3 billion people using it every month](https://techcrunch.com/2025/05/01/whatsapp-now-has-more-than-3-billion-users/). That is **250 times our messages**. Let our own numbers grow with it, and see which part gives up:

| | Our brief | 50 times | 250 times |
|---|---|---|---|
| Messages a day | 0.4 billion | 20 billion | 100 billion |
| A second, peak | 13,900 | 694,000 | 3.5 million |
| Connected at once | 1.5 million | 75 million | 375 million |
| Gateways of 50,000 | 30, and 18 spare | 1,500 | 7,500 |
| Shards, if we keep 105 days | 16 | 800 | 4,000 |
| Entries in them, one copy | 12 TB | 0.6 PB | 3 PB |

(Connected people and gateways in the last two columns are our numbers multiplied, not published ones.)

**Gateways only get larger.** With 2 million connections each, as in WhatsApp's report of 2012, 375 million need 188 machines and not 7,500. But then a restart sends 2 million phones away, and a careful drain takes an hour. Somewhere between, perhaps at 500,000, is a good size.

**12,000 database machines are the wrong answer.** WhatsApp gives another one. Its servers are not the archive. A message is [deleted from the servers once it is delivered](https://www.whatsapp.com/legal/privacy-policy), and undelivered ones after 30 days. With end-to-end encryption this costs nothing, since the server's copy is useless to anybody else. Work it out with an example: 100 billion messages with 4.8 receivers and 1.3 devices are 624 billion envelopes a day. If one waits an hour on average, and has 500 bytes, then **13 TB** are waiting at any moment, for the whole world. That is about what our small system has on its shards. **What you keep decides the size of a chat system, much more than what you carry.**

**Then cut it into cells.** A [cell](https://sanoy24.github.io/system-design-academy-site/multi-region/index.md#cells) is a complete copy of our design, with gateways, chat servers, Redis and shards, for a fixed group of people:

```mermaid
flowchart TB
  P[Ana's phone] --> W[Directory:<br/>person → cell]
  P --> A
  subgraph A[Cell 17, Europe]
    direction LR
    a1[Gateways, chat] ~~~ a2[(Shards)]
  end
  subgraph B[Cell 88, Asia]
    direction LR
    b1[Gateways, chat] ~~~ b2[(Shards)]
  end
  A -- "entry, signed by the cell" --> B
```

1. The phone asks a small directory once, "which cell is mine?", and keeps the answer.
2. **A chat lives in one cell**, where it was made. That cell gives the numbers, so order needs no agreement between cells.
3. If Ben lives in another cell, the two chat servers talk. The fast path has one more hop. Ben's phone sends its positions to its own cell, which asks the others for foreign chats.
4. A cell of 20 million people a day, twice our brief, means 125 cells for 100 billion messages.

Why not one enormous system? A bad release, a full disk or a wrong setting then takes 1 of 125 people, and not everybody. And each cell stays at a size that somebody has tested. The price is the traffic between cells and moving people between them, for which [the chapter on regions](https://sanoy24.github.io/system-design-academy-site/multi-region/index.md) has the steps. If most chats stay in one country, choose cells by country, and few entries travel.

### What if a group is very large?

With 100,000 people, it is another product with the same screen. One message would be 100,000 lookups and copies, and the ticks would need the lowest of 100,000 marks. So: no ticks, no presence, no push for each entry. The chat keeps its log and its numbers. Members who look at it subscribe to the channel of the chat. The others see "812 new" when they open the app, because the head minus their mark says so. **The work moves from the writer to the readers.** When that is right and when it is not is the main question of [the next design](https://sanoy24.github.io/system-design-academy-site/design-social-feed/index.md).

## Other designs you will meet

**Every gateway hears every message.** A single channel, and each gateway keeps what is for its people. Right for two or five servers. With 48 servers, a message for one person is thrown away by 47, and adding a gateway makes all others busier.

**A queue for each person.** Each entry is copied into the inbox of every member, and a phone reads one line of numbers, not thirty. Comparing positions becomes one question in place of 30, and Messenger was built like this. The price is 4.8 writes for each message, 200 in a large group. It fits very well if messages are deleted after delivery, so it returns in our encrypted variant.

**Kafka in the middle.** The sender's message goes into a log that is partitioned by chat, and workers store and deliver it. The partition gives the order. Good when ten other systems want every message. For us "one tick" would then mean "in Kafka", members would have to be checked before, and a phone that asks "what is number 812?" needs the database anyway.

**Snowflake numbers in place of `seq`.** [Numbers from time and machine](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md) need no lock, and sort nearly right. A gap is then invisible: after 1,000 comes 5,000, and nobody can say if something is missing.

**Polling.** The phone asks every few seconds. No sockets, no gateways, no registry. With 1.5 million phones and 3 seconds it is 500,000 questions a second. With 2,000 phones it is 700.

## Questions a reviewer will ask

<details><summary>Why no exactly-once delivery?</summary>

Because nobody can build it over a network that loses answers. We have something that looks the same: phones repeat until they get an answer, and `id` and `seq` make each repeat harmless, once at the store and once at the receiver. The effect happens once. The frames do not.
</details>

<details><summary>The row lock is a bottleneck. Why not a faster counter in Redis?</summary>

It is a bottleneck of 400 entries a second for one chat of at most 200 people. A counter in Redis gives a number, and then the insert may fail or come late: we are back at part A, with holes that phones will search for. If Redis loses its last second in a failover, two entries get the same number. The lock costs us nothing that we need.
</details>

<details><summary>Ben's laptop is open at the office and Ben is at home. The laptop answers "got". Does the phone stay silent?</summary>

With our rule, yes, and that is a real weakness. The mark belongs to the person. To repair it, a device says in `sync` and `got` whether somebody has touched it in the last two minutes. An idle device moves the ticks, but the pusher sees that no active device has the entry, and sends the push anyway. The price is one column more, and now and then a push for something that was already seen.
</details>

<details><summary>A phone was without a network for a week. What happens?</summary>

It connects and sends its positions. A person receives some 190 entries a day here, so about 1,300 are waiting, 400 KB. They come in pages of 100 for each chat, and the last page is on the screen first. Its own messages from that week were never sent. Those older than a day say "not sent". Pushes from the week are not all there: Apple keeps one for each app. That is harmless, since a push is only a bell. After a year the same thing would take much longer, so a phone that was away for over 30 days starts like a new device: the last 100 of each chat, the rest when somebody scrolls.
</details>

<details><summary>The clock of a phone is wrong by two days. What breaks?</summary>

The order does not, since `seq` and `at` come from us. "Online for 71 seconds" and "typing for 6" are counted, not compared. One thing breaks that we cannot repair: if the clock is off by months, the certificate of the server looks expired or not yet valid, and the phone cannot connect at all. The app should say "check your clock", and not "no network".
</details>

<details><summary>Do phones really need numbers without gaps?</summary>

Gaps can be allowed if each entry also names the one before it. Then the phone sees that the link is broken. That works, costs a few bytes, and is the usual choice when no single place gives the numbers. We have a single place for each chat, so counting is the simplest link there is. It also makes "812 minus 790 unread" a subtraction.
</details>

## Trade-offs

| Decision | Instead of | Because | Redesign when |
|---|---|---|---|
| `seq` from the row of the chat | Clocks, sequences, Snowflake | One order, and a gap means something | One chat needs over 100 entries a second |
| The fast path may lose | Durable queues for each device | Database and position repair all losses | Never. Only the interval changes |
| Compare every 5 minutes | Every minute | The last lost entry is rare, the questions are not | Many people use browser tabs without push |
| Push by the mark, after 5 s | Push by "is online" | Right also when the registry is wrong | 5 seconds are too late for your product |
| Shards by chat | By person | One transaction for each message | Messages are kept only until delivery |
| Presence for open chats | For all contacts | 17,000 reads, not 463,000 | The home screen must show who is there |
| 90 days in PostgreSQL | All, or a wide-column store | The databases stop growing | About five times the traffic |

And when is none of this needed? A help desk inside a shop with 500 open chats needs one server, one table, `send_entry` and polling every 3 seconds. For a team tool, look at a finished product first. Build a chat only if the chat is your product, or if the messages must stay in your house.

## In real systems

**WhatsApp** moved from one key for each person to one for each device in 2021, so that laptops work while the phone is off. The sender's device [encrypts for every device by itself](https://engineering.fb.com/2021/07/14/security/whatsapp-multi-device/), groups use sender keys, and the main device packs recent chats for a newly linked one. Its servers keep a message [only until it is delivered](https://www.whatsapp.com/legal/privacy-policy).

**Discord** keeps everything. It moved from Cassandra to ScyllaDB, from [177 nodes to 72](https://discord.com/blog/how-discord-stores-trillions-of-messages), with trillions of messages. Messages are partitioned by channel and a time bucket. The trouble was not the number of messages but **hot partitions**: a large announcement makes everybody read the same bucket. So a service in front of the database joins equal requests into one query.

**Slack** has [servers that each hold a set of channels](https://slack.engineering/real-time-messaging/), chosen by consistent hashing, and separate gateways that hold the sockets. Its presence follows our rule: a client gets notices only for people "visible in the app screen at any moment". For storage it moved from MySQL shards by workspace to Vitess, so that a table can be sharded [by channel and not only by customer](https://slack.engineering/scaling-datastores-at-slack-with-vitess/).

**Facebook Messenger** built Iris in 2014, [a totally ordered queue of messaging updates](https://engineering.fb.com/2014/10/09/production-engineering/building-mobile-first-infrastructure-for-messenger/) for each person, with separate pointers for what the app has received and what is on disk. The app first loads a snapshot and then only what comes after its pointer.

**LinkedIn** treats a member as online while heartbeats arrive, and [publishes an offline event](https://www.linkedin.com/blog/engineering/product-design/now-you-see-me-now-you-dont-linkedins-real-time-presence-platf) when none came for some time. Without that wait, people on trains would flicker between online and offline.

## Common mistakes

**"The socket accepted it, so it arrived."** The bytes were taken by the operating system. Only the `got` of the phone counts.

**Sorting by the phone's time.** Somebody sets the clock by hand, and all their messages stand at the end of every chat until tomorrow.

**A sequence for `seq`.** It fails under load only, on one phone only, and leaves nothing in any log.

**No comparison of positions.** The test with a gap is green. The message that gets lost is the last one of the evening, which is the one that somebody waits for.

**A new `id` for each attempt.** The unique rule is there, and useless. Make the `id` when the person presses "send", and store it before sending.

**Checking the member before the lock.** Somebody was removed from the group, and their last sentence appears below "was removed".

**Presence for everybody.** It is cheap with 100 people in the office. The cost grows with people × contacts, and the use does not.

**A unique key with the time in it.** The error message goes away, and the duplicates come back.

## Exercises

### 1. A perfect fast path

In `paths.py`, set `LOSS` to 0. Predict how many phones end wrong under each rule, then run it.

<details><summary>Solution</summary>

8,937, 4,913 and 0 of 10,000. Without any loss, most phones still miss something, because they were offline when it was written. Even with the question at a gap, half are wrong: those that were offline at the end, or came back when nothing more was written. So a more reliable broker between the servers would not have helped.
</details>

### 2. Take the rule away

In `chat.py`, remove the lines from `if old:` to `return old[0]`, and the `UNIQUE` rule in the table. What do you expect? Run it, and be ready to press Ctrl+C.

<details><summary>Solution</summary>

One might expect a few duplicates. In fact the program does not come to an end. A message whose answer is lost is stored a second time, with a new number. That new entry can be lost by the fast path, which makes a gap, the gap makes a `sync`, and each answer to a `sync` sends all waiting messages again. So each loss creates new entries, and those create new losses. A duplicate **inside a loop of repair** is an outage. This is why a real server also has the limit for each device.
</details>

### 3. A birthday in the group

A group of 200 has a birthday. All 199 others write one line within a minute, and all phones are connected with the chat open. Count copies, marks one by one, and marks in batches. What does the row lock have to do?

<details><summary>Solution</summary>

199 entries in 60 seconds, 3.3 a second: the lock can do 400. Copies: 199 × 199 = 39,601. Marks one by one: each entry is received and read by all 200 people, 199 × 200 × 2 = 79,600 commits. In batches: each person has one row in this chat, changed at most once in 2 seconds, so at most 200 × 30 = **6,000** row changes, inside batches that go anyway.
</details>

### 4. Messages that disappear

People want messages that disappear 24 hours after they were written, for everybody. What do you change in the tables, the jobs and the phones? What can you not promise?

<details><summary>Solution</summary>

A column `ends_at` on the entry, set by the server from its own clock and the setting of the chat. Every read leaves the body out when `ends_at` has passed, so it is exact even if the cleaner is late. The cleaner empties bodies by a partial index on `ends_at`, and **keeps the row**: deleting it would make a hole in the numbers, and phones would search for it. Phones receive the seconds that remain, not a time. They remove the text themselves, also without a network. A push must not contain the text, since a locked screen does not obey. The archiver never sees a body, as 24 hours are less than 90 days. What cannot be promised: a photo of the screen, a phone with a changed app, and our backups until they end, unless each day's bodies are encrypted with a key that is destroyed.
</details>

## Check your understanding

```quiz
? A phone has entries 1 to 811. Entry 812, the last of the evening, was lost between two servers. The phone is connected, and nobody writes any more. How does it get 812?
% Scenario
- It sees a gap and asks :: A gap needs something behind it. After 811 comes nothing, so the phone sees nothing unusual.
+ By a push after 5 s, or by comparing positions :: Yes. The pusher sees a low mark, and the phone asks within 5 minutes. Both start from what the phone has, and not from what was sent.
- The gateway repeats the frame until it is confirmed :: The gateway may never have received it. In this design it repeats nothing.
- Only when somebody writes 813 :: That would be true without pushes and comparisons. It is the mistake that this design removes.
@ lost last entry

? Two transactions take 41 and 42 from a PostgreSQL sequence. 42 commits first. What can happen?
+ A phone reads 42 and never asks for 41 :: Yes. The number and the moment when an entry becomes visible are not the same.
- PostgreSQL holds 42 back until the transaction with 41 is committed :: Sequences know nothing of transactions. Each entry is visible when its own transaction commits.
- 41 fails, because the order would be broken :: Nothing checks the order. Both commits succeed, and that is why nobody notices.
- Both entries get the same number :: A sequence never gives one number twice. Uniqueness is not the problem here.
@ order

? Ana sends a message, and the answer is lost. Then Ana is removed from the group. The phone repeats the message with the same `id`. What should the server answer?
% Scenario
- `not_member`, since Ana has no right to write any more :: The phone would show "not sent", while everybody can read the message.
- It stores the message again, with a new number :: The group would read it twice, the second time after Ana left.
+ The number that the first attempt got :: Yes. The question is about something that has happened. So look for the id before you check the member.
- Nothing, so that the phone gives up :: It would repeat for a day, and then show something false.
@ repeats

? In one statement, `UPDATE chats ... WHERE chat_id = 7 AND EXISTS (SELECT ... FROM chat_members ...)`, a message of Ben waits for the lock while Ben is removed. What happens after the wait?
% Debugging
- The whole statement starts again and refuses :: Only the condition on the updated row is checked again with new data.
+ The message is stored, although Ben has left :: Yes. It sees the new row of the chat and the old rows of other tables. Lock first, and ask in the next statement.
- PostgreSQL reports a serialization error :: That happens at stricter isolation levels. Read Committed goes on without an error.
- It waits for ever, since the row of the member was changed meanwhile :: The statement waits for the row of the chat only, and that lock ends with the commit.
@ isolation

? The table of entries is partitioned by month. PostgreSQL refuses `UNIQUE (chat_id, sender, id)`. A colleague adds the time to the key, and the error is gone. What did that do?
- Solved it, because the time is the same for a repeat :: The server sets the time when it stores. The repeat arrives later and gets another.
- Made inserts slower, and is otherwise fine :: The cost is small. The lost guarantee is not.
+ Removed the guarantee, since a repeat has another time :: Yes. It is accepted as new. Partition by the hash of the chat, and both keys hold.
- Made the key unique only in one shard :: All entries of a chat are in one shard anyway, so that was never the problem.
@ unique keys

? Why may a gateway collect marks for 2 seconds, although a crash loses them?
+ A mark is a position, and the phone sends it again when it connects :: Yes. The newest number replaces all before it, so nothing has to be made up.
- Because marks are copied to a second gateway :: They are not. The design accepts the loss, since it repairs itself.
- Because ticks are never looked at :: People do look at them, and the pusher uses them. They may be late, not wrong for ever.
- Because Redis keeps them in the meantime :: Redis holds the registry and the heads. The marks go to the shards.
@ marks

? A gateway with 50,000 phones dies. Which part is in danger if they all come back in the same second?
- The other gateways, because TLS is expensive :: 1,064 handshakes for each is noticeable, and well within what a core can do.
- The object storage, because the history is loaded again :: Phones keep their history. They ask only for what is new.
- Redis, because the registry is written again :: 50,000 writes are what it does in every normal second.
+ The replicas, because of 30 chats for each phone :: Yes. About 21,400 questions for each replica in one second, and a tenth of that with a random wait of 10 seconds.
@ reconnection

? Ben's phone loses its network in a tunnel, without closing. How long can Ana see "online", and why is that accepted?
= Up to 90 seconds. Online means that an entry is in the registry. The gateway renews it every 30 seconds while the phone answers, and it ends 90 seconds after the last time. Nobody can notice a silent phone at once. Shorter times would mean three times the writes and more battery. Nothing important depends on it: the pusher looks at the delivered mark and not at "online".
! What removes the entry, if nobody says goodbye?
@ presence

? A group chat is end-to-end encrypted. Ben buys a new laptop and links it. What does the laptop see of last year's messages, and why?
= Nothing from the server. The old envelopes were closed for keys of other devices, and most of those keys are deleted. Ben's phone can pack the chats that it still has, encrypt them for the laptop, and send them over. Otherwise only a backup helps, whose key Ben holds. The server cannot help, and that is the purpose.
! Who has a key that opens the old messages?
@ end-to-end encryption

? You must cut the bill of the brief's system by a quarter. Where do you look first?
% Design challenge
- At the gateways, because 1.5 million connections are the largest number in the design :: They cost about a tenth of the bill. Open connections are cheap.
- At the archive, because it grows for ever :: It grows by some $31 a month, and it is what keeps the databases small.
+ At the days that entries stay in PostgreSQL :: Yes. The databases are three quarters of the bill, and their number follows from the size of the entries.
- At the chat servers, by writing them in a faster language :: All of them together, with pushers and archivers, are 3 percent.
@ cost
```

## Summary

- **Order is a decision, for one chat.** The row of the chat gives the next `seq`, and its lock lasts until the commit. So numbers have no gaps, and nothing becomes visible out of turn.
- **The phone makes the `id`.** Repeats find the first number and use no new one. The rule lives as long as the row, so phones stop after a day.
- **The fast path is for speed, the position is for truth.** A gap shows a lost entry in the middle. Only a **comparison of positions**, on connect, on push and every 5 minutes, finds the lost last one.
- **The pusher looks at the delivered mark**, 5 seconds later, and not at "online". One rule covers people who are away, dead gateways and lost frames.
- **What surrounds the messages is larger than the messages.** Marks are collected for 2 seconds, and **presence** goes only to those who have the chat open.
- **What you keep decides the size.** 105 days fill 16 shards. The archive takes the rest. WhatsApp keeps messages only until they are delivered.
- **End-to-end encryption** needs an identity key and prekeys for each device and sender keys for groups. It takes history, search and push texts from the server, and leaves order and delivery as they are. Who writes to whom stays visible.

In a group of 200 we copied each message to everybody at the moment it was written. Now let one person have 50 million readers, and let each reader follow 500 people. Should a post be copied 50 million times, or should each reader collect 500 lists, every time the app opens? That is the [social feed](https://sanoy24.github.io/system-design-academy-site/design-social-feed/index.md).

## Mastery checklist

```checklist
I can explain three meanings of "in order", and why a phone's clock and arrival both fail
I can write a transaction that numbers entries without gaps, handles repeats, and refuses a member who has just left
I can say which losses a gap reveals, which it does not, and what closes the rest
I can list what each part receives in the ten seconds after a gateway with 50,000 connections dies
I can price ticks and presence, before and after the rules that make them affordable
I can choose partitions for a table that has a unique rule and loses old rows, and say how long the rule holds
I can compare sharded PostgreSQL with a wide-column store for this data, and name the size at which I would switch
I can describe identity keys, prekeys, sender keys and forward secrecy, and what the server still sees
I can say what changes at 250 times the traffic, and why cells limit a failure
```
