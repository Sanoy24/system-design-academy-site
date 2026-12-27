# Lab: Build Database Replication

> Write a replicated key-value store in Python: log shipping, catch-up, synchronous writes, read-your-writes, promotion and fencing.

Source: https://sanoy24.github.io/system-design-academy-site/lab/db-replication/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-25.

## Objective

Build a small key-value store that keeps a copy of its data on a second machine. You will ship a log from a primary to a replica, catch up after a disconnect, wait for the replica before confirming a write, read your own writes from a replica, and promote a replica when the primary is gone. You write it in five steps, and tests tell you when each step is right.

## Prerequisites

- [Database replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md): read up to where it sends you here.
- [Transactions](https://sanoy24.github.io/system-design-academy-site/transactions/index.md): the write-ahead log and what a commit promises.
- [Connections, timeouts and retries](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md): why a timeout leaves the outcome unknown.
- You should be able to read Python with classes and threads. A **thread** is one line of execution inside a program. A **condition variable** (`threading.Condition`) is a lock that a thread can also sleep on until another thread says something changed.

## The problem

A service keeps its data on one machine. If that machine dies, the data is unreachable, and if its disk dies, the data is gone. You want a second machine with the same data, ready to take over.

You are given two programs that already talk to each other. The primary accepts writes. The replica connects to it and asks for new entries again and again. Nothing is copied.

## What you need

Python 3.10 or newer and nothing else. No packages, no Docker, no database. Everything runs on your own computer, on the address `127.0.0.1`. You need three terminal windows.

On macOS and Linux, type `python3` if `python` is not found. If a port is already in use, choose another number. All the programs take the port as an argument.

## The files

Press **Download the lab** at the top of the page and unpack the ZIP file. Open your terminals in the `db-replication` folder it contains.

| File | What it is |
|---|---|
| [node.py](https://sanoy24.github.io/system-design-academy-site/labs/db-replication/node.py) | Your starting point, with `TODO` comments. The only file you edit |
| [store.py](https://sanoy24.github.io/system-design-academy-site/labs/db-replication/store.py) | The append-only log and the dictionary built from it |
| [wire.py](https://sanoy24.github.io/system-design-academy-site/labs/db-replication/wire.py) | Messages over TCP: one JSON object per line |
| [client.py](https://sanoy24.github.io/system-design-academy-site/labs/db-replication/client.py) | Sends one command to a node and prints the reply |
| [test_replication.py](https://sanoy24.github.io/system-design-academy-site/labs/db-replication/test_replication.py) | The tests, one group for each step |
| [solution/node.py](https://sanoy24.github.io/system-design-academy-site/labs/db-replication/solution/node.py) | One possible answer. Open it after you have tried |

## Start the initial version

In the first terminal, start a primary. In the second, start a replica:

```bash
python node.py 7400
python node.py 7401 --replica-of 127.0.0.1:7400
```

In the third, write to the primary and read from both:

```bash
python client.py 7400 set name Ada
python client.py 7400 get name
python client.py 7401 get name
```

The primary answers with the value `"Ada"`. The replica answers with `null`, at position 0. Stop both with Ctrl+C.

## How the code is arranged

Every change is an **entry** in a log: a position (1, 2, 3 and so on), an epoch, a key and a value. A node's data is what you get by applying its entries in order. Two nodes with the same entries have the same data. That is the whole idea of replication by log shipping.

The replica **pulls**. It sends `fetch` with the position of its last entry. The primary answers with the entries after it. If there are none, the primary holds the request open for up to 0.2 seconds, so a new write leaves at once. The next `fetch` also tells the primary that everything up to that position has arrived.

- `Node.handle` receives every request. Each connection has its own thread.
- `set`, `get`, `status` answer clients. `fetch` answers replicas.
- `follow` runs in a thread of its own. When the node is a replica, it calls `pull_from`, which calls `receive`.
- `self.changed` is both the lock and the way to wait. Change shared data only while holding it, and call `notify_all()` after a change that someone may be waiting for. `wait_for` releases the lock while it sleeps.

An **epoch** is the number of a primary's term in office. It starts at 1 and grows by one at each promotion. You use it in step 5.

## Guided steps

Run all your tests with `python test_replication.py`. On the untouched starter, all 15 fail, which takes about half a minute because each waits for something that never happens. Run one group at a time while you work. To see the same tests pass against the answer, add `--solution`.

### Step 1: ship the log

In `fetch`, send the entries that follow the replica's position. `Store.after` returns them. In `receive`, append them to the replica's store.

```bash
python test_replication.py Step1Shipping
```

**Expected behaviour:** repeat the three terminals above. The replica's terminal prints a new position after each write, and `get` on port 7401 returns `"Ada"`.

### Step 2: catch up after a disconnect

Copying while everything is connected is the easy part. When the primary restarts or the network drops, `pull_from` returns and the replica never tries again. Make `follow` keep trying.

Because the replica says where its log ends, the primary needs to remember nothing about it. But a replica must also protect its log. A reply can be delivered twice in real systems, so `receive` should skip entries it already has and never leave a gap.

```bash
python test_replication.py Step2CatchUp
```

**Expected behaviour:** stop the replica, write three values to the primary, and start the replica again. It reaches the primary's position. A replica started without `--log` copies everything again from position 1. Add `--log replica.log` to see it continue where it stopped.

### Step 3: synchronous mode

So far the primary says `ok` before any copy exists. This is **asynchronous** replication. With `--sync`, the primary must not confirm a write until a replica has stored it.

In `fetch`, record the replica's position in `self.acked` and wake the waiting writes. In `set`, wait until some replica has reached the new position, for at most `self.sync_timeout` seconds.

What if the time runs out? The entry is already in the primary's log, and it may reach a replica a second later. So the write has neither failed nor succeeded. Reply with `"ok": false` and `"error": "unknown"`, and keep the position in the reply.

```bash
python test_replication.py Step3Synchronous
```

**Expected behaviour:** start only `python node.py 7400 --sync` and write. After 2 seconds the client prints:

```json
{"ok": false, "position": 1, "epoch": 1, "error": "unknown"}
```

Now read the key from the primary. The value is there, although the write was not confirmed. Start a replica, and it gets the value too.

That read shows a weakness of this small store: others can see an entry before any replica has it. Challenge 1 below asks you to remove it.

### Step 4: read your writes

A user saves a new name, and the next page is served by a replica that has not caught up. The old name appears. The cure here: the reply to a write holds its position, and the client sends that position with its next read, as `min_position`.

In `get`, wait until the log reaches `min_position`, for at most `request.get("wait", READ_WAIT)` seconds. If it does not, reply `"error": "behind"`. The client can then try another node, or the primary.

```bash
python test_replication.py Step4ReadYourWrites
```

**Expected behaviour:** with a primary and a replica running, `python client.py 7401 get name --min 99` waits one second and prints an error like this, with your position:

```json
{"ok": false, "error": "behind", "position": 1}
```

### Step 5: promotion and fencing

The primary is gone. An operator, or a program, **promotes** a replica: it becomes the primary, in a new epoch. Write these:

1. `promote`: if this node is not the primary, raise the epoch by one, save it with `self.store.set_epoch`, become the primary and clear `self.acked`.
2. `observe`: every request and every fetch reply carries an epoch. A node that hears a newer one must save it. If it believed it was the primary, its role becomes `"fenced"`, and it refuses writes. Rejecting work from an older epoch is called **fencing**.
3. `receive`: take nothing from an older epoch, and nothing if this node has just been promoted.
4. `fetch` and `discard_log`: the old primary may come back with entries that nobody copied. When a replica's last entry is not in the primary's log, at that position with that epoch, reply `"error": "diverged"`. The replica then throws its log away and copies again from the start.

```bash
python test_replication.py Step5Failover
```

**Expected behaviour:** see the next section.

## Test cases

| Group | It checks |
|---|---|
| Step1Shipping | Entries arrive in order, and a replica refuses writes |
| Step2CatchUp | Missed entries arrive after a cut link or a restart, a replica may start first, no duplicates or gaps |
| Step3Synchronous | Confirmed means copied, no replica means unknown, a cut link stops confirmations |
| Step4ReadYourWrites | A late replica says `behind`, or waits until it has the position |
| Step5Failover | Lost writes, fencing, an older primary ignored, the old primary rejoins |

The tests run their nodes inside the test program on free ports, so your running programs do not disturb them. A small forwarder stands between primary and replica, so a test can cut the network and repair it. Tests wait for a condition to become true, not for a fixed time, except where time passing is the thing being tested.

## Failure scenarios to try

Use the finished node. Predict each result before you run it. Delete `a.log` and `b.log` before starting again.

### Lose writes in asynchronous mode

Terminal 1 and terminal 2:

```bash
python node.py 7400 --log a.log
python node.py 7401 --replica-of 127.0.0.1:7400 --log b.log
```

In terminal 3, write `city Oslo`. Then stop the **replica** with Ctrl+C, write `city Rome`, and stop the primary too. Both writes were answered with `ok`. Now the primary's machine is dead. Start the replica again, promote it and read:

```bash
python node.py 7401 --replica-of 127.0.0.1:7400 --log b.log
python client.py 7401 promote
python client.py 7401 get city
```

```json
{"ok": true, "role": "primary", "epoch": 2, "position": 1}
{"ok": true, "value": "Oslo", "position": 1, "epoch": 2}
```

A confirmed write has gone. Repeat with `--sync` on the primary: the write of `Rome` is answered `unknown`, not `ok`, so no promise is broken.

### Two primaries

Start the two nodes again with fresh logs. Write something, then promote the replica while the primary is still running. Now both accept writes:

```bash
python client.py 7401 promote
python client.py 7400 set seat amina
python client.py 7401 set seat bilal
```

Both say `ok`, and each node has a different owner for the seat. This is **split brain**. Now let a client that has heard of epoch 2 talk to the old primary:

```bash
python client.py 7400 set seat carla --epoch 2
python client.py 7400 set seat dawit
```

```json
{"ok": false, "error": "fenced", "epoch": 2, "primary": null}
{"ok": false, "error": "fenced", "epoch": 2, "primary": null}
```

It stays fenced, also for clients that send no epoch. But notice the limit: until **someone told it**, it accepted writes. A node cut off from everyone never hears the news. Run the same experiment with `--sync` on port 7400, and see that the old primary can then no longer say `ok`, because its replica has left.

### Bring the old primary back

Tell it to follow the new primary, and watch its terminal:

```bash
python client.py 7400 follow 127.0.0.1:7401
python client.py 7400 get seat
```

It discards its log, copies the new one, and answers `"bilal"`. Amina's write, which was confirmed, has gone.

### Restart a fenced node

Fence a node again, stop it, and start it with the same `--log` but without `--replica-of`. What is it now? Its log holds the new epoch, but not the fact that it was replaced, so it says it is the primary of epoch 2, at the same time as the real one. Try `set` with `--epoch 2` on both. What should the node have saved, and why is an epoch alone not enough?

### A slow or missing replica

With `--sync --sync-timeout 5`, stop the replica and send a write. How long does the client wait? What happens to the store's availability when its **one** replica is down? What would change with two replicas, if one acknowledgement is enough?

## Independent challenges

No steps and no solution. Write a test for each before you write the code.

1. **Commit position.** In synchronous mode, let readers see only entries that a replica has stored. Keep a commit position on the primary and send it to replicas. What should a replica show?
2. **Quorum of replicas.** With three nodes, require acknowledgement from a majority (the primary counts as one). Which node may you then promote without losing a confirmed write?
3. **Keep more on rejoin.** Instead of discarding the whole log, find the last position that both logs share and drop only what follows it.
4. **Snapshots.** A new replica should not need every entry since the beginning. Send a copy of the dictionary with its position, then the log after it.
5. **Remember the role.** Fix the restart scenario above.
6. **Automatic failover.** Let replicas promote themselves when the primary is silent. Then find a way to make two of them do it at once. This is the problem that [consensus](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md) solves, including who may choose the next epoch.

## What you learned

- Replication by log shipping sends the changes, in order. A position says exactly how far a copy has got.
- A replica that names its own position can catch up after any interruption.
- Asynchronous replication confirms before a copy exists, so a failover can lose confirmed writes.
- Waiting for a replica closes that gap and adds two costs: every write waits for the network, and no replica means no confirmed write.
- A timeout while waiting means **unknown**, not failed.
- A position works as a reading ticket: a replica either has reached it or says that it is behind.
- Promotion is easy. Making sure the old primary cannot go on is the hard part, and an epoch helps only where it is checked.

This store is a teaching tool. It has no authentication, never forces its log to disk, keeps every entry for ever, and lets anyone promote a node. A position alone is also not enough after a failover: position 5 of epoch 1 and position 5 of epoch 2 can be different writes. Use a tested database for real data.
