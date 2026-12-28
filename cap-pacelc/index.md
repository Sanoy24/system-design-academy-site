# CAP and PACELC Without the Myths

> What the C, A and P of the CAP theorem really mean, why "pick two" is wrong, why CP and AP labels mislead, and what PACELC adds about latency.

Source: https://sanoy24.github.io/system-design-academy-site/cap-pacelc/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> When machines cannot reach each other, one that is cut off must refuse to answer or risk being wrong. Decide this for each operation.

Two box offices sell seats for the same concert, one in Lisbon and one in Tokyo. Each has a copy of the seating plan. Before a sale, the clerk calls the other office. One evening the line goes dead. A customer in Lisbon points at seat 12A and holds out the money.

The clerk can sell the seat, and risk that Tokyo sells it too. Or the clerk can say "I'm sorry, not now", with a free seat in front of them. There is no third button. Better clerks, better software or faster computers would not add one.

That is the **CAP theorem**. All of it. It is a small and solid fact, and it has been turned into a slogan ("consistency, availability, partition tolerance: pick two") that is wrong in several ways. This chapter gives you the theorem exactly, takes the slogan apart, and then adds the question the theorem leaves out, which matters on the days when the line works.

## What you will learn

By the end of this chapter you should be able to:

- State CAP with the exact meaning of each of its three words, and prove it in a few sentences.
- Explain why partition tolerance is not something you pick, and what is wrong with "a CA system".
- Say why it is misleading to label a whole database CP or AP, and what to say in its place.
- Name what the theorem does not cover: latency, crashes, transactions, weaker models.
- Use **PACELC** to describe what a system gives up when nothing is broken.
- Decide, operation by operation, what a product should do during a partition, and how it recovers.

