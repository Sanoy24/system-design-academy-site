> [!KEY] The key idea
> A requirement helps only when it can be checked: a number, the conditions it holds under, and a way to measure it.

A school district asks you for a website where students can see their exam results. "It's simple," they say. "Log in, see your grades." You could build that in an afternoon.

On results morning, tens of thousands of students press the button in the same few minutes. Some of them are refreshing again and again. One parent finds that changing a number in the address bar shows another child's grades. The head of the district wants to know why the site "doesn't work", although it does exactly what was asked: you can log in, and you can see grades.

What went wrong was not in the code. It was in the question. Nobody wrote down how many students, how fast, how private, or how important it is that the page is up at nine o'clock. Those unwritten sentences decide the design far more than "see your grades" does.

## What you will learn

By the end you should be able to:

- Separate what a system must do from how well it must do it, and from what you are not free to choose.
- Turn a wish such as "it should be fast" into a statement that can be tested.
- Name the common quality attributes and say which ones pull against each other.
- Ask the questions that uncover requirements nobody mentioned.
- Explain how changing one requirement or constraint changes the design.

You need [chapter 1.1](#/what-is-system-design). Chapter 1.2 is useful for the worked example.

## Ordering a house

Suppose you ask a builder for a house.

Some of what you say is about **what is in it**: three bedrooms, a kitchen, a room to work in. Some is about **how good it must be**: warm in winter without a huge bill, quiet although the road is busy, safe for a child. And some things are not yours to decide at all: the plot is 8 metres wide, the local rules allow two floors, you have a fixed sum of money, and you want to move in by September.

A builder who hears only the first list can deliver three bedrooms and a kitchen in a freezing, noisy house that costs double. Every room you asked for would be there.

The comparison has two limits. A house cannot be copied to a thousand families overnight, but software can go from ten users to a million, so numbers that did not matter suddenly do. And you can walk through a half-built house and feel that it is cold. Nothing about a half-built website tells you it will fail under load on results morning. Somebody has to write that down and test it.

## Three kinds of sentence

A **requirement** is a statement of something the system must satisfy. It helps to sort what you hear into three kinds.

### Functional requirements

A **functional requirement** says what the system does: a behaviour you can see, usually an action by someone and its result. For the results site:

- A student can sign in and see their own results.
- A teacher can correct a grade before results are published.
- The district can publish all results at a chosen time.

You test a functional requirement by doing the thing and checking the outcome. It is either there or not.

Good functional requirements also say what must **not** happen and what happens at the edges. "A student sees their own results and nobody else's." "Before 09:00 the page says results are not yet out." The missing edge cases are where most surprises live.

### Non-functional requirements

A **non-functional requirement** says how well the system must do its job: how fast, for how many, how reliably, how securely. The name is unhelpful, since a system that fails them does not function. Think of it as "quality requirement".

"The site should be fast" is not yet a requirement. Two people can disagree for ever about whether it has been met. A non-functional requirement should be **measurable**, which takes three parts:

| Part | Question it answers | Example |
|---|---|---|
| A number | How much is enough? | within 2 seconds, for 95 of every 100 requests |
| The conditions | Under what circumstances? | on results day, at up to 720 requests per second |
| How it is measured | Who observes, and where? | from the request leaving a test client to the last byte of the page arriving |

Put together: *"On results day, at up to 720 requests per second, 95 of every 100 result pages arrive within 2 seconds, measured by a load-testing client outside our network."*

Each part matters. Drop the number and there is nothing to check. Drop the conditions and you can "pass" by testing with one user at midnight. Drop the measurement and the server team may report 40 ms, timed inside the server, while students wait 9 seconds in a queue before their request is even read.

Why "95 of every 100" and not an average? Because an average can look healthy while some users have a dreadful time. Chapter 1.4 shows exactly how, and calls this figure the **95th percentile**.

### Constraints

A **constraint** is a limit on the design that you are given and not free to trade away. It is not something the system does, and not a quality you can have more or less of. Examples:

- **Money:** the district can spend a fixed amount a year on running the site.
- **Time:** results are published on a date that is already printed in every school's calendar.
- **People:** one part-time developer will look after it, and nobody is on call at night.
- **Existing systems:** grades come from an old records system that can only export a file, once a night.
- **Law and policy:** pupils' data may be restricted in where it can be stored and who can see it. Ask; do not guess.

An **architectural constraint** is one that limits the shape of the system itself, such as "it must run on the district's own servers" or "it must use the existing sign-in service". Constraints feel like bad news, but they are useful: each one removes options you would otherwise have had to compare. "Grades arrive as a file the night before" tells you that nothing needs to be calculated on results morning, which, as you will see, is a gift.

Distinguish a real constraint from a habit. "We have always used this database" may be a preference. Ask what happens if it is broken. If someone can simply agree to it, it is negotiable.

```mermaid
flowchart TB
  F["Functional requirements<br/>what it does"] --> D["Design choices"]
  N["Non-functional requirements<br/>how well"] --> D
  C["Constraints<br/>what is fixed"] --> D
  D --> T["Tests and measurements"]
  T -->|"not met: change the design<br/>or renegotiate"| D
```

1. The three kinds of sentence all feed the design.
2. Functional requirements mostly decide which parts must exist: a sign-in, a results page, a publishing step.
3. Non-functional requirements mostly decide how those parts are built and how many there are.
4. Constraints rule some designs out before they are considered.
5. The design is tested against the numbers. When a test fails, you change the design, or go back and ask whether the number or the constraint was right.

That last arrow is important. Requirements are not handed down once. They are proposals that meet costs and get adjusted, openly.

## Quality attributes

A **quality attribute** is a property that says how good a system is, as opposed to what it does: speed, availability, security and so on. A non-functional requirement is a quality attribute made measurable.

There is a standard list, so you need not invent one. The product quality model in [ISO/IEC 25010](https://iso25000.com/index.php/en/iso-25000-standards/iso-25010) names nine characteristics, among them performance efficiency, reliability, security, maintainability and safety, each split into smaller ones. These are the ones you will meet most in this course:

| Attribute | The question | A measurable form | Studied in |
|---|---|---|---|
| Performance | How quickly, and how much? | 95 of 100 pages within 2 s at 720 requests/s | 1.4 |
| Scalability | Can it cope with growth? | handles 3 times this year's students by adding machines | 1.5 |
| Availability | Is it working when wanted? | up from 09:00 to 17:00 on results day, with at most 5 minutes of interruption | 1.6 |
| Durability | Is saved data still there? | a saved grade correction survives the loss of any one machine | later parts |
| Security | Who can see and change what? | no request returns another student's results | Part 9 |
| Maintainability | How hard is change? | a new subject is added by changing data, not code | 1.7 |
| Cost | What does it spend? | under the agreed yearly budget | 1.5 and later |

Note the security row. It has no "95 of 100". Some requirements are **absolute**: showing a child's grades to a stranger once is once too often. You cannot measure that by sampling, so you make it testable another way: for every path that returns results, an automated test asks for someone else's and must be refused.

### Attributes pull against each other

You cannot have the most of everything, because getting more of one often costs another.

| Wanting more... | Tends to cost | Why |
|---|---|---|
| Speed, by keeping copies of data nearby | Freshness | A copy may be out of date after a correction |
| Security, by checking more on every request | Speed and ease of use | Each check takes time or asks the user for something |
| Availability, by running spare machines | Money and complexity | Spares must be paid for, updated and kept in step |
| Flexibility for future features | Simplicity today | Code for cases that may never come must still be read and tested |

So the honest question is never "do you want it secure and fast and cheap?" Everyone says yes. It is "which would you give up first?" For the results site, privacy is absolute, being up on the morning matters a lot, and a correction taking a few minutes to appear is probably acceptable. Those three answers already rule designs in and out. Chapter 1.7 is about making such choices and recording why.

## Finding the requirements nobody said

People describe the normal day. You have to ask about the others. These questions work on almost any system:

1. **Who uses it, and how many at once?** At the busiest moment, not on average.
2. **What grows?** Users, data, or both, and how fast?
3. **What is the worst thing that could happen?** Lost data, wrong data, leaked data, or being unavailable? Put them in order.
4. **When must it work?** Is there a day or an hour when failure is far worse than usual?
5. **What happens if it is slow or down?** Do people wait, phone someone, or lose money?
6. **How fresh must data be?** Instantly, within a minute, by tomorrow?
7. **What is already fixed?** Budget, date, people, systems it must work with, rules it must obey.
8. **What is out of scope?** Saying "not this year" is a decision worth writing down.

When nobody knows a number, do not leave a blank. Propose one, label it as an **assumption**, and say what would change if it were wrong. "I am assuming 80% of students check in the first ten minutes" is something a head teacher can correct. "The site will scale" is not.

## A requirement you can run

A measurable requirement can be turned into a program that answers PASS or FAIL. Here is a small one. The requirement is: *with every result loaded, 95 of 100 lookups finish within 1 millisecond*. It tries two ways of finding a student. Save it as `check_requirement.py`:

```python
import random
import time

# Requirement: with every result loaded, 95 of 100 lookups
# finish within 1 millisecond.
LIMIT_MS = 1.0
NEEDED = 95

def by_scan(results, index, student):
    for number, grade in results:   # look at one after another
        if number == student:
            return grade

def by_index(results, index, student):
    return index[student]           # jump straight to the right one

for students in (2_000, 200_000):
    results = [(number, "B") for number in range(students)]
    index = dict(results)
    random.seed(1)                  # same students every run
    wanted = [random.randrange(students) for _ in range(100)]

    for find in (by_scan, by_index):
        times = []
        for student in wanted:
            start = time.perf_counter()
            find(results, index, student)
            times.append((time.perf_counter() - start) * 1000)
        within = sum(t <= LIMIT_MS for t in times)
        verdict = "PASS" if within >= NEEDED else "FAIL"
        print(f"{students:7,} results, {find.__name__:8}: "
              f"{within:3} of 100 in {LIMIT_MS} ms, "
              f"slowest {max(times):.3f} ms  {verdict}")
```

`results` is a list of pairs. `index` is a Python dictionary, which finds an entry by its key without looking through the others, much like a database index. One run on a Windows 11 laptop with Python 3.13:

```text
  2,000 results, by_scan : 100 of 100 in 1.0 ms, slowest 0.102 ms  PASS
  2,000 results, by_index: 100 of 100 in 1.0 ms, slowest 0.002 ms  PASS
200,000 results, by_scan :  11 of 100 in 1.0 ms, slowest 9.837 ms  FAIL
200,000 results, by_index: 100 of 100 in 1.0 ms, slowest 0.004 ms  PASS
```

Your times will differ, and on a much faster or slower machine even the counts may.

The third line is the lesson. The scan is not a bug. It is correct, and with 2,000 results it passes easily. With 200,000 it fails, although not one line changed. **A requirement without its conditions would have been passed by code that cannot meet it.** A developer testing with a few rows would never know.

This check is deliberately narrow. It times one function, alone, on one machine. It says nothing about the network, a database, or thousands of users arriving together. A real test of the 2-second requirement uses a load-testing tool that sends requests to the whole running system at the stated rate.

## Worked example: results morning

Now write the requirements properly and let them shape the design. Every number below is an assumption to confirm with the district.

**Facts and assumptions.** 60,000 students. Results are published at 09:00. Assume 80% check within the first ten minutes, and that checking takes 3 requests each (open the page, sign in, view). Assume the busiest second is 3 times the average.

**The load.** 60,000 × 0.8 = 48,000 students, × 3 = 144,000 requests. Over 600 seconds that is **240 requests a second** on average, and **720** at the peak.

**The requirements.**

| Kind | Statement |
|---|---|
| Functional | A signed-in student sees their own results, from 09:00 on results day |
| Functional | Before 09:00 no request returns any result |
| Non-functional, performance | At up to 720 requests/s, 95 of 100 pages arrive within 2 s, measured by a test client outside the network |
| Non-functional, security | No request returns another student's results, checked by automated tests on every release |
| Non-functional, correctness | Every published grade matches the records export, checked by comparing all of them before 09:00 |
| Constraint | Grades arrive as a file at 22:00 the night before |
| Constraint | One part-time developer, and a small fixed budget |

**Let them design it.** Suppose building a page from the database costs 50 ms of computing. From chapter 1.2, 720 requests × 0.05 s = **36 cores** busy at the peak. That is a lot of machinery for one part-time developer to run for one morning a year.

Now use the constraint. The grades are known at 22:00, so every student's page can be prepared overnight. Serving a ready page after checking who is asking might cost 5 ms: 720 × 0.005 = **3.6 cores**. One 8-core server would be about 45% busy.

A second idea uses negotiation. If the district publishes to four year groups, 15 minutes apart, each wave is a quarter of the load: **60 a second** on average and 180 at the peak. That is a change to a requirement that costs no money at all. The district may well say no, since students talk to each other across year groups. That is their decision, made knowing the price.

The result: pages prepared the night before, one server doing sign-in and serving them (with a second ready if the district cannot accept a failure that morning, see chapter 1.6), and a load test at 720 requests a second the week before. A different set of sentences, such as "teachers correct grades live and students must see it within a second", would have ruled out preparing pages overnight and produced a different system.

## In real systems

Amazon's 2007 paper on **Dynamo**, a storage system it built for services such as the shopping cart, [begins with its requirements](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf), and they are a good model:

- A **functional** one: read and write a small item found by its key, with no operations spanning several items.
- A **measurable quality** one: the paper's example of an agreement between services is a response within 300 ms for 99.9% of requests at a peak of 500 requests a second. It has a number, a share of requests and a load.
- A **trade-off**, stated openly: the shopping cart must accept changes even while servers and networks are failing, so the designers chose to sort out conflicting versions later, when data is read.
- A **constraint**: run on ordinary, inexpensive hardware.
- An **assumption** written down: it serves only Amazon's internal services in a trusted environment, so it had no requirement to check who was asking.

That last line matters. Copying Dynamo's design into a public service would copy a system built on the assumption that nobody is hostile.

## Common mistakes

**Adjectives as requirements.** "Fast", "secure", "user friendly" and "scalable" cannot be tested. Ask what measurement would settle an argument about them.

**Numbers without conditions.** "Responds in 200 ms" for how many users, with how much data?

**Inventing precision.** "99.999%" sounds serious. Each extra demand costs money, so ask what goes wrong at a lower number before writing a higher one.

**Smuggling in the solution.** "The system must use a cache" is a design choice. The requirement is the speed the cache was meant to deliver. Keep it as a constraint only if it truly is fixed.

**Listing only the happy path.** Ask what happens before publication, after a correction, with a forgotten password, when the export file is broken.

**Writing them once.** Requirements change. Keep them where the team reads them, and mark which numbers are still assumptions.

## Exercises

### 1. Sort the sentences

For an online pharmacy, classify each as functional, non-functional or constraint: (a) Customers can upload a prescription. (b) The search page appears within 1 second for 95 of 100 searches at 50 searches a second. (c) Payments must go through the payment company the business already has a contract with. (d) A pharmacist can reject a prescription with a reason.

<details><summary>Solution</summary>

- **(a) Functional.** A behaviour you can try.
- **(b) Non-functional.** It says how well, with a number, a share and a load. To be complete it should also say where the second is measured.
- **(c) Constraint.** It is fixed, and it limits the design.
- **(d) Functional.** An action and its result, including what happens on the unhappy path.

</details>

### 2. Repair the wish

Rewrite "the chat should deliver messages quickly and never lose them" as measurable requirements.

<details><summary>Solution</summary>

One possible answer:

- *Speed:* "With 10,000 users connected and 500 messages sent per second, 99 of 100 messages reach an online recipient within 1 second, measured from the sender's device sending to the recipient's device receiving."
- *Not losing:* "Once the sender is shown 'sent', the message reaches the recipient even if any one server fails. Tested by stopping servers during a load test and comparing what was acknowledged with what arrived."

"Never" needed a boundary. What if the whole data centre burns, or the message is still on the sender's phone? Saying at which moment the promise starts ("once shown as sent") and which failures it covers is what makes it testable. Your numbers may differ; having all three parts is the point.

</details>

### 3. Compute the load

A city's bus company lets riders renew yearly passes online. 90,000 passes expire on 31 December. Assume 30% of holders renew on that last day, each renewal takes 5 requests, and the busiest hour has 20% of the day's traffic. What are the average request rate over the busiest hour and over the whole day? Which would you write in the requirement?

<details><summary>Solution</summary>

Renewals that day: 90,000 × 0.3 = 27,000. Requests: × 5 = 135,000.

Over the whole day: 135,000 ÷ 86,400 s = **about 1.6 a second**. In the busiest hour: 20% of 135,000 = 27,000 requests ÷ 3,600 s = **7.5 a second**.

Use the busy hour, and add a margin for bursts within it, since a system sized for the daily average fails exactly when it is needed. Even so this is a small load. The harder requirements here are probably that money is never taken twice and that a paid pass is never lost.

</details>

### 4. Change a constraint

In the results example, suppose the records system could only deliver the grades at 08:55, five minutes before publication. What breaks, and what are two ways out?

<details><summary>Solution</summary>

Preparing pages overnight is impossible. You have 300 seconds to prepare 60,000 pages. At 50 ms each that is 3,000 seconds of computing, so one core is far too slow: you need at least 3,000 ÷ 300 = **10 cores** working on it, with no room for a mistake or a rerun.

Ways out: (1) **Renegotiate the constraint:** ask for the file earlier, or ask to publish at 10:00. Often the cheapest fix is a conversation. (2) **Change the design:** make preparation faster or spread it over more machines, or prepare the unchanging parts of each page in advance and fill in only the grades when asked. That costs more work and more risk on the worst possible morning.

</details>

### 5. Interview the client

A friend says: "Build me an app where my gym members book classes." Write five questions you would ask, and for each say what design decision the answer could change.

<details><summary>Solution</summary>

Examples:

1. *How many members, and when do bookings open?* If everyone books at the moment a week opens, the peak is far above the average and decides the size of the system.
2. *Can a class be overbooked, even once?* If not, checking and booking must be one step in one place.
3. *Must it work at the gym when the internet is down?* That would mean something running on the premises, or a paper fallback.
4. *Do you already use membership or payment software?* That is a constraint and decides where member data lives.
5. *Who fixes it, and what may it cost a month?* With no technical person, fewer parts beat a cleverer design, and a bought product may beat building.

A good question is one whose answer would make you design something different. If every answer leads to the same design, you did not need to ask.

</details>

## Check your understanding

```quiz
? Which of these is a functional requirement?
- Search results appear within one second at peak load :: This says how well searching must work, so it is a non-functional requirement.
- The service has to run on the company's own existing servers :: This limits the design and is not a behaviour, so it is a constraint.
+ A member can cancel a booking up to an hour before class :: Yes. It describes a behaviour and its rule, which you can test by trying it.
- The system should be easy for new developers to change :: This is a quality attribute, not yet made measurable.
@ functional requirements

? "The page loads within 2 seconds." What is most clearly missing?
- The programming language used to build the page :: How it is built is a design choice and is not part of the requirement.
+ The load it must hold at, and where it is timed :: Yes. It has a number, but no conditions and no method of measurement.
- A list of the features that appear on the page itself :: That belongs to the functional requirements.
- The name of the person who asked for the two seconds :: Useful to know, but it does not make the statement testable.
! A measurable requirement has three parts. Which do you see?
@ non-functional requirements

? A team must keep all customer records inside one country because of a legal rule. What is this?
- A functional requirement, since the records are being stored :: It does not describe a behaviour a user performs or sees.
- A quality attribute that can be traded for more speed :: It cannot be traded away, which is what sets it apart.
- An assumption the team is free to drop if costs rise :: An assumption is a guess to be checked. This is a rule that is given.
+ A constraint, since it limits which designs are allowed :: Right. It removes options before any comparison begins.
@ constraints

? The server team reports that pages take 40 ms. Users say they take 8 seconds. What is the likeliest gap in the requirement?
% Debugging
+ It never said where the time is measured or at what load :: Right. Time inside the server leaves out waiting in queues and the network.
- It set a number that was far too strict for a web page :: Both measurements are of the same requirement, so strictness does not explain the gap.
- It should have been written down as a functional requirement instead :: Speed describes how well, so its kind is not the problem.
- It did not say which database the server has to use :: The choice of database does not change what counts as the start and end of the clock.
! Where could a request spend time before the server starts its stopwatch?
@ non-functional requirements

? Which requirement cannot sensibly be met "for 95 of 100 requests"?
- Result pages arrive within two seconds of the request :: A slow page now and then is tolerable, so a share of requests suits speed.
- A search returns its first results within one second :: This is a timing goal, where a share of requests is the usual form.
+ No user can read another's medical record :: Yes. It is absolute: one breach in a hundred, or in a million, is a failure.
- An uploaded photo is processed within thirty seconds :: A small share of slow uploads is acceptable in most products.
@ quality attributes

? A product owner asks for data copies near users to make reads faster. What trade-off should you raise first?
% Architecture analysis
- The copies will make the code run on fewer processor cores :: Holding copies of data does not reduce the number of cores available.
- Faster reads will stop the system from being able to grow :: Serving from copies usually helps growth in reading.
- Users will no longer be able to sign in to their own accounts at all :: Copies of data do not by themselves affect signing in.
+ A copy may show old data for a while after a change is made :: Right. Speed is being bought with freshness, so ask how stale is acceptable.
@ trade-offs

? Nobody can tell you how many users to expect. What is the best thing to do?
% Scenario
- Design for a billion users, so that no number can be wrong :: That buys large cost and complexity against a load that may never come.
+ Estimate it, label it as an assumption, and test its effect :: Yes. Someone can then correct it, and you know what depends on it.
- Leave performance out until real users have arrived :: Some choices are costly to change later, and nothing can be tested without a target.
- Ask for the figure again, and stop all work until it arrives :: The figure may not exist. An estimate lets work continue and can be revised.
@ assumptions

? In the chapter's program, the scan passed with 2,000 results and failed with 200,000. What does this show?
- A scan is always the wrong way to find one item in a list :: With 2,000 results it met the requirement easily.
- The requirement of one millisecond was set far too low :: The dictionary lookup met the same limit at both sizes.
+ A test means little unless it uses the stated conditions :: Right. The same correct code passes or fails depending on the amount of data.
- Python is too slow a language to search so much data :: Searching the same data with the dictionary took a few microseconds.
@ non-functional requirements

? A food bank wants a page showing its opening hours and a list of items it needs this week. A volunteer updates it. Write two functional requirements, one measurable non-functional requirement and one constraint, and say which quality matters most.
% Design challenge
! Who is harmed, and how, if the page is wrong?
= Functional: **visitors can see the opening hours and the needed items; a volunteer can sign in and edit them**, and nobody else can.

Non-functional, for example: **a change saved by a volunteer is visible to visitors within 5 minutes**, checked by editing and reloading from a phone outside the building. Or: the page arrives within 3 seconds for 95 of 100 visits on a mobile connection, at up to 1 visit a second.

Constraint: **no paid developer and almost no budget**, so a ready-made hosted service may be better than building anything.

What matters most is probably **correct, up-to-date information and ease of editing**, because a wrong opening time sends someone to a locked door. Raw speed and huge load matter little. A good answer justifies its choice and marks its numbers as assumptions.
@ quality attributes
```

## Summary

- A **functional requirement** says what the system does. A **non-functional requirement** says how well, and is only useful with a number, its conditions and a way to measure it. A **constraint** is a limit you are given.
- **Quality attributes** such as performance, availability and security compete with each other and with cost. Ask what to give up first.
- People describe the normal day. Ask about the peak, the worst failure, the fixed limits and what is out of scope, and label every guess as an assumption.
- Requirements drive the design and can be renegotiated. Sometimes moving a deadline or a publishing time is better than any engineering.

Next, chapter 1.4 gives you the words and the arithmetic for the performance numbers: latency, throughput, concurrency and percentiles.

## Mastery checklist

```checklist
I can sort a list of statements into functional requirements, non-functional requirements and constraints
I can rewrite "it must be fast" with a number, its conditions and a way of measuring it
I can name five quality attributes and give a pair that pull against each other
I can ask questions that uncover peak load, worst failure and fixed limits
I can turn user counts into requests per second, stating each assumption
I can show how one changed constraint changes a design
I ran check_requirement.py and can explain why the same code passed and then failed
```
