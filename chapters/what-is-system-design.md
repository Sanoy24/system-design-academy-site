> [!KEY] The key idea
> The hard part of a system is its state: what it must remember between requests, where that lives, and what happens when it is lost.

You press Like under a friend's photo, and the number goes from 41 to 42. Your friend, on another phone in another country, now sees 42 too.

It looks like one small action on one screen. But your phone and your friend's phone have never spoken to each other. Something between them received your tap, changed a number, kept it safe, and told everyone who asked. What is that something? How many machines is it? Where exactly does the number 42 live? And what happens to it if someone trips over a power cable?

**System design** is the work of answering those questions on purpose, before the power cable does it for you.

## What you will learn

This chapter gives you the picture that every later chapter adds to: clients, servers, and the data they share. Every large system in this course, from a chat app to a payment service, grows out of it.

By the end you should be able to:

- Say what system design is, and how it differs from writing the code.
- Follow one request from a client to a server and back, and say what each part does.
- Find the **state** in a system, and say what happens to it when a machine stops.
- Explain why adding a second server can break a program that was correct with one.
- Explain why a client that gets no answer cannot know whether its request worked.
- Choose where state should live, and defend the choice.

You need no earlier chapter. You do need to be able to read a short program. The code here is Python, and I explain the parts that are not ordinary Python.

## Start with a café

Imagine a small café with one person behind the counter. You ask for a coffee. The barista makes it and hands it over. You don't know how the machine works, and the barista doesn't know what you will do with the coffee. You only share an agreement: you ask in a certain way, and you get something back.

Now suppose you have a loyalty card scheme: every tenth coffee is free. Where do you keep the count?

- **In the barista's head.** This is instant and costs nothing. But when the barista goes home, the count goes too. And if a second barista starts work, each of them remembers different coffees.
- **In a notebook under the counter.** Slower, because someone has to look you up and write in it. But any barista can use it, and it is still there tomorrow.
- **On a card in your pocket.** The café keeps nothing. But you can lose the card, and nothing stops you from adding a few stamps at home.

Nobody would call this computer science, yet it is a real design decision with real consequences. The coffee is the same in all three cafés. What differs is where the memory lives, and therefore what can go wrong.

Keep the three options in mind. We will meet each of them again as software.

The comparison has one weak point: baristas can see each other and talk. Two computers cannot. Everything one machine knows about another arrives in a message, and messages can be late or lost.

## The three parts: clients, servers and state

### Client and server

A **client** is a program that asks for something. A **server** is a program that waits to be asked, does some work, and answers. The question is a **request** and the answer is a **response**.

These are roles, not kinds of machine. The app on your phone is a client. When it asks a server for a photo, and that server asks a database for the photo's details, then for that second question the server is the client. The word "server" is also used for the machine that runs the program. When the difference matters, I will say which one I mean.

Why split the work at all? Why not let each phone do everything itself?

- **Sharing.** Your friend must see your like. Two phones that are rarely on, and rarely reachable, are a poor place to keep a number that thousands of people need. A machine that is always on, at a known address, is a better one.
- **Trust.** A program on someone's phone is under that person's control. They can change it. A rule such as "one like per person" has to be checked somewhere the user cannot edit.
- **Change.** A company can fix its own servers in minutes. It cannot make a million people update an app today.

The split has a price. Every question now has to travel, which takes time, and the journey can fail. Much of this course is about paying that price well.

### State

**State** is everything a system has to remember from one request to the next. The like count is state. So are your account, the items in your basket, and whether you are logged in.

A calculation such as "convert 5 miles to kilometres" needs no state: the request contains everything, and the same question always gets the same answer. "What is the like count?" is different. The answer depends on what happened before.

That makes state the hard part of a system. If a program that keeps no state stops, you start another copy, and nobody can tell the difference. If a program that holds the only copy of something stops, that something is gone.

Where can a server keep state? Broadly, in two places:

