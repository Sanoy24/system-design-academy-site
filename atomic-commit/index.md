# Two-Phase and Three-Phase Commit

> Every point at which a 2PC coordinator can crash, why participants block in doubt, what 3PC assumes, and combining commit with replicated groups.

Source: https://sanoy24.github.io/system-design-academy-site/atomic-commit/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> Two-phase commit makes several databases decide together. The price is that one lost coordinator can leave them waiting, with their locks held.

Alice sends Bob 30 euros. Her account is in one database, his in another. The program takes 30 euros from Alice, commits, and loses its network connection before it can add them for Bob.

So the program must do both or neither. Inside one database that is what a [transaction](https://sanoy24.github.io/system-design-academy-site/transactions/index.md) is for: one record in one log decides everything. Here there are two databases, two logs, and no moment at which both can be written.

A first idea is to commit both "at the same time": send COMMIT to A, send COMMIT to B. It fails in the same way as before, only less often. A says yes, and B says "your transaction broke a rule and was rolled back", or says nothing at all.

What is needed is a way for several independent parties to reach **one** decision, even if any of them, or the one who asks them, disappears in the middle. How close can we get to that, and what does it cost?

## What you will learn

By the end of this chapter you should be able to:

- Run two-phase commit step by step, and say what must be on disk before each message is sent
- Name every point at which a coordinator can crash, and what recovery does there
- Explain the in-doubt window: why a participant that voted yes may not decide alone
- Explain what three-phase commit adds, which assumptions it needs, and how a split network breaks it
- Combine atomic commit with replicated groups, so that one dead machine blocks nobody
- Operate prepared transactions in PostgreSQL, and find a forgotten one
- Decide when to use two-phase commit, and when to avoid the need for it

You need [transactions](https://sanoy24.github.io/system-design-academy-site/transactions/index.md) and [locks](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md), and for one section [Raft and Paxos](https://sanoy24.github.io/system-design-academy-site/raft-paxos/index.md). [Outbox and sagas](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md#two-phase-commit) has introduced two-phase commit in a few lines and covers the main alternative.

## Selling a house and buying another

You can only buy the new house if you sell the old one, and your buyer needs a loan. No one wants to sign first. So a notary collects signatures.

First the notary asks each party: "Do you bind yourself?" Each one checks everything, signs a paper that cannot be withdrawn, and hands it over. When all papers are there, the notary signs the deed. **That signature is the moment of decision.** Then the parties are told, one after the other, and it does not matter who hears it first.

The weak point is easy to see. You have signed, and the notary does not answer the phone. Is the deal done? You cannot sell your house to somebody else, because perhaps it is. You cannot move out, because perhaps it is not. You wait, bound, until you reach the notary, however long that takes.

The comparison ends where people start to improvise. A judge can cancel a contract. A database that has given its word has nobody to ask.

## The problem, stated exactly

**Atomic commit** asks several **participants**, each holding a part of one **distributed transaction**, to end in the same way. The rules are:

1. All participants that decide, decide the same: commit or abort.
2. Commit is possible only if **every** participant has agreed.
3. A decision is final.
4. If nothing fails and all agree, the result is commit. (Without this rule, always aborting would be a solution.)

This is close to [consensus](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md), and different in one point. In consensus a **majority** is enough, because all servers hold copies of the same thing. Here each participant holds *something else*. If Bob's database says that his account is closed, two other yes votes do not help. Everybody has a **veto**.

That difference has a price. A group of three copies survives the loss of one. A transaction over three databases needs all three.

## Two-phase commit

In **two-phase commit** (**2PC**) one process, the **coordinator**, asks and decides. It may be the application, a library in it, a separate service, or one of the databases. The [introduction](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md#two-phase-commit) showed the two phases. Now look at every write.

```mermaid
sequenceDiagram
  participant C as Coordinator
  participant A as Database A
  participant B as Database B
  Note over A,B: working: changes made, locks held
  C->>A: prepare
  C->>B: prepare
  Note over A,B: FORCE "prepared" to disk
  A-->>C: yes
  B-->>C: yes
  Note over C: FORCE "commit" to disk: decided
  C->>A: commit
  C->>B: commit
  Note over A,B: FORCE "committed", release locks
  A-->>C: done
  B-->>C: done
  Note over C: write "end", forget
```

"Force" means: write, and wait until it is really on disk, with [`fsync`](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md).

**Phase 1, voting.**

1. The participants do their work inside ordinary local transactions, with their locks held. Then the coordinator sends **prepare**.
2. Each participant checks everything that could still go wrong: constraints, conflicts, disk space. If something is wrong it aborts, and votes **no**.
3. If all is well, it forces a record to disk that contains the changes, the locks and the ID of the global transaction. Only then does it vote **yes**. It is now **prepared**. It has given up the right to say no, and must be able to commit even after a crash.

**Phase 2, decision.**

4. If all votes are yes, the coordinator forces a **commit record** to its own log. **This write is the decision.** Before it, the transaction is undecided and can still be aborted. After it, the transaction is committed, although no participant knows it yet.
5. If a vote is no, or does not come in time, the decision is abort.
6. The coordinator tells everybody, again and again, until each one has confirmed. Then it can forget the transaction.

### Two orders that must not be swapped

All the safety is in two sentences: **force "prepared" before you say yes**, and **force "commit" before you tell anyone.**

- *A participant that votes first and writes afterwards* can crash in between. It restarts, finds nothing, and has lost the work. The coordinator has meanwhile counted its yes and committed the others.
- *A coordinator that tells A first and writes afterwards* can crash in between. After its restart it finds no decision and says "abort" to B. A has committed.

Such a program works in every test that has no crash. You will see it fail below.

### The in-doubt window

Between its yes and the arrival of the decision, a participant is **in doubt**. It cannot commit, since another may have said no. It cannot abort, since the coordinator may already have decided to commit. A timeout does not help: silence means the same in both cases.

So it waits, and **keeps its locks**. In the good case that is a few milliseconds. If the coordinator's machine is dead, it lasts until the machine is back. That is why 2PC is called a **blocking** protocol.

Before the yes, all is easy. A participant that has not voted may abort alone at any time, after a timeout for example. The coordinator will then hear a no.

### Recovery, state by state

After a crash each party looks at its own disk. The states have these names:

| Who, and what its disk says | What it does after a restart |
|---|---|
| Participant, **working** (nothing on disk) | Abort. It has not promised anything |
| Participant, **prepared** | Take the locks again, ask the coordinator, wait |
| Participant, **committed** or **aborted** | Nothing. Answer again if asked |
| Coordinator, no decision on disk | Decide abort |
| Coordinator, **commit** on disk, no **end** | Send commit to all until they confirm |

The coordinator that finds no decision may always abort, because it is the only one who could have decided, and it forced its decision before telling anyone. No record means that nobody was told "commit".

This is used to save work. In **presumed abort** the coordinator does not write abort decisions carefully at all. If a participant asks about a transaction that the coordinator does not know, the answer is "abort". The idea comes from [IBM's R* system](https://www.cs.cmu.edu/~natassa/courses/15-823/F02/papers/p378-mohan.pdf), and many systems use some form of it. The same paper describes another saving. A participant that only *read* votes "read-only", releases its locks, and is left out of phase 2.

### Asking the neighbours

If the coordinator is away, a participant in doubt can ask the others, if it knows who they are. This is **cooperative termination**:

- One of them has **committed** or **aborted**: do the same.
- One of them is still **working**, so it never voted: it aborts now, and then all can. Without its yes there was no commit.
- All that can be reached are **prepared**: nobody knows. Wait.

The last case is the bad one, and it is not rare: a coordinator that dies right after collecting the votes leaves exactly this. If a participant died as well, it may have received the decision and even acted on it. The survivors cannot exclude that. **No rule can help them** as long as the answer is on a disk they cannot read.

### Watch it

Below, a coordinator and its participants run the protocol, and you can crash any of them between two steps. Use **Step**, not Play, to follow one exact story.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/atomic-commit/*

Predict first, then try. Every item starts with **Reset** and "All yes". Let the last step finish moving before you crash anybody. Items 1 to 4 use "Two-phase", items 5 and 6 "Three-phase".

1. Press Step until the box on top says "Decided: commit" (8 times). What is on each of the four disks? How many databases know the result? Step on to the end.
2. Press Step 9 times, then Crash on database C. Press Play. Who holds locks now, and what is the result? Then press Restart on C.
3. Press Step 7 times: the coordinator has three yes in its memory. Crash the coordinator, then Play. Can A, B and C help each other? Restart the coordinator. Then do the same with 8 steps. What is different, for A, B and C while they wait, and at the end?
4. Press Step 10 times: only A has committed. Crash the coordinator, then Play. Are B and C blocked? Then Reset and do it again, but crash the coordinator **and** A before you press Play.
5. Choose "Three-phase", press Step 7 times, crash the coordinator, then Play. Compare with item 3. Then Reset and do it with 9 steps, when only A has PRE-COMMIT.
6. Still "Three-phase": press Step 9 times. Crash the coordinator, press "Split the network", then Play. How much money do Alice and Bob have? Try to repair it: heal the network and restart the coordinator. Then choose "Two-phase", press Step 10 times, and do the same crash and split.

<details>
<summary>What you should see</summary>

1. The coordinator's disk says "commit". The databases' disks still say "prepared", and none of them knows. At the end each database has "prepared" and "committed", the coordinator has "commit" and "end", Alice has 70 euros and Bob 30.
2. A and B commit and release their locks. The result is decided, and C cannot change it. After its restart C finds "prepared" on its disk, takes its locks again, asks, and commits. Only the "end" had to wait for it.
3. All three are prepared and in doubt. A asks B and C, and nobody knows: blocked, with locks held. With 7 steps the coordinator finds nothing on its disk, so everybody aborts. With 8 steps it finds "commit", so everybody commits. While they wait, A, B and C see no difference between the two. That is why they may not guess.
4. Not blocked: B asks, A answers "committed", and B and C commit without the coordinator. If A is off as well, B and C are blocked, although the decision is on two disks. Restart A **or** the coordinator, and they commit.
5. Nobody waits. After 7 steps A takes over, finds only "prepared", and all abort. After 9 steps A is precommitted, so A brings B and C to "precommitted" too, and all commit. The coordinator is off all the time.
6. A commits, B and C abort, and the box says "Inconsistent". Alice has 70 euros, Bob has 0: 30 euros are gone. The coordinator returns, hears "committed" from A, tells B and C to commit, and is refused. Two-phase commit only blocks: A has committed, B and C wait with locks held. Heal the network, and they commit too.

</details>

## What it costs

Take N participants. A committed transaction needs 4 × N messages and 2 × N + 1 forced writes: two at each participant, one at the coordinator. With two databases that is 8 messages and 5 forced writes, where a local transaction has one forced write.

Time matters more than counts, because locks are held during it. As an example, let a network round trip in one data centre take 1 ms and a forced write 2 ms. From the moment a participant writes "prepared", its rows stay locked for:

2 (its write) + 0.5 (vote travels) + 2 (decision write) + 0.5 (decision travels) + 2 (its commit write) = **7 ms**

One row can then change at most 1,000 ÷ 7 ≈ 142 times per second. With one local forced write of 2 ms it was up to 500. If the databases are in regions 80 ms apart, the sum becomes 86 ms, and the row changes fewer than 12 times per second. For Alice's own account that is no problem. For a row that everybody touches, such as a total or a stock count, it is the end.

Availability multiplies too. If each of two databases and the coordinator is up 99.9% of the time, independently, all three are up 0.999³ ≈ 99.7%. That is about 26 hours of trouble per year instead of 9.

And there is something that 2PC does **not** give.

### Atomic is not isolated

A commits at one moment, B a little later. Somebody who reads both databases in between sees 70 for Alice and 0 for Bob: 30 euros do not exist. Later everything is right again. **Atomicity** says that all parts end the same way. **Isolation** says what others may see on the way. 2PC promises only the first.

Each database keeps its own [isolation level](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md), but none of them knows that two of its neighbours' rows belong together. For a report that reads both, that means wrong totals. To repair it, all databases must agree on a common point in time for reading. [Distributed SQL](https://sanoy24.github.io/system-design-academy-site/distributed-sql/index.md) shows how one product can do that for all its parts.

A related surprise is the **distributed deadlock**. Transaction 1 holds a row in A and waits for one in B. Transaction 2 does the opposite. Each database sees one transaction waiting for another that is simply busy. Neither sees a circle, so [deadlock detection](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md) stays silent. Set a lock timeout for every distributed transaction, and take locks in the same order everywhere.

## Three-phase commit

If the trouble is a dead coordinator, can the others not elect a new one? They can. The new one asks everybody for their state, and finds "prepared, prepared". It is as helpless as before, because in this state both ends are still possible.

Dale Skeen described the reason in [1981](https://www.cs.cornell.edu/courses/cs614/2004sp/papers/Ske81.pdf). There must be no state from which a participant can go to commit *and* to abort in one step. In 2PC, "prepared" is such a state. His repair is to put a buffer between them. **Three-phase commit** (**3PC**) has one more round:

```mermaid
flowchart TB
  W["working"] -->|"votes yes"| P["prepared<br/>all could still abort"]
  P -->|"PRE-COMMIT received"| PC["precommitted<br/>I know that all voted yes"]
  PC -->|"COMMIT received"| C["committed"]
  W -->|"votes no, or timeout"| X["aborted"]
  P -->|"ABORT received"| X
```

1. **Prepare.** As before. All vote.
2. **Pre-commit.** If all said yes, the coordinator tells everybody so: "all have agreed, we are going to commit". Each participant writes that down and confirms. Nobody commits yet.
3. **Commit.** When everybody has confirmed the pre-commit, the coordinator sends the commit.

What has been gained? **If anyone has committed, then everyone was already precommitted.** So if the coordinator dies, the survivors elect a new one, it asks for all states, and now it can always decide:

- Somebody has committed or precommitted: all voted yes. Bring everybody to precommitted, then commit.
- All survivors are only prepared: nobody can have committed, not even a dead one, because the commit is sent only after *all* have confirmed the pre-commit. Abort.

A server that was dead does not decide alone when it returns, whatever its disk says. It asks the others and does what they did. That holds for the old coordinator too, and even for a participant that is precommitted: if the survivors were only prepared, they have aborted, and it must abort as well. With these rules, no live server ever waits for a dead one.

### The assumptions

This is why 3PC is called **non-blocking**. The word is only true together with two assumptions, which Skeen's paper states openly:

- The network never fails. Any two servers that work can reach each other.
- A server can reliably tell that another one has crashed.

Real networks give you neither. A server that does not answer may be dead, slow, paused, or cut off, and [nothing can tell these apart](https://sanoy24.github.io/system-design-academy-site/distributed-challenges/index.md). Now see what a split does:

1. The coordinator has the votes of A, B and C. It sends PRE-COMMIT. A gets it. Then the coordinator dies, and the network splits: A on one side, B and C on the other.
2. A is precommitted. It hears nobody and believes that all others have crashed. Its rule says: commit.
3. B and C are prepared. They believe that A has crashed. Their rule says: abort.

One part has committed, the other has aborted. 2PC would have *waited* here. 3PC gives a wrong answer. It has exchanged **blocking** for **inconsistency**, and for a bank that is the worse failure. A long pause of one server has the same effect as the split.

So 3PC is hardly used. It costs another round of messages and writes in every transaction, and it is only right in a network that does not exist. Could it be saved by a majority rule, where only the larger side may decide? Yes. The smaller side then waits, and what you have built is a form of consensus. That is the better direction.

## Give each party a replicated memory

Look at the real cause of blocking. The decision sits on **one disk**, and that disk is gone. The previous chapters have the answer to that: a log on a majority of machines survives any one of them.

**First step: replicate the state.** Let every participant and the coordinator be a small [Raft or Paxos group](https://sanoy24.github.io/system-design-academy-site/raft-paxos/index.md) instead of one machine. "Force to disk" becomes "commit to the group's log". The protocol on top is ordinary 2PC.

```mermaid
flowchart TB
  C["Group 1, also the coordinator<br/>decision in its replicated log"]
  C -->|"prepare, commit"| A["Group 2<br/>3 replicas"]
  C -->|"prepare, commit"| B["Group 3<br/>3 replicas"]
```

1. Group 1 takes the role of the coordinator as well as holding data.
2. If the machine that leads group 1 dies, the group elects another leader within seconds. It finds the state in the log and goes on.
3. The participants are in doubt for those seconds, not for hours.

A transaction still blocks if a whole group loses its majority. That is a much smaller risk, and the data of that group would be unavailable anyway. This design is at the heart of today's distributed SQL databases.

The price is time. "Force" now means a round trip to a majority, in every phase.

**Second step: vote through consensus.** Jim Gray and Leslie Lamport went further with [Paxos Commit](https://arxiv.org/abs/cs/0408036). They noticed that the coordinator need not own the decision at all. Run one instance of Paxos *per participant*. Its question is whether this participant prepared or aborted. The participant itself proposes the answer to the acceptors.

- The transaction is committed if **every** instance has chosen "prepared". Anybody who can ask a majority of the acceptors can work out the result. There is no private commit record.
- If a participant is silent, a leader can propose "aborted" in its instance. Paxos decides whether that or the participant's own late "prepared" wins, and everyone sees the same winner.
- If the leader dies, another one takes over, and two leaders at once do no harm.

Compare this with 3PC. Both let others finish. But where 3PC *guesses* who is dead, Paxos Commit asks a majority. It never gives two answers, and it waits only if no majority can be reached. The paper also shows that with a single acceptor and no fault tolerance, Paxos Commit becomes ordinary 2PC. 2PC was the special case all along.

## Build it

### A crash at every step

Save this as `crashes.py`. It keeps the "disks" in memory, and runs the protocol again and again with a crash at each possible place.

```python
from itertools import product

class Participant:
    """`state` is what this participant has on disk."""
    def __init__(self, vote):
        self.vote, self.state = vote, "working"

    def prepare(self):
        if self.state == "working":
            self.state = "prepared" if self.vote else "aborted"
        return self.state == "prepared"

    def finish(self, commit):
        if self.state in ("working", "prepared"):
            self.state = "committed" if commit else "aborted"

    def restart(self):
        if self.state == "working":     # unfinished work is lost
            self.state = "aborted"

def coordinator(log, parts, fault):
    """A crash can come at every yield."""
    votes = []
    for p in parts:
        votes.append(p.prepare())
        yield
    commit = all(votes)
    if fault == "tells before it writes":
        parts[0].finish(commit)
        yield
    if commit:
        log.append("commit")            # forced to disk
        yield
    for p in parts:
        p.finish(commit)
        yield
    log.append("end")

def recovery(log, parts):
    commit = "commit" in log            # no record: abort
    for p in parts:
        p.finish(commit)
        yield
    log.append("end")

def advance(process, steps):
    for _ in range(steps):
        next(process, None)

def test(fault):
    runs = mixed = waiting = 0
    for votes in product((True, False), repeat=2):
        for stop, stop2, who, when in product(
                range(8), range(4), (0, 1), range(8)):
            log, parts = [], [Participant(v) for v in votes]
            running = coordinator(log, parts, fault)
            for step in range(stop):
                if step == when:
                    parts[who].restart()
                advance(running, 1)
            # The coordinator is dead now.
            states = [p.state for p in parts]
            waiting += "prepared" in states
            if fault == "aborts alone after yes":
                for p in parts:
                    p.finish(False)
            advance(recovery(log, parts), stop2)    # dies again
            advance(recovery(log, parts), 4)
            runs += 1
            mixed += len({p.state for p in parts}) > 1
    print(f"{fault:<24} {runs} runs, {mixed:>3} mixed, "
          f"{waiting} with one in doubt")

test("correct")
test("tells before it writes")
test("aborts alone after yes")
```

```text
correct                  2048 runs,   0 mixed, 464 with one in doubt
tells before it writes   2048 runs,  52 mixed, 576 with one in doubt
aborts alone after yes   2048 runs,  52 mixed, 464 with one in doubt
```

`coordinator` is a generator that stops after every message and every write. `test` runs it for `stop` steps and then never again: that is the crash. Recovery also crashes after `stop2` steps and starts once more. In between, one participant restarts at any point. All votes are tried.

The correct version never ends mixed. The last number counts how often the crash left a prepared participant behind. This cannot be avoided, it is the window from above. The two faulty versions break the two rules, and each fails in 52 runs out of 2,048. **A few percent, and only if a crash hits the right moment:** this is why such faults survive testing.

### 2PC and 3PC against a split network

Save this as `threephase.py`. All three participants have voted yes. The coordinator dies at some point, and new coordinators take over and may die as well. In the second test of each protocol, one server is cut off from the other two.

```python
from itertools import combinations

SERVERS = ("A", "B", "C")

def normal(protocol):
    """What the coordinator sends when all have voted yes."""
    pre = [(s, "precommitted") for s in SERVERS]
    commit = [(s, "committed") for s in SERVERS]
    return commit if protocol == "2PC" else pre + commit

def takeover(protocol, group, state):
    """What a new coordinator sends to the group it can reach."""
    seen = {state[s] for s in group}
    commit = [(s, "committed") for s in group]
    if "committed" in seen:
        return commit
    if "aborted" in seen:
        return [(s, "aborted") for s in group]
    if protocol == "2PC":
        return None                      # nobody knows: wait
    if "precommitted" in seen:
        return [(s, "precommitted") for s in group] + commit
    return [(s, "aborted") for s in group]

def apply(messages, state):
    state = dict(state)
    for server, new in messages:
        if state[server] not in ("committed", "aborted"):
            state[server] = new
    return state

def endings(protocol, group, state):
    """Every end, if each new coordinator may die at any point."""
    if not group:
        yield state, False
        return
    messages = takeover(protocol, group, state)
    if messages is None:
        yield state, True
        return
    yield apply(messages, state), False
    for sent in range(len(messages)):
        after = apply(messages[:sent], state)
        yield from endings(protocol, group[1:], after)

def test(protocol, split):
    runs = mixed = blocked = 0
    first = normal(protocol)
    for sent in range(len(first) + 1):
        voted = dict.fromkeys(SERVERS, "prepared")
        state = apply(first[:sent], voted)
        for size in ((1,) if split else (3,)):
            for left in combinations(SERVERS, size):
                right = [s for s in SERVERS if s not in left]
                for half, wait1 in endings(protocol, left, state):
                    for end, wait2 in endings(protocol, right, half):
                        runs += 1
                        blocked += wait1 or wait2
                        done = set(end.values())
                        mixed += {"committed", "aborted"} <= done
    network = "network splits" if split else "only crashes"
    print(f"{protocol}, {network:<14} {runs:>3} runs, "
          f"{blocked:>2} blocked, {mixed:>2} mixed")

for protocol in ("2PC", "3PC"):
    for split in (False, True):
        test(protocol, split)
```

```text
2PC, only crashes    33 runs, 11 blocked,  0 mixed
2PC, network splits  58 runs, 24 blocked,  0 mixed
3PC, only crashes   283 runs,  0 blocked,  0 mixed
3PC, network splits 439 runs,  0 blocked, 25 mixed
```

Read it as a comparison of promises. 2PC sometimes blocks and is never wrong. 3PC never blocks. Within its assumptions it is never wrong either. When the network splits, it is.

### A real transfer between two databases

Now with PostgreSQL. Start two servers with prepared transactions switched on:

```bash
docker run -d --name bank-a -e POSTGRES_PASSWORD=pw \
  postgres:18 -c max_prepared_transactions=10
docker run -d --name bank-b -e POSTGRES_PASSWORD=pw \
  postgres:18 -c max_prepared_transactions=10
```

Save this as `transfer.py`. The program is the coordinator, and `transfer.log` is its memory. It works in a database of its own, `transfer`, in each server. `step` marks the six places at which it may crash.

```python
import json
import os
import subprocess
import sys
from pathlib import Path

NAME = Path(sys.argv[0]).stem      # a database of our own
LOG = NAME + ".log"

class Crash(Exception):
    pass

def psql(bank, sql, database=NAME):
    done = subprocess.run(
        ["docker", "exec", "-i", bank, "psql", "-U", "postgres",
         "-d", database, "-XqAt", "-v", "ON_ERROR_STOP=1"],
        input=sql, capture_output=True, text=True)
    if done.returncode:
        raise RuntimeError(done.stderr.strip())
    return done.stdout.split()

def write_log(gid, word):
    with open(LOG, "a") as f:
        # Starts a new line: the last one may be torn by a crash.
        f.write("\n" + json.dumps([gid, word]) + "\n")
        f.flush()
        os.fsync(f.fileno())           # now it survives a crash

def decided_commit(gid):
    with open(LOG) as f:
        return json.dumps([gid, "commit"]) in f.read().splitlines()

def prepare(bank, gid, account, amount):
    psql(bank, f"""BEGIN;
        UPDATE account SET balance = balance + ({amount})
        WHERE name = '{account}';
        PREPARE TRANSACTION '{gid}';""")

def transfer(gid, step):
    """`step(name)` marks a place where a crash may come."""
    step("nothing sent")
    try:
        prepare("bank-a", gid, "alice", -30)
        step("one prepared")
        prepare("bank-b", gid, "bob", +30)
    except RuntimeError as error:      # a participant said no
        print("vote no:", str(error).split(" constr")[0])
        return recover(gid)
    step("both prepared")
    write_log(gid, "commit")           # the decision
    step("decision written")
    psql("bank-a", f"COMMIT PREPARED '{gid}';")
    step("one told")
    psql("bank-b", f"COMMIT PREPARED '{gid}';")
    step("both told")
    write_log(gid, "end")

def in_doubt(bank, gid):
    return psql(bank, "SELECT gid FROM pg_prepared_xacts "
                      f"WHERE gid = '{gid}';")

def recover(gid, step=lambda name: None):
    word = "COMMIT" if decided_commit(gid) else "ROLLBACK"
    for bank in ("bank-a", "bank-b"):
        if in_doubt(bank, gid):
            psql(bank, f"{word} PREPARED '{gid}';")
            step("recovered one")
    write_log(gid, "end")
    return word

def crash_at(place):
    def step(name):
        if name == place:
            raise Crash(name)
    return step

def look():
    total = []
    for bank in ("bank-a", "bank-b"):
        rows = psql(bank, "SELECT balance FROM account;")
        total.append(int(rows[0]))
    return total

def reset():
    open(LOG, "w").close()
    for bank, name, balance in (("bank-a", "alice", 100),
                                ("bank-b", "bob", 0)):
        if not psql(bank, "SELECT 1 FROM pg_database WHERE "
                          f"datname = '{NAME}';", "postgres"):
            psql(bank, f"CREATE DATABASE {NAME};", "postgres")
        for gid in psql(bank, "SELECT gid FROM pg_prepared_xacts "
                              "WHERE database = current_database();"):
            psql(bank, f"ROLLBACK PREPARED '{gid}';")
        psql(bank, f"""DROP TABLE IF EXISTS account;
            CREATE TABLE account (name text PRIMARY KEY,
                balance int CHECK (balance >= 0));
            INSERT INTO account VALUES ('{name}', {balance});""")

if __name__ == "__main__":
    print(f"{'crash after':<18}{'readers see':<15}"
          f"{'recovery':<10}{'at the end'}")
    places = ["nothing sent", "one prepared", "both prepared",
              "decision written", "one told", "both told"]
    for number, place in enumerate(places):
        gid = f"transfer-{number}"
        reset()
        try:
            transfer(gid, crash_at(place))
        except Crash:
            pass
        seen = look()
        try:                           # recovery crashes as well
            recover(gid, crash_at("recovered one"))
        except Crash:
            pass
        word = recover(gid)
        print(f"{place:<18}{str(seen):<15}{word:<10}{look()}")

    reset()
    limit = "ALTER TABLE account ADD CHECK (balance < 20);"
    psql("bank-b", limit)
    print(transfer("transfer-9", crash_at(None)), look())
```

It needs about half a minute:

```text
crash after       readers see    recovery  at the end
nothing sent      [100, 0]       ROLLBACK  [100, 0]
one prepared      [100, 0]       ROLLBACK  [100, 0]
both prepared     [100, 0]       ROLLBACK  [100, 0]
decision written  [100, 0]       COMMIT    [70, 30]
one told          [70, 0]        COMMIT    [70, 30]
both told         [70, 30]       COMMIT    [70, 30]
vote no: ERROR:  new row for relation "account" violates check
ROLLBACK [100, 0]
```

Follow the parts:

- `prepare` ends the local transaction with `PREPARE TRANSACTION`. After it, the transaction belongs to no connection. It lies on disk under its name.
- `write_log` with "commit" is the decision. `os.fsync` is not optional. If a crash tears the line, it cannot be read, so it does not count, and nobody has been told anything yet. That is why the next record starts on a new line.
- `recover` asks each database for prepared transactions of this name, and finishes them with what the log says. It may crash and run again: what is already finished is no longer in the list.
- The table: up to "both prepared", recovery rolls back. From "decision written" on, it commits. **The line between them is one `fsync`.** In every case the total at the end is 100.
- The line `one told` shows the missing isolation. A reader sees 70 and 0.
- The last lines show a veto. Bob's database has a rule that he may not hold more than 20. It refuses, and Alice's prepared part is rolled back.

What is missing for real use? The program must run `recover` for *every* open transaction when it starts and at regular intervals, because a `PREPARE` that was slow on the network can arrive after the recovery. And there must be only **one** coordinator per log. If recovery runs while the old program still lives, recovery may read "no decision" and roll back A, and a moment later the old one writes "commit". Exercise 5 closes this hole.

### The forgotten transaction

A prepared transaction has no owner. If the coordinator never comes back, nobody cleans up. Save this as `forgotten.py`:

```python
import re
import subprocess
from transfer import NAME, psql, reset

BANK = "bank-a"
reset()
psql(BANK, """BEGIN;
UPDATE account SET balance = 70 WHERE name = 'alice';
PREPARE TRANSACTION 'forgotten';""")

psql(BANK, """DROP TABLE IF EXISTS visits;
CREATE TABLE visits (page int, hits int)
    WITH (autovacuum_enabled = false);
INSERT INTO visits SELECT n, 0 FROM generate_series(1, 1000) n;
UPDATE visits SET hits = hits + 1;
UPDATE visits SET hits = hits + 1;""")

def vacuum():
    done = subprocess.run(
        ["docker", "exec", BANK, "psql", "-U", "postgres",
         "-d", NAME, "-c", "VACUUM VERBOSE visits"],
        capture_output=True, text=True)
    found = re.search(r"tuples: (\d+) removed, .* (\d+) are dead "
                      "but not yet removable", done.stderr)
    return f"vacuum removed {found[1]}, had to keep {found[2]}"

print("prepared:", vacuum())
try:
    psql(BANK, "SET lock_timeout = '1s'; UPDATE account SET "
               "balance = balance + 5 WHERE name = 'alice';")
except RuntimeError as error:
    print("deposit: ", str(error).splitlines()[0][:58])
psql(BANK, "ROLLBACK PREPARED 'forgotten';")
print("resolved:", vacuum())
```

```text
prepared: vacuum removed 0, had to keep 2000
deposit:  ERROR:  canceling statement due to lock timeout
resolved: vacuum removed 2000, had to keep 0
```

Two different kinds of damage:

- **The lock.** Every other change of Alice's row waits. This is the part people notice.
- **Vacuum.** `visits` is another table. The forgotten transaction never touched it. Still, vacuum had to keep all 2,000 dead row versions, because an old transaction is open that might, as far as vacuum knows, want to see them. The database grows, everywhere, for as long as the transaction exists. This is the part people do not notice.

Restarting the server does not help. That is the point of "prepared": it survives restarts, locks included. You will not find it among the connections either. `pg_stat_activity` lists sessions, and it has none. In `pg_locks` its lock appears with an empty `pid`.

## Operating prepared transactions

The [PostgreSQL manual](https://www.postgresql.org/docs/18/sql-prepare-transaction.html) says that the command is not meant for applications but for a transaction manager, and that a transaction left prepared for long disturbs vacuum and can in the extreme case force a shutdown to prevent transaction ID wraparound. In practice:

- **Leave it switched off if you do not use it.** The default of `max_prepared_transactions` is zero.
- **If you use it, alarm on age.** Nothing normal is prepared for more than seconds.

```sql
SELECT gid, database, owner, now() - prepared AS age
FROM pg_prepared_xacts
WHERE prepared < now() - interval '1 minute';
```

- **Give IDs a meaning:** which coordinator, which log, which transaction. `transfer-app2-81723` can be looked up. A random number cannot.
- **Never "just roll it back".** Look into the coordinator's log first. If it says commit, another database may already have committed.
- **Keep the coordinator's log somewhere that outlives the coordinator.** An application container that writes it to its own disk loses it with the next deployment, and every transaction in doubt at that moment stays in doubt for ever.
- **After restoring one database from a backup,** compare. A restore to yesterday undoes one half of today's transactions. No commit protocol protects against that.

### XA and heuristic decisions

**XA** is a [standard interface](https://pubs.opengroup.org/onlinepubs/009680699/toc.pdf) from the X/Open group for 2PC between products of different makers. A **transaction manager** (the coordinator) calls each **resource manager** (a database or a message broker) with `xa_prepare`, `xa_commit`, `xa_rollback`, and after a crash `xa_recover`, which lists what is in doubt. Java application servers and many databases support it.

The standard also admits what happens in practice. A participant in doubt, with a queue of waiting users, may at some point decide *alone*. XA calls this a **heuristic decision**. It breaks the rule of the protocol on purpose: availability now, and perhaps a wrong result. If the guess turns out different from the real decision, part of the transaction is committed and part is not. The participant must remember what it did and report it to the transaction manager, which can only raise an alarm. The repair is manual work.

An operator who types `ROLLBACK PREPARED` without looking has made a heuristic decision too. Sometimes it is necessary, when a coordinator's log is lost for good. Then write down what was decided, and compare the data on all sides afterwards.

## Worked example: which transfers deserve it?

A company has three cases. In each one, two places must change together.

**Case 1: money between two accounts, two PostgreSQL databases, both run by one team, in one data centre.** 50 transfers per second, over a million accounts. Rows are rarely shared, so the 7 ms of locks hurt nobody. A wrong total is not acceptable, not even for a while. 2PC fits, with the decision log kept in one of the two databases. But ask first why there are two databases. If both fit into one, one local transaction is simpler, faster and isolated.

**Case 2: the same, plus a fee that is added to one "company income" row.** Now all 50 transactions per second need the same row for 7 ms each. That is 50 × 7 = 350 ms of every second: possible, but a third of the limit. If a coordinator dies, *everything* stops at that row. With 50 requests per second and a pool of 20 connections, the pool is full after 0.4 seconds. So take the row out: insert one fee record per transfer and add them up later.

**Case 3: an order, a card payment at an outside company, and a parcel service.** The payment company's API has no "prepare", and nobody would let an outside caller hold locks. 2PC is impossible. Use a [saga](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md) with an [idempotency key](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md) for each step. The state in between ("paid, not yet shipped") is a normal state of an order, with a name that a customer can understand.

The questions behind these answers: Do all participants support "prepare"? Do they belong to one operator? How long are the locks held, and does anyone else need the same rows? Is an in-between state acceptable if it has a name?

## Trade-offs

| Way | You get | You pay | Suits |
|---|---|---|---|
| One database | Atomic and isolated, one forced write | Both parts must live together | The first choice |
| 2PC, single coordinator | Atomic over different systems | Locks over the network; blocking | Few databases of one operator |
| 2PC over replicated groups | Atomic, survives a machine | A majority round trip per step | Parts of one distributed database |
| Saga or outbox | No locks across services | States in between are visible; compensation code | Services, outside partners |

**When is none of this needed?** When the second change can happen later. "Send a receipt when the payment is stored" does not need atomic commit but an [outbox](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md): one local transaction, and a message that is delivered until it succeeds. Most pairs of changes are of this kind. Real 2PC is for the case in which the second party can say **no**, and the first must then not have happened.

## In real systems

**PostgreSQL** gives you the participant's half and no coordinator. Its own extension for remote tables, `postgres_fdw`, does not use 2PC: the manual says that [preparing the remote transaction is not supported](https://www.postgresql.org/docs/18/postgres-fdw.html). A local transaction that changes tables on two remote servers commits them one after the other. That is the first idea from the opening, with its gap.

**Citus** spreads PostgreSQL tables over several servers and adds the coordinator. When a transaction changes more than one server, it [prepares on all of them and then commits](https://www.citusdata.com/blog/2017/11/22/how-citus-executes-distributed-transactions/). It stores what it is doing in its own metadata tables, and checks them at regular intervals to finish what a crash left open. Since the parts would not see each other's circles, it has its own distributed deadlock detection.

**MySQL** supports XA in both directions. As a participant, a prepared transaction [stays until an explicit commit or rollback](https://dev.mysql.com/doc/refman/8.4/en/xa-restrictions.html). And inside a single server, the storage engine and the binary log are two things that must agree, so the server itself acts as a small transaction manager between them. This 2PC is cheap, because coordinator and participants live and die together.

**Oracle** has 2PC built in for transactions over database links, with a recovery that settles transactions in doubt by itself once the failure is repaired. Its manual describes [`COMMIT FORCE` and `ROLLBACK FORCE`](https://docs.oracle.com/en/database/oracle/oracle-database/19/admin/managing-distributed-transactions.html), the heuristic decision as a command, and warns that a wrong one can cause inconsistencies that are hard to trace. **SQL Server** has a server option for the same question, [`in-doubt xact resolution`](https://learn.microsoft.com/en-us/sql/database-engine/configure-windows/in-doubt-xact-resolution-server-configuration-option): what to presume when the coordinator cannot be asked, with "no presumption" as one of its values.

**Google Spanner** is 2PC over replicated groups. In [Google's description](https://cloud.google.com/spanner/docs/whitepapers/life-of-reads-and-writes) every piece of data that a transaction touches is a participant with its own Paxos group, and one of them becomes the coordinator. The [2012 paper](https://static.googleusercontent.com/media/research.google.com/en//archive/spanner-osdi2012.pdf) measured the cost: up to 50 participants was reasonable, and from about 100 the delays grew noticeably.

**Kafka** has transactions of its own, over partitions of one cluster. They do not include your database. Newer versions have a broker setting, [`transaction.two.phase.commit.enable`](https://kafka.apache.org/44/configuration/broker-configs/), that allows an external coordinator. The usual answer is still the outbox.

## Common mistakes

**Acting before the decision is on disk.** "Tell the participants, then write the log" is faster and wrong.

**Letting a prepared participant give up after a timeout.** A timeout before the vote is fine. After the yes it can split the transaction.

**Calling two COMMITs in a row "2PC".** Without prepare, the second can fail after the first has succeeded.

**Keeping the coordinator's log on a disk that vanishes.** Containers and automatically replaced machines do that.

**Restarting the database to get rid of a stuck lock.** A prepared transaction comes back with its locks. Look into `pg_prepared_xacts`.

**Expecting isolation.** 2PC makes the end equal, not the view on the way.

**Calling 3PC "2PC without blocking".** Say the assumptions with it: a network that never splits, and certain knowledge of who has crashed.

**Confusing 2PC with two-phase locking.** [Two-phase locking](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md) is about when *one* transaction takes and releases locks. Two-phase commit is about how several parties end together. Many systems use both.

## Exercises

### 1. Who may do what?

Three participants, A, B and C, and a coordinator that has just died. Say what the survivors can do in each case, with cooperative termination.

1. A is prepared, B is prepared, C is still working.
2. A is prepared, B has committed, C is prepared.
3. A and B are prepared. C has died as well.
4. A is prepared. B voted no and has aborted. C is prepared.

<details><summary>Solution</summary>

1. Abort. C has not voted, so there cannot have been a commit. C aborts, which also stops it from voting yes later, and then A and B abort.
2. Commit. B can only have committed because the decision was commit.
3. Wait. C may have voted yes, received the commit and carried it out before it died. Or it may have voted no. The two survivors cannot know.
4. Abort. One no is enough.

</details>

### 2. Count the time

Two databases are in regions 30 ms apart (one way: 15 ms). A forced write takes 1 ms. The coordinator is in the same place as database A. How long is a row in B locked from the start of its prepare write to the end of its commit write? How many changes of one row per second does that allow? What changes if the coordinator is next to B?

<details><summary>Solution</summary>

1 (write) + 15 (vote) + 1 (decision) + 15 (commit message) + 1 (write) = 33 ms, so about 30 changes per second.

With the coordinator next to B, its own vote travels almost no time, but the coordinator must also wait for A. If both prepares are sent together, A's vote arrives 15 + 1 + 15 = 31 ms after they were sent, while B is ready after 1 ms. So B waits for A: it is locked for 31 ms until all votes are there, plus 1 for the decision and 1 for its commit write, again 33 ms. The place of the coordinator moves the waiting around. The distance between the participants sets it.

</details>

### 3. Break the order

In `transfer.py`, move the line `write_log(gid, "commit")` to a place after `step("one told")`. Predict which line of the table changes, and what the total is. Then run it.

<details><summary>Solution</summary>

The line "one told" now ends with `[70, 0]`. A had committed, the program crashed, recovery found no decision and rolled B back. 30 euros are gone. The line "decision written" changes too: at that place nothing has been written yet, so recovery rolls back, which is still correct. All other lines stay the same. Five of six crash points give a right result, so a few random tests would probably not show the fault.

</details>

### 4. One log less

With exactly two databases you do not need a separate log. Prepare B. Then commit A with an ordinary local transaction that also inserts the transfer's ID into a table `decision`. Then commit the prepared part in B. Why is this correct? Write it, with a crash after each step.

<details><summary>Solution</summary>

The local commit of A is one atomic write that contains Alice's change *and* the decision. Before it nothing is decided; after it everything is. A needs no prepare, because it votes and decides in the same moment. Recovery looks for the ID in `decision`: found means commit B, not found means roll B back. This is often called the **last resource** optimisation.

Save this as `onelog.py`, in the same folder:

```python
from transfer import Crash, crash_at, in_doubt, look
from transfer import prepare, psql, reset

def transfer(gid, step):
    prepare("bank-b", gid, "bob", +30)
    step("bob prepared")
    psql("bank-a", f"""BEGIN;
        UPDATE account SET balance = balance - 30;
        INSERT INTO decision VALUES ('{gid}');
        COMMIT;""")                    # work and decision at once
    step("alice committed")
    psql("bank-b", f"COMMIT PREPARED '{gid}';")

def recover(gid):
    found = psql("bank-a", "SELECT gid FROM decision "
                           f"WHERE gid = '{gid}';")
    word = "COMMIT" if found else "ROLLBACK"
    if in_doubt("bank-b", gid):
        psql("bank-b", f"{word} PREPARED '{gid}';")

places = "bob prepared", "alice committed"
for number, place in enumerate(places):
    reset()
    psql("bank-a", "CREATE TABLE IF NOT EXISTS decision "
                   "(gid text PRIMARY KEY); TRUNCATE decision;")
    try:
        transfer(f"one-{number}", crash_at(place))
    except Crash:
        pass
    recover(f"one-{number}")
    print("crash after", place, look())
```

```text
crash after bob prepared [100, 0]
crash after alice committed [70, 30]
```

It works for one such participant only. A second one without prepare would again leave a gap between two commits.

</details>

### 5. Two coordinators

Recovery starts on a second machine while the first coordinator is not dead, only paused. Show how the result can become mixed. Then change the decision log so that it cannot, using a table with a primary key.

<details><summary>Solution</summary>

Both participants are prepared. Machine 1 pauses just before it writes "commit". Machine 2 reads the log, finds nothing, presumes abort, and rolls back A. Machine 1 wakes up, writes "commit" and commits B. A is aborted, B committed.

The error is that "no record" was *read* but not *fixed*. Make abort a decision that must be written too, and let the first writer win:

~~~sql
CREATE TABLE decision (gid text PRIMARY KEY, word text);

INSERT INTO decision VALUES ('transfer-7', 'abort')
ON CONFLICT (gid) DO NOTHING;
SELECT word FROM decision WHERE gid = 'transfer-7';
~~~

Both machines do this, each with the word it wants, commit, and then obey what the `SELECT` returns. Only one row can exist, so both obey the same word. Presumed abort still works for a coordinator that is certainly dead. Without that certainty, the decision must be made in one place that accepts only one answer. Replace the table by a replicated group, and you are on the way to Paxos Commit.

</details>

## Check your understanding

```quiz
? At which moment is a transaction in two-phase commit committed?
- When the last participant has voted yes :: The coordinator can still crash and abort after its restart.
+ When the commit record is on the coordinator's disk :: Yes. From then on every recovery ends in commit, although no participant knows it yet.
- When the first participant has carried out the commit :: That is only possible because the decision was already made.
- When all participants have confirmed :: Then it is finished and can be forgotten, but it was decided long before.
! After which event can no crash change the result?
@ two-phase-commit

? A participant has voted yes. The coordinator has been silent for ten minutes and customers are waiting for a lock. What may the participant do by the rules of the protocol?
% Scenario
- Abort, because ten minutes is longer than any timeout :: The coordinator may have decided to commit in the first second, and others may have done it.
- Commit, because it knows that its own part is correct :: Another participant may have voted no.
+ Ask the others and otherwise wait :: Right. If one of them knows the result or has not voted yet, that settles it. If all are prepared, only the coordinator's log can.
- Release the locks and keep the vote :: Another transaction could then change the rows, and the promise to commit could not be kept.
@ in-doubt

? After a restart the coordinator finds no record of transaction 55. A participant asks about it. What does the coordinator answer, and why is that safe?
+ Abort: a commit is always on disk before anyone is told :: Yes. This is presumed abort. No record proves that nobody ever heard "commit".
- Commit: most transactions are committed :: There is a variant with that presumption, but it must first record that the transaction exists.
- "Unknown": the participant has to decide :: The participant has less information than the coordinator.
- Nothing, until an operator has looked at it :: Then every ordinary crash would need a person.
! What is always written before a commit is announced?
@ presumed-abort

? What does three-phase commit guarantee when the network splits in two and both sides are alive?
- That both sides block until the network is repaired :: That is what 2PC would do.
- That the side with more servers decides :: Basic 3PC does not count sides. With such a rule it would be on the way to consensus.
- That both sides commit, because the votes are complete :: A side in which nobody was told so cannot know it.
+ Nothing: one side may commit and the other abort :: Right. Its proof assumes a network that never fails.
@ three-phase-commit

? In Spanner-like databases each participant of 2PC is a replicated group. What does that change?
- The transaction needs only a majority of the participants to agree :: Each group still has a veto. Majorities count inside a group, not between groups.
- 2PC is no longer needed, because consensus replaces it :: Consensus keeps the copies of one group equal. It does not tie different groups together.
+ The death of one machine no longer leaves others in doubt for long :: Yes. Another replica has the state and goes on after an election.
- Commits become faster, because more machines work on them :: They become slower. Each forced write is now a round trip to a majority.
@ replicated-commit

? A report reads Alice's balance from database A and Bob's from database B during a transfer done with 2PC. The sum is 30 too low. What went wrong?
% Debugging
- The coordinator crashed and left the transfer half done :: That can also be a reason to look, but it is not needed for this effect.
- One database lost a committed write :: Then the sum would stay wrong. Here it is right a moment later.
- The prepare record of B was not forced to disk :: This matters only after a crash.
+ Nothing in the protocol: 2PC gives no isolation across databases :: Right. The two commits happen at different moments, and a reader can look in between.
! Which letter of ACID does 2PC provide across databases?
@ isolation

? A PostgreSQL database grows every day. Vacuum runs and removes nothing. There are no long queries and no idle sessions. Name a cause from this chapter, and how you would check and repair it.
% Short answer
= A forgotten prepared transaction. It holds back vacuum for all tables of the database, survives restarts, and does not show up as a session. Check `pg_prepared_xacts` and the column `prepared` for old entries. Before ending one, find the coordinator and its decision log. If the log says commit, use COMMIT PREPARED, otherwise ROLLBACK PREPARED. Then add an alarm on the age of prepared transactions, or set `max_prepared_transactions` to zero if nobody uses them.
! Which kind of transaction has no session?
@ prepared-transactions

? What is a heuristic decision?
- An estimate of the query planner about the cheapest order of steps :: That is a heuristic of the planner, and has nothing to do with commit.
- The coordinator's abort after a missing vote :: That is allowed by the protocol and always safe.
+ A prepared participant ends its part without knowing the decision :: Yes. It frees the locks and risks that the parts end differently.
- A majority vote among the participants :: No majority can overrule a participant that said no.
@ heuristic-decision

? An order service must store an order and then send a confirmation email. A colleague proposes XA between the database and the mail system. What is the better design?
% Design challenge
- 3PC, since a mail system is often not reachable :: 3PC needs a network without failures. This is the opposite.
- Send the email first, and store the order if that worked :: A crash in between gives a customer a confirmation for an order that does not exist.
- XA, but with a short timeout for prepared transactions :: A timeout after the yes breaks the guarantee, and mail servers offer no prepare.
+ Store the order and an outbox entry in one local transaction :: Right. The email cannot refuse the order. It only has to follow, so it can be sent later and repeated.
! Can the second step ever say no to the first?
@ alternatives
```

## Summary

- **Atomic commit** lets several participants end in the same way. Unlike in consensus, each has a **veto**, so all must be reachable.
- In **two-phase commit** a participant forces "prepared" before it says yes, and the coordinator forces "commit" before it tells anyone. That second write is the decision.
- A prepared participant is **in doubt** until it hears the decision, and holds its locks. **Presumed abort** makes a missing record mean abort. **Cooperative termination** helps, except when all survivors are prepared.
- **Three-phase commit** lets survivors decide, if the network never splits and crashes are detected with certainty. A real split can make it commit on one side and abort on the other.
- Replacing each party by a **replicated group** removes the single disk that causes blocking. **Paxos Commit** decides each vote by consensus.
- 2PC gives atomicity, **not isolation**. Readers of two databases can see one half.
- A forgotten **prepared transaction** holds locks and holds back vacuum, through restarts. A **heuristic decision** ends it by a guess.

2PC between databases that know nothing of each other will always be uneasy: no common clock, no common snapshot, no common owner. But what if one product owned all the parts? If it cut the tables into pieces, made each piece a replicated group, ran the commits between them itself, and gave every reader one moment in time to read at? From outside it would look like a single SQL database. That is [distributed SQL](https://sanoy24.github.io/system-design-academy-site/distributed-sql/index.md).

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can draw two-phase commit with every forced write in the right place
I can say what recovery does after a crash at each point, for the coordinator and for a participant
I can explain why a participant in doubt may neither commit nor abort, and when its neighbours can help
I can calculate how long rows stay locked, and what that means for a popular row
I can explain what 3PC adds, name its two assumptions, and tell a story in which it goes wrong
I can explain how replicated groups or Paxos Commit remove the blocking
I can show with two balances that atomic is not isolated
I can find a forgotten prepared transaction and end it correctly
I can say for a given pair of changes whether it needs 2PC, a saga, an outbox, or one database
```
