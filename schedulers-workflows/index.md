# Distributed Schedulers and Workflows

> What happens to missed and overlapping runs, what clock changes do to a schedule, and how leases, heartbeats and durable execution keep work going.

Source: https://sanoy24.github.io/system-design-academy-site/schedulers-workflows/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> One machine may forget a job, two may do it twice. A row with a unique key for each planned run solves both.

Every night at 02:00, a server at the shop sends the invoices of the day. The job is one line in a file. It has worked for three years.

Then the server dies on a Friday. No invoices are sent, and no error appears anywhere, because the thing that would have reported the error is the thing that is gone. On Tuesday a customer asks. The team decides that this must never happen again and installs the same line on two servers. That night every customer gets two invoices.

One machine is too few and two are too many. And even with exactly one machine starting the job, what happens when it stops after half of the customers?

This chapter has two halves. The first is about **starting** work at the right time, once, on many machines. The second is about **finishing** it: a process with several steps, waits of days and crashes in the middle, written so that it always comes to an end.

## What you will learn

By the end of this chapter you should be able to:

- Turn "run at 02:00" into a record that several schedulers can safely compete for.
- Choose what happens to runs that were missed, and what happens when a run is still busy at the next start.
- Say what clock changes do to a schedule, and pick times that avoid the problem.
- Use a lease, a heartbeat and an attempt number for work that may outlive its worker.
- Spread the load of midnight, and stop one customer's million jobs from blocking everyone.
- Build a small durable execution engine, and test it with a crash at every moment.
- Explain replay, determinism and versions, and say when a workflow engine is too much.

