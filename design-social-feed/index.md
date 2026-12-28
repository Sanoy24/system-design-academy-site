# Design: Social Feed, Then Twitter/X Scale

> Design a news feed: fan-out on write or read, accounts with 50 million followers, Redis lists that can be rebuilt, deletes, ranking and cost.

Source: https://sanoy24.github.io/system-design-academy-site/design-social-feed/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> Choose when to do the work of a feed: when somebody writes, or when somebody reads.

Ana writes a post. Ana has 200 followers, and each of them should find it at the top of their screen a few seconds later. That sounds easy: write it into 200 lists.

Now Star writes a post. Star has 50 million followers. Do you write it into 50 million lists? At 300,000 a second that takes almost three minutes, and Star's friends answer after ten seconds. Some people then see the answer before the question.

So do it the other way round. Store each post once, and collect when somebody looks. But a person follows 200 others, and people look far more often than they write. Now every look asks 200 questions, five million a second in all.

A social feed is a decision about **when to do the work: when somebody writes, or when somebody reads**. Both answers are right, for different accounts. The hard part starts after that, when half the work was done early and the world has changed since: a post was deleted, somebody was unfollowed, a reader was away for a month.

## What you will learn

By the end of this chapter you should be able to:

- Price copying on write and collecting on read for each pair of reader and author, and say where the line between them lies and why.
- Explain what is really special about an account with 50 million followers. It is not the total cost.
- Build a feed from two sources, and say for each source down to which point it can be trusted.
- Rebuild a lost list while new posts arrive, and prove that none is missed.
- Make a delete and an unfollow work at once, without touching a single list.
- Say what still works when Redis is empty, and how to fill it again without breaking the database.
- Rank a feed, count likes on a post that a million people like, and say what changes at ten times the size.