- **Memory** (RAM) is fast, and private to one running program. When the program stops, its memory is wiped.
- **Disk** is slower, but what is written there stays when the program stops or the power goes off.

A **database** is a program whose whole job is to look after state: it saves data to disk, finds it again quickly, and keeps it correct when many requests arrive at once. State that survives a restart is called **durable**.

## How a software system is structured

Put these parts together and you have the shape of most web systems:

```mermaid
flowchart LR
  C["Client<br/>phone or browser"] -->|1. request| S["Application server<br/>runs your code"]
  S -->|2. query| D[("Database<br/>keeps the state")]
  D -->|3. result| S
  S -->|4. response| C
```

1. The client sends a request: "add a like to photo 7".
2. The application server checks that the request makes sense and is allowed. It does not keep the count, so it sends a **query**, which is a request to a database.
3. The database changes the number, saves it, and returns the new value.
4. The server turns that value into a response, and the client draws it on the screen.

Notice what is missing: there is no arrow from the client to the database. If phones could talk to the database directly, every phone would need its password, and anyone who took their app apart could set the count to a million. The server in the middle is where the rules are enforced.

### Three jobs, three layers

The parts line up with three jobs that nearly every system has:

| Layer | Its job | In the like button |
|---|---|---|
| Presentation | Show things, and accept input | The heart icon and the number |
| Logic | Decide what is allowed and what happens | "One like per person" |
| Data | Remember, and find again | The stored count |

Keeping the jobs apart limits how far a change spreads. You can redraw the heart without touching the database. You can add a rule once, on the server, and every client follows it.

Layers describe how the *code* is divided. They do not have to be separate machines. All three can run on one laptop, and while you are developing they usually do. Deciding which parts deserve a machine of their own is a separate question, and "not yet" is often a good answer.

### Boxes, arrows and promises

You can describe any system, of any size, by asking three things:

- **What are the parts, and what is each one responsible for?** If you cannot say a part's job in one sentence, it probably has too many.
- **How do they talk?** Which part asks, which answers, and what does a request look like? That agreement is called an **interface**. As long as it holds, either side can be rewritten without the other noticing.
- **What does each part promise, and what happens when it breaks the promise?** The database promises that a saved number stays saved. The network, as you are about to see, promises very little.

So here is a fuller definition. **System design is choosing the parts of a system, their responsibilities, and the ways they communicate, so that the whole does what people need, under the load and the failures it will really meet, at a cost you can accept.**

Code decides whether one part is correct. Design decides whether correct parts are still correct *together*. Next you will see a program with no bugs in it give wrong answers.

## Watch it work

The simulation below has two clients, a server and a like count. The times it reports are examples: 40 ms (milliseconds, thousandths of a second) for each trip between client and server, 5 ms of work in the server, and a few more for the database. The movement on screen is slowed down so you can follow it, and it is not to scale.

Try these in order. Before each one, say what you expect.

1. With the count in **Server memory** and **1** server, press Like on both clients. Both see a correct count.
2. Turn the server off, then on again, and refresh a client.
3. Choose **2** servers. Press Like a few times on each client, and refresh.
4. Choose **Database** and repeat steps 2 and 3.

<viz-client-server></viz-client-server>

Here is what you should have seen.

**In step 2 the count went back to 0.** The program did nothing wrong. It added one each time it was asked. The only copy of the result was in memory, and memory does not outlive the program.

**In step 3 the two servers disagreed.** Requests are shared out between them, and each counts only the likes that reached it. Refresh twice and you can get two different answers. Again, no line of code is wrong. The code quietly assumed "there is only one of me", and we broke that assumption from the outside.

**In step 4 both problems went away,** because the servers stopped being the place where the count lives. They ask for it every time. Any server can answer any request, and a server that restarts has nothing to recover.

### What did that cost?

Follow the milliseconds. With the count in memory, one like takes:

- 40 ms for the request to arrive
- 5 ms for the server to do its work
- 40 ms for the response to return

