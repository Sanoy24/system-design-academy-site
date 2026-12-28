# Raft in Depth and Paxos

> Raft in depth: snapshots, log retention, the bug in single-server membership changes, replacing etcd servers in the right order, then Paxos.

Source: https://sanoy24.github.io/system-design-academy-site/raft-paxos/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> A change to the group is safe if every majority before it shares a server with every majority after it.

Three servers run a Raft group and have done so for a year without trouble. It decides which machine is in charge of what, so everything else depends on it. The group handles 2,000 small writes a second, each about 500 bytes. That is 1 MB a second, and nobody noticed.

Then one server's disk dies, and two problems that were always there become visible.

The first is the log. Raft appends and never removes. At 1 MB a second the log grows by **86.4 GB a day**. A new, empty server would have to receive and replay a year of it.

The second is the new server itself. Somebody has to tell the group "S4 is one of us now, and S3 is not". That sounds like a line in a configuration file. But a majority is counted *of a list of servers*, and the servers cannot all change their list at the same moment. For a short time some count with the old list and some with the new one. Can two different majorities then decide two different things?

They can. In 2015 it turned out that even a published, reviewed method for this had a hole.

## What you will learn

By the end of this chapter you should be able to:

- Explain how a snapshot replaces part of a log, and what must be saved with it
- Decide how much log to keep for slow followers, with numbers
- Show why changing several servers at once can split a group, and use single-server changes and joint consensus to avoid it
- Describe the bug in single-server changes and the one-line rule that fixes it
- Replace a healthy server and a dead one in the right order, on a real etcd cluster
- Run Paxos by hand, including two proposers that get in each other's way, and explain why it is safe
- Compare Multi-Paxos with Raft