It builds on [coordination and leases](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md), [idempotency](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md) and [data consistency across services](https://sanoy24.github.io/system-design-academy-site/cross-service-consistency/index.md).

## The night nurse

In a hospital, medicine is given at fixed hours. The plan does not live in a nurse's head. It is on a chart: patient, medicine, time, and an empty box for a signature.

When a nurse gives the medicine, she signs the box. If her shift ends, the next nurse reads the chart and continues. Nobody needs to remember what was done, and two nurses do not give the same dose, because the box can be signed only once.

There is one dangerous moment. The nurse gives the medicine and is called away before she signs. The next one sees an empty box. Was it given? The chart cannot say.

Keep the three parts in mind. Work is written down **before** it is due. Doing it is **recorded**, so anybody can continue. And between doing and recording there is a gap that no chart closes. Where the comparison breaks: a nurse can ask the patient. A program can only repeat the action, so the action must be safe to repeat.

## A schedule on one machine

The classic tool is **cron**. A line has five fields for minute, hour, day of the month, month and day of the week, and then a command:

```text
0 2 * * *   send-invoices        every day at 02:00
*/15 * * * * refresh-prices      every 15 minutes
```

Cron wakes up every minute and starts the commands whose fields match. That is all, and for the clean-up of one server's log files it is the right tool. For work that matters to the business, look at what it does not do:

- The machine is down at 02:00: the run is lost, and nobody is told.
- The job fails: no second try.
- The job from 02:00 is still running at the next start: a second one runs beside it.
- Two machines have the same line: everything happens twice.

A **distributed scheduler** answers these four on a group of machines. Its first idea is the chart.

## From a time to a row

The mistake with two servers was that each decided *alone* that it was time. So separate two questions. "Which runs should exist?" is answered by a table. "Who does this one?" is a race for a row.

```mermaid
flowchart TB
  J["Jobs<br/>name, rule, next due time"] --> S["Schedulers<br/>two or more"]
  S -->|"insert the run, once"| R["Runs<br/>key: job and due time"]
  R -->|"claim with a lease"| W["Workers<br/>many"]
  W -->|"finish, with the attempt number"| R
```

1. A scheduler looks for jobs whose `next_due` has passed.
2. For each due time it inserts a **run**. The primary key is the job *and the time it was planned for*. A second scheduler that tries the same insert is refused by the database.
3. In the same transaction it moves `next_due` forward.
4. Workers take runs from the table, do the work, and mark the run as done.

The key is the important part. It is the planned time, 02:00, not the time at which somebody got round to it. This pair of name and planned time identifies the run for ever: in the table, in the logs, and as the [idempotency key](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md#who-makes-the-key-and-when) for everything that the run does.

You might elect a [leader](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md) so that only one scheduler is active. That saves double work. But a paused leader can wake up and believe that it still leads, so you need the unique key in any case. With the key in place, a leader is an optimisation. The other way round does not hold.

### What to do with missed runs

The schedulers were down from 09:30 to 12:05. An hourly job has missed 10:00, 11:00 and 12:00. What now? This is the **catch-up policy**, and there is no answer that fits every job:

- **All.** Create the three runs. Right when each run covers its own hour, such as an hourly invoice batch.
- **Latest.** Create one. Right when a run replaces the last one, such as a report or refreshing a cache. Three runs would do the same work three times.
- **Skip.** Create one only if it is hardly late. Right when the moment matters: "remind the customer that the shop closes in ten minutes" is worse than nothing two hours later.

Two traps wait here. A job that runs every minute and missed a weekend has 2,880 runs waiting under "all", and they can bring down what has just recovered. Set a maximum. And a run must work on **its planned time and not on now**. A job that computes "the last hour" from the clock gets three times the same hour when it catches up.

### When a run is still busy

An hourly job takes 70 minutes. Again you choose: **allow** both to run side by side, **forbid** the new one, or **replace** the old one. If two runs would write the same data, allow is wrong. And if a job regularly takes longer than its interval, none of the three helps. The work must become smaller or the interval longer.

## Clocks that jump

"Every day at 02:30" sounds exact. In much of Europe and North America it is not, on two days of the year. Save this as `clock_changes.py`. It looks at every minute of six days in Berlin and asks when the wall clock shows 02:30.

```python
from datetime import datetime, timedelta

HOUR = timedelta(hours=1)

def last_sunday(year, month):            # of a month with 31 days
    day = datetime(year, month, 31)
    return day - timedelta(days=(day.weekday() + 1) % 7)

def berlin(utc):
    """The rule in force today: summer time changes at 01:00 UTC."""
    start = last_sunday(utc.year, 3) + HOUR
    end = last_sunday(utc.year, 10) + HOUR
    return utc + (2 * HOUR if start <= utc < end else HOUR)

def fires(day, hour, minute):
    """Every UTC minute at which the wall clock shows this time."""
    utc, found = day - 3 * HOUR, []
    while utc < day + 25 * HOUR:
        wall = berlin(utc)
        if wall.date() == day.date() and \
                (wall.hour, wall.minute) == (hour, minute):
            found.append(utc.strftime("%H:%M"))
        utc += timedelta(minutes=1)
    return found

print("02:30 in Berlin, as UTC")
for sunday in (last_sunday(2027, 3), last_sunday(2027, 10)):
    for day in (sunday - 24 * HOUR, sunday, sunday + 24 * HOUR):
        print(f"  {day:%a %d %b %Y}: {fires(day, 2, 30) or 'never'}")
```

```text
02:30 in Berlin, as UTC
  Sat 27 Mar 2027: ['01:30']
  Sun 28 Mar 2027: never
  Mon 29 Mar 2027: ['00:30']
  Sat 30 Oct 2027: ['00:30']
  Sun 31 Oct 2027: ['00:30', '01:30']
  Mon 01 Nov 2027: ['01:30']
```

1. On the last Sunday of March the clock goes from 02:00 to 03:00. **There is no 02:30**, so a naive scheduler skips the day.
2. On the last Sunday of October it goes from 03:00 back to 02:00. **02:30 happens twice**, one hour apart, so a naive scheduler runs the job twice.
3. On the other days the same wall-clock time is a different moment in UTC, before and after the change.

The program contains the rule for Berlin by hand. Real programs use the time zone database, in Python the module `zoneinfo`. On Windows there is usually no such database, and Python then needs [the `tzdata` package](https://docs.python.org/3/library/zoneinfo.html). Governments change these rules, sometimes with a few weeks of notice, so the database needs updates like any other dependency.

Products do different things on those two days, which is the reason to look it up:

| Product | The time does not exist | The time happens twice |
|---|---|---|
| [Cron on many Linux systems](https://man7.org/linux/man-pages/man8/cron.8.html) | Runs just after the jump | Runs once |
| [Amazon EventBridge Scheduler](https://docs.aws.amazon.com/scheduler/latest/UserGuide/schedule-types.html) | Skipped | Runs once, the second time |
| [Temporal Schedules](https://docs.temporal.io/schedule) | Skipped | Runs twice |

What to do:

- **Schedule in UTC** when no human cares about the hour: backups, clean-ups, exports.
- **Use a named zone**, such as `Europe/Berlin`, when people do care: "shops get the list at 7 in the morning". Store the name, not an offset such as +01:00, which is wrong for half of the year.
- **Avoid the hours that jump.** With 03:30 in place of 02:30, both of these Sundays have exactly one.
- "Every 24 hours" and "every day at 7" are different schedules. The first one drifts by an hour in March.

## Who does the work

### Claiming a row

Many workers ask the same table for work. In PostgreSQL the query looks like this. It takes the oldest free run, and [`SKIP LOCKED`](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md#skip-locked-a-queue-in-a-table) lets each worker pass over rows that another one is taking at that moment:

```sql
UPDATE runs SET state = 'running', worker = 'w7',
       lease_until = now() + interval '10 minutes',
       attempt = attempt + 1
 WHERE (job, due) = (
   SELECT job, due FROM runs
    WHERE state = 'waiting'
       OR (state = 'running' AND lease_until < now())
    ORDER BY due LIMIT 1
      FOR UPDATE SKIP LOCKED)
RETURNING job, due, attempt;
```

The claim is a [lease](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md#from-a-lock-to-a-lease): it ends by itself. If the worker dies, the line with `lease_until < now()` lets somebody else take the run after ten minutes. Without it, a crashed worker's run stays "running" for ever.

### A lease that ends too early

A lease has the problem that you know from locks. The worker may be alive and slow. Its lease ends, a second worker takes the run, and now two of them do the same work. A longer lease makes this rarer, and makes real crashes last longer. So:

- **Heartbeat.** While it works, the worker extends its lease every two or three minutes. Now the lease can be short and the job long. If extending fails, because someone else has the run, the worker must stop.
- **Attempt number.** Each claim raises `attempt`. Every later write by the worker carries its number, and a write with an old number is refused. That is a [fencing token](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md#fencing-tokens).
- **A key on the effect.** The first two protect the *table*. An e-mail that has been sent is outside of it. Only a key that the receiver remembers prevents the second one.

Save this as `job_table.py`. It is the whole first half in one program, with a clock that we move by hand. SQLite has no `SKIP LOCKED`, since it lets only one writer in at a time.

```python
import sqlite3

db = sqlite3.connect(":memory:", isolation_level=None)
db.executescript("""
CREATE TABLE jobs (name TEXT PRIMARY KEY, every INT, policy TEXT,
                   next_due INT);
CREATE TABLE runs (job TEXT, due INT, state TEXT DEFAULT 'waiting',
                   worker TEXT, lease_until INT,
                   attempt INT DEFAULT 0, PRIMARY KEY (job, due));
CREATE TABLE sent (job TEXT, due INT, PRIMARY KEY (job, due));
""")

def clock(text):                      # "12:05" to minutes, and back
    return int(text[:2]) * 60 + int(text[3:])

def show(minutes):
    return f"{minutes // 60:02}:{minutes % 60:02}"

def read_due(now):
    return db.execute("SELECT * FROM jobs WHERE next_due <= ?",
                      (now,)).fetchall()

def create_runs(scheduler, now, jobs):
    for name, every, policy, first in jobs:
        due = list(range(first, now + 1, every))
        if policy == "latest":
            wanted = due[-1:]
        elif policy == "all":
            wanted = due
        else:                         # "skip": only if hardly late
            wanted = [t for t in due if now - t <= 3]
        db.execute("BEGIN")
        made = [show(t) for t in wanted if db.execute(
            "INSERT OR IGNORE INTO runs (job, due) VALUES (?, ?)",
            (name, t)).rowcount]
        db.execute("UPDATE jobs SET next_due = ?"
                   " WHERE name = ? AND next_due = ?",
                   (due[-1] + every, name, first))
        db.execute("COMMIT")
        print(f"  {scheduler}: {name:<8} missed {len(due)},"
              f" created {made}")

def claim(worker, now, lease=10):
    return db.execute(
        "UPDATE runs SET state = 'running', worker = ?,"
        " lease_until = ?, attempt = attempt + 1"
        " WHERE (job, due) = (SELECT job, due FROM runs"
        "   WHERE state = 'waiting' OR"
        "         (state = 'running' AND lease_until < ?)"
        "   ORDER BY due LIMIT 1) RETURNING job, due, attempt",
        (worker, now + lease, now)).fetchone()

def finish(run):
    return db.execute(
        "UPDATE runs SET state = 'done' WHERE (job, due) = (?, ?)"
        " AND attempt = ? AND state = 'running'", run).rowcount == 1

def work(run):
    """The effect has its own key: this job, at this time."""
    return db.execute("INSERT OR IGNORE INTO sent VALUES (?, ?)",
                      run[:2]).rowcount == 1

for job in (("invoice", 60, "all"), ("report", 60, "latest"),
            ("cleanup", 60, "skip")):
    db.execute("INSERT INTO jobs VALUES (?, ?, ?, ?)",
               (*job, clock("10:00")))

print("12:05, after an outage since 09:30")
now = clock("12:05")
seen_by_a, seen_by_b = read_due(now), read_due(now)
create_runs("A", now, seen_by_a)
create_runs("B", now, seen_by_b)      # read before A wrote

print("a worker that is slower than its lease")
slow = claim("slow", clock("12:05"))
print("  12:05 slow gets ", slow[0], show(slow[1]), "try", slow[2])
fast = claim("fast", clock("12:16"))
print("  12:16 fast gets ", fast[0], show(fast[1]), "try", fast[2])
print("  12:20 fast sends", work(fast), "and finishes", finish(fast))
print("  12:30 slow sends", work(slow), "and finishes", finish(slow))
```

```text
12:05, after an outage since 09:30
  A: invoice  missed 3, created ['10:00', '11:00', '12:00']
  A: report   missed 3, created ['12:00']
  A: cleanup  missed 3, created []
  B: invoice  missed 3, created []
  B: report   missed 3, created []
  B: cleanup  missed 3, created []
a worker that is slower than its lease
  12:05 slow gets  invoice 10:00 try 1
  12:16 fast gets  invoice 10:00 try 2
  12:20 fast sends True and finishes True
  12:30 slow sends False and finishes False
```

1. **Two schedulers.** Both read the table before either wrote. A creates the runs. B tries the same inserts and creates none. No leader was needed.
2. **Three policies**, one outage: three runs, one run, no run.
3. **The slow worker.** Its lease ended at 12:15 and it had no heartbeat. The fast one takes the run as try 2. When the slow one returns at 12:30, its `finish` is refused, because its attempt number is old.
4. **The effect.** `sent` has the run as its key, so the second e-mail is not sent. Take that table away and the customer gets two, although the run was finished only once.

So what can a scheduler promise? It can create each run once. It can let one worker finish it. It **cannot promise that the work happens exactly once**, because a worker can crash between doing it and saying so. You choose which side to be wrong on: retry, and it may happen twice, or do not retry, and it may not happen. Google writes about its own cron that it [favours skipping launches rather than risking double launches](https://sre.google/sre-book/distributed-periodic-scheduling/), since a skipped one is easier to repair. Jobs with idempotent effects can take the other side.

## When everybody chooses midnight

People like round times. If 6,000 jobs start at 00:00, each needs 30 seconds, and there are 50 workers, the last one finishes after 6,000 × 30 / 50 = 3,600 seconds. For an hour everything is late, and for the other 23 hours the workers do nothing. The databases that the jobs call are hit at the same second too.

Spread the same 6,000 jobs over the hour, and 100 start each minute. 100 × 30 / 60 = 50, so the same workers are just busy and nobody waits long.

This spreading is called **jitter**. Do not take a new random number each day, or a daily job sometimes runs after 23 hours and sometimes after 25. Compute it from the job's name: `hash(name) % 60` minutes past the hour, with a hash that is the same on every machine. The job then has a fixed odd time. Google's cron accepts [a question mark in place of a minute](https://sre.google/sre-book/distributed-periodic-scheduling/) and picks the value by hashing the configuration of the job.

### Who goes first

With more work than workers, order matters. *First come, first served* has a bad case: at 00:00 one customer submits 100,000 runs of 2 seconds. A minute later another customer submits one. With 50 workers it waits 100,000 × 2 / 50 = 4,000 seconds, more than an hour.

- **Fairness.** Keep one queue per customer and serve them in turn, or limit how many runs one customer may have at the same time. The single run then waits seconds.
- **Priority.** Serve urgent runs first. Low priorities can then wait for ever, which is called **starvation**. Let a run's priority grow with its age, or reserve some workers for each class.

### A million timers

A scheduler with a million waiting timers must find the ones that are due. A table with an index on `next_due` does that well: ask once a second for everything up to now. In memory, a sorted heap needs about 20 comparisons for each insert, as log₂(1,000,000) ≈ 20.

A **timing wheel** needs about one step. Picture a clock face with 60 slots and a hand that moves every second. A timer for 15 seconds goes into the slot 15 ahead of the hand, and is due when the hand arrives. Longer times go into a second, slower wheel, and move down when they come near. Kafka [replaced a sorted queue with such wheels](https://www.confluent.io/blog/apache-kafka-purgatory-hierarchical-timing-wheels/) for its many waiting requests. A wheel lives in memory, so timers that must survive a crash still need a row on disk.

## From one job to many steps

Real work has parts. There are two families of tools, and they are often confused.

A **DAG scheduler** runs a graph of tasks. **DAG** means directed acyclic graph: arrows and no circles. "Extract, then clean, then load, then report." Each run of the graph stands for a period of data, such as one day. Missing days can be created again, which is called a **backfill**. The graph is known before the start. Apache Airflow is the best-known example.

A **workflow engine** runs one process for each business case: this order, this customer. The path is decided while it runs. It may wait for days, react to messages and undo earlier steps. Temporal, AWS Step Functions and Azure Durable Functions are of this kind.

| Question | DAG scheduler | Workflow engine |
|---|---|---|
| One run stands for | A period of data | One business case |
| Started by | A schedule, or new data | An event or a call |
| How many at once | Tens or hundreds | Up to millions |
| The path | A fixed graph | Code that decides |
| Typical wait | For the task before | For a person, or a week |

You built the core of the second kind in [the saga chapter](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md#build-it-an-orchestrator-that-survives-a-crash): a row with a step number. That works for a straight line. With branches, loops, waits and time limits, a step number is not enough. You end up writing a table of states and transitions by hand, and the business process is no longer visible in it.

## Durable execution

What would you like to write? Simply this: reserve the stock, charge the card, wait an hour, wait for the packing, send the e-mail. Ordinary code, top to bottom, which survives crashes and can sleep for three days.

**Durable execution** makes that possible with one idea. The engine does not save the memory of the program. It saves **the result of every step**, in an **event history**. After a crash it runs the function **again from the first line**. Whenever the function asks for a step that is already in the history, the engine returns the recorded result and does nothing. So the function races through its past, reaches the point where it stopped with all its variables as they were, and goes on. This is **replay**.

```mermaid
sequenceDiagram
  participant F as Workflow code
  participant E as Engine
  participant H as History
  participant P as Payment service
  Note over F,P: a new process, after a crash
  F->>E: reserve stock
  E->>H: step 0? recorded
  E-->>F: the old result
  F->>E: charge card
  E->>H: step 1? nothing there
  E->>P: charge, key o1/1
  P-->>E: ok
  E->>H: write step 1
  E-->>F: ok
```

1. The function starts at its first line, as if nothing had happened.
2. Step 0 is in the history. The engine returns its result. No stock is reserved again.
3. Step 1 is not in the history, so the engine calls the payment service. It sends a key made from the workflow and the step.
4. The result is written to the history **before** the function sees it. From now on, step 1 is the past.

It is [event sourcing](https://sanoy24.github.io/system-design-academy-site/event-sourcing-cqrs/index.md), applied to a running program.

The two kinds of code have names. The **workflow** decides what comes next and touches nothing outside. An **activity** does one thing in the outside world: a call, an e-mail, a file.

## Build it: an engine, and a crash at every moment

Save this as `durable.py`. A workflow is a Python generator: each `yield` asks the engine for something and gets the result back. A "crash" is an exception that ends the run and throws away everything in memory. Only the tables and the outside services survive.

```python
import sqlite3

class Crash(Exception):
    """Everything in memory is gone. Only the tables survive."""

class Changed(Exception):
    pass

class World:
    """The database, the outside services, and a clock."""
    def __init__(self, crash_at=None, keys=True):
        self.db = sqlite3.connect(":memory:", isolation_level=None)
        self.db.executescript("""
        CREATE TABLE history (flow TEXT, n INT, kind TEXT, name TEXT,
                              value, PRIMARY KEY (flow, n));
        CREATE TABLE signals (flow TEXT, name TEXT, value TEXT);""")
        self.crash_at, self.keys = crash_at, keys
        self.moments, self.now = 0, 0
        self.effects, self.answers = [], {}

    def moment(self):
        """Called around every write: here the process may die."""
        self.moments += 1
        if self.moments == self.crash_at:
            raise Crash

    def activity(self, name, key):
        if self.keys and key in self.answers:
            return self.answers[key]       # a repeat: same answer
        self.effects.append(name)
        self.answers[key] = f"{name}-ok"
        return self.answers[key]

def run(world, flow, function):
    """Replay what is recorded, then go on. Returns the state."""
    recorded = world.db.execute(
        "SELECT kind, name, value FROM history WHERE flow = ?"
        " ORDER BY n", (flow,)).fetchall()
    steps, n, result = function(), 0, None
    while True:
        try:
            kind, name, until = steps.send(result)
        except StopIteration as end:
            return "done: " + end.value
        if n < len(recorded):
            if recorded[n][:2] != (kind, name):
                raise Changed(f"step {n}: '{recorded[n][1]}' in the"
                              f" history, '{name}' in the code")
            result = recorded[n][2]
        else:
            if kind == "activity":
                world.moment()
                result = world.activity(name, f"{flow}/{n}")
            elif kind == "now":
                result = world.now
            elif kind == "sleep":
                if world.now < until:
                    return f"sleeping until {until}"
                result = None
            elif kind == "signal":
                row = world.db.execute(
                    "SELECT value FROM signals WHERE flow = ?"
                    " AND name = ?", (flow, name)).fetchone()
                if row is None and world.now < until:
                    return f"waiting for '{name}' until {until}"
                result = row and row[0]    # None: it took too long
            world.moment()
            world.db.execute("INSERT INTO history VALUES"
                             " (?, ?, ?, ?, ?)",
                             (flow, n, kind, name, result))
            world.moment()
        n += 1

def order():
    yield "activity", "reserve stock", None
    yield "activity", "charge card", None
    paid_at = yield "now", "paid at", None
    yield "sleep", "time to cancel", paid_at + 60
    packed = yield "signal", "packed", paid_at + 2880
    if packed is None:
        yield "activity", "refund", None
        return "refunded"
    yield "activity", "send email", None
    return "shipped by " + packed

def story(world, packed=True):
    """Restart after each crash. Returns the final state."""
    if packed:
        world.db.execute("INSERT INTO signals VALUES"
                         " ('o1', 'packed', 'Mia')")
    for _ in range(20):
        try:
            state = run(world, "o1", order)
        except Crash:
            continue                       # a new process starts
        if state.startswith("done"):
            return state
        world.now += 480                   # nothing runs meanwhile
    return "gave up"

if __name__ == "__main__":
    world = World()
    print(run(world, "o1", order))
    world.now = 60
    print(run(world, "o1", order))
    print(world.effects)
    for title, packed in (("packed", True), ("never packed", False)):
        world = World()
        print(f"{title}: {story(world, packed)}")
        print(" ", world.effects)
        moments = world.moments
        for keys in (True, False):
            wrong = twice = 0
            for at in range(1, moments + 1):
                trial = World(at, keys)
                wrong += story(trial, packed) != story(
                    World(), packed)
                twice += len(set(trial.effects)) < len(trial.effects)
            print(f"  {moments} crashes, keys {keys}: {wrong} wrong"
                  f" ends, {twice} with a repeated effect")
```

```text
sleeping until 60
waiting for 'packed' until 2880
['reserve stock', 'charge card']
packed: done: shipped by Mia
  ['reserve stock', 'charge card', 'send email']
  15 crashes, keys True: 0 wrong ends, 0 with a repeated effect
  15 crashes, keys False: 0 wrong ends, 3 with a repeated effect
never packed: done: refunded
  ['reserve stock', 'charge card', 'refund']
  15 crashes, keys True: 0 wrong ends, 0 with a repeated effect
  15 crashes, keys False: 0 wrong ends, 3 with a repeated effect
```

Take it piece by piece.

- **`run`** is the engine. It has no saved position. It always starts the function from the beginning and compares `n`, the number of the step, with the length of the history.
- **`now`** is a step as well. The first time, the engine reads the clock and records the value. On replay the function gets the *old* time back. So `paid_at + 60` is the same moment in every replay.
- **`sleep`** costs nothing. When it is too early, `run` just returns. No thread waits and no process needs to exist for these three days. Something must call `run` again when the time comes, and that is a scheduler as in the first half of this chapter.
- **`signal`** waits for a message from outside, here "packed", with a time limit. Which of the two came first, the message or the limit, is recorded. Without the record, a replay a day later could take the other branch.
- **`moment`** stands before and after every write, inside and outside. The last part of the program counts 15 of them in each story, and then runs the story 15 times, each time with a crash at another one.

Now the results.

1. **Every crash, every ending is right.** 0 of 15 wrong ends in both stories. The workflow always finishes, and in the same state as without a crash.
2. **Without keys, 3 of 15 crashes repeat an effect.** They are the three moments *after* an activity did its work and *before* the history knew. The new process sees an empty box and does it again. For the card, that is a second charge.
3. **With keys, none does.** The service recognises `o1/1` and gives the old answer. The key comes from the workflow and the step number, so the repeated call has the same one.

This is why **"exactly once" is the wrong thing to say about a workflow engine**. Each step is *recorded* once. The activity itself runs **at least once**. The engine cannot close the gap, since the payment and the history are in two different systems. What the engine gives you is a stable key and an endless patience. The rest is an idempotent activity.

And if two processes run the same workflow at once? Both replay, and both try to write step 1. The primary key `(flow, n)` accepts one of them. The other gets an error, stops, and does no more harm than a crash.

## Code that must repeat itself

Replay needs one thing from you. Given the same history, the workflow code must ask for the **same steps in the same order**. It must be **deterministic**. In workflow code, therefore, do not:

- read the clock, a random number or a new identifier directly. Take it from the engine, which records it.
- call a service, read a file or a setting. That belongs in an activity.
- depend on an order that can change, such as the order of a set, or of threads that finish.

In an activity all of that is allowed. Its result is recorded, so nobody asks twice.

### Changing code while it runs

A workflow that lasts for two weeks will meet a new version of your code. On the next replay, the new code reads a history that the old code wrote. Save this as `new_version.py`, next to `durable.py`:

```python
from durable import Changed, World, order, run

def checked_order():
    yield "activity", "check fraud", None      # new, in front
    return (yield from order())

def patient_order():
    yield "activity", "reserve stock", None
    yield "activity", "charge card", None
    paid_at = yield "now", "paid at", None
    yield "sleep", "time to cancel", paid_at + 120    # was 60

world = World()
print("old code:     ", run(world, "o1", order))
try:
    run(world, "o1", checked_order)
except Changed as error:
    print("a step in front of the old ones:")
    print("   ", error)
print("a new order:  ", run(world, "o2", checked_order))
print("a longer wait:", run(world, "o1", patient_order))
```

```text
old code:      sleeping until 60
a step in front of the old ones:
    step 0: 'reserve stock' in the history, 'check fraud' in the code
a new order:   sleeping until 60
a longer wait: sleeping until 120
```

1. **A step in front.** The history says that step 0 was "reserve stock". The new code asks for "check fraud". The engine notices and stops. That is good behaviour: going on would give the fraud check the result of the reservation.
2. **A new order** starts with the new code and has no problem.
3. **A changed number** is not noticed. The wait became 120 in place of 60, and the names still match. That may be what you want, or not. The check protects the *shape* of the process and nothing more.

Three ways to live with it:

- **Let the old ones finish on the old code.** New workflows start on the new version, and old workers run until their last workflow has ended. It is the simplest to reason about, and needs workflows that end within a reasonable time.
- **Branch inside the code.** Ask the engine "is this workflow older than the change?", record the answer, and take the old or the new path. Remove the branch when no old workflow is left.
- **End and start again.** The workflow finishes, and starts a new one of the same kind with its current state as input.

Test it before you deploy: replay the histories of some real, running workflows with the new code on your machine.

### Histories grow

A workflow that charges a customer each month, in a loop, adds steps for ever, and each replay reads them all. So engines set limits. Temporal ends a workflow whose history passes [51,200 events or 50 MB](https://docs.temporal.io/workflow-execution/limits). The answer is the third way above: it calls it [Continue-As-New](https://docs.temporal.io/workflow-execution/continue-as-new), a fresh run with the same identifier and an empty history. For the same reason, do not return a 5 MB document from an activity. Store it elsewhere and return its address.

## Long activities

An activity that converts a film for two hours can lose its worker after ten minutes. How does the engine know?

- **A time limit for one try**: "this may take three hours". After a crash at minute 10, the engine waits for 2 hours and 50 minutes before it tries again.
- **A heartbeat**: the activity says "I am alive" every 30 seconds. If two minutes pass without a word, the engine starts another try.

A heartbeat can carry progress, such as "done up to minute 47", and the next try begins there. This is the lease from the first half again, with the same weakness: silence is not death. The first worker may be cut off from the engine and still be converting. So the output needs a name that belongs to the attempt, or a write that refuses the older one.

## Worked example

A magazine has 40,000 subscriptions, all renewed on the first day of the month. If a card is declined, the magazine tries again after 3, 7 and 14 days, with an e-mail each time. A customer can enter a new card in between. After the last try the subscription ends. Design it.

**Two parts.** "On the first of each month, for every subscription" is a schedule. "Try, wait, react, give up" is one process per customer, and lasts up to 14 days. So: a scheduled run that starts 40,000 small workflows.

**Starting.** The run's key is (`renewal`, 2027-03-01). It must be able to crash in the middle. So each workflow gets an identifier made from customer and month, `renew-8812-2027-03`, and an identifier that was used is never started again. The run can simply be repeated from the top.

**The time.** Nobody minds the hour, so UTC. The payment provider allows 50 requests per second, as an example. All at once, 40,000 / 50 = 800 seconds, over 13 minutes at the limit, and the shop's ordinary customers share that limit. Spread over 4 hours by a hash of the customer number, it is fewer than 3 per second.

**The process.** Charge. If it is declined, send an e-mail and wait for whichever comes first: 3 days, or the signal "new card". Then try again. The charge has the key `renew-8812-2027-03/charge/2`, with a number for the *try*. A repeat after a crash has the same number and does not charge twice. A new try after three days has another number, because it must reach the bank. Mixing up these two is the classic fault here.

**Catch-up.** Policy "all", with the planned date. If the scheduler is down on the first of the month, the run is made on the second, for the first.

**Versions.** Workflows last 14 days, and the team deploys every day. New workflows start on the new code, and old workers stay for up to 14 days. One long workflow per customer, for years, would have made this much harder. That is a reason to start a new one each month.

**Watching.** Count the workflows that were started, against the subscriptions that were due. Count those older than 15 days: there should be none. That is the [check on the age of a state](https://sanoy24.github.io/system-design-academy-site/cross-service-consistency/index.md#when-the-difference-is-not-a-copy), and you need it although an engine is running.

## Trade-offs

| Tool | Gives you | Costs | Suits |
|---|---|---|---|
| Cron on one machine | Nothing to install | Silent misses | Care of that machine |
| A table of runs | Safe on many machines, in your database | You write claiming, leases, retries | Some dozens of jobs |
| DAG scheduler | Dependencies, backfills, an overview | A platform to run | Data pipelines |
| Workflow engine | Long processes as plain code | A platform, determinism, versions | Payments, orders, onboarding |

**When you need no engine.** Two steps in one database are a transaction. One slow step is a message in a queue, with retries. A saga of four steps in one service is the table from the saga chapter. An engine pays off when processes wait for days, have many branches, or when the question "where is order 4711 stuck, and why?" is asked every week.

**What it costs.** The engine becomes part of every business process: if it is down, nothing moves on. Each step is several writes, so it is no tool for a loop over ten million rows, or for a request that must answer in 20 ms.

## In real systems

**Kubernetes CronJob** creates a Job [approximately once per execution time](https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/). The documentation says that two Jobs might be created, or none, and that your jobs should therefore be idempotent. `concurrencyPolicy` is `Allow` by default. After an outage, only the most recent missed run is started, and the earlier ones never are. That is "latest", and you cannot choose "all". `startingDeadlineSeconds` limits how late a run may start. Without `timeZone`, the schedule follows the local time of the controller.

**Google** describes [its distributed cron](https://sre.google/sre-book/distributed-periodic-scheduling/): several copies agree by Paxos on which launches have started and ended, and only the leader launches. When a leader fails in the middle of a launch, the next one must find out what happened. So the names of the launched jobs are made from the schedule in advance and can be looked up.

**Apache Airflow** runs graphs of tasks and can run [more than one scheduler at the same time](https://airflow.apache.org/docs/apache-airflow/stable/administration-and-deployment/scheduler.html). They coordinate through row locks in its database, with no separate election. [Since version 3](https://airflow.apache.org/docs/apache-airflow/stable/installation/upgrading_to_airflow3.html), missed periods are [not filled in by default](https://airflow.apache.org/docs/apache-airflow/stable/core-concepts/dag-run.html). You turn that on with `catchup=True`. Its advice is that [tasks should produce the same outcome on every re-run](https://airflow.apache.org/docs/apache-airflow/stable/best-practices.html).

**Temporal** is durable execution as a platform. Its documentation is precise about the promise: an activity [may be executed multiple times](https://docs.temporal.io/activity-definition), and is *observed as completed* once. For changes it offers [two versioning strategies](https://docs.temporal.io/workflow-definition): patching, which is the branch in the code, and Worker Versioning, which keeps old workflows on old workers and is the recommended one.

**AWS Step Functions** describes a process as a graph of states. Its Standard type follows [an exactly-once model](https://docs.aws.amazon.com/step-functions/latest/dg/choosing-workflow-type.html), in which tasks are not run more than once *unless you specify a retry*. Read that with care. If a task's answer is lost and you have no retry, the execution fails and you do not know whether the work was done. If you add a retry, it may be done twice. The gap has not gone away. Its Express type is at-least-once and limited to five minutes. AWS has also brought replay to ordinary functions: [Lambda durable functions](https://docs.aws.amazon.com/lambda/latest/dg/durable-functions.html) run your code from the beginning and skip over the completed steps, for up to one year.

**Azure Durable Functions** replays in the same way. Its page on [code constraints](https://learn.microsoft.com/en-us/azure/durable-task/common/durable-task-code-constraints) lists what breaks determinism: dates, random identifiers, environment variables, network calls and more.

## Common mistakes

**Computing with "now" in a scheduled job.** The run that catches up at noon processes noon's data and not its own. Pass the planned time to the job.

**Putting a call into workflow code.** It works in every test. After the first crash, the replay calls the service again and may get a different answer.

**A lease without a heartbeat for long work.** The job is started a second time while it is running well, usually on the busiest day, when it is slowest.

**Believing "exactly once".** The label describes the engine's records. Your payment provider does not read them.

**Deploying a changed workflow without thinking of the running ones.** Thousands of orders stop at the same moment, with an error about history.

**No alarm for what did not run.** A failed job makes noise. A job that never started is silent. Alert on the age of the last success, for each job.

## Exercises

### 1. What will run?

A job runs every 15 minutes. All schedulers are down from 13:10 to 14:35. Which due times were missed? Which runs are created at 14:35 under "all", under "latest", and under "skip" with a limit of 3 minutes? What changes if one run takes 20 minutes and only one may run at a time?

<details><summary>Solution</summary>

Missed: 13:15, 13:30, 13:45, 14:00, 14:15 and 14:30, which is six. "All" creates six runs. "Latest" creates one, for 14:30. "Skip" creates none, because 14:30 is five minutes ago.

With 20 minutes per run and one at a time, the job can never keep up, even without an outage: each hour brings four runs and has room for three. Under "all" the queue grows by one run per hour, for ever. "Latest", or forbidding overlap, hides it by dropping runs. The real answer is a shorter job or a longer interval.

</details>

### 2. A safe hour

Change `clock_changes.py` so that it prints the result for the half hours 00:30, 01:30, 03:30 and 04:30 on the two Sundays. Which wall-clock hours are safe in Berlin?

<details><summary>Solution</summary>

Call `fires` with other hours. All four happen exactly once on both days. Only times from 02:00 up to 03:00 are affected in Berlin.

Other zones change at other hours, so look up yours. UTC has no such hour at all.

</details>

### 3. Record first

In `durable.py`, the activity runs first and the history is written afterwards. A colleague wants it the other way round: "Then nothing can ever happen twice." Change `run` so that it writes `f"{name}-ok"` into the history and calls the activity after that, with a `moment` between the two. Predict the results. Then count the trials in which the world does not have exactly three effects.

<details><summary>Solution</summary>

All the endings are still "right": 0 wrong ends. And in 3 of the 15 crashes, one effect is **missing**. The process says "shipped", and the card was never charged. No key helps, because nobody tries again.

It is at-most-once. The mistake is also harder to find than a double charge, because the history claims that the step was done. Note too that in reality you could not even write this down: the result of the call is not known before the call. A real engine records "started" before and "completed" after. It then knows that there is a doubt, and it still needs the key to settle it.

</details>

### 4. A twelve-hour import

A nightly import takes about 12 hours, on one of six workers. Workers are replaced at every deployment, about twice a day. Today the job has a lease of 24 hours. Name two problems and design something better.

<details><summary>Solution</summary>

First, a worker that dies at hour 11 is noticed only when the lease ends, 13 hours later. Second, with two deployments a day, a run of 12 hours will often be interrupted and start from the beginning. It may never finish.

Better: cut the work into pieces, for example 1,000 files of 45 seconds each, one run per file, with the key (date, file). A lease of 5 minutes is enough then, and a crash costs one file. If the work cannot be cut, use a lease of 3 minutes with a heartbeat each minute, save the position with each heartbeat under the attempt number, and continue from the saved position. In both cases a last step runs when all the pieces are done. That is a small DAG.

</details>

### 5. A trial that ends

Write a workflow in the style of `order()`: a customer starts a trial of 14 days. On day 11 send a reminder. If the signal "subscribed" arrives at any time, stop at once and send a welcome. Otherwise close the account on day 14. Which part does our engine make easy, and what happens if the signal arrives during the call that closes the account?

<details><summary>Solution</summary>

```python
def trial():
    start = yield "now", "start", None
    paid = yield "signal", "subscribed", start + 11 * 1440
    if paid is None:
        yield "activity", "send reminder", None
        paid = yield "signal", "subscribed", start + 14 * 1440
    if paid is None:
        yield "activity", "close account", None
        return "closed"
    yield "activity", "send welcome", None
    return "subscribed"
```

A wait with a time limit covers "at any time", and both limits are computed from the recorded start, so the reminder does not push the end of the trial.

If the signal arrives while the account is being closed, the workflow has already chosen its branch, and never looks at the signal again. The customer has paid and is locked out. The engine cannot decide this for you. Look for the signal once more after closing, and open the account again if it is there.

</details>

## Check your understanding

```quiz
? Two schedulers read the same job table and both see that the run for 02:00 is due. What makes sure that it is created once?
+ The primary key on job and planned time :: Yes. The second insert is refused, whatever the schedulers believe.
- The scheduler whose clock is closer to the true time wins the race :: Clocks do not decide it. Both are right that it is past two o'clock.
- The leader election, since only the leader may insert :: A leader that was paused can wake up and insert as well. The key covers that case too.
- The lease of the worker that takes the run :: A lease protects a run that exists. It does not stop a second row from being created.
@ creating runs
? A daily report runs at 02:30 local time. The team sees one day without a report in March and one day with two in October. What is the best fix?
% Debugging
- Catch-up policy "all" :: The run in March was not missed by an outage. That time did not exist on the clock.
- Store the offset +01:00 with the schedule in place of the name of the zone :: Then the report comes an hour later on the clock for the whole summer.
+ Move it to a time that exists once on every day, or to UTC :: Yes. 03:30 in Berlin, or any time in UTC, happens once a day.
- Let two schedulers compare their clocks :: The clocks are right. The rule for the wall clock jumps.
@ clock changes
? A worker's lease ends while it is still working. A second worker finishes the run. Then the first one is done too. What does the attempt number prevent?
- That the customer gets two e-mails :: Both workers may have sent one. The number protects the table, not the mail server.
- That two workers work at the same time :: They did. That happened when the lease ended.
+ That the late worker changes the state of the run :: Yes. Its write carries an old number and is refused.
- That the lease ends too early :: A heartbeat helps against that.
! The number is compared when somebody writes. Which system does the comparing?
@ leases
? After a crash, a workflow engine runs the function from its first line. Why is the card not charged again?
+ The engine finds the step in the history and returns the recorded result :: Yes. If the crash came before it was recorded, only the idempotency key helps.
- The function continues at the line where it stopped, with its variables intact :: No position is saved. Replay is what brings it back there.
- The engine saved a copy of the program's memory :: It saves results of steps. The variables are computed again from them.
- The payment service blocks two charges in one hour :: No service does that by itself. It would also stop honest customers.
@ durable execution
? A workflow reads the current hour directly and takes a different branch after 18:00. It runs well for weeks. When does it fail?
% Debugging
- Never, as long as the server clocks are synchronised :: The problem is one process at two times, not two clocks at one time.
- When two workflows read the hour at once :: Reading a clock has no effect on others.
+ When it started before 18:00 and is replayed later :: Yes. The new hour leads to other steps than those in the history.
- When the hour is stored in the wrong time zone :: That gives a wrong branch, but the same one each time.
@ determinism
? A platform advertises exactly-once execution of workflow steps. Your step calls a payment provider. What must you still do, and why?
= Send an idempotency key that is the same for every try of this step, for example the workflow's identifier and the step number. The platform can record a step once, in its own database. The payment happens in another system. If the worker crashes after the provider charged the card and before the platform heard of it, the platform can only try again or give up. With the key, the second try gets the first answer. Without a key, "exactly once" becomes twice, or an unknown result.
@ exactly once
? A team adds a step in the middle of a workflow that has 9,000 running cases, some of them for ten days. What should they do?
% Scenario
- Deploy at night, when few workflows are active :: Waiting workflows are running too. They wake up on the new code later.
- Delete the histories, so that nothing can disagree :: Then all of them start again from the first step, with 9,000 cards to charge.
- Raise the retry limit until the errors stop :: The history will not change. Every replay fails in the same place.
+ Keep old cases on old code, or record a branch for the change :: Yes. Both make the code ask for the steps that the history contains.
@ versions
? Every night the shop computes a sales report from four tables: two extracts, a join and an upload. Once an order is paid, it also has to be packed, sent and, if nothing arrives in 10 days, investigated. Which tool for which, and what would be wrong with the other way round?
% Design challenge
= The report is a graph of tasks for one day of data: a DAG scheduler, or even one scheduled job while it is small. It needs backfills and dependencies. The order is a process for one business case that waits for people and for days: a workflow engine, or a table with states and deadlines. The other way round: a DAG run per order means thousands of graphs that sit and wait, in a tool made for some hundred runs. A workflow for the report works, but you build the backfill and the overview by days yourself.
@ choosing a tool
```

## Summary

- Turn each planned time into a **row with a unique key**: job and planned time. Then several schedulers can compete, and a leader is only an optimisation.
- Decide the **catch-up policy** (all, latest, skip) and the overlap rule for each job. Give the job its planned time, never "now".
- Local times can be missing or doubled at a **clock change**. Use UTC, or a named zone and an hour that does not jump.
- Workers hold a **lease**, extend it by **heartbeat** and write with their **attempt number**. The effect needs its own key.
- Spread starts with a **hash of the name**. Share workers fairly, and let old work gain priority.
- **Durable execution** records the result of every step and **replays** the code after a crash. Workflow code must be **deterministic**, and activities run **at least once**.
- Running workflows meet new code. Keep old versions alive, branch with a record, or start afresh.

You now have the parts for work that crosses machines, regions and days. Part 11 puts such parts together into whole products. Among them is [a distributed job scheduler](https://sanoy24.github.io/system-design-academy-site/design-job-scheduler/), with its interfaces, capacity and failure plan.

## Mastery checklist

```checklist
I can explain why two servers with the same cron line are worse than one
I can write the key that lets several schedulers create a run once
I can choose between all, latest and skip for a missed run, and give the reason
I can say what 02:30 does on the two days when clocks change
I can show how a lease can end during healthy work, and name the three protections
I can compute what a midnight peak does to the waiting time
I can explain replay and write a workflow that survives a crash at any moment
I can list what makes workflow code non-deterministic
I can plan the release of a new version while old workflows are running
```