That is **85 ms**. With a database, the server's 5 ms is followed by 1 ms to reach the database, 4 ms to save the number, and 1 ms to come back: 40 + 5 + 1 + 4 + 1 + 40 = **91 ms**.

So 6 ms more buys a count that survives restarts and is the same on every server. A person will not notice 6 ms. In this example 80 of the 91 ms are spent travelling between client and server, so if you wanted a faster like button, making the database faster would be the wrong place to start. Working out where the time goes, *before* choosing what to improve, is a habit worth forming now.

## Stateless servers

A server that keeps nothing between requests that a later request depends on is called **stateless**. The system still has state, of course. It has been moved somewhere built to look after it.

```mermaid
flowchart TB
  P["Phone"] --> A["Server 1<br/>no count"]
  L["Laptop"] --> B["Server 2<br/>no count"]
  A --> D[("Database<br/>the one true count")]
  B --> D
```

The phone's request happens to reach Server 1, and the laptop's reaches Server 2. It makes no difference, because both ask the same database. That gives you three useful abilities:

- **Add servers** when there is too much work for one. A new server is useful at once, because there is nothing to copy to it first.
- **Lose a server** without losing data. Requests go to the others.
- **Replace servers** one at a time, so you can release new code while the system keeps running.

The database here is the **source of truth**: the one copy that settles any argument. Other copies may exist. The number on your phone's screen is one, and it may be out of date a second later. That is fine, as long as everyone knows which copy wins.

### What this does not solve

Look at the diagram again and imagine turning off the database. Both servers are healthy, and neither can answer. We did not remove the weak point. We moved it to one place, and gave that place all the responsibility. The same goes for load: every request still reaches the database, so adding servers helps only until the database is the busy part.

This is a fair trade, because one part that needs special care is better than many. But it is a trade. Protecting the database is the subject of a good part of this course.

### Where to keep state: the choices

These are the three cafés again.

