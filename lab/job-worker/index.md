# Lab: Build a Job Worker

> Write the store and the worker of a job queue in Python: leases, retries with backoff, dead letters, effects that happen once, and backpressure.

Source: https://sanoy24.github.io/system-design-academy-site/lab/job-worker/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-25.

## Objective

Build the parts of a job queue that decide what happens when things go wrong. Several workers will share one list of jobs. A job will survive a killed worker, wait and try again after a temporary failure, and be set aside when it can never work. Running it twice will not repeat its effect, and a full queue will say no. You write it in six steps, and tests tell you when each step is right.

## Prerequisites

- [Connections, timeouts and retries](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md): retries, exponential backoff, jitter and retry storms.
- [Coordination and locks](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md): leases and fencing tokens.
- [Delivery and idempotency](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md): redelivery and idempotency keys.
- [Message queues and RabbitMQ](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md): poison messages. Its lab built a broker. This lab is about the **worker** side.
- [Retries, dead letters and backpressure](https://sanoy24.github.io/system-design-academy-site/failure-handling/index.md): read up to where it sends you here.
- You should be able to read Python with classes, and simple SQL: `SELECT`, `INSERT` and `UPDATE`.

## The problem

A shop takes an order. Later, a **job** sends the confirmation email and another adds loyalty points to the customer's account. A **worker** is a program that takes jobs from a queue and does them.

The easy version of a worker is a short loop. Then real life happens. The mail service is down for a minute. One address is refused for ever. A worker is killed in the middle of a job. A bug makes one job crash every worker that touches it. Orders arrive faster than emails leave.

## What you need

Python 3.12 or newer and nothing else. No packages, no Docker, no network. The queue is a table in [SQLite](https://docs.python.org/3/library/sqlite3.html), a database in one file that Python includes. You need up to three terminal windows.

On macOS and Linux, type `python3` if `python` is not found.

## The files

Press **Download the lab** at the top of the page and unpack the ZIP file. Open your terminals in the `job-worker` folder it contains.

| File | What it is |
|---|---|
| [jobs.py](https://sanoy24.github.io/system-design-academy-site/labs/job-worker/jobs.py) | Your starting point, with `TODO` comments. All your work is here |
| [db.py](https://sanoy24.github.io/system-design-academy-site/labs/job-worker/db.py) | The tables, and how to open the database. Ready made |
| [targets.py](https://sanoy24.github.io/system-design-academy-site/labs/job-worker/targets.py) | A pretend mail service that can fail. Ready made |
| [worker.py](https://sanoy24.github.io/system-design-academy-site/labs/job-worker/worker.py) | The worker process. Ready made |
| [enqueue.py](https://sanoy24.github.io/system-design-academy-site/labs/job-worker/enqueue.py) | The producer: adds jobs. Ready made |
| [stats.py](https://sanoy24.github.io/system-design-academy-site/labs/job-worker/stats.py) | Shows counts and dead jobs, and redrives them. Ready made |
| [test_jobs.py](https://sanoy24.github.io/system-design-academy-site/labs/job-worker/test_jobs.py) | The tests, one group for each step |
| [solution/jobs.py](https://sanoy24.github.io/system-design-academy-site/labs/job-worker/solution/jobs.py) | One possible answer. Open it after you have tried |

The programs keep their data in a folder named `data`, made where you run them. `python stats.py reset` deletes it. Stop all workers first.

## Start the initial version

Add two jobs, and let one worker do them. With `--drain` it stops when no job is left.

```bash
python enqueue.py points ann 10
python enqueue.py email bob@example.com "Order 17 has shipped"
python worker.py --name A --drain
```

It works, apart from the attempt number, which stays 0. Now run two workers on one job. Make the mail service slow first, so that their work overlaps:

```bash
python stats.py reset
python targets.py slow 3
python enqueue.py email bob@example.com twice
```

Start these two in two terminals, one right after the other:

```bash
python worker.py --name A --drain
python worker.py --name B --drain
```

Both say they started job 1. `python targets.py sent` shows that Bob got two emails. Then try an outage:

```bash
python targets.py slow 0
python targets.py down
python enqueue.py email bob@example.com "Order 18 has shipped"
python worker.py --name A --drain
```

The worker ends with a traceback and `TemporaryError`. One failed email has stopped all the work. Repair the service with `python targets.py up`.

## How the code is arranged

- A job has a **state**: `ready` (waiting), `running` (a worker has it), `done`, or `dead` (given up).
- `worker.py` calls `store.claim` to get a job, then `jobs.handle`, then prints the result.
- `handle` calls `perform`, which does the work, and records what happened.
- A job has a `kind`: `email` calls the mail service, `points` changes a table in the same database as the queue, and `export` has a bug that ends the whole process.
- `note` adds a line to the history of a job. Add one for each thing that happens: it is how you find out why a job is dead.
- The store never reads the computer's clock or random numbers directly. It uses `self.clock` and `self.rng`, so that tests can set the time and the jitter.

`jobs.py` gives you one helper, `write`. Use it like this:

```python
with self.write() as con:
    row = con.execute("SELECT ...").fetchone()
    con.execute("UPDATE ...")
```

It runs [`BEGIN IMMEDIATE`](https://www.sqlite.org/lang_transaction.html), then `COMMIT`, or `ROLLBACK` if an error leaves the block. SQLite allows only one write transaction at a time, and `IMMEDIATE` takes that place **at the start**. Another process that wants to write waits, here up to 5 seconds. So what you read cannot change before you write. A plain `BEGIN` takes the place only at the first write: two workers can both read the same job, and then one of them gets an error.

The database uses [WAL mode](https://www.sqlite.org/wal.html), so reading the counts does not stop the writer. It works only when all processes are on one computer, not over a network drive.

## Guided steps

Run all your tests with `python test_jobs.py`. On the untouched starter, 28 of the 31 fail. The other three check things that already work and must keep working. Run one group at a time. To see the tests pass against the answer, add `--solution`.

### Step 1: claim a job

To **claim** a job is to mark it as yours. Make `claim` do all of this inside one `write` block:

1. Choose the `ready` job with the smallest `run_at`, then `id`.
2. Set its state to `running`, add 1 to `attempts` and to `token`, and set `lease_until` to now plus `self.lease` (5 seconds).
3. Read the row again and return `Job.from_row(row)`.

A **lease** is ownership that ends by itself at a set time. The **token** is a number that grows with every claim of the job. You use it in step 2.

SQLite can also do this in one `UPDATE ... RETURNING` statement. [`RETURNING` needs SQLite 3.35](https://www.sqlite.org/lang_returning.html), and Python [accepts much older versions](https://docs.python.org/3/library/sqlite3.html), so this lab does without it.

```bash
python test_jobs.py Step1Claim
```

**Expected behaviour:** two workers never get the same job while its lease lasts.

### Step 2: when a worker disappears

A killed worker reports nothing. Let `claim` also take a `running` job whose `lease_until` has passed.

This creates a new problem. The first worker may not be dead, only slow. When it comes back, the job belongs to someone else. So `complete` must change the job only if its state is `running` **and** its token equals the token of the caller's claim. Otherwise return `False`. `fail` needs the same check and returns `"lost"`. This is the fencing token idea: the store refuses an old number.

If the lease has ended but nobody has claimed the job, the token is unchanged and the late result is accepted. That is safe, because no one else has the job.

Check and change inside one `write` block.

All your processes read the same computer's clock. On several computers, clocks differ, and a lease can end early or late. Then take all lease times from one clock, such as the database server's.

```bash
python test_jobs.py Step2Lease
```

**Expected behaviour:** a job of a killed worker is done by another when its 5 second lease ends. A late worker is refused.

### Step 3: retry later

A **temporary** failure may succeed later: the service is down. A **permanent** failure will not: the address is refused. The mail service raises `TemporaryError` or `PermanentError`. In `handle`, catch both and call `store.fail`, with `retry=True` or `False`. Treat any other `Exception` as temporary: it may be a bug, and step 4 limits the attempts.

In `fail`, save the reason in `last_error`, and add a history line that contains it: the worker prints the first, and the tests read both. For a retry, do not `sleep`. A sleeping worker does no other work. Put the job back as `ready` with `run_at` in the future, and let `claim` skip jobs whose `run_at` has not come. For a permanent failure, set the state to `dead`.

In `backoff`, the limit doubles with each attempt and stops growing at `self.cap`. The wait is a random part of the limit, called **full jitter**:

```text
limit = min(cap, base * 2 ** (attempt - 1))
delay = self.rng.random() * limit
```

With `base` 1 and `cap` 5, the limits after failed attempts 1 to 4 are 1, 2, 4 and 5 seconds.

Because of retries, jobs no longer finish in the order they arrived. If order matters, this design is not enough.

```bash
python test_jobs.py Step3Retry
```

**Expected behaviour:** during an outage the worker stays alive and does the jobs that do not need the mail service.

### Step 4: dead letters

A job that always fails must stop somewhere. A **dead-letter queue** is where jobs go when the system gives up on them, so that a person can look. Here it is all jobs in state `dead`, with `last_error` and their history.

In `fail`, a job that has used `self.max_attempts` (5) claims becomes `dead` instead of being retried.

That is not enough for the `export` job. It kills the worker, so `fail` is never called. This is why `claim`, not `fail`, counts attempts. Before `claim` chooses a job, it must move to `dead` every `running` job whose lease has ended and whose attempts are used up. Give it the reason `lease ended on the last attempt`.

Write `redrive`: to **redrive** is to put a dead job back. Only a `dead` job can be redriven. Set it to `ready`, with `attempts` 0, and `run_at` and `queued_at` set to now. Do not reset `token`, or a very late worker's old token could match again.

```bash
python test_jobs.py Step4DeadLetters
```

**Expected behaviour:** `python stats.py dead` shows each dead job, why it died and every attempt.

### Step 5: the effect happens once

Your queue now delivers **at least once**. A worker can do the work and die before it calls `complete`. Then the job runs again. The same order can also be enqueued twice by a producer that did not hear the first answer.

Each job carries an **idempotency key**, such as `order-17-points`. It names the work, not the job. A producer must send the same key when it repeats a request. Without `--key`, `enqueue.py` makes a new random key each time.

**When the effect is in your own database**, write `apply_once`: in **one** `write` block, insert the key into `done_keys`, and run `effect(con)` only if the key was new. `INSERT OR IGNORE` and the cursor's `rowcount` tell you. The key and the points are then saved together or not at all. With two transactions there is a moment where one is saved and the other is not.

The effect runs while the write lock is held, so keep it short. Never call a network service inside it.

**When the effect is in another system**, no transaction of yours covers it. An email that has left cannot be rolled back. Pass the job's key to `mail.send`: the mail service saves the key with the email and ignores a repeat. This works only if the other system offers it.

```bash
python test_jobs.py Step5Once
```

**Expected behaviour:** kill a worker after the work, and the balance and the number of emails stay right.

### Step 6: backpressure

A queue that accepts everything only hides the problem: the jobs wait longer and longer. **Backpressure** is a slow part telling the part before it to send less.

1. In `enqueue`, if `self.capacity` (10) jobs are already `ready` or `running`, raise `QueueFull` with the message `queue is full (10 of 10)`, using the real numbers. Count and insert inside one `write` block, or two producers can both take the last place.
2. `redrive` adds work too, so it obeys the same limit.
3. In `claim`, return `None` if `self.max_running` (3) jobs are `running` with a lease that has not ended. This limits the load on the mail service, however many workers you start.
4. In `stats`, set `oldest_age` to the seconds since the smallest `queued_at` among `ready` and `running` jobs.

The number of waiting jobs, the **depth**, says little alone. Ten jobs can mean a delay of a second or of an hour. The **age of the oldest job** says how long someone has been waiting.

```bash
python test_jobs.py Step6Backpressure
```

**Expected behaviour:** a producer gets a clear refusal, and never more than 3 jobs hold a lease at once.

## The whole story

With your finished `jobs.py`, run this from the start. Your job times will differ. The words should match.

```bash
python stats.py reset
python targets.py down
python enqueue.py email bob@example.com "Order 20 has shipped"
python enqueue.py points ann 10 --key order-20-points
python worker.py --name A --drain --seed 1
```

`--seed 1` makes the jitter the same on every run.

```text
A: job 1 (email), attempt 1: started
A: job 1: failed (mail service is down), retry in 0.2 s
A: job 2 (points), attempt 1: started
A: job 2: done
A: job 1 (email), attempt 2: started
A: job 1: failed (mail service is down), retry in 1.7 s
A: job 1 (email), attempt 3: started
A: job 1: failed (mail service is down), retry in 3.1 s
A: job 1 (email), attempt 4: started
A: job 1: failed (mail service is down), retry in 1.3 s
A: job 1 (email), attempt 5: started
A: job 1: dead-lettered (mail service is down)
```

Your history lines later may be worded differently. The points were added while the email was waiting. The fourth wait is shorter than the third: that is jitter, not an error.

```bash
python stats.py
python stats.py dead
```

```text
ready 0  running 0  done 1  dead 1  oldest -
job 1  email  dead  attempts 5
  {"to": "bob@example.com", "text": "Order 20 has shipped"}
     0.0 s  attempt 0  accepted
     0.7 s  attempt 1  claimed by A
     0.7 s  attempt 1  failed: mail service is down; retry in 0.13 s
     0.9 s  attempt 2  claimed by A
     0.9 s  attempt 2  failed: mail service is down; retry in 1.69 s
     2.7 s  attempt 3  claimed by A
     2.7 s  attempt 3  failed: mail service is down; retry in 3.06 s
     6.0 s  attempt 4  claimed by A
     6.0 s  attempt 4  failed: mail service is down; retry in 1.28 s
     7.4 s  attempt 5  claimed by A
     7.4 s  attempt 5  dead: mail service is down
1 dead
```

All five attempts were used up in about 7 seconds. They do not outlast a long outage: the job waits in the dead-letter queue for you. Repair the service first, then redrive:

```bash
python targets.py up
python stats.py redrive all
python worker.py --name A --drain
python targets.py sent
```

```text
job 1: redriven
A: job 1 (email), attempt 1: started
A: job 1: done
bob@example.com: Order 20 has shipped
emails sent: 1
```

## Test cases

| Group | It checks |
|---|---|
| Step1Claim | The lease is set, two workers at the same moment get one job once, oldest first |
| Step2Lease | A job returns after its lease, a late worker cannot finish or fail it |
| Step3Retry | Exact waits, the cap, jitter, a waiting job blocks nothing, permanent means no retry |
| Step4DeadLetters | The attempt limit, a job that kills its worker, redrive, old tokens stay old |
| Step5Once | Points and email once, a kill during the effect, key and effect saved together |
| Step6Backpressure | The full queue, two producers and one place, the running limit, the oldest age |

The tests move a clock by hand, so no test waits for a lease. Each uses its own temporary folder, so your `data` folder is not touched.

## Failure scenarios to try

Say what you expect before you run each one. Begin each with `python stats.py reset`, which also clears the mail service's settings.

1. **A killed worker.** Enqueue one email. Run `python worker.py --name A --pause 60` and press Ctrl+C while it is frozen. `stats.py` still shows `running 1`: nobody has told the queue. Start `python worker.py --name B --drain`. It waits for the lease to end, then does the job as attempt 2.
2. **A worker that comes back late.** Enqueue one email. Start `python worker.py --name A --pause 8 --drain`, and at once `python worker.py --name B --drain` in another terminal. B does the job after about 5 seconds. A wakes, calls the mail service, which ignores the key it has seen, and then prints `job 1: lease lost, result refused`. One email was sent. Note what the token did **not** do: it did not stop A from working. Only the key protected Bob.
3. **A job that kills its worker.** Run `python enqueue.py export`, then `python enqueue.py points ann 5`, then `python worker.py --keep-alive --drain`. `--keep-alive` restarts a dead worker, as a process supervisor does. The export dies 5 times. The points are added after the first death, because the export holds only its own lease. After about 26 seconds, `stats.py dead` shows `lease ended on the last attempt`.
4. **Death after the work.** Run `python enqueue.py points ann 10`, then `python worker.py --name A --crash-after-effect`. `stats.py points` already shows 10, and the job is still `running`. Run worker B with `--drain`. The balance stays 10. Repeat with an email and check `targets.py sent`.
5. **A permanent failure.** `python targets.py block bob@example.com`, enqueue an email to him, and drain. It is dead after one attempt. `stats.py redrive all` and drain again: dead again. A redrive helps only after the cause is gone. `python targets.py unblock bob@example.com`, then redrive.
6. **A job longer than its lease.** `python targets.py slow 7`, enqueue one email, and start A and B with `--drain` about a second apart. Each claim lasts 5 seconds and the work takes 7, so every worker is refused. After five claims the job is `dead`, **although the email was sent**. "Dead" means the system stopped trying, not that nothing happened. With only worker A it would succeed: nobody would claim the job in the meantime. What would fix this for any number of workers? See challenge 1.
7. **A full queue.** `python targets.py slow 1`, then `python enqueue.py email bob@example.com News --count 13` with no worker. Ten are accepted and three print `REFUSED: queue is full (10 of 10)`. Start five workers in the background or in several terminals, and watch `python stats.py watch`: `running` never passes 3. Then run the same enqueue command with `--wait`, so that the producer slows down instead of losing jobs. Set `slow 0` at the end.

## Independent challenges

No steps and no solution. Write a test for each before you write the code.

1. **Heartbeat.** While a worker works, let it move `lease_until` forward every second or two, only if it still holds the job. What should it do when the answer is no? Then repeat scenario 6. What if the job hangs for ever?
2. **Clean shutdown.** On Ctrl+C, finish the current job and claim no new one. On a second Ctrl+C, give the job back at once, without counting the attempt.
3. **Priorities.** Password reset emails go before newsletters. How do you stop newsletters from waiting for ever?
4. **Circuit breaker.** After 5 temporary failures of the mail service in a row, stop claiming `email` jobs for 30 seconds, but keep doing `points`. Where must the state live so that all workers see it?
5. **A service with no keys.** Suppose `mail.send` takes no key. Choose: record "sent" before the call or after it. Write down what can go wrong in each, and which you would choose for a receipt and for a login code.
6. **Age limit.** A login code that is 10 minutes old is useless. Let a job carry a time after which it is dead-lettered without being tried.

## How real systems do this

- Amazon SQS has a [`maxReceiveCount`](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-dead-letter-queues.html): how many times a message can be received before it moves to a dead-letter queue, a separate queue. Like your `attempts`, it counts receives, not reported failures. SQS also offers a [redrive](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-configure-dead-letter-queue-redrive.html) back to the source queue.
- RabbitMQ can republish a message to a [dead letter exchange](https://www.rabbitmq.com/docs/dlx) when it is rejected without requeue, expires, is dropped from a full queue, or passes a quorum queue's delivery limit.
- A job table in PostgreSQL usually claims with `FOR UPDATE SKIP LOCKED`, which [skips rows that another transaction has locked](https://www.postgresql.org/docs/current/sql-select.html), so workers do not wait for each other. SQLite has one writer at a time and needs `BEGIN IMMEDIATE` instead.

## What you learned

- A claim must be one atomic step, and ownership must end by itself.
- A lease cannot tell a dead worker from a slow one. A token protects the queue. It does not protect the world outside: that needs idempotency.
- Retry what may succeed, later, with backoff and jitter, a limited number of times.
- Count attempts when a job is taken, so that a job that kills its worker is counted too.
- A dead-letter queue is work for a person. Watch it, find the cause, then redrive.
- Exactly-once effect is possible when the key and the effect are saved in one transaction. Across two systems you need help from the other one.
- A bounded queue says no early. Watch the age of the oldest job, not only the depth.
