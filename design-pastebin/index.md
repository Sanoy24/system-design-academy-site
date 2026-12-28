# Design: Pastebin

> A complete Pastebin design: database rows or object storage, pastes that expire on time, links that cannot be guessed, and showing untrusted text.

Source: https://sanoy24.github.io/system-design-academy-site/design-pastebin/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Refuse at once, destroy later. When its time is over, a paste must be unreadable immediately, even if its bytes go a little later.

A build fails at noon. A developer copies the log, all ten megabytes of it, pastes it into a web page, and sends a colleague the link. "Gone in ten minutes", she thinks, because that is what she chose, and because somewhere in the log is the password of a test database.

At 12:10 nobody can open the link any more. But is the log gone? It was in a database, in its standby, perhaps in a storage service, in a content network with hundreds of locations, in the browser of the colleague and in last night's backup. And one server crashed at 12:01 while it was saving another paste, and left half of it somewhere.

[The URL shortener](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md) had a code and a small row. A pastebin has the same code. What changes is that the thing behind it is large, was written by a stranger, and has to disappear on time.

## What you will learn

By the end of this chapter you should be able to:

- Decide which texts belong in a database row and which in object storage, with measured sizes, prices and restore times.
- Save something in two systems that share no transaction, and show what is left after a crash between any two writes.
- Make a paste end on time: refuse it at once, destroy it later, and give no copy a longer life than the original.
- Work out how long a code must be when the link is the only lock.
- Show a stranger's text to other people without running it, and take it down when you must.
- Follow each request through the finished system, stop any part, and say what still works.
- Say what the design costs, how it is run and restored, and what would make you change it.