| State lives in | Good | Bad | Reasonable for |
|---|---|---|---|
| Server memory (the barista's head) | Fastest, and nothing extra to run | Lost on restart, different on each server | Things you can afford to lose or can work out again |
| A database (the notebook) | Survives restarts, shared by every server | An extra trip, and one more system to run, back up and pay for | Anything people would miss: accounts, orders, messages |
| The client (the card in your pocket) | The server stores nothing | The user can lose it or change it, and other devices do not have it | A theme setting, or an unsent draft |

There is a fourth idea you will hear about: keep state in server memory, but always send the same user to the same server. This is called **sticky sessions**. It hides the disagreement you saw in step 3, because each user always gets the same server's answer. It does not help when that server stops, and it does nothing for state shared between users, such as our count.

None of these is always right. This course keeps your progress in your own browser, the pocket-card choice. It costs you nothing and needs no account, but your progress does not follow you to another device by itself. For this site that is acceptable. For a bank it would be absurd.

## When no answer comes

Go back to the simulation, keep the count in the **Database** with **1** server, and try this:

1. Press Reset, then Like on the phone, then Pause.
2. Press Step until the log says the database has saved the count.
3. Turn Server 1 off, then press Step until the phone gives up.

The phone never got an answer. Now turn the server on and press Refresh on the phone. The like is there.

The phone was told nothing, yet the like was counted. From where the phone stands, three very different stories look exactly the same:

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Server
  Note over C,S: Story 1: the request is lost
  C--xS: add a like
  Note over C,S: Story 2: the server is slow
  C->>S: add a like
  Note over S: still working
  Note over C,S: Story 3: the response is lost
  C->>S: add a like
  Note over S: like is counted
  S--xC: 42 likes
```

- In story 1 the request never arrives, so nothing was counted.
- In story 2 the server is still working. The like may be counted a moment from now.
- In story 3 the like was counted, and only the good news went missing.

In all three, the client sends a request and then hears silence. It cannot wait for ever, so it uses a **timeout**: a limit after which it stops waiting. A timeout tells you that you stopped waiting. It does *not* tell you that the work was not done.

This matters as soon as you decide what to do next. If the client tries again, story 1 ends well, but in story 3 the like is counted twice. An extra like is harmless. An extra bank payment is not. The usual cure is to make repeating a request safe: for example, by storing *who* liked the photo instead of only adding one to a number, so that the second attempt changes nothing. Later chapters cover this properly. For now, remember the shape of the problem, because no amount of careful coding inside one program makes it go away.

## Build it

You can see all of this on your own computer with two short programs and nothing to install except Python 3. Save this as `server.py`:

```python
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer

count = 0                                   # the state: one number in memory

class Likes(BaseHTTPRequestHandler):
    def do_GET(self):                       # GET means "read"
        self.reply(count)

    def do_POST(self):                      # POST means "change something"
        global count
        count += 1
        self.reply(count)

    def reply(self, number):
        body = f"{number} likes".encode()
        self.send_response(200)             # 200 means "it worked"
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

port = int(sys.argv[1])
print(f"Listening on port {port}")
HTTPServer(("127.0.0.1", port), Likes).serve_forever()
```

The parts that may be new:

- **HTTP** is the format browsers and servers use for requests and responses. Python calls `do_GET` or `do_POST` depending on which kind of request arrives.
- `reply` writes a response: a status number, the length of the body so the client knows when it has everything, and then the body itself.
- `127.0.0.1` is an address that always means "this same computer", so nothing leaves your machine.
- A **port** is a number that says which program on a computer a message is for. It lets us run two servers side by side.
- `serve_forever` is what makes this a server: it waits for a request, handles it, and waits again.

And this is `client.py`:

```python
import sys
import time
from urllib.request import Request, urlopen

port, action = sys.argv[1], sys.argv[2]
method = "POST" if action == "like" else "GET"
request = Request(f"http://127.0.0.1:{port}/", method=method)

start = time.perf_counter()
try:
    with urlopen(request, timeout=2) as response:
        print(response.read().decode())
except OSError as error:
    print("No answer:", error)
print(f"{(time.perf_counter() - start) * 1000:.0f} ms")
```

It sends one request, waits at most 2 seconds, and prints the answer and the time taken.

Start two servers, each in its own terminal (use `python3` if your system has no `python`):

```bash
python server.py 8001
python server.py 8002
```

In a third terminal, send some requests. The answers are shown as comments:

```bash
python client.py 8001 like    # 1 likes
python client.py 8001 like    # 2 likes
python client.py 8002 like    # 1 likes
python client.py 8001 read    # 2 likes
```

Three likes were sent, and no server says 3. Now stop the first server with Ctrl+C, start it again, and read: `0 likes`. Those are steps 2 and 3 of the simulation, on a real system.

### Move the state out

Copy `server.py` to `server_db.py`. Add `import sqlite3` at the top, and replace everything from `count = 0` down to the end of `do_POST` with this:

```python
db = sqlite3.connect("likes.db")            # the state: a file on disk
db.execute("CREATE TABLE IF NOT EXISTS photo (likes INTEGER)")
if db.execute("SELECT COUNT(*) FROM photo").fetchone()[0] == 0:
    db.execute("INSERT INTO photo VALUES (0)")
db.commit()

def read_likes():
    return db.execute("SELECT likes FROM photo").fetchone()[0]

class Likes(BaseHTTPRequestHandler):
    def do_GET(self):
        self.reply(read_likes())

    def do_POST(self):
        db.execute("UPDATE photo SET likes = likes + 1")
        number = read_likes()
        db.commit()                         # now it is saved
        self.reply(number)
```

- **SQLite** is a small database that comes with Python and keeps its data in one file, here `likes.db`.
- The first lines create a table with a single row holding 0, unless an earlier run already did.
- `UPDATE ... likes + 1` asks the *database* to do the adding. The server does not read the number, add one, and write it back. If it did, two servers could both read 41 and both write 42, and a like would be lost.
- `commit` makes the change permanent. The server replies only after that. If it replied first and then lost power, it would have promised something it did not do.

Start one copy on port 8003, then another on 8004, both from the same folder. Like through one and read from the other. They agree. Stop both, start one again, and the count is still there.

### What this code leaves out

It is a demonstration, not something to put on the internet. Python's own documentation says `http.server` is not recommended for production. It handles one request at a time, does not check who is asking, and lets anyone like the same photo for ever. The shared SQLite file also works only because both servers are on one computer. Real servers run on different machines, so they use a database that is itself a server and answers over the network, as in the diagrams above.

## Worked example: a clinic's booking page

A clinic asks you to design online booking. It expects 300 bookings a day. A colleague suggests ten servers, "so it scales". Let's reason it out instead.

**How much work is it?** Suppose the busiest hour brings a third of the day's bookings: 100 in an hour, or one every 36 seconds. Suppose each one makes the server work for 50 ms. Then in each 36 seconds the server is busy for 0.05 seconds, about 0.14% of the time. People also browse free times before they book. Even if there are 50 of those requests for every booking, the server is busy about 7% of the time. One modest server is plenty. Ten would sit idle and cost ten times as much.

**What must never be lost?** The bookings. So they go in a database, saved to disk, with backups kept on another machine. A disk can fail too.

**What must always be true?** Two patients must not get the same slot. If two requests both ask "is 10:00 free?", both hear "yes", and both then book it, we have a problem. So checking and booking have to happen as one step, and the database is the place to do it, because every request passes through it.

**What happens when the server stops?** Online booking stops with it. Is that acceptable? This is a question for the clinic, not for you alone. If reception can take phone calls for an hour, one server and a tested way to restore it may be enough. If not, a second server is worth its price. Note the reason: it is there for failure, not for load. And it is easy to add only if the first server is stateless.

The design is one stateless server, one database, and backups. It is small, and each part is there for a reason you can state.

**Now change one fact.** The same page is used for concert tickets, and 50,000 people press the button in the same minute. That is about 833 requests a second. At 50 ms each, about 42 seconds of work arrives *every second*. One server doing one thing at a time falls behind at once and never catches up. Now you need many servers, or much less work per request, and you have to ask whether the one database can keep up.

The screens could be identical. The features are the same. The right design is completely different, because the design follows from the load, the failures and the rules, and not from the feature list.

## In real systems

**Stack Overflow** published its architecture in 2016. On one day in February it served about 209 million HTTP requests, an average of roughly 2,400 a second. The site ran on 11 web servers, with 4 database servers and a small number of machines for caching, search and other special jobs. The authors wrote that they had, by accident, run it on a single web server a few times, and that it worked, though they did not call it a good idea. So most of those servers were there for safety and comfort, not because the load required them. ([Nick Craver's write-up](https://nickcraver.com/blog/2016/02/17/stack-overflow-the-architecture-2016-edition/))

**The Twelve-Factor App**, a widely read guide to building web services, makes stateless servers one of its rules: data that must last belongs in a separate service, typically a database. It gives the reason you have now seen for yourself. A later request will probably reach a different process, and a restart will usually wipe local state. A **process** is one running copy of a program. ([Factor VI](https://12factor.net/processes))

It is still a guideline, not a law. A multiplayer game server often keeps the match in memory, because asking a database many times a second would be too slow, and losing one match in a crash is bearable. A database is a stateful server by definition. The skill is to know which of your parts hold state, and to have chosen it.

## Common mistakes

**Starting with the boxes.** "We need a queue, a cache and Kubernetes" is a list of answers with no question. Start with what the system must do, how much of it, and what must not go wrong. Each part you add must earn its place, because each one is also something that can fail, and that someone has to run.

**Hiding state by accident.** Nobody writes "I will keep state here". It arrives as a global variable, a file saved to the local disk, or an uploaded photo in a temporary folder. It works on your laptop and with one server, and breaks on the day you add the second. To find it, ask: *if this machine were replaced right now, what would we miss?*

**Treating "no answer" as "it failed".** It means "I don't know". A client that forgets this charges people twice.

**Trusting the client.** Checks in the app are a kindness to honest users. The check that counts is on the server.

**Believing that more servers is always faster.** A second server helps if the servers were the busy part. It does nothing for travel time, and nothing for a slow database.

## Exercises

Try each one before opening the solution. They get harder.

### 1. Find the state

A shop's website has: (a) the items in a customer's basket, (b) a function that adds tax to a price, (c) the number of umbrellas left in stock, and (d) the customer's choice of dark theme. Which are state? Where would you keep each one?

<details><summary>Solution</summary>

- **(a) Basket: state.** Usually the database, so it survives a restart and appears on the customer's other devices. Keeping it in the browser is a defensible choice for visitors who are not logged in, as long as you accept that it stays on that device.
- **(b) Tax function: not state.** The same price in gives the same price out. The tax *rate* it uses is data that must be kept somewhere, which is easy to miss.
- **(c) Stock: state, in the database.** It is shared by every customer, and two people must not buy the last umbrella. It can never live in the browser.
- **(d) Theme: state, but unimportant.** The browser is fine. Losing it costs one click.

</details>

### 2. Predict the count

Two servers each keep a like count in memory, both starting at 0. Requests take turns, starting with Server 1. Seven likes arrive. Then Server 2 restarts. Then two more likes arrive, and the turns simply carry on. What does each server say, and how many likes did people really send?

<details><summary>Solution</summary>

Likes 1, 3, 5 and 7 go to Server 1, which says 4. Likes 2, 4 and 6 go to Server 2, which says 3. The restart sets Server 2 back to 0. Server 2 is next in turn, so like 8 makes it 1. Like 9 makes Server 1 say 5.

Server 1 says **5**, Server 2 says **1**, and people sent **9**. Even adding them up gives only 6, because the three likes held by Server 2 are gone. Adding up the servers would fix the disagreement but not the loss.

</details>

### 3. Lose a response

Copy the *memory* version, `server.py`, to `server_slow.py`. Make it count the like and then wait 3 seconds before it replies. The client gives up after 2 seconds. Predict what the client prints, and what a read a few seconds later prints. Then run it.

<details><summary>Solution</summary>

Add `import time` at the top, and one line to `do_POST`:

```python
def do_POST(self):
    global count
    count += 1
    time.sleep(3)
    self.reply(count)
```

The client prints `No answer: timed out`. Wait a moment, then read: `1 likes`. The like was counted, though the client was told nothing. The server may also print a long error when it tries to answer a client that has already gone. That is story 3 from above.

If the client had tried again after its timeout, the count would be 2 for one press of the button.

</details>

### 4. Make a repeated like safe

Change `server_db.py` so that a like carries a user's name, and sending the same like twice counts once. You can take the name from the address: for a request to `http://127.0.0.1:8003/amina`, `self.path` is `"/amina"`.

<details><summary>Solution</summary>

Store who liked the photo, and let the database refuse duplicates. `PRIMARY KEY` tells it that no two rows may have the same name.

```python
db = sqlite3.connect("likers.db")
db.execute("CREATE TABLE IF NOT EXISTS liker (name TEXT PRIMARY KEY)")
db.commit()

def read_likes():
    return db.execute("SELECT COUNT(*) FROM liker").fetchone()[0]

class Likes(BaseHTTPRequestHandler):
    def do_GET(self):
        self.reply(read_likes())

    def do_POST(self):
        name = self.path.strip("/")
        db.execute("INSERT OR IGNORE INTO liker VALUES (?)", (name,))
        number = read_likes()
        db.commit()
        self.reply(number)
```

In `client.py`, add the name to the end of the address, for example by reading `sys.argv[3]`. Now a client that hears nothing can simply try again: whichever of the three stories happened, the result is one like.

Two costs remain. The database stores a row per like instead of one number, and counting rows takes longer as they grow. And the server believes whatever name it is given, so a real system would have to check who is asking.

</details>

### 5. Design a waiting list

A restaurant has one tablet at the door and wants a waiting list: add a party, show the list, remove a party. The owner says it must keep working when the internet connection drops, which happens weekly. Next year they may open a second door with a second tablet. Decide where the list lives now, and say what changes next year.

<details><summary>Solution</summary>

**Now:** keep the list on the tablet, saved to its own disk and not only in memory, so that restarting the app does not lose it. There is one client, so nobody else needs to see the state, and a server across the internet would add exactly the failure the owner complained about. The risk is a broken tablet. It loses one evening's list, which staff can rebuild by asking the people standing at the door.

**Next year:** two tablets must see one list, so the state has to be shared. A small server inside the restaurant, reached over the local network, gives both tablets one source of truth and still works without the internet. If each tablet kept its own list, they would disagree, just like the two servers in the simulation.

A server on the internet would be reasonable if the owner also wanted guests to join from home. Then you would have to decide what the tablets do when the connection drops. If they keep accepting parties and combine the lists later, they can seat two parties at one table. That is a hard problem, and Part 5 returns to it.

If your answer differs, check whether you can name what it gives up. That matters more than matching this one.

</details>

## Check your understanding

```quiz
? What is the main thing system design decides, beyond the code of each part?
- Which programming language and framework each part is written in :: Those choices matter, but a system can be well or badly designed in any language.
+ Which parts exist, what each is responsible for, and how they work together under real load and failure :: Yes. Parts that are each correct can still give wrong answers together, as the two servers did.
- How to use as many servers as possible, so the system can grow :: More servers only help when the servers are the busy part, and each one costs money and care.
- How the screens look and how users move between them :: That is interface design. Two systems with the same screens can need very different designs.
@ what system design is

? An application server sends a query to a database. For that exchange, which one is the client?
+ The application server, because it is the one asking :: Right. Client and server are roles in one exchange, so the same program can play both.
- The database, because it stores the data for others :: Storing data for others and answering when asked is the server's role.
- Neither, because only phones and browsers can be clients :: A client is any program that asks. It does not need a screen or a user.
- Both, because messages travel in both directions :: Every exchange has messages in both directions. What matters is who asks and who answers.
@ clients and servers

? A server keeps a like count in a global variable. It works perfectly for months. Then a second, identical server is added and users see the number jump up and down. What is the cause?
% Debugging
- The second server runs an older version of the code :: The servers are identical. The same code on both is enough to cause this.
- The network is delivering responses in the wrong order :: Order is not the issue. Each server is correctly reporting a number of its own.
+ Each server counts only the likes that reached it, so the answer depends on which server replies :: Yes. The code assumed there was only one of it, and adding a server broke that assumption.
- The servers have too little memory to hold the count :: One number takes a few bytes. The trouble is that there are two of them.
! What does each server know about the requests that went to the other one?
@ state

? Which of these servers is stateless?
- One that keeps each user's basket in memory and always sends that user to the same server :: That is sticky sessions. The basket is still in one server's memory, and is lost if that server stops.
- One that saves uploaded photos to its own disk :: The photos survive a restart, but other servers cannot see them, and they are lost if the machine is replaced.
+ One that reads the basket from a shared database on every request :: Right. Any server can handle any request, and replacing one loses nothing.
- One that never writes anything to a log :: Logging has nothing to do with it. What matters is whether later requests depend on something the server kept.
@ state

? A payment app sends "pay 20" and gets no answer before its timeout. What does it know?
% Scenario
- The payment failed, so it is safe to send it again :: The server may have taken the payment and only the response was lost. Sending it again could charge the user twice.
- The payment worked, because the server would have reported an error :: A lost request also produces silence. A missing error is not a confirmation.
- The server is switched off :: That is one possible cause. A slow server or a lost message looks exactly the same.
+ Nothing about whether the payment was made, only that it stopped waiting :: Yes. A lost request, a slow server and a lost response all look the same from the client.
! List everything that could have happened to the request, and then to the response.
@ missing answers

? In the chapter's example, a like takes 91 ms: 40 ms each way between client and server, 5 ms of work, and 6 ms for the database. A colleague wants a database that is twice as fast. What should you say?
% Architecture analysis
- Do it, because it will roughly halve the time users wait :: At most it removes about 3 of the 91 ms.
+ It would save about 3 ms of 91, so look at the 80 ms of travel first :: Right. Find where the time goes before choosing what to improve.
- Move the count back to memory, because that removes most of the wait :: That saves 6 ms, and brings back lost and disagreeing counts.
- Add a second application server, so the work is shared :: A second server lets you handle more requests, but each one still travels the same distance.
! Add up how much of the 91 ms the database is responsible for.
@ finding the bottleneck

? Two stateless servers share one database. The database stops. What happens?
- Nothing visible, because each server can take over for the database :: Stateless servers have no copy of the data, so they have nothing to take over with.
- Only half of the requests fail :: Both servers depend on the same database, so requests to either one are affected.
+ Requests that need the data fail on both servers, though both are healthy :: Yes. Moving state out of the servers makes them easy to replace, and gives the database all of the responsibility.
- The servers go back to counting in memory until it returns :: Only if someone wrote code to do that, and then the counts would disagree again.
@ state

? Why does the example ask the database to run `likes = likes + 1`, and not read the number, add one in the server, and write it back?
- Because servers are slower at arithmetic than databases :: Adding one takes almost no time in either place.
+ Because two servers could read the same number and both write the same result, losing a like :: Right. Both read 41, both write 42, and two likes became one.
- Because a server is not able to write to a database :: It can, and it does so here. The question is what happens when two do it at once.
- Because the number would not be saved to disk otherwise :: It would be saved after a commit either way. It could just be the wrong number.
! Imagine two likes arriving at two servers at the same moment.
@ shared data

? A friend is building a site for a local sports club: 200 members, one training schedule, and sign-ups for matches with limited places. They have drawn eight servers, a cache and two databases. What would you suggest, and why? Name one rule the system must enforce, and what you would ask the club about failure.
% Design challenge
! How many requests an hour could 200 people possibly make?
! What goes wrong if two people take the last place at the same moment?
= Two hundred people make very few requests, so **one stateless server and one database** is enough. The other parts add cost and more things to break, and nothing about the load asks for them.

The rule: a match must not take more sign-ups than it has places. The check and the sign-up must happen as one step, in the database, because every request goes through it.

Sign-ups must survive a restart, so they are saved in the database, with **backups on another machine**.

The question for the club: how long can the site be down before it matters? If an hour is fine, one server that can be restored quickly is enough. If not, add a second server, for failure and not for load. That is easy, because the server is stateless.
@ designing from needs
```

## Summary

- A **client** asks and a **server** answers. They are roles, and one program can play both.
- **State** is what a system must remember between requests. It is the hard part, because losing it matters and copies of it can disagree.
- State in a server's memory is fast, private to that server, and gone when it stops. State in a database survives and is shared, for the price of an extra trip.
- **Stateless servers** can be added, lost and replaced freely. The responsibility moves to the database, which now needs the protection.
- Silence is not failure. After a timeout the client does not know whether the work was done, so repeating a request should be made safe.
- A design follows from what must be true, how much load there is, and which failures you can accept. The smallest design that meets those needs is usually the best one to start with.

You have now seen a server from the outside. The next chapter opens it up: what the machine is doing during those 5 ms, and why one server can sometimes handle thousands of clients and sometimes struggles with ten.

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can explain system design to a developer who has never heard the term, using an example that is not a like button
I can draw the path of a request through a client, a server and a database, and say what each part does
I can look at a program and point to its state, including state kept there by accident
I can explain why two correct servers can give two different answers, and how to fix it
I can name three situations that all look like "no answer" to a client, and say why a retry can be dangerous
I can say what a stateless server makes easier, and what problem it leaves unsolved
I ran the example with two servers, and saw the counts disagree and then agree
I can argue for a small design with numbers, and say which change would make me grow it
```