You need [consistency models](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md), especially linearizability, and the partitions from [what makes a system distributed](https://sanoy24.github.io/system-design-academy-site/distributed-challenges/index.md#network-partitions).

## The telephone line

Stay with the two offices for a moment. When the line is dead, each clerk has two honest policies:

- **Refuse.** No seat is ever sold twice. Customers go home without tickets, although seats are free.
- **Sell.** Every customer is served. Some seats may be sold twice, and somebody must apologise later.

Three details of the story will matter:

1. When the line works, there is no dilemma. The clerk calls, and both goals are met.
2. The call takes time, on every sale, on every good day. A clerk who wants to serve faster may be tempted to skip it even when the line works.
3. The clerks can agree on something clever in advance: "Lisbon sells rows 1 to 20 on its own, Tokyo the rest." Then neither needs the line for most sales.

The first is what the slogan forgets. The second is PACELC. The third is what good designs do. The comparison is weak in one point: a clerk *hears* that the line is dead. A node only notices that no answer has come yet.

## The three words, exactly

Eric Brewer presented the idea in 2000. Seth Gilbert and Nancy Lynch [proved a precise version in 2002](https://www.comp.nus.edu.sg/~gilbert/pubs/BrewersConjecture-SigAct.pdf). The proof holds for *their* definitions, and these are narrower than the everyday words.

| Letter | In the theorem | Not the same as |
|---|---|---|
| **C** | [Linearizability](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md#linearizability-as-if-there-were-one-copy) of a single value that can be read and written | The C in ACID; "the data looks right" |
| **A** | *Every* request received by a node that has not failed gets a response | "99.99% uptime"; "the service is up" |
| **P** | The network may lose any number of messages between nodes | "We have a backup line" |

Look closely at **A**, because it is strange in both directions.

It is **very strict**: every node that is running must answer, even one that is cut off from all the others. "Send the customer to the other office" does not count. The answer must be a real one, not an error message.

It is also **very weak**: there is no time limit. An answer after three days satisfies the definition. The authors [say so themselves](https://www.comp.nus.edu.sg/~gilbert/pubs/BrewersConjecture-SigAct.pdf). In real life, an answer that comes too late is no answer.

So "available" in CAP is a property of an *algorithm*: does it answer always, whatever the network does? The [availability](https://sanoy24.github.io/system-design-academy-site/reliability-basics/index.md) you learned about in Part 1 is a *measurement*: which share of the requests succeeded last month? A system can have excellent uptime and not be available in the sense of CAP. This difference is the source of half the confusion.

## The theorem and its proof

> When nodes cannot exchange messages, a system cannot guarantee both that a value is linearizable and that every node which is running answers every request.

The proof needs one idea: **a node must do the same thing in two situations that look the same to it**.

Take two nodes, G1 and G2, that hold a value, at first `v0`. All messages between them are lost. Suppose someone claims to have an algorithm that is both linearizable and available. Look at two possible worlds:

```mermaid
sequenceDiagram
  participant G1 as Node G1
  participant G2 as Node G2
  participant Y as Client Y
  Note over G1,Y: World 1: nobody writes
  Y->>G2: read
  G2-->>Y: v0
  Note over G1,Y: World 2: a write first
  Note over G1: client X writes v1,<br/>G1 says ok
  G1--xG2: lost
  Y->>G2: read
  G2-->>Y: v0, or v1?
```

1. In **world 1** nobody writes. Client Y reads from G2. The algorithm is available, so G2 must answer. It is linearizable, so the answer must be `v0`.
2. In **world 2** client X first writes `v1` at G1. G1 cannot reach G2. The algorithm is available, so G1 must answer all the same: ok.
3. Then Y reads from G2. The write has finished, so linearizability demands `v1`.
4. But G2 has received nothing. From where it stands, world 2 is *exactly* world 1. So it does what it did there, and answers `v0`. That is wrong.

The algorithm broke one of its two promises. It could have avoided that only by letting G2 stay silent, or by letting G1 refuse the write. Either way it gives up availability. ∎

Nothing here depends on how clever the algorithm is, or on the number of nodes: put any group on one side and all others on the other.

### Would clocks help?

Gilbert and Lynch checked. In the proof above nodes have no clocks. If you give them timers and a known limit for the delay of messages that do arrive, the impossibility [remains](https://www.comp.nus.edu.sg/~gilbert/pubs/BrewersConjecture-SigAct.pdf): G2 can now notice that something is missing, but it still does not know *what*.

What timers do change is the good days. Without them, a node can never tell a lost message from a slow one, so a system that always answers will sometimes give stale answers *even when no message is lost*. With known limits it can be exact while the network works, and make the hard choice only when an answer is overdue.

That is how the theorem reaches real programs. Eric Brewer [described it like this](https://www.infoq.com/articles/cap-twelve-years-later-how-the-rules-have-changed/) twelve years later: CAP takes place **during a timeout**. You asked another node, and the answer has not come. You can cancel the operation and lose availability, or go on without it and risk consistency. You can also try again, which only postpones the question.

So a **partition**, for a program, is not a cut cable. It is "I did not hear in time". A node that is too slow produces the same decision. And since each node has its own timeouts, one node may believe in a partition while its neighbour sees none.

## Build it: the choice in code

This program has three nodes that hold one value: who has seat 12A. In mode `C`, a node works only if it reaches a majority. In mode `A`, it always works, and when the network heals, the copy with the highest version wins. Save it as `partition.py`:

```python
class Cluster:
    def __init__(self, choose):
        self.choose = choose            # "C" or "A" when cut off
        self.data = {n: ((0, ""), "free") for n in "ABC"}
        self.groups = ["ABC"]           # who can talk to whom

    def peers(self, node):
        return next(g for g in self.groups if node in g)

    def allowed(self, node):
        majority = len(self.peers(node)) > len(self.data) / 2
        return majority or self.choose == "A"

    def newest(self, node):
        return max(self.data[n] for n in self.peers(node))

    def store(self, node, item):
        for n in self.peers(node):      # reach everyone we can
            self.data[n] = item

    def write(self, node, value):
        if not self.allowed(node):
            return "refused"
        (count, _), _ = self.newest(node)
        self.store(node, ((count + 1, node), value))
        return "confirmed"

    def read(self, node):
        if not self.allowed(node):
            return "refused"
        item = self.newest(node)
        self.store(node, item)          # help others catch up
        return item[1]

    def heal(self):
        self.groups = ["ABC"]
        self.store("A", self.newest("A"))   # highest version wins

for choose in "CA":
    seat = Cluster(choose)
    print(f"keep {choose} during a partition")
    print("  before   read at A: ", seat.read("A"))
    seat.groups = ["A", "BC"]
    print("  cut      Ana at A:  ", seat.write("A", "Ana"))
    print("           Ben at B:  ", seat.write("B", "Ben"))
    print("           read at A: ", seat.read("A"))
    print("           read at C: ", seat.read("C"))
    seat.heal()
    print("  healed   read at A: ", seat.read("A"))
    print("           read at C: ", seat.read("C"))
```

The parts that need a word:

- `peers` returns the group of nodes that can talk to each other. A partition is just a different list of groups.
- A version is a pair: a counter, and the name of the node, which settles ties. Python compares pairs from left to right.
- `read` in mode `C` writes back what it found, so that a later read cannot return something older. The next chapter explains why that is needed.

```text
keep C during a partition
  before   read at A:  free
  cut      Ana at A:   refused
           Ben at B:   confirmed
           read at A:  refused
           read at C:  Ben
  healed   read at A:  Ben
           read at C:  Ben
keep A during a partition
  before   read at A:  free
  cut      Ana at A:   confirmed
           Ben at B:   confirmed
           read at A:  Ana
           read at C:  Ben
  healed   read at A:  Ben
           read at C:  Ben
```

Read the first half. In mode `C`, node A is healthy and holds the value "free", yet it refuses Ana, and refuses even to *read*. It cannot know whether its copy is still true. In fact it was not: Ben had just taken the seat. But notice that Ben was served. **The majority side carried on as if nothing had happened.** Giving up A does not mean that the system is down.

Now the second half. Everybody is served, and two people hold a confirmation for one seat. After the partition, both versions have counter 1, so the node name decides, and Ben wins. Ana's confirmed write has **disappeared without any error**. That is the worst part. The program did not even notice that there was a conflict.

Two sides for one choice, and it is not the machine's to make. It depends on what a seat is worth.

## Taking the slogan apart

### "Pick two of three"

It suggests three equal options: CP, AP and CA. But C and A are things that *you* promise. P is something that the *network* does. You can no more choose to have no partitions than a sailor can choose to have no storms.

The honest form is: **if there is a partition, choose between C and A. If there is none, you can have both.** Brewer himself calls the "2 of 3" formulation [misleading](https://www.infoq.com/articles/cap-twelve-years-later-how-the-rules-have-changed/), for three reasons:

- Partitions are rare, so there is little reason to give up anything the rest of the time.
- The choice can be made many times inside one system, for each operation or each piece of data.
- The properties are not on or off. There are many degrees between them.

### "A CA system"

What would that be? A system that is linearizable and always answers, as long as there is no partition. Every sensible system does that. The question is what happens when the partition comes. A design that says "CA" has not answered it, and when the day arrives the software will do *something*: hang, refuse, or let both sides write.

People sometimes mean a database on one server. It has no messages between copies, so the theorem has nothing to say about it. That is not a victory over CAP. If the server stops, everyone is without service.

Others mean "our network is so good that we need not think about it". Brewer accepts a careful version of this: the probability of a partition must be far lower than that of other disasters. That is a claim about hardware and operations. It needs evidence.

### "MongoDB is CP, Cassandra is AP"

Such labels are everywhere, and Martin Kleppmann [asked people to stop using them](https://martin.kleppmann.com/2015/05/11/please-stop-calling-databases-cp-or-ap.html). There are two problems.

**It depends on the settings.** A store with several copies may let you choose, for each request, whether one copy or a majority must answer. With one, a cut-off node still serves you. With a majority, it does not. The same database, on the same day, is on both sides of the choice. You will do this with a real cluster in the [next chapter](https://sanoy24.github.io/system-design-academy-site/quorums/index.md).

**Many systems are neither.** Take the most ordinary setup there is: a primary with an asynchronous follower, where some reads go to the follower.

- *Is it linearizable?* No. The follower may be behind, partition or not.
- *Is it available in the sense of CAP?* No. A client that reaches only the follower cannot write, although the follower is running.

It has neither property and is an excellent choice for a great many products. The theorem says that you cannot have both. It never said that you must have one.

So do not ask "is it CP or AP?". Ask: **"With these settings, what does this operation do on a node that cannot reach the others: refuse, wait, or answer from what it has?"**

### "CP means it goes down, AP means it stays up"

You saw a system with choice C keep working on the majority side. How much of your traffic is refused depends on where your clients are. If all of them can reach the majority, they notice nothing.

Google's Spanner chooses consistency when it is partitioned, so Brewer, writing for Google, calls it [technically a CP system](https://cloud.google.com/blog/products/databases/inside-cloud-spanner-and-the-cap-theorem). In the same article he reports more than five nines of availability in use inside the company, and says that the network caused less than 10% of its already rare outages. Bugs, overload and operator mistakes cause outages too, and CAP has nothing to say about them.

The other way round, answering always does not make the *product* work. A shop that takes orders it cannot deliver is not available in any useful sense.

### "Without C, anything goes"

Giving up linearizability does not mean giving up order. Between linearizable and "whatever you get" lies most of the [family of models](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md#the-family-on-one-page):

| Model | Can every running node keep it during a partition? |
|---|---|
| Linearizable, sequential, serializable | No. Some nodes must refuse or wait |
| Causal, read your writes | Yes, if each client stays with the same node |
| Monotonic reads, monotonic writes, writes follow reads | Yes |
| Eventual convergence | Yes, once the partition ends |

(Jepsen's [map of models](https://jepsen.io/consistency/models) marks each one in this way, and Peter Bailis [explains](http://www.bailis.org/blog/linearizability-versus-serializability/) why serializability belongs in the first row.)

So a phone app that works offline can still show you your own changes, in the right order. "We chose A" is no excuse for losing them.

## What the theorem does not say

Every theorem has a frame. Here is what lies outside this one:

- **Latency.** A may take for ever, so CAP cannot tell a system that answers in 5 ms from one that needs 5 minutes.
- **Crashes.** A failed node need not answer. "What if a server dies?" is a different question. Majorities can handle that one without giving up anything: the remaining nodes just go on.
- **Transactions.** The proof is about one value. Rules over several values are harder, not easier.
- **How long and how often.** One lost message or a week without contact are the same to the proof, and not to your business.
- **What clients can do.** A client that reaches two nodes may use the one on the majority side. The theorem looks at nodes.
- **Everything between.** "Refuse sales above €200", "show the old price with a warning" and "sell from your own quota" are all sensible, and invisible in three letters.

Kleppmann's [critique](https://arxiv.org/pdf/1509.05393) goes through such gaps in detail. The theorem is true. It is just a small one: it forbids one corner of a large space.

## PACELC: and when nothing is broken?

If partitions are rare, why do so many databases have weak consistency *all the time*? CAP is often given as the reason. It cannot be, because without a partition it demands nothing.

Daniel Abadi [pointed to the real one](https://www.cs.umd.edu/~abadi/papers/abadi-pacelc.pdf): **latency**. As soon as you keep copies, someone must decide whether a write waits for them, or whether a read checks them. If they do, the operation costs a trip. If they don't, someone can read an old value. That choice is there on every request, on the best of days.

He put both choices in one name, **PACELC**, pronounced "pass-elk":

> If there is a **P**artition, choose between **A**vailability and **C**onsistency; **E**lse, choose between **L**atency and **C**onsistency.

```mermaid
flowchart LR
  P["P: cut off<br/>answer alone?"]
  E["E: all is well<br/>wait for others?"]
  P -->|yes| PA["A<br/>may conflict"]
  P -->|no| PC["C<br/>refuse"]
  E -->|no| EL["L<br/>may be stale"]
  E -->|yes| EC["C<br/>one more trip"]
```

1. Whether you are in the upper or the lower half is up to the network. You do not choose it.
2. The upper half is CAP. It is rare, and expensive when it comes.
3. The lower half is the everyday choice. It is cheap each time, and it comes with every request.

That gives four combinations. The examples in the last column are Abadi's from 2012, and describe the *default* settings of that time:

| Class | In a partition | Otherwise | His examples |
|---|---|---|---|
| **PA/EL** | Answer | Be quick | Dynamo, Cassandra, Riak |
| **PC/EC** | Stay correct | Stay correct | VoltDB, Megastore, BigTable |
| **PA/EC** | Answer | Stay correct | MongoDB |
| **PC/EL** | Stay as correct as before | Be quick | PNUTS (Yahoo) |

The last class looks odd: why be careful in a storm and careless in the sun? In PNUTS every record had one master copy. Readers used the nearest copy, for speed. If the master could not be reached, writes stopped, so that no conflict could arise. "PC" here means that consistency does not get *worse* than usual.

These labels have the same weakness as CP and AP. Defaults change, and settings decide. Use PACELC as a **pair of questions about a configuration**, not as a sticker on a product.

### What does "one more trip" cost?

It depends on the distance to the *nodes you wait for*. Microsoft publishes [median round-trip times between Azure regions](https://learn.microsoft.com/en-us/azure/networking/azure-network-latency). This program takes a few of them, read in December 2026, and computes how long a node waits for its own copy, for a majority of three, or for all three. Save it as `latency.py`:

```python
# median round trips in ms, measured between Azure regions
SPREAD = {"West Europe": {"East US": 85, "Southeast Asia": 169},
          "East US": {"West Europe": 83, "Southeast Asia": 224},
          "Southeast Asia": {"West Europe": 169, "East US": 224}}
NEAR = {"West Europe": {"Germany WC": 11, "France C": 13},
        "Germany WC": {"West Europe": 11, "France C": 12},
        "France C": {"West Europe": 13, "Germany WC": 12}}

for title, trips in (("three continents", SPREAD),
                     ("three nearby regions", NEAR)):
    print(f"{title:<22}  local  majority  all three")
    for here, others in trips.items():
        waits = [0] + sorted(others.values())   # this region is free
        local, majority, everyone = waits
        print(f"  {here:<20}{local:>7}{majority:>10}{everyone:>11}")
```

```text
three continents        local  majority  all three
  West Europe               0        85        169
  East US                   0        83        224
  Southeast Asia            0       169        224
three nearby regions    local  majority  all three
  West Europe               0        11         13
  Germany WC                0        11         12
  France C                  0        12         13
```

- With copies on **three continents**, waiting for a majority costs 83 to 169 ms **per trip**. A protocol with two trips pays it twice. From Southeast Asia, both other regions are far away, so a "majority" does not help it much.
- With **three nearby regions**, the same guarantee costs 11 to 12 ms.
- Waiting for **all three** is as slow as the slowest, and stops when any one of them stops.

The guarantee is the same in every row. The geography sets the price. Within one data center, where a round trip is well under a millisecond, choosing EC costs almost nothing, and "we need weak consistency for speed" is a poor argument.

These are medians. Half of all trips take longer, and the slowest ones are what users remember.

## Living with a partition

A design needs an answer for three moments. Brewer [names them](https://www.infoq.com/articles/cap-twelve-years-later-how-the-rules-have-changed/): notice the partition, work in a limited mode, and recover.

**1. Notice.** Decide which timeout means "I am on my own", and make that state explicit: a value that the code can check, and a graph that people can see. A partition that nobody has noticed is the dangerous kind.

**2. Work in a limited mode.** For each operation, choose one of these:

- **Refuse**, with a clear message.
- **Answer with a warning**: "prices as of 14:05".
- **Accept now, confirm later.** Record an *intention* and not a fact: "we have received your order" in place of "your order is confirmed".
- **Accept within a limit.** Brewer's example is the cash machine. Cut off from the bank, it does not know your balance. It may still pay out up to a fixed amount. The bank accepts a small, known risk.
- **Use your own share.** Give each side a quota in advance: Lisbon may sell 60 seats alone, and Tokyo 40. As long as the quota lasts, no conversation is needed, with or without a partition. When Tokyo's share is empty, it must ask or refuse, although Lisbon may still have seats.

The last one deserves attention. It does not break the theorem. It changes the *problem*, so that most operations no longer need to know about the other side.

**3. Recover.** The two histories must become one, and every broken promise must be handled:

- **Merge** what can be merged. Two sets of added items become one set.
- **Pick a winner** where only one can stay, and *record the loser*. In `partition.py` the loser vanished in silence. It should have become an entry in a list, for a person or a program to deal with.
- **Compensate**: refund, apologise, offer another seat.

This needs a log of what was done during the partition. The final *values* are not enough. If one side says 7 and the other says 5, only the operations tell you whether two items were sold or five.

## Worked example: ten minutes cut off

A shop runs in two regions, with the majority of the database nodes in the first. 500 orders arrive per minute, 30% of them in the second region. The link breaks for ten minutes. What should the second region do? (All numbers are examples.)

**Placing an order.** 10 × 500 × 0.3 = 1,500 orders are at stake.

- *Refuse.* With an average margin of €8 per order, that loses up to 1,500 × 8 = **€12,000**, if nobody comes back later.
- *Accept.* The risk is selling items that are gone. The team looks at past data: about 0.4% of the orders in ten minutes are for the last pieces of something. That makes 1,500 × 0.004 = 6 orders. Each costs an apology and a voucher, say €50: 6 × 50 = **€300**.

€300 against €12,000. Accept, with the wording "we have received your order", and check the stock after recovery.

**Now a limited sneaker drop**: 200 pairs, and all demand on one item. Nearly every order in the second region could be a conflict. The estimate of 0.4% does not apply. Give each region a quota of pairs before the sale starts.

**Changing a password.** Accepting it in one region while the old one still works in the other is a security problem. How many people change their password in ten minutes? A few. Refuse.

**Registering a username.** Two people could take the same name, and a name cannot be split later. Refuse, or reserve it as "pending".

**Showing the catalogue.** Answer from the local copy. A price that is ten minutes old is normal in this business anyway.

One company, one database, one partition, and five different answers. That is why a label with two letters for a product, or for a database, tells you so little.

The method in short: for each operation, estimate **what refusing costs** and **what a wrong answer costs, and whether it can be repaired**. If wrong answers are rare and repairable, accept. If they cannot be undone, refuse.

## Trade-offs

| During a partition | Gains | Costs |
|---|---|---|
| Refuse on the minority side | No conflicts; the code stays simple | Users there are turned away; it needs a majority somewhere |
| Answer from the local copy | Everyone is served | Conflicts, merge rules, apologies |
| Quotas for each side | No conversation, no conflicts | Unused shares; only for things you can divide |

| When all is well | Gains | Costs |
|---|---|---|
| Wait for a majority | No stale answers with the right protocol | A trip for each operation; slower at the 99th percentile |
| Answer locally, copy later | Lowest latency, less load | Stale reads; recent writes lost if the node is lost |

The two decisions are separate, and the second usually affects more people. A partition concerns some users for some minutes. Latency concerns everyone, always.

## In real systems

**DynamoDB global tables** let you choose, and show both sides of PACELC in one product. By default, writes are [copied to other regions asynchronously](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/V2globaltables_HowItWorks.html), and concurrent updates are settled by "last writer wins". The other mode, *multi-Region strong consistency*, copies each change to at least one other region before it answers, and uses exactly three regions. The documentation recommends the first if you want lower latency and can accept older data and the loss of the latest writes, and the second if you need strongly consistent reads across regions. The mode of an existing table cannot be switched in place, so decide early.

**etcd** always chooses consistency for writes. It works [as long as a quorum can be established](https://etcd.io/docs/v3.7/faq/), and its FAQ recommends an odd number of members, so that a partition always leaves one side with a majority. For a store that says which server is the leader, a wrong answer is worse than none.

**Azure Cosmos DB** refers to PACELC [in its own documentation](https://learn.microsoft.com/en-us/azure/cosmos-db/consistency-levels). It says that strong consistency increases write latency, because data must commit across large distances, and reduces availability during failures. These are the E and the P, stated separately.

**Facebook** used a compromise that Brewer [describes](https://www.infoq.com/articles/cap-twelve-years-later-how-the-rules-have-changed/): writes went to a distant master copy, and for 20 seconds afterwards the same user's reads went there too. Then they returned to the nearby copy. Everyone else read nearby all the time. That is EL, with read-your-writes added by a timer. The timer is a guess about replication lag, so it can fail.

## Common mistakes

**Treating P as optional.** "We chose C and A" means "we have not decided what happens when the link breaks".

**Quoting CAP to defend weak consistency on a healthy network.** The honest reasons are latency, load and cost. Say them, with numbers.

**Confusing CAP availability with uptime.** A five-node cluster that refuses requests on a cut-off node can have better uptime than any single server.

**Choosing once for the whole product.** Payments, catalogues and usernames have different answers.

**Letting the timeout decide in silence.** Many programs catch the timeout and continue with a default value. That *is* the choice of A, made by accident, by whoever wrote the `except` block.

**Planning the partition and not the recovery.** The hour after the link returns is when conflicts appear, and when copying all missing changes puts a heavy load on the network.

**Using exactly two regions and expecting a majority.** With two equal halves, neither side has more than half. Either one side is special, or a third place must hold a vote.

## Exercises

### 1. Correct the sentence

What is wrong with each? (a) "We use a CP database, so if the network breaks, the database is down." (b) "Our database is ACID, so it is C in CAP." (c) "We run on a single server, so we have beaten CAP." (d) "Because of CAP, our cache must be eventually consistent."

<details><summary>Solution</summary>

- (a) Only nodes without a majority refuse. Clients that reach the majority side are served as usual.
- (b) Two different Cs. ACID's is about your own rules; CAP's is linearizability of a value across copies. An ACID database with an asynchronous follower serves stale reads from that follower.
- (c) CAP is about copies that communicate. With one server the theorem says nothing. The server is a single point of failure.
- (d) CAP restricts only what happens in a partition. A cache is stale because asking the source every time would cost the latency that the cache was meant to save. That is the E part of PACELC.

</details>

### 2. Extend the proof

Someone proposes five nodes. "With five copies there is always one that knows the answer." Give the partition and the requests that show why the proof still works.

<details><summary>Solution</summary>

Cut {G1, G2} from {G3, G4, G5}. A client writes `v1` at G1, and G1 must confirm it, because it is running. Later a client reads at G3. It has heard nothing, so it answers `v0`, as it would if there had been no write.

There *is* a node that knows the answer. G3 just cannot reach it. For the proof, only the two groups count, not their size.

Mode `C` with five nodes gives up A at G1 and G2: they refuse. The group of three continues.

</details>

### 3. Record the loser

Change `partition.py` so that after healing in mode `A`, the program prints a list of writes that were confirmed and then lost.

<details><summary>Solution</summary>

Keep a log of confirmed writes, and compare it with the result:

```python
# in __init__
self.confirmed = []

# in write, before returning "confirmed"
self.confirmed.append(((count + 1, node), value))

# at the end of heal
winner = self.data["A"]
lost = [value for version, value in self.confirmed
        if version[0] == winner[0][0] and version != winner[0]]
print("           in conflict:", lost)
```

In mode `A` it prints `['Ana']`, and in mode `C` an empty list. The check looks for writes with the *same counter* as the winner. If one side had written twice, this simple test would miss the loser, because its counter would be lower, as with an ordinary overwritten value. Telling "overwritten on purpose" from "written without knowing" needs a better kind of version, and [time, clocks and ordering](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md) builds it.

</details>

### 4. Place the nodes

Your users are in Western Europe (80%) and Southeast Asia (20%). A small set of settings must be linearizable, and three nodes hold them. Using the round trips in `latency.py`, compare three nearby European regions with one node on each of three continents. Consider latency, and what each survives.

<details><summary>Solution</summary>

**Three in Europe.** A majority costs 11 to 12 ms per trip. European users see almost no delay. Users in Asia first need to reach Europe: 169 ms, plus about 12. It survives the loss of one region. If Asia is cut off from Europe, Asian users have no access to the settings.

**Three continents.** From Europe, a majority costs 85 ms, seven times as much, for the 80%. From Asia it costs 169 ms, hardly better than before. It survives the loss of a whole continent.

For most products the first is better, with a copy in Asia for reads that may be stale. The second is worth its price if the settings must stay writable when all European regions are lost. Spreading voting nodes evenly over the map looks fair, and usually makes everybody wait.

</details>

### 5. Write the partition plan

A chat application has servers in two regions. Users in both take part in the same groups. For a partition of 30 minutes, decide what happens to: sending a message, reading a group, removing someone from a group, and starting a paid subscription. Include recovery.

<details><summary>Solution</summary>

- **Send.** Accept, and show it at once in the sender's region. Messages are added and never changed, so both histories can be merged. Keep causal order, so that an answer never appears without its question. Mark a message "sent", and "delivered" only when it has really arrived.
- **Read.** Answer locally, with a note: "some messages may be delayed".
- **Remove a member.** The hard one. If it applies only on one side, the removed person can go on reading on the other. For ordinary groups, accept it and apply it everywhere at recovery. For groups with sensitive content, tell the administrator that it is not yet effective everywhere, and do not claim more.
- **Subscription.** Payment goes through an outside provider and can be recorded with an [idempotency key](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md#idempotency-keys). Refusing for 30 minutes loses little. Accept "pending" if you like.
- **Recovery.** Exchange the missing messages, sort them by causal order, and apply removals. Send the backlog at a limited speed, so that 30 minutes of messages do not overload the servers. Do not send 30 minutes of notifications at once.

</details>

## Check your understanding

```quiz
? In the CAP theorem, what does "available" mean?
- The service has at least 99.9% uptime over a year :: That is a measurement. CAP's definition is a property of the algorithm.
- At least one node in the cluster can answer :: The definition demands more: each node that has not failed.
+ Every node that has not failed answers :: Right. There is no time limit, and no exception for nodes that are cut off.
- Requests are answered within the client's timeout :: The definition contains no time limit, which is one of its weak points.
@ CAP definitions

? What is the key step in the proof?
+ A cut-off node cannot know if a write has happened :: Yes. It must act the same in both, and in one of them that is wrong.
- Two nodes can never process the same request at exactly the same moment :: Timing at the nodes plays no part.
- The write is slower than the read, so the read overtakes it :: The write finishes before the read begins.
- A majority of nodes may crash during the partition :: No node crashes in the proof.
! What does G2 know in each of the two worlds?
@ CAP proof

? A team says their two-region database is "CA". What does this tell you?
- It keeps both regions linearizable and writable during a partition :: The theorem says that this is impossible.
- It has a single primary, so partitions do not matter :: A region cut off from the primary still has to refuse or serve old data.
- It uses asynchronous replication :: The label says nothing about this, and stale reads would not be C.
+ Nobody has decided what it does in a partition :: Right. When the link breaks, it will give up one of the two, planned or not.
@ CAP myths

? A primary with an asynchronous follower serves writes at the primary and some reads at the follower. How do you classify it?
- CP, because it has a single primary :: Reads from the follower can be stale, so it is not linearizable.
+ Neither C nor A in CAP's sense :: Yes. The follower gives old values, and cannot accept writes when it is cut off.
- AP, because the follower still answers reads :: Every request must be answered, and writes are not.
- CA, because it has both in normal operation :: Reads from the follower are not linearizable even then.
@ CAP myths

? During a partition, a five-node cluster splits into three and two. It uses majorities. What do clients see?
- All clients get errors until the network heals :: The three nodes form a majority and continue.
- All clients are served, and conflicts are merged later :: The two nodes cannot reach a majority, so they refuse.
+ Only clients that reach the three are served :: Right. Giving up A means some nodes refuse, not that all do.
- Clients are served, but only for reads :: On the larger side, writes work too.
@ partition behaviour

? Why do many replicated databases return stale data on a perfectly healthy network?
- CAP forces them to choose availability over consistency :: Without a partition, CAP demands no choice.
- Linearizability is impossible with more than two copies :: It is possible, and costs communication.
- The network loses a small share of all messages :: Lost messages are sent again. This is not the main reason.
+ Asking other copies would cost a round trip :: Yes. This is the "else" part of PACELC: latency against consistency.
@ PACELC

? A configuration waits for a majority of nodes on every read and write, and refuses if it cannot reach one. What is it in PACELC terms?
+ PC/EC :: Right. It refuses in a partition and pays with latency otherwise.
- PA/EC :: It would have to answer on the minority side as well.
- PC/EL :: Waiting for a majority on each operation is the opposite of choosing latency.
- PA/EL :: That describes answering from the nearest copy in all conditions.
@ PACELC

? An online shop keeps a flash sale running in two regions. During a partition, neither side may sell more than exists, and neither may stop selling. How can you get close to both?
% Design challenge
! Can you arrange things before the partition so that most sales need no conversation?
= Divide the stock **in advance**: each region gets a quota it may sell alone. A sale only touches the local share, so there is no conflict and no waiting, with or without a partition. When a share runs low and the link works, move some stock over in an atomic step.

The theorem still holds. A region with an empty share must refuse, although the other side may have stock left. So size the shares by expected demand, and perhaps keep a small reserve that needs coordination.
@ partition planning

? A colleague wants to use weak consistency for a service whose three nodes are in one data center, "because of CAP". What do you answer?
% Scenario
= CAP asks for a choice **only during a partition**. For normal operation the argument is **latency**, and inside one data center a round trip takes well under a millisecond, so waiting for a majority costs little.

Partitions inside a data center are possible, though, so the choice must still be made: what should a node do when it is cut off? With three nodes and a majority rule, one isolated node refuses, and the other two serve everyone who can reach them. If clients can switch nodes, few will notice.

Weak consistency may still be right for reasons such as read load. Then those reasons should be stated and measured.
@ PACELC
```

## Summary

- **CAP**: when nodes cannot exchange messages, a system cannot guarantee both **linearizability** and a **response from every running node**. The proof: a cut-off node cannot tell whether a write has happened.
- **P is not a choice.** The choice between C and A arises during a partition, or more exactly during a timeout. Otherwise you can have both.
- "CA" avoids the question. **CP and AP describe an operation with its settings**, not a product, and many good systems are neither.
- CAP ignores latency, crashes, transactions and everything between the extremes. Weaker models such as causal consistency survive a partition.
- **PACELC** adds the everyday choice: *else*, latency or consistency. Distance sets the price.
- Decide for each operation: what does refusing cost, what does a wrong answer cost, and can it be repaired? Quotas, limits and "pending" lie in between. Plan the recovery.

The word *majority* came up again and again: a node may act if it reaches more than half. Why more than half? Could a write go to fewer nodes if reads ask more of them? And does that really give linearizability, as many people claim? These are the questions of [quorums and leaderless replication](https://sanoy24.github.io/system-design-academy-site/quorums/index.md), where you will also cut a real cluster in two.

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can define C, A and P as the theorem uses them, and say how each differs from everyday use
I can give the proof with two worlds that one node cannot tell apart
I can explain why "pick two of three" and "CA system" mislead
I can describe an operation's behaviour in a partition without the labels CP and AP
I can name four things that the CAP theorem does not cover
I can classify a configuration with PACELC and estimate the cost of its "else" branch
I can plan notice, limited mode and recovery for the operations of a product
I ran both programs and can explain each line of their output
```