You need [hot spots](https://sanoy24.github.io/system-design-academy-site/hot-spots/index.md), [image hosting](https://sanoy24.github.io/system-design-academy-site/design-image-hosting/index.md) and [search](https://sanoy24.github.io/system-design-academy-site/search/index.md). When an older idea returns, this chapter says in a sentence what it is.

## Start with letterboxes and a notice board

In a small town, people write to each other. The post office copies each letter and puts a copy into the letterbox of everybody who should get it. Reading is easy: you open one box, and everything is there.

Then the mayor writes to all 50,000 people. The post office could make 50,000 copies. Instead it pins **one sheet on the notice board** in its hall. Everybody who comes for their letters looks at the board as well.

Few people have something for the board, so it is small, and a quick look is enough. If everybody pinned their letters there, you would search it for an hour.

The comparison breaks in two places. We have 27 halls, so the board hangs 27 times and all copies must be equal. And nobody can take a letter back from a letterbox, while our people delete posts and expect them to be gone.

## Your turn first

Take 30 to 45 minutes with the problem before you read on. Decide what happens when Star posts, and what a reader sees who comes back after a month.

*Try this design yourself first: https://sanoy24.github.io/system-design-academy-site/design/#social-feed*

## Understand the problem

The request is: "People follow others and write short posts. The home page shows the newest posts of everybody they follow." The brief adds the numbers: 50 million people a day open the feed 10 times each, they write 20 million posts a day, a person follows 200 others on average and 5,000 at most, and the largest account has 50 million followers.

| Question | Answer we assume | What it changes |
|---|---|---|
| In which order? | Newest first | No model is needed. [Later](https://sanoy24.github.io/system-design-academy-site/design-social-feed/index.md#what-if-the-best-posts-come-first) we rank |
| How soon must a post appear? | Within 5 seconds | Copying may happen after the answer |
| May a feed miss a post? | For a while, if the page says so. Never for good | Lists may be lost if they can be made again |
| How fast does a delete work? | Within 10 seconds, everywhere | Lists hold numbers, not texts |
| How fast does an unfollow work? | On the next page | Each page checks the follow list |
| How far back can people scroll? | As far as they like | Old pages may be slower |
| Is a profile public? | Yes | Everybody may see every post. [Blocking](https://sanoy24.github.io/system-design-academy-site/design-social-feed/index.md#security-and-abuse) is the exception |

**Functional requirements**: write and delete a post, with text up to 500 characters and up to four photos; follow and unfollow; read the feed page by page; read the posts of one person.

**Non-functional requirements:**

- **A page in under 300 ms** for 99 of 100 requests, measured at our servers.
- **A post that got a 201 is never lost.**
- **Reading works 99.95% of the time.** That is 22 minutes of failure in a month. A page that says "some posts may be missing" counts as working.
- **No deleted post, and nobody you do not follow, on any page.**

Out of scope: private messages, [which are another design](https://sanoy24.github.io/system-design-academy-site/design-messaging/index.md), advertisements, moderation. Photos go straight to object storage [as in image hosting](https://sanoy24.github.io/system-design-academy-site/design-image-hosting/index.md#define-the-api), and the post carries only their keys.

### Words

| Word | Meaning here |
|---|---|
| **Push** (fan-out on write) | Copy a post into a list for each reader when it is written |
| **Pull** (fan-out on read) | Collect the posts of all followed accounts when somebody reads |
| **List** | The numbers of the newest posts for one reader, in Redis |
| **Board** | All recent posts of large accounts, in the memory of each feed server |
| **Large account** | One with 10,000 followers or more. Its posts go on the board |
| **Floor** | The point down to which a source knows everything |
| **Text** | The post itself, as opposed to its number |

A list holds **numbers and not texts**: the number of the post and the number of its author, 16 bytes. One text then exists once, however many lists point to it.

## Estimate the size

"200 followers on average" hides the shape of the problem. Follower counts are very uneven, so we need a model. `size.py` gives the account in place `r` of the ranking `50 million / r^0.75` followers. With 100 million accounts this makes 198 on average, which fits the brief. We also assume that accounts with more followers write more: 0.1 posts a day with 50 followers, up to 5 a day from 10,000 followers on. The peak is 3 times the average, and every second visit scrolls to a second page. The model is an example. Put in your own counts as soon as you have them.

```python
DAY, PEAK = 86_400, 3
PEOPLE, OPENS, POSTS, ACCOUNTS = 50e6, 10, 20e6, 100e6


def show(name, value, unit="a second"):
    print(f"{name:45}{value:>12,.0f} {unit}")


def rank_groups():
    """Accounts from the most followed to the least, in groups."""
    rank = 1
    while rank <= ACCOUNTS:
        width = max(1, rank // 200)
        yield 50e6 / (rank + (width - 1) / 2) ** 0.75, width
        rank += width


def posts_a_day(followers):
    return min(5, 5 * (followers / 10_000) ** 0.76)


groups = list(rank_groups())
edges = sum(n * f for f, n in groups)
copies = sum(n * f * posts_a_day(f) for f, n in groups)

if __name__ == "__main__":
    show("follows in all, billions", edges / 1e9, "")
    show("followers of an account, on average", edges / ACCOUNTS, "")
    show("receivers of a post, on average", copies / POSTS, "")
    print()
    pages = PEOPLE * OPENS * 1.5 / DAY * PEAK       # half scroll on
    show("posts written, peak", POSTS / DAY * PEAK)
    show("pages of 20 posts read, peak", pages)
    show("  posts shown", pages * 20)
    print()
    show("copy each post to all receivers, peak",
         copies / DAY * PEAK)
    show("  only to lists in use, 60%", copies / DAY * PEAK * .6)
    show("collect 198 lists for each page, peak",
         pages * edges / ACCOUNTS)
    print()
    show("posts, for each year", POSTS * 365 * 311 / 1e9, "GB")
    show("follows, from both sides", edges * 185 / 1e9, "GB")
```

```text
follows in all, billions                               20 
followers of an account, on average                   198 
receivers of a post, on average                     1,410 

posts written, peak                                   694 a second
pages of 20 posts read, peak                       26,042 a second
  posts shown                                     520,833 a second

copy each post to all receivers, peak             979,386 a second
  only to lists in use, 60%                       587,632 a second
collect 198 lists for each page, peak           5,166,228 a second

posts, for each year                                2,270 GB
follows, from both sides                            3,670 GB
```

Read it as a designer:

- **Posts are few.** 694 a second at the peak is work for one database.
- **A post has 1,410 receivers, not 200.** An average account has 198 followers, but accounts with many followers write more often. Whoever multiplies posts by 200 is wrong by a factor of seven.
- **Copying everything is 980,000 writes a second.** That is possible, and it is a lot.
- **Collecting everything is 5.2 million list reads a second.** That is five times more.
- **520,000 posts are shown each second.** Whatever we decide about lists, fetching the texts is the largest number of reads. So the texts need a cache.
- **The follow table is larger than the posts of a year.** 20 billion pairs are stored from both sides, because we ask both "whom does Ben follow?" and "who follows Ana?".

## Define the API

```text
POST /v1/posts
Idempotency-Key: 6f1c1a52-0a8b-4b0e-9c55-1d2f7c0c9e11
{"text": "The boats are back.", "images": ["a8f3k2m9q1"]}

201 Created
{"id": "261839209348733953", "author": "4711", "at": 1798439266123}
```

The app makes the key when somebody presses "post", and stores it with the text. If the answer is lost, it sends both again and gets the same `id`. The `id` travels as a string, because JavaScript stores whole numbers exactly [only up to 2^53](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Number/MAX_SAFE_INTEGER).

```text
GET /v1/feed?limit=20
GET /v1/feed?limit=20&before=261839209348733953

200 OK
Cache-Control: private, no-store
{"posts": [{"id": "261839...", "author": {"id": "4711",
   "name": "Ana"}, "text": "The boats are back.", ...}],
 "next": "261801443210035210",
 "complete": true}
```

`before` is a **cursor**: "older than this post". New posts are added on top while Ben reads, and page 2 still continues exactly where page 1 ended. With `page=2` everything would have moved down, and Ben would see some posts twice.

`complete: false` means: this page is right, but some posts may be missing for now. The app shows a small line, and asks again after a minute.

```text
PUT    /v1/following/4711     -> 200 {"following": true}
DELETE /v1/following/4711     -> 200 {"following": false}
DELETE /v1/posts/261839209348733953     -> 204
GET    /v1/people/4711/posts?before=... -> 200, like the feed
```

Following is a `PUT` on an address, not a `POST`, so that a repeat changes nothing.

| Answer | When | What the app does |
|---|---|---|
| 400 | Text empty or over 500 characters, more than four photos | Show it. Do not repeat |
| 401 | Login missing or ended | Log in, then repeat with the same key |
| 403 | Blocked by this person | Show "not possible" |
| 404 | No such post or person, or not your post | Remove it from the screen |
| 409 | You follow 5,000 already | Say so |
| 429 | Too many posts or follows | Wait for `Retry-After` |
| 503 | A shard or all feed servers are away | Keep the text, repeat after 1, 2, 4 seconds plus a random part |

## Hard decision 1: write early or collect late?

Think of one pair: Ben follows Ana. There are two ways to bring Ana's posts to Ben.

- **Push** costs something each time **Ana writes**.
- **Pull** costs something each time **Ben reads**.

So for this pair, compare how often Ana writes with how often Ben reads. How many followers Ana has does not appear in the question. A paper from Yahoo Research [showed this in 2010](https://jeffterrace.com/docs/feeding-frenzy-sigmod10-web.pdf): the total cost becomes the smallest if you decide for each pair alone, by the ratio of these two rates.

What do they cost here? On the laptop, one push into a Redis list takes about 3 microseconds, and one of 200 lists collected from PostgreSQL about 50 ([both measured below](https://sanoy24.github.io/system-design-academy-site/design-social-feed/index.md#measure-the-tables)). Ben loads 15 pages a day:

| The author | Push, a day | Pull, a day |
|---|---|---|
| Ana, a post every 5 days | 0.2 × 3 = 0.6 µs | 15 × 50 = 750 µs |
| Star, 5 posts a day | 5 × 3 = 15 µs | 750 µs |

**Push wins, even for Star.** That surprises most people. If a pair costs 15 against 750, then 50 million pairs do too. So the total cost is not the reason to treat Star differently. There are two others:

1. **Everything comes at once.** 30 million of Star's followers have a list. Those copies are due in the same second. While they are written, some readers are minutes ahead of others, and everybody else's posts wait behind them.
2. **Star's list can be had almost for free.** It is one list that 50 million people want. If each feed server holds it in its own memory, pull does not cost 50 microseconds, but well under one: a look into a dictionary.

The second reason is worth more than it seems. Such a **board** is useful for every author whose posts fit into it, not only for a handful of stars. How large should it be? `decide.py` uses the model of `size.py`, 4 days of posts, 1,000 bytes in memory for each, and 300,000 pushes a second for the longest single post.

```python
from size import ACCOUNTS, DAY, PEAK, copies, groups, posts_a_day

print("     from  accounts   posts    seen   GB in   pushes"
      "   longest")
print("followers  on board   a day  there    memory  a second"
      "   push, s")
for line in (1e3, 3e3, 1e4, 3e4, 1e5, 1e6, 1e9):
    board = [(f, n) for f, n in groups if f >= line]
    posts = sum(n * posts_a_day(f) for f, n in board)
    seen = sum(n * f * posts_a_day(f) for f, n in board)
    pushes = (copies - seen) / DAY * PEAK * 0.6
    largest = max(f for f, n in groups if f < line)
    print(f"{line:9,.0f} {sum(n for f, n in board):9,.0f}"
          f" {posts:9,.0f}  {seen / copies:4.0%}"
          f" {posts * 4 * 1000 / 1e9:7.1f} {pushes:10,.0f}"
          f" {largest * 0.6 / 300_000:9.2f}")
```

```text
     from  accounts   posts    seen   GB in   pushes   longest
followers  on board   a day  there    memory  a second   push, s
    1,000 1,844,637 3,157,753   87%    12.6     75,148      0.00
    3,000   425,760 1,416,032   77%     5.7    137,502      0.01
   10,000    85,522   427,610   58%     1.7    249,286      0.02
   30,000    19,714    98,570   39%     0.4    358,693      0.06
  100,000     3,975    19,875   25%     0.1    440,128      0.20
1,000,000       184       920   10%     0.0    528,773      1.99
1,000,000,000         0         0    0%     0.0    587,632    100.00
```

The last line of the table has no board at all. Read it from there upwards:

- **With no board**, the largest post is on its way for 100 seconds, if the workers do nothing else.
- **From 1 million followers on**, the board has 184 accounts, and the longest push takes 2 seconds. The problem of the stars is solved. The pushes are still 529,000 a second.
- **From 10,000 on**, the pushes are less than half. The board holds 1.7 GB, which every feed server can afford.
- **From 1,000 on**, they shrink again to a third. But the board needs 12.6 GB in each of 27 servers, and has 37 posts a second to pass on. A reader follows 72 accounts on it, not 32.

We take **10,000**. 0.09% of the accounts then stand on the board. They write 2% of the posts, and **58% of what people read**.

So the line is not a fact about fame. It is the point at which a little more memory no longer saves many writes. Yours lies elsewhere, and `decide.py` finds it.

### The decision is stored in the post

An account grows from 9,999 to 10,000 followers. When do we switch? If the feed servers believe "large" while a worker believes "small", a post is shown from both sources, or, much worse, from none.

So nobody has to believe anything. The transaction that stores a post reads the flag of its author, and writes it **into the post**: `board = true`, or `board = false` together with a job for the workers. Each post is on exactly one of the two ways, for ever. When the flag of the author changes, the next post goes the other way. A page merges both sources in any case.

An account goes on the board at 10,000 and leaves it below 8,000, so that it does not jump back and forth each time somebody unfollows.

## Hard decision 2: how do copies stay right?

A list was written an hour ago. Since then a post was deleted, Ben has unfollowed Ana, a worker has died, and Redis has restarted. We could correct the lists for each of these events. For one delete, that is up to 9,999 corrections, and each of them can fail.

We do the opposite: **a list is only a proposal. The page decides.** For each page, the feed server does four things with what it finds:

1. It throws out entries whose author is not in Ben's follow list. So an unfollow works on the next page, and no list is touched.
2. It counts a number that stands twice once. So a worker may repeat its work.
3. It sorts by number. The number begins with the time, so entries may arrive in any order.
4. It fetches the texts. A deleted post has none, and is skipped.

Now the lists may contain too much, or in the wrong order. Only one thing is still forbidden: **something that is missing, and nobody knows it.** The rest of this section is about that.

### Every source has a floor

A list holds at most 400 to 500 numbers. The board goes back four days. So neither knows everything. But each knows **everything above some point**. We call this point its **floor**, and store it as the last entry of the list.

- Above the highest floor, the feed server merges its sources and needs nobody else.
- Below it, the feed server asks the shards directly. That is pull, and slower. Few people scroll that far.

```text
           list of Ben            board
 newest    915 Ana                917 Star
           911 Cem                912 Star
           903 Ana                906 Harbour News
           888 Dora
           floor: 871             898 Star
                                  floor: 895 (4 days)
 ------------------------------------------------  895
 older     ask the shards of all accounts that Ben follows
```

For a page that needs 888, the board cannot say if Star wrote something at 890. So everything below 895 comes from the shards, including 888.

When a list has over 500 entries, the feed server that reads it sorts it, removes repeats, keeps 400, and writes the oldest of those as the new floor. What was cut off is below the floor, so nobody relies on it.

### Rebuild a list while posts arrive

Cem was away for a month. Holding a list for people who do not come is a waste: 40% of our accounts were not here in the last week. So a list ends seven days after it was last read. For a list that does not exist, [`LPUSHX`](https://redis.io/docs/latest/commands/lpushx/) does nothing: it adds an entry "only if key already exists and holds a list". So the workers need not know who is active.

Cem comes back, and the list must be made: ask the shards for the newest posts of all that Cem follows, and store the result. The obvious order is: read, then write. **It loses posts.** Ana's post is committed after the read, and its worker finds no list, because the list is not written yet. Cem never sees that post, and nothing in any log says so.

Following has the same trap. Cem follows Ana. We copy Ana's older posts, then we write "Cem follows Ana". Whatever Ana writes in between is in neither.

`races.py` runs both stories against a post by Ana, in **every** possible order of their steps.

```python
from itertools import combinations


class World:
    def __init__(self, followed=True):
        self.posts = []
        self.followers = {"Cem"} if followed else set()
        self.feed = None                       # Cem's list in Redis

    def push(self, post):                      # LPUSHX
        if self.feed is not None:
            self.feed.insert(0, post)


def post(w):                             # Ana writes, a worker pushes
    w.posts.append("new")
    yield
    found = set(w.followers)
    yield
    if "Cem" in found:
        w.push("new")


def return_read_first(w):
    found = list(w.posts)
    yield
    w.feed = found


def return_list_first(w):
    w.feed = ["marker"]                    # pushes land from now on
    yield
    found = list(w.posts)
    yield
    w.feed = [p for p in w.feed if p != "marker"] + found


def follow_read_first(w):
    for p in list(w.posts):
        w.push(p)
    yield
    w.followers.add("Cem")


def follow_row_first(w):
    w.followers.add("Cem")
    yield
    for p in list(w.posts):
        w.push(p)


def orders(make, other):
    """Run both stories in every possible order of their steps."""
    a, b = [sum(1 for _ in f(make())) + 1 for f in (post, other)]
    for turns in combinations(range(a + b), a):
        w = make()
        stories = post(w), other(w)
        for i in range(a + b):
            next(stories[i not in turns], None)
        yield w.feed


def following():
    w = World(followed=False)
    w.feed = []
    return w


for name, make, story in (
        ("comes back: read the posts, make the list", World,
         return_read_first),
        ("comes back: make the list, read the posts", World,
         return_list_first),
        ("follows: read the posts, write the row", following,
         follow_read_first),
        ("follows: write the row, read the posts", following,
         follow_row_first)):
    ends = list(orders(make, story))
    lost = sum("new" not in feed for feed in ends)
    twice = sum(feed.count("new") > 1 for feed in ends)
    print(f"{name:43}{len(ends):3} orders, lost {lost},"
          f" twice {twice}")
```

```text
comes back: read the posts, make the list   10 orders, lost 1, twice 3
comes back: make the list, read the posts   20 orders, lost 0, twice 15
follows: read the posts, write the row      10 orders, lost 2, twice 1
follows: write the row, read the posts      10 orders, lost 0, twice 6
```

The rule behind both: **first open the door for new things, then look at what is there.** Then each post is either early enough to be found, or late enough to come through the door. In the middle it is both. That gives a repeat, and a page removes repeats.

One in ten orders loses the post. In real life the window is a few milliseconds wide, so it is one in many thousand. That is worse, not better: it happens every day, and never on your laptop.

### Three things that can still go wrong

**The feed server dies in the middle.** It has made the empty list, and not filled it. The list then looks valid, and Cem has an empty feed for a week. So the empty list is not empty. It holds one entry, a floor above every possible number: "I know nothing". Whoever reads that rebuilds the list.

**Two feed servers rebuild or tidy the same list.** Cem's phone and tablet open the app together. Each server read the list, and each now wants to replace what it read by its own result. The second would wipe out what was pushed after the first. So the replacement is a script inside Redis, which runs without interruption. It looks at the last entry first. If this is not the one that I read, somebody was faster, and nothing happens. For this, each floor carries a random number in place of an author.

```lua
-- KEYS: feed:{user}. ARGV: the tail I read, how many I read, new tail
if redis.call('LINDEX', KEYS[1], -1) ~= ARGV[1] then return 0 end
redis.call('LTRIM', KEYS[1], 0, -1 - ARGV[2])
redis.call('RPUSH', KEYS[1], unpack(ARGV, 3))
redis.call('EXPIRE', KEYS[1], 604800)
return 1
```

New posts are added at the head, and this script changes only the tail. So pushes and tidying never disturb each other.

**The copy that is read is too old.** The proof needs a read that sees every post committed before the door was opened. A replica of the database may be a second behind. So a rebuild reads from the **primaries**. This is the kind of rule that a later "optimization" breaks, so write the reason beside the code.

## Grow the design, one problem at a time

Start with the least that works, find what breaks first, and add only what repairs it. New parts are outlined in amber.

### Stage 1: one database, and collect

```mermaid
flowchart LR
  P[Apps] --> S[App server]
  S --> D[(PostgreSQL<br/>posts, follows)]
```

Two tables, and a page is one query:

```sql
SELECT p.post_id, p.author_id FROM follows f CROSS JOIN LATERAL (
  SELECT post_id, author_id FROM posts
  WHERE author_id = f.author_id AND body IS NOT NULL
  ORDER BY post_id DESC LIMIT 20) p
WHERE f.user_id = $1 ORDER BY p.post_id DESC LIMIT 20;
```

`LATERAL` runs the inner query once for each followed account. The index on `(author_id, post_id)` gives the newest 20 of one author without looking at the others, and the outer query keeps the best 20 of all. Without it, the database would read every post that 200 people ever wrote.

This page is always right. No copy can be old, since there is none. On the laptop it takes 9.7 ms, and the whole machine does 1,500 pages a second when all posts fit in memory. In our model one page a second at the peak means about 1,900 people a day. So **this design is good for far more people than most products ever have**: some hundred thousand a day on one healthy machine.

**What breaks first?** 26,000 pages a second at 9.7 ms are 253 processor cores that do nothing else.

### Stage 2: a list for each reader

```mermaid
flowchart TB
  P[Apps] --> S[App servers]
  S --> D[("PostgreSQL<br/>+ fan-out jobs")]
  D --> W[Workers]:::new
  W --> R[(Redis: lists,<br/>follow lists, texts)]:::new
  R --> S
```

1. `write_post` stores the post, and in the same transaction a **job**: "copy this to the followers". So there is no post without its job.
2. A **worker** takes the job, reads the followers in groups of 1,000, and pushes the number to each list.
3. A page needs three things from Redis: the list, the follow list, and 20 texts. No query runs.

The price is a second copy of the truth, and everything that [the second hard decision](https://sanoy24.github.io/system-design-academy-site/design-social-feed/index.md#hard-decision-2-how-do-copies-stay-right) is about.

**What breaks next?** Star posts.

### Stage 3: the board

```mermaid
flowchart TB
  P[Apps] --> F[Feed servers<br/>with the board]:::new
  P --> A[API servers<br/>write]
  A --> D[(PostgreSQL)]
  D --> W[Workers] --> R[(Redis)]
  R --> F
  D -- "each second:<br/>what is new?" --> F
```

1. Reading and writing become two programs. The **feed servers** hold 1.7 GB of memory and change rarely. The **API servers** hold nothing.
2. Each feed server asks the database once a second for new, changed and deleted posts of large accounts. That is 5 rows a second on average.
3. A page merges the list from Redis with the board in memory.

Why ask, and not send? A server that asks knows how old its board is. One that waits for messages cannot tell "nothing happened" from "I am cut off". And 27 small questions a second are nothing for a database.

**What breaks next?** The size. 20 billion follows and a year of posts are 5.9 TB.

### Stage 4: shards

We divide everything by **person**. A person's posts, the people they follow, and the people who follow them are on one shard. 8,192 logical shards are spread over 16 machines, [so that machines can be added later](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md).

- A post finds its shard without asking anybody, since the shard is **part of its number**: 41 bits for the time, 13 for the logical shard, 10 for a counter. A number then sorts by time and also says where the post lives.
- "Ben follows Ana" concerns two shards. Ben's shard has the truth. Ana's shard has a copy, so that a worker finds all of Ana's followers in one place. The copy is written by a job.
- One machine would take 694 posts a second easily. The size asks for 16, not the work: a shard has 370 GB after a year, and can be restored in about half an hour.

**What breaks next?** The bill of Redis.

### Stage 5: lists only for those who come

A list for each of 100 million accounts would be 1.1 TB. Seven days after the last visit, a list ends. That leaves about 60 million. Whoever comes back waits some 20 milliseconds longer, once, while the list is made as [shown above](https://sanoy24.github.io/system-design-academy-site/design-social-feed/index.md#rebuild-a-list-while-posts-arrive).

And the workers have a limit, too. A list that is read has at most 500 entries, because the reader tidies it. If a push finds 1,000, nobody has read this list for days. The worker deletes it.

This stage gives us something that was not planned: **any list can be lost at any time.** Redis is now a cache in the strict sense, and that decides how we survive its failures.

## The finished design

Press **Step** to follow a story one hop at a time. The buttons above the map act for Ana, Star, Ben and Cem, the buttons in the parts stop them, and "What goes wrong" chooses an accident. A page on this map shows five posts.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/design-social-feed/*

Predict, then try. Press **Reset** before each one, and leave "What goes wrong" at **Nothing** unless the line says otherwise.

1. **Ana posts**, **Star posts**. How many hops does each need until Ben could see it? Which numbers are in the lists?
2. Choose **A worker dies halfway**, **Ana posts**, **Ben opens the feed**. How often does Ben see the post?
3. **Ana posts**, **Ben unfollows or follows Ana**, **Ben opens the feed**. Is the number gone from Ben's list? Is it on the page?
4. **8 days pass**, then choose **Ana posts during a rebuild**, **Cem opens the feed**. Does Cem see the new post?
5. **Ana posts**, **Star posts**, **Stop** on Redis, **Ben opens the feed**. What does Ben see? Then **Start** and open again.
6. **Ana posts**, **Star posts**, **Stop** on PostgreSQL shards, **Ben opens the feed**, **Star posts**.
7. **Stop** on Workers, **Ana posts**, **Star posts**, **Ben opens the feed**. Which of the two is late?

<details><summary>What happens</summary>

1. Ana's post goes through a worker into two lists. Star's post goes into no list. The feed servers fetch it within a second.
2. Once. The list has the number twice, since the second worker started again from the last saved position. The page counts it once.
3. The number stays in the list, and the page leaves it out, because Ana is not in the follow list any more.
4. Yes. The answer of the shards does not contain it, but the list with its mark existed already, so the push landed there.
5. Star's post only, with `complete: false`. After **Start** the list is made again, and both posts are there.
6. Ben sees both: a page needs no shard. Star gets a 503 and must try again.
7. Ana's post. It is stored, and its job waits. The board needs no worker.
</details>

### What each part does

| Part | Its job | What it holds | How many |
|---|---|---|---|
| Feed servers | Merge, filter, sort, answer | The board: 1.7 GB, can be loaded again | 27 |
| API servers | Posts, deletes, follows | Nothing | 6 |
| Workers | Push to lists, copy follows, clean up | Nothing | 15 |
| Redis | Lists, follow lists, texts | Can all be lost | 18 primaries, a spare each |
| PostgreSQL shards | Posts, follows, jobs | **The truth** | 16, with 2 replicas each |

**Why 27 feed servers?** 26,000 pages a second at the peak. We assume 1,500 for each server, as [in the first design](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#stage-2-several-app-servers). That needs 18. With 27, one zone can be lost and 18 are left.

**Why 15 workers?** 249,000 pushes a second at the peak. We assume 30,000 for each, which is less than a tenth of what Redis takes from one connection pool on the laptop. That needs 9, and 10 are left without a zone. Measure yours.

**Why 18 primaries?** Only for the memory. 60 million readers need 9,163 bytes for a list of 500 and 1,974 for a follow list, together 668 GB. The texts of four days add 24 GB. A machine of 53 GB should be filled to three quarters, so it carries 39.6 GB. The work would fit on two.

### Where the parts stand

```mermaid
flowchart TB
  subgraph A[Zone A]
    direction LR
    a1[9 feed, 5 workers,<br/>2 API] ~~~ a2[(Redis: 6 + 6<br/>Shards: 6 + 10)]
  end
  subgraph B[Zone B]
    direction LR
    b1[9 feed, 5 workers,<br/>2 API] ~~~ b2[(Redis: 6 + 6<br/>Shards: 5 + 11)]
  end
  subgraph C[Zone C]
    direction LR
    c1[9 feed, 5 workers,<br/>2 API] ~~~ c2[(Redis: 6 + 6<br/>Shards: 5 + 11)]
  end
  A ~~~ B ~~~ C
```

"6 + 10" means six primaries and ten replicas. A spare never stands in the zone of its primary. If a zone is lost:

- **18 feed servers** carry 27,000 pages a second, and the peak has 26,000. It is tight, and enough.
- **6 of 18 Redis primaries** are replaced by their spares, usually within a minute. Until then a third of the readers get the board only, with `complete: false`.
- **5 or 6 of 16 shards** change their primary, also usually in about a minute. Their people cannot post or follow meanwhile. All others can, and everybody can read.
- **The last pushes before the failure may be missing** in the lists of those six. [Three statements repeat them](https://sanoy24.github.io/system-design-academy-site/design-social-feed/index.md#run-it-every-day).

No post that got a 201 is lost, because each commit was in two zones.

## Follow each request

### An ordinary post

```mermaid
sequenceDiagram
  participant A as Ana's app
  participant S as API server
  participant D as Ana's shard
  participant W as Worker
  A->>S: POST, key
  S->>D: write_post
  Note over D: post + job,<br/>one commit
  D-->>S: number
  S-->>A: 201
  W->>D: take the job
  D-->>W: 1,000 followers
  Note over W: push to their lists<br/>in Redis
  W->>D: save the position
```

1. The app makes the key, keeps the text on the phone, and sends both.
2. `write_post` looks up the flag of the author and stores the post. For a small account it adds a job.
3. After the commit, the API server stores the text in Redis under `post:{number}`, and answers. The app puts the post at the top of its own screen, so Ana never waits for a worker.
4. A worker takes the job within a fraction of a second. It reads 1,000 followers in the order of their numbers, sends all pushes in one packet for each Redis machine, and saves the number of the last follower.
5. This repeats until no follower is left. An average post has 600 receivers here, so one round is enough. The largest has ten.

Stop anybody anywhere:

| It stops after | What is left | What happens next |
|---|---|---|
| The app stored the text | A text that is "sending" | Sent when the app runs again |
| The commit, before 201 | Post and job | The app repeats with the same key and gets the same number |
| 201, before the text is in Redis | A text only in the shard | The first reader finds nothing in Redis and fetches it from there |
| Some pushes | A position that is too low | After 30 s another worker repeats up to 1,000 pushes. Pages remove the repeats |
| The last push, before "done" | A job without work | It is taken again, finds nobody, and ends |

### A post by Star

The same, up to the commit. No job is stored. Within a second each feed server asks its question to all 16 shards:

```sql
SELECT post_id, author_id, body, images, changed_at FROM posts
WHERE board AND changed_at > $1::timestamptz - interval '10 seconds';
```

`$1` is the newest `changed_at` that this server has seen. Why look back 10 seconds more? `changed_at` is the time at which a transaction **began**. One that began earlier can commit later. A server that asks only for "newer than the last" would step over it, and never come back. So it always asks for a little more, and ignores what it has. This works only if no transaction takes longer than that. PostgreSQL can enforce it: [`transaction_timeout`](https://www.postgresql.org/docs/current/runtime-config-client.html) is set to 5 seconds here.

Deletes change `changed_at` as well, so the same question brings them.

### A page

```mermaid
sequenceDiagram
  participant B as Ben's app
  participant F as Feed server
  participant R as Redis
  participant D as Shards
  B->>F: GET /v1/feed
  F->>R: list, follow list
  R-->>F: 480 numbers, 200 authors
  Note over F: filter, add the board,<br/>sort, take 20
  F->>R: texts, about 8
  R-->>F: texts
  F->>D: only what is missing
  F-->>B: 200, 20 posts
```

1. Both lists of a reader are on the same Redis machine, because their keys share the part in braces: `feed:{42}` and `follow:{42}`. So one round trip brings both.
2. The feed server keeps the entries whose author is in the follow list. For each of the 200 followed accounts it looks into the board. That is 200 looks into a dictionary, some microseconds.
3. It sorts, and takes the newest 20 below the cursor and above the floor.
4. 58% of the posts are on the board, texts included. For the other eight or so it asks Redis, in one packet for each machine.
5. If a text is missing there, the number of the post names the shard. The text is then stored with `SET ... NX`, that is, only if nothing is there. Otherwise this could happen: we read the text, Ana deletes the post, "deleted" is written to Redis, and then our old text overwrites it.
6. It fetches three posts more than needed. Then one or two deleted posts do not make a page short.

Two round trips to Redis inside a data centre take a few milliseconds. The 300 ms are for the slow cases: a rebuild, and pages below the floor.

### Follow and unfollow

```mermaid
sequenceDiagram
  participant S as API server
  participant B as Ben's shard
  participant W as Worker
  participant A as Ana's shard
  S->>B: set_follow
  Note over B: follows,<br/>version, job
  Note over S: Redis: new follow<br/>list, version 18
  W->>B: take the job
  W->>A: 1. follower row
  Note over W: 2. Redis: delete<br/>Ben's list
  W->>B: job done
```

An **unfollow** works as soon as the follow list in Redis is new, because each page checks it. The rest only saves work.

A **follow** has two steps whose order matters: first the row on Ana's shard, so that new posts are pushed. Then Ben's list is deleted, and made again on the next page, now with Ana's older posts. We could add Ana's posts to the old list instead. But then its floor would no longer be true: Ana may have written more above it than we added. To delete it is simple and right, and a rebuild is cheap.

The **version** solves a third problem. Ben taps "unfollow" and "follow" quickly. Two workers have the two jobs, and the slower one has the older. The version comes from Ben's row and goes up with each change, so an older change never overwrites a newer one, neither in the row nor in Redis.

## Store the data

First the questions, then the tables:

| Question | At the peak | Answered by |
|---|---|---|
| The list and follow list of a reader | 26,000 a second | Redis |
| 20 texts by number | 26,000 pages | Board and Redis, else the shard |
| Followers of an author, 1,000 at a time | Some 700 a second | `followers`, on the author's shard |
| What is new for the board? | 27 a second for each shard | An index on `changed_at` |
| Newest posts of many authors | 400 rebuilds a second | `posts_newest`, on all shards |
| Whom does this person follow? | Rebuilds only | `follows`, on the reader's shard |

### The tables

```sql
CREATE TABLE people (
  user_id bigint PRIMARY KEY,
  name text NOT NULL,
  list_version bigint NOT NULL DEFAULT 0,  -- each change of the list
  following int NOT NULL DEFAULT 0 CHECK (following <= 5000),
  followers bigint NOT NULL DEFAULT 0,
  board boolean NOT NULL DEFAULT false
);
CREATE TABLE posts (
  post_id bigint PRIMARY KEY,
  author_id bigint NOT NULL,
  key uuid NOT NULL,
  board boolean NOT NULL,                  -- decided once, at birth
  body text,                               -- NULL: deleted
  images text[],
  changed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (author_id, key)
);
CREATE INDEX posts_newest ON posts (author_id, post_id)
  WHERE body IS NOT NULL;
CREATE INDEX posts_board ON posts (changed_at) WHERE board;

CREATE TABLE fanout_jobs (
  post_id bigint PRIMARY KEY,
  author_id bigint NOT NULL,
  after bigint NOT NULL DEFAULT 0,       -- followers done up to here
  due_at timestamptz NOT NULL DEFAULT now(),
  done_at timestamptz
);
CREATE INDEX fanout_due ON fanout_jobs (due_at) WHERE done_at IS NULL;
CREATE TABLE erase_jobs (
  post_id bigint PRIMARY KEY,
  due_at timestamptz NOT NULL DEFAULT now(), done_at timestamptz
);

-- on the shard of the reader: the truth
CREATE TABLE follows (
  user_id bigint, author_id bigint,
  PRIMARY KEY (user_id, author_id)
);
CREATE TABLE follow_jobs (
  user_id bigint, author_id bigint,
  version bigint NOT NULL, active boolean NOT NULL,
  due_at timestamptz NOT NULL DEFAULT now(), done_at timestamptz,
  PRIMARY KEY (user_id, author_id)
);
-- on the shard of the author: a copy, for the fan-out
CREATE TABLE followers (
  author_id bigint, user_id bigint,
  version bigint NOT NULL, active boolean NOT NULL,
  PRIMARY KEY (author_id, user_id)
);

-- 41 bits time, 13 bits logical shard, 10 bits counter
CREATE SEQUENCE post_counter;
CREATE FUNCTION next_post_id(shard int)
RETURNS bigint LANGUAGE sql AS $$
  SELECT ((extract(epoch FROM clock_timestamp()) * 1000
           - 1767225600000)::bigint << 23)    -- since 1 January 2026
         | (shard << 10) | (nextval('post_counter') % 1024);
$$;
```

- **`posts.board`** is the way that this post takes. It never changes.
- **An empty `body` means deleted.** The row stays, so that a cache that asks learns "deleted" and not "unknown".
- **`posts_newest`** leaves out deleted posts, and holds the number as its second column. So "the newest 20 of this author" reads 20 entries of the index.
- **`follows` and `followers`** are the same facts, turned around. The primary key is the index, so neither needs another.
- **`followers.active`**: an unfollow keeps the row, with its version. If we deleted it, a late "follow" with an older version would find nothing to compare with, and come back to life.
- **Look at the parentheses in `next_post_id`.** In PostgreSQL, `<<` and `|` have the same rank and are read from left to right. Without parentheses our first version shifted the time twice and gave negative numbers.

Some rows:

```text
posts       post_id             author_id  board  body
            261839209348733953  4711       f      The boats are back.
            261841077250000897  9          t      New song tonight!
            261801443210035210  4711       f      NULL

fanout_jobs post_id             after   due_at    done_at
            261839209348733953  88123   10:00:31  NULL
```

The job says: all followers of 4711 with a number up to 88,123 are done. If nobody goes on by 10:00:31, it is anybody's.

### Write a post

```sql
CREATE FUNCTION write_post(p_author bigint, p_shard int, p_key uuid,
                           p_body text)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v_id bigint; v_board boolean;
BEGIN
  SELECT board INTO STRICT v_board FROM people
  WHERE user_id = p_author;
  INSERT INTO posts (post_id, author_id, key, board, body)
  VALUES (next_post_id(p_shard), p_author, p_key, v_board, p_body)
  ON CONFLICT (author_id, key) DO NOTHING RETURNING post_id INTO v_id;
  IF v_id IS NULL THEN                       -- a repeat
    SELECT post_id INTO v_id FROM posts
    WHERE author_id = p_author AND key = p_key;
    RETURN v_id;
  END IF;
  IF NOT v_board THEN
    INSERT INTO fanout_jobs (post_id, author_id)
    VALUES (v_id, p_author);
  END IF;
  RETURN v_id;
END $$;
```

A repeat with the same key meets the rule `UNIQUE (author_id, key)`, inserts nothing, and gets the first number. We sent one key 60 times over 16 connections: one post, one job, 60 equal answers.

### Change a follow

```sql
CREATE FUNCTION set_follow(p_user bigint, p_author bigint,
                           p_wanted boolean)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v_version bigint; v_changed int;
BEGIN
  -- the lock: changes of one list happen one after the other
  UPDATE people SET list_version = list_version + 1
  WHERE user_id = p_user RETURNING list_version INTO STRICT v_version;
  IF p_wanted THEN
    INSERT INTO follows VALUES (p_user, p_author)
    ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM follows
    WHERE user_id = p_user AND author_id = p_author;
  END IF;
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  IF v_changed = 1 THEN
    UPDATE people SET following = following
      + CASE WHEN p_wanted THEN 1 ELSE -1 END WHERE user_id = p_user;
    INSERT INTO follow_jobs (user_id, author_id, version, active)
    VALUES (p_user, p_author, v_version, p_wanted)
    ON CONFLICT (user_id, author_id) DO UPDATE
    SET version = excluded.version, active = excluded.active,
        due_at = now(), done_at = NULL;
  END IF;
  RETURN v_version;
END $$;
```

The first statement locks the row of this person. So two taps are handled one after the other, and the higher version is really the later wish. The rule `CHECK (following <= 5000)` refuses number 5,001, and the whole transaction with it.

A worker takes up to 500 jobs, and brings those for one shard over in one transaction:

```sql
BEGIN;
SELECT FROM people WHERE user_id = ANY ($1)
ORDER BY user_id FOR UPDATE;
WITH changed AS (
  INSERT INTO followers AS f
  SELECT * FROM unnest($1::bigint[], $2::bigint[], $3::bigint[],
                       $4::boolean[])
  ON CONFLICT (author_id, user_id) DO UPDATE
  SET version = excluded.version, active = excluded.active
  WHERE f.version < excluded.version
  RETURNING new.author_id,
            new.active::int - coalesce(old.active, false)::int AS step
), sums AS (
  SELECT author_id, sum(step) AS steps FROM changed GROUP BY 1
)
UPDATE people SET followers = followers + steps,
  board = followers + steps
          >= CASE WHEN board THEN 8000 ELSE 10000 END
FROM sums WHERE user_id = author_id;
COMMIT;
```

1. The authors are locked in the order of their numbers. Two workers that both bring changes for Ana and Dora then wait for each other in turn, and not in a circle.
2. A change that is older than the row does nothing.
3. `old` and `new` in `RETURNING` are the row before and after, [new in PostgreSQL 18](https://www.postgresql.org/docs/18/dml-returning.html). So the count goes up by one only if the person was not a follower before. A repeated job adds zero.
4. The flag `board` changes in the same statement as the count.

This also cools a hot spot. When Star wins a million followers in an hour, 280 people a second want to add 1 to the same row. A batch adds them in one step.

A test ran this against itself for 15 seconds: 8 connections that changed follows at random among 30 people, and 6 workers, of which some died before they closed their jobs, and some worked on with a lease that had ended. After 27,000 changes, both tables held the same pairs, all counts were right, and there was no deadlock.

### In Redis

| Key | Holds | Lives |
|---|---|---|
| `feed:{42}` | A Redis list: entries of 16 bytes, the floor at the end | 7 days after the last read |
| `follow:{42}` | Version, and the numbers of 200 accounts | 1 day after it was written |
| `post:261839...` | The text and a few counts, or "deleted" | 4 days |
| Memory of a feed server | The board | 4 days for each post |

The follow list ends after a day, also for somebody who reads all the time. Then it is read from the shard again, 600 a second on average, and any mistake in it ends with it. In between, it is replaced only by a newer one:

```lua
-- KEYS: follow:{user}. ARGV: version, packed list
local now = redis.call('HGET', KEYS[1], 'version')
if now and tonumber(now) >= tonumber(ARGV[1]) then return 0 end
redis.call('HSET', KEYS[1], 'version', ARGV[1], 'authors', ARGV[2])
redis.call('EXPIRE', KEYS[1], 86400)
return 1
```

**Why a list and not a sorted set?** Most drawings of this design show a [sorted set](https://sanoy24.github.io/system-design-academy-site/redis/index.md#sorted-sets), with the time as the score. It sorts and removes repeats by itself. But look at the measurement below: 500 entries take 22,149 bytes in place of 9,163. We must filter and merge each page anyway, and there we sort and remove repeats as well. So the sorted set would cost [$25,000 more a month](https://sanoy24.github.io/system-design-academy-site/design-social-feed/index.md#what-it-costs) for something that we do again.

### The jobs in the background

| Job | Who, how often | If it dies halfway |
|---|---|---|
| Copy a post to lists | Workers, at once | Goes on from the saved position after 30 s |
| Copy a follow to the other shard | Workers, at once | Done again. The version makes that harmless |
| Write "deleted" to Redis | API server at once, workers as a net | `erase_jobs` stays until it is done |
| Remove jobs that were done over an hour ago | Workers, each minute | Runs again |
| Compare `follows` with `followers` | Workers, all pairs once a month | Goes on from its position |
| Compare pages with the truth | Workers, 10,000 readers each night | Runs again |

Take jobs, save the position, finish:

```sql
UPDATE fanout_jobs SET due_at = now() + interval '30 seconds'
WHERE post_id IN (
  SELECT post_id FROM fanout_jobs
  WHERE done_at IS NULL AND due_at <= now()
  ORDER BY due_at LIMIT 100 FOR UPDATE SKIP LOCKED)
RETURNING post_id, author_id, after;

SELECT user_id FROM followers
WHERE author_id = $1 AND active AND user_id > $2
ORDER BY user_id LIMIT 1000;

UPDATE fanout_jobs
SET after = $2, due_at = now() + interval '30 seconds'
WHERE post_id = $1 AND after < $2;

UPDATE fanout_jobs SET done_at = now() WHERE post_id = $1;
```

[`SKIP LOCKED`](https://sanoy24.github.io/system-design-academy-site/design-notifications/index.md#can-the-database-be-the-queue) lets several workers take different jobs. The position is saved **after** the pushes. The other way round, a crash would skip 1,000 people, and nobody would know.

A delete is one transaction as well. It empties the row, and stores an `erase_jobs` row for Redis:

```sql
WITH gone AS (
  UPDATE posts SET body = NULL, images = NULL, changed_at = now()
  WHERE post_id = $1 AND author_id = $2 AND body IS NOT NULL
  RETURNING post_id)
INSERT INTO erase_jobs (post_id) SELECT post_id FROM gone;
```

Then the API server writes "deleted" under `post:{number}` and marks the job as done. If it dies in between, a worker does both a moment later. Jobs of all three kinds stay for an hour after they are done. We need them [when Redis loses its last seconds](https://sanoy24.github.io/system-design-academy-site/design-social-feed/index.md#run-it-every-day).

### Measure the tables

`fill.sql` makes 20,000 people with 100 posts each, and 2 million follows:

```sql
SET synchronous_commit = off;
INSERT INTO people
SELECT n, 'person ' || n FROM generate_series(1, 20000) n;
INSERT INTO posts (post_id, author_id, key, board, body)
SELECT p::bigint * 20000 + a, a, gen_random_uuid(), false,
       repeat('x', 40 + (random() * 160)::int)
FROM generate_series(1, 100) p, generate_series(1, 20000) a;
INSERT INTO follows
SELECT DISTINCT u, 1 + (random() * 19999)::int
FROM generate_series(1, 10000) u, generate_series(1, 200);
INSERT INTO followers SELECT author_id, user_id, 1, true FROM follows;
VACUUM ANALYZE;
SELECT relname, n_live_tup AS rows,
  round(pg_table_size(relid)::numeric / n_live_tup) AS table_bytes,
  round(pg_indexes_size(relid)::numeric / n_live_tup) AS index_bytes
FROM pg_stat_user_tables
WHERE relname IN ('posts', 'follows', 'followers') ORDER BY 1;
```

`lists.lua` stores the same entries as a list and as a sorted set, and asks Redis for the bytes:

```lua
local function entry(i)
  return struct.pack('>I8I8', 3e17 + i * 7919 * 65537,
                     1000 + i * 31337)
end
for i = 1, ARGV[1] do
  redis.call('RPUSH', KEYS[1], entry(i))
  redis.call('ZADD', KEYS[2], 3e17 + i * 7919 * 65537, entry(i))
end
return {redis.call('MEMORY', 'USAGE', KEYS[1], 'SAMPLES', 0),
        redis.call('MEMORY', 'USAGE', KEYS[2], 'SAMPLES', 0)}
```

```bash
docker run --name feed-pg -e POSTGRES_PASSWORD=feed \
  -p 127.0.0.1:48517:5432 -d postgres:18 -c shared_buffers=2GB
docker run --name feed-redis -p 127.0.0.1:48679:6379 -d redis:8
docker cp . feed-pg:/work
docker cp lists.lua feed-redis:/tmp
docker exec feed-pg psql -U postgres -q -f /work/tables.sql
docker exec feed-pg psql -U postgres -q -f /work/post.sql
docker exec feed-pg psql -U postgres -q -f /work/follow.sql
docker exec feed-pg psql -U postgres -q -f /work/fill.sql
docker exec feed-redis redis-cli --eval /tmp/lists.lua a b , 500
```

(In PowerShell, write each command on one line. In Git Bash, put `MSYS_NO_PATHCONV=1` in front of those with `/work` or `/tmp`. Give the database a few seconds to start. Remove everything with `docker rm -f -v feed-pg feed-redis`.) Filling took about a minute. The bytes for each row, which vary a little:

```text
  relname  |  rows   | table_bytes | index_bytes 
-----------+---------+-------------+-------------
 followers | 1990167 |          60 |          40
 follows   | 1990167 |          44 |          41
 posts     | 1999881 |         198 |         113

1) (integer) 9163
2) (integer) 22149
```

**A post costs 311 bytes, a follow 185**, from both sides. And the speed, with `pgbench` and `redis-benchmark` on the laptop, on battery, everything in memory. Each figure is from one run, so take it as a size and not as a limit:

| Work | Measured, a second | Needed at the peak |
|---|---|---|
| `write_post`, 16 connections | 6,000 | 43 for each shard |
| Collect 200 lists for a page, 16 connections | 1,500 (9.7 ms for one alone) | 0 in the normal case |
| A shard's part of a rebuild, 10 authors | 12,000 | 400 |
| `LPUSHX` on lists that exist, 80 in a packet | 380,000 | 14,000 for each primary |
| `LPUSHX` where no list exists | 940,000 | Costs little, as hoped |
| `LRANGE` of a whole list | 22,000 | 1,450 for each primary |

380,000 pushes a second are 2.6 microseconds for each. 9.7 ms for 200 lists are 49 for each. These are the two numbers of the [first decision](https://sanoy24.github.io/system-design-academy-site/design-social-feed/index.md#hard-decision-1-write-early-or-collect-late).

## Build it

The parts are simple. What goes wrong is their timing. `feed.py` is the whole design in one file, with dictionaries in place of PostgreSQL and Redis. Each `yield` is a moment in which others may act, or in which the program may die. Four people post, delete, follow, unfollow, become large and small again, and open their feeds, all mixed at random. After every 60 steps the workers finish what is left, and each person reads to the end of the feed, page by page. The result must be exactly what a slow and simple query gives.

```python
import random
from itertools import count

KEEP, TIDY, DROP = 8, 12, 20    # really 400, 500 and 1,000 entries
BOARD, PAGE = 60, 5             # really 4 days, and 20 posts
NOTHING = 10**9                 # a floor above every post

# --- PostgreSQL ----------------------------------------------------
posts = {}                      # id: [author, body, on the board?]
follows, followers = {}, {}     # user: authors, author: {user: row}
fanout_jobs, follow_jobs = {}, {}
famous, taken = set(), set()

# --- Redis ---------------------------------------------------------
lists = {}                      # user: [(post, author), ..., floor]
ids, numbers = count(1), count(1)


# In the stories, each "yield" is a moment in which others may act,
# or in which this program may die.
def fan_out(post, after):
    """Two followers at a time. The position is saved after them."""
    author = posts[post][0]
    chunk = sorted(u for u, (_, active) in followers[author].items()
                   if active and u > after)[:2]
    yield
    for user in chunk:
        if user in lists:                        # LPUSHX
            lists[user].insert(0, (post, author))
            if len(lists[user]) > DROP:
                del lists[user]                  # nobody reads it
        yield
    if chunk and post in fanout_jobs:
        fanout_jobs[post] = chunk[-1]
    else:
        fanout_jobs.pop(post, None)


def follow_job(user, author, job):
    version, wanted = job
    if version > followers[author].get(user, (0,))[0]:
        followers[author][user] = job            # 1. the row
    yield
    if wanted:
        lists.pop(user, None)                    # 2. then the list
    yield
    if follow_jobs.get((user, author)) == job:
        del follow_jobs[user, author]


def collect(user, before, limit, board_too=True):
    """Fan-out on read: ask the shards."""
    found = [(p, a) for p, (a, body, board) in posts.items()
             if a in follows[user] and body and p < before
             and (board_too or not board)]
    return sorted(found, reverse=True)[:limit]


def replace_tail(user, read, tidy):              # a script in Redis
    now = lists.get(user)
    if now and now[-1] == read[-1]:              # nobody was faster
        lists[user] = now[:len(now) - len(read)] + tidy


def rebuild(user):
    if user not in lists:
        lists[user] = [(NOTHING, next(numbers))]  # 1. pushes land now
    yield
    read = list(lists.get(user, [(NOTHING, 0)]))
    yield
    found = collect(user, NOTHING, KEEP, board_too=False)       # 2.
    yield
    floor = found[-1][0] if len(found) == KEEP else 0
    tail = [(floor, next(numbers))]
    replace_tail(user, read, read[:-1] + found + tail)          # 3.
    return read[:-1] + found, floor


def page(user, before, answer):
    stored = list(lists.get(user, [(NOTHING, 0)]))
    yield
    entries, floor = stored[:-1], stored[-1][0]
    if floor == NOTHING:
        entries, floor = yield from rebuild(user)
    elif len(stored) > TIDY:
        best = sorted(set(entries), reverse=True)[:KEEP]
        floor = max(floor, best[-1][0])
        replace_tail(user, stored, best + [(floor, next(numbers))])
    yield
    newest = max(posts, default=0)
    board = [(p, a) for p, (a, _, on) in posts.items()
             if on and p > newest - BOARD]
    floor = max(floor, newest - BOARD)
    merged = sorted({(p, a) for p, a in entries + board
                     if floor < p < before and a in follows[user]
                     and posts[p][1]}, reverse=True)[:PAGE]
    if len(merged) < PAGE:                       # below the floor
        older = min(before, floor + 1)
        merged += collect(user, older, PAGE - len(merged))
    answer += [p for p, a in merged]


def may_take(job):
    """A lease. One time in ten it has ended, and a second worker
    takes a job that the first still works on."""
    free = job not in taken or random.random() < .1
    taken.add(job)
    return free


def act(running):
    """One random thing happens."""
    who, other = random.sample(range(1, 5), 2)
    what = random.random()
    if what < .10:                               # one transaction
        post = next(ids)
        posts[post] = [who, f"post {post}", who in famous]
        if who not in famous:
            fanout_jobs[post] = 0
    elif what < .16:                             # one transaction
        wanted = random.random() < .75
        (follows[who].add if wanted else follows[who].discard)(other)
        follow_jobs[who, other] = next(numbers), wanted
    elif what < .17 and posts:
        posts[random.choice(list(posts))][1] = None      # deleted
    elif what < .175:
        famous.symmetric_difference_update({who})
    elif what < .27 and fanout_jobs:
        job = random.choice([*fanout_jobs.items()])
        if may_take(job):
            running.append(fan_out(*job))
    elif what < .34 and follow_jobs:
        key, job = random.choice([*follow_jobs.items()])
        if may_take((key, job)):
            running.append(follow_job(*key, job))
    elif what < .42:
        running.append(page(who, NOTHING, []))
    elif running:
        late = running[:-1] and random.random() < .2
        story = random.choice(running[:-1] if late else running[-1:])
        if random.random() < .03 or next(story, "end") == "end":
            running.remove(story)                # finished, or died


def settle(running):
    """All stories end, and the workers do all that is left."""
    for story in running:
        list(story)
    running.clear()
    while fanout_jobs or follow_jobs:
        for key, job in list(follow_jobs.items()):
            list(follow_job(*key, job))
        for job in list(fanout_jobs.items()):
            list(fan_out(*job))


def read_all(person):
    read, more = [], [NOTHING]
    while more:
        before, more = more[-1], []
        list(page(person, before, more))
        read += more
    return read


if __name__ == "__main__":
    checked = wrong = 0
    for world in range(1500):
        random.seed(world)
        for table in (posts, fanout_jobs, follow_jobs, lists, famous,
                      taken):
            table.clear()
        for person in range(1, 5):
            follows[person], followers[person] = set(), {}
        running = []
        for _ in range(10):
            for _ in range(60):
                act(running)
            settle(running)
            for person in follows:
                right = collect(person, NOTHING, 10**6)
                wrong += read_all(person) != [p for p, a in right]
                checked += 1
    print(f"{checked:,} feeds read to the end, {wrong} wrong")
```

```text
60,000 feeds read to the end, 0 wrong
```

It takes some 15 seconds. The parts to read closely:

1. **`rebuild`** makes the list with its floor `NOTHING` before it collects. If this program dies at any `yield`, the next reader finds that floor and starts again.
2. **`replace_tail`** is the Lua script from above. It changes only the part that was read, and only if nobody was faster.
3. **`page`** takes the higher of the two floors, merges above it, and asks `collect` below it.
4. **`fan_out`** saves its position last, and **`follow_job`** writes the row before it deletes the list.
5. **`may_take`** sometimes gives one job to two workers. That happens in reality when a worker is slow and its lease ends.

**Does this test find anything?** Our first version of it reported "0 wrong", and also for a program that we had broken on purpose. It tested nothing: nearly all posts came from `collect`. So we changed the program in seven places, one at a time, and sharpened the test until it noticed each one:

| What we broke | Wrong feeds of 60,000 |
|---|---|
| A list is trusted below its floor | 21,933 |
| Tidying forgets to raise the floor | 6,951 |
| The position is saved before the pushes | 893 |
| Rebuild: collect first, then make the list | 54 |
| Follow jobs without a version | 5 |
| Follow: delete the list, then write the row | 3 |
| All marks of unfinished lists are equal | 1 |

Look at the last lines. A wrong order that harms one feed in 20,000 passes every normal test, and every demonstration. **You find such errors by thinking about the order, and then prove with a test that you were right.** An eighth change, in which `replace_tail` does not check the last entry, was never noticed. The error is real: exercise 4 constructs it by hand.

## What it costs

`cost.py` uses the list prices of Amazon in Virginia, from [its public price files](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/using-ppslong.html), read on 27 and 28 December 2026: load balancer as published on 10 December, storage on 14 December, traffic on 16 December, databases on 18 December, machines and Redis on 24 December. Our own assumption: a page of 20 posts has 2,500 bytes after compression. Photos are not included, since [image hosting](https://sanoy24.github.io/system-design-academy-site/design-image-hosting/index.md#what-it-costs) has its own bill.

```python
HOURS, G = 730, 2**30                    # a month; Amazon's "GB"
PAGES = 50e6 * 10 * 1.5 * HOURS / 24


def tiers(amount, steps):
    total, start = 0, 0
    for end, price in steps:
        total += max(0, min(amount, end) - start) * price
        start = end
    return total


OUT = [(10_240, .09), (51_200, .085), (153_600, .07),
       (float("inf"), .05)]
traffic = PAGES * 2_500 / G
parts = {
    "36 Redis servers, 53 GB": 36 * .873 * HOURS,
    "48 databases, 4 cores, 32 GB": 48 * .478 * HOURS,
    "  their disks, 800 GB each": 48 * 800 * .115,
    "27 feed servers, 15 workers, 6 API": 48 * .0725 * HOURS,
    "network load balancer": (.0225 + traffic / HOURS * .006) * HOURS,
    f"pages to phones, {traffic / 1024:.0f} TB": tiers(traffic, OUT),
}
total = sum(parts.values())
for name, dollars in parts.items():
    print(f"{name:42}{dollars:8,.0f}")
print(f"{'together, dollars a month':42}{total:8,.0f}")
print(f"{'for a million pages':42}{total / PAGES * 1e6:8.2f}\n")

lists = 60e6 * (9_163 + 1_974) / 1e9     # for 60 million readers
print(f"lists and follow lists: {lists:,.0f} GB")
for name, bytes_each in (("a list", 9_163), ("a sorted set", 22_149)):
    size = 60e6 * (bytes_each + 1_974) / 1e9 + 24
    servers = 2 * -(-size // 39.6)
    print(f"  500 entries in {name:14}{size:6,.0f} GB,"
          f"{servers:4.0f} servers, {servers * .873 * HOURS:7,.0f}")

cores = 26_042 * 9.7e-3                  # 9.7 ms to collect a page
print(f"collect on read instead: {cores:.0f} cores busy at the peak")
```

```text
36 Redis servers, 53 GB                     22,942
48 databases, 4 cores, 32 GB                16,749
  their disks, 800 GB each                   4,416
27 feed servers, 15 workers, 6 API           2,540
network load balancer                          335
pages to phones, 52 TB                       4,537
together, dollars a month                   51,520
for a million pages                           2.26

lists and follow lists: 668 GB
  500 entries in a list           692 GB,  36 servers,  22,942
  500 entries in a sorted set   1,471 GB,  76 servers,  48,434
collect on read instead: 253 cores busy at the peak
```

Not included: people, support, logs, backups, traffic between zones, tax and discounts.

- **Nearly half of the bill is memory for lists.** It is the price of answering from one place. A list of 250 in place of 500 entries would save about $9,000 a month, and more people would scroll below the floor. Valkey, which speaks the same language as Redis, costs [a fifth less](https://aws.amazon.com/elasticache/pricing/) there.
- **A million pages cost $2.26.** One person who opens the app every day costs a tenth of a cent a month.
- **Is push really cheaper than pull?** 253 cores at the peak look small. But a machine should be at most half busy, and a third of them may be away with a zone. So plan about 760 cores, or 95 machines of the size that Redis uses, against 36. And all recent posts must be in memory there, too. Pull is not absurd. It is some two and a half times as expensive here, and slower.

### How much of it do you need?

| Size | Build | Leave out |
|---|---|---|
| **Start**, up to some 100,000 people a day | One managed PostgreSQL with a standby, and the query of stage 1 | Redis, workers, board |
| **Growing**, towards some millions | Lists with floors, workers, texts in Redis. A board as soon as one account has 100,000 followers | Shards |
| **Large**, our brief | All of it | A special graph database |

What must be right from the first day, because it is hard to change later: numbers that sort by time and name their shard, a cursor in place of page numbers, the key for each post, and `complete` in the answer, so that every app knows it before you need it.

## Find the limits, then scale

**The first limit is memory in Redis**, and it follows the number of readers, not of posts. Twice the readers are twice the machines. Adding them is easy here. When a list moves to a new machine, it does not have to be copied: it is made again at the next visit. Move a few percent of the readers at a time, so that the shards can keep up.

**The second is the board.** It grows with the posts of large accounts, and hangs in full on every feed server. Ten times the posts would be 17 GB. Then raise the line: with 30,000 followers it is 4 GB again, at the price of more pushes. [Later](https://sanoy24.github.io/system-design-academy-site/design-social-feed/index.md#what-changes-at-ten-times-the-size) we do this sum in full.

**The third is one account that writes too much.** An ordinary account with 9,000 followers and a program that posts each second causes 5,400 pushes a second. The limit for posts (300 a day for each account) is part of the design, not only a defence against spam.

**And a reader who follows 5,000 accounts?** Their list receives 25 times as many entries, and is cut every few hours. So they fall below the floor sooner, and each of those pages asks 16 shards about 5,000 authors. This is why the brief has a limit. Bluesky, where some people follow hundreds of thousands, [drops a part of the writes](https://jazco.dev/2025/02/19/imperfection/) to their lists instead.

## When parts fail

| What fails | What people notice | Why, and what we do |
|---|---|---|
| Phone, no network | The old page. Own posts are "sending" | The key makes the repeat harmless |
| One feed server | One slow request | The load balancer asks another. A new one loads the board first, some seconds |
| All feed servers | No feed. Posting works | 503. The app keeps the old page |
| API servers | Nobody can post, follow or delete | Reading goes on |
| Workers | Posts of small accounts come late | Jobs wait in the shards. The board is not affected |
| One Redis machine | One reader in 18 gets the board only, for a minute or so | `complete: false`. The spare takes over, and the last pushes are repeated |
| One Redis machine with its spare | The same readers wait for a rebuild, once | A new empty machine. 1,450 rebuilds a second at the start |
| All of Redis | Everybody gets the board only, 58% of the posts | See below |
| Primary of a shard | A sixteenth cannot post or follow for a minute or so | A replica takes over. Pages do not need it |
| A whole shard | The same, for longer. Rebuilds lack its authors | Their lists get a floor that says "nothing", so they are made again later |
| All shards | No new post anywhere | Pages above the floor still work, for hours |
| A zone | See [where the parts stand](https://sanoy24.github.io/system-design-academy-site/design-social-feed/index.md#where-the-parts-stand) | |
| A photo cannot be loaded | A grey box | That is [the other design](https://sanoy24.github.io/system-design-academy-site/design-image-hosting/index.md#when-parts-fail) |

**All of Redis is empty.** This is the case that decides if the design is good. Every page now needs a rebuild: 26,000 a second, and each asks all 16 shards. So each shard gets 26,000 questions a second, and can answer 12,000 on the laptop. Without protection the databases go down as well, and then nobody can post either.

So the feed servers allow only 6,000 rebuilds a second together. Everybody else gets a page from the board with `complete: false`, for which the follow list must come from the shard: one simple question, 1,250 a second for each. After a little over two hours, all 50 million people of a day have their list again. Most of those who came in the first minutes were served after some more tries.

Whom do we let in first? Those who have asked before. The app sends back a token with the time of its first try, and older tokens go first. Otherwise somebody can be unlucky for two hours.

## Run it every day

The general part is in [the first design](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#run-it-every-day). This is special here:

**After a failover in Redis.** The spare receives changes [a little later](https://redis.io/docs/latest/operate/oss_and_stack/management/replication/) than the primary. When it takes over, the last second or so is missing: some pushes, some follow lists, and some "deleted". Nothing looks broken. The missing entries lie above the floor, so nobody would ever look for them. So this is step 1 of the instructions, and it is run by a program, not by a person:

```sql
UPDATE fanout_jobs SET after = 0, done_at = NULL, due_at = now()
WHERE done_at > now() - interval '2 minutes';
UPDATE follow_jobs SET done_at = NULL, due_at = now()
WHERE done_at > now() - interval '2 minutes';
UPDATE erase_jobs SET done_at = NULL, due_at = now()
WHERE done_at > now() - interval '2 minutes';
```

At the peak that repeats 82,000 posts and 30 million pushes, two and a half minutes of work for the workers beside the rest. Every repeat is harmless, since all our stories were built so that they can run twice. **That is what the effort was for.**

**Release feed servers** three at a time. A new one loads the board before it says that it is healthy: 1.7 million posts, some 100,000 from each shard. If all 27 did that at the same moment, each shard would read them 27 times.

**Restore a shard** to an earlier time, because somebody deleted the wrong rows. The lists then hold numbers of posts that the shard no longer knows. A page skips them, as it skips deleted ones, and their texts in Redis end after four days. The follows are harder. Ben's shard says "Ben follows Ana", and Ana's shard has forgotten it. So after a restore, run the comparison of `follows` and `followers` for this shard at once. The truth is always on the side of the reader.

**Change the line.** From 10,000 to 30,000 followers: change the number, and the next follow or unfollow of an account sets its flag again. Old posts stay on the board until they are four days old. There is no moment at which everything must switch.

**Rights.** Feed servers may only read from the shards. API servers may call the functions and empty a post, and may not change `followers`. Workers may write jobs and `followers`, and never a post.

## Know that it works

| Measure | Normal | Wake somebody when |
|---|---|---|
| Pages answered with 200 | Over 99.95% | Below 99.5% for 5 minutes |
| Share of pages with `complete: false` | Under 0.1% | Over 2% for 5 minutes |
| Time for 99 of 100 pages | Under 100 ms | Over 300 ms for 10 minutes |
| **Test people**: a small and a large account post each 10 s, a reader looks | Seen after 1 s | Not seen after 5 s, three times |
| Oldest job that is due | Under a second | Over 30 s |
| Age of the board, on any server | Under 2 s | Over 10 s |
| **Pages that differ from the truth**, 10,000 readers each night | **0** | At the first one, in working hours |

The last line is the important one. A post that is missing in one list causes no error, no slow request and no line in any log. So each night we take 10,000 readers at random. We make their page twice: as usual, and with the slow query of stage 1. After a minute of waiting, to allow for work in progress, the two must be equal.

**What does 99.95% allow?** 22 minutes in a month, or 11 million of 23 billion pages. "Some posts may be missing" is counted apart, or a week without Redis would look like a perfect week.

Look at these in working hours: rebuilds a second (400 is normal, a rise means that lists are lost), pages below the floor (if they grow, the lists are too short), and the size of the board.

## Security and abuse

**Check on each page, not only when copying.** A list says what was true when it was written. If one day posts can be private, the question "may Ben see this?" belongs to the moment of reading, where the follow list is checked already.

**Blocking.** Ana blocks Ben. This ends the follow in both directions, by the same `set_follow` with its jobs. A row in `blocks` on Ana's shard prevents a new one: 403. Ben's next page is without Ana. But Ana's profile is public, so Ben can log out and read it there. Say so honestly in the app. A block is protection from being bothered, not from being read.

**Bought followers.** Whoever can buy 10,000 followers gets on the board. That does no harm: the board shows a post only to those who follow the author. But the number of followers is something that people pay for. So limit follows for each account (400 a day), and look for groups of new accounts that all follow the same people.

**Programs that read everything.** Profiles are public, and somebody will copy them. A limit for each account and each address slows that down. [It does not stop it](https://sanoy24.github.io/system-design-academy-site/abuse-ddos/index.md).

**A deleted post can still be on a screen**, in a screenshot, or in somebody else's archive. We promise that **we** do not show it any more after 10 seconds. Its photos follow the slower rule of their own design, up to an hour. And the texts in our backups go when the backups end.

## Worked example: Star has news

It is the busiest minute of the evening. Star, with 50 million followers, writes: "I am coming back." In the next ten minutes 15 million more people than usual open the app. What happens?

**Without a board**, 30 million copies are due. The workers can do 450,000 pushes a second, and 249,000 are needed for everybody else. So 200,000 a second are left, and the last follower has the post after **two and a half minutes**. In a single line of jobs, everybody else's posts wait behind it. Meanwhile the first readers have answered. Their answers are ordinary posts and overtake Star's. For some people the evening starts with 40 friends who write "Really?!".

**With the board**, all 27 servers have the post after one second. Then the readers come:

| Part | Usual peak | In these ten minutes | Has |
|---|---|---|---|
| Feed servers, pages a second | 26,000 | 63,500 | 40,500 |
| Redis, lists read by each primary | 1,450 | 3,500 | About 22,000 |
| Star's text | | In memory, 27 times | |
| Shards | | No page needs them | |
| Workers, pushes a second | 249,000 | 340,000 with the answers | 450,000 |
| Photo at the CDN | | 20 Gbit/s | Not our machines |

**The feed servers break first**, because of the work and not because of Star. Three measures, in this order:

1. The app has a page from before. It shows that at once, and asks for the new one in the background. If it gets a 503, it waits a random time between 2 and 10 seconds.
2. Feed servers that are too busy send 10 posts, without the "who else liked this" beside each. That is a switch, and it was tried before.
3. Ten minutes are enough to start 20 more servers, if loading the board takes seconds.

**What would have broken with another choice?** The likes. Three quarters of a million people press the heart in ten minutes, 1,250 a second on one number. In a row of the database, each waits for the one before. [The next section](https://sanoy24.github.io/system-design-academy-site/design-social-feed/index.md#what-if-people-like-posts) treats that.

## Extend the design

### What if the best posts come first?

Newest first is honest and simple. But a person receives 282 posts a day here, and most people do not read that many. So sooner or later somebody asks for a feed in which the best come first. Our design already has most of it. The merge gives a few hundred **candidates**: the list and the board, everything since the last four days.

```mermaid
flowchart TB
  C[Candidates<br/>about 1,000] --> L[Simple score<br/>keeps 200]:::new
  L --> H[Model<br/>scores 200]:::new
  H --> M[Rules: mix,<br/>remove, freeze]:::new
```

1. A **simple score** costs a few microseconds: age, likes, and how often Ben has reacted to this author. For 26,000 pages a second even that is 26 million scores.
2. A **model** estimates how likely Ben is to answer, like or skip, for the best 200 only. It needs facts about Ben, the author and the post, which must be kept ready in memory. This is now the most expensive part of the system.
3. **Rules** at the end: not three posts by one author in a row, nothing that Ben has seen.

What changes in the design:

- **The cursor breaks.** "Older than this post" means nothing if the order is by score, and the scores change each minute. So the result is **frozen**: 200 numbers under `ranked:{42}` for 30 minutes, and the cursor is a place in it. Pulling down makes a new one. Deleted posts are still skipped on each page.
- **It can fail.** Then we show newest first. Keep this way in daily use, for example as a second tab, so that it really works.
- **Nobody can say any more if a page is right.** The nightly comparison still works for the candidates. For the order you need experiments with real people.

X published how its own feed does this. Its service ["Home Mixer"](https://github.com/twitter/the-algorithm/blob/main/home-mixer/README.md) has the same steps in the same order: candidate generation, feature hydration with about 6,000 features, scoring, filters, mixing. And it keeps a "reverse chron pipeline in case Scored Tweets fails".

### What if people like posts?

Two questions hide here. "Has Ben liked this?" is a fact about a pair. "How many likes?" is a sum.

- **The pair** is a row `(user_id, post_id)` on Ben's shard, written at once. The page asks for its 20 posts in one question there. A second tap meets the primary key and changes nothing.
- **The sum** is the hot spot. 1,250 likes a second for one post would queue up at one row. So the API servers add the likes in memory and send a sum for each post every 5 seconds, [as with the visits of a short link](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md): with 6 servers, that is about one update a second, however many people press.

If a server dies, up to 5 seconds of its likes are missing in the sum. The rows are the truth, so a job can count again. For one post that means asking all 16 shards, so do it only for posts that changed much. The page shows "1.2M" anyway.

The current sum lies beside the text in Redis and on the board. It may be 10 seconds old there. Ben's own like is added by the app, so that the heart reacts at once.

### What if new posts should appear by themselves?

An open app asks every two minutes: `GET /v1/feed?after=<newest number>`. The answer is only a count, and the app shows "12 new posts". It does not move the text under the reader's thumb.

If a person has the app open for 50 minutes a day, 1.7 million are open on average. That makes 14,500 questions a second, and 43,000 at the peak, more than the pages. But each is cheap: read the list, look at the board, count, fetch no text. A [connection that stays open](https://sanoy24.github.io/system-design-academy-site/realtime/index.md) would save the questions, and cost gateways, a registry, and a message to each reader for each post. That is push again, and for Star's posts it would be 50 million at once. For a feed, asking is enough.

### What changes at ten times the size?

500 million people a day and 200 million posts: the size of X or beyond. The numbers of our model, times ten:

| | Our brief | Ten times | What to do |
|---|---|---|---|
| Pages a second | 26,000 | 260,000 | 260 feed servers |
| Board, line at 10,000 | 1.7 GB | 17 GB | Line at 30,000: 3.9 GB |
| Pushes a second | 249,000 | 3.6 million, with the new line | 180 workers |
| Memory of Redis | 692 GB | 6.9 TB | 175 primaries |
| Questions for the board, each shard | 27 a second | 260 | One reader for each zone passes it on |

Nothing in this table needs a new idea. What needs one is everything that spans the whole:

- **Regions.** Readers in Tokyo should not wait for Virginia. Each region gets its own Redis, workers, feed servers and board, for the people who live there. Posts and follows are copied between regions, and each region pushes only to its own lists. A post then appears in another region a little later. The key and number of a post still come from one place, the home shard of the author. [Multi-region](https://sanoy24.github.io/system-design-academy-site/multi-region/index.md) explains the price.
- **Cells.** 175 primaries that every feed server talks to are 175 reasons for a bad minute. Divide the readers into ten groups with their own Redis and feed servers. A broken one then harms a tenth.
- **Search and trends** are other systems, fed by the same posts. A [search engine](https://sanoy24.github.io/system-design-academy-site/search/index.md) keeps an index in slices of time, since most people want the newest matches. Trends count words in [windows](https://sanoy24.github.io/system-design-academy-site/stream-processing/index.md#windows) with a small table of [heavy hitters](https://sanoy24.github.io/system-design-academy-site/hot-spots/index.md#the-space-saving-algorithm), and compare each word with its own usual rate. Otherwise "good morning" would win every day.

For comparison: in 2013 Twitter reported [300,000 requests a second for timelines and 30 billion deliveries a day](https://highscalability.com/the-architecture-twitter-uses-to-deal-with-150m-active-users/). Our model without a board would have 28 billion.

## Other designs you will meet

**Push for everybody.** One way, no board, no merge. Bluesky works like this: its lists are in ScyllaDB and not in Redis. Good up to some million followers for the largest account, and much simpler. Keep separate lines for large and small jobs, so that one large post does not hold up all others.

**Pull for everybody**, from servers built for it. Each one holds the newest posts of a part of all authors in memory, and a page asks all of them. Facebook and LinkedIn chose this. It is the better way if the order is computed for each page anyway, since then the rules can change without rewriting any list. The price is many cores, and a page that is as slow as the slowest server that it asks.

**Lists in Cassandra or ScyllaDB.** A list is a partition with a [time to live](https://sanoy24.github.io/system-design-academy-site/specialized-databases/index.md). Disks are cheaper than memory, so lists can be long, and there is no rebuild. But the filter for each page remains, and [deleted rows cost reads later](https://sanoy24.github.io/system-design-academy-site/specialized-databases/index.md#tombstones), just where lists are cut all the time.

**A graph database for follows.** It is drawn in many designs, and rarely needed. Our questions go one step far: whom do I follow, who follows me. Two tables with a good key answer them. It becomes interesting for "people whom your friends follow", and that can be computed at night.

**Kafka between post and workers.** The post is written to the shard, a relay passes it to a log, and workers read from there. That is right as soon as five other systems want each post: search, trends, spam, statistics, notifications. For the lists alone, a table of jobs has one part less, and a job can carry a position.

**Whole posts in the lists**, not only numbers. One round trip less for each page. Then one post exists 600 times, an edit or a delete must find all of them, and a list needs ten times the memory.

## Questions a reviewer will ask

<details><summary>Why 10,000 followers? Would the number of posts not be the better line?</summary>

For the cost of one pair, yes: only how often Ana writes and Ben reads matters. But the cost of a pair is small on both ways. We draw the line for two other reasons, the burst and the memory of the board. The burst grows with followers, and so does the saving for each kilobyte of board: a post with 100,000 receivers saves 60,000 pushes and takes 1,000 bytes. One with 200 saves 120 and takes the same 1,000 bytes. So the best posts for the board are those with the most receivers.
</details>

<details><summary>What does Ben see if Star's post is answered by Ana?</summary>

Star's post arrives through the board after a second at most, Ana's answer through a worker after some fractions of a second. So in rare cases the answer is first. It carries the number of the post that it answers. The app shows that post with it, and fetches it if necessary. Without the board this happened for minutes. No design here promises that a cause is always seen before its effect. We only make the wrong order rare and harmless.
</details>

<details><summary>What is a repost in this design?</summary>

A post of its own, with an empty text and the number of another post. It is pushed or goes on the board by the followers of the person who reposts. The page fetches both texts. If three people repost the same thing, the page keeps the first and shows "Ana and 2 others". So the rule for repeats looks at the original number. If the original is deleted, the repost is skipped, too.
</details>

<details><summary>Two posts get their numbers on different machines. Is "newest first" still right?</summary>

Nearly. The clocks of two shards may differ by some milliseconds, and so may the order of two posts. Nobody can notice that. What would be noticed is a clock that is wrong by minutes: all posts of that shard would stand too high or too low. So a shard whose clock is more than 100 ms off must not give numbers. And the numbers of one author come from one shard, so their order is right.
</details>

<details><summary>Can a new post be skipped when somebody scrolls?</summary>

New posts have higher numbers than the cursor, so they stand above page 1, and appear with the next refresh. A post can also arrive late: written before page 1 was read, pushed after. Then it belongs to a place that Ben has passed already. It is on the list, and Ben sees it with the next refresh. If you want none to be missed, let the app remember the highest number it has seen, and mark what comes in below it.
</details>

<details><summary>Why is the list not in the memory of the feed servers, like the board?</summary>

Then each reader would have to come back to the same server, or each server would need all lists. The first can be done with [consistent hashing](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md), and saves a round trip. But with every release of the feed servers, all lists would be gone. In Redis they survive, and the feed servers can be replaced at any time. The board is different: it is small, equal for all, and loaded in seconds.
</details>

<details><summary>Why not simply delete a list whenever anything is unclear?</summary>

We do that, for a follow. A rebuild costs each shard one question of about a millisecond, so 400 a second are nothing. For an unfollow it is not needed, because the filter is right without it. For each new post it would be pull again. And after a failure of Redis everybody would come at the same time, so there we repeat the pushes first.
</details>

<details><summary>What if a feed server is cut off from the shards, but not from its readers?</summary>

Its board stops at the moment of the cut. New posts of large accounts are missing, and deleted ones are still shown. The server knows how old its board is. After 10 seconds it reports that it is not healthy, and the load balancer sends readers elsewhere. If **all** servers report this, the shards are the problem. Then the load balancer must keep them, since an old board is better than none. Most load balancers have this rule under a name such as "fail open". Check that it is on.
</details>

## Trade-offs

| Decision | Instead of | Because | Redesign when |
|---|---|---|---|
| Push for small accounts, a board for large ones | One way for all | No burst, and half of the pushes gone | No account has more than 100,000 followers |
| Lists hold numbers | Whole posts | A delete is one write | Never |
| Filter on each page | Correct the lists | An unfollow cannot be missed | Readers follow far more than 5,000 |
| A Redis list | A sorted set | 2.4 times less memory | You need the rank of an entry |
| Lists end after 7 days | Keep all | 40% less memory | Most people come once a week |
| A follow deletes the list | Add to it | The floor stays true | Rebuilds pass some thousand a second |
| The feed servers ask for the board | Somebody sends it | They know how old it is | Over 100 servers. Then one asks for a zone |

And when is none of this needed? For the news inside a company, or a club with 5,000 members, stage 1 is the final design: two tables, one query, an index. Even with 100,000 people a day it is only one machine and a standby. Most projects that begin with Redis and workers have fewer.

## In real systems

**Twitter**, in 2013, [pushed to lists in Redis](https://highscalability.com/the-architecture-twitter-uses-to-deal-with-150m-active-users/) with at most 800 entries, for everybody who had logged in within 30 days, and kept each list on three machines. An entry had the number of the post, the number of the author, and 4 bytes of marks. Lady Gaga's posts needed up to 5 minutes to reach 31 million followers, so answers arrived before the original. The team was then moving to merge the largest accounts at the time of reading.

**Facebook** collects at the time of reading. Its [Multifeed](https://engineering.fb.com/2015/03/10/production-engineering/serving-facebook-multifeed-efficiency-performance-gains-through-redesign/) has "leaf" servers that keep recent actions in memory, usually 20 for one full copy of the index. "Aggregators" ask them, rank and filter. At first both ran on the same machine. Separating them saved 40% of memory and processor time, since one needs mostly memory and the other mostly processors.

**LinkedIn** compared both ways for [FollowFeed](https://www.linkedin.com/blog/engineering/feed/followfeed-linkedin-s-feed-made-faster-and-smarter) and chose to collect. Its reason was not speed but change: scores are computed with each question, so a new way of ranking can be tried without rewriting stored feeds.

**Bluesky** pushes, and accepts losses. People who follow hundreds of thousands made some shards hot. So for whoever follows more than a "reasonable limit", [a part of the writes is dropped](https://jazco.dev/2025/02/19/imperfection/) at random. With a limit of 2,000, somebody who follows 4,000 gets half. Fan-out jobs of large accounts went from 5 to 10 minutes down to under 10 seconds.

**Mastodon**, which anybody can run, keeps [home feeds in Redis](https://docs.joinmastodon.org/admin/config/) only for people who were there in the last 7 days, and makes them again for those who return. Its documentation also warns of the price: if that time is too short, the servers do nothing but rebuild.

## Common mistakes

**Multiplying by the average.** "200 followers, so 200 copies." Those with many followers write more. It was 1,410.

**"Celebrities are too expensive to push."** For the pair, push is still cheaper. The burst is the problem, and the board is the opportunity. Whoever has the wrong reason draws the line in the wrong place.

**Reading first, then making the list.** It works in every test. It loses a post now and then, for one person, without a trace.

**An empty list that looks finished.** The server dies during the rebuild, and somebody sees "nothing new" for a week.

**Correcting copies in place of checking them.** A delete that must reach 9,999 lists will miss one. A text that is gone is gone for all.

**`page=2`.** Three new posts arrive, and the reader sees three old ones again.

**A list without an end.** People who never come back get posts for years, in the most expensive memory you have.

**Saving the position before the work.** After a crash 1,000 people are skipped, and the job is "done".

**A rebuild from a replica.** The proof said "everything that was committed before". A replica does not know that yet.

## Exercises

### 1. Move the line

Your feed servers have only 1 GB to spare. Which line do you choose with the table of `decide.py`, and what does it cost in workers? What would you try before you accept that?

<details><summary>Solution</summary>

At 30,000 followers the board needs 0.4 GB. The pushes rise from 249,000 to 359,000 a second, so 12 workers in place of 9 are needed, and 18 with a spare zone. Before that: keep the board for 2 days in place of 4. At a line of 10,000 that is 0.85 GB. More pages then go below the floor, but the list of a reader goes back only some four days anyway. Or keep numbers for 4 days, 16 bytes each, and texts for one day only.
</details>

### 2. Swap two lines

In `races.py`, change `return_list_first` so that it reads the posts first and then sets the marker, but still replaces the marker at the end. How many orders lose the post?

<details><summary>Solution</summary>

```python
def return_list_first(w):
    found = list(w.posts)
    yield
    w.feed = ["marker"]
    yield
    w.feed = [p for p in w.feed if p != "marker"] + found
```

1 of 20: the post is committed after the read, and pushed before the marker exists. The marker is there, and does not help, because it was set after the look. What protects us is not the marker but the order.
</details>

### 3. A strict promise

The product team wants: "After an unfollow, the next page is always right, even if Redis did not take the new follow list." What do you change, and what does it cost?

<details><summary>Solution</summary>

The API server must know that the new list has arrived before it answers. If the write fails, it could answer 503, although the change is stored. That is confusing, but the app repeats, and the `PUT` or `DELETE` is harmless. Better: the answer contains the new version, 18. The app sends it with each page request for a day. A feed server that finds version 17 in Redis reads the follow list from the shard. It costs a few bytes, and one question to a shard in the rare case. The same trick, a version that the reader brings along, gives "you see your own writes" in [many systems](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md).
</details>

### 4. Break the tail check

`replace_tail` looks at the last entry before it changes anything. Construct a story in which posts are lost without this check. Use a list with 10 entries and a floor, two feed servers, and some pushes.

<details><summary>Solution</summary>

Servers A and B both read all 11 entries. B tidies: it keeps 4 entries and a new floor, so the list has 5. Now six posts are pushed, and it has 11 again. A wants to replace "the last 11 entries", which it once read, by its own 5. Without the check it removes all six new posts. They are above the floor, so no page will ever ask the shards for them. With the check, A sees another number in the last entry and does nothing. In `feed.py` this needs so many things in the right order that 60,000 feeds did not show it.
</details>

### 5. Close friends

People want to write posts that only their "close friends" can see, a list of up to 150 people. What do you change in the tables, in the push, on the board, and on the page?

<details><summary>Solution</summary>

A table `close_friends (author_id, user_id)` on the author's shard, and a column `audience` in the post. Such a post always takes the way of the push, also for Star, since it has at most 150 receivers. It must never go on the board, or each feed server would need the friends of all authors. The worker pushes to those who are friends **and** followers. The filter on the page is now a question of rights, and not of taste: somebody may have been removed from the friends after the push. So Redis gets the friends of the author under `close:{author}` with a version, and the page checks it for each post of this kind. The profile, a direct link, the search and the rebuild need the same check. Photos need [signed addresses](https://sanoy24.github.io/system-design-academy-site/design-image-hosting/index.md#what-if-a-photo-is-only-for-some-people).
</details>

## Check your understanding

```quiz
? Star writes 5 posts a day and has 50 million followers. Ben loads 15 pages a day. A push costs 3 µs, and pulling one list from the database 50 µs. Which is cheaper for the pair Star and Ben?
+ Push, 15 µs a day against 750 :: Yes. The number of followers does not matter for one pair. Other reasons put Star on the board.
- Pull, because Star has 50 million followers, and each of them would need a copy :: Every one of those pairs has the same comparison, and in each of them push is cheaper.
- Pull, because Ben reads more often than Star writes :: Frequent reading is the reason for push: the work is done once and used often.
- Both cost the same, only at another time :: The time is different, but the counts are too: 5 writes against 15 reads.
@ push and pull

? What is the main reason why the posts of large accounts go on a board?
- Redis could not store 50 million copies of one number, even with 18 machines :: 16 bytes for 30 million lists are half a gigabyte. That would be possible.
- Large accounts must appear before small ones :: The page sorts by number only. The way that a post took plays no part.
+ Few posts serve very many readers :: Yes. Each server can hold them all. A post there costs 27 copies, and the burst of millions of writes is gone.
- Their followers change too fast to be stored :: Followers of large accounts are stored in the same table as all others.
@ board

? Cem comes back after a month. A feed server reads the newest posts from the shards and then creates the list. What can happen?
% Scenario
- The list has some posts twice :: A page removes repeats. That is the harmless side.
+ A post that is committed in between is missing for good :: Yes. It was too late for the read, and its worker found no list. Make the list first, then read.
- `LPUSHX` creates a second list for Cem :: It does nothing if the key does not exist. That is why the post is lost.
- Nothing, since the worker tries again after 30 seconds :: The worker has done its job. For it, "no list" is a normal result.
@ rebuild

? A list says "floor: 871". What does that mean?
- The list has 871 entries :: The number is the number of a post, and marks a point in time.
- Posts below 871 were deleted :: They exist. Only this list does not know them.
+ The list knows every pushed post above 871, and promises nothing below :: Yes. Below the highest floor the shards are asked.
- 871 is the last post that Ben has read :: The list does not record what was read.
@ floor

? Ana deletes a post. Its number stands in 400 lists. What is the right thing to do?
+ Empty the text, and let each page skip numbers without a text :: Yes. One write, and no list can be forgotten.
- Store a job that removes the number from all 400 lists, and repeat it until it is done :: It works most of the time, and costs 400 writes that nobody needs.
- Wait until the lists end after seven days :: The post would be shown for up to a week, or longer for people who read daily.
- Delete the 400 lists, so that they are made again :: Right, but it causes 400 rebuilds for something that a filter does for free.
@ deletes

? A worker saves its position after each 1,000 pushes, and dies after 600 of them. What does the next worker do, and what do readers see?
% Debugging
- It starts with number 601, so nobody notices :: The position was not saved, so nobody knows about the 600.
- It skips the 1,000 followers of this round, and 400 people never see the post :: That would happen if the position were saved before the pushes.
+ It repeats all 1,000, and 600 lists have the number twice :: Yes. A page counts a number once, so nobody sees it.
- It stops, because the job is still held by the first worker :: The job is due again after 30 seconds.
@ crashes

? Redis fails over, and the spare did not receive the last second. Why is it not enough to wait for the next posts?
- The lists are locked until all entries are there :: Nothing in Redis knows that something is missing.
- The next push will find a gap and ask for the missing one :: That works in a chat with numbers 1, 2, 3. Here the numbers have gaps by nature.
+ No page ever asks for the missing entries :: Yes. They are above the floor, and the lists look complete. So the jobs of the last two minutes are run again.
- The shards have lost these posts as well :: They were committed in two zones before the 201.
@ failover

? All of Redis restarts empty at the peak. Why must the feed servers limit the rebuilds?
= Every page would ask all 16 shards for the newest posts, 26,000 questions a second for each shard, and a shard can answer about 12,000. The databases would then be too slow for writing as well, and a loss of a cache would become a loss of everything. With 6,000 rebuilds a second, the shards stay healthy. Everybody else gets the board, with `complete: false`, until their turn comes.
! What does one rebuild ask, and of how many shards?
@ overload

? Your product has 20,000 users, and the most followed one has 3,000 followers. Which design do you propose?
% Design challenge
- Push to lists in Redis, since feeds are read more often than written :: True, but one query of a few milliseconds is enough here, and is never out of date.
+ Two tables and one query :: Yes. It has no copies, so it has none of the problems of this chapter.
- Board only, since nobody has very many followers :: The board is for posts with many readers. Here nobody needs it.
- The full design, so that nothing must be changed later :: Every part must be run and watched. Keep only the choices that are hard to change: numbers, cursor, keys.
@ sizing

? A feed is now ordered by a score. Why does the cursor "older than post 871" no longer work, and what replaces it?
= The order by score has nothing to do with the number of a post, and scores change while somebody reads. The next page could repeat posts or skip some. So the ranked result is stored once, for example 200 numbers for 30 minutes, and the cursor is a place in this stored result. A refresh makes a new one.
! What must stay the same between page 1 and page 2?
@ ranking
```

## Summary

- **When to work** is a question for each pair of reader and author: how often one writes against how often the other reads. Here push wins for nearly every pair.
- **Large accounts** are different for two reasons: their copies are all due at once, and one shared copy serves millions. The posts of 0.09% of the accounts are on a **board** in each feed server, and are 58% of what people read.
- **The post itself stores its way.** So there is no moment in which it takes both ways, or none.
- **A list is a proposal.** Each page checks the follow list, removes repeats, sorts, and skips what has no text. So unfollow and delete work without touching a list, and jobs may run twice.
- **Every source has a floor.** Above it everything is known, below it the shards are asked.
- **Open the door first, then look.** Make the list before you collect. Write the follower row before you delete the list. The other order loses one post in many thousand, silently.
- **Lists can always be made again**, so they live only for people who come. The danger is that all are lost at once: limit the rebuilds, and show the board meanwhile.
- **Compare with the truth each night.** A missing post causes no error anywhere.

A post is small, and a copy of it costs almost nothing. That was the reason why push works. Now let the thing that people upload be a film of two hours. Nobody can copy that to a million lists, and nobody can even send it in one piece: each viewer has another screen and another network, and the network changes while they watch. One upload becomes hundreds of small files in several qualities. That is [video streaming](https://sanoy24.github.io/system-design-academy-site/design-video/index.md).

## Mastery checklist

```checklist
I can compare push and pull for one pair of reader and author, with numbers, and say why followers do not appear in the comparison
I can give the two real reasons to treat an account with 50 million followers differently
I can choose the line between lists and board from memory, pushes and the longest burst
I can explain what a floor is, and which source answers for a post above or below it
I can write a rebuild that loses no post, and show the order of steps in which the obvious version does
I can make unfollow and delete work on the next page without changing any list
I can say what happens after a crash at any step of a post, a follow and a rebuild
I can bring back an empty Redis at the peak without breaking the databases
I can say when one query on two tables is the better design
```