This chapter builds directly on [consensus and Raft](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md): terms, votes, the commit rule and the empty entry of a new leader. You also need majorities from [quorums](https://sanoy24.github.io/system-design-academy-site/quorums/index.md).

## A club with a minute book

A club writes every decision into a minute book, and each member keeps a copy. A decision counts when more than half of the members have written it down.

After thirty years the book fills a room. So the secretary writes one page: "The state of the club on 1 March: 212 euros, the room is booked on Tuesdays, Ana holds the key." Older pages can now be thrown away. A new member gets this one page and the minutes since 1 March, not thirty years of paper. That page is a **snapshot**.

Now the club wants two more members. "More than half" depends on who is a member. If some believe that there are three members and others believe that there are five, then two of three can decide one thing in one room, and three of five another thing in the next room. So the club must write the change of membership **into the same minute book**, and it must make sure that no two groups can each think they are the majority.

The comparison is weak in one way. People in a club notice when somebody has another list. Servers do not. Nothing in a message says "I am counting with an old list" unless the protocol makes it impossible to matter.

## The log must stop growing

### A snapshot replaces the past

The log exists so that all servers reach the same state. Once an entry is applied, its effect is *in* the state. Keys that were overwritten a thousand times need only their last value.

**Log compaction** means removing the part of the log whose effect is saved elsewhere. The usual method is a snapshot: write the whole state to disk, note up to which entry it goes, and delete the log up to there.

```mermaid
flowchart TB
  A["Before<br/>log: entries 1 to 100<br/>applied: 97"] --> B["1. Write the state after entry 97 to a file<br/>with: index 97, its term, the server list"]
  B --> C["2. Flush the file to disk"]
  C --> D["3. Delete log entries up to 97<br/>log: entries 98 to 100"]
```

1. Each server does this **on its own**, when it wants, and only for entries that are *committed and applied*. No agreement is needed: the decisions are already made, and the snapshot only stores them in another form.
2. The snapshot must be safely on disk before the log is cut. A crash between steps 2 and 3 is harmless: old entries are still there and will be deleted later. A crash with the order reversed loses both.
3. After a restart the server loads the snapshot, then applies the entries that follow it.

What belongs in the file, besides the data?

- **The index and term of the last entry it covers.** Raft's consistency check asks a follower "do you have entry 97 of term 4?" before it adds entry 98. Entry 97 no longer exists as an entry, so its number and term are kept to answer the question.
- **The latest list of servers** as of that entry. The change that set the list may have been in the deleted part.
- **The table of client request numbers.** Raft avoids running a retried command twice by [remembering the last number of each client](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md#failed-does-not-mean-did-not-happen). That table is part of the state. Leave it out, and a retry after a restart is executed again. You will see this happen below.

### A follower that is too far behind

The leader normally sends a follower the next entry it is missing. Suppose S3 was away and needs entry 41, and the leader has deleted everything up to 87. There is no entry 41 to send.

Then the leader sends its snapshot. Raft calls this message **InstallSnapshot**. The [paper](https://raft.github.io/raft.pdf) cuts it into pieces, so that each piece also tells the follower that the leader is alive. The follower replaces its state, throws away its old log, and continues with the entries after the snapshot.

There is one careful detail. If the snapshot arrives late, or twice, the follower may already have *more* than it contains. Then it removes only the entries that the snapshot covers and **keeps the rest**. Those later entries may already have been counted towards a majority. Deleting them would break the promise "I saved it".

### How much log to keep, and when to cut

A server may delete everything up to its snapshot. It should not. A follower that was away for three seconds would then need the whole state, perhaps gigabytes, for a few hundred missing entries. So real systems keep a tail of old entries for slow followers.

How long must the tail be? Think of the time it takes to send a snapshot. While it travels, new entries arrive. If the leader deletes them before the snapshot is installed, the follower is behind again, needs a *new* snapshot, and so on without end. So:

**tail (in entries) > writes per second × seconds to send and load a snapshot**

A 6 GB state over a link that can spare 100 MB/s takes 60 seconds. At 2,000 writes a second, 120,000 entries arrive in that time. A tail of 5,000 entries is 2.5 seconds of writes: enough for a restart that is very quick, far too little for this snapshot. The 120,000 entries are 60 MB, a small price. (The other repair is to stop deleting while a snapshot is on its way. etcd does that, as you will see.)

And when should a server take a snapshot? Too often wastes disk writes. Too rarely wastes space and makes a restart slow, because all entries after the snapshot are applied again. A fixed number of entries is simple. The [Raft dissertation](https://web.stanford.edu/~ouster/cgi-bin/papers/OngaroPhD.pdf) suggests something that adapts: take one when the log has grown to some multiple of the *previous snapshot's* size. With a factor of 4, one byte in five that goes to disk is snapshot, so about 20% of the disk's writing.

Writing a large state takes time, and the group must not stop meanwhile. So the copy has to show one fixed moment while new writes go on, for example with a storage engine that keeps [several versions](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md). If the state is already in an on-disk database, the "snapshot" can be that database itself: flush it and remember the last applied index.

## Changing the servers

### Why one step is too big

Three servers should become five. The obvious way is to send everybody the new list. They receive it at different times:

```text
S1   list of 3: S1 S2 S3
S2   list of 3: S1 S2 S3
S3   list of 5: S1 S2 S3 S4 S5
S4   list of 5
S5   list of 5
```

S1 and S2 are two of three: a majority. S3, S4 and S5 are three of five: also a majority. They have **no server in common**. Two leaders can be elected in the same term, and both can commit. This is [split brain](https://sanoy24.github.io/system-design-academy-site/replication/index.md), in a protocol whose whole purpose was to prevent it.

All safety in Raft rests on one fact: two majorities share a server, and that server remembers. So a change of the list is safe if **every majority before it overlaps with every majority after it**.

### One server at a time

If only one server is added or removed, the overlap is automatic. A majority of 3 is 2. A majority of 4 is 3. Together that is 5 places among only 4 servers, so at least one server is in both. The same counting works for any size.

This gives the **single-server change**:

1. The leader appends a special entry with the new list. A list of servers in the log is called a **configuration**.
2. In the dissertation, each server uses the newest configuration in its log **from the moment it is appended**, committed or not. (etcd's library [uses it when the entry is applied](https://github.com/etcd-io/raft/blob/main/README.md) instead. Its authors argue that this is equally safe, because the two lists overlap.)
3. The entry is committed when a majority of the new list has it.
4. Only then may the next change begin.

To go from three to five, do this twice.

### The hole in it

The dissertation described this method, and it was widely implemented. In 2015, students at Carnegie Mellon who were writing a formal proof found a counterexample, and Raft's author [published the bug and a fix](https://groups.google.com/g/raft-dev/c/t4xj6dJTP6E). It needs two leaders in different terms, each with a different single change:

1. Four servers, S1 to S4. S1 leads term 1. It adds S5: it appends the list {1, 2, 3, 4, 5} to its own log and to S5's, and is then cut off. This change is **not committed**.
2. S2 wins term 2 with S2, S3 and S4. It has never seen S1's entry. It removes S1: it appends the list {2, 3, 4} and copies it to S3. Two of three have it: **committed**.
3. S1 comes back and starts an election for term 3. It counts with *its* list of five. S4 has neither change, so S1's log is newer than S4's, and S4 votes for it. S5 votes too. S1, S4 and S5 are three of five: S1 is leader.
4. S1 does not have the committed entry. It overwrites it on S2 and S3.

A committed entry is gone. Each step changed only one server. But {1, 2, 3, 4, 5} and {2, 3, 4} differ from *each other* by two, and {S1, S4, S5} does not meet {S2, S3}.

The fix is one rule: **a leader may not append a configuration entry until it has committed an entry of its own term.** In practice it waits for its [empty entry](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md#what-a-new-leader-may-not-count) to commit.

Why does that help? In step 2, S2 must first put its empty entry of term 2 on a majority of the old list, for example S2, S3 and S4. Now all three have a last entry of term 2. S1's last entry is from term 1, so none of them votes for it. S1's half-finished change can never be used to win anything. Only then does S2 start its own.

The lesson goes further than Raft. The method looked obvious, the reasoning ("they differ by one, so they overlap") was true, and still something was missing: it compared a configuration with the one before it, not with one that a *lost leader* had started. If you need membership changes, use a library that has been tested for years. Do not write your own.

### Joint consensus: any change in one go

The original Raft paper has another method, which this bug does not touch. **Joint consensus** goes through a middle stage in which both lists count at the same time.

```mermaid
flowchart LR
  O["Old list<br/>S1 S2 S3"] --> J["Joint<br/>majority of the old<br/>AND of the new"]
  J --> N["New list<br/>S1 S4 S5"]
```

1. The leader appends an entry "old and new together". From then on, an election or a commit needs a majority of the old list **and** a majority of the new list.
2. When this entry is committed, neither list can decide alone any more. The leader appends the entry "new".
3. When that is committed under the new list, the change is finished, and servers that are only in the old list can be switched off.

At no moment can old and new decide independently: every group in the joint stage contains a majority of each. Clients are served all the time.

The gain is not elegance but **placement**. Say three copies live in three regions, X, Y and Z, and the copy in X must move to another machine in X. With single steps, you add the new one first and for a moment have four copies, two of them in X. A majority of four is three. If region X fails right then, two are left, and the group stops. In the joint stage, losing X still leaves Y and Z, which are a majority of the old list *and* of the new one. This is [why CockroachDB added it](https://www.cockroachlabs.com/blog/joint-consensus-raft/) in version 19.2.

### Learners: catch up first, vote later

Overlap makes a change safe. It does not make it comfortable. A new server is empty. If it gets a vote at once, it counts in the majority before it can help to form one.

Take three servers and add a fourth. The majority rises from 2 to 3. The new server spends a minute loading a snapshot, and during that minute any other failure leaves 2 working voters of 4: no commits.

A **learner** (the Raft paper says *non-voting member*) receives the log and the snapshot, but has no vote and counts in no majority. When it has caught up, it is **promoted** to a voter. How does the leader know that it has caught up, while new entries keep coming? The dissertation works in rounds. In each round, send everything that existed at the start of the round. If the server is 120,000 entries behind, applies 10,000 a second, and 2,000 new ones arrive each second:

| Round | Entries to send | Time | New ones meanwhile |
|---|---|---|---|
| 1 | 120,000 | 12 s | 24,000 |
| 2 | 24,000 | 2.4 s | 4,800 |
| 3 | 4,800 | 0.48 s | 960 |

Each round is shorter. When a round lasts less than an election timeout, the rest is small enough, and the server gets its vote. If the rounds do *not* get shorter, the server cannot keep up, and it must not become a voter at all.

### Two awkward cases

**Removing the leader.** The leader may be the server that has to go. The simple way is to hand over first. In a **leadership transfer** the leader brings one follower fully up to date and tells it to start an election at once. The new leader then removes the old one. Without a transfer, the leader manages its own removal: it replicates the new list, *does not count itself* in the majority, and steps down when the entry is committed. Not earlier, because until then the new group may still need it.

**A removed server that does not know.** A server that is no longer on the list gets no more heartbeats, and maybe never received the entry that removed it. So its election timeout fires, it raises its term and asks for votes. The others see a higher term, and the healthy leader steps down. Then it happens again.

A [pre-vote](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md#try-it-elections) helps in many cases but not in all. If the removal has not reached the others yet, the removed server's log is as good as theirs, and it would get their pre-votes on the comparison of logs alone. The rule that works looks at the leader, not at logs: **a server that has heard from a leader within the minimum election timeout ignores requests for votes.** It neither votes nor raises its term. A normal election is not affected, since it only starts when the heartbeats have stopped. (A leadership transfer has to be marked as an exception.)

## Paxos: agreement without a leader

Raft was published in 2014. Before that, the standard answer was **Paxos**, described by Leslie Lamport, and many large systems are built on it. It is worth knowing for two reasons. You will meet it in papers and products. And it shows the core of the problem more clearly than Raft, because it needs no leader and no log to be correct.

Basic Paxos, also called **single-decree Paxos**, decides **one value**, once. Think of the question who owns shard 7. The source for this section is Lamport's own [short explanation](https://lamport.azurewebsites.net/pubs/paxos-simple.pdf).

There are three roles. One server usually plays all of them:

- A **proposer** tries to get a value accepted. There may be several at the same time.
- An **acceptor** votes and remembers. There is a fixed set of them, usually 3 or 5.
- A **learner** finds out which value won. (This is not the learner of the last section. Same word, different thing.)

A value is **chosen** when a majority of acceptors has accepted it under the same number. Once chosen, it must never change. That is all that has to be true.

### Why the simple ideas fail

*Each acceptor accepts the first value it sees.* Three proposers send three values, and each of three acceptors takes a different one. No majority, and nobody may change their mind. Stuck for ever.

*Then let acceptors change their mind.* Now a majority accepts "red", a client is told "red", and a later proposer talks them all into "blue". Wrong.

So acceptors must be able to change, but **only in a way that never undoes a chosen value**. A new proposer has to ask first what may already have happened. That is why Paxos has two phases.

### The two phases

Every attempt has a **proposal number**. Numbers are ordered, and no two proposers ever use the same one. With two proposers, one can use 1, 3, 5 and the other 2, 4, 6.

```mermaid
sequenceDiagram
  participant P as Proposer
  participant A as Acceptor A
  participant B as Acceptor B
  P->>A: prepare(n)
  P->>B: prepare(n)
  Note over A,B: save promise n on disk
  A-->>P: promise, and what I accepted before
  B-->>P: promise, and what I accepted before
  Note over P: majority? pick the value
  P->>A: accept(n, value)
  P->>B: accept(n, value)
  Note over A,B: save (n, value) on disk
  A-->>P: accepted
  B-->>P: accepted
```

**Phase 1, prepare.** The proposer picks a number n that is higher than any it used before, and sends `prepare(n)` to the acceptors. An acceptor that has not yet answered a number as high as n does two things. It **promises** never to accept a proposal with a number *below* n. And it reports the proposal with the highest number that it has already accepted, if there is one.

**Phase 2, accept.** The proposer needs promises from a majority. Then it looks at the reports:

- If nobody reported anything, it may propose its own value.
- If somebody did, it **must** propose the value with the **highest number** among the reports, and give up its own.

It sends `accept(n, value)`. An acceptor accepts unless it has meanwhile promised a higher number. When a majority has accepted, the value is chosen.

An acceptor must write its promise and what it accepted **to disk before it answers**. A promise that is forgotten in a restart is a broken promise.

### A run by hand

Three acceptors, A, B and C. Proposer P1 wants "red", P2 wants "blue".

| Step | What happens | State afterwards |
|---|---|---|
| 1 | P1 sends prepare(1). A and B promise. | A, B: promised 1 |
| 2 | P1 sends accept(1, red). Only A gets it. The message to B is slow. | A: accepted (1, red) |
| 3 | P2 sends prepare(2). B and C promise. Neither has accepted anything. | B, C: promised 2 |
| 4 | P2 is free to choose. accept(2, blue) reaches B and C. | B, C: accepted (2, blue) |
| 5 | The slow accept(1, red) arrives at B. | Refused: B promised 2 |
| 6 | P3 wants "green" and sends prepare(3). A and B answer: (1, red) and (2, blue). | A, B: promised 3 |
| 7 | P3 must take the highest number, and sends accept(3, blue). | blue stays chosen |

Look at three moments:

- **Step 4 chooses blue.** Two of three have it. Suppose now that both replies to P2 are lost, and P2 crashes. Blue is chosen, and *no process in the system knows it*. **Chosen is a fact about the acceptors, not about what anybody has learned.** The next proposer finds out by running both phases, as P3 did.
- **Step 5 is what the promise is for.** Without it, B would switch to red. A and B would then be a majority for red, after blue was chosen.
- **Step 6 is why the highest number wins.** Red and blue are both reported. Only the higher one can have been chosen.

What if P2 had asked A and B in step 3? A would have reported (1, red), and P2 would have had to propose red, although red was not chosen. P2 cannot know that. It sees one acceptor of a possible majority, and the third one does not answer. **It must assume the worst**, and that costs nothing: any proposed value is a valid result.

### Why it is safe

Say value v was chosen with number m. So a majority, call it M, accepted (m, v). Take the *next* higher number n for which a proposer finishes phase 1. It has promises from a majority, and that shares at least one acceptor with M. Call it X.

X did both things: it accepted (m, v) and it promised n. In which order? If it had promised n first, it would have refused m, because m is lower. So it accepted first, and then reported (m, v) in its promise. No report can have a number between m and n with another value, since n is the first one after m. So the highest report is v, and the proposer must send v.

The same reasoning then applies to the next number, and the next. Every later proposal has the value v. Therefore no other value can ever be chosen.

Notice what the argument does not use: no leader, no clock, no assumption about how many proposers run at once. **Paxos is safe with any number of proposers.** It uses only the overlap of two majorities and the memory of acceptors.

### Two proposers can block each other

Safe does not mean finished. Watch two eager proposers:

1. P1 sends prepare(1), and a majority promises.
2. P2 sends prepare(2), and a majority promises.
3. P1 sends accept(1, ...). Refused. P1 tries again with prepare(3), and gets promises.
4. P2 sends accept(2, ...). Refused. It tries again with prepare(4).

This can go on for ever, with every message delivered. The name for it is **duelling proposers**. It is the FLP result from [consensus and Raft](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md#what-cannot-be-promised) in visible form.

The repair is the usual one: wait a random time before the next try, or agree on one **distinguished proposer** that alone makes proposals. That is a leader. But note its role. In Paxos a leader is there **for progress, not for safety**. If two servers both think they are the leader, they slow each other down. They cannot cause two different values to be chosen.

### Multi-Paxos: a log of decisions

One decision is not a database. For a log, run one instance of Paxos per position, called a **slot**: slot 1 decides the first command, slot 2 the second. Done simply, each command costs two round trips and two disk writes per acceptor.

The important saving is in phase 1. A prepare message does not contain a value. So a stable leader can send **one prepare for all slots at once**, "I use number 7 for every slot from 5 onward". After that, each command needs only phase 2: one round trip, one disk write on a majority. That is the same cost as in Raft. The combination of a stable leader, one shared phase 1 and many slots is called **Multi-Paxos**.

A new leader has some work to do. Say it knows the commands in slots 1 to 4 and 7. It runs phase 1 for slots 5, 6 and everything after 7. An acceptor reports that it accepted X in slot 5. Nobody reports anything for slot 6.

- Slot 5: propose X again, with the new number. It may already be chosen.
- Slot 6: propose a **no-op**, a command that does nothing. The gap must be closed, because the command in slot 7 cannot be applied before slot 6 is decided.
- New commands go into slot 8 and later.

Multi-Paxos is more a family than one protocol. Lamport's text leaves out much of what a real system needs. Google's team wrote in [Paxos Made Live](https://www.cs.utexas.edu/users/lorenzo/corsi/cs380d/papers/paper2-1.pdf) how much was missing between the papers and a working product: disk corruption, snapshots, changing the group, leases for reads.

### Paxos and Raft, side by side

| | Multi-Paxos | Raft |
|---|---|---|
| Attempt number | Proposal number, a server's own | Term, at most one leader in each |
| Who can become leader | Any server. It then fetches what it is missing | Only a server whose log is at least as new as a majority's |
| The log | Slots are decided independently, so gaps are possible | No gaps; one consistent prefix |
| Old undecided entries | Proposed again under the new number | Keep their old term, and are committed with the first new entry |

The last row is worth a second look. In Raft a new leader [may not count copies of old entries](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md#what-a-new-leader-may-not-count), because they still have their old term. In Paxos it writes the old value again *with its own number*, and then counting is safe. Both solve the same problem.

A [comparison of the two](https://arxiv.org/abs/2004.05074) describes Paxos in the words of Raft and concludes that they are very similar and differ only in how a leader is elected. So neither is "the faster one". Raft fixes more details, which makes it easier to build correctly. Paxos fixes fewer, which leaves room for variations. For example, slots that are decided independently need not wait for each other on a network that loses messages.

One such variation is useful to know. The safety argument needs a phase 1 group to overlap with a phase 2 group. It never needs two phase 2 groups to overlap. [Flexible Paxos](https://arxiv.org/abs/1608.06696) makes use of that: with ten acceptors, writes could wait for only three, if a new leader then needs eight. Writes get faster, and changing the leader gets harder.

## Build it

### Overlap, checked by the computer

Save this as `overlap.py`. It lists every majority before and after a change and looks for two that share no server.

```python
from itertools import combinations

def majority(servers):
    need = len(servers) // 2 + 1
    return [set(c) for c in combinations(sorted(servers), need)]

def joint(old, new):
    return [a | b for a in majority(old) for b in majority(new)]

def compare(title, first, second):
    for a in first:
        for b in second:
            if not a & b:
                print(f"{title}: UNSAFE,",
                      sorted(a), "and", sorted(b))
                return
    print(f"{title}: safe, every pair of groups overlaps")

three, five = {1, 2, 3}, {1, 2, 3, 4, 5}
compare("3 to 5 at once ", majority(three), majority(five))
compare("3 to 4         ", majority(three), majority({1, 2, 3, 4}))
compare("4 to 5         ", majority({1, 2, 3, 4}), majority(five))
compare("3 to joint     ", majority(three), joint(three, five))
compare("joint to 5     ", joint(three, five), majority(five))

four = {1, 2, 3, 4}
print("two leaders change the same old group:")
compare("4: +S5, -S1    ", majority(four | {5}), majority({2, 3, 4}))
compare("4: -S4, -S3    ", majority({1, 2, 3}), majority({1, 2, 4}))
compare("3: +S4, -S1    ", majority(four), majority({2, 3}))
compare("3: +S4, +S5    ", majority(four), majority({1, 2, 3, 5}))
```

```text
3 to 5 at once : UNSAFE, [1, 2] and [3, 4, 5]
3 to 4         : safe, every pair of groups overlaps
4 to 5         : safe, every pair of groups overlaps
3 to joint     : safe, every pair of groups overlaps
joint to 5     : safe, every pair of groups overlaps
two leaders change the same old group:
4: +S5, -S1    : UNSAFE, [1, 2, 5] and [3, 4]
4: -S4, -S3    : UNSAFE, [1, 3] and [2, 4]
3: +S4, -S1    : safe, every pair of groups overlaps
3: +S4, +S5    : safe, every pair of groups overlaps
```

`joint` builds each group as a majority of the old list *plus* a majority of the new one. The first line finds the split from the picture above. The middle lines show the two safe ways to get from three to five.

The last four are the bug. Each change alone adds or removes one server. But two of them that start from the same **four** servers can miss each other. From three servers they cannot. Raft's author names the same condition: the danger needs a group of even size, two different changes, and a lost leader. Groups pass through an even size each time they replace a server.

### Snapshots, late followers and retries

Save this as `snapshot.py`. It has no network and no elections, only the bookkeeping of logs that begin in the middle.

```python
import copy

class Server:
    def __init__(self):
        self.state = {"data": {}, "last_id": {}}
        self.applied = 0
        self.base = 0          # last index covered by the snapshot
        self.snapshot = None
        self.log = []          # entries base + 1, base + 2 ...

    def append(self, entry):
        self.log.append(entry)

    def apply(self):
        while self.applied < self.base + len(self.log):
            entry = self.log[self.applied - self.base]
            client, number, key, add = entry
            self.applied += 1
            if self.state["last_id"].get(client, 0) >= number:
                continue       # a retry: already done
            self.state["last_id"][client] = number
            data = self.state["data"]
            data[key] = data.get(key, 0) + add

    def compact(self, keep):
        """Snapshot what is applied, keep the last entries."""
        self.snapshot = (self.applied, copy.deepcopy(self.state))
        cut = max(self.base, self.applied - keep)
        self.log = self.log[cut - self.base:]
        self.base = cut

    def install(self, index, state):
        self.state = copy.deepcopy(state)
        self.log, self.base, self.applied = [], index, index

def catch_up(leader, follower):
    have = follower.base + len(follower.log)
    if have < leader.base:     # the next entry is gone
        index, state = leader.snapshot
        follower.install(index, state)
        have = index
        print(f"  snapshot of index {index}", end=", then ")
    missing = leader.log[have - leader.base:]
    for entry in missing:
        follower.append(entry)
    follower.apply()
    print(f"  {len(missing)} entries")

leader, near, far = Server(), Server(), Server()
for n in range(1, 101):
    entry = ("till", n, "sold", 1)
    leader.append(entry)
    if n <= 95:
        near.append(entry)
    if n <= 40:
        far.append(entry)
    if n == 97:
        leader.apply()
        leader.compact(keep=10)
leader.apply()
print("leader: applied", leader.applied, "log holds", len(leader.log))
print("near, has 95:")
catch_up(leader, near)
print("far, has 40:")
catch_up(leader, far)
print("equal:", leader.state == near.state == far.state)

retry = ("till", 100, "sold", 1)      # the client saw a timeout
leader.compact(keep=0)
index, state = leader.snapshot
bad = Server()
bad.install(index, {"data": state["data"], "last_id": {}})
for server in (leader, far, bad):
    server.append(retry)
    server.apply()
print("after a retry of sale 100:")
print("  leader and far:    ", leader.state["data"], far.state["data"])
print("  table was left out:", bad.state["data"])
```

```text
leader: applied 100 log holds 13
near, has 95:
  5 entries
far, has 40:
  snapshot of index 97, then   3 entries
equal: True
after a retry of sale 100:
  leader and far:     {'sold': 100} {'sold': 100}
  table was left out: {'sold': 101}
```

`base` is the last index that is no longer in the log, so entry number i is found at `log[i - base - 1]`. Forgetting this shift is a classic source of errors.

At entry 97 the leader made a snapshot but kept ten entries, so its log begins at 88. The near follower needed 96 to 100 and got entries. The far one needed 41, which is gone. It got the snapshot and then three entries.

The last lines are the important ones. The till did not hear back about sale 100 and sent it again. The leader and `far` recognised it, although `far` was built from a snapshot. The third server was built from a snapshot *without* the table of request numbers. It counts the sale twice, and now servers that applied the same log have **different data**. Nothing in Raft would ever notice.

### Paxos with lost messages

Save this as `paxos.py`. Two proposers and three acceptors run in a random order. One message in five is lost. Then two parts of the protocol are broken on purpose.

```python
import random

class Acceptor:
    def __init__(self):
        self.promised = 0          # these two lines must be
        self.accepted = (0, None)  # on disk before any reply

    def prepare(self, n):
        if n <= self.promised:
            return None
        self.promised = n
        return self.accepted

    def accept(self, n, value):
        if n < self.promised:
            return False
        self.promised, self.accepted = n, (n, value)
        return True

def proposer(name, count, acceptors, votes, rng, fault):
    """One yield before each message, so that others can run."""
    n, own = name, f"value of P{name}"
    while True:
        promises = []
        for a in rng.sample(acceptors, len(acceptors)):
            yield
            if rng.random() < 0.8:             # else it is lost
                reply = a.prepare(n)
                if reply:
                    promises.append(reply)
            if len(promises) > len(acceptors) // 2:
                break
        if len(promises) > len(acceptors) // 2:
            number, seen = max(promises, key=lambda p: p[0])
            value = seen if number else own
            if fault == "ignores earlier value":
                value = own
            for a in rng.sample(acceptors, len(acceptors)):
                yield
                if rng.random() < 0.8 and a.accept(n, value):
                    votes.setdefault((n, value), set()).add(a)
        n += count                 # 1, 3, 5 ... or 2, 4, 6 ...

def run(seed, fault):
    rng, votes = random.Random(seed), {}
    acceptors = [Acceptor() for _ in range(3)]
    active = [proposer(i, 2, acceptors, votes, rng, fault)
              for i in (1, 2)]
    for _ in range(60):
        next(rng.choice(active))
        if fault == "forgets its promise" and rng.random() < 0.03:
            rng.choice(acceptors).__init__()   # empty disk
    return {value for (n, value), who in votes.items()
            if len(who) >= 2}

faults = "correct", "ignores earlier value", "forgets its promise"
for fault in faults:
    count = [0, 0, 0]
    for seed in range(10_000):
        count[len(run(seed, fault))] += 1
    print(f"{fault:<21} none {count[0]:>4}   "
          f"one value {count[1]:>5}   two values {count[2]:>4}")
```

It runs 30,000 schedules and needs some seconds. "None" counts the runs in which nothing was chosen:

```text
correct               none    0   one value 10000   two values    0
ignores earlier value none    0   one value  2540   two values 7460
forgets its promise   none    0   one value  9730   two values  270
```

`yield` hands control back to the loop in `run`, which picks a random proposer for the next step. So the messages of the two proposers mix in every possible way, and each schedule can be repeated with its seed. Note that the proposers go on after they have succeeded, to give later proposals a chance to undo an earlier choice.

- **Correct:** not one of 10,000 runs chose two values. That is evidence, not proof. The proof is the argument above.
- **Ignores earlier value:** the proposer always sends its own value. Most runs go wrong.
- **Forgets its promise:** an acceptor sometimes restarts with an empty disk. Only 270 of 10,000 runs fail. This is the more dangerous fault, because a short test would probably pass.

An acceptor that has lost its disk is not "the same server, restarted". It must come back as a **new member**, through a membership change.

## Change a real cluster

Now do the same to etcd. Save this as `compose.yaml` in an empty folder. `m4` is not started yet.

```yaml
name: memberdemo
x-etcd: &etcd
  image: quay.io/coreos/etcd:v3.7.5
x-env: &env
  ETCD_INITIAL_CLUSTER: "m1=http://m1:2380,\
    m2=http://m2:2380,m3=http://m3:2380"
  ETCD_LISTEN_PEER_URLS: http://0.0.0.0:2380
  ETCD_LISTEN_CLIENT_URLS: http://0.0.0.0:2379
  ETCD_SNAPSHOT_COUNT: 100
  ETCD_SNAPSHOT_CATCHUP_ENTRIES: 50
services:
  m1:
    <<: *etcd
    ports: ["127.0.0.1:23001:2379"]
    environment:
      <<: *env
      ETCD_NAME: m1
      ETCD_INITIAL_ADVERTISE_PEER_URLS: http://m1:2380
      ETCD_ADVERTISE_CLIENT_URLS: http://m1:2379
  m2:
    <<: *etcd
    environment:
      <<: *env
      ETCD_NAME: m2
      ETCD_INITIAL_ADVERTISE_PEER_URLS: http://m2:2380
      ETCD_ADVERTISE_CLIENT_URLS: http://m2:2379
  m3:
    <<: *etcd
    environment:
      <<: *env
      ETCD_NAME: m3
      ETCD_INITIAL_ADVERTISE_PEER_URLS: http://m3:2380
      ETCD_ADVERTISE_CLIENT_URLS: http://m3:2379
  m4:
    <<: *etcd
    profiles: [later]
    environment:
      <<: *env
      ETCD_NAME: m4
      ETCD_INITIAL_CLUSTER: "m1=http://m1:2380,m2=http://m2:2380,\
        m3=http://m3:2380,m4=http://m4:2380"
      ETCD_INITIAL_CLUSTER_STATE: existing
      ETCD_INITIAL_ADVERTISE_PEER_URLS: http://m4:2380
      ETCD_ADVERTISE_CLIENT_URLS: http://m4:2379
```

The two snapshot settings are tiny, so that something happens after a few hundred writes. Do not copy them. The [defaults in etcd 3.7](https://github.com/etcd-io/etcd/blob/v3.7.0/server/etcdserver/server.go) are a snapshot every 10,000 entries and a tail of 5,000. Many texts, and one page of etcd's own manual, still give 100,000. That was the default [until version 3.6 lowered it](https://github.com/etcd-io/etcd/blob/main/CHANGELOG/CHANGELOG-3.6.md).

This small script, `fill.py`, writes over HTTP, because starting `etcdctl` 300 times would be slow:

```python
import base64
import json
import sys
import urllib.request

def b64(text):
    return base64.b64encode(text.encode()).decode()

for i in range(int(sys.argv[1])):
    body = {"key": b64(f"seat{i % 10}"), "value": b64(f"v{i}")}
    request = urllib.request.Request(
        "http://127.0.0.1:23001/v3/kv/put",
        json.dumps(body).encode())
    urllib.request.urlopen(request, timeout=5).read()
print("wrote", sys.argv[1])
```

### A follower that needs a snapshot

Start the cluster, give it a few seconds to elect a leader, and then run the other lines. They stop one member, write 300 entries, and start it again:

```bash
docker compose up -d
docker compose stop m3
python fill.py 300
docker compose start m3
docker compose logs m3
```

In one run, m3's log had these lines among others, shortened here. The numbers vary by one or two:

```text
received and saved database snapshot  incoming-snapshot-index: 309
starts to restore snapshot [index: 309, term: 2]   (had: 8)
applied snapshot
```

m3 stopped at entry 8 and needed entry 9. The others keep about 50 entries, so entry 9 was gone, and m3 got the whole database, here 49 KB. Repeat it with `python fill.py 20`, and no new snapshot appears: the tail was long enough.

etcd protects itself against the endless circle from above. While a snapshot is on its way, and for 30 seconds after, [the sender does not cut its log](https://github.com/etcd-io/etcd/blob/v3.7.0/server/etcdserver/server.go).

### Two things called compaction

The Raft log has been cut. Is the old data gone? Ask for the value at an old revision, before and after an `etcdctl compact`:

```bash
docker compose exec m1 etcdctl get seat0 --rev=50
docker compose exec m1 etcdctl compact 301
docker compose exec m1 etcdctl get seat0 --rev=50
```

```text
seat0
v40
compacted revision 301
Error: etcdserver: mvcc: required revision has been compacted
```

Revision 50 was still readable long after its log entry had been deleted. These are two different histories:

- The **Raft log** is for the members. etcd cuts it by itself (`--snapshot-count`).
- The **key history** is for clients. etcd is a store with [several versions of each key](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md), and it keeps *all* of them until you compact. Automatic compaction is [off by default](https://etcd.io/docs/v3.7/op-guide/configuration/) (`--auto-compaction-retention` is 0). If you run etcd for your own program, set it, or the database grows to its size limit and then refuses writes.

### Replace a healthy member

Now add m4 as a learner and try to rush it:

```bash
docker compose exec m1 etcdctl member add m4 \
  --peer-urls=http://m4:2380 --learner
docker compose exec m1 etcdctl member list
docker compose exec m1 etcdctl member promote ID_OF_M4
```

```text
Member 39d0f51337366590 added as learner to cluster d68d1ea027168d16
Error: etcdserver: can only promote a learner member
  which is in sync with leader
```

(The IDs vary. Take yours from `member list`, whose output is left out here.) etcd refuses, because m4 is not even running. Start it, look at what it can do, and then promote it:

```bash
docker compose up -d m4
docker compose exec m4 etcdctl put seat0 x
docker compose exec m4 etcdctl get seat0 --consistency=s
docker compose exec m1 etcdctl member promote ID_OF_M4
docker compose exec m1 etcdctl member remove ID_OF_M3
```

```text
Error: etcdserver: rpc not supported for learner
seat0
v10
Member 39d0f51337366590 promoted in cluster d68d1ea027168d16
Member 4d42af1432fea5f6 removed from cluster d68d1ea027168d16
```

A learner answers only local reads, which may be old. After the removal, m3's container stops by itself: it received the entry that removed it.

### Do it the wrong way

Clean up with `docker compose --profile later down -v`, start again and wait ten seconds. Now add m4 as a voter at once, and never start it. Then stop m3.

```bash
docker compose exec m1 etcdctl member add m4 \
  --peer-urls=http://m4:2380
docker compose exec m1 etcdctl put a 2
docker compose stop m3
docker compose exec m1 etcdctl put a 3
docker compose exec m1 etcdctl member remove ID_OF_M4
```

```text
Member 402d0c31a2efef42 added to cluster d68d1ea027168d16
OK
Error: context deadline exceeded
Error: context deadline exceeded
```

After the first command everything seems fine. But the list has four voters now, the majority is three, and only three exist. **Adding a server that did not start took away the tolerance for failures.** One ordinary failure later nothing can be written. The mistake cannot be undone either: removing m4 is itself an entry that needs three votes. In this case, starting m3 again was enough. If m3 had been lost for good, the way out would have been to restore a backup.

Clean up again with the same command.

## Worked example: replace a server

The group from the beginning: three servers in three zones, a state of 6 GB, 2,000 writes a second. Snapshots travel at 100 MB/s.

**Case 1: S3 works but has to go,** because its machine is being retired.

| Step | Voters | Majority | May fail |
|---|---|---|---|
| Start | S1 S2 S3 | 2 | 1 |
| Add S4 as a learner. It loads 6 GB in 60 s, then 120,000 entries | S1 S2 S3 | 2 | 1 |
| Promote S4 | S1 S2 S3 S4 | 3 | 1 |
| Remove S3 | S1 S2 S4 | 2 | 1 |

One server may fail at every step. The shortcuts are worse. Add S4 directly as a voter, and for more than a minute there are four voters of which one is empty: none may fail. Remove S3 first, and for the same minute there are two voters with a majority of two: again none may fail.

In which zone should S4 be? In the zone of S3. Then for a moment two of four voters are in one zone, and losing that zone stops the group. The time between "promote" and "remove" should be seconds. A system that does this every hour by itself, for thousands of groups, uses joint consensus.

**Case 2: S3's disk is dead.** Now there are three voters, two of them alive, and none may fail. Which order?

- *Add first.* Four voters, majority three, two alive. The group stops until S4 is running with data. A typing error in S4's address would leave it stopped. etcd refuses even the attempt. With one member dead, both kinds of `member add` answered `unhealthy cluster`.
- *Remove S3 first.* Two voters, majority two, both alive. Nothing got worse: before, S1 and S2 were also both needed. Then add S4 as a learner, wait, and promote it.

So the order differs: **a healthy member is removed last, a dead member is removed first.**

**The tail.** S4 needs 60 seconds for the snapshot, so 120,000 entries must still be there when it is done. If the software does not pause its cutting, set the tail to at least 200,000 entries, about 100 MB. Then S4 catches up within the three rounds of the table above.

**The snapshot's cost.** 100 MB/s for a minute leaves S1's network card, and its disk. If S1 is the leader and its link is 1 Gbit/s, about 125 MB/s, that is most of it. Heartbeats come late, and an election starts in the middle of the repair. Limit the rate: at 25 MB/s it takes 4 minutes, and the tail must then hold 480,000 entries. Or send the snapshot from a follower, if the software can.

## Trade-offs

| Choice | You gain | You pay |
|---|---|---|
| Longer log tail | Slow followers need no snapshot | Memory and disk; slower restart in some designs |
| Frequent snapshots | Short restart, small log | Disk writes, more followers that need the full state |
| Single-server changes | Simple rule, small code | Even sizes on the way; two servers in one zone for a moment |
| Joint consensus | Any change, no weak moment for placement | A second kind of majority in every count |
| Learner before voter | No loss of tolerance | One more step that somebody must finish |
| Paxos without a fixed leader | No leader to lose; any server can propose | Two round trips per decision; duels under contention |

**When do you need none of this?** If you use etcd, ZooKeeper, a managed database or Kubernetes from a cloud provider, the protocol work is done. What is left for you is the order of steps when you replace a server, a size limit, a backup, and an alarm when a member is missing. If a group never changes its servers and a planned stop of a minute is allowed, you can even stop all servers, change the list everywhere, and start again.

And a limit that no protocol removes: when a **majority is lost for good**, there is no safe way to continue. Products offer a command that forces a new group from one survivor. It can lose writes that were confirmed, because nobody can tell what the dead majority had committed.

## In real systems

**etcd** cuts its Raft log by itself, allows [one learner at a time by default](https://etcd.io/docs/v3.7/op-guide/configuration/) (`--max-learners`), and rejects changes that would cost the majority (`--strict-reconfig-check`). Its [FAQ](https://etcd.io/docs/v3.7/faq/) explains why an unhealthy member is removed before its replacement is added. Its Raft library closes the gap of the published bug in its own way. A new list counts only when its entry has been applied, so the old list must agree to it first. And a new leader [holds back every configuration change](https://github.com/etcd-io/raft/blob/main/raft.go) until all entries that it found in its log at the election are applied.

**CockroachDB and TiKV** split their data into many small pieces, each with its own Raft group, and move copies between machines all day. For them a membership change is not a rare repair but normal work, so both moved to joint consensus. TiDB's [release notes for 5.0](https://docs.pingcap.com/tidb/stable/release-5.0.0) say that it keeps the system available during a change, and turn it on by default. [Distributed SQL](https://sanoy24.github.io/system-design-academy-site/distributed-sql/index.md) shows how such a database is put together.

**MongoDB** replica sets elect a leader too. Their reconfiguration command [allows one voting member to be added or removed at a time](https://www.mongodb.com/docs/manual/reference/command/replSetReconfig/), and waits until a majority has the current configuration and until confirmed writes are safe under it. These are the two conditions of this chapter in another form. There is a `force` option for the lost majority. The manual warns that it can roll back writes that had been confirmed by a majority.

**Google's Chubby**, a lock service, runs on Multi-Paxos. [Paxos Made Live](https://www.cs.utexas.edu/users/lorenzo/corsi/cs380d/papers/paper2-1.pdf) tells how it was built. Three details fit this chapter. A replica that loses its disk may break old promises, so each replica leaves a marker in another storage system after its first start. If it ever starts with an empty disk and finds the marker, it knows that it has lost its memory. It then rejoins as a non-voting member until it has seen a full instance of Paxos that began after its return. And a badly handled upgrade once made a cell run on a snapshot that was months old, which lost about 30 minutes of data. The protocol was correct. The files around it were not.

**Google Spanner** has one Paxos group for each piece of data. The [2012 paper](https://static.googleusercontent.com/media/research.google.com/en//archive/spanner-osdi2012.pdf) describes leaders that hold time-based leases, by default 10 seconds, to stay leader for long. It also says that Spanner did not yet support changing the members inside a Paxos group. It moved the data to a new group in the background instead.

**Apache Cassandra** has no leader for its data at all. For its "only if" writes it [uses Paxos](https://cassandra.apache.org/doc/latest/cassandra/architecture/guarantees.html), so that any node can be the proposer. This fits a system in which every node has the same role. Without a stable leader each such write costs extra round trips, so it is meant for the few writes that need it.

## Common mistakes

**Adding a voter and starting it later.** The majority grows at once, the help comes later or never. Add a learner, or have the machine ready.

**Adding the replacement before removing a dead member.** The majority grows while the number of living servers does not.

**Bringing back a server with an empty disk under its old name.** It has forgotten its votes, promises and entries. Remove it and add it as a new member with a new ID.

**Confusing the two compactions of etcd.** The Raft log is cut automatically. The key history is not, unless you configure it, and that is the one that fills the disk.

**Believing that Paxos needs one leader to be correct.** It needs one to make progress quickly. If your own design gives wrong results with two leaders, it is not Paxos.

**Believing that a value is not chosen because no answer came.** It may be chosen, and nobody knows. Run the protocol again to find out, and never pick a new value freely.

## Exercises

### 1. Count the majorities

A group has five voters in three zones: two in A, two in B, one in C. You want to move one server from zone A to a new machine in zone A, and you may only change one server at a time, without learners. What is the majority in each step if you add first? Which single zone failure stops the group during the change?

<details><summary>Solution</summary>

Start: 5 voters, majority 3. Losing any one zone leaves at least 3. Good.

After adding: 6 voters, majority 4, with three of them in A. Losing A leaves 3 of 6: the group stops. Losing B leaves 4: it works, if the new server already has its data. Losing C leaves 5.

After removing the old one: 5 voters again.

So during the change the group does not survive the loss of zone A. With joint consensus, A lost means the old list has 3 of 5 (B, B, C) and the new list has the same 3 of 5. Both are majorities, and it goes on.

</details>

### 2. How long a tail?

A group stores 20 GB. Snapshots are limited to 50 MB/s, and loading one takes another 40 seconds. There are 800 writes per second of 1 KB each. How many entries must the leader keep so that a new server can catch up? How much space is that? What if the limit is halved?

<details><summary>Solution</summary>

20,000 MB ÷ 50 MB/s = 400 s, plus 40 s of loading = 440 s. In that time 800 × 440 = 352,000 entries arrive. At 1 KB each that is 352 MB. With some reserve, keep 500,000 entries.

At 25 MB/s: 800 + 40 = 840 s, so 672,000 entries, or 672 MB. Slower snapshots protect the leader's network and need a longer tail. The two settings belong together.

</details>

### 3. Paxos by hand

Five acceptors, A to E. All have promised at most number 4. A has accepted (4, x). B has accepted (2, y). C, D and E have accepted nothing. A proposer uses number 6 and wants z.

1. It gets promises from B, C and D. What does it propose?
2. It gets promises from A, B and C. What does it propose?
3. Could x already be chosen? Could y?
4. The answer to question 1 can lead to y being chosen, although x has the higher number. Is that an error?

<details><summary>Solution</summary>

1. The only report is (2, y). It must propose y.
2. The highest report is (4, x). It must propose x.
3. No and no. x is on one acceptor of five and y on one, and a value needs three. Somebody who sees all five can say this. A proposer that sees only three cannot.
4. No. Nothing was chosen, so any proposed value is allowed. If x had been chosen with number 4, it would be on three acceptors, and every group of three promises would include one of them.

</details>

### 4. Remove the promise

In `paxos.py`, make acceptors ignore their promise: replace `if n < self.promised:` by `if False:`. Predict which of the three lines change. Then run it.

<details><summary>Solution</summary>

All three get worse. In our run, the line "correct" went from 0 to 2,651 runs with two values. Asking about earlier values is not enough. Between phase 1 and phase 2, an older proposal can still arrive and be accepted, after the new proposer has looked and found nothing. The promise closes this gap: the answer "I have accepted nothing below n" stays true after it was given.

</details>

## Check your understanding

```quiz
? A leader has a snapshot up to entry 5,000 and its log begins at 4,001. A follower returns whose last entry is 3,200. What happens?
- The leader asks another follower for entries 3,201 to 4,000 :: In Raft entries flow only from the leader, and others may have cut their logs as well.
+ The leader sends its snapshot, then newer entries :: Right. Entry 3,201 no longer exists there, so the follower gets the state that contains its effect.
- The follower must be removed and added as a new member :: It has kept its vote and log correctly. It is only behind.
- The follower starts at entry 4,001 and skips the rest :: Skipping entries would give it a different state from all others.
! Which entry does the follower need next?
@ snapshots

? Three servers get a new list with five servers, all in one step. Why can this elect two leaders in the same term?
- The new servers have empty logs and vote for anybody :: Their votes are the smaller problem. Even with full logs the split is possible.
- Five servers need longer election timeouts than three :: Timing affects progress. It does not allow two majorities.
- Terms are counted anew when the list changes :: The term continues. The counting of votes is what differs.
+ Two of the old list and three of the new are both majorities :: Exactly: 2 of 3 and 3 of 5, with no server in common.
! Give each server its own idea of "more than half".
@ membership

? What did the published bug in single-server changes need in order to happen?
+ Two leaders in different terms that each started another change :: Yes. Each list differed from the old one by one server, but from each other by two.
- One leader that added two servers in one entry :: That was already forbidden by the method.
- A server with a wrong clock :: The method uses no clock. The fault was in the order of the steps.
- A group with an odd number of servers :: The author's condition is the opposite: it starts from an even size.
! Compare the two new lists with each other, not with the old one.
@ single-server-change

? A new leader wants to add a server at once. Why must it first commit an entry of its own term?
- To find out whether the new server is reachable :: That is a separate check. A learner stage answers it.
- Because followers accept only one entry at a time :: Followers accept many entries in one message.
+ So that no older unfinished change can still win :: Right. A majority now has an entry of the new term, and refuses to vote for a log that ends in an older one.
- To bring the commit index of all followers to the same value :: That happens later, and nothing here depends on it.
@ single-server-change

? One of three etcd members has burnt down. What is the right first step?
% Scenario
- Add the replacement as a voter, then remove the dead one :: The majority would become three with two alive, and nothing could be written. etcd refuses this.
- Restart the two others with a list of two :: Never edit the list by hand while the group works. The remove command does it safely.
+ Remove the dead member from the list :: Yes. Two of two are still needed, as before, and now a new member can be added without raising the majority above the living.
- Start the replacement under the dead member's name with an empty disk :: It would answer as a member that has forgotten its votes and entries.
! Write down the majority after each step.
@ replacing-servers

? A Paxos proposer gets promises from three of five acceptors. One reports (3, red), another (5, blue), the third nothing. What may it propose?
- Its own value, because no value is on a majority :: It sees only three. The other two may also have accepted blue, and then blue is chosen.
- Red, because it was accepted first :: The lower number cannot be the chosen one if a later proposer already saw a different value.
- Nothing, it has to wait for all five answers :: Then one crashed acceptor would block the group.
+ Blue :: Right. The value with the highest number is the only one that can already be chosen.
@ paxos

? Two servers in a Multi-Paxos group both believe that they are the leader. What can happen?
- Two different commands can be chosen in the same slot :: The promises and the overlap of majorities prevent this, whoever proposes.
+ They can refuse each other's progress for a while :: Yes. Each new prepare makes the other's accepts fail. The result stays correct.
- Commands are lost that clients were told are done :: A chosen command stays chosen. The next leader has to propose it again.
- Nothing at all, because Paxos never has a leader :: Multi-Paxos uses a leader to save phase 1. It just does not depend on it for safety.
@ paxos-liveness

? An accept message reached a majority, but every reply was lost and the proposer has crashed. Is the value chosen? How will anybody find out?
% Short answer
= Yes, it is chosen. That depends only on what a majority of acceptors has accepted, not on whether anybody knows. Another proposer runs phase 1 with a higher number. Its majority shares an acceptor with the first one, so the value is reported, and it must propose the same value again. When that is accepted by a majority and the replies arrive, the result is known.
! Separate the fact from the knowledge of it.
@ chosen-and-known

? The disk of your own etcd grows without end, although `--snapshot-count` is at its default. What is the likely cause?
% Debugging
- The snapshot files are never deleted :: etcd keeps only a few of them.
- One follower is slow, so that the leader keeps all log entries for it :: The leader cuts its log anyway, and sends a snapshot if necessary.
+ The key history is not compacted automatically :: Yes. The setting cuts the Raft log only. The history of keys needs its own compaction, and it is disabled by default.
- The cluster has too few members :: Each member stores everything. More members mean more disk in total.
! There are two histories. Which one did the setting cut?
@ compaction
```

## Summary

- **Log compaction** replaces old entries with a **snapshot** of the state. The snapshot also carries the last index and term, the server list, and the clients' request numbers.
- A follower that needs a deleted entry gets the snapshot (**InstallSnapshot**). Keep a tail of the log longer than writes per second × snapshot time.
- A membership change is safe if every majority before it overlaps with every majority after it. **Single-server changes** guarantee this only if a new leader first commits an entry of its own term. **Joint consensus** requires both majorities and allows any change.
- New servers join as **learners** and get a vote when they have caught up. Remove a healthy server last and a dead one first.
- **Paxos** decides one value in two phases. A **promise** blocks older proposals, and a proposer must take over the reported value with the highest number.
- Paxos is safe with any number of proposers. A leader only prevents **duels**. **Multi-Paxos** shares one phase 1 over many slots and then costs the same as Raft.
- **Chosen** is a fact that may be true before anybody knows it.

One group now agrees with itself, for years, while its servers come and go. But a transfer of money may touch two databases, and each of them is a group of its own. Each can be sure of itself, and still one may say yes while the other says no. How do *several* independent parties decide together, all or nothing? That is the subject of [two-phase and three-phase commit](https://sanoy24.github.io/system-design-academy-site/atomic-commit/index.md).

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can say what a Raft snapshot must contain, and what breaks when a part is missing
I can calculate how many log entries to keep for a follower that loads a snapshot
I can draw the split that appears when three servers become five in one step
I can tell the story of the single-server bug and explain why the fix works
I can explain joint consensus, and when it is better than single steps
I can replace a healthy member and a dead member, each in the right order, and give the majority after every step
I can run both phases of Paxos on paper, with a slow message and a third proposer
I can explain why Paxos needs no leader for safety, and why it wants one
I can tell a value that is chosen from a value that is known to be chosen
```
