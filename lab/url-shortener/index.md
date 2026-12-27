# Lab: Build a URL Shortener

> Write a URL shortener in Python: random codes, safe targets, redirects, a cache, visit counting in batches and idempotent creates.

Source: https://sanoy24.github.io/system-design-academy-site/lab/url-shortener/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-26.

## Objective

Build a working URL shortener in Python. It gives a long address a short code, redirects visitors to the long address, counts the visits, and keeps its promises when two requests arrive at once or the process is killed. You write it in six steps, and tests tell you when each step is right.

This lab goes with the chapter [Design: URL Shortener](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md).

## Prerequisites

- [HTTP](https://sanoy24.github.io/system-design-academy-site/http/index.md): methods, status codes and header fields.
- [Transactions](https://sanoy24.github.io/system-design-academy-site/transactions/index.md): commit, rollback and what a constraint does.
- [Caching basics](https://sanoy24.github.io/system-design-academy-site/caching-basics/index.md): hit, miss and TTL (the time an entry is kept).
- [Delivery and idempotency](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md): why a request is sent twice, and how the receiver notices.
- You should be able to read Python with classes and threads.

## The problem

A shop prints links on its parcels. The links must be short, and they must keep working. The shop wants to know how often each link is followed. It must be able to switch a link off.

You are given a shortener that runs but does this badly. Its codes are 1, 2, 3, so anyone can walk through every link. It accepts any text as an address. Its redirect is permanent, it counts nothing, and a retried request makes a second link.

The finished service answers these requests:

| Request | Answer |
|---|---|
| `POST /api/links` with `{"url": ..., "days": 7}` (`days` is optional) | 201 with the code and the short URL |
| `GET /CODE` | 302 to the long URL, 404 if unknown, 410 if expired or disabled |
| `GET /api/links/CODE/stats` | The visits counted so far |
| `DELETE /api/links/CODE` | 204, and the link is disabled |

A POST may carry an `Idempotency-Key` header: a name the caller makes up for one request, and repeats when it sends that request again.

## What you need

Python 3.12 or newer and nothing else. No packages, no Docker, no network. The database is SQLite, which comes with Python, in one file. Everything runs on your own computer, on the address `127.0.0.1`. You need two or three terminal windows.

On macOS and Linux, type `python3` if `python` is not found.

## The files

Press **Download the lab** at the top of the page and unpack the ZIP file. Open your terminals in the `url-shortener` folder it contains.

| File | What it is |
|---|---|
| [shortener.py](https://sanoy24.github.io/system-design-academy-site/labs/url-shortener/shortener.py) | Your starting point, with `TODO` comments |
| [client.py](https://sanoy24.github.io/system-design-academy-site/labs/url-shortener/client.py) | Sends requests, so that you need no `curl` and no quoting |
| [test_shortener.py](https://sanoy24.github.io/system-design-academy-site/labs/url-shortener/test_shortener.py) | The tests, one group for each step |
| [solution/shortener.py](https://sanoy24.github.io/system-design-academy-site/labs/url-shortener/solution/shortener.py) | One possible answer. Open it after you have tried |

## Start the initial version

In one terminal:

```bash
python shortener.py
```

In another:

```bash
python client.py create https://example.com/a
```

The answer is 201 with code `1`. Now follow the link and ask for its statistics:

```bash
python client.py visit 1
python client.py stats 1
```

The visit is answered with `301 Moved Permanently`, and the statistics say 0 visits. The client does not follow redirects, so you see exactly what a browser would receive. Now try this:

```bash
python client.py inject
```

It asks for a link whose "URL" contains a line break followed by `Set-Cookie: session=stolen`. The starter stores it. When the link is followed, the answer has a real `Set-Cookie` header that the attacker wrote. This is **header injection**: a line break ends one header field and starts another. Python's `send_header` [does not reject line breaks](https://docs.python.org/3/library/http.server.html#http.server.BaseHTTPRequestHandler.send_header), so your code must.

Stop the server with Ctrl+C. Delete `links.db` whenever you want to start with an empty database.

## How the code is arranged

- `Handler` turns HTTP into calls on `Service`. Most of it is written.
- `Service` holds the rules: `create`, `follow`, `disable`, `stats`.
- `Store` is the database. Each operation opens its own connection, so threads never share one.
- `Cache` remembers lookups for a few seconds.
- `Visits` counts in memory. A background thread calls `flush` every 5 seconds.

`store.writing()` starts a transaction with [`BEGIN IMMEDIATE`](https://www.sqlite.org/lang_transaction.html). SQLite allows one writing transaction at a time, so everything inside the block happens with no other writer in between. Leaving the block with an error undoes all of it.

## Guided steps

Run all your tests with `python test_shortener.py`. On the untouched starter, all 32 fail. Run one group at a time while you work. To see the same tests pass against the answer, add `--solution`. The tests use a clock that they move by hand, so no test waits for a link to expire.

### Step 1: random codes, and the primary key

A code is 7 characters from the 62 digits and letters (**base62**). That gives 62^7, about 3.5 million million codes. Choose them with [`secrets`](https://docs.python.org/3/library/secrets.html), which is made to be hard to guess. A counter can be guessed. A hash of the URL would give two owners the same link, and each owner needs separate statistics.

Random codes can collide. Do not look first and then insert: on many databases another request can insert between the two. Insert, and let the **primary key** (the column the database keeps unique) refuse. Then try another code, a limited number of times.

Write `random_code` and `Service.insert`.

```bash
python test_shortener.py Step1Codes
```

**Expected behaviour:** codes look like `5lHU4DS`. The same URL created twice gives two codes.

### Step 2: check the target

Write `check_target`. A shortener sends strangers wherever the link says, so it accepts only `http` and `https` addresses with a host.

- Allow only the printable ASCII characters from `!` to `~`. This shuts out line breaks, other control characters and spaces. A caller can send other characters percent-encoded.
- Check this **before** parsing. Python's `urlsplit` [silently removes tabs and line breaks](https://docs.python.org/3/library/urllib.parse.html#urllib.parse.urlsplit).
- Refuse a backslash. Browsers read it as `/` in web addresses and Python does not, so the two disagree about the host.
- Refuse a link back to the shortener's own host. Such links can redirect in a loop.

```bash
python test_shortener.py Step2Targets
```

**Expected behaviour:** restart the server. `python client.py inject` now gets 400.

### Step 3: redirect, expire, disable

Edit `follow`, `disable` and `Handler.reply`.

- Answer **302**, not 301. A browser may [store a 301](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.4.2) and never ask again, so you could not count the visit or disable the link.
- Send `Cache-Control: no-store` on every answer. It matters for [404](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.5) and [410](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.11) too: a cache may keep those even when the answer says nothing about caching.
- An unknown code is 404. An expired or disabled link is **410 Gone**.
- Disable by setting a column, not by deleting the row. A deleted row frees the code, and then old printed links lead somewhere new.

```bash
python test_shortener.py Step3Redirects
```

**Expected behaviour:** create a link, visit it (302), disable it with `python client.py disable CODE`, and visit again (410). Put your code in place of `CODE`.

### Step 4: a cache, also for what does not exist

Most requests are redirects, often for the same few links. Write `Cache` and `Service.find`.

- Keep a found row for `CACHE_TTL` (5 seconds).
- Remember "no such code" too, so that someone trying random codes does not reach the database every time. This is a **negative entry**. Keep it for only `MISSING_TTL` (1 second).
- When you create or disable a link, remove its entry.
- Count an entry's age from **before** the database read. If you count from after it, a row that changes during a slow read is kept longer than you promised.

One process can remove its own entry, but not the entry in another process. So say what you promise: **a disabled link may still redirect for up to 5 seconds** after the DELETE is answered. That also covers a lookup that was reading the old row at that moment.

```bash
python test_shortener.py Step4Cache
```

**Expected behaviour:** nothing visible changes with one process. Failure scenario 4 shows the delay with two.

### Step 5: count visits in batches

A redirect should not wait for a database write. Add visits up in memory by code and day (UTC), and write the totals every few seconds in one transaction. Write `Visits.add`, `Visits.flush` and `Store.save_batch`.

The difficult case: the write succeeds but the answer is lost. SQLite in a file rarely does that, but a database across a network does, and one of the tests acts it out. The process cannot know whether the counts were added.

- Give each batch an id. Store the id **in the same transaction** as the counts. A second attempt finds the id and adds nothing.
- If a flush fails, keep that batch unchanged, with the same id. New visits go into a new batch. If you mixed them into the old one, they would be thrown away with it when its id is found.
- Limit what can wait in memory. Here the limit is 10,000 pairs of code and day. Beyond it, visits are dropped and counted as dropped.
- `add` must not wait while a flush writes.

**What this design loses:** if the process is killed, the visits that are not yet stored are gone. That is normally up to about 5 seconds of visits, and more if the database has been refusing writes. This is a choice, made to keep redirects fast. Scenario 1 shows it.

```bash
python test_shortener.py Step5Counting
```

**Expected behaviour:** visit a link, ask for statistics at once (usually 0), and ask again after 6 seconds. The visits are there.

### Step 6: create once, even when asked twice

A caller sends a POST, and the connection drops before the answer arrives. It cannot know whether the link was made. So it sends the same request with the same `Idempotency-Key`.

In `create`:

- A new key: make the link, and store the key, the body and the code **in the same transaction**.
- A known key with the same body: return the first code.
- A known key with another body: raise `KeyReused`, which becomes **422**. The IETF draft for this header [suggests that status](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/). It is a draft, not yet a standard.

Looking for the key and then inserting is safe here only because both happen inside `store.writing()`. Two requests with one key cannot both be between the look and the insert. On a database with many writers at once, you would insert the key first and let its unique constraint decide.

```bash
python test_shortener.py Step6Idempotency
```

**Expected behaviour:**

```bash
python client.py create https://example.com/a --key order-1
python client.py create https://example.com/a --key order-1
python client.py create https://example.com/b --key order-1
```

The first two answers show the same code. The third is 422.

## Test cases

| Group | It checks |
|---|---|
| Step1Codes | Code shape, collisions, the limit on tries, 20 creates at once |
| Step2Targets | Schemes, hosts, control characters, length, loops, 400 from the API |
| Step3Redirects | 302, 404 and 410 with their headers, the exact expiry time, codes never reused |
| Step4Cache | Reads saved, negative entries, the 5 second promise, age, size limit |
| Step5Counting | Days, a lost answer, a failed write, a crash, a slow flush, the memory limit |
| Step6Idempotency | Same key, another body, a restart, two at once |

The tests use their own databases in temporary folders and their own free ports. Some call `Service`, `Cache` and `Visits` directly and replace `visits.send` or `store.find`, so keep those names.

## Failure scenarios to try

Use the finished shortener. Say what you expect first. When it starts, the server prints its **pid**, the number the system gives the process.

### 1. Kill the process

Start it with a slow flush, so that you have time:

```bash
python shortener.py --flush-every 20
```

In another terminal, create a link and visit it: `python client.py visit CODE --times 3`. Run `python client.py stats CODE` until it says 3, which takes up to 20 seconds. Now visit twice more, and at once kill the server from your second terminal, with the pid it printed:

```bash
kill -9 PID
```

That is for macOS, Linux and Git Bash. In Windows PowerShell it is `Stop-Process -Id PID -Force`. Start the server again and ask for the statistics. They say 3. The last two visits were only in memory. The link itself is still there, because its row was committed before you got the 201.

Now repeat it, but stop the server with Ctrl+C. All visits are kept, because a clean stop flushes first. A kill, a crash or a power cut gives no such chance.

### 2. The database refuses writes

Start the server normally. Create a link. Then lock the database for 30 seconds:

```bash
python client.py lock links.db 30
```

While it is locked, use a third terminal. Visits still get 302, and at once. A create waits about 5 seconds and gets 503. The statistics do not move, and the server prints `flush failed: database is locked`. After the lock is released, wait a few seconds: the statistics include every visit, each once.

### 3. An attack on the header

Run `python client.py inject` against the starter and against the solution. Then comment out the character check in your `check_target` and run it again. Does any other check stop the line break? Why not?

### 4. Two copies, one disabled link

Start two servers on the same database, in two terminals:

```bash
python shortener.py
python shortener.py --port 8411
```

Create a link. Visit it on the second server with `--port 8411`, then disable it on the first. Visit both within 5 seconds: the first answers 410, the second still 302. Wait 5 seconds and visit the second again. Type quickly, or raise `CACHE_TTL` to 30 first.

### 5. A retry after a kill

Create a link with `--key k1`. Kill the server, start it again and repeat the same command. You get the same code. Why would a list of keys in memory not be enough?

## Independent challenges

No steps and no solution. Write a test for each before you write the code.

1. **Custom aliases.** Let the caller ask for `/summer-sale`. A taken alias gets 409, never another code. Keep a list of reserved words such as `api` and `health`. Decide whether case matters.
2. **Unique visitors.** Count different visitors per day as well as visits. What do you store, and what does it cost in memory? Do not keep raw IP addresses.
3. **Two copies behind a balancer.** Run two shorteners on one database behind your balancer from the [load balancer lab](https://sanoy24.github.io/system-design-academy-site/lab/load-balancer/index.md). Both need `--base http://127.0.0.1:8080`, so that short URLs point at the balancer. Kill one while you send visits and creates. Which requests does the balancer retry, and what does the `Idempotency-Key` change about what it could safely retry?
4. **Owners.** Now anyone who knows a code can disable it and read its statistics. Add a secret, returned at creation, that both actions require.
5. **Clean up.** The `requests` and `batches` tables grow for ever. When is it safe to delete a row from each?

## What you learned

- A random code needs a rule for collisions, and the database is the place to enforce it.
- A redirect target is input from a stranger. Check the characters before you parse them.
- The status code and `Cache-Control` decide whether you will ever hear from that browser again.
- A cache makes a promise about lateness. State the number, and measure an entry's age so that the number is true.
- Counting in memory is fast and loses data in a crash. A batch id stored with the counts makes a repeated flush harmless.
- An idempotency key is only as good as the transaction that stores it with the work.

This shortener is a teaching tool. It uses Python's `http.server`, which [is not recommended for production](https://docs.python.org/3/library/http.server.html). It has no TLS, no accounts, no rate limit and no check for dangerous sites. Its own-host check compares names only: another name or another way of writing the same address gets past it.
