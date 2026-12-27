# Lab: Build a Message Queue

> Write a small message broker in Python: acknowledgements, redelivery, prefetch, a log that survives a kill, and fanout.

Source: https://sanoy24.github.io/system-design-academy-site/lab/message-queue/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-25.

## Objective

Build a small message broker in Python. It will keep messages in named queues, hand each one to one consumer, take it back when that consumer dies, and still have it after the broker is killed. Then it will copy one message to several queues. You write it in six steps, and tests tell you when each step is right.

## Prerequisites

- [Delivery and idempotency](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md): acknowledgements, redelivery, at-most-once and at-least-once.
- [Inside a server](https://sanoy24.github.io/system-design-academy-site/inside-a-server/index.md): memory, disk, the page cache and `fsync`.
- [Message queues and RabbitMQ](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md): read up to where it sends you here.
- You should be able to read Python with classes and dictionaries.

## The problem

A shop takes an order. Sending the email, printing the label and charging the card can happen a moment later, done by other programs. If one of those programs is busy, stopped or crashes in the middle of a job, the order must not be forgotten.

A **message broker** is a program that stands between them. A **producer** publishes a message to it. A **consumer** takes messages from a **queue** inside it and does the work.

You are given a broker that has the network part and no queue. It passes a message straight to a consumer. If no consumer is connected, the message is gone, although the producer was told all is well.

## What you need

Python 3.10 or newer and nothing else. No packages, no Docker, no RabbitMQ. Everything runs on your own computer, on the address `127.0.0.1`, port 8320. You need up to four terminal windows.

On macOS and Linux, type `python3` if `python` is not found.

## The files

Press **Download the lab** at the top of the page and unpack the ZIP file. Open your terminals in the `message-queue` folder it contains.

| File | What it is |
|---|---|
| [broker.py](https://sanoy24.github.io/system-design-academy-site/labs/message-queue/broker.py) | Your starting point, with `TODO` comments. All your work is here |
| [server.py](https://sanoy24.github.io/system-design-academy-site/labs/message-queue/server.py) | Puts the broker on the network. Ready made |
| [producer.py](https://sanoy24.github.io/system-design-academy-site/labs/message-queue/producer.py) | Publishes messages and shows the counts. Ready made |
| [consumer.py](https://sanoy24.github.io/system-design-academy-site/labs/message-queue/consumer.py) | Takes messages and "works" on them. Ready made |
| [test_broker.py](https://sanoy24.github.io/system-design-academy-site/labs/message-queue/test_broker.py) | The tests, one group for each step |
| [solution/broker.py](https://sanoy24.github.io/system-design-academy-site/labs/message-queue/solution/broker.py) | One possible answer. Open it after you have tried |

## Start the initial version

In the first terminal, start the broker:

```bash
python server.py
```

In the second, publish three messages:

```bash
python producer.py orders --count 3
```

```text
confirmed 'job 1'
confirmed 'job 2'
confirmed 'job 3'
```

Now start a consumer in the third:

```bash
python consumer.py orders --name A
```

It waits, and nothing comes. The three messages are lost. Publish one more with `python producer.py orders late`, and A receives only that one. Stop the consumer and the broker with Ctrl+C.

## How the code is arranged

- `server.py` calls one broker method at a time, under a lock. So your code needs no locks.
- A `Queue` has a list `ready` of messages waiting, oldest first, and a list of its consumers.
- A `Consumer` has `unacked`, the messages it holds, and `deliver`, a function that sends one message to it. `deliver` only puts the message aside to be sent, so it never waits for a slow program.
- Each `Message` has a `number`, its place in publish order.
- `dispatch` moves messages from `ready` to consumers. Call it whenever a message or some room may have appeared.
- `counts` is written for you.

One difference from RabbitMQ: here, publishing to a queue name creates the queue.

## Guided steps

Run all your tests with `python test_broker.py`. On the untouched starter, all 25 fail. Run one group at a time while you work. To see the same tests pass against the answer, add `--solution`.

### Step 1: a queue

Make `publish` put the message in `queue.ready`, and write `dispatch`: while there is a message and a consumer, take the oldest message and give it to one consumer. Consumers take turns: move the one you chose to the back of the list.

A **delivery tag** is the number a consumer uses to name a message it was given. Count it for each consumer: 1, 2, 3. So tag 1 of one consumer and tag 1 of another are different messages. RabbitMQ does the same for each [channel](https://www.rabbitmq.com/docs/confirms), a session inside a connection.

```bash
python test_broker.py Step1Queue
```

**Expected behaviour:** messages published with no consumer wait, and arrive oldest first. With two consumers, each gets every second message.

### Step 2: acknowledgements

A message that has been delivered is not finished. Until the consumer says so, keep it in `consumer.unacked`. The consumer's "I have finished" is an **acknowledgement**, or **ack**. Only the ack deletes the message.

So a queue has two counts: **ready** (waiting) and **unacked** (delivered, not yet acked).

`ack` must return `False` for a tag this consumer does not hold: one that never existed, one that was already acked, or one that only another consumer holds. RabbitMQ treats all of these as an [error and closes the channel](https://www.rabbitmq.com/docs/confirms). Your broker only refuses.

With `auto_ack`, the consumer asks for no acks. The message counts as finished as soon as it is sent.

```bash
python test_broker.py Step2Acks
```

**Expected behaviour:** `python producer.py --status` shows messages moving from ready to unacked, then disappearing.

### Step 3: a consumer that goes away

When a connection closes, `server.py` calls `cancel`. Everything that consumer had not acked goes back to `ready`.

Put each message back **by its number**, not at the end of the list. It was published before the messages still waiting, so it should be handled before them. Python's `bisect.insort` can insert into a sorted list, with `key=lambda m: m.number`. RabbitMQ also returns a message to its [old position if it can](https://www.rabbitmq.com/docs/confirms).

Set `redelivered` on each one. It warns the next consumer that the work may already have been done. It does not say that it was.

```bash
python test_broker.py Step3ClosedConsumer
```

**Expected behaviour:** another consumer of the queue receives the messages, marked redelivered.

### Step 4: prefetch

So far a consumer is given everything at once, however slow it is. **Prefetch** is the most unacked messages a consumer may hold. Make `has_room` say no when it is full, and dispatch again after an ack.

0 means no limit, and auto-ack has no limit either. RabbitMQ applies prefetch [to each consumer](https://www.rabbitmq.com/docs/consumer-prefetch) in the same way, with 0 meaning no limit.

```bash
python test_broker.py Step4Prefetch
```

**Expected behaviour:** with `--prefetch 1`, `--status` never shows more unacked messages than there are consumers.

### Step 5: durability

Now the broker must remember everything after it is killed. Keep a **log**: a file to which you only append, with one JSON object on each line. Write a line when a queue is declared, a message is published or a message is acked (also by auto-ack). On start, read the lines and rebuild the queues.

The confirm to the publisher is sent when `publish` returns. So the line must be safe **before** that. A write passes through three places:

| Where the line is | What it survives there | The next step |
|---|---|---|
| A buffer inside Python | Nothing | `flush` |
| The operating system's memory (page cache) | A killed broker | `fsync` |
| The disk | A killed broker and a power cut | |

Use `file.flush()` and then `os.fsync(file.fileno())`, in that order, as the [Python documentation](https://docs.python.org/3/library/os.html#os.fsync) says. Without `flush`, `fsync` has nothing new to write.

Know what `fsync` does not cover:

- On Linux it writes the file, but [not necessarily the folder entry](https://man7.org/linux/man-pages/man2/fsync.2.html) that names a new file. The ready-made `sync_directory` does that.
- On Windows, Python calls [`_commit`](https://learn.microsoft.com/en-us/cpp/c-runtime-library/reference/commit), and `sync_directory` does nothing.
- On macOS, `fsync` sends the data to the drive, which [may still hold it in its own cache](https://developer.apple.com/library/archive/documentation/System/Conceptual/ManPages_iPhoneOS/man2/fsync.2.html). A stronger call, `F_FULLFSYNC`, exists for that.

A crash in the middle of an append can leave **half a line** at the end. It was never confirmed, so cut it off (`os.truncate`) before you append anything. If you leave it, your next line is glued to it. A damaged line that is complete is different: let the broker refuse to start, so that someone looks at it.

The log does not record deliveries. After a restart, the broker cannot know which waiting messages a consumer has already seen. So mark **all** of them redelivered. This keeps a useful promise that RabbitMQ also makes: if the flag is not set, the message [has not been seen before](https://www.rabbitmq.com/docs/reliability).

Set `self.log` only after recovery, so that rebuilding does not write the lines again. Keep `last_number` going from where it was.

```bash
python test_broker.py Step5Durability
```

**Expected behaviour:** kill the broker and start it again. Unacked messages are ready again. Acked messages stay gone.

### Step 6: fanout

Sometimes several programs each need every message: one sends the email, another records the order. Give each its own queue. A producer then publishes to an **exchange**, a named point that copies the message into every queue **bound** to it. An exchange that copies to all of them is a **fanout** exchange.

Write `bind` and `publish_fanout`. With no bound queue, the message is dropped, [as in RabbitMQ](https://www.rabbitmq.com/tutorials/tutorial-three-python). The publisher still gets a [confirm](https://www.rabbitmq.com/docs/confirms): confirmed does not mean that anyone will receive it.

Each copy is delivered and acked on its own. Write **one** log line that lists all the queues. Then a crash leaves every copy or none. Bindings go in the log too.

```bash
python test_broker.py Step6Fanout
```

**Expected behaviour:**

```bash
python producer.py --bind news email
python producer.py --bind news audit
python producer.py --exchange news "sale today"
python producer.py --status
```

`--status` shows one ready message in `email` and one in `audit`.

## Watch it work

Use your finished broker, or add `--solution` to `server.py`. Stop all programs and delete `broker.log` and `done.txt`.

A real crash gives a program no time to tidy up. Each program prints its **process id**. Kill it by that number:

| System | Command |
|---|---|
| Windows (PowerShell) | `Stop-Process -Id 1234 -Force` |
| macOS and Linux | `kill -9 1234` |

`consumer.py` waits for `--work` seconds, then adds a line to `done.txt`. That line stands for the real effect, such as an email sent.

**1. Publish with nobody listening.** Start the broker, then:

```bash
python producer.py orders --count 6
python producer.py --status
```

```text
orders: ready=6 unacked=0 consumers=0
```

**2. Two consumers.** Have the command to kill A ready. Start A, then B, each in its own terminal. You then have about 10 seconds before A finishes its first job.

```bash
python consumer.py orders --name A --work 15 --prefetch 2
python consumer.py orders --name B --work 15 --prefetch 2
```

`--status` shows `ready=2 unacked=4 consumers=2`. A holds job 1 and job 2. It prints a message only when it starts on it.

**3. Kill A.** `--status` now shows `ready=4 unacked=2 consumers=1`. B continues with job 3 and job 4. Its first ack makes room, and job 1 is sent to it. About 30 seconds after B started you see:

```text
B: starts 'job 1', tag 3 (redelivered)
```

Jobs 1 and 2 go ahead of jobs 5 and 6, which had never left the queue.

**4. Kill the broker** while B works on job 1. B finishes the job and sends an ack that cannot arrive. On Windows B then says `the broker is gone`. On Linux it may first start job 2, which was already waiting in its connection. "Sent an ack" does not mean that the broker has it.

**5. Restart the broker**, check the counts, and start a new consumer:

```bash
python producer.py --status
python consumer.py orders --name C --work 1
```

```text
orders: ready=4 unacked=0 consumers=0
```

C receives jobs 1, 2, 5 and 6, all marked redelivered, although nobody ever saw 5 and 6. Open `done.txt`: job 1 is there twice, by B and by C. If B also finished job 2, so is job 2.

## Test cases

| Group | It checks |
|---|---|
| Step1Queue | Waiting, oldest first, consumers taking turns, separate queues |
| Step2Acks | Ready and unacked counts, refused acks, auto-ack |
| Step3ClosedConsumer | Messages return, in number order, marked redelivered |
| Step4Prefetch | The limit, room after an ack, a full consumer is skipped |
| Step5Durability | Restart, `fsync` before the confirm, half a line, a killed process |
| Step6Fanout | One copy for each queue, no queue means dropped, restart |

The tests call your broker directly and need no network. A test cannot cut the power, so one test replaces `os.fsync` and checks that the line was in the file when it was called. Use `os.fsync`, not another call.

## Failure scenarios to try

Before each, stop all programs and delete `broker.log` and `done.txt`. Say what you expect first. Scenarios 1 to 3 use one queue, `orders`.

1. **Done, but not acked.** Publish one message. Run `python consumer.py orders --name A --before-ack 30`, and kill it after it prints `did`. Then start B. B receives the message marked redelivered, and `done.txt` has the line twice. If the line were a payment, the customer paid twice. The broker cannot prevent this. The consumer must, as [delivery and idempotency](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md) shows.
2. **Auto-ack.** Publish 5 messages. Start `python consumer.py orders --auto-ack --work 3` and kill it at once. `--status` shows `ready=0 unacked=0`. All five are gone, `done.txt` does not exist, and no new consumer will receive them. RabbitMQ's documentation calls this mode [unsafe](https://www.rabbitmq.com/docs/confirms).
3. **One slow consumer.** Start `--name slow --work 5` and then `--name fast --work 0.5`, both with `--prefetch 0`. Now publish 10 messages. They are dealt out in turn, so slow holds five and fast soon has nothing to do: about 25 seconds in all. Try again with `--prefetch 1` on both. Slow does one job, fast does nine, about 5 seconds.
4. **A confirm that lies.** In your broker, comment out both `flush` and `fsync`. Publish 3 small messages. All are confirmed, and `broker.log` is still empty: the lines are inside Python. Kill the broker and restart it. `--status` says `no queues`. A broker that confirms before it has written loses messages in the same way.
5. **A smaller lie.** Put `flush` back and leave `fsync` out. Kill and restart: all 3 messages are there. A killed process loses nothing it has handed to the operating system. Only a power cut or an operating system crash would show this fault, so killing processes can never prove durability. The test `test_on_disk_before_the_confirm` catches it.
6. **Half a line.** Put `fsync` back. Publish one message and kill the broker. Add some broken text, with no line end, to `broker.log`:

```bash
python -c "open('broker.log','a').write('{half')"
```

Start the broker and publish another. Both messages are there, and the broken text is gone from the file.

Two more things to think about. If the broker dies after `fsync` and before the confirm arrives, the message is stored, but the producer does not know. If it sends again, there are two. And if a consumer's **machine** loses power or its network, no one closes the connection, so your broker may hold its messages for a very long time. RabbitMQ uses [heartbeats](https://www.rabbitmq.com/docs/reliability) to notice this.

## Independent challenges

No steps and no solution. Write a test for each before you write the code.

1. **A message that always crashes.** One message makes every consumer die. Count its deliveries and, after five, move it to another queue. This is a dead-letter queue. See [retries, dead letters and backpressure](https://sanoy24.github.io/system-design-academy-site/failure-handling/index.md).
2. **Later, please.** Let a publisher ask for delivery after 30 seconds. Give the broker a clock that a test can move by hand. What must the log record?
3. **A full queue.** The producer is faster than the consumers for an hour. What should `publish` do at 10,000 messages? This is backpressure, from the same chapter.
4. **Keep the history.** Let consumers read old messages again, from a position they choose, while the broker deletes nothing on ack. Who keeps the position? Then read about [Kafka](https://sanoy24.github.io/system-design-academy-site/kafka/index.md).
5. **A consumer that does the work once.** Give each message a key from the producer, and make `consumer.py` skip a key it has handled. Where must it store the keys so that a kill cannot separate them from the effect? Use the ideas in [delivery and idempotency](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md).
6. **A log that stops growing.** The log keeps every acked message. Rewrite it with only what is still needed, so that a kill at any moment leaves one good log.
7. **Faster confirms.** One `fsync` for each message is slow. Share one among many publishers without confirming anyone early.

## What you learned

- A queue lets the producer and the consumer work at different times.
- Delivery is not completion. An unacked message still belongs to the queue.
- Redelivery saves the message and may repeat the work. At-least-once needs a consumer that can cope with repeats.
- Auto-ack trades that safety for speed, and loses messages when a consumer dies.
- Prefetch decides how much work waits inside one consumer instead of in the queue.
- A confirm is a promise about where the data is. `flush` and `fsync` are different steps, and a process kill tests only the first.
- Fanout copies into queues. A message with no queue to go to is gone.

This broker is a teaching tool. It has no passwords or encryption, one lock for everything, no reconnecting, no checksums, and a log that grows for ever. In RabbitMQ, surviving a restart must also be [asked for](https://www.rabbitmq.com/docs/queues): a durable queue and persistent messages. Use a tested broker for real work.