You need [the URL shortener](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md) and [object storage](https://sanoy24.github.io/system-design-academy-site/object-storage/index.md). What they explained in full is said here in one sentence, with a link.

## Start with a left-luggage office

A station has a counter for luggage. Small things, a scarf or an umbrella, go on the shelf behind the counter. A wardrobe does not. It goes to a warehouse across the road, and the counter keeps a card: "row 14, place 3".

That split is the first idea of this chapter, and it brings its own problem. The clerk writes the card and a porter carries the wardrobe. If one of them stops halfway, there is a card without a wardrobe, or a wardrobe that no card mentions. The first disappoints a customer. The second fills the warehouse, and nobody ever notices.

The office also has a rule on the wall: "after ten days we no longer hand it out". It takes effect at the counter, on the minute. The van that clears the warehouse comes some time later. **Refusing and destroying are two different jobs.**

The comparison breaks in one place. A wardrobe exists once. A text is copied each time somebody reads it, so its end has to reach the copies too.

## Your turn first

Take 30 to 45 minutes with the problem below before you read on. The third question in it is harder than it looks.

*Try this design yourself first: https://sanoy24.github.io/system-design-academy-site/design/#pastebin*

## Understand the problem

The request is: "People paste a text, a log or a piece of code, and get a link to share it. The author says when it disappears." The brief gives the numbers: 10 million new pastes a month, 10 KB on average and up to 10 MB, 20 views for each, most on the first day. A paste lives ten minutes, a day, a month or for ever.

| Question | Answer we assume | What it changes |
|---|---|---|
| Can a text be changed later? | No. Paste again | Every copy of a text stays correct until its end |
| Who may paste? | Signed-in users, also from a script | Limits, a list of my pastes, and whom to block |
| Who may read? | Anyone with the link. The author can choose "private" | The length of the code, and what caches may keep |
| "Disappears": for readers, or from the disks? | At once for readers. From our disks soon, from backups within 14 days | Two jobs in place of one, and a sentence in the privacy policy |
| Is there a public list, or a search? | No | Leaves out a search index, and a feast for robots |

The fourth question is the important one. If you do not ask it, you will promise the harder meaning and build the easier one.

**Functional requirements:** save a text, show it as a page and as plain text, end it at the chosen time, let the author list and delete pastes, let us remove one.

**Non-functional requirements:**

- **Reading works 99.9% of the time, saving 99.5%.** That is lower than the shortener, on purpose. No poster depends on a paste. It allows 43 minutes a month without reading, and we will use that number.
- **A paste is shown within 200 ms in our servers at the 99th percentile.**
- **A paste we confirmed survives the loss of any one machine.**
- **After its end a paste is never shown.** Not a few seconds later either: the author chose the time.
- **A deleted or removed paste stops within a minute.**

The last two differ. An end is known in advance, so every copy can carry it. A deletion is a surprise, so copies that are already out need a moment.

## Estimate the size

An average of 10 KB with a limit of 10 MB says that the sizes are very uneven. An average alone would mislead you, so assume a mix. Save this as `capacity.py`:

```python
MONTH = 30 * 86_400                # seconds
NEW = 10_000_000                   # pastes a month
VIEWS = 20                         # for each paste
PEAK = 3                           # assumed: peak over average

# Assumed mix: share of pastes, size of the text in bytes
SIZES = [(0.70, 1_000), (0.24, 6_000),
         (0.05, 60_000), (0.01, 486_000)]
# Assumed: share of pastes, days they live (None: for ever)
LIVES = [(0.10, 1 / 144), (0.30, 1), (0.40, 30), (0.20, None)]

mean = sum(share * size for share, size in SIZES)
print(f"average text: {mean:,.0f} bytes")
for name, count in ("creates", NEW), ("views", NEW * VIEWS):
    rate = count / MONTH
    print(f"{name:8}{rate:6.0f}/s average {rate * PEAK:6.0f}/s peak "
          f"{rate * PEAK * mean / 1e6:6.2f} MB/s at the peak")

print("\n   size   of pastes   of bytes")
for share, size in SIZES:
    print(f"{size:7,}{share:11.0%}{share * size / mean:11.0%}")

short = sum(NEW / 30 * share * days for share, days in LIVES if days)
ever = NEW * LIVES[-1][0] * 60
live = short + ever
print(f"\nalive after five years: {live / 1e6:.0f} million, "
      f"{ever / 1e6:.0f} million of them for ever")
print(f"their texts: {live * mean / 1e12:.2f} TB")
print(f"if nothing ever ended: {NEW * 60 * mean / 1e12:.1f} TB")
gone = NEW / 30 * (1 - LIVES[-1][0])
print(f"to destroy: {gone:,.0f} a day, {gone / 86400:.1f} a second")
```

```text
average text: 10,000 bytes
creates      4/s average     12/s peak   0.12 MB/s at the peak
views       77/s average    231/s peak   2.31 MB/s at the peak

   size   of pastes   of bytes
  1,000        70%         7%
  6,000        24%        14%
 60,000         5%        30%
486,000         1%        49%

alive after five years: 124 million, 120 million of them for ever
their texts: 1.24 TB
if nothing ever ended: 6.0 TB
to destroy: 266,667 a day, 3.1 a second
```

The mix and the lifetimes are assumptions. In a running system you would count them, and you should, because the next decision rests on them. Read the result as a designer:

- **The traffic is small.** 12 saves and 231 views a second at the peak. One server and one database could do it. Nothing here asks for shards, queues or a cache for speed.
- **The bytes are uneven.** 6% of the pastes hold 79% of the bytes. A rule that treats all pastes alike will be wrong for one of the two groups.
- **Ending is a feature with a value.** If nothing ever ended, we would keep 6 TB of text after five years. With the lifetimes it is 1.24 TB, nearly all of it pastes that live for ever.
- **Destroying is regular work.** 267,000 pastes a day, as steady as saving.

Text also shrinks well. Save this as `squeeze.py`. It cuts pieces out of the source code of Python's own library, which is on your machine already, and compresses each with **gzip**:

```python
import gzip
import random
import sysconfig
from pathlib import Path

folder = Path(sysconfig.get_paths()["stdlib"])
text = b"".join(p.read_bytes() for p in sorted(folder.glob("*.py")))
rng = random.Random(1)

print("   text    stored   ratio")
for size, count in (1_000, 400), (6_000, 400), (60_000, 100), \
                   (486_000, 20):
    starts = [rng.randrange(len(text) - size) for _ in range(count)]
    packed = [len(gzip.compress(text[s:s + size])) for s in starts]
    mean = sum(packed) / count
    print(f"{size:7,}{mean:10,.0f}{size / mean:8.1f}")
```

One run. Your numbers vary a little with the version of Python:

```text
   text    stored   ratio
  1,000       426     2.3
  6,000     1,857     3.2
 60,000    15,292     3.9
486,000   116,649     4.2
```

A small text shrinks to under a half and a large one to about a quarter. So compress every text **in the app server, once**, and store the result. Browsers open gzip themselves, so it can be sent as it is, with `Content-Encoding: gzip`. For a client that does not ask for gzip, such as plain `curl`, the server unpacks it. From here on, sizes "on disk" mean after gzip.

## Define the API

**Save a paste.** The body is the text itself, not JSON. Ten megabytes inside a JSON string would have to be escaped by the client and parsed as one piece by us. This way a script needs one line:

```bash
curl --data-binary @build.log \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: text/plain; charset=utf-8" \
  -H "Idempotency-Key: 5f0c9d1e" \
  "https://paste.example/api/pastes?expires=10m&title=build.log"
```

```http
HTTP/1.1 201 Created
Location: https://paste.example/api/pastes/aZ3kP9xQm81TbR7y
Content-Type: application/json

{"code": "aZ3kP9xQm81TbR7y",
 "url": "https://paste.example/aZ3kP9xQm81TbR7y",
 "raw_url": "https://paste-raw.example/aZ3kP9xQm81TbR7y",
 "size": 48210,
 "expires_at": "2026-12-27T12:10:00Z"}
```

`expires` is `10m`, `1d`, `30d` or `never`. `private=1` makes a paste that only its author can read, at `/p/CODE`. The answer says the end as a time, not as "in ten minutes", so that nobody has to guess when the ten minutes began. They begin when the paste is ready.

**Read it.** As a page, for people, and as plain text, for programs and for "save as". The two have different domains, for a reason that [the security section](https://sanoy24.github.io/system-design-academy-site/design-pastebin/index.md#show-a-stranger-s-text-safely) gives:

```http
GET /aZ3kP9xQm81TbR7y HTTP/1.1
Host: paste-raw.example
```

```http
HTTP/1.1 200 OK
Content-Type: text/plain; charset=utf-8
Content-Encoding: gzip
Vary: Accept-Encoding
Cache-Control: public, max-age=30, must-revalidate
X-Content-Type-Options: nosniff
Content-Security-Policy: default-src 'none'; sandbox
Referrer-Policy: no-referrer
X-Robots-Tag: noindex
```

`Vary` tells caches to keep the packed and the unpacked answer apart. The other lines earn their place below. The page shows at most the first 256 KB of a text and a link to the rest.

**List and delete.**

```http
GET /api/pastes?limit=20&after=... HTTP/1.1
DELETE /api/pastes/aZ3kP9xQm81TbR7y HTTP/1.1
```

The list gives titles, sizes and ends, never texts. Deleting answers `204 No Content`.

| Status | When | What the caller should do |
|---|---|---|
| 400 | Not valid UTF-8, or an unknown `expires` | Fix it. A retry will not help |
| 401 | Not signed in | Sign in |
| 408, 413 | The upload took over 2 minutes, or the text is over 10 MB | Use a better line, or a shorter text |
| 422 | A used `Idempotency-Key` with a different text or options | Fix the program that sent it |
| 429 | Too many pastes or bytes today, or a raw text that is fetched too often | Wait as long as `Retry-After` says |
| 502, 503 | It may or may not be saved | Try again with the **same** key |
| 404 on reading or deleting | Unknown, ended, deleted, or private and not yours | Nothing. We do not say which |
| 410 on reading | We removed it | Nothing. The page says that we did |

An **idempotency key** is a name that the client makes up for one piece of work and sends with every try, so that [a repeat gets the first paste](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md) and not a second one.

**Why one 404 for four cases?** The shortener answered 410 for an ended link, because somebody was standing in front of a poster. Here, saying that a paste existed and was deleted would be a small leak about its author. RFC 9110 allows it: a 404 means that the server has nothing [or is not willing to disclose that one exists](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.5). There is a practical gain as well. We never need to remember that a paste once existed, so its row can really go.

## Decide where the text lives

Two kinds of storage could hold the texts.

- **The database, in the row.** One system, one transaction, one backup. PostgreSQL stores a value of up to [1 GB](https://www.postgresql.org/docs/18/storage-toast.html) in a column, so 10 MB is allowed.
- **Object storage**, a service that keeps whole files under a key, such as Amazon S3, with a row in the database that says where the text is. Cheap for each gigabyte, but [a second system](https://sanoy24.github.io/system-design-academy-site/object-storage/index.md#orphans-and-garbage-collection) with no shared transaction.

### What a row really costs

PostgreSQL works in pages of 8 KB, so a large value cannot sit in one. When a row becomes wider than [about 2 KB](https://www.postgresql.org/docs/18/storage-toast.html), its **TOAST** mechanism first tries to compress the large values, and then moves them out of the row, in pieces, to a second table that belongs to the first. You see one table. A query that does not ask for the text never touches the pieces.

How much does each way take on disk, and what does a lookup cost? This needs the database. These commands start the three servers that this chapter uses, and wait until each one answers. On PowerShell, write each `docker run` on one line without the `\`:

```bash
docker run -d --name paste-pg -e POSTGRES_PASSWORD=paste \
  -p 127.0.0.1:47110:5432 postgres:18
docker run -d --name paste-redis \
  -p 127.0.0.1:47111:6379 redis:8
docker run -d --name paste-s3 \
  -p 127.0.0.1:47112:8333 chrislusf/seaweedfs:4.22 server -s3
```

```bash
until docker exec paste-pg pg_isready -h 127.0.0.1; do sleep 1; done
until docker exec paste-redis redis-cli ping; do sleep 1; done
until curl -s -o /dev/null http://127.0.0.1:47112/; do sleep 1; done
```

`paste-s3` is SeaweedFS, which speaks the same language as S3. It has no password here, so it listens only on your own machine. Remove all three at the end with `docker rm -f paste-pg paste-redis paste-s3`.

Save this as `rows.py`. It stores the same texts in three ways, and then lets 8 clients look them up at random for four seconds:

```python
import gzip
import random
import subprocess
import sysconfig
from pathlib import Path

PSQL = ["docker", "exec", "-i", "paste-pg", "psql", "-U", "postgres",
        "-qAt", "-v", "ON_ERROR_STOP=1"]
CLASSES = [(1_000, 4000), (6_000, 4000), (60_000, 400), (486_000, 60)]
folder = Path(sysconfig.get_paths()["stdlib"])
text = b"".join(p.read_bytes() for p in sorted(folder.glob("*.py")))
text = text.decode("utf-8", "ignore").encode("ascii", "ignore")
rng = random.Random(1)


def psql(sql):
    done = subprocess.run(PSQL, input=sql.encode(), check=True,
                          capture_output=True)
    return done.stdout.decode()


def load(table, column, rows):
    lines = "".join(f"{n}\t{value}\n" for n, value in enumerate(rows))
    psql(f"DROP TABLE IF EXISTS {table};"
         f"CREATE TABLE {table} (id int PRIMARY KEY, {column});\n"
         f"COPY {table} FROM stdin;\n{lines}\\.\n"
         f"VACUUM (FREEZE, ANALYZE) {table};")
    size = psql(f"SELECT pg_total_relation_size('{table}'),"
                f" pg_relation_size('{table}');")
    return [int(n) / len(rows) for n in size.split("|")]


def lookups(table, count):
    script = (f"\\set i random(0, {count - 1})\n"
              f"SELECT body FROM {table} WHERE id = :i;\n")
    out = subprocess.run(
        ["docker", "exec", "-i", "paste-pg", "sh", "-c",
         "cat > /tmp/one.sql; pgbench -U postgres -n -f /tmp/one.sql"
         " -c 8 -j 4 -T 4 postgres"],
        input=script.encode(), check=True, capture_output=True)
    return next(float(line.split()[2]) for line
                in out.stdout.decode().splitlines() if "tps" in line)


print("          bytes on disk for each paste      lookups/s")
print("   text      text  text, lz4      gzip         gzip")
for size, count in CLASSES:
    starts = [rng.randrange(len(text) - size) for _ in range(count)]
    texts = [text[s:s + size] for s in starts]
    plain = [t.decode().replace("\\", "\\\\").replace("\t", "\\t")
             .replace("\r", "\\r").replace("\n", "\\n")
             for t in texts]
    packed = ["\\\\x" + gzip.compress(t).hex() for t in texts]
    a, _ = load("t_plain", "body text", plain)
    b, _ = load("t_lz4", "body text COMPRESSION lz4", plain)
    c, _ = load("t_gzip", "body bytea STORAGE EXTERNAL", packed)
    print(f"{size:7,}{a:10,.0f}{b:11,.0f}{c:10,.0f}"
          f"{lookups('t_gzip', count):13,.0f}")
```

One run on a laptop with 14 logical processors. The sizes hardly change between runs, the speeds vary with the machine:

```text
          bytes on disk for each paste      lookups/s
   text      text  text, lz4      gzip         gzip
  1,000     1,233      1,233       516       37,569
  6,000     2,769      3,326     2,365       36,635
 60,000    22,692     26,870    16,630       20,849
486,000   177,084    202,342   125,338        7,906
```

- **Compress before you store.** For the smallest texts, the text columns take more than twice the space. The database never tried: compression starts only when a row is over 2 KB. For the large ones, gzip takes about 30% less than PostgreSQL's own two methods, `pglz` (the [default](https://www.postgresql.org/docs/18/runtime-config-client.html)) and `lz4`, which are made to be fast.
- **`STORAGE EXTERNAL`** tells PostgreSQL to move large values out without trying to compress them. They are compressed already.
- **A large lookup is a different kind of work.** 37,569 small texts a second, and 7,906 large ones. We need 231. So the database is fast enough for **all** of them.

Many designs send the texts to object storage "because databases are slow with large values". At this size, speed is not a reason. So look for a better one.

### The threshold

Suppose texts up to some size stay in the row, and larger ones go to object storage. What does each limit give? Save this as `threshold.py`. The 380 bytes for a row without its text, with all its indexes, were measured with [the table below](https://sanoy24.github.io/system-design-academy-site/design-pastebin/index.md#store-the-data) and a million rows. The prices are those of the [cost section](https://sanoy24.github.io/system-design-academy-site/design-pastebin/index.md#what-it-costs).

```python
NEW, MONTHS, VIEWS = 10_000_000, 60, 20
EVER = 0.20                         # share that lives for ever
# share of pastes, bytes of the text after gzip (from squeeze.py)
SIZES = [(0.70, 430), (0.24, 1_860), (0.05, 15_200),
         (0.01, 119_000)]
ROW = 380                           # bytes on disk without the text
KEPT = NEW * MONTHS * EVER + 4_100_000

print("kept in    needs two   database  objects  restore    texts")
print("the row up to  systems     GB       GB    minutes  $/month")
for name, limit in (("nothing", 0), ("8 KB", 8_000),
                    ("64 KB", 64_000), ("everything", 10**9)):
    small = sum(p * s for p, s in SIZES if s <= limit)
    large = sum(p * s for p, s in SIZES if s > limit)
    apart = sum(p for p, s in SIZES if s > limit)
    db = KEPT * (ROW + small) / 1e9
    store = KEPT * large / 1e9
    dollars = (KEPT * small / 1e9 * 0.23 + store * 0.023
               + NEW * apart * (0.005 / 1000 + VIEWS * 0.0004 / 1000))
    print(f"{name:12}{apart:8.0%}{db:12,.0f}{store:9,.0f}"
          f"{db * 1000 / 200 / 60:9.0f}{dollars:10,.0f}")
```

```text
kept in    needs two   database  objects  restore    texts
the row up to  systems     GB       GB    minutes  $/month
nothing         100%          47      335        4       138
8 KB              6%         140      242       12        35
64 KB             1%         234      148       20        48
everything        0%         382        0       32        77
```

Read the columns from left to right:

- **Needs two systems.** With everything in objects, each save writes to both. With a limit of 8 KB, 94 of 100 pastes are saved by **one insert in one transaction**, and nothing can go wrong between two systems, because there is only one.
- **Restore.** Bringing back a backup at 200 MB/s takes 32 minutes if the database holds everything. Our target allows 43 minutes of failure in a month, so one restore would use most of it. With the limit it takes 12.
- **Dollars.** Storing everything as objects is the **most expensive** of the four, although a gigabyte costs a tenth as much there. The provider also takes money for each request, whatever its size: $0.005 for a thousand writes and $0.0004 for a thousand reads. For a text of 430 bytes, that is far more than its place on disk.

**Our choice: up to 8 KB after compression in the row, larger ones in object storage.** 64 KB would be reasonable too: fewer pastes need two systems, and the restore takes 20 minutes. Both extremes are worse. The exact number matters less than knowing what it trades: **the smaller the limit, the smaller the database, and the more pastes meet the difficult path.**

Others have measured the same question. Microsoft's researchers found in 2006 that [objects smaller than 256K are best stored in a database while objects larger than 1M are best stored in the filesystem](https://www.microsoft.com/en-us/research/publication/to-blob-or-not-to-blob-large-object-storage-in-a-database-or-a-filesystem/). The authors of SQLite draw the line at [about 100 KB](https://www.sqlite.org/intern-v-extern-blob.html) for reading. Those limits are about speed on one machine. Ours is lower because of the backup.

Two details:

- **Never `SELECT *`.** A list of 20 pastes would carry 20 texts through the network to show their titles.
- **Where the limit is applied.** After compression, in the app server. A log of 40 KB that shrinks to 6 KB stays in the row.

## Save in two systems

For a large paste two writes are needed, and any program can die between them. No transaction covers both. So the question is not how to avoid the gap, but **what is left when we fall into it**.

**The object first, then the row.** Die in between, and there is an object that no row mentions: an **orphan**. Readers notice nothing. But who removes it? Only the object store knows that it exists, so somebody must list everything and compare it with the database.

**The row first, then the object.** Die in between, and the row promises a text that is not there. A reader with the link gets an error. That is worse.

**A pending row, then the object, then "ready".** This is the one to use:

1. Insert a row with `ready = false`. It names the key where the text **will** be, and says "you may destroy me in an hour".
2. Store the object at that key.
3. Set `ready = true` and the real end, but only if the hour is not over.

The row works as a note to ourselves: "I am about to put something there". A server that dies after step 1 or 2 leaves a note, so the garbage has an address. Readers see only rows that are ready, so to them a half-saved paste does not exist.

One column does two jobs here, and that is worth copying. `expires_at` does not mean "the author's end". It means **"after this moment, this may be destroyed"**. For a pending row that is in an hour, for a finished paste it is the author's choice, and for a deleted one it is now. So one simple job cleans up abandoned uploads, ended pastes and deleted pastes, and there is no special case to forget.

### The race with the cleaner

The job, called the **cleaner**, looks for rows past their time, deletes the object, and then the row. Could it destroy an upload that is only slow?

It could, if a pending row had, say, ten seconds. So the row gets a **grace period**: a time far longer than any honest upload. Step 2 takes seconds, because the app server received the whole text **before** step 1. A slow phone costs us waiting, but no pending row. An hour is then hundreds of times what we need.

"Far longer" is still not "never". A server can freeze, for example when its virtual machine is moved, and wake up after the hour. So two conditions guard the end:

- Step 3 says `AND expires_at > now()`. If the hour is over, no row changes. The server answers 503, and the client tries again.
- The cleaner takes only rows that ended **more than a minute ago**. A step 3 that began in the last second has then finished or given up, because statements get a limit of 10 seconds.

Both use one clock, the database's. A row can never be claimed by both sides.

One case remains. The frozen server wakes up between steps 1 and 2 and stores the object **after** the cleaner has gone. That is an orphan. It is so rare that a monthly check can catch it: list the objects older than two days, and delete those without a row. For most of them there is a cheaper net, which comes next.

All of this is a program in [Build it](https://sanoy24.github.io/system-design-academy-site/design-pastebin/index.md#build-it).

## End it on time

A paste ends at 12:10. The brief asks which copies can still be read at 12:11. Take the question apart.

### Refuse at once

Every read asks the database, and the query contains the rule:

```sql
WHERE code = $1 AND ready
  AND (expires_at IS NULL OR expires_at > now())
```

At 12:10:00 exactly, `expires_at > now()` is false and the paste is gone for readers, although not a byte has moved. The worker can be hours late and no reader will know. **The rule belongs in the query, not in the cleaner.** If the end depended on a job, a job that stops would publish every "ten minutes" paste for ever.

A download that began at 12:09:59 may finish.

### Destroy later

Object stores can delete by themselves. A **lifecycle rule** deletes the objects under a prefix when they are so many days old. Could it do the whole job? Look at the unit. S3 adds the number of days to the time of creation and then [rounds up to the next day at midnight UTC](https://docs.aws.amazon.com/AmazonS3/latest/userguide/intro-lifecycle-rules.html). The smallest rule, one day, keeps a paste that should live ten minutes for between 24 and 48 hours. Even then S3 removes objects [asynchronously](https://docs.aws.amazon.com/AmazonS3/latest/userguide/lifecycle-expire-general-considerations.html), and says that there may be a delay.

So our worker deletes, every minute. But the rule makes an excellent net under it. Give each object a key that says how long it may live:

| Prefix | Pastes | Lifecycle rule |
|---|---|---|
| `day/` | `10m` and `1d` | Delete after 2 days |
| `month/` | `30d` | Delete after 32 days |
| `keep/` | `never` | None. The monthly check covers it |

An orphan under the first two prefixes disappears without any work of ours. The rule must be longer than the paste can live, and that includes the hour of the pending row. Here a one-day paste may live for a day and an hour, and the rule waits for two.

### Copies outside

The page also sits in a **CDN**, a network of servers near the readers, and in browsers. Neither asks us before it shows a copy that is still fresh. How long is that? We say so, with [`Cache-Control: max-age`](https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/index.md), a number of seconds.

Two mistakes are easy to make here. One is a fixed lifetime that runs past the end. The other is that lifetimes add up: a CDN keeps an answer for 30 seconds, and hands it to a browser in the last second, which keeps it for another 30.

HTTP has an answer to the second. A cache sends an **`Age`** header, the seconds since our server made or confirmed the answer, and the next cache [counts from there](https://www.rfc-editor.org/rfc/rfc9111.html#section-4.2.3). So one `max-age` covers the whole chain, if every cache keeps to it. Save this as `copies.py`. It opens a ten-minute paste 40 times a second for two hours, through 60 CDN locations and 2,000 browsers:

```python
import random

START = 12 * 3600                       # the paste is made at 12:00
END = START + 600                       # and lives ten minutes


def clock(t):
    return f"{t // 3600}:{t // 60 % 60:02}:{t % 60:02}"


def last_read(lifetime, one_count, gone_at):
    """Opens the paste for two hours; returns the last success."""
    rng = random.Random(1)
    cdn, browser, last = {}, {}, None   # copies: fresh until
    for now in range(START, START + 7200):
        for _ in range(40):
            who, place = rng.randrange(2000), rng.randrange(60)
            if browser.get(who, 0) <= now:
                if cdn.get(place, 0) <= now:
                    if now >= gone_at:
                        continue        # our server says 404
                    cdn[place] = now + lifetime(now)
                browser[who] = (cdn[place] if one_count
                                else now + lifetime(now))
            last = now
    return clock(last)


RULES = [
    ("an hour in each cache", lambda now: 3600, False),
    ("30 s in each cache", lambda now: 30, False),
    ("30 s in all, by Age", lambda now: 30, True),
    ("and never past the end", lambda now: min(30, END - now), True),
]
print("last successful read   ends 12:10:00   deleted 12:05:00")
for name, lifetime, one_count in RULES:
    print(f"{name:23}{last_read(lifetime, one_count, END):16}"
          f"{last_read(lifetime, one_count, START + 300)}")
```

```text
last successful read   ends 12:10:00   deleted 12:05:00
an hour in each cache  13:06:16        13:06:16
30 s in each cache     12:10:51        12:05:50
30 s in all, by Age    12:10:28        12:05:21
and never past the end 12:09:59        12:05:21
```

With an hour in each cache, a ten-minute paste could still be opened 56 minutes after its end. With 30 seconds in each, nearly a minute, because two lifetimes were added. With one count it is 28 seconds. Only the last rule keeps the promise: **the lifetime is the smaller of 30 seconds and the time left**. The database works out the time left in the same query, and it is rounded down.

The right column is the other promise. A deletion cannot be known in advance, so copies live on for up to 30 seconds. That is within our minute.

Three settings can quietly undo this:

- **A minimum lifetime in the CDN.** In CloudFront, if `max-age` is smaller than the configured minimum, it [caches the object for the value of the CloudFront minimum TTL](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Expiration.html). Set the minimum to 0.
- **Stale copies in an emergency.** With `stale-if-error`, a CDN goes on [serving stale content](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Expiration.html) when our servers fail. That is good for a news page and wrong for a paste. `must-revalidate` forbids it: a stale answer [must not be reused](https://www.rfc-editor.org/rfc/rfc9111.html#section-5.2.2.2) until we have confirmed it.
- **Remembered errors.** Say how long an error may be kept, or the CDN decides for itself. We send 404 and 410 with `max-age=5`: enough to protect us from a crowd, and harmless, because nobody can know a code before its paste is ready. A 502 or 503 gets `no-store`.

### What is still there at 12:11

| Copy | Readable through us? | Gone from the disk |
|---|---|---|
| Row and object | No, from 12:10:00 | Within a few minutes |
| CDN and browser cache | No, fresh until 12:10:00 at most | When they need the space |
| Standby | No | With the row |
| Backups | No, only our operators can | After 14 days |
| An open tab, a screenshot, a saved file | Not ours to control | Never |

So the honest sentence for the page is: "Nobody can open this after 12:10. We delete it from our servers within minutes and from our backups within 14 days. We cannot take back what a reader has already copied."

## Make the code

The code comes from a secure random source, and [the primary key decides who owns it](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#let-the-database-decide-who-owns-a-code). What is new is that the link is the only lock. The shortener said honestly that its links are public. People will paste logs with passwords here, whatever we say.

Save this as `guess.py`. It assumes somebody who can try a million codes a second, from many machines:

```python
ALIVE = 124_000_000                 # pastes after five years
YEAR = 365 * 86400

print("length  bits   one guess in   first hit at 1M guesses/s")
for length in 7, 8, 10, 12, 16, 22:
    space = 62 ** length
    guesses = space / ALIVE
    seconds = guesses / 1e6
    if seconds < 60:
        wait = f"{seconds:.2g} seconds"
    elif seconds < 2 * YEAR:
        wait = f"{seconds / 86400:.2g} days"
    else:
        wait = f"{seconds / YEAR:.2g} years"
    print(f"{length:6}{space.bit_length() - 1:6}{guesses:15.2g}"
          f"   {wait}")
```

```text
length  bits   one guess in   first hit at 1M guesses/s
     7    41        2.8e+04   0.028 seconds
     8    47        1.8e+06   1.8 seconds
    10    59        6.8e+09   0.078 days
    12    71        2.6e+13   3e+02 days
    16    95        3.8e+20   1.2e+07 years
    22   130        2.2e+31   6.9e+17 years
```

With the shortener's 7 characters, such a person opens 35 strangers' pastes in each second. With 10 it takes under two hours for the first. **We take 16**, which is 95 bits. Nobody types these codes, so length costs nothing but looks.

It pays twice. Chance will not draw a code again after its paste is gone: with 600 million codes given out, a draw hits a used one once in about 10²⁰ times. So an ended paste leaves **no trace that must be kept**, where [the shortener had to keep every code](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#the-links-database) for ever.

A long code protects against guessing, and against nothing else. A link leaks in other ways:

- **Search engines** find links that somebody posted. `X-Robots-Tag: noindex` keeps a paste out of the results. Do **not** also block the pages in `robots.txt`: then [the crawler will never see the noindex rule](https://developers.google.com/search/docs/crawling-indexing/block-indexing), and the address can still be listed.
- **The `Referer` header.** A reader clicks a link inside the paste, and the browser may tell that site where they came from. `Referrer-Policy: no-referrer` [leaves it out](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Referrer-Policy).
- **Our own logs.** A log line with a code is a key to the paste. Write a hash of the code in place of the code, and do the same with the CDN's logs, or delete them early.
- **Chat programs and history.** They keep the link, and often open it to show a preview.

So there are two promises, and the page must name the one that applies. **Unlisted** means: whoever has the link can read it. **Private** means: we check who is asking, on every request, and answer 404 to everybody else. Private pastes have a path of their own, `/p/CODE`, where the CDN keeps nothing and every answer says `Cache-Control: private, no-store`. On a shared path, the 404 for a stranger could be kept and then shown to the author.

## Grow the design, one problem at a time

New parts are outlined in amber.

### Stage 1: one server and one database

```mermaid
flowchart LR
  B[Browser] --> A[App server]
  A --> D[("Database<br/>rows with texts")]
```

1. The app server receives the text, checks and compresses it, and inserts one row.
2. A view is one lookup.

This is a complete pastebin. Pastes that live for ever add 2 million rows a month, about 6 GB. For a company's own pastebin, add a nightly `DELETE` and stop here.

**What breaks first?** Not the load: 243 requests a second at the peak. It is the machine. If its disk dies, so do the pastes since the last backup, and we promised to survive that.

### Stage 2: more than one of each

```mermaid
flowchart TB
  B[Browser] --> L[Load balancer]:::new
  L --> A[App servers<br/>3, in 3 zones]:::new
  A --> D[(Database)]
  D -->|"waits for it"| S[(Standby)]:::new
```

Suppose that one app server can answer 400 requests a second within our 200 ms. One would do, and we run three, one in each **zone**, which is a data centre that fails separately. They keep nothing, so any of them can answer anything, and two carry the peak easily.

The database gets a **standby** in another zone, and confirms a change only when the standby has it as well. If the database dies, the standby takes over. In Amazon's version of this, failover times are [typically 60–120 seconds](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Concepts.MultiAZ.Failover.html). For that long nothing can be read. We may use 43 minutes a month, so that is acceptable.

The shortener had two replicas that answered reads. Here they would bring back [the problem of a copy that is a little behind](https://sanoy24.github.io/system-design-academy-site/replication/index.md), for a load that one machine does not feel. Every read goes to the one database, so a new paste works at once and a deleted one is refused at once. **A lower target bought a simpler system.**

**What breaks next?** Time. After five years the database would hold 382 GB, even if ended pastes are removed, and a restore takes 32 of our 43 minutes.

### Stage 3: large texts move out

```mermaid
flowchart TB
  A[App servers] -->|"rows, texts up to 8 KB"| D[(Database<br/>and standby)]
  A -->|"larger texts"| O[(Object store)]:::new
```

The database shrinks to 140 GB, a restore to 12 minutes. The price is the pending row and all that comes with it, for 6 pastes in 100.

**What breaks next?** Those figures assume that ended pastes are removed, and nobody does it yet. Of the 10 million pastes a month, 8 million end. If they stay, five years give 600 million rows and 674 GB in the database, and the restore takes 56 minutes. That is over the target, for pastes that nobody may read.

### Stage 4: a worker that destroys

```mermaid
flowchart TB
  W[Worker]:::new -->|"1: what has ended?"| D[(Database)]
  W -->|"2: delete the objects"| O[(Object store)]
  W -->|"3: delete the rows"| D
```

The order differs from the usual advice, which is to remove the record first and the object after it. There the record makes the object visible, and a broken link is the thing to avoid. Here readers are refused already, so nobody can see a row without its object. And the row is the only thing that knows where the object is, so it goes last. If the worker dies between 2 and 3, it deletes the same objects again. S3 reports [an object that isn't found as deleted](https://docs.aws.amazon.com/AmazonS3/latest/API/API_DeleteObjects.html), so that does no harm.

**What breaks next?** One popular paste. A forum with a million readers links to a log. The [worked example](https://sanoy24.github.io/system-design-academy-site/design-pastebin/index.md#worked-example-a-log-on-a-forum) has the numbers: 58 Gbit/s if they all fetch the whole text. That is too much for three app servers.

### Stage 5: a CDN in front, and a second domain

```mermaid
flowchart TB
  B[Browser] --> C["CDN<br/>paste.example and<br/>paste-raw.example"]:::new
  C --> L[Load balancer]
  L --> A[App servers]
  A --> D[("Database,<br/>object store")]
```

The CDN keeps each answer for up to 30 seconds. For an ordinary paste with 20 views that hardly ever helps, because the next reader comes minutes later. For the popular one it takes nearly all of the load. It also stands in front of attacks.

The second domain serves plain texts, so that nothing a stranger writes can run with the rights of our own site.

### Why there is no Redis

You may miss a box. Most drawings of this system have a cache between the app servers and the database. Ask what it would do.

**Speed?** 231 lookups a second, where `rows.py` reached tens of thousands. **Popular pastes?** The CDN holds them, nearer to the reader. So no number asks for it, and it would add a fourth place in which a paste can outlive its end.

There is a special reason to be careful when the values are large. Redis does its work [mostly in a single thread](https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/latency/), so while it copies 10 MB for one client, the others wait. This script, `big.sh`, measures a small lookup of 3,000 bytes, first alone and then while four other clients fetch a value of 10 MB:

```bash
redis-cli FLUSHALL > /dev/null
redis-cli SETRANGE small 2999 x > /dev/null
redis-cli SETRANGE big 9999999 x > /dev/null

ask() {
  redis-benchmark -c 1 -n 5000 GET small | tr '\r' '\n' |
    grep -A 2 'latency summary' | tail -n 1 |
    awk -v who="$1" '{ print who, "median", $3, " p99", $5, "ms" }'
}

for run in 1 2 3; do
  ask "alone:          "
  redis-benchmark -c 4 -n 100000 GET big > /dev/null 2>&1 &
  sleep 1
  ask "with big values:"
  kill $!; wait
done
```

Run it with `docker exec -i paste-redis sh < big.sh`. Three pairs of runs on a laptop. Yours will vary:

```text
alone:           median 0.039  p99 0.119 ms
with big values: median 0.151  p99 4.991 ms
alone:           median 0.119  p99 0.327 ms
with big values: median 0.175  p99 3.759 ms
alone:           median 0.087  p99 0.519 ms
with big values: median 0.159  p99 4.335 ms
```

The typical small lookup got 1.5 to 4 times slower, and the slowest one in a hundred went from under 0.6 ms to between 3.7 and 5. Four readers of one large value are enough to do that to everybody else.

If you do need Redis one day, for example because the database is busy with other work, keep three rules. Store only the small texts. Store `expires_at` with the text and compare it on each read. And let the key itself end at the same moment, with [`EXPIREAT`](https://redis.io/docs/latest/commands/expireat/), which takes a point in time and not a number of seconds.

## The finished design

This is the whole system, and it runs. Press **Step** to follow a paste from its creation to its end, one hop at a time. The buttons above the map send your own requests, and the two settings decide how large the next new paste is and whether a server dies while it saves it.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/design-pastebin/*

Predict, then try. Press **Reset** before each one.

1. Create a **small** paste, then a **large** one. Which part does the first never touch, and how many writes does each need?
2. Create a paste, view it, wait 10 minutes, and view it again. What does the reader get, and is the paste still in the database? Now run the worker. Where is a copy left?
3. Create a paste, view it, delete it, and view it at once. What does the reader get, and why is that not a fault? Wait 30 seconds and view it again.
4. Set **Large**, and let the server die **after write 2**. Create a paste. What does the author see, what would a reader see, and what lies in the object store? Run the worker. Why does it do nothing? Wait an hour and run it again.
5. The same crash again, but now press **Try again** at once. How many pastes are there?
6. Set **Small** and **After write 1**, create, and try again. The paste was saved the first time. Does the author get a second one?
7. Create a large paste, stop the **object store**, and view it. Then create a small one and view that. Who is hurt?
8. Create a paste and view it. Stop the **database**, view it, wait 30 seconds, and view it again.
9. Stop the **worker**, create a paste, wait 10 minutes and view it. Has anything gone wrong?

In number 4 the worker leaves the pending row alone, because its hour is not over. It cannot know whether the server is dead or slow. That is the grace period at work. The map follows the newest paste, and the worker takes care of all of them.

### What each part does

| Part | Its job | What it holds | How many |
|---|---|---|---|
| CDN | Ends TLS near the reader, keeps popular pastes, absorbs floods | Copies, up to 30 s | A service |
| Load balancer | Sends each request to a healthy app server | Nothing | A service, in all zones |
| App servers | Check, compress, save, show | Nothing | 3 |
| Database | Decides what exists and until when | **The truth**: rows, and texts up to 8 KB | 1 |
| Standby | Takes over | The same as the database | 1 |
| Object store | Keeps larger texts | **The truth** about their bytes | A service, in several zones |
| Worker | Destroys what has ended, looks for orphans | Nothing | 1, restarted if it dies |
| Backups | Undo our own mistakes | Everything from the last 14 days | A service |

The database decides **whether** a text exists, and the object store only holds bytes. When they disagree, the database is right.

### Where the parts stand

```mermaid
flowchart TB
  subgraph A[Zone A]
    a1[App 1] ~~~ a2[(Database)]
  end
  subgraph B[Zone B]
    b1[App 2] ~~~ b2[(Standby)]
  end
  subgraph C[Zone C]
    c1[App 3] ~~~ c2[Worker]
  end
```

- **Without A:** two app servers. No reading or saving for a minute or two, until the standby takes over.
- **Without B:** two app servers, and the database goes on alone. An alarm rings, because now there is one copy.
- **Without C:** two app servers. The worker is started again in another zone. Readers notice nothing.

The object store keeps its copies [in several zones](https://sanoy24.github.io/system-design-academy-site/object-storage/index.md#placement-across-failure-domains) by itself.

## Follow each request

### Receiving the text

Everything begins with up to 10 MB from a line that may be slow, broken or hostile. The app server reads the **whole** text before it touches any other system. A slow upload then costs one connection and some memory, never a transaction, a database connection or a pending row.

Three limits protect it:

- **A size limit, counted.** `Content-Length` is what the client claims. Refuse early if it is too large, and count the bytes all the same, because a request may come without it.
- **A limit for silence**, 10 seconds without a byte.
- **A deadline for the whole upload**, 2 minutes. This is the one people forget. Many servers only measure the pause between two reads: nginx's `client_body_timeout` is set [for a period between two successive read operations, not for the transmission of the whole request body](https://nginx.org/en/docs/http/ngx_http_core_module.html). A client that sends one byte every nine seconds never pauses for too long, and never finishes.

Save this as `upload.py`. It uses small numbers, so that it runs in a few seconds: a limit of 100 kB, half a second of silence, and a deadline of two seconds.

```python
import socket
import threading
import time

LIMIT = 100_000                     # bytes; 10 MB in the real thing


class Refused(Exception):
    pass


def receive(conn, length, idle, deadline):
    """Reads a body. Trusts nothing that the client says."""
    if length is not None and length > LIMIT:
        raise Refused("413, before reading anything")
    end = time.monotonic() + deadline
    body = bytearray()
    while length is None or len(body) < length:
        left = end - time.monotonic()
        try:
            conn.settimeout(max(0.001, min(idle, left)))
            part = conn.recv(65536)
        except TimeoutError:
            raise Refused(f"408 after {len(body)} bytes") from None
        if left <= 0:
            raise Refused(f"408 after {len(body)} bytes")
        if not part:
            if length is None:
                break
            raise Refused("cut off: nothing is stored")
        body += part
        if len(body) > LIMIT:
            raise Refused("413, while reading")
    return bytes(body)


def drip(conn):
    for _ in range(40):                 # one byte each 0.1 s
        conn.sendall(b"x")
        time.sleep(0.1)


def upload(name, send, length, deadline=2):
    here, there = socket.socketpair()

    def client():
        try:
            send(there)
        except OSError:
            pass                        # the server hung up
        there.close()

    threading.Thread(target=client).start()
    start = time.monotonic()
    try:
        result = f"stored {len(receive(here, length, 0.5, deadline))}"
    except Refused as err:
        result = str(err)
    here.close()
    print(f"{name:20}{result:32}{time.monotonic() - start:4.1f} s")


upload("honest", lambda c: c.sendall(b"x" * 5000), 5000)
upload("announces 900 kB", lambda c: None, 900_000)
upload("does not say", lambda c: c.sendall(b"x" * 900_000), None)
upload("goes away halfway", lambda c: c.sendall(b"x" * 300), 5000)
upload("silent", lambda c: time.sleep(1), 5000)
upload("one byte at a time", drip, 5000)
upload("... no deadline", drip, 5000, deadline=1e9)
```

The times may vary by a tenth of a second:

```text
honest              stored 5000                      0.0 s
announces 900 kB    413, before reading anything     0.0 s
does not say        413, while reading               0.0 s
goes away halfway   cut off: nothing is stored       0.0 s
silent              408 after 0 bytes                0.5 s
one byte at a time  408 after 20 bytes               2.0 s
... no deadline     cut off: nothing is stored       4.3 s
```

The last line has no deadline. The connection stays until the client gives up, and a few thousand such clients would hold all of ours. A client that goes away halfway leaves nothing behind, because nothing had been stored.

2 minutes for 10 MB means a line of at least 0.7 Mbit/s. And bound the memory: compress while you read, and let each server take at most 20 large uploads at a time. That is 200 MB in the worst case. The next one gets 503.

**Should the browser send the text straight to the object store?** That is possible with a **presigned URL**, an address with a signature that allows one upload for a short time. Our servers would never see the bytes. It is the right answer when bytes are the main load, as with photos. [Image hosting](https://sanoy24.github.io/system-design-academy-site/design-image-hosting/index.md) and [file storage](https://sanoy24.github.io/system-design-academy-site/design-file-storage/index.md) are about that. We receive 0.12 MB/s at the peak. For that saving, each paste would need two requests from the client, a text that we have not checked would lie in our store, and `curl` with one line would no longer work. So: **through our servers**.

### Saving a small paste

Most of the work was done above. What is left is one statement:

```sql
INSERT INTO pastes (code, owner_id, request_key, text_hash, size,
                    title, ready, lifetime, expires_at, body)
VALUES ($1, $2, $3, $4, $5, $6, true, $7, now() + $7, $8)
ON CONFLICT DO NOTHING
RETURNING expires_at;
```

1. One row comes back: saved, on two machines. Answer 201.
2. No row comes back: the code or the idempotency key is taken. Look for this owner and key. If there is a row with the same text and options, this is a repeat, and the answer is the first paste again. If they differ, answer 422. If there is no such row, the code was taken: draw another.

For `never` the lifetime is NULL, and `now() + NULL` is NULL as well: no end.

### Saving a large paste

```mermaid
sequenceDiagram
  participant C as Client
  participant A as App server
  participant D as Database
  participant O as Object store
  C->>A: POST, 486 KB
  A->>D: 1: INSERT, pending
  D-->>A: committed
  A->>O: 2: PUT day/aZ3k...
  O-->>A: 200
  A->>D: 3: UPDATE, ready
  D-->>A: 1 row
  A-->>C: 201
```

The third write is where the two systems meet:

```sql
UPDATE pastes SET ready = true, expires_at = now() + lifetime
WHERE code = $1 AND NOT ready AND expires_at > now()
RETURNING expires_at;
```

Go through the crash points one by one:

| The server dies | What is there | A reader | What puts it right |
|---|---|---|---|
| Before write 1 | Nothing | 404 | The client tries again |
| After write 1 | A pending row | 404 | A retry, or the cleaner after an hour |
| **During** write 2 | A pending row. S3 [never adds partial objects](https://docs.aws.amazon.com/AmazonS3/latest/API/API_PutObject.html) | 404 | The same |
| After write 2 | A pending row and its object | 404 | The same. The row knows the key |
| After write 3 | A finished paste | 200 | A retry gets its link |

In all five the client saw an error, so it sends the same text again with the same key. The insert finds the row. If it is pending, the server goes on with writes 2 and 3 and uses **the key in the row**. The same bytes go to the same place, so it does no harm even if the first server is still alive and does the same. If write 3 then changes no row, read the row: ready means that the other server was first, and the answer is 201. Anything else is a 503.

Do not delete the object when no row changed. It may belong to the paste that the other server has just finished.

Where does the time go? Assume 1 ms between machines, 5 ms for each commit with its standby, and 50 ms for a `PUT` of 120 KB. A small paste needs about 10 ms after the last byte has arrived, a large one about 70.

### Viewing a paste

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as App server
  participant D as Database
  participant O as Object store
  B->>A: GET /aZ3kP9xQm81TbR7y
  A->>D: SELECT by code
  D-->>A: row, seconds left
  opt text is over 8 KB
    A->>O: GET, first 100 KB
    O-->>A: compressed bytes
  end
  A-->>B: 200, max-age = min(30, left)
```

1. The CDN had no fresh copy, or we would not hear of it. (It is left out of the drawing.)
2. The server checks the shape of the code: 16 letters and digits, or 404 at once.
3. One query, shown below, brings the text or its key, and how many seconds are left. Rows that are pending or past their end do not come back.
4. If the text is an object, fetch it. For the page, the first 100 KB are enough: a gzip stream can be opened from its beginning, and they hold the 256 KB that the page shows if the text shrinks to 40% or less. If not, fetch some more.
5. Answer, with a lifetime that never passes the end.

```sql
SELECT body, object_key, size, title, private, owner_id, removed_at,
       floor(extract(epoch FROM expires_at - now())) AS seconds_left
FROM pastes
WHERE code = $1 AND ready
  AND (expires_at IS NULL OR expires_at > now());
```

There is no `UPDATE views = views + 1`. Nobody asked for a count. If somebody does, [count on the side](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#stage-5-count-on-the-side).

If a row is ready and its object is missing, something is badly wrong. Answer 503, not 404, and raise an alarm. It can happen for a good reason after [a restore](https://sanoy24.github.io/system-design-academy-site/design-pastebin/index.md#run-it-every-day), and otherwise never should.

### Ending and deleting

Deleting is one statement, and it uses what is there already:

```sql
UPDATE pastes SET expires_at = now()
WHERE code = $1 AND owner_id = $2 AND ready
  AND (expires_at IS NULL OR expires_at > now());
```

A deleted paste is a paste that ends now. The database refuses it from that moment, copies outside die within 30 seconds, and the cleaner does the rest. If the server dies before it answers, the author tries again and gets 404, because the paste is gone. A client should count that as success.

## Store the data

| Question | How often | Answered by |
|---|---|---|
| The paste with this code | 77 a second, 231 at the peak | Primary key |
| Was this save handled before? | 12 a second at the peak | `UNIQUE (owner_id, request_key)` |
| What may be destroyed? | Every minute | Index `pastes_to_clean` |
| My pastes, newest first | When an author looks | Index `pastes_by_owner` |
| What did we take down and not yet erase? | Every minute | Index `pastes_removed` |
| Is this text blocked? | 12 a second at the peak | Primary key of `blocked_texts` |

```sql
CREATE TABLE pastes (
  code        text PRIMARY KEY CHECK (code ~ '^[0-9A-Za-z]{16}$'),
  owner_id    bigint NOT NULL,
  request_key text NOT NULL,        -- the Idempotency-Key
  text_hash   bytea NOT NULL,       -- SHA-256 of the text
  size        int NOT NULL,         -- bytes, before compression
  title       text,
  private     boolean NOT NULL DEFAULT false,
  ready       boolean NOT NULL DEFAULT false,
  lifetime    interval,             -- NULL: for ever
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz,          -- "may be destroyed after this"
  removed_at  timestamptz,          -- taken down by us
  body        bytea STORAGE EXTERNAL CHECK (length(body) <= 8000),
  object_key  text,                 -- where a larger text is
  UNIQUE (owner_id, request_key),
  CHECK (ready OR expires_at IS NOT NULL),
  CHECK (removed_at IS NOT NULL
         OR (body IS NULL) <> (object_key IS NULL))
);
-- "My pastes, newest first"
CREATE INDEX pastes_by_owner ON pastes (owner_id, created_at DESC);
-- "What may be destroyed?"
CREATE INDEX pastes_to_clean ON pastes (expires_at)
  WHERE expires_at IS NOT NULL;
-- "What did we take down that still has its text?"
CREATE INDEX pastes_removed ON pastes (removed_at)
  WHERE removed_at IS NOT NULL
    AND (body IS NOT NULL OR object_key IS NOT NULL);

CREATE TABLE blocked_texts (        -- never accept these again
  text_hash  bytea PRIMARY KEY,
  blocked_at timestamptz NOT NULL DEFAULT now()
);
```

A few rows, with some columns left out and codes shortened:

```text
 code | ready | expires_at       | body  | object_key | means
------+-------+------------------+-------+------------+-----------
 aZ3k | t     | 2026-12-27 12:10 | 412 B |            | small
 Wc4E | t     |                  |       | keep/Wc4E  | for ever
 v7Ks | f     | 2026-12-27 13:02 |       | day/v7Ks   | uploading
 Jn8r | t     | 2026-12-27 11:58 | 1 KB  |            | ended
```

**Why `lifetime` and `expires_at`?** The author's ten minutes start when the paste is ready. Until then the row must remember how long that was.

**Why the checks?** The first of the two at the end says that a pending row always has an end, so no crash can leave something that nobody may clean. The second says that a text is in exactly one place. A bug that breaks either fails at once, in the statement that caused it.

**Why is the code in the object key, and is that safe?** It makes a retry write to the same place, and lets an operator find the row for an object. Nobody outside can read the bucket.

**Size.** A million rows with small texts of 70 and 24 parts in the sizes of our mix, and 6 parts of large ones, took 1,123 bytes for each paste with all indexes. Without the text that is 380 bytes. For 124 million pastes it comes to 140 GB. Rent 200.

### The jobs of the worker

**Destroy what has ended**, every minute, until nothing is left:

```sql
SELECT code, object_key FROM pastes
WHERE expires_at < now() - interval '1 minute'
ORDER BY expires_at LIMIT 1000;
-- now delete the objects: one request takes up to 1,000 keys
DELETE FROM pastes
WHERE code = ANY($1)               -- those whose object is gone
  AND expires_at < now() - interval '1 minute';
```

`DeleteObjects` takes [up to 1,000 keys](https://docs.aws.amazon.com/AmazonS3/latest/API/API_DeleteObjects.html) and reports each one, and S3 [does not charge for deleting](https://aws.amazon.com/s3/pricing/). Put only confirmed keys into `$1`. A crash anywhere means that the next run does part of the work again.

**Erase what we took down.** For rows with `removed_at`, delete the object, then set `body` and `object_key` to NULL. The row stays, because it gives the answer 410.

**Look for orphans**, once a month: list the objects under `keep/` that are older than two days, ask the database for their codes in groups of a thousand, and delete those without a row. A few are normal. Thousands mean that a program writes objects without a row.

**Look for the opposite** in the same run: ready rows whose object is missing. The right number is zero.

Two workers at once do no harm, since every step can be repeated.

## Build it

The part of this design that is most often wrong is saving in two systems, so build that and break it on purpose. Save this as `save.py`. It uses a real SQL database, SQLite, and a folder as the object store. Each way of saving is a generator that stops after every write, which lets the test "kill" the server there.

```python
import sqlite3
import sys
import tempfile
import urllib.error
import urllib.request
from pathlib import Path


class Folder:
    """An object store for this test: a folder of files."""
    def __init__(self):
        self.dir = tempfile.TemporaryDirectory()
        self.root = Path(self.dir.name)

    def put(self, key, body):
        (self.root / key).write_bytes(body)

    def get(self, key):
        path = self.root / key
        return path.read_bytes() if path.exists() else None

    def delete(self, key):
        (self.root / key).unlink(missing_ok=True)


class S3:
    """The same three calls to the container paste-s3."""
    base = "http://127.0.0.1:47112/pastes/"

    def __init__(self):
        self.call("PUT", "")

    def call(self, method, key, body=None):
        req = urllib.request.Request(self.base + key, body,
                                     method=method)
        try:
            with urllib.request.urlopen(req, timeout=10) as res:
                return res.read()
        except urllib.error.HTTPError as err:
            if err.code not in (404, 409):
                raise

    def put(self, key, body):
        self.call("PUT", key, body)

    def get(self, key):
        return self.call("GET", key)

    def delete(self, key):
        self.call("DELETE", key)


class Pastebin:
    now = 0                             # seconds, moved by the test

    def __init__(self, store):
        self.store = store
        self.store.delete("aZ3k")
        self.db = sqlite3.connect(":memory:", autocommit=True)
        self.db.execute("CREATE TABLE pastes (code TEXT PRIMARY KEY,"
                        " ready INT, expires_at INT)")

    def run(self, sql, *values):
        return self.db.execute(sql, values)

    # Three ways to save. Each yield is a place where we may die.
    def object_then_row(self, code, body):
        self.store.put(code, body)
        yield "the object"
        self.run("INSERT INTO pastes VALUES (?, 1, ?)",
                 code, self.now + 86400)
        yield "the row"

    def row_then_object(self, code, body):
        self.run("INSERT INTO pastes VALUES (?, 1, ?)",
                 code, self.now + 86400)
        yield "the row"
        self.store.put(code, body)
        yield "the object"

    def promise_first(self, code, body):
        self.run("INSERT INTO pastes VALUES (?, 0, ?) "
                 "ON CONFLICT DO NOTHING", code, self.now + 3600)
        yield "the pending row"
        self.store.put(code, body)
        yield "the object"
        self.finish(code)
        yield "the commit"

    def finish(self, code):
        return self.run(
            "UPDATE pastes SET ready = 1, expires_at = ? "
            "WHERE code = ? AND ready = 0 AND expires_at > ?",
            self.now + 86400, code, self.now).rowcount == 1

    def view(self, code):
        row = self.run("SELECT 1 FROM pastes WHERE code = ? AND "
                       "ready AND expires_at > ?",
                       code, self.now).fetchone()
        if not row:
            return "404"
        return "text" if self.store.get(code) else "BROKEN"

    # The cleaner knows only what the rows tell it.
    def clean(self):
        due = self.run("SELECT code FROM pastes WHERE expires_at < ?",
                       self.now).fetchall()
        for (code,) in due:
            self.store.delete(code)
            yield "one object deleted"
            self.run("DELETE FROM pastes WHERE code = ? AND "
                     "expires_at < ?", code, self.now)


Store = S3 if sys.argv[1:] == ["s3"] else Folder

print("order            dies after       reader  two days later")
for order in "object_then_row", "row_then_object", "promise_first":
    for stop in range(4):
        bin = Pastebin(Store())
        save = getattr(bin, order)("aZ3k", b"x")
        steps = list(zip(range(stop), save))
        if len(steps) < stop:
            break
        seen = bin.view("aZ3k")
        bin.now += 2 * 86400
        list(bin.clean())
        left = "ORPHAN" if bin.store.get("aZ3k") else "clean"
        died = steps[-1][1] if steps else "nothing"
        print(f"{order:17}{died:17}{seen:8}{left}")

print("\nThe owner tries again after each crash:")
for stop in 1, 2, 3:
    bin = Pastebin(Store())
    list(zip(range(stop), bin.promise_first("aZ3k", b"x")))
    list(bin.promise_first("aZ3k", b"x"))
    rows = bin.run("SELECT count(*) FROM pastes").fetchone()[0]
    print(f"  {stop} steps, then all: {rows} row, {bin.view('aZ3k')}")

print("\nThe cleaner comes while a frozen server holds the upload:")
bin = Pastebin(Store())
upload = bin.promise_first("aZ3k", b"x")
next(upload), next(upload)              # pending row, object
bin.now += 3601                         # frozen for an hour
cleaner = bin.clean()
next(cleaner)                           # the object is deleted
print("  finish accepted:", bin.finish("aZ3k"))
list(cleaner)
print("  reader:", bin.view("aZ3k"))

bin = Pastebin(Store())
upload = bin.promise_first("aZ3k", b"x")
next(upload)                            # only the pending row
bin.now += 3601
list(bin.clean())
next(upload)                            # the object arrives now
print("  object after the cleaner:",
      "ORPHAN" if bin.store.get("aZ3k") else "clean")
```

```text
order            dies after       reader  two days later
object_then_row  nothing          404     clean
object_then_row  the object       404     ORPHAN
object_then_row  the row          text    clean
row_then_object  nothing          404     clean
row_then_object  the row          BROKEN  clean
row_then_object  the object       text    clean
promise_first    nothing          404     clean
promise_first    the pending row  404     clean
promise_first    the object       404     clean
promise_first    the commit       text    clean

The owner tries again after each crash:
  1 steps, then all: 1 row, text
  2 steps, then all: 1 row, text
  3 steps, then all: 1 row, text

The cleaner comes while a frozen server holds the upload:
  finish accepted: False
  reader: 404
  object after the cleaner: ORPHAN
```

With `python save.py s3` the same program uses the container `paste-s3` as its object store, and prints the same.

Read the table in groups.

- **Object first.** After a crash the reader is fine, and two days later the object is still there. The cleaner works from the rows, and no row mentions it.
- **Row first.** The reader gets `BROKEN`: a link that was given a text and has none.
- **Pending first.** There is no bad line. A reader sees 404 or the text, and two days later all is clean.
- **Trying again** gives one row and a readable text after each kind of crash.

The last part shows the two races. The cleaner has deleted the object and not yet the row when the frozen server wakes up and wants to finish. `finish accepted: False`: the condition on `expires_at` stopped it. Take that condition out, and the author is told "saved" for a text that no longer exists. Exercise 3 does that.

And the final line shows what no condition can prevent: an object that arrives after everything was cleaned. The store does not know our rows. That is why the lifecycle rules and the monthly check exist. **Two systems need a way to be compared, however good the normal path is.**

## What it costs

`cost.py` uses the list prices of one provider, Amazon in Virginia, read from [its public price files](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/using-ppslong.html) on 27 December 2026. Prices change, and other providers differ. The method stays.

```python
HOURS = 730                         # in a month


def show(title, views, parts):
    print(title)
    for name, dollars in parts.items():
        print(f"  {name:36}{dollars:7,.0f}")
    total = sum(parts.values())
    print(f"  {'total, dollars a month':36}{total:7,.0f}")
    print(f"  {'for a million views':36}{total / views * 1e6:7.2f}\n")


def balancer(gigabytes):
    return HOURS * (0.0225 + 0.008 * max(1, gigabytes / HOURS))


show("Small start: 1 million pastes a month, all in rows", 20e6, {
    "2 app servers": HOURS * 0.0725 * 2,
    "load balancer": balancer(74),
    "small database and standby, 60 GB": HOURS * 0.129 + 60 * 0.23,
})

NEW, VIEWS = 10e6, 200e6
SENT = VIEWS * 3_700 / 1e9          # GB: 2,700 of text, 1,000 around
LARGE = NEW * 0.06                  # pastes in the object store
show("Our brief, after five years", VIEWS, {
    "3 app servers, 1 worker": HOURS * 0.0725 * 4,
    "load balancer": balancer(SENT),
    "database and standby, 200 GB": HOURS * 0.336 + 200 * 0.23,
    "objects: 242 GB kept": 242 * 0.023,
    "objects: 0.6 million PUT": LARGE * 0.005 / 1000,
    "objects: 12 million GET": LARGE * 20 * 0.0004 / 1000,
    "CDN: 0.74 TB sent": SENT * 0.085,
    "CDN: $1 for a million requests": VIEWS / 1e6 * 1.00,
})
```

```text
Small start: 1 million pastes a month, all in rows
  2 app servers                           106
  load balancer                            22
  small database and standby, 60 GB       108
  total, dollars a month                  236
  for a million views                   11.80

Our brief, after five years
  3 app servers, 1 worker                 212
  load balancer                            22
  database and standby, 200 GB            291
  objects: 242 GB kept                      6
  objects: 0.6 million PUT                  3
  objects: 12 million GET                   5
  CDN: 0.74 TB sent                        63
  CDN: $1 for a million requests          200
  total, dollars a month                  802
  for a million views                    4.01
```

Not included: people, support, logs, extra backups, traffic between zones, and tax. The CDN's free monthly allowance is left out too.

- **The texts cost almost nothing.** The objects are under $15 a month, with their requests. The parts that must exist twice, servers and database, are over $500, and they would cost nearly the same with a tenth of the pastes.
- **So the threshold was not decided by money.** All four choices in `threshold.py` lie between $35 and $138, in a bill of $800. The restore time and the number of pastes on the difficult path decided it.
- **The largest line is the database**, and it is mostly the machine, not the disk. A smaller one would do for 243 requests a second. Pay for memory only when the graph of disk reads asks for it.
- **The CDN takes $200 for requests**, and most pastes gain nothing from its copies. It is an insurance: [the worked example](https://sanoy24.github.io/system-design-academy-site/design-pastebin/index.md#worked-example-a-log-on-a-forum) shows what it pays for.
- **A million views cost about $4**, more than the shortener's $1.55, because the fixed costs are shared by 25 times fewer requests.

**Should old pastes move to a cheaper storage class?** S3's Standard-IA costs about half for each gigabyte, but it [charges for 128 KB](https://aws.amazon.com/s3/pricing/) even when the object is smaller. Ours average 34 KB. Exercise 2 shows that this costs more, not less.

### How much of it do you need?

| Size | Build | Leave out |
|---|---|---|
| **Start**, up to about a million pastes a month | Two app servers, one managed database with a standby, all texts in rows, a limit of 1 MB, the cleaner as a small job. About $236 | Object storage, pending rows, the CDN |
| **Growing**, towards our brief | Object storage when a restore takes too long. The CDN before the first popular paste | Redis, read replicas, queues |
| **Large**, 20 times our brief | Texts in partitions, shards by code, reading from replicas | A second region, unless readers are far away |

What must be right from the first day: the long random code, the expiry rule in the query, `max-age` bound by the end, the second domain, and a way to take a paste down. Each of these is hard to add when millions of links are out.

## Find the limits, then scale

**At 5 times the traffic**, 1,200 requests a second, the app servers go from 3 to 6. The database does not notice. It holds 700 GB after five years, and a restore takes an hour. That is over the target, so the first real step is about time and not about speed: [sharding](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md), several databases that each hold a part of the codes and are restored by themselves. Every question except "my pastes" asks for one code, so it goes to one of them.

**At 20 times**, destroying becomes heavy: over 5 million rows a day. A `DELETE` marks each row and each index entry, and a later `VACUUM` collects the space. With partitions there is a much cheaper way. A **partition** is one piece of a table with its own files, here the texts of one day, and a whole piece can be dropped. Save this as `clean.sql`:

```sql
DROP TABLE IF EXISTS one, days;
CREATE TABLE one (code text PRIMARY KEY, expires_at timestamptz,
                  body bytea);
CREATE INDEX ON one (expires_at);
CREATE TABLE days (LIKE one) PARTITION BY RANGE (expires_at);
CREATE TABLE day_1 PARTITION OF days
  FOR VALUES FROM ('2027-01-01') TO ('2027-01-02');
CREATE TABLE day_2 PARTITION OF days
  FOR VALUES FROM ('2027-01-02') TO ('2027-01-03');
INSERT INTO one
SELECT md5(n::text), timestamptz '2027-01-01' + n * interval '0.2 s',
       decode(repeat(md5(n::text), 27), 'hex')
FROM generate_series(1, 600000) AS n;
INSERT INTO days SELECT * FROM one;
VACUUM ANALYZE one;
SELECT 'before', pg_size_pretty(pg_total_relation_size('one'));

CREATE OR REPLACE PROCEDURE clean() LANGUAGE plpgsql AS $$
BEGIN
  LOOP
    DELETE FROM one WHERE code IN (
      SELECT code FROM one WHERE expires_at < '2027-01-02'
      ORDER BY expires_at LIMIT 1000);
    EXIT WHEN NOT FOUND;
    COMMIT;
  END LOOP;
END $$;
\timing on
CALL clean();
DROP TABLE day_1;
\timing off
SELECT 'after', pg_size_pretty(pg_total_relation_size('one'));
SELECT 'rows left', count(*), (SELECT count(*) FROM days) FROM one;
```

Run it with `docker exec -i paste-pg psql -U postgres -qAt < clean.sql`. In eight runs on a laptop that was also busy with other work, deleting 432,000 rows in batches took 3.5 to 10 seconds. Dropping the same rows took 12 to 43 milliseconds, and once a whole second. This is one run, and yours will vary:

```text
before|369 MB
Time: 9585.583 ms (00:09.586)
Time: 42.578 ms
after|369 MB
rows left|168001|168001
```

After the `DELETE` the table is as large as before. The space can be used again by new rows, but the file does not shrink.

Why not do this from the start? Because of a rule in PostgreSQL: a primary key on a partitioned table [must include all of the partition key columns](https://www.postgresql.org/docs/18/ddl-partitioning.html). Partition `pastes` by its end, and the database can no longer promise that a **code** is unique, only a code together with a time. The judge of all races would be gone. So split the table: `pastes` with codes and ends stays whole, and a second table with only the texts is partitioned by the day on which they end. For 267,000 rows a day, three a second, batches are simpler, and nobody waits for them.

**Readers far away** have a slow first view, since the CDN rarely has a copy. Styles and scripts are the same for all pastes and can be cached for long, so only the text makes the long trip.

## When parts fail

| What fails | What people notice | Why, and what we do |
|---|---|---|
| CDN | Nothing works | Point DNS at the load balancer. |
| Load balancer | Only fresh copies in the CDN work, for 30 seconds. Then 502 | A managed service in all zones hides the loss of one machine |
| One app server | A few failed requests. A save in progress answers 502 | The balancer uses the others. A retry with the same key finishes or repeats the save |
| Database | No reading or saving for a minute or two: 503 | The standby takes over. Only fresh copies in the CDN are readable |
| Standby | Nothing | The database goes on alone. Alarm, because a second failure would now lose pastes |
| Object store | Pastes over 8 KB: 503 for reading and saving | 94 of 100 pastes work. Pending rows and objects wait for the cleaner |
| Worker | Nothing | Readers are refused by the query. Disks fill slowly, and promises about erasing are broken, so watch its last run |
| Backups | Nothing, until you need one | Test a restore each month |
| A zone | At most a minute or two | See the zones above |
| Bad release | Possibly everything | [Release step by step](https://sanoy24.github.io/system-design-academy-site/safe-delivery/index.md), watch 404 and 5xx |

You can try the rows about parts on the map. Two failures deserve more thought.

**The object store is slow, not dead.** Each large view now holds a connection and memory in an app server for seconds, and the small pastes suffer with them. Give the calls a timeout of 2 seconds and their own small pool, at most 20 at a time in each server. This is a [bulkhead](https://sanoy24.github.io/system-design-academy-site/containing-failure/index.md): one compartment can fill without sinking the ship.

**The database goes on alone and then dies.** Pastes saved since the standby went away are lost, although we confirmed them. The other choice is to stop saving whenever the standby is away. We decided for saving: two failures within minutes are rare, and the text is usually still in the author's hands. For payments the answer would be the opposite.

## Run it every day

[The shortener](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#run-it-every-day) explained releases, table changes, connections and failover step by step. Here is what is different.

**Release.** On the signal to stop, a server finishes its uploads, which can take up to 2 minutes. Give it that long before you kill it, or authors on slow lines lose their text at each release. If it is killed all the same, nothing is broken: that is what the pending row is for.

**Change the threshold.** The rule is applied when saving, and reading looks at the row: is there a `body` or an `object_key`? So a new limit can be released at any time, and old pastes stay where they are.

**Connections.** Three servers with a pool of 10 each, 40 connections during a release. A connection is held for a lookup or an insert, never while bytes come from a client or from the object store.

**Restore.** Somebody deletes a million rows by mistake at 11:00. A managed service can bring the database back [to a point in time](https://sanoy24.github.io/system-design-academy-site/disaster-recovery/index.md#log-archiving-and-point-in-time-recovery), say 10:59, which takes 12 minutes and more. The object store was **not** turned back, so the two no longer agree. Think before you open the doors:

1. **Pastes that ended after 10:59** are rows again. The rule in the query refuses them. Nothing to do.
2. **Pastes that authors deleted after 10:59** are alive again, with their old end. That is a broken promise. So the app also writes each deletion to a log outside the database, first there and then in the table, as a hash of the code and a time, kept for 14 days. After a restore, replay it: end every paste whose hash is in the log. Do the same with takedowns.
3. **Pastes saved after 10:59** are gone, and their objects are orphans. The nets catch them.
4. **Rows whose object the cleaner has removed** belong to pastes that ended or were deleted, so points 1 and 2 cover them.

Do this **before** any traffic is let in. A restore that nobody has practised will forget number 2.

Do not turn on versioning for the bucket without a second thought. With it, a delete [only adds a marker](https://sanoy24.github.io/system-design-academy-site/object-storage/index.md#versioning-lifecycle-and-storage-classes), and the text you promised to destroy is still there. If you want protection against a mistaken delete, add a rule that removes old versions after 14 days, the same as your backups.

**Give each program little power.** The app can end a paste and not delete or change one. The worker can delete and not create:

```sql
GRANT SELECT, INSERT ON pastes TO pastebin;
GRANT UPDATE (ready, expires_at) ON pastes TO pastebin;
GRANT SELECT ON blocked_texts TO pastebin;
GRANT SELECT, DELETE ON pastes TO cleaner;
GRANT UPDATE (body, object_key) ON pastes TO cleaner;
```

In the same way, the app may put and get objects, and only the worker may delete and list them. A stolen app password cannot empty the store. It can still end every paste, which is why the backups exist.

## Know that it works

The values are examples for this design:

| Measure | Normal | Wake somebody when |
|---|---|---|
| Views without a 5xx | Over 99.95% | Below 99% for 5 minutes |
| Saves that succeed | Over 99.9% | Below 95% for 5 minutes |
| View time in our servers, 99th percentile | Under 200 ms | Over 1 s for 5 minutes |
| Test: save, read, wait for the end, read again | 200, then 404 | A 200 after the end, even once |
| Standby has every change | Always | Away for over 5 minutes |

The fourth line watches the promise itself. Every minute, a program outside our network saves a paste, reads it through the CDN so that a copy exists, and reads it again one second after its end. It needs a lifetime that is not in the menu, one minute. A setting changed in the CDN next year would be found by this test and by nothing else.

99.9% allows 200,000 failed views a month out of 200 million. At a failure rate of 1% they are used up after three days.

Look at these in working hours:

- **Age of the oldest ended row.** Under three minutes. If it grows, the worker is stuck, perhaps on one object that cannot be deleted.
- **Pending rows older than ten minutes.** Nearly none. Many mean that servers die, or that the object store refuses writes.
- **Share of pastes over 8 KB, and their bytes.** The threshold rests on the assumed 6%. Replace the assumption with this graph.
- **Orphans found by the monthly check.** A trend matters more than the number.
- **Bytes sent for each paste.** One paste with a large share is popular, or somebody uses us as a free file server.
- **Reports of abuse, and the time until each is answered.**

## Security and abuse

[The shortener's list](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#security-and-abuse) applies here too: limits for each account, creation in bulk, scanning. A pastebin adds one thing. We do not only point to a stranger's content, we **serve** it.

### Show a stranger's text safely

A paste may be any text, also this one: `<script>` with a program in it. If a browser runs it on our domain, it can do whatever the reader can do there: read their private pastes and delete them. This is [cross-site scripting](https://sanoy24.github.io/system-design-academy-site/security-basics/index.md), XSS.

Save this as `raw.py`. It serves one hostile paste in five ways. The script in it changes the title of the page, so the title tells you whether it ran:

```python
from html import escape
from http.server import BaseHTTPRequestHandler, HTTPServer

PASTE = "<!doctype html><title>x</title><script>document.title = " \
        "'the script ran on ' + location.host</script>"
PAGE = "<!doctype html><title>Paste</title><pre>{}</pre>"
SAFE = {"X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Referrer-Policy": "no-referrer",
        "X-Robots-Tag": "noindex"}
WAYS = {
    "/html": ("text/html", PASTE, {}),
    "/sandbox": ("text/html", PASTE, SAFE),
    "/raw": ("text/plain; charset=utf-8", PASTE, SAFE),
    "/page-unescaped": ("text/html", PAGE.format(PASTE), {}),
    "/page": ("text/html", PAGE.format(escape(PASTE)), SAFE),
}


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        kind, body, headers = WAYS.get(
            self.path, ("text/plain", " ".join(WAYS), {}))
        self.send_response(200)
        self.send_header("Content-Type", kind)
        for name, value in headers.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body.encode())


if __name__ == "__main__":
    print("open http://127.0.0.1:47120/html and the others")
    HTTPServer(("127.0.0.1", 47120), Handler).serve_forever()
```

Start it, and open the five addresses in a browser. The results are those of Chrome on 27 December 2026:

| Address | What is sent | The script |
|---|---|---|
| `/html` | The paste as `text/html` | **Runs** |
| `/sandbox` | The same, with the four headers | Does not run |
| `/raw` | As `text/plain`, with the headers | Is shown as text |
| `/page-unescaped` | Our page, the text put in as it is | **Runs** |
| `/page` | Our page, the text escaped | Is shown as text |

Each defence covers a different mistake, which is why we use all of them:

1. **Escape** the text in the page. `<` becomes `&lt;`, so a browser shows it and does not read it as a tag. Template engines do this for you, until somebody marks the text as safe. A library that colours code creates HTML from the paste, so its output is a likely place for a hole.
2. **`text/plain`** for the raw text, always. Never let the author choose the type.
3. **`nosniff`.** Browsers sometimes look at the content and guess a type. With `X-Content-Type-Options: nosniff` the browser [uses the supplied Content-Type as-is](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/X-Content-Type-Options).
4. **`Content-Security-Policy: sandbox`.** Even if something is read as HTML, [scripts do not run](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/sandbox). Use it for raw texts. The page itself needs a policy that allows our own scripts and no others.
5. **A second domain** for raw texts. If all of the above fails, the script runs on `paste-raw.example`, where nobody is signed in and there are no cookies to use. A separate **registered** domain is stronger than `raw.paste.example`, because a page on a subdomain can set cookies for the parent. Google did this for its users' files, and [puts high-risk content on isolated origins](https://security.googleblog.com/2012/08/content-hosting-for-modern-web.html), most often `*.googleusercontent.com`.

A private paste cannot use a login on the second domain, since no cookie goes there. The page asks our API for a raw address with a signature that is valid for one minute, and the answer to it is `no-store`.

### When the text itself is the harm

- **Malware.** Programs fetch their next instructions from a raw address, because a well-known domain passes many filters. Raw downloads by thousands of machines with no page view are a sign. Limit them for each paste.
- **Phishing.** We never show a paste as a web page, so nobody can build a false login on our domain. Links in a paste can still point to one. Show them as text, or with a page in between that names the target.
- **Leaked secrets.** Authors paste passwords and keys by mistake. Many keys have a fixed form, such as a known prefix, so a check while saving can warn: "this looks like an access key. Save it all the same?" It costs a few milliseconds for each text, and it is the abuse check that helps the author.
- **Stolen data.** Lists of other people's accounts. You will get reports about them, and some come with a legal deadline.

**A takedown** must be a button, not a task for an engineer. In one transaction, a moderator sets `removed_at` and adds the hash of the text to `blocked_texts`:

```sql
BEGIN;
UPDATE pastes SET removed_at = now() WHERE code = $1;
INSERT INTO blocked_texts (text_hash)
SELECT text_hash FROM pastes WHERE code = $1
ON CONFLICT DO NOTHING;
COMMIT;
```

The view query returns `removed_at` as well, and the server answers 410. Copies end within 30 seconds, as for any deletion. The worker erases the text. Blocking the hash stops the same text from being pasted again a minute later, and one changed character gets around it, so it is a small help and not a wall. If the law asks you to keep evidence, copy it to a separate place with few keys **before** the worker runs.

Offer a report link on each page, and let it work without an account.

## Worked example: a log on a forum

At 12:00 somebody pastes a log of 10 MB with a life of ten minutes, and links to it from a popular forum. Within a minute 3,000 people a second open it. After compression it has about 2.4 MB. What happens?

**If the page contained the whole text**, 3,000 × 2.4 MB is 7.2 GB a second, or 58 Gbit/s. Over the ten minutes that makes 1.8 million views and 4.3 TB. At $0.085 for a gigabyte, **one free paste costs $367**. And each reader's browser would try to lay out ten megabytes of text.

**With the page as designed**, a view carries the first 256 KB, about 61 KB compressed.

1. **Bytes.** 1.8 million × 61 KB is 110 GB, about $9, and $1.80 for the requests.
2. **Our servers.** The CDN has, say, 300 locations. Each asks us once in 30 seconds, so 10 requests a second reach us in place of 3,000. That works only if a location sends **one** request when many readers arrive at once. CloudFront calls this [request collapsing](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/RequestAndResponseBehaviorCustomOrigin.html).
3. **The object store** gets the same 10 requests, for the first 100 KB of the object.

**The raw address** still gives out all 2.4 MB. A link straight to it brings the $367 back. So each paste gets an allowance, such as 50 GB a day. The CDN's logs show the bytes for each paste a few minutes late. Over the limit, the raw address answers 429 and asks for a sign-in, and the page goes on working. The worst case is then about $4 a day for one paste, plus those few minutes.

**At 12:09:45** something else begins. The time left is 15 seconds, so our answers say `max-age=15`, then 14, then less. With 1 second left, each location asks once a second. That is 300 requests a second, over our usual peak and well within three servers.

**At 12:10:00** every copy is stale, and 3,000 readers a second still arrive. All of them now get a 404. If our 404 said `no-store`, every one of those requests would reach **us**, and three servers answer 1,200 at our assumed 400 each. The paste would be cheap while it lives and expensive when it is dead. This is why a 404 may be kept for 5 seconds: 300 locations then ask 60 times a second in all.

One second remains, the last before the end. The time left is rounded down to 0, so the CDN may keep nothing and passes on what it gets, up to 3,000 requests. Request collapsing joins those that arrive together, and a few may wait a second or two. We accept that.

**Decision:** pages show 256 KB. Raw downloads have an allowance for each paste. A 404 may be kept for 5 seconds, a 5xx never. The three servers were enough, because the CDN carried the bytes.

## Extend the design

### What if a paste can be read only once?

"Burn after reading" suits a password for a colleague. It sounds like a flag. It is a race.

Two people open the link in the same moment. If the server first reads the text and then deletes it, both get it. Save this as `once.py`:

```python
import sqlite3
import tempfile
import threading
from pathlib import Path


def look_then_delete(db, both):
    row = db.execute("SELECT body FROM once WHERE code = 'k'"
                     ).fetchone()
    both.wait()                         # the unlucky moment
    db.execute("DELETE FROM once WHERE code = 'k'")
    return row


def delete_returning(db, both):
    both.wait()
    return db.execute("DELETE FROM once WHERE code = 'k' "
                      "RETURNING body").fetchone()


for take in look_then_delete, delete_returning:
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "once.db"
        db = sqlite3.connect(path, autocommit=True)
        db.execute("CREATE TABLE once (code TEXT PRIMARY KEY, body)")
        db.execute("INSERT INTO once VALUES ('k', 'the password')")
        both, got = threading.Barrier(2), []

        def reader():
            own = sqlite3.connect(path, autocommit=True, timeout=10)
            got.append(take(own, both))
            own.close()

        threads = [threading.Thread(target=reader) for _ in range(2)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        db.close()
        seen = sum(row is not None for row in got)
        print(f"{take.__name__:17} two readers, {seen} got the text")
```

```text
look_then_delete  two readers, 2 got the text
delete_returning  two readers, 1 got the text
```

**Taking and deleting must be one step.** In PostgreSQL it is the same statement:

```sql
DELETE FROM once WHERE code = $1 AND expires_at > now()
RETURNING body;
```

Then the design has to answer three more questions.

- **Who is the first reader?** Often not a person. Slack says of its link robot that it [fetches as little of the page as it can](https://api.slack.com/robots) to show a preview, and other chat programs, mail scanners and browsers that load pages in advance do the like. If the text comes with a `GET`, a robot burns it before the colleague clicks. So the `GET` shows a page with a button, "Show it once", and only the `POST` behind the button takes the text. RFC 9110 calls `GET` [safe](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.1): opening an address should not change anything.
- **What if the answer is lost?** The row is deleted, the connection breaks, and nobody has read the text. We can promise "at most once" or "at least once", [not both](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md). For a secret, at most once is right, and the author can send it again.
- **What about copies?** `no-store`, no CDN, and texts of up to 8 KB only, so that they are always in the row. A large text would be an object with its own life, and `DELETE ... RETURNING` cannot reach it. Backups still hold the row for 14 days. If that is too long, keep these pastes in a small database without backups, and say that a failure may lose them.

### What if authors want to edit?

Until now a text never changed, and much of the design leans on it. An edit in place would leave old copies in the CDN beside new ones, and a retry could overwrite a newer text. So keep texts unchangeable, and add **versions**:

```sql
CREATE TABLE versions (
  code       text NOT NULL REFERENCES pastes ON DELETE CASCADE,
  version    int  NOT NULL,
  body       bytea STORAGE EXTERNAL,
  object_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (code, version)
);
```

- `/CODE` shows the newest version, and `/CODE/3` always the third.
- Each version has an object key of its own, `keep/CODE/3`, and goes through the same pending row.
- **Two people edit at once.** Both started from version 3. The second to save must not silently replace the first. The client sends the version it began with, in `If-Match`, and the insert of version 4 can succeed only once, thanks to the primary key. The other gets `412 Precondition Failed` and sees both texts. This is [optimistic concurrency](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md).
- **Deleting means all versions.** Somebody who edits a password out of a paste thinks that it is gone, and it is in version 1. Say so next to the button, and offer "delete older versions".
- The cleaner must collect the objects of all versions before it deletes the row. With `ON DELETE CASCADE` alone, the keys vanish with the rows, and the objects become orphans.

### What if even we should not be able to read it?

With **end-to-end encryption** the browser of the author encrypts the text, and only the browser of the reader can open it. We store bytes that mean nothing to us. How does the reader get the key, without us seeing it? In the part of the link after `#`, the **fragment**. A browser keeps it to itself: [it is not used in the request](https://www.rfc-editor.org/rfc/rfc3986.html#section-3.5) that fetches the page.

Save this as `fragment.mjs` and run it with Node.js. The same calls work in a browser:

```javascript
const { subtle } = crypto;
const b64 = bytes => Buffer.from(bytes).toString('base64url');

// The author's browser
const key = await subtle.generateKey(
  { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
const iv = crypto.getRandomValues(new Uint8Array(12));
const text = 'DB_PASSWORD=correct horse battery staple';
const sealed = new Uint8Array(await subtle.encrypt(
  { name: 'AES-GCM', iv }, key, new TextEncoder().encode(text)));
const secret = b64(await subtle.exportKey('raw', key));
const link = new URL('https://paste.example/aZ3kP9xQm81TbR7y');
link.hash = secret;

// What a browser sends for this link, and what we store
console.log('request: GET', link.pathname + link.search);
console.log('stored: ', sealed.length, 'bytes for', text.length,
  'characters');
console.log('key in the link:', secret.length, 'characters');

// The reader's browser
async function open(bytes, fragment) {
  const raw = Buffer.from(fragment, 'base64url');
  const k = await subtle.importKey(
    'raw', raw, 'AES-GCM', false, ['decrypt']);
  return new TextDecoder().decode(
    await subtle.decrypt({ name: 'AES-GCM', iv }, k, bytes));
}
console.log('reader: ', await open(sealed, link.hash.slice(1)));
sealed[3] ^= 1;                        // we change one bit
await open(sealed, link.hash.slice(1))
  .catch(err => console.log('changed:', err.name));
```

```text
request: GET /aZ3kP9xQm81TbR7y
stored:  56 bytes for 40 characters
key in the link: 43 characters
reader:  DB_PASSWORD=correct horse battery staple
changed: OperationError
```

The 16 bytes more are a check value: when we change one bit of the stored text, opening it fails. AES-GCM encrypts and detects changes.

Look at what it takes away:

- No warning about leaked keys, no blocked texts, no view of a reported paste. A moderator can only trust the report or ask for the full link.
- No page made by our servers, no first 256 KB, no `curl` for reading. Encrypted bytes do not compress, so compress **before** encrypting.
- **The reader still trusts us.** Our page contains the program that decrypts, and a changed program could send the key home. It protects against a stolen database, a curious operator and a leaked backup. It does not protect against a pastebin that turns hostile.
- The whole secret is in the link. A chat program that stores the link stores the key.

So make it a choice for each paste, and say plainly what is lost. [Chat at a large scale](https://sanoy24.github.io/system-design-academy-site/design-messaging/index.md) meets the same problem with keys that belong to people and not to links.

## Other designs you will meet

**Everything in object storage, with only metadata in the database.** The usual drawing in articles. It is right when most texts are large, and simple to explain. Here all 10 million pastes a month would need the pending row, a view of 430 bytes would make two trips, and the bill for texts would be four times as high.

**Object first, then the row, and a job that lists the bucket.** Common, and correct: nothing is broken for readers. The job must read a list of all objects, millions of them, to find a few orphans. It must also be careful with uploads in progress. The pending row turns that search into one query on an index.

**A key-value store with a built-in time to live.** Stores such as DynamoDB or Cassandra can remove rows by themselves. That replaces half of the worker. Read what your store promises: the removal may come some time after the end, so the rule in the query is still needed. And someone must still delete the objects.

**Redis as the only store**, with an expiry on each key. Wonderful for ten-minute pastes: the end and the removal are one thing. But memory costs far more than disk, large values disturb the others, as you measured, and 120 million pastes live for ever.

**A write queue in front of the storage.** It smooths peaks. We have 12 writes a second, and a user who gets a link before the text is stored will share a link that does not work.

**Deduplication: the same text stored once**, under its hash. Two people paste the same log and share one object. It saves little for texts that are mostly unique, and now an object may be deleted only when its last paste ends, which needs counting. It belongs to [file storage](https://sanoy24.github.io/system-design-academy-site/design-file-storage/index.md).

**Texts served straight from the object store through the CDN.** The app server only gives out a signed address. It is the right answer for video. Here we would lose the first 256 KB and the 404 page, and a signature cannot be taken back when a paste is deleted.

## Questions a reviewer will ask

Answer each aloud before you open it.

<details><summary>Why not put all texts into object storage? It is made for this.</summary>

It would work. But the average hides that 94 of 100 pastes are under 8 KB. For those, the object store adds a second system to every save, a second trip to every view, and a price for each request that is higher than the price of the space. The database holds them easily. The large ones do go to object storage, because they are 72% of the compressed bytes and would make every backup and restore slower.

</details>

<details><summary>Your server dies right after it stored the object. Walk me through what happens.</summary>

The client gets a 502 and tries again with the same key. The insert finds the pending row, the server stores the same bytes at the same key again, marks the row as ready and answers 201. If the client never comes back, the row stays pending. No reader can see it. After an hour the cleaner finds it like any ended paste, and deletes the object and then the row.

</details>

<details><summary>A user set "ten minutes" and proves that somebody read the paste at minute eleven. Which bugs do you suspect?</summary>

First the caches: a minimum lifetime in the CDN, a `stale-if-error`, or a fixed `max-age` that ignores the end. Compare the request with our logs: if we did not answer it, a copy did. Then a query that lacks the condition, for example a new API for raw texts. Then the reader: a tab that was open since minute nine proves nothing.

</details>

<details><summary>Object storage has lifecycle rules. Why do you run your own cleaner?</summary>

The rules count in days and round up to midnight, so a ten-minute paste could stay for nearly two days. They also know nothing about rows, or about an author who deletes. We do use them, as a net: whatever the cleaner misses under `day/` is gone after about three days at the latest.

</details>

<details><summary>What happens to your design if pastes are 100 MB?</summary>

Almost all bytes are then large, and the time to receive one is minutes. I would let clients upload straight to the object store, in parts that can be repeated one by one, with a presigned URL for each. The pending row stays, with a longer hour. Checking the content moves after the upload, so there is a new state between "stored" and "ready". That is a file service, and [a different design](https://sanoy24.github.io/system-design-academy-site/design-file-storage/index.md).

</details>

<details><summary>What is the weakest point of your design?</summary>

The database. Everything asks it on every request, and it has one standby. When it fails, everything stops for a minute or two. I accept that because the target allows 43 minutes a month. The first thing I would add for a higher target is a replica for reading, and then I would have to deal with a deleted paste that is still readable from a replica that is behind. The second weak point is abuse: a pastebin that answers reports slowly gets blocked by networks and browsers, and no diagram shows that.

</details>

## Trade-offs

| Decision | Instead of | Because | Redesign when |
|---|---|---|---|
| Texts up to 8 KB in the row | All in objects, or all in rows | One transaction for 94%, restore in 12 minutes | The measured mix of sizes differs |
| Pending row, object, ready | Object first, then the row | Garbage has an address | Objects can be saved and recorded in one system |
| Upload through our servers | Presigned upload | 0.12 MB/s, and we check first | Bytes become the main load |
| One database with a standby | Replicas for reading | No copy that is behind | Reading must work 99.99% of the time |
| `max-age` of 30 s or the time left | Longer copies and a purge | The end is kept without any message | Most views are of a few popular pastes |
| Code of 16 characters | 7 | The link is the only lock | Never shorter |
| Rows deleted after the end | Keeping the code for ever | The code will not come back | Codes get short or are chosen by people |

And when is none of this needed? If texts are for one team, the chat program or the repository you already have can hold them. A table in an existing database with an `expires_at` and the rule in the query is a complete internal pastebin.

## In real systems

**Pastebin.com** has the features of our brief. Its FAQ says that a paste can be [512 kilobytes at most, and up to 10 megabytes for paying members](https://pastebin.com/faq). The smaller limit, it says, "prevents people from jamming our servers". Private pastes need an account.

**GitHub Gist** states the difference between unlisted and private as clearly as one can: [secret gists aren't private](https://docs.github.com/en/get-started/writing-on-github/editing-and-sharing-content-with-gists/creating-gists), and whoever finds the URL can read them. Its API [gives up to one megabyte of content for each file](https://docs.github.com/en/rest/gists/gists), marks the rest as `truncated`, and points to a raw address for all of it, the same idea as our 256 KB. The raw texts live on another domain, `gist.githubusercontent.com`. On 27 December 2026 we asked for one with `curl -I`. The answer had `Content-Type: text/plain; charset=utf-8`, `X-Content-Type-Options: nosniff`, a `Content-Security-Policy` with `default-src 'none'` and `sandbox`, and `Cache-Control: max-age=300`. All the defences of our raw address are there, and the copies live for five minutes. GitHub also [scans secret gists for partner secrets](https://docs.github.com/en/get-started/writing-on-github/editing-and-sharing-content-with-gists/creating-gists) and informs the company whose key was leaked.

**Google** moved its users' files to separate domains after years of trying to clean them. Its security team wrote in 2012 that there, [the "sandboxed" files pose virtually no threat to the applications themselves](https://security.googleblog.com/2012/08/content-hosting-for-modern-web.html). For private documents it moves the right to read from the cookie into the URL, like our signed raw address.

**PrivateBin** is an open-source pastebin where [the server has zero knowledge of stored data](https://github.com/PrivateBin/PrivateBin). The key is in the fragment, as in `fragment.mjs`, and it offers "burn after reading". Its own documentation adds the warning that a public link is a public paste, and advises a password on top.

**Mozilla** ran Firefox Send, encrypted file sharing with links that ended by themselves. In 2020 it took the service offline and then ended it: [some abusive users were beginning to use Send to ship malware and conduct spear phishing attacks](https://blog.mozilla.org/en/mozilla/update-on-firefox-send-and-firefox-notes/). The files could not be checked, by design, and the links came from a trusted name.

## Common mistakes

**Letting the cleaner decide when a paste ends.** The job stops one night, and every "ten minutes" paste is readable until somebody notices. Put the rule in every query that reads.

**A `max-age` that ignores the end.** A CDN with an hour shows a ten-minute paste for most of an hour after its end. Bound it by the time left.

**The row before the object, marked as finished.** Readers get a link to nothing. If the row comes first, it must say that it is not ready.

**Trusting the client's numbers and pace.** `Content-Length` may be missing or false, so count. One byte every few seconds holds a connection for hours, so set a deadline.

**Serving a paste as HTML, or on the main domain.** One hostile paste then acts as the reader.

**Calling an unlisted paste private.** People then paste what they should not.

**Restoring the database and forgetting the deletions.** Texts that authors deleted come back to life.

## Exercises

### 1. Another mix

A new customer sends logs only: 1 million pastes a month, all of about 500 KB, 119 KB after gzip, each kept for 30 days and viewed twice. Should these texts be in the row or in object storage? Work out how much data is alive, what the requests cost, and the price of the storage at $0.23 and $0.023 for a gigabyte.

<details><summary>Solution</summary>

Alive: 1 million × 119 KB = 119 GB. In the database that is 119 × 0.23 = $27 a month, and the restore gets 10 minutes longer. In object storage it is 119 × 0.023 = $2.70, plus 1 million `PUT` at $5 and 2 million `GET` at $0.80, so $8.50 in all.

Object storage wins on both counts. For large texts the price for each request disappears beside the price of the space. For our small ones it was the other way round, which is the whole reason for a threshold.

</details>

### 2. The cheaper class

Large pastes that live for ever: 7.2 million objects after five years, 242 GB. Standard-IA costs $0.0125 for a gigabyte in place of $0.023, but charges each object as if it had at least 128 KB. Moving an object costs $0.01 for a thousand. Is it worth it?

<details><summary>Solution</summary>

Now: 242 × 0.023 = $5.57 a month. In the other class, 7.2 million × 128 KB (131,072 bytes) are charged as 944 GB, so 944 × 0.0125 = $11.80 a month, plus $72 once for moving them. Reading would cost extra as well.

It would double the bill. The average object here has 34 KB. Cheaper classes are for large objects. Always multiply by the minimum size.

</details>

### 3. Take out a condition

In `save.py`, remove ` AND expires_at > ?` and its value `self.now` from `finish`. Predict the two lines "finish accepted" and "reader". What would the author see, and what would the reader see a second later?

<details><summary>Solution</summary>

It prints `finish accepted: True` and `reader: BROKEN`. The row was still there, because the cleaner had only deleted the object. `finish` made it ready with a new end. Now the cleaner's second statement does not match any more, since the end lies in the future, and so the row stays for a day, pointing to nothing.

The author was told "saved". The condition costs nothing and closes the gap, because both sides ask the same row and the same clock.

</details>

### 4. Ten seconds more

Somebody proposes to add Redis for small texts with a lifetime of 60 seconds, "it is only a minute". Which promises of this chapter break? Repair the proposal without giving up Redis.

<details><summary>Solution</summary>

Two. **The end:** an entry stored at 12:09:50 is served until 12:10:50. **The deletion:** up to 60 seconds in Redis, and then up to 30 more in the CDN and the browser, so 90 seconds, which is over a minute.

Repair the first with the time: store `expires_at` in the value, compare it on each read, and set `EXPIREAT` to the smaller of "in 60 seconds" and the end. Repair the second by shortening the entry to 20 seconds, which gives 50 in total, or by replacing the entry with "deleted" when an author deletes, [as the shortener does](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#keep-the-caches-honest). The second way needs a repair job for the moment when Redis does not answer. That is the price of the extra copy.

</details>

### 5. Design a guest mode

The product manager wants pastes without an account. Which parts change? Think of deleting, idempotency, limits, private pastes and abuse.

<details><summary>Solution</summary>

**Deleting:** there is no owner to check. Give the author a second random value with the answer, a deletion key, and store only its hash. **Idempotency:** the key was unique for each owner. Let the client send a random value of 128 bits, and make that unique by itself. **Limits:** for each network address in place of each account. A school or an office shares one, so the limit must be higher and protects less. Allow guests less: 512 KB, and at most 30 days, so that nothing they send stays for ever. **Private pastes:** impossible, since there is nobody to compare the reader with. **Abuse:** blocking an account no longer works, so expect more of it, show a puzzle when a network sends many pastes, and check new pastes more strictly.

</details>

## Check your understanding

```quiz
? A server stores a large text in object storage and dies before it writes anything to the database. What is the lasting problem?
% Scenario
- Readers get a broken link :: No link was ever given out, and no row exists. Readers notice nothing.
+ No row mentions the object, so no cleaner finds it :: Yes. It stays, and is paid for, until somebody compares the whole store with the database.
- The next upload of the same text fails :: It gets a new code and a new key, and works.
- The database is locked until the server returns :: Nothing was written there, so nothing is locked.
@ two systems

? Why does the cleaner delete the object before the row, when many designs do it the other way round?
+ Only the row knows where the object is :: Yes. After a crash in between, the row leads the next run to the same object. Readers are refused already.
- The object store is slower, so it should start first :: The order is about what a crash leaves behind, not about speed.
- Deleting the row first is not possible while the object exists :: The database knows nothing about the object, and would allow it.
- Objects cost more than rows, so they go first :: A few seconds of storage cost nothing.
@ two systems

? A paste with a life of ten minutes has 12 seconds left. The CDN asks for it. Which header keeps the promise?
- `Cache-Control: max-age=30`, as for every other paste :: Copies would be shown for up to 18 seconds after the end.
- `Cache-Control: no-cache, max-age=600` :: `no-cache` makes every cache ask each time, so the 600 means nothing, and the CDN no longer helps.
+ `Cache-Control: public, max-age=12, must-revalidate` :: Yes. No copy is fresh after the end, and a stale one may not be used in an emergency.
- `Expires` with the time of the last deploy :: That is in the past, so nothing would be cached, and it says nothing about this paste.
@ expiry

? Your pastebin caches for 30 seconds in Redis, then 30 in the CDN, each counted from the moment it stored the text. The browser keeps nothing. How long can a deleted paste be read?
% Debugging
! Take the worst moment for each store to be filled.
- 30 seconds, because both started together :: They do not start together. The CDN may ask Redis in its last second.
+ Up to 60 seconds :: Yes. The CDN copies an entry that is 30 seconds old, and keeps it for 30 more.
- 15 seconds on average, so 15 is the promise :: A promise is about the worst case, not the average.
- Until the CDN is purged by hand :: Its copy ends by itself after 30 seconds.
@ caches

? Four of five pastes are under 1 KB, and a colleague wants all of them in object storage because a gigabyte is ten times cheaper there. What do you answer?
% Design challenge
- Yes, storage is what a pastebin pays for :: The space for small texts is a tiny part of the bill.
- Yes, but only if the bucket has versioning :: Versioning keeps deleted texts and does not change the price of a request.
- Object storage cannot hold objects under 1 KB :: It can. It is only a poor bargain.
+ For small objects, requests cost more than space :: Yes. And each save would need two systems, where one insert is enough.
@ storage

? Uploads have a timeout of 10 seconds between two reads, and yet some connections stay open for hours. What is missing?
% Debugging
- A larger buffer in the app server :: It would hold more bytes, not shorten the wait.
- A check of `Content-Length` :: The client can announce an honest length and send it very slowly.
+ A deadline for the whole upload :: Yes. One byte every nine seconds never triggers the pause limit.
- A shorter timeout of 5 seconds between reads :: Then the client sends a byte every four seconds.
@ uploads

? A "read once" paste is always already burned when the colleague opens it from the chat. What is the most likely cause?
% Scenario
+ The chat program opened the link to make a preview :: Yes. Show a page with a button on GET, and give out the text only on POST.
- Two servers deleted it at the same moment :: Then one of them would still have given out the text to somebody.
- The colleague's browser has a cached 404 :: Nobody had opened the address in that browser before.
- The code is too short and was guessed :: With 16 characters that will not happen in anybody's lifetime.
@ read once

? After a mistake you restore the database to its state of two hours ago. The object store was not touched. Name two groups of pastes that need attention, and say what you do.
% Scenario
! Which pastes did authors change in those two hours?
= Pastes that authors deleted in the two hours are alive again in the restored rows. Replay the log of deletions, which is kept outside the database, before traffic is let in. Pastes that were saved in the two hours have lost their rows, so their objects are orphans: the lifecycle rules and the monthly check remove them, and their authors must be told. Pastes that ended in the meantime need nothing, because the query compares the end with the current time.
@ restore

? Why may this design delete the row of an ended paste, while the URL shortener had to keep every code for ever?
= The shortener's codes have 7 characters, so with billions given out, a random draw regularly hits an old one. An old link would then lead to a stranger's page. With 16 characters the chance that a code is drawn again is about 1 in 10^20 for each draw. In addition, the pastebin answers 404 for ended and unknown pastes alike, so it has nothing to remember.
@ codes
```

## Summary

- **Look at the mix, not at the average.** 6% of the pastes hold 79% of the bytes. Small texts belong in the **row**, large ones in **object storage**, and the threshold trades restore time against the number of pastes that need two systems.
- Two systems share no transaction, so choose what a crash leaves behind. A **pending row** gives garbage an address. The commit checks that its time is not over, and a **grace period** protects slow uploads.
- One column, "may be destroyed after", serves abandoned uploads, ended pastes and deleted ones. One **cleaner** does the work: object first, row last.
- **Refuse at once, destroy later.** The rule is in the query. Lifecycle rules count in days and are only a net.
- A copy must not outlive the original: `max-age` is the smaller of 30 seconds and the **time left**, counted once for all caches.
- An **unlisted** link is as secret as its code is long, 16 characters here. **Private** means that somebody checks who is asking.
- A stranger's text is **escaped**, sent as `text/plain` with `nosniff` and a sandbox, and served from **another domain**. Taking it down is part of the product.
- **Leave out what no number asks for.** 231 views a second need no Redis and no replicas.

One defence came up again and again and was never built: a limit on how much one customer may do, for pastes, bytes and wrong guesses. For one service it is a few lines. What if hundreds of servers must agree on the count, and may add only two milliseconds to each request? That is [the rate limiter](https://sanoy24.github.io/system-design-academy-site/design-rate-limiter/index.md).

## Mastery checklist

```checklist
I can explain why an average size is not enough, and choose a threshold between row and object with numbers.
I can compare the price of space and the price of requests, and say when each one decides.
I can name what a crash leaves behind after each write, for three orders of writing to two systems.
I can write the statement that finishes an upload so that it cannot collide with the cleaner.
I can say exactly when a paste stops being readable, and list every place where its text still exists.
I can calculate how long a copy can be shown when several caches each have a lifetime.
I can choose a code length from the number of pastes and the speed of a guesser.
I can name five defences for showing a stranger's text, and the mistake that each one covers.
I can say what needs to be done after a restore, before readers are let in.
I can build "read once" so that neither two readers nor a preview robot break it.
I can explain what a key in the URL fragment protects against, and what it does not.
I can say why this design has no Redis, and what would make me add one.
```
