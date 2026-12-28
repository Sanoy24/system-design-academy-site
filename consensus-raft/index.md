# Consensus, Leader Election and Raft

> What consensus promises, what the FLP result proves, and how a Raft election and a replicated write work, including split votes and old leaders.

Source: https://sanoy24.github.io/system-design-academy-site/consensus-raft/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Any two majorities share a server. So a group can agree on one leader and one log, and never contradict itself.

Your payment database has a primary and two copies. The primary goes silent. If nobody takes over, the shop stops. If a copy takes over and the primary was only slow, two servers accept payments, and the histories split. You met this problem in [replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md), and [distributed challenges](https://sanoy24.github.io/system-design-academy-site/distributed-challenges/index.md) showed why it is hard: a dead machine and a slow one look exactly the same from outside.

So here is the question. Can a group of machines pick one leader, and agree on one list of writes, so that **two of them never decide differently**, even while machines crash and messages vanish? The answer is yes, and the method has a price. This chapter shows both.

## What you will learn

By the end of this chapter you should be able to:

- State what consensus promises, and why simple ways to agree fail
- Say what the FLP result proves, and what it does not
- Follow a Raft election, including a split vote and an old leader that returns
- Follow a write from the client to "committed", and say what can still be lost before that
- Explain two rules that look like details and are not: who may win, and what a new leader may count
- Decide how many servers to run and where, and what a failover costs
- Watch a real etcd cluster elect a leader, and lose its majority

You need majorities from [quorums](https://sanoy24.github.io/system-design-academy-site/quorums/index.md), logical clocks from [time and clocks](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md), and the idea of a log from [storage engines](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md).

## Five people and a minute book

Five people run a housing association. They live in different towns, talk only by telephone, and each keeps a copy of the minute book. Decisions are numbered: 1, 2, 3. All books must say the same.

They work like this. One of them is the **chair**. Only the chair adds decisions. The chair phones the others: "decision 7 is: paint the door". When three books of five contain it, the chair included, it counts as decided.

If nobody has heard from the chair for a while, someone else calls around: "I want to be chair of **period 4**. Will you vote for me?" Each person votes once per period, and writes the vote down so as not to forget it. Three votes are enough.

Now suppose the old chair was not gone, only on a train without signal. They call again: "I am the chair of period 3, write down...". Everyone answers: "We are in period 4." The old chair understands at once, and hands over.

This is almost all of Raft. The period is a **term**, the book is the **log**, and the rest of the chapter is about making it hold when someone faints in the middle of a call.

## What agreement means

**Consensus** is the problem of getting several nodes to decide on one value. A solution must have three properties:

| Property | Promise | Kind |
|---|---|---|
| **Agreement** | No two nodes decide differently | Safety |
| **Validity** | The value was proposed by some node | Safety |
| **Termination** | Every node that stays up decides in the end | Liveness |

Validity rules out cheating, such as "always decide 0". Safety and liveness are as in [distributed challenges](https://sanoy24.github.io/system-design-academy-site/distributed-challenges/index.md): nothing bad ever happens, and something good happens in the end.

Now try the simple ideas:

- **One fixed node decides.** Agreement is easy. If that node crashes, nobody ever decides. No termination.
- **Wait until all agree.** The same problem, now with *any* node.
- **Everyone votes once, the majority wins.** Two groups cannot both be a majority, so it is safe. But with three proposals and five voters the result can be 2, 2, 1. Nobody has won, and nobody may change a vote, because someone may already have counted it.
- **Then vote again.** This is the right direction. But a node that slept through round 2 may have seen a winner in round 1. A later round must never undo what an earlier round decided. **Most of the work in a consensus algorithm goes into that sentence.**

A [quorum](https://sanoy24.github.io/system-design-academy-site/quorums/index.md) of readers and writers does not solve it. Reading and writing majorities gives you a good shared register. It does not let two nodes that act at once settle who was first.

### Many problems, one problem

Several tasks are consensus in different clothes:

- **Choosing a leader**: decide on one name.
- **Compare-and-set** on a value with several copies, as in [consistency models](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md): decide which change comes next.
- **Total order broadcast** from [time and clocks](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md): decide on message 1, then on message 2, and so on. Chandra and Toueg proved that the two problems [can each be turned into the other](https://www.cs.utexas.edu/~lorenzo/corsi/cs380d/papers/p225-chandra.pdf).

The last form is the most useful. If machines agree on **one log**, they can agree on anything you can write into a log.

## One log, many copies

[Storage engines](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md) ended with an idea: start from a known state, apply the records in order, and you always arrive at the same result. Give several servers the same log, and each arrives at the same data. This is **state machine replication**. A *state machine* here is any program whose state changes only through commands, such as a key-value store.

```mermaid
flowchart TB
  C["Client: set x = 3"] --> L["Leader's log<br/>1: x=1, 2: y=9, 3: x=3"]
  L --> F1["Follower's log<br/>1: x=1, 2: y=9, 3: x=3"]
  L --> F2["Follower's log<br/>1: x=1, 2: y=9"]
  F1 --> S1["Its data: x=3, y=9"]
  F2 --> S2["Its data: x=1, y=9"]
```

Read it from the top. The client sends a command to one server. That server gives it position 3 and sends it to the others. The left follower has it, the right one does not yet. Each applies its own log to its own data. The right copy is **behind, but not wrong**: it holds a state that the left one held a moment ago.

One condition is easy to miss. Commands must be **deterministic**: same state and command, same result. "Set the expiry to *now* + 60 s" gives a different result on each server. The leader must work out the time once and put the value into the log.

So the task is: keep the logs equal, position by position, whatever fails.

## What cannot be promised

In 1985 Fischer, Lynch and Paterson proved a famous limit, now called **FLP**. In a fully [asynchronous system](https://sanoy24.github.io/system-design-academy-site/distributed-challenges/index.md), where a message may take any time and there are no clocks, *every* deterministic consensus protocol has [the possibility of never finishing](https://groups.csail.mit.edu/tds/papers/Lynch/jacm85.pdf), even if only **one** process may crash. (Deterministic: it does not use chance.)

The idea of the proof fits in a few lines. There are starting points from which both results are still possible. To finish, some step must tip the balance. But the others cannot tell whether the node with that decisive message is dead or slow. If they wait, it may be dead. If they go on without it, the balance can be kept open a little longer. An unlucky order of messages can repeat this for ever.

Be careful about what this says:

- It does **not** say that consensus is impossible in practice. It says that no such protocol can *guarantee* to finish, in a model with no timing at all.
- It does **not** weaken agreement. A protocol can be safe always.
- Real networks are kinder than the model. Most of the time, messages do arrive within some limit.

So practical algorithms divide the promise. This is how [Raft](https://raft.github.io/raft.pdf) does it:

| | Holds when |
|---|---|
| **Safety**: never two different decisions | Always, however slow the network and however wrong the clocks |
| **Progress**: new decisions are made | A majority is up, connected, and messages are much faster than the timeouts |

If timing goes bad, Raft **stops**. It does not give wrong answers. In the language of [CAP](https://sanoy24.github.io/system-design-academy-site/cap-pacelc/index.md), it chooses consistency.

Raft also makes assumptions. Servers may crash, restart, and be slow. Messages may be lost, repeated, delayed or reordered. But servers follow the rules and **do not lie**, and what they saved to disk is still there after a restart. Lying servers need other, more expensive protocols.

## Raft, part one: the leader

Raft was published by Ongaro and Ousterhout in 2014, with being understandable as a main goal. It splits the problem in two: first choose a **leader**, then let the leader decide the order of the log.

Each server is in one of three roles:

- **Follower**: answers requests and starts nothing itself.
- **Candidate**: asks for votes.
- **Leader**: takes writes from clients and sends them to the others.

### Terms

Time is divided into **terms**, numbered 1, 2, 3. A term starts with an election and has **at most one leader**. Some terms have none.

A term is a [logical clock](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md). Every message carries the sender's term, and there are two rules:

1. You see a **higher** term than yours: take it over, and become a follower.
2. You get a request with a **lower** term than yours: refuse it, and answer with your term.

This is the *epoch* from [replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md), used everywhere. An old leader needs no one to switch it off. The first server it talks to that has moved on will tell it.

### An election, step by step

The leader sends **heartbeats** to all followers. Each follower has an **election timeout**, and starts it again at each heartbeat. When it runs out:

1. The follower becomes a candidate. It adds 1 to its term and votes for itself.
2. It saves both facts to disk, then asks all others for a vote.
3. Each server gives **one vote per term**, to the first candidate that asks and qualifies. It saves the vote before it answers.
4. With votes from more than half of **all** servers, the candidate becomes leader and at once sends heartbeats.
5. If it hears from a leader of the same or a higher term, it goes back to being a follower.
6. If neither happens, it times out again and starts a new term.

Why can one term never have two leaders? Each would need a majority. [Two majorities share a server](https://sanoy24.github.io/system-design-academy-site/quorums/index.md), and that server would have voted twice in one term. Step 3 forbids it.

Note "of all servers". With three of five down, the two that remain can vote for each other as long as they like. Two is not a majority of five. If they counted only the servers they can see, the two halves of a split network would each elect a leader.

There can still be **two servers that think they lead**, in *different* terms: a cut-off leader has not heard the news. That is harmless for the log. Once a majority has moved to a higher term, the old leader can no longer get a majority to accept anything.

### Why the timeouts are random

Suppose the leader dies and all four others time out together. Each votes for itself. Nobody gets three votes, the term is lost, and the same can happen again. This is a **split vote**.

Raft's answer is simple. Each server picks a **random** timeout, for example from 150 to 300 ms, and a new one for each election. Usually one wakes first and has its votes before the next wakes up. This program shows how much randomness is enough, when a message takes 10 ms:

```python
import random

def first_round(spread, trials=20_000, delay=10):
    """Share of first elections won by nobody (5 servers, 1 dead)."""
    failed = 0
    for _ in range(trials):
        wake = [150 + random.uniform(0, spread) for _ in range(4)]
        votes = []
        for me in range(4):
            # a request from c reaches the others at wake[c] + delay
            others = [c for c in range(4) if c != me]
            first = min(others, key=lambda c: wake[c])
            if wake[me] <= wake[first] + delay:
                votes.append(me)        # I asked before I heard
            else:
                votes.append(first)     # I vote for the first I hear
        failed += max(votes.count(c) for c in range(4)) < 3
    return failed / trials

random.seed(5)
for spread in (0, 10, 50, 150, 500, 1000):
    share = first_round(spread)
    print(f"random part 0-{spread:<4} ms: {share:6.1%} fail")
```

```text
random part 0-0    ms: 100.0% fail
random part 0-10   ms: 100.0% fail
random part 0-50   ms:  18.5% fail
random part 0-150  ms:   2.3% fail
random part 0-500  ms:   0.2% fail
random part 0-1000 ms:   0.0% fail
```

If the random part is not longer than the message delay, all four ask before they hear of each other. With 150 ms, about one election in forty fails, and a failed one only costs another timeout. So the random part must be large **compared to the network delay**.

The other limit comes from the user: a long timeout means a long wait after every crash. The paper sums it up as *broadcast time ≪ election timeout ≪ time between failures*, where ≪ means "much smaller than".

Too short is dangerous too. A leader that pauses for garbage collection, or waits for a slow disk, misses its heartbeats and is replaced though nothing is broken. Safety is never at risk, only progress.

### Try it: elections

The visualizer below follows these rules. A message takes 0.1 s, a heartbeat goes out every 0.5 s, and a timeout lies between 1.5 and 3 s. Use **Step**, not Play, when you want to follow one exact story.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/consensus-raft/*

Predict first, then try:

1. Press Step three times. How many votes does the first candidate get? Does it wait for all of them before it leads?
2. Crash the leader and keep stepping. What does the next leader's term say? Then restart the old one. What does it believe at first, and what corrects it?
3. Reset. When S1 leads, press Cut on S1 and on S2. Which side elects a new leader? What does S1 do meanwhile? Then Join both.
4. Cut two servers that are *followers*, and wait. What happens to their terms? What happens to the healthy leader when they come back?
5. Set Timeouts to "All the same" and Reset. Will anybody ever win?

<details>
<summary>What you should see</summary>

1. S1 times out first and leads term 1. Three votes of five are enough, and later ones would change nothing. Here all of them arrive at the same moment, so the log says 5 of 5.
2. The new leader has a higher term, normally 2. The old one reads term 1 from its disk, hears the higher number, and follows.
3. The side with three servers. S1 still sends heartbeats in term 1 and calls itself leader, but only S2 listens. After Join, S1 sees the higher term and steps down.
4. They time out again and again, and each time their term rises. They never get more than two votes. When they return, their high term makes the healthy leader step down, and an election follows that nobody needed.
5. No. All ask at the same moment, all vote for themselves, and every term ends without a leader. Real servers are never so exact, but with timeouts too close together you get many such rounds.

</details>

Story 4 is a real weakness of the basic protocol. The repair is a **pre-vote**: before raising its term, a server asks "would you vote for me?". Servers that hear a healthy leader say no, and the term stays as it is. etcd has it [switched on by default](https://etcd.io/docs/v3.7/op-guide/configuration/), for exactly this reason.

## Raft, part two: the log

Now there is a leader. Every log entry holds a command **and the term** in which a leader created it. A position and a term together identify an entry.

### A write, step by step

```mermaid
sequenceDiagram
  participant C as Client
  participant L as Leader
  participant A as Follower A
  participant B as Follower B
  C->>L: set x = 3
  Note over L: save as entry 7, term 2
  L->>A: entry 7, after entry 6 of term 2
  L->>B: the same
  Note over A: saved to disk
  A-->>L: yes
  Note over L: 2 of 3 have it: committed
  L-->>C: done
  Note over B: slow, answers later
  L->>A: next heartbeat: committed up to 7
```

1. The client sends the command to the leader. A follower passes it on, or names the leader.
2. The leader adds it to its own log at the next position.
3. It sends the entry to all followers, along with the position and term of the entry **just before** it.
4. Each follower checks that it has that previous entry. If so, it saves the new one to disk and says yes.
5. When a majority holds the entry, the leader included, it is **committed**. The leader applies it to its data and answers the client.
6. Later messages carry the leader's **commit index**. Followers then apply everything up to it.

"Committed" is the word to remember. A committed entry will be in the log of **every future leader**. An uncommitted one has no such promise: it may survive, or it may vanish.

Also note who waits for whom. The leader waits for the *fastest* followers that complete a majority. One slow server slows nobody down.

### The check that keeps logs equal

Step 4 looks small. It gives a strong property, called **Log Matching**: *if two logs have an entry with the same position and the same term, they are equal in everything up to that point.*

The reason is a chain. One leader creates only one entry for a position in its term, so equal position and term means equal command. And a follower accepted that entry only because the entry before it matched too, and that one because of the one before.

What if the check fails? The follower says no. The leader then tries one entry earlier, and earlier again, until the two logs meet. From there it sends everything, and the follower **deletes whatever conflicts**. The leader never changes its own log.

That is safe only if a deleted entry was never committed. The next section makes sure of that.

## The rules that keep it safe

### Who may win

Imagine three servers. S1 and S2 hold a committed entry, S3 slept through it. S1 crashes. If S3 became leader, it would make S2 delete the entry, and a confirmed payment would be gone.

So a server **refuses its vote if its own log is more up to date** than the candidate's. Compare the last entries: the higher *term* wins, and with equal terms the longer log wins.

Majorities do the rest. A committed entry is on a majority. A winner needs votes from a majority. So at least one voter holds the entry, and it votes only for a log at least as good as its own. This step gives **Leader Completeness**: every leader already has all committed entries, so nothing must be fetched before it starts.

### What a new leader may not count

Here is a trap that a simple "majority means committed" falls into. The paper calls it Figure 8. In each log below, `1a` means command a from term 1:

```text
S1   1a 1b
S2   1a 1b
S3   1a
S4   1a
S5   1a 2c     (down)
```

S1 led term 1 and copied b only to S2. Then S5 led term 2, saved c only on itself, and crashed. What happens next:

1. S1 wins term 3. It copies its old entry b to S3 and S4. Now b is on **four of five** servers. Is it committed?
2. S1 crashes, and S5 comes back. S5's last entry is from term **2**, the others' from term **1**. By the rule above its log is more up to date. It may win term 4.
3. S5 overwrites b with c on every server.

An entry on a majority has disappeared! If S1 had told a client "b is saved" in step 1, that would have been a lie.

The rule is therefore: **a leader counts copies only for entries of its own term.** Older ones become committed along with them. If S1 first gets a new entry d of term 3 onto a majority, S5 can no longer win: its last term, 2, is lower than 3. Then d is safe, and by Log Matching so is b below it.

This leaves a small gap. A new leader with no new writes cannot tell which old entries are committed. So it adds an **empty entry** (a no-op) at the start of its term. You will see it in etcd: each election raises the index by one.

### What must be on disk

A server saves three things **before it answers**: its term, its vote in that term, and its log. Each one matters:

- **A forgotten vote.** S2 votes for S1 in term 5, crashes, restarts, and votes for S3 in term 5. Two leaders in one term.
- **A forgotten entry.** S2 says "saved", so the leader commits with 2 of 3. S2 loses the entry in a power cut. Now S2 and S3 form a majority that knows nothing of a confirmed write.

"On disk" means really there, flushed with [`fsync`](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md), not in a cache. This is why the disk decides how fast such a cluster writes.

The commit index need not be saved. A restarted server learns it again from the leader.

### Try it: the log

Below, elections start only when you press **Time out**. A cell like `2b` is command b from term 2, and `2-` is an empty entry. Solid green means that *this server knows* the entry is committed. After Write the animation runs by itself: press Pause, then Step.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/consensus-raft/*

Predict first, then try:

1. Write on S1. In what order do these happen: the client is told, the followers save the entry, the followers *know* that it is committed?
2. Crash S3 and Write twice. Does it still work? Restart S3. Then crash S2 **and** S3 and Write once more.
3. Reset and Write once. Cut S1 and Write on it twice. Time out S2, and Write on S2. How many entries does each log have? Now Join S1.
4. Choose "Old entry", the picture from above. Time out S1 and wait until b is on four servers. Is it green? Now crash S1, restart S5, and time out S5, twice if needed. Which command is in position 2 at the end?
5. The same with "New leader adds: A no-op". What changes?

<details>
<summary>What you should see</summary>

1. The followers save it, the client is told, and only the next heartbeat tells the followers.
2. Two of three are enough. S3 then gets both missing entries at once. With S1 alone, the last write stays uncommitted until one server returns.
3. S1 has three entries, two of them uncommitted. S2 and S3 have two. After Join, S1 steps down, throws its two away and takes over S2's. The clients who sent them never got a "done".
4. It stays uncommitted on four of five. S5's first attempt is refused, because the others already voted in that term. The second one wins, and c replaces b. No client was ever told that b was saved.
5. The empty entry of term 3 is committed at once, and b with it. S5 can no longer win.

</details>

## Reads, retries and other surprises

### The leader's answer can be old

Reading from the leader looks safe. It is not enough. A cut-off leader does not know that it has been replaced. It would happily answer with old data, while the new leader has already accepted newer writes. That breaks [linearizability](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md).

There are three ways to repair it:

- **Put the read into the log** like a write. Correct, and as slow as a write.
- **Ask first (ReadIndex).** The leader notes its commit index, and has a majority confirm with one round of heartbeats that it still leads. When its data has reached that index, it answers. That is one network trip and no disk write. A new leader must first have committed an entry of its own term.
- **Use a lease.** After a majority has answered a heartbeat, the leader assumes that nobody replaces it for a short time, and answers alone. This is the fastest, but it now depends on **clocks running at about the same speed**. A paused leader or a bad clock breaks it.

etcd's reads are [linearizable by default](https://etcd.io/docs/v3.7/learning/api_guarantees/). You can ask for a *serializable* read instead: any member answers from its own copy, quickly and perhaps out of date.

### "Failed" does not mean "did not happen"

The leader saves your write, sends it out, and crashes before it answers. You get a timeout. Was it committed? You cannot know, and neither could Raft tell you: the next leader may or may not have the entry.

If you send it again, it may run **twice**. The paper's solution is that each client numbers its commands, and the state machine remembers the last number it did for each client. More on this in [delivery and idempotency](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md).

### Raft protects its own log, nothing else

An old leader cannot commit. It can still send an email, or write to a file server that knows nothing of terms. To protect such things, they must check a number themselves. This is the subject of the [next chapter](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md).

Two things are left out here. The log cannot grow for ever, and servers must be added and replaced safely. Both come in [Raft and Paxos](https://sanoy24.github.io/system-design-academy-site/raft-paxos/index.md).

## Build it: the rules in Python

This program has the voting rule, the append rule and the commit rule, with direct calls instead of a network. There are no timers: the script decides who times out. Save it as `miniraft.py`:

```python
class Server:
    def __init__(self, name):
        self.name = name
        self.term, self.voted = 0, None    # must be on disk
        self.log = []                      # on disk: (term, command)
        self.commit = 0                    # may be forgotten
        self.leading = False

    def see(self, term):
        if term > self.term:
            self.term, self.voted = term, None
            self.leading = False

    def last(self):
        return (self.log[-1][0] if self.log else 0, len(self.log))

    def on_vote(self, term, candidate, last):
        self.see(term)
        yes = (term == self.term
               and self.voted in (None, candidate)
               and last >= self.last())
        if yes:
            self.voted = candidate
        return self.term, yes

    def on_append(self, term, before, entries, commit):
        self.see(term)
        old_term, at = before        # the entry just before the new
        if term < self.term or at > len(self.log):
            return self.term, False
        if at and self.log[at - 1][0] != old_term:
            return self.term, False
        for i, entry in enumerate(entries, at):
            if i < len(self.log) and self.log[i][0] != entry[0]:
                del self.log[i:]     # conflict: the leader is right
            if i == len(self.log):
                self.log.append(entry)
        known = min(commit, at + len(entries))
        self.commit = max(self.commit, known)
        return self.term, True

def elect(me, others, size=3):
    me.term, me.voted = me.term + 1, me.name
    term, last, votes = me.term, me.last(), 1
    for peer in others:
        their_term, yes = peer.on_vote(term, me.name, last)
        me.see(their_term)
        votes += yes
    me.leading = me.term == term and votes > size / 2
    print(f"{me.name} asks in term {term}: {votes} of {size} votes")

def replicate(me, others, size=3):
    term, stored = me.term, [len(me.log)]
    for peer in others:
        at = len(me.log)
        while me.leading:
            before = (me.log[at - 1][0] if at else 0, at)
            their_term, yes = peer.on_append(
                term, before, me.log[at:], me.commit)
            me.see(their_term)
            if yes:
                stored.append(len(me.log))
                break
            at -= 1                  # step back and try again
    if not me.leading:
        print(f"{me.name} finds a higher term and steps down")
        return
    for n in range(len(me.log), me.commit, -1):
        copies = sum(end >= n for end in stored)
        if copies > size / 2 and me.log[n - 1][0] == term:
            me.commit = n
            break

def write(me, command, others):
    if not me.leading:
        print(f"{me.name} refuses {command}: it does not lead")
        return
    me.log.append((me.term, command))
    replicate(me, others)
    done = me.commit == len(me.log)
    print(f"{me.name} writes {command}:",
          "committed" if done else "NOT committed")

def show(*servers):
    for s in servers:
        log = " ".join(f"{t}:{c}" for t, c in s.log)
        print(f"   {s.name} term {s.term} commit {s.commit} [{log}]")

s1, s2, s3 = Server("S1"), Server("S2"), Server("S3")
elect(s1, [s2, s3])
write(s1, "x=1", [s2, s3])
print("-- S1 is cut off --")
write(s1, "x=2", [])
elect(s2, [s3])
write(s2, "x=3", [s3])
show(s1, s2, s3)
print("-- S1 is back --")
replicate(s1, [s2, s3])
replicate(s2, [s1, s3])
show(s1, s2, s3)
```

```text
S1 asks in term 1: 3 of 3 votes
S1 writes x=1: committed
-- S1 is cut off --
S1 writes x=2: NOT committed
S2 asks in term 2: 2 of 3 votes
S2 writes x=3: committed
   S1 term 1 commit 1 [1:x=1 1:x=2]
   S2 term 2 commit 2 [1:x=1 2:x=3]
   S3 term 2 commit 0 [1:x=1 2:x=3]
-- S1 is back --
S1 finds a higher term and steps down
   S1 term 2 commit 2 [1:x=1 2:x=3]
   S2 term 2 commit 2 [1:x=1 2:x=3]
   S3 term 2 commit 2 [1:x=1 2:x=3]
```

Find these places in the code:

- `last()` returns (term, length). Python compares pairs from the left, so `last >= self.last()` is exactly the "up to date" rule.
- In `on_append`, the two refusals are the consistency check. In `replicate`, `at -= 1` is the leader stepping back.
- The final `if` in `replicate` contains both halves of the commit rule: more than half, **and** an entry of this term.

And in the output:

- While cut off, S1 still believes that it leads, and still takes `x=2`. It never says "committed".
- S3 has `x=3` but its commit is 0. It has not yet been told. The next message brings it to 2.
- When S1 returns, `x=2` is replaced. Nobody had been told that it was saved.

A real implementation also needs timers, a network, a disk and very many tests. For production, use an existing one.

## Watch a real cluster

etcd is a key-value store built on Raft. Start three members. Save this as `compose.yaml` in an empty folder:

```yaml
name: raftdemo
x-common: &common
  ETCD_INITIAL_CLUSTER: "raft1=http://raft1:2380,\
    raft2=http://raft2:2380,raft3=http://raft3:2380"
  ETCD_LISTEN_PEER_URLS: http://0.0.0.0:2380
  ETCD_LISTEN_CLIENT_URLS: http://0.0.0.0:2379
services:
  raft1:
    image: quay.io/coreos/etcd:v3.7.5
    environment:
      <<: *common
      ETCD_NAME: raft1
      ETCD_INITIAL_ADVERTISE_PEER_URLS: http://raft1:2380
      ETCD_ADVERTISE_CLIENT_URLS: http://raft1:2379
  raft2:
    image: quay.io/coreos/etcd:v3.7.5
    environment:
      <<: *common
      ETCD_NAME: raft2
      ETCD_INITIAL_ADVERTISE_PEER_URLS: http://raft2:2380
      ETCD_ADVERTISE_CLIENT_URLS: http://raft2:2379
  raft3:
    image: quay.io/coreos/etcd:v3.7.5
    environment:
      <<: *common
      ETCD_NAME: raft3
      ETCD_INITIAL_ADVERTISE_PEER_URLS: http://raft3:2380
      ETCD_ADVERTISE_CLIENT_URLS: http://raft3:2379
```

And this as `status.py`, which asks each member what it believes:

```python
import json
import subprocess

def status(name):
    done = subprocess.run(
        ["docker", "compose", "exec", "-T", name, "etcdctl",
         "endpoint", "status", "-w", "json"],
        capture_output=True, text=True)
    if done.returncode:
        return "no answer"
    s = json.loads(done.stdout)[0]["Status"]
    me, leader = s["header"]["member_id"], s.get("leader", 0)
    role = "leader" if me == leader else "follower"
    if not leader:
        role = "no leader"
    return (f"{role:<10} term {s['raftTerm']}  "
            f"index {s['raftIndex']}")

for name in ("raft1", "raft2", "raft3"):
    print(name, status(name))
```

```bash
docker compose up -d
python status.py
docker compose exec raft1 etcdctl put city Oslo
python status.py
```

One run gave this. The leader, and later the numbers, vary from run to run:

```text
raft1 follower   term 2  index 8
raft2 leader     term 2  index 8
raft3 follower   term 2  index 8
OK
raft1 follower   term 2  index 9
raft2 leader     term 2  index 9
raft3 follower   term 2  index 9
```

The write is entry 9, on all three. (The first eight are etcd's own.)

### Kill the leader

Use the name of *your* leader. Take `kill`, not `stop`: a member that is stopped politely hands over its leadership first.

```bash
docker compose kill raft2
python status.py
docker compose exec raft1 etcdctl put city Bergen
```

```text
raft1 leader     term 3  index 10
raft2 no answer
raft3 follower   term 3  index 10
OK
```

A new term, a new leader, and **one new entry** that no client wrote: the empty entry of the new leader.

How long were writes impossible? In fifteen trials, a script killed the leader and then kept retrying a write. It waited between **0.7 and 1.2 seconds**. This fits the settings. etcd sends a heartbeat every 100 ms and has an [election timeout of 1,000 ms](https://etcd.io/docs/v3.7/tuning/), to which each member [adds a random part](https://github.com/etcd-io/raft/blob/main/raft.go) of up to the same again. (The script's clock started when the `kill` command returned, a little after the server died. So a value can be under one second.)

### Lose the majority

Now kill the new leader as well. In this run that was raft1, and raft2 was already down:

```bash
docker compose kill raft1
python status.py
docker compose exec raft3 etcdctl put city Tromso
docker compose exec raft3 etcdctl get city
docker compose exec raft3 etcdctl get city --consistency=s
```

Without its log lines, the output was:

```text
raft1 no answer
raft2 no answer
raft3 no leader  term 3  index 11
Error: context deadline exceeded
Error: context deadline exceeded
city
Bergen
```

- The write fails, as it must. One of three cannot commit.
- The **normal read fails too**. raft3 holds the right value, but it cannot know that it is still the right one.
- `--consistency=s` asks for the local copy, and gets it. Here it happens to be current. Nothing promises that.
- The term stays at 3, however long you wait. That is the pre-vote: without a majority that would say yes, it does not start a new term.

Start one member again, `docker compose start raft2`. Within seconds there is a leader in term 4, and `get city` answers Bergen.

There is one more experiment. Kill both followers, and *immediately* write `Tromso` on the leader, before it notices. The client gets an error. Then start one follower and read. Four tries gave Tromso, Bergen, Tromso, Bergen. **The write that "failed" had happened in half of them.** An error after a timeout means "unknown".

Clean up with `docker compose down -v`.

## Worked example: how many, and where?

A shop wants to keep its cluster decisions (who is primary, which settings hold) in a Raft group. How many servers?

**Failures.** A majority of n is n/2 rounded down, plus 1. The last column assumes that each server is up 99% of the time, and that they fail **independently**:

| Servers | Majority | May fail | Majority is up |
|---|---|---|---|
| 1 | 1 | 0 | 99% |
| 2 | 2 | 0 | 98.01% |
| 3 | 2 | 1 | 99.9702% |
| 4 | 3 | 1 | 99.9408% |
| 5 | 3 | 2 | 99.9990% |

To survive f failures you need **2f + 1** servers. Two servers are worse than one, and four are a little worse than three: they tolerate the same single failure and have one more machine that can fail. An even number adds nothing to safety or tolerance.

**Places.** Independent is the big word. Three servers in one rack fail together. In three zones, one each, the loss of a zone costs one server. Five servers as 2 + 2 + 1 survive any one zone, or any two servers. But not both: with one server down for maintenance, the loss of another zone with two servers leaves two of five.

With **two** sites, one of them always holds a majority alone (or neither does). Lose that site, and the rest must stop. Six servers as 3 + 3 are the worst choice: the majority is four, so losing *either* site stops everything. A small third site with one vote repairs this.

**Write time.** Say that saving to disk takes 2 ms, and that the four followers are 1, 2, 70 and 80 ms away (round trip). They answer after 3, 4, 72 and 82 ms. The leader saves in parallel and is ready after 2 ms. It needs two more:

- Normally the second answer decides: **4 ms**. The far servers cost nothing.
- If one near server fails, the far one at 72 ms completes the majority: **72 ms**. Nothing is "down", and yet every write is 18 times slower.

**Throughput.** One write at a time gives 1000 / 4 = 250 per second. Leaders therefore put many commands into one message and one disk write. With 50 together it is 12,500 per second at the same delay.

**Failover.** Say the leader dies once a month, and each time writes stop for 1.2 s, as measured above. That is about 14 s per year. Clients must retry through it. If the election timeout were 10 s to avoid false alarms, a stop could take up to about 20 s, and more after a split vote.

The shop takes **three servers in three zones**. If it wants to do maintenance without fear of one more failure, it takes five.

## Trade-offs

| Choice | You gain | You pay |
|---|---|---|
| Consensus, not primary and copy with manual failover | Safe automatic failover, no split brain in the log | At least three servers; it stops without a majority |
| Five servers instead of three | Two failures tolerated | More messages; the majority waits for one more |
| Short election timeout | Short stops after a crash | False elections on a slow disk or network |
| Members far apart | Survives the loss of a region | Each write waits for a distant one |
| Lease reads instead of ReadIndex | No network trip | Correct only if clocks behave |

More servers do **not** make a Raft group write faster. All writes pass through one leader, and each member stores everything. To scale, split the data and give each part its own group, as in [sharding](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md).

Often you do not need it at all. If a person can do the failover, and an hour of standstill is acceptable, one primary with a copy is simpler. If changes can be merged later, use [quorums](https://sanoy24.github.io/system-design-academy-site/quorums/index.md) or a [conflict-free design](https://sanoy24.github.io/system-design-academy-site/conflicts-crdts/index.md). And if you need a decision service, run an existing one.

## In real systems

**Kubernetes** keeps the state of the whole cluster in etcd. Its documentation asks for [an odd number of members](https://kubernetes.io/docs/tasks/administer-cluster/configure-upgrade-etcd/), and describes a lost majority plainly: running pods might go on, but no new ones can be scheduled. This is a good pattern. Make the decision service a dependency of *changes*, not of every user request.

**etcd** recommends [at most seven members](https://etcd.io/docs/v3.7/faq/) and calls five enough in most cases. The same page names a slow disk as a cause of lost leaders: if the leader waits too long for its own `fsync`, heartbeats go out late. Its [tuning guide](https://etcd.io/docs/v3.7/tuning/) asks for an election timeout of at least ten times the round trip.

**An etcd leader watches itself.** If it hears from no majority, [it steps down](https://etcd.io/docs/v3.7/op-guide/failures/) without waiting for a higher term. This shortens the time in which a cut-off leader still looks like one. It does not remove it.

**Kafka** used to keep its metadata in ZooKeeper. Now a group of its own servers, the [KRaft controllers](https://kafka.apache.org/44/operations/kraft/), does this with a protocol based on Raft. The manual gives the arithmetic you know: 2N + 1 controllers for N failures. It also warns about storage. If a majority could start with *empty* logs, it might elect a leader that lacks committed data. That is the "forgotten entry" from above.

**Cloudflare, 2020.** You met this [partly failed switch](https://blog.cloudflare.com/a-byzantine-failure-in-the-real-world/) in [distributed challenges](https://sanoy24.github.io/system-design-academy-site/distributed-challenges/index.md). One etcd member could not reach the leader, but could reach the third member. It kept starting elections, and no writes were possible until the switch recovered. All three machines were *up*. So "a majority is alive" is not enough for progress: a leader must also be able to reach its majority.

## Common mistakes

**Two servers, or four, "to be safer".** With two, any failure stops everything. Four tolerate one failure, just like three.

**Three servers on one machine, disk or rack.** The arithmetic counts independent failures.

**Treating a timeout as "not saved".** Read the state again, or make the command safe to repeat.

**Reading from any member and expecting the newest value.** Check what your client does by default. For decisions, use the linearizable read.

**Turning off `fsync` for speed.** A server that says "saved" and then forgets breaks the assumption under every proof in this chapter.

**Bringing back a member with an empty disk under its old name.** To the others it is still the server that promised to remember. Remove it from the group and add it as new.

## Exercises

### 1. Who can win?

Five servers. The last entries, as (term, position), are: S1 (3, 7), S2 (3, 6), S3 (2, 9), S4 (3, 7), S5 (2, 5). The leader has just stepped down, and all five can talk. Who can win an election?

<details>
<summary>Solution</summary>

Compare the term first, then the position.

- **S1**: at least as good as everyone, so up to five votes. It can win. The same holds for **S4**.
- **S2** (3, 6): better than S3 and S5, worse than S1 and S4. With its own vote it has three of five. **It can win.** Entry 7 of term 3 is then lost, unless it was committed. It was not: only S1 and S4 have it.
- **S3** (2, 9): the longest log, but an old term. It gets its own vote and S5's: two. It cannot win.
- **S5**: its own vote only.

</details>

### 2. What survives?

The leader of a five-server group is in term 4. Entry 19, of term 4, is on the leader and on two followers. Entry 20, also of term 4, is on the leader and on one of those two. Now the leader crashes for good. What can happen to 19 and to 20?

<details>
<summary>Solution</summary>

**Entry 19** is on a majority and was created in the leader's own term. It is committed, and every future leader has it. This holds even if the leader crashed before it told anyone.

**Entry 20** is on two of five. It is not committed. If the follower that has it wins the election, the entry survives and is committed later. If the other server that has entry 19 wins (it can, with the votes of the two servers that are behind), entry 20 is overwritten. The client got no answer and must treat it as unknown.

</details>

### 3. Break a rule

Add these lines to the end of `miniraft.py`. S3 misses a committed write and then wants to lead:

```python
write(s2, "x=4", [s1])
elect(s3, [s1, s2])
write(s3, "x=5", [s1, s2])
show(s1, s2, s3)
```

```bash
python miniraft.py
```

Then delete the line `and last >= self.last())`, close the bracket on the line above, and run it again. What was lost?

<details>
<summary>Solution</summary>

With the rule, the last lines are:

```text
S2 writes x=4: committed
S3 asks in term 3: 1 of 3 votes
S3 refuses x=5: it does not lead
   S1 term 3 commit 2 [1:x=1 2:x=3 2:x=4]
   S2 term 3 commit 3 [1:x=1 2:x=3 2:x=4]
   S3 term 3 commit 2 [1:x=1 2:x=3]
```

Without it:

```text
S2 writes x=4: committed
S3 asks in term 3: 3 of 3 votes
S3 writes x=5: committed
   S1 term 3 commit 2 [1:x=1 2:x=3 3:x=5]
   S2 term 3 commit 3 [1:x=1 2:x=3 3:x=5]
   S3 term 3 commit 3 [1:x=1 2:x=3 3:x=5]
```

S2 had reported `x=4` as committed. Now it is gone from all three servers, replaced by `x=5`. No server crashed. S3 had missed one message, and one missing comparison did the rest.

</details>

## Check your understanding

```quiz
? What does the FLP result prove?
- Consensus cannot be used in real networks where messages get lost :: It is used every day. The result is about a guarantee in a model without any timing.
- Any consensus protocol may sometimes decide two different values :: Agreement can always be kept. Finishing cannot be guaranteed.
+ No deterministic protocol can guarantee to finish in an asynchronous system if one process may crash :: Right. Raft keeps safety always, and makes progress when timing is good.
- At least three processes are needed to tolerate one crash :: That comes from counting majorities, not from FLP.
! Which of the three properties of consensus is affected?
@ FLP

? Two servers of a five-server group both believe they are the leader. What is the case?
+ They are in different terms :: Yes. One has not heard the news, and it cannot commit anything: it cannot get a majority that has moved to a higher term.
- The election has failed, and the two logs will now differ for ever :: The old leader's uncommitted entries are replaced when it returns.
- They won the same term with two votes each :: Two of five is not a majority, and one term has at most one leader.
- One of the servers must be lying :: An honest server that is cut off looks just like this.
! Can one term have two winners?
@ terms

? A follower votes for S1 in term 8, crashes, and restarts without its saved vote. What can go wrong?
- Nothing, because the term protects it :: The term is the same one. The vote inside it is what matters.
- It can never vote again :: It votes too often, not too seldom.
- S1 loses its leadership at once :: S1 keeps the votes that it has counted.
+ Term 8 can get a second leader :: Right. It may vote for S3 as well. So the vote must be on disk before the answer goes out.
@ persistence

? A client's write times out just as the leader crashes. What does the client know?
- The write was not saved, since no answer came :: The leader may have committed it just before the crash.
+ Nothing certain about the write :: Yes. It may be committed, may still become so, or may be lost. The client must read again, or repeat a command that is safe to repeat.
- The write is saved, because the leader accepted it first :: An entry on the leader alone can be replaced.
- The new leader will report the result to the client :: Raft has no such message. The client must ask.
! Where may the entry be at that moment?
@ unknown outcome

? A new leader in term 6 has copied an entry of term 4 to four of five servers. It reports the entry as committed at once. What is wrong?
% Debugging
- It should have waited for all five servers :: A majority is enough, for the right entries.
- Entries of older terms must be deleted by a new leader :: A leader never deletes from its own log.
+ A server with a last entry of term 5 could still win and replace it :: Right. It must first commit an entry of its own term, which carries the older one with it.
- The entry must be given the new term 6 first :: Raft keeps the original term. A new entry on top solves it.
! Think of the picture with S5 and command c.
@ commit rule

? Why is reading from the leader's own memory not automatically linearizable?
- The leader applies entries later than its followers :: It learns of a commit first.
- The leader's memory may be damaged after a crash :: It rebuilds its data from the log.
- Reads must always be written to the log :: That is one solution, not the reason.
+ It may have been replaced without knowing it :: Yes. It must confirm its role with a majority, or rely on a lease.
! What does a cut-off leader know?
@ leader reads

? A group has five members. Two are near the leader (2 ms), two are far away (90 ms). One near member fails. What do clients notice?
% Architecture analysis
- Nothing, because a majority is still up :: It still works, but look at which servers now form the majority.
+ Writes become much slower :: Right. The majority of three now includes a far member.
- Writes stop until the member returns :: Four of five are up. That is a majority.
- An election starts and moves the leader far away :: The leader is healthy and still hears from a majority.
! Whose answer completes three of five?
@ commit latency

? You need automatic failover for a database, and have exactly two sites. A colleague suggests: "each site promotes itself if it cannot reach the other". Explain what goes wrong and what you would build.
% Design challenge
= When only the link breaks, both sites are alive and both promote themselves. Two primaries accept writes and the histories split. Neither can tell a dead site from a broken link. Put a voter in a third place, so that the group is for example 1 + 1 + 1 or 2 + 2 + 1, and let only the side with a majority choose the primary, with a rising term that makes the old one's writes refused. If there is no third place, keep the failover manual and make sure the old primary is off first.
@ two sites
```

## Summary

- **Consensus**: nodes decide on one value. **Agreement** and **validity** must always hold. **Termination** cannot be guaranteed without timing assumptions (**FLP**).
- Agreeing on **one log** is enough for everything else. Servers that apply the same deterministic commands in the same order hold the same data.
- A **term** has at most one leader, because each server votes once per term and a leader needs more than half of all servers. **Random timeouts** make split votes rare.
- An entry is **committed** when a majority holds it and it belongs to the leader's own term. It then survives. Before that, anything can happen to it.
- Voters refuse a candidate with an older log. Term, vote and log are on disk before a server answers.
- Leader reads need **ReadIndex** or a **lease**. A timeout leaves the result unknown.
- **2f + 1** servers in independent places survive f failures. Without a majority the group stops, and stays correct.

You now have a small group of machines that never contradicts itself. Few teams build one. Many *use* one, through a service such as etcd or ZooKeeper, to decide who holds a lock or who runs a job. That sounds easy: take the lock, do the work, release it. But what if the holder of the lock freezes for a minute and then goes on? That is the subject of [coordination and locks](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md).

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can name the three properties of consensus and say which one FLP is about
I can explain why agreeing on one log is enough
I can run a Raft election by hand, with a split vote and a returning old leader
I can explain why one term never has two leaders
I can say when an entry is committed, and what may happen to it before
I can explain why a new leader does not count copies of old entries
I can say what must be on disk before a server answers, and what breaks otherwise
I can explain why leader reads need an extra step
I can choose the number and the places of the servers, and estimate write time and failover time
I ran the programs, and the etcd cluster with one and with two members down
```
