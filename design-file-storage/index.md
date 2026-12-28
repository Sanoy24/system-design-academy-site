# Design: File Storage and Sync

> A complete file sync design: blocks and deduplication, a journal with cursors, conflicts without loss, safe deletion, shards for five billion files.

Source: https://sanoy24.github.io/system-design-academy-site/design-file-storage/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Send only the blocks that changed, and let every device compare itself with one journal. Then a lost notice costs time, never a change.

Mira edits a report on her laptop, on a train without a network. At home, her desktop still has the old report, and she changes a paragraph there too. In the evening both machines come online. She expects one folder that is right everywhere. What should she find?

Behind the first question wait three more. She changes one page of a 2 GB file: must 2 GB travel again? Her holiday film lies in two folders and is stored once: when may its bytes be destroyed? And one bad morning a virus rewrites every file on the laptop. A good sync service copies the damage to all her devices within seconds.

A program that copies files is an evening's work. Most of this chapter is about not losing anything: not in a conflict, not in a crash, and not in the job that cleans up at night. You follow [the method](https://sanoy24.github.io/system-design-academy-site/requirements/index.md) from the first question to the bill, and the finished system is a map that you can use and break.

## What you will learn

By the end of this chapter you should be able to:

- Cut files into **blocks**, and explain with numbers when fixed blocks are enough and when **content-defined chunking** pays.
- Build sync from a **journal** and a **cursor**, so that a lost notice costs time and never a change.
- Settle a conflict between two devices without losing what either person wrote.
- Destroy shared bytes safely, and show the exact order of events in which a simple cleaner loses a file.
- Say why **deduplication** should stop at the folder, what that costs, and what it has to do with secrets.
- Estimate rows, shards, traffic and price for five billion files, and find the lines that dominate.
- Bring back a folder after a mass delete, and a database after a restore, when devices know more than the server.
- Defend the design against the usual questions, and say what would make you change it.

You need [object storage](https://sanoy24.github.io/system-design-academy-site/object-storage/index.md), [conflicts](https://sanoy24.github.io/system-design-academy-site/conflicts-crdts/index.md) and [the pastebin](https://sanoy24.github.io/system-design-academy-site/design-pastebin/index.md). When an older idea returns, this chapter says in a sentence what it is.

## Start with a shared binder

Two sisters keep a binder of recipes, each a copy in her own kitchen. They agree on a method. Every change goes on a numbered list at their mother's house: "41: page 12 is new. 42: page 7 is gone." Each sister remembers the last number that she has copied. When she calls, she asks one question: "What came after 41?"

The mother also rings them when there is something new. If nobody answers, nothing is lost, because the list is still there. The call only saves time.

If both sisters rewrite page 12 on the same day, the mother accepts the first. She tells the second: "you started from the old page 12." The second sister keeps her page as "page 12, Anna's copy", and later somebody with taste decides.

The comparison is weak in one place. A page is thrown away once. In our service, one page may belong to many binders of the same family, and a machine throws it away while others are asking for it. That is where files get lost, and it gets a section of its own.

## Your turn first

You learn design by deciding, and a finished answer hides the decisions. Take 30 to 45 minutes with the problem below before you read on. Then compare: a different answer with a good reason is worth more than the same answer without one.

*Try this design yourself first: https://sanoy24.github.io/system-design-academy-site/design/#file-storage*

## Understand the problem

The request is: "People keep a folder of files on several devices. A change on one device appears on the others, also after a week without a network." The brief adds the numbers.

| Question | Answer we assume | What it changes |
|---|---|---|
| How much is there? | 1 million people, 5,000 files each, 2 MB on average | 10 PB: the bytes cannot live in a database |
| How much changes? | 10 million files a day. The largest file is 50 GB | An upload must survive a broken connection |
| How many devices listen? | 1 million at the same moment | Asking every few seconds is too expensive |
| How fast must a change arrive? | A device that is online learns of it within 5 seconds | Something must tell the devices |
| How long may a device be away? | A week for sure. Up to 30 days without a full comparison | A list of changes that is kept |
| Two people change one file? | Both texts survive. No merging | A rule for conflicts, and a visible second file |
| Do people share? | Yes, whole folders | Rights belong to the folder |
| Can a deletion be undone? | For 30 days, and old versions too | Bytes outlive the file, and a cleaner must come |
| May we read the files? | Yes, but no stranger may learn anything | Care with deduplication |

**What it does:** keep files in step, share folders, keep old versions for 30 days, bring them back.

**What it must hold to:**

- **No loss.** What a device was told is stored stays stored. This comes before everything else.
- A commit works in 99.9% of all minutes. If the service is away, people go on working on their own disks. That makes this target lower than for [a link shortener](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md).
- Nobody sees half a file.

**What it does not do:** two people typing in one document at the same time. That needs [a data type that merges](https://sanoy24.github.io/system-design-academy-site/conflicts-crdts/index.md#text), and a file is only a row of bytes to us.

Some words for the rest of the chapter. A **folder** is the unit that is shared and synced: the private files of one person are one folder, and a shared folder is another. A **block** is a piece of a file. A **version** is one content of a file, written as a list of blocks.

## Estimate the size

Save this as `capacity.py`. The bytes for each row are measured on PostgreSQL [further down](https://sanoy24.github.io/system-design-academy-site/design-file-storage/index.md#measure-the-tables). What is assumed is marked.

```python
DAY = 86_400
MB, GB, TB, PB = 10**6, 10**9, 10**12, 10**15
BLOCK = 4 * 2**20                  # 4 MB, counted as programs do
PEAK = 3                           # assumed: peak over average

people, files, size = 1e6, 1e6 * 5000, 2 * MB
changes = 10e6                     # a day
online = 1e6                       # devices at the same moment
folders = 3                        # assumed, for each device

print(f"files          {files / 1e9:.0f} billion, "
      f"{files * size / PB:.0f} PB")
print(f"changes        {changes / DAY:,.0f}/s average, "
      f"{changes / DAY * PEAK:,.0f}/s peak")
sent = changes * size
print(f"new bytes      {sent / TB:.0f} TB a day, "
      f"{sent * PEAK / DAY * 8 / 1e9:.1f} Gbit/s at the peak")

blocks = files + files * size / BLOCK
print(f"blocks         at most {blocks / 1e9:.1f} billion")
big = 50 * 2**30 // BLOCK
print(f"a 50 GB file   {big:,} blocks, "
      f"{big * 67 / 1e6:.2f} MB of hashes in JSON")

# Bytes in PostgreSQL, measured with size.sql
each = {"files": files * 256, "versions": (files + 30 * 5e6) * 187,
        "blocks": blocks / 1.48 * 351, "journal": 30 * changes * 275}
for name, n in each.items():
    print(f"  {name:13}{n / TB:.2f} TB")
total = sum(each.values())
print(f"database       {total / TB:.1f} TB, on 12 shards "
      f"{total / 12 / GB:.0f} GB each")
print(f"  restoring it at 200 MB/s: one machine "
      f"{total / 200e6 / 3600:.1f} h, a shard "
      f"{total / 12 / 200e6 / 60:.0f} min")

polls = online * folders / 600
print(f"10-minute questions {polls:,.0f}/s")
flow = 3 * changes / DAY * PEAK    # missing, confirm, changes
back = 2 * changes / DAY * PEAK    # one other device: changes, read
print(f"API requests at the peak {polls + flow + back:,.0f}/s")
print(f"notifiers      {online / 50_000:.0f} at 50,000 each, "
      f"{online / 50_000 * 1.5:.0f} to survive a zone")

old = 30 * 5e6 * size              # assumed: half of the changes
gone = 30 * 5e6 * size             # assumed: as many deleted as added
twin = 0.05 * files * size         # assumed: 5% found twice
print(f"stored         {(files * size + old + gone - twin) / PB:.1f}"
      f" PB: 10 + {old / PB:.1f} old + {gone / PB:.1f} deleted "
      f"- {twin / PB:.1f} found twice")
```

```text
files          5 billion, 10 PB
changes        116/s average, 347/s peak
new bytes      20 TB a day, 5.6 Gbit/s at the peak
blocks         at most 7.4 billion
a 50 GB file   12,800 blocks, 0.86 MB of hashes in JSON
  files        1.28 TB
  versions     0.96 TB
  blocks       1.75 TB
  journal      0.08 TB
database       4.1 TB, on 12 shards 340 GB each
  restoring it at 200 MB/s: one machine 5.7 h, a shard 28 min
10-minute questions 5,000/s
API requests at the peak 6,736/s
notifiers      20 at 50,000 each, 30 to survive a zone
stored         10.1 PB: 10 + 0.3 old + 0.3 deleted - 0.5 found twice
```

Read it as a designer:

- **The commits are few.** 347 a second at the peak is work for one database. The bytes are not: 5.6 Gbit/s come in, and more goes out. So the bytes take another road than the facts about them.
- **The number of rows decides the database.** 4.1 TB fits on one large machine, but restoring it takes 5.7 hours. We want a restore within half an hour, and that needs 12 shards. **We split because of the size, not because of the load.**
- **Nearly all questions come from devices that have nothing new.** 5,000 a second ask "is there anything after 41?" The commits cause only 1,700.
- **The bound on blocks needs no guess about file sizes.** Each file has one last, partly filled block, and the full ones cannot be more than 10 PB / 4 MB. So 5 billion + 2.4 billion is the most there can be.
- **Stored bytes are not logical bytes.** Old versions and deleted files add, blocks that are found twice subtract. Here they nearly cancel, because of numbers that we assumed. Measure yours: a folder of virtual machines that change daily looks very different.

One line deserves a second look. A person changes one page of a 2 GB file. In blocks of 4 MB, one or two blocks travel. At 20 Mbit/s that is 2 to 3 seconds. The whole file would take over 13 minutes.

## Define the API

Every path starts with `/v1/folders/{folder}`. A device sends its own token, and every request first checks that its owner may see this folder. If not, the answer is 404, so that nobody can test which folders exist.

**1. Which blocks are missing?** The device cuts the file, computes the SHA-256 hash of each block, and asks:

```http
POST /v1/folders/812/blocks/missing HTTP/1.1
Authorization: Bearer ...
Content-Type: application/json

{"blocks": [{"hash": "3e23e816...", "size": 4194304},
            {"hash": "2e7d2c03...", "size": 1200000}]}
```

```http
HTTP/1.1 200 OK

{"missing": [{"hash": "2e7d2c03...",
  "url": "https://blocks.example/812/2e7d2c03.../5f0c?X-Amz-...",
  "headers": {"x-amz-checksum-sha256": "Ln0sA6lQeu...",
              "content-length": "1200000"}}]}
```

At most 1,000 blocks in one question. Each missing block gets a row in state `pending` and a **presigned URL**: an address with a signature that allows this one upload for an hour. The signature covers the length and the checksum, so the address is good for exactly these bytes.

**2. Send each missing block** with `PUT` to its address, straight to object storage. Our servers never see it. Wrong bytes are refused there with a 400.

**3. Say what has arrived:**

```http
POST /v1/folders/812/blocks/confirm HTTP/1.1

{"hashes": ["2e7d2c03..."]}
```

The server does not believe the device. It asks object storage about each object, and then sets the row to `ready`. The answer is 200 with the hashes that are ready.

**4. Commit the change.** Only now does the folder change:

```http
POST /v1/folders/812/changes HTTP/1.1

{"change_id": "0b9a5a1e-6f0b-4d0e-9d57-6a1f0c2b7e11",
 "op": "put", "file_id": 7000001, "path": "Plans/Report.txt",
 "base_version": 4, "blocks": ["3e23e816...", "2e7d2c03..."]}
```

```http
HTTP/1.1 201 Created

{"seq": 42, "version": 5}
```

`base_version` says which version the person had on the screen. `change_id` is drawn by the device: if the answer gets lost, it sends the same request again, and gets **200** with the first result. `file_id` is drawn by the device too, for a new file, as a large random number. It stays the same when a file is renamed. `op` can also be `move` or `delete`, and neither needs any blocks.

**5. What is new?**

```http
GET /v1/folders/812/changes?after=41 HTTP/1.1
```

```http
HTTP/1.1 200 OK

{"changes": [{"seq": 42, "op": "put", "file_id": 7000001,
   "path": "Plans/Report.txt", "version": 5, "size": 5394304,
   "blocks": ["3e23e816...", "2e7d2c03..."]}],
 "next": 42, "more": false}
```

**6. Get the bytes.** `POST /blocks/read` with a list of hashes answers with presigned `GET` addresses, valid for 15 minutes. It accepts only hashes that this folder has. The device asks only for blocks that it does not have already.

**7. Be told.** `GET /v1/events` stays open, as [Server-Sent Events](https://sanoy24.github.io/system-design-academy-site/realtime/index.md#server-sent-events): one HTTP answer that never ends, and into which the server writes a line when there is news. The line says only `{"folder": 812, "seq": 42}`.

| Answer | Meaning | What the device does |
|---|---|---|
| 401 | Token not valid | Sign in again |
| 403 `over_quota` | The folder is full | Tell the person. Keep the file on this device |
| 404 | No such folder for you | Stop syncing it. **Do not delete the local files** |
| 409 `conflict` | `base_version` is old, or the path is taken | Read the changes, then settle it |
| 410 `cursor_too_old` | The journal no longer reaches back so far | Take the full listing with `GET /files`, and compare |
| 422 `blocks_missing` | A named block is not `ready` | Ask again for the listed blocks, send, commit again |
| 429, 503 | Too much, or the database is away | Wait with [a growing, random pause](https://sanoy24.github.io/system-design-academy-site/containing-failure/index.md), and repeat with the same `change_id` |

A 50 GB file fits through this API without a special case. It has 12,800 blocks: 13 questions of 1,000, 12,800 uploads of which each can be repeated alone, and one commit of 0.86 MB. This is why we do not use [multipart upload](https://sanoy24.github.io/system-design-academy-site/object-storage/index.md#multipart-upload-and-range-reads): our blocks already are the parts.

But look at the times. On a line with 10 Mbit/s, 1,000 blocks take 56 minutes, and the addresses live an hour. So a device asks for only as many blocks as it can send in about ten minutes. And the whole file takes 12 hours. On a slower line it takes days, and [the cleaner](https://sanoy24.github.io/system-design-academy-site/design-file-storage/index.md#slow-uploads) must know that.

## Hard decision 1: how to cut a file

Cutting gives three things: a broken upload goes on where it stopped, a small change sends little, and equal pieces are stored once. The last is **deduplication**. The name of a block is the hash of its bytes, so equal bytes have equal names, and "do we have this already?" is a lookup.

### Fixed blocks

The simple way is to cut every 4 MB. Now change one letter in the middle of a large file. One block has a new hash, all others are the same. Good.

Then put one letter **in front** of the first. Every byte moves one place to the right. The first block now ends one byte earlier in the old text, the second starts one byte earlier, and so on. No block is what it was, and every hash is new. The whole file travels, for one letter.

### Cut where the content says so

**Content-defined chunking** chooses the cuts by looking at the bytes, not at the position:

1. Slide a small window over the file, for example the last 64 bytes, and compute a number from what is in it.
2. If the number has a rare property, such as "the first 16 bits are all zero", cut here. For random data that happens once in 2^16 = 65,536 places, so pieces are 64 KB on average.
3. Do not cut before a smallest size, and always cut at a largest size. Otherwise some data gives a million tiny pieces, and other data none.

The number must be cheap, because it is computed at every byte. A **rolling hash** makes the next value from the last one, without reading the window again. The one in the program is called Gear: double the number, and add a random value that belongs to the new byte. Each doubling pushes older bytes to the left, and after 64 doublings a byte has left the 64-bit number for good. So the number depends on the last 64 bytes and nothing else.

Now put a letter in front again. The first piece becomes one byte longer, because its end is defined by 64 bytes that are still the same. Every later cut is also still at the same content. **One piece is new, and the rest of the file is recognised.**

```text
             before               one letter in front   new pieces
fixed        abcd|efgh|ijkl|m     !abc|defg|hijk|lm     all four
by content   abcd|efghi|jklm      !abcd|efghi|jklm      only the first
```

In this example the content says "cut after d, and after i". None of the fixed pieces is left. Of the others, `efghi` and `jklm` are still there.

### Measure both

`chunks.py` compares the two on the same files. To be quick it uses pieces of 64 KB in files of a few megabytes. Read it as 4 MB in files of a few hundred. It takes about 15 seconds, because Python looks at every byte.

```python
import gzip
import hashlib
import os
import random
import sqlite3
import tempfile

KB = 1024
SIZE = 64 * KB                 # a fixed block, and the average chunk
LEAST, MOST = 16 * KB, 256 * KB
rng = random.Random(5)
GEAR = [rng.getrandbits(64) for _ in range(256)]


def fixed(data):
    return [data[i:i + SIZE] for i in range(0, len(data), SIZE)]


def by_content(data):
    pieces, start, h = [], 0, 0
    for i, byte in enumerate(data):
        h = (h << 1) + GEAR[byte] & (1 << 64) - 1
        if (i - start >= LEAST and h >> 48 == 0) or i - start >= MOST:
            pieces.append(data[start:i + 1])
            start, h = i + 1, 0
    return pieces + [data[start:]]


def sent(cut, old, new):
    known = {hashlib.sha256(p).digest() for p in cut(old)}
    fresh = {p for p in cut(new)
             if hashlib.sha256(p).digest() not in known}
    return sum(map(len, fresh)) / len(new)


def show(title, cases):
    print(f"{title:34}{'fixed':>8}{'by content':>12}")
    for name, old, new in cases:
        a, b = sent(fixed, old, new), sent(by_content, old, new)
        print(f"  {name:32}{a:8.1%}{b:12.1%}")


def database(changed):
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, "shop.db")
        db = sqlite3.connect(path)
        db.execute("CREATE TABLE orders (id INTEGER PRIMARY KEY, "
                   "note TEXT, state TEXT)")
        rows = random.Random(1)
        db.executemany("INSERT INTO orders VALUES (?, ?, 'new')", (
            (n, rows.randbytes(60).hex()) for n in range(28_000)))
        if changed:
            db.execute("UPDATE orders SET state = 'old' "
                       "WHERE id = 14000")
        db.commit()
        db.close()
        with open(path, "rb") as file:
            return file.read()


data = rng.randbytes(4096 * KB)
half = len(data) // 2
print("Pieces of the new version that must be sent")
show("4 MB of random bytes", [
    ("100 bytes changed in place", data,
     data[:half] + bytes(100) + data[half + 100:]),
    ("100 bytes added at the end", data, data + bytes(100)),
    ("1 byte put in at the front", data, b"!" + data),
    ("100 bytes taken out, middle", data,
     data[:half] + data[half + 100:])])

lines = [f"{n:06} {rng.choice(['ok', 'slow', 'failed'])} "
         f"{rng.getrandbits(64):016x} {rng.getrandbits(64):016x}\n"
         for n in range(90_000)]
old = "".join(lines).encode()
new = "".join(lines[:9] + ["a new line\n"] + lines[9:]).encode()
show("Files as programs write them", [
    ("text, one line added near the top", old, new),
    ("the same text, compressed", gzip.compress(old, mtime=0),
     gzip.compress(new, mtime=0)),
    ("SQLite database, one row changed", database(0), database(1))])
```

The numbers of the database row can vary slightly with your version of SQLite:

```text
Pieces of the new version that must be sent
4 MB of random bytes                 fixed  by content
  100 bytes changed in place          1.6%        1.2%
  100 bytes added at the end          0.0%        0.5%
  1 byte put in at the front        100.0%        1.8%
  100 bytes taken out, middle        50.0%        1.2%
Files as programs write them         fixed  by content
  text, one line added near the top  100.0%        2.4%
  the same text, compressed         100.0%      100.0%
  SQLite database, one row changed    1.7%        1.8%
```

The first half is the theory. In place, both are good. After one byte in front, fixed blocks send everything and the other 1.8%.

The second half is more useful, because it shows how programs really write files:

- **Plain text with a new line near the top**: the case for content-defined chunking.
- **The same text, compressed**: neither helps. After the changed line the compressed bytes are all different. Modern documents (`.docx`, `.xlsx`), photos, music and films are compressed formats.
- **A database**: it changes pages in place. Fixed blocks are just as good.

### Why fixed blocks fit here, and where they do not

We take **fixed blocks of 4 MB**. The honest reasons:

1. **Most files are smaller than one block.** The average is 2 MB. A file of 2 MB is one piece in both methods, and one changed letter sends all of it in both.
2. **Large files are mostly films, archives and disk images.** They are never changed, or changed in place.
3. **It is simple on every device.** Position times 4 MB is the place of a block, so blocks can be hashed, sent and written in parallel. With the other method, clients for five systems must agree on the same table of random numbers for ever: one difference, and nothing is recognised.

What does it cost? Somebody who edits the tags at the start of a 700 MB recording sends 700 MB. Smaller blocks do not help against that, and blocks of 1 MB would mean up to 14.5 billion rows.

Choose content-defined chunking when bytes are **often inserted in large, uncompressed streams**: backups that pack a whole disk into one stream, source trees in one archive, large logs and exports. That is why backup programs use it. [Restic](https://restic.net/blog/2015-09-12/restic-foundation1-cdc/) cuts with a window of 64 bytes, as here. The speed is not an argument against it any more: the authors of [FastCDC](https://www.usenix.org/system/files/conference/atc16/atc16-paper-xia.pdf) report about ten times the speed of the classic method.

**How would you know that you were wrong?** For a sample of large files that change, let the device compute both, and report how many bytes the other method would have sent. Decide with that number, not with a feeling.

There is a third way, for a file that both sides have: a **delta**. The device compares the new block with the old one, and sends only the difference. Dropbox described using [compression and rsync](https://dropbox.tech/infrastructure/streaming-file-synchronization) for that. But then a server must read the old block and build the new one, so bytes go through our machines again.

### Stop at the folder

Equal blocks could be shared by everybody. A popular film would be stored once for all. We share only **inside one folder**, for two reasons.

**The question leaks.** "Is this block missing?" is a question about other people's data. An employee wants to know what salary a colleague was offered. They take the standard letter of the company, fill in 60,000, and ask. Missing. 61,000. Missing. 62,000: not missing. No access was broken, and they know the number. This is a **side channel**: information that leaks through the behaviour of a system. An early paper on it is by Harnik, Pinkas and Shulman-Peleg, from 2010, and [the study in the next paragraph](https://www.usenix.org/legacy/event/sec11/tech/full_papers/Mulazzani6-24-11.pdf) describes it: they "propose a randomized threshold", so that one answer proves less.

**The hash becomes a key.** If naming a hash is enough to add a block to my folder, then whoever learns the hash gets the bytes. In 2011 researchers changed the Dropbox client of that time so that it reported a hash of their choice, and [the server linked the file to their account](https://www.usenix.org/legacy/event/sec11/tech/full_papers/Mulazzani6-24-11.pdf). The attack was "undetectable for the Dropbox server". A public tool did [the same with lists of hashes](https://github.com/driverdan/dropship): "Instantly transfer files between Dropbox accounts using only their hashes."

There are repairs. The server can always ask for the bytes, which closes both holes and saves disk but no traffic. Or the client proves that it has the whole file. Inside one folder the question does not arise: everybody who may ask may read all of it anyway.

**What does the folder cost us?** A study of 857 computers at Microsoft found that [grouping file systems together](https://www.usenix.org/legacy/event/fast11/tech/full_papers/Meyer.pdf) saves more than any choice of cutting method. So the price is real. But there the savings were "concentrated in files containing program binaries", which are not what people keep in a synced folder. `cost.py` [below](https://sanoy24.github.io/system-design-academy-site/design-file-storage/index.md#what-it-costs) puts the price at $19,753 a month for each 10% that sharing between people would save. We pay it. It also keeps everything about a block on the shard of its folder.

## Hard decision 2: how devices stay in step

### A journal and a cursor

Each folder has a **journal**: a list of its changes, numbered 1, 2, 3, without gaps. A device keeps one number for each folder, its **cursor**: the last change that it has applied. Sync is then one question, "what came after my cursor?"

A device that slept for a week and one that slept for a second ask the same question. No server has to remember who has what. And a device that crashes in the middle asks again from the same number.

The numbers must become visible **in order**. Suppose change 42 is stored a moment before 41. A device asks, gets 42, and sets its cursor to 42. Then 41 appears, and this device never asks for it. Counters such as a database sequence allow exactly that, because they give out numbers before the transaction ends. So the commit locks the row of the folder first, takes the next number from it, and holds the lock to the end. Two commits in one folder wait for each other. That limits one folder to perhaps a few hundred commits a second, and different folders do not feel each other.

### A notice may be lost

Who tells a device that there is something to ask for? Asking every 5 seconds would mean 1 million devices × 3 folders / 5 = 600,000 questions a second, nearly all answered "nothing". So devices keep one connection open to a **notifier**, and get a line when a folder moves.

The line says "folder 812 is at 42", and not what has changed. So the device must ask again. That lets everything on the way be simple and unreliable. The notice travels through [Redis pub/sub](https://sanoy24.github.io/system-design-academy-site/redis/index.md), which forgets a message at once. Any step may lose it. Then the device learns of 42 with the next notice, or when it reconnects, or with its own question every 10 minutes.

**So a lost notice costs time, never a change.** The journal is the truth, and the notice is only a bell. If the notice carried the change itself, every hop would have to be as reliable as the database, for a million devices that come and go. `sync.py` [below](https://sanoy24.github.io/system-design-academy-site/design-file-storage/index.md#build-it) shows what happens to those who try.

### Two devices change the same file

A commit names the version that it started from. The database compares:

- `base_version` is the current version: the change is stored, as version + 1.
- It is not: 409. Somebody else was faster. This is [optimistic locking](https://sanoy24.github.io/system-design-academy-site/isolation-locking/index.md), as in any form that two people edit.

After a 409 the device reads the journal and has three things to compare: what it **last agreed on** with the server, what is on the **disk** now, and what the **server** has.

| Disk since then | Server since then | What the device does |
|---|---|---|
| Unchanged | Changed | Take the server's version |
| Changed | Unchanged | Commit it |
| Changed | Changed, the same bytes | Nothing. Note the new version |
| Changed | Changed, other bytes | The server's version gets the name. The own text becomes `Report (conflicted copy, laptop).txt`, a new file for everybody |
| Changed | Deleted | The edit wins. The file comes back |
| Deleted | Changed | The edit wins. The file comes back |

The middle column of facts, "last agreed on", is what many first designs forget. Without it, a file that is on the server and not on the disk has two possible meanings: new there, or deleted here. One must be copied and the other removed. **A device that cannot tell them apart either brings deleted files back or deletes new ones.** So each device keeps a small database, with the file, the version and the hashes that it last agreed on.

Why not simply let the last writer win? Because then the 409 disappears, and with it one person's afternoon. Mira's service answers the question from the beginning like this: her desktop was online first, so its text is `Report.txt`, on both machines. Beside it lies `Report (conflicted copy, laptop).txt`. Nothing was merged and nothing is gone. She reads both, and she is the only one who can decide.

### What the device must do

Half of a sync service runs on machines that you do not control. These rules are where such programs fail:

- **Watch, and also look.** Operating systems report changes in a directory, and drop reports when there are too many. On Windows, if the buffer overflows, [the entire contents of the buffer are discarded](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-readdirectorychangesw). On Linux [events are lost](https://man7.org/linux/man-pages/man7/inotify.7.html), and on macOS the program [must do a full scan](https://developer.apple.com/library/archive/documentation/Darwin/Conceptual/FSEvents_ProgGuide/UsingtheFSEventsFramework/UsingtheFSEventsFramework.html). So compare size and time of all files at the start and every hour, and read the files that differ.
- **Never read a file that is being written.** Wait until it has been quiet for a few seconds. Note size and time, hash it, and check again. If a byte changes between hashing and sending, the checksum in the address no longer fits, and object storage refuses the block.
- **Never show half a file.** Write to a temporary name in the same directory, compare the hashes, then rename. On Linux and macOS [the rename replaces the old file in one step](https://pubs.opengroup.org/onlinepubs/9799919799/functions/rename.html).
- **Expect a file in use.** On Windows a program can hold a file so that nobody replaces it. Trying it with a file that another part of the same Python program had open gave `PermissionError`. So write the open task into the device's own database, move on, and try it again later. One open spreadsheet must not stop the folder.
- **A rename is not a new file.** If a file disappears and another with the same blocks appears, send a `move`. If you miss it, no bytes travel either, because the blocks are there. But the history of the file is cut off.
- **Names are not the same everywhere.** Linux keeps `Report.txt` and `REPORT.txt` side by side. Windows and [macOS by default](https://developer.apple.com/library/archive/documentation/FileManagement/Conceptual/APFS_Guide/FAQ/FAQ.html) see one file, and one silently replaces the other.

An accented letter can also be written as one character or as a letter and a separate accent, and two names then look the same and have different bytes. So compare paths by a **key**: **normalising** (NFC) makes the two spellings one, and **case folding** removes the difference between large and small letters.

The rules for Windows are in [Microsoft's list](https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file). Python on Windows 11 wrote both `end.` and the same name with a space at the end into a file called `end`, without an error. **So who checks?** The server refuses a path whose key is taken, with a 409, and the device adds a word such as "(case conflict)" to its own file. Names that only Windows refuses are accepted, since a person with two Macs has a right to them. The Windows device shows "cannot be written here" and changes nothing.

## Hard decision 3: when may bytes be destroyed?

A block may serve ten files and thirty old versions. It may go only when its **last user** is gone. So each block has a counter, `uses`: how many versions contain it. A commit adds one, and the end of a version takes one away. At zero, a **worker** destroys it.

That sounds complete, and it loses files. Follow four steps:

1. The worker sees that block `3e23` has no users any more.
2. A device asks: "is `3e23` missing?" No, it is there. So the device does not send it.
3. The device commits a version with `3e23`. It gets a 201.
4. The worker, which decided in step 1, deletes the object.

The person sees a green tick. The file is gone, and nobody notices until it is opened. The usual advice, "delete only what is older than a day", makes this rarer, and does not remove it: `3e23` **is** old.

The database and object storage have no common transaction, so three rules must do the work:

1. **Mark first.** The worker sets the row to `deleting` and commits **before** it touches the object. A block in this state counts as missing for everybody.
2. **The commit checks.** It locks the rows of its blocks and accepts only `ready`. Whoever comes first wins: either the commit has counted the block, and the worker's `WHERE uses = 0` no longer fits. Or the worker has marked it, and the commit gets a 422.
3. **A new key each time.** The key of an object is folder / hash / random suffix. If a device brings back a block that is just being destroyed, it gets a **new** row and a **new** key. The late delete of the old key cannot hit the new bytes.

The waiting time of a day stays, for another reason: it protects blocks that are uploaded and not yet committed. It is there for comfort, and the three rules are there for safety.

### Prove it

Random tests find such a race on a lucky day. This problem is small enough to try **everything**. `race.py` has two devices that want to store the same block, a worker, and the clock. From each state it takes every step that anybody could do next, including crashes, until no new state appears. Whenever a version exists whose bytes do not, it prints the shortest way there.

```python
from collections import deque

# A state: (rows, objects, versions, devices, cleaner, next key).
# rows: (key, state, uses, old) for each row of the one block.
START = (((0, "ready", 0, True),), frozenset({0}), 0,
         (("ask", None), ("ask", None)), ("idle", None), 1)


def change(rows, key, **new):
    names = ("key", "state", "uses", "old")
    return tuple(tuple({**dict(zip(names, row)), **new}.values())
                 if row[0] == key else row for row in rows)


def device(state, who, rules):
    """Everything that this device can do next."""
    rows, objects, versions, devices, cleaner, fresh = state
    step, key = devices[who]
    live = [row for row in rows if row[1] != "deleting"]

    def go(text, step, key=None, rows=rows, objects=objects,
           versions=versions, fresh=fresh):
        both = tuple((step, key) if n == who else d
                     for n, d in enumerate(devices))
        return ("device: " + text,
                (rows, objects, versions, both, cleaner, fresh))

    if step == "ask" and live:
        key = live[0][0]
        rows = change(rows, key, old=False)
        if live[0][1] == "ready":
            yield go("asks, block is there", "commit", rows=rows)
        else:
            yield go("asks, gets an address", "put", key, rows)
    elif step == "ask" and fresh < 4:
        key = fresh if "new key" in rules else 0
        rows = tuple(r for r in rows if r[0] != key)
        rows += ((key, "pending", 0, False),)
        yield go("asks, gets an address", "put", key, rows,
                 fresh=fresh + 1)
    elif step == "put":
        yield go("uploads the block", "look", key,
                 objects=objects | {key})
    elif step == "look" and key in objects:
        yield go("server sees the object", "confirm", key)
    elif step == "confirm":
        if any(r[:2] == (key, "pending") for r in rows):
            rows = change(rows, key, state="ready")
        yield go("confirms", "commit", rows=rows)
    elif step == "commit":
        ready = [r for r in live if r[1] == "ready"]
        if ready:
            rows = change(rows, ready[0][0], uses=ready[0][2] + 1)
        if ready or "commit checks" not in rules:
            yield go("commits a version", "done", rows=rows,
                     versions=versions + 1)
        else:
            yield go("is told: blocks missing", "ask")
    if step not in ("ask", "done"):
        yield go("crashes and starts again", "ask")


def worker(state, rules):
    rows, objects, versions, devices, (step, key), fresh = state

    def go(text, step, key=None, rows=rows, objects=objects):
        return ("cleaner: " + text,
                (rows, objects, versions, devices, (step, key),
                 fresh))

    if step == "idle":
        for r in rows:
            if "mark first" not in rules:
                if r[2] == 0 and r[3]:
                    yield go("sees an unused block", "object", r[0])
            elif r[1] == "deleting":
                yield go("finds a marked block", "object", r[0])
            elif r[2] == 0 and r[3]:
                yield go("marks an unused block", "object", r[0],
                         change(rows, r[0], state="deleting"))
    elif step == "object":
        yield go("deletes the object", "row", key,
                 objects=objects - {key})
    elif step == "row":
        yield go("deletes the row", "idle",
                 rows=tuple(r for r in rows if r[0] != key))
    if step != "idle":
        yield go("crashes and starts again", "idle")


def others(state):
    """A day passes, or a version comes to its end."""
    rows, objects, versions, devices, cleaner, fresh = state
    for r in rows:
        if not r[3]:
            yield "a day passes", (change(rows, r[0], old=True),
                                   *state[1:])
        if r[2]:
            yield "a version ends", (
                change(rows, r[0], uses=r[2] - 1), objects,
                versions - 1, *state[3:])


def explore(rules):
    came_from, todo, orphans = {START: None}, deque([START]), 0
    while todo:
        state = todo.popleft()
        rows, objects, versions = state[:3]
        if versions and not any(
                r[2] and r[0] in objects for r in rows):
            story = []
            while came_from[state]:
                text, state = came_from[state]
                story.append(text)
            return len(came_from), story[::-1], orphans
        orphans += bool(objects - {r[0] for r in rows})
        for text, new in [*device(state, 0, rules),
                          *device(state, 1, rules),
                          *worker(state, rules), *others(state)]:
            if new not in came_from:
                came_from[new] = (text, state)
                todo.append(new)
    return len(came_from), None, orphans


ALL = {"mark first", "new key", "commit checks"}
for title, rules in [("without 'mark first'",
                      ALL - {"mark first"}),
                     ("without 'new key'", ALL - {"new key"}),
                     ("without 'commit checks'",
                      ALL - {"commit checks"}),
                     ("all three rules", ALL)]:
    count, story, orphans = explore(rules)
    print(f"{title}: {'LOST' if story else 'nothing lost'} "
          f"after {count:,} states")
    for text in story or []:
        print("   ", text)
print(f"states with an object that no row knows: {orphans}")
```

It runs for a few seconds:

```text
without 'mark first': LOST after 73 states
    cleaner: sees an unused block
    device: asks, block is there
    device: commits a version
    cleaner: deletes the object
without 'new key': LOST after 524 states
    cleaner: marks an unused block
    device: asks, gets an address
    device: uploads the block
    device: server sees the object
    device: confirms
    device: commits a version
    cleaner: deletes the object
without 'commit checks': LOST after 86 states
    device: asks, block is there
    a day passes
    cleaner: marks an unused block
    device: commits a version
all three rules: nothing lost after 193,740 states
states with an object that no row knows: 75264
```

Take any rule away, and a file is lost in at most seven steps. The second story is the one that people do not see in reviews: the device did everything right and sent the bytes again, and they died by a delete that was decided long before. With all three rules, 193,740 different states and not one loss. In these states a device or the worker may crash between any two writes.

This is called **model checking**. It proves the model, and not your code. But it finds in seconds what production finds in a year.

**The last line is the price.** In many states an object exists that no row knows: a device died, its row was cleaned away, and a slow upload arrived later. That wastes disk and hurts nobody, and it can never become a loss, because nothing points to it. A monthly comparison of [the store's own list of objects](https://docs.aws.amazon.com/AmazonS3/latest/userguide/storage-inventory.html) with the rows removes these **orphans**, if they are older than a week.

### Slow uploads

Mira's 50 GB file on a line of 2 Mbit/s takes two and a half days. After one day, the first blocks look abandoned: `ready`, no users, old. The worker removes them, the commit answers 422, the device sends them again, and in the meantime others get old. That upload never ends.

So asking about a block also **renews** it: `blocks/missing` sets the time `seen_at`. A device with a long upload asks again for its whole list every few hours. That costs 13 small questions, and tells it at the same time whether anything has to be sent again.

### Count, or look?

A counter can be wrong after a bug. The alternative is to look: collect all hashes of all versions of a folder, and mark the rest. All of a folder is on one shard, so that is one query. For 5,000 files it took about half a second on a laptop.

We count, because the commit must lock the rows of its blocks anyway. And we look as well: each night [the same query](https://sanoy24.github.io/system-design-academy-site/design-file-storage/index.md#the-jobs-of-the-worker) audits a part of the folders. A difference stops the worker for this folder and wakes somebody. **Never let a program repair a counter silently.** The bug that made it wrong is still there.

## Grow the design, one problem at a time

Start with the least that works, find what breaks first, and add only what repairs it. New parts are outlined in amber.

### Stage 1: one server with a disk

```mermaid
flowchart LR
  D[Device] -->|"whole files"| A[Server]
  A --> F[(Its disk<br/>and a table of files)]
```

1. The device sends a changed file as a whole, with the version that it started from.
2. The server writes it to its disk, and a row into its table.
3. Every minute the device asks for the list of all files, and compares.

For a team of twenty this is enough, and a rented service is better still.

**What breaks first?** The bytes. 10 PB do not fit on a server, and at the peak 5.6 Gbit/s come in, for which each file travels in full.

### Stage 2: blocks, sent straight to object storage

```mermaid
flowchart TB
  D[Device] -->|"1: which are missing? 4: commit"| A[API server]
  A -->|"2: addresses"| D
  D ==>|"3: missing blocks"| O[(Object storage)]:::new
  A --> P[(Database: files,<br/>versions, blocks)]:::new
```

1. The device cuts the file and asks which blocks are missing.
2. The API server answers with a presigned address for each.
3. The bytes go straight to object storage.
4. The API server commits the new list of blocks to the database.

Our own machines now handle a few kilobytes for each change, however large the file is. The price is two steps in two systems, so there are blocks without a file, and somebody has to clean up.

**What breaks next?** Every device asks for the complete list. 5,000 files at about 150 bytes are 750 KB, for a million devices every minute: 100 Gbit/s to say that nothing has changed.

### Stage 3: a journal and a cursor

```mermaid
flowchart LR
  D["Device<br/>+ cursor"]:::new -->|"after 41?"| A[API server]
  A --> P[("Database<br/>+ journal")]:::new
```

1. Each commit also writes a numbered row to the journal, in the same transaction.
2. The device asks only for what came after its cursor.

**What breaks next?** The 5 seconds. Asking that often means 600,000 questions a second. The commits are 347.

### Stage 4: a bell

```mermaid
flowchart TB
  A[API servers] -->|"commit"| P[(Database)]
  A -->|"folder 812 is at 42"| R[Redis pub/sub]:::new
  R --> N["Notifiers<br/>30, in 3 zones"]:::new
  N -->|"open connection"| D[Devices]
  D -->|"after 41?"| A
```

1. After the commit, the API server publishes the folder and its number.
2. Redis passes it to the notifiers that asked for this folder.
3. A notifier writes one line to each device of the folder that is connected to it.
4. The device asks for the change, with its cursor.
5. Without any notice it asks every 10 minutes, so 600,000 questions become 5,000.

A notifier holds 50,000 connections at most, by our plan. One million devices need 20, and 30 keep room for the loss of a zone. The price is a second kind of server, which must be [restarted with care](https://sanoy24.github.io/system-design-academy-site/realtime/index.md#many-open-connections).

**What breaks next?** The size of the database. After a disk failure, 4.1 TB take 5.7 hours to restore.

### Stage 5: shards by folder

```mermaid
flowchart TB
  A[API servers] -->|"who may, and where?"| D[(Directory)]:::new
  A --> S1[("Shard 1<br/>+ standby")]:::new
  A --> S2[("Shard 2<br/>+ standby")]:::new
  A --> S3[("... 12<br/>+ standby")]:::new
```

**Sharding** means that each machine holds a part of the rows. The rows are divided by folder, so everything of one folder is on one machine: files, versions, blocks and journal. A commit is therefore still one ordinary transaction, on one shard. No step in this chapter needs a transaction over two shards. That is the real reward for sharing blocks only inside a folder.

A small **directory** database says who may see which folder, and on which shard it is. A directory and not a hash, because folders differ in size by a factor of a million, and [moving one large folder](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md#moving-a-shard-while-it-is-in-use) is then a copy and one changed row. Each shard has a standby in another zone, and a commit waits until the standby has it on disk.

**What breaks next?** Only the bill. Old versions and deleted files pile up, 600 TB each month.

### Stage 6: a worker

```mermaid
flowchart LR
  W[Worker]:::new -->|"1: mark, 3: remove rows"| S[(Shards)]
  W -->|"2: delete objects"| O[(Object storage)]
```

1. The worker removes versions that ended over 30 days ago, and counts their blocks down.
2. It marks blocks without users, deletes the objects, then the rows, in the order that `race.py` proved.

It does its work whenever it wants. If it stops for a week, only the bill grows.

## The finished design

This is the whole system with two devices of one person, and it runs. Press **Step** to follow a file from the laptop to the phone, one hop at a time. The buttons above the map act for Sam, and the buttons in the parts stop them. Use Step and not Play if you want one exact story.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/design-file-storage/*

Predict, then try. Press **Reset** before each one, and read the log.

1. **Edit on laptop**, then **First text back, on laptop**. How much is sent each time, for a report of three blocks?
2. **Stop** Redis, then **Edit on laptop**. What does the phone know? Then **10 minutes pass**.
3. **Go offline** on both devices, **Edit on laptop**, **Edit on phone**. Then **Go online** on the laptop, and after it on the phone. Which text keeps the name?
4. The same with **Delete on phone** in place of the second edit. Is the report gone?
5. Choose **After commit** for the lost connection, and **Edit on laptop**. Then **Never**, and **10 minutes pass**. Is the change stored twice?
6. **Edit on laptop**, **31 days pass**, **Worker marks, then crashes**, **First text back, on laptop**, **Worker cleans up**. Does the late delete hit the report?
7. **Go offline** on the phone, **Edit on laptop**, **31 days pass**, **Worker cleans up**, then **Go online** on the phone. What does it get?

<details><summary>What happens</summary>

1. 4 MB, for the one changed block. Then nothing, because the folder still has the old block.
2. Nothing: it stays at number 1. Its own question then brings it to 2.
3. The laptop's, which was committed first. The phone gets a 409, and its text becomes a conflicted copy on both.
4. No. The delete names an old version and gets a 409. The edit wins.
5. No. The same `change_id` gets a 200, still with number 2.
6. No. The block was sent again under a new key, and only the old key is deleted.
7. A 410, because the journal keeps 30 days. It takes the full listing.

</details>

### What each part does

| Part | Its job | What it holds | How many |
|---|---|---|---|
| Devices | Cut, hash, send, fetch, settle conflicts | A full copy, the state last agreed on, a cursor for each folder | 1 million online |
| API servers | Check rights, sign addresses, commit | Nothing | 9, in 3 zones |
| Shards (PostgreSQL) | Decide which change was first | **The truth** about files, versions, blocks and journal | 12, each with a standby |
| Directory database | Who may see a folder, and where it is | **The truth** about people and folders | 1, with a standby |
| Object storage | Keeps the blocks | **The truth** about the bytes, 10.1 PB | A service |
| Redis | Passes notices on | Nothing | 1, with a standby |
| Notifiers | Keep a connection to each device | Open connections | 30, in 3 zones |
| Worker | Ends old versions, destroys blocks | Nothing | 2, on different shards |

Three rows say "the truth", and two of them must agree: a row that says `ready` promises that an object exists. Everything in hard decision 3 protects that one promise.

Nine API servers, because the peak is 6,736 requests a second and we plan 1,000 for each, with room to lose a zone. (That one server can do 1,500 is an example. [Test yours](https://sanoy24.github.io/system-design-academy-site/estimation/index.md#find-it-with-a-load-test).)

### Where the parts stand

```mermaid
flowchart TB
  subgraph A[Zone A]
    a1[3 API, 10 notifiers] ~~~ a2[(Shards 1 to 4)] ~~~ a3[(Standby 9 to 12)] ~~~ a4[(Directory)]
  end
  subgraph B[Zone B]
    b1[3 API, 10 notifiers] ~~~ b2[(Shards 5 to 8)] ~~~ b3[(Standby 1 to 4)] ~~~ b4[(Redis)]
  end
  subgraph C[Zone C]
    c1[3 API, 10 notifiers] ~~~ c2[(Shards 9 to 12)] ~~~ c3[(Standby 5 to 8)] ~~~ c4[Standbys: directory, Redis]
  end
```

Go through it with a finger over one zone:

- **Without A:** shards 1 to 4 and the directory wait a minute or so for their standbys. A third of the folders cannot commit in that time. After 30 seconds the remembered rights run out, and the other folders get a 503 as well until the directory is back. Ten notifiers are gone, so 333,000 devices connect again elsewhere.
- **Without B or C:** the same for four other shards. Without B, notices are lost until the standby of Redis takes over.

After the change, six API servers and twenty notifiers carry everything. Object storage spreads its copies over zones by itself. And during all of this, people go on working on their own disks.

## Follow each request

### Sending a changed file

```mermaid
sequenceDiagram
  participant D as Device
  participant A as API server
  participant O as Object storage
  participant P as Shard
  Note over D: cut and hash
  D->>A: which are missing?
  A->>P: insert "pending", or renew
  A-->>D: addresses
  D->>O: PUT each block
  O-->>D: 200
  D->>A: confirm
  A->>O: is it there?
  A->>P: set "ready"
  D->>A: commit (change_id, base_version)
  A->>P: one transaction
  A-->>D: 201, number 42
```

1. **Hash.** One core of a laptop on battery did between 620 and 850 MB a second, so a 2 MB file takes no visible time, and 50 GB take 60 to 83 seconds.
2. **Ask.** One statement inserts what is new and renews what is there.
3. **Send,** a few blocks at a time in parallel. This is nearly all of the time.
4. **Confirm.** The server asks object storage for each object, 50 at a time.
5. **Commit.** Up to here nobody else has seen anything.
6. After the commit the server publishes "812 is at 42", and answers.

Now stop the device or the server anywhere:

| It stops after | What is left | What happens next |
|---|---|---|
| Ask | Rows in `pending` | The device asks again and gets the same objects to fill |
| Some of the uploads | Some objects, rows still `pending` | The same. A block that was sent but not confirmed counts as missing, and is sent again |
| Confirm | Blocks in `ready`, no users | The device asks, nothing is missing, it commits |
| The commit, before the answer | **The change is stored**, and the device does not know | It repeats with the same `change_id`, and gets 200 with number 42 |
| The commit, before the notice | The change is stored | Others learn of it within 10 minutes |

The device writes `change_id` into its own database **before** the first try. If it only held it in memory, a crash would make a second change of the first.

The commit is one transaction. These statements belong to a `put`:

```sql
BEGIN;
SELECT seq, bytes_used, bytes_limit FROM folders
WHERE folder_id = $1 FOR UPDATE;

SELECT seq, version FROM journal
WHERE folder_id = $1 AND change_id = $2;
-- a row: this change is stored already. ROLLBACK, answer 200.
SELECT version, path FROM files
WHERE folder_id = $1 AND file_id = $3;
-- version is not base_version ($4): ROLLBACK, answer 409.

UPDATE blocks SET uses = uses + 1
WHERE folder_id = $1 AND state = 'ready' AND hash = ANY ($5::bytea[])
RETURNING size;
-- fewer rows than different hashes: ROLLBACK, answer 422.

UPDATE versions SET ended_at = now()
WHERE folder_id = $1 AND file_id = $3 AND ended_at IS NULL;
INSERT INTO versions (folder_id, file_id, version, size, device_id,
                      hashes)
VALUES ($1, $3, $4 + 1, $6, $7, $8);
INSERT INTO files (folder_id, file_id, version, path)
VALUES ($1, $3, $4 + 1, $9)
ON CONFLICT (folder_id, file_id) DO UPDATE
SET version = excluded.version, path = excluded.path,
    deleted_at = NULL;
-- error 23505 from files_path: the name is taken, answer 409.
INSERT INTO journal (folder_id, seq, change_id, file_id, version, op,
                     path, was_path)
VALUES ($1, $10 + 1, $2, $3, $4 + 1, 'put', $9, $11);
UPDATE folders SET seq = $10 + 1, bytes_used = bytes_used + $12
WHERE folder_id = $1;
COMMIT;
```

Read the second block again: `UPDATE ... uses + 1` does three things at once. It checks that the blocks are `ready`, it locks them, and it counts. If the worker has just marked one, the row does not match, one row fewer comes back, and we answer 422.

A `move` skips the blocks and the versions: it changes the path, raises the version number of the file, and writes a journal row. A `delete` sets `deleted_at`, raises the number too, and ends the version. Both check `base_version` in the same way.

How long does the largest commit take? With the 12,800 blocks of a 50 GB file, five runs on PostgreSQL 18 in a container on a laptop took 0.27 to 0.35 seconds, nearly all of it in that one `UPDATE`. The folder is locked for that long, and nobody else is.

### Hearing of a change

```mermaid
sequenceDiagram
  participant A as API server
  participant N as Notifier
  participant D as Other device
  participant O as Object storage
  A-)N: 812 is at 42 (through Redis)
  N-)D: 812 is at 42
  D->>A: what came after 41?
  A-->>D: change 42
  D->>A: addresses for the new blocks
  A-->>D: valid 15 minutes
  D->>O: GET each block
  Note over D: check hashes, rename, cursor = 42
```

1. The two notices may both get lost.
2. The device asks with **its own** cursor, not with the number in the notice. If it missed 41, it now gets both.
3. It fetches only blocks that it does not have. After a small edit in a large file that is one.
4. It checks each hash, writes a temporary file, and renames it.
5. Only then does it move the cursor.

The order of the last two matters. If the device crashes between them, it applies change 42 twice, and the second time it sees that it has that version already. The other way round, a crash would skip the change for ever. **The cursor moves after the work, never before.**

### Settling a conflict

```mermaid
sequenceDiagram
  participant D as Desktop
  participant A as API server
  participant L as Laptop
  Note over D,L: both have version 4, both are edited
  D->>A: commit, base 4
  A-->>D: 201, version 5
  L->>A: commit, base 4
  A-->>L: 409 conflict
  L->>A: what came after 41?
  A-->>L: 42: version 5
  Note over L: keep my text as "(conflicted copy, laptop)"
  Note over L: fetch version 5 as Report.txt
  L->>A: commit the copy, new file, base 0
  A-->>L: 201
```

1. The first commit wins the name. Its time on the clock is not used, only its arrival. Clocks of people's computers [may be wrong by hours](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md#when-a-timestamp-decides-who-wins).
2. The laptop first makes its own text safe under a new name, and only then writes version 5 over the old name. In the other order a crash would lose it.
3. The blocks of the laptop's text are already in the folder, from the upload before the 409. So the copy costs no bytes.
4. The copy is an ordinary new file. All devices get it, and any person can decide.

### Destroying a block

```mermaid
sequenceDiagram
  participant W as Worker
  participant P as Shard
  participant O as Object storage
  W->>P: end old versions, uses - 1
  W->>P: mark "deleting" and COMMIT
  Note over P: from here it counts as missing
  W->>O: delete the objects
  W->>P: delete the rows
```

Up to 1,000 objects go with one request. The rows go last, because they are the worker's memory: if it dies, the next run finds them in `deleting`, and deletes the objects again. Deleting an object that is not there does no harm.

## Store the data

First the questions, because they decide the indexes:

| Question | How often, at the peak | Answered by |
|---|---|---|
| What came after number N in this folder? | 5,350/s | `journal`, primary key |
| Which of these blocks are there? | 350/s, up to 1,000 blocks | `blocks_live` |
| Is this change stored already? | 350/s | `journal`, by `change_id` |
| Which version is current? Is the path free? | 350/s | `files`, both indexes |
| List all files of a folder | After a 410, or for a new device | `files`, primary key |
| Which blocks and versions may go? | By the worker, all the time | `blocks_free`, `versions_ended` |

Every question has a folder in it, except those of the worker, which goes over all folders of a shard. That is what makes the folder a good shard key.

### The tables

Save this as `tables.sql`. It runs on PostgreSQL 18, whose `casefold` it needs.

```sql
CREATE TYPE block_state AS ENUM ('pending', 'ready', 'deleting');

CREATE TABLE folders (
  folder_id   bigint PRIMARY KEY,
  seq         bigint NOT NULL DEFAULT 0,  -- last journal number
  oldest_seq  bigint NOT NULL DEFAULT 0,  -- journal starts after it
  bytes_used  bigint NOT NULL DEFAULT 0,
  bytes_limit bigint NOT NULL,
  restored_at timestamptz
);
CREATE TABLE files (
  folder_id  bigint NOT NULL,
  file_id    bigint NOT NULL,
  version    int    NOT NULL,             -- the current one
  path       text   NOT NULL,
  deleted_at timestamptz,
  PRIMARY KEY (folder_id, file_id)
);
CREATE UNIQUE INDEX files_path ON files (folder_id,
  casefold(normalize(path) COLLATE pg_unicode_fast))
  WHERE deleted_at IS NULL;

CREATE TABLE versions (
  folder_id  bigint NOT NULL,
  file_id    bigint NOT NULL,
  version    int    NOT NULL,
  size       bigint NOT NULL,
  made_at    timestamptz NOT NULL DEFAULT now(),
  ended_at   timestamptz,                 -- when it was replaced
  device_id  bigint NOT NULL,
  hashes     bytea  NOT NULL,             -- 32 bytes for each block
  PRIMARY KEY (folder_id, file_id, version)
);
CREATE INDEX versions_ended ON versions (ended_at)
  WHERE ended_at IS NOT NULL;

CREATE TABLE blocks (
  folder_id bigint NOT NULL,
  hash      bytea  NOT NULL CHECK (length(hash) = 32),
  suffix    bigint NOT NULL,              -- end of the object key
  seen_at   timestamptz NOT NULL DEFAULT now(),
  size      int    NOT NULL CHECK (size BETWEEN 1 AND 4194304),
  uses      int    NOT NULL DEFAULT 0 CHECK (uses >= 0),
  state     block_state NOT NULL DEFAULT 'pending'
);
CREATE UNIQUE INDEX blocks_live ON blocks (folder_id, hash)
  WHERE state <> 'deleting';
CREATE INDEX blocks_free ON blocks (seen_at) WHERE uses = 0;

CREATE TABLE journal (
  folder_id bigint NOT NULL,
  seq       bigint NOT NULL,
  change_id uuid   NOT NULL,
  file_id   bigint NOT NULL,
  version   int    NOT NULL,
  at        timestamptz NOT NULL DEFAULT now(),
  op        text   NOT NULL CHECK (op IN ('put', 'move', 'delete')),
  path      text   NOT NULL,
  was_path  text,                         -- before; empty: no file
  PRIMARY KEY (folder_id, seq),
  UNIQUE (folder_id, change_id)
);
```

What is not obvious:

- **`files_path`** makes a path unique by its key, not by its bytes, so `Report.txt` and `REPORT.txt` collide here and not on somebody's Windows machine. [`casefold`](https://www.postgresql.org/docs/18/functions-string.html) with this collation follows Unicode, and works the same on every server.
- **`versions.hashes`** is one long value, 32 bytes for each block. A row for each block of each version would be easier to query, and several times the size.
- **`blocks_live`** allows one living row for each hash in a folder, and beside it any number of dying ones. This index is the third rule of hard decision 3.
- **`blocks_free`** contains only blocks without users. It stays tiny, and the worker finds its work without reading 1.75 TB.
- **`journal.was_path`** is not needed for sync. It is there [to undo things](https://sanoy24.github.io/system-design-academy-site/design-file-storage/index.md#worked-example-monday-9-12).

Two example files and their versions:

```text
 folder_id | file_id | version |          path
-----------+---------+---------+-------------------------
       812 | 7000001 |       5 | Plans/Report.txt
       812 | 7000002 |       1 | Plans/Offer.docx

 folder_id | file_id | version |  size   | ended_at | hashes
-----------+---------+---------+---------+----------+--------------
       812 | 7000001 |       4 | 5394100 | 27 Dec   | 3e23.. ca97..
       812 | 7000001 |       5 | 5394304 |          | 3e23.. 2e7d..
```

Block `3e23` is in both versions, so its `uses` is 2. When version 4 goes, it becomes 1, and `ca97` becomes 0.

### Asking and confirming

`$2` and `$3` are lists, so 1,000 blocks need one statement:

```sql
BEGIN;
SELECT 1 FROM folders WHERE folder_id = $1 FOR UPDATE;
INSERT INTO blocks (folder_id, hash, suffix, size)
SELECT $1, hash, random(1, 9223372036854775807), size
FROM unnest($2::bytea[], $3::int[]) AS want (hash, size)
ON CONFLICT (folder_id, hash) WHERE state <> 'deleting'
DO UPDATE SET seen_at = now()
RETURNING hash, suffix, state;
COMMIT;
```

Rows that come back as `ready` are there. For all others the server signs an address to folder / hash / suffix. If two devices send the same new block at once, both get the same row and the same key. The bytes are the same too, or the store refuses them. So the second upload changes nothing.

```sql
BEGIN;
SELECT 1 FROM folders WHERE folder_id = $1 FOR UPDATE;
UPDATE blocks SET state = 'ready', seen_at = now()
FROM unnest($2::bytea[], $3::bigint[]) AS found (hash, suffix)
WHERE blocks.folder_id = $1 AND blocks.hash = found.hash
  AND blocks.suffix = found.suffix AND state = 'pending'
RETURNING blocks.hash;
COMMIT;
```

The suffix is compared here for a reason. Suppose the server looked at the object of an old row, and before this statement that row died and a new one took its place. Without the suffix the new row would become `ready`, with nothing behind it.

### Measure the tables

`size.sql` fills 60 folders with 5,000 files each. 48 of 100 files get a second block, which gives the 1.48 blocks for each file of our upper bound. Every block is written three times, as in real life: `pending`, `ready`, and used.

```sql
SET synchronous_commit = off;
INSERT INTO folders (folder_id, bytes_limit)
SELECT n, 100e9 FROM generate_series(1, 60) AS n;

CREATE TEMP TABLE f AS
SELECT folder, folder * 1000000 + n AS id,
       sha256(uuid_send(gen_random_uuid())) AS h1,
       CASE WHEN n % 100 < 48
            THEN sha256(uuid_send(gen_random_uuid())) END AS h2
FROM generate_series(1, 60) AS folder, generate_series(1, 5000) AS n
ORDER BY random();

INSERT INTO blocks (folder_id, hash, suffix, size)
SELECT folder, h, (random() * 9e18)::bigint, 2000000
FROM f, unnest(ARRAY[h1, h2]) AS h WHERE h IS NOT NULL;
UPDATE blocks SET state = 'ready';
VACUUM blocks;
UPDATE blocks SET uses = 1;

INSERT INTO files
SELECT folder, id, 1, 'Documents/Projects ' || id % 40
       || '/Meeting notes ' || id || '.docx' FROM f;
INSERT INTO versions (folder_id, file_id, version, size, device_id,
                      hashes)
SELECT folder, id, 1, 2000000, 7, h1 || coalesce(h2, '') FROM f;
INSERT INTO journal (folder_id, seq, change_id, file_id, version, op,
                     path, was_path)
SELECT folder_id, row_number() OVER (PARTITION BY folder_id),
       gen_random_uuid(), file_id, 1, 'put', path, path
FROM files;
DROP TABLE f;
VACUUM ANALYZE;

SELECT relname AS name, n_live_tup AS rows,
       round(pg_table_size(relid) / 300000.0) AS table_bytes,
       round(pg_indexes_size(relid) / 300000.0) AS index_bytes
FROM pg_stat_user_tables WHERE n_live_tup > 1000 ORDER BY 1;
```

```bash
docker run --name sync-pg -e POSTGRES_PASSWORD=sync \
  -p 127.0.0.1:47515:5432 -d postgres:18
docker cp . sync-pg:/work
docker exec sync-pg createdb -U postgres sync
docker exec sync-pg psql -U postgres -q sync -f /work/tables.sql
docker exec sync-pg psql -U postgres -q sync -f /work/size.sql
```

(In PowerShell, write each command on one line. Give the database a few seconds to start before the third.) One run, which took 40 seconds. Sizes vary by a few percent:

```text
   name   |  rows  | table_bytes | index_bytes
----------+--------+-------------+-------------
 blocks   | 444000 |         162 |         189
 files    | 300000 |         101 |         155
 journal  | 300000 |         191 |          84
 versions | 300000 |         133 |          54
```

These are bytes **for each file**. A file costs 794 bytes, and a change 275 for as long as the journal keeps it. **The blocks are the largest table**, and more than half of that is their index, because a hash has 32 bytes and cannot be made shorter. For a smaller database, look there.

### What is in Redis, and in the servers

| Where | What | How long | If it is lost |
|---|---|---|---|
| Redis channel `folder:812` | The last number, passing through | Not stored | Up to 10 minutes of delay |
| Memory of an API server | Rights and shard of a folder | 30 s | Asked again |
| Memory of a notifier | Which connection wants which folder | While connected | The device connects again and asks |

There is no cache for files or changes. Each device has everything on its own disk, and that is the best cache there is.

The 30 seconds have a meaning: somebody who is removed from a folder can still read changes for that long, and addresses that were already given out work for up to 15 minutes. What is on their disk stays there. No design can take that back.

### The jobs of the worker

| Job | How often | If it dies halfway |
|---|---|---|
| End versions older than 30 days, count blocks down | Always, folder by folder | One transaction, so nothing is half done |
| Mark free blocks, delete objects, delete rows | Always | The rows say `deleting`, the next run goes on |
| Remove journal rows older than 30 days, move `oldest_seq` | Each night | Runs again |
| Remove the rows of files deleted 30 days ago | Each night | Runs again |
| Audit the counters of 1/30 of the folders | Each night | Runs again |
| Compare the list of all objects with the rows | Each month | Runs again |

The first job, for one folder:

```sql
BEGIN;
SELECT 1 FROM folders WHERE folder_id = $1 FOR UPDATE;
WITH gone AS (
  DELETE FROM versions
  WHERE folder_id = $1 AND ended_at < now() - interval '30 days'
  RETURNING hashes
), parts AS (
  SELECT DISTINCT v, substr(hashes, i * 32 + 1, 32) AS hash
  FROM (SELECT row_number() OVER () AS v, hashes FROM gone) AS g,
       generate_series(0, length(hashes) / 32 - 1) AS i
), less AS (
  SELECT hash, count(*) AS n FROM parts GROUP BY hash
)
UPDATE blocks SET uses = uses - n FROM less
WHERE blocks.folder_id = $1 AND blocks.hash = less.hash
  AND state <> 'deleting';
COMMIT;
```

A block can be twice in one version, for example an empty stretch, but is counted once for it. Hence the `DISTINCT`. The commit counts in the same way.

The second job. `SKIP LOCKED` leaves out rows that a commit is just using, so the worker never waits and never blocks anybody:

```sql
UPDATE blocks SET state = 'deleting'
WHERE ctid = ANY (ARRAY(
  SELECT ctid FROM blocks
  WHERE uses = 0 AND seen_at < now() - interval '1 day'
    AND state <> 'deleting'
  ORDER BY seen_at LIMIT 1000 FOR UPDATE SKIP LOCKED));

SELECT folder_id, hash, suffix FROM blocks
WHERE uses = 0 AND state = 'deleting' LIMIT 1000;

-- Delete these objects in the store. When it has answered:
DELETE FROM blocks
USING unnest($1::bigint[], $2::bytea[], $3::bigint[])
      AS gone (folder_id, hash, suffix)
WHERE uses = 0 AND state = 'deleting'
  AND blocks.folder_id = gone.folder_id
  AND blocks.hash = gone.hash AND blocks.suffix = gone.suffix;
```

And the audit. It returns nothing if every counter is right:

```sql
SELECT hash, uses, coalesce(n, 0) AS counted
FROM blocks LEFT JOIN (
  SELECT hash, count(*) AS n FROM (
    SELECT DISTINCT version, file_id,
           substr(hashes, i * 32 + 1, 32) AS hash
    FROM versions, generate_series(0, length(hashes) / 32 - 1) AS i
    WHERE folder_id = $1) AS one
  GROUP BY hash) AS real USING (hash)
WHERE folder_id = $1 AND uses <> coalesce(n, 0);
```

**Who locks what?** Every request that writes, and the first job, lock the row of the folder before anything else. Only the marking works without that lock, and it skips what is locked. With one order for all, two of them can never wait for each other in a circle.

## Build it

The part that is wrong most often is not on the server. It is the code that decides what to do with a file on a disk, while other devices, crashes and lost notices happen around it. So `sync.py` plays it: three devices, one folder, random edits and deletes, and a crash at any `yield`. The server has a journal and checks versions. The program plays 5,000 runs of each kind.

At the end of a run it asks two questions. Do all devices have the same files? And is every text that a person wrote still somewhere, unless a person replaced it with the text on the screen?

```python
import random


class Server:
    def __init__(self, check_base):
        self.check_base = check_base
        self.files = {}                # file: (version, text or None)
        self.journal = []              # number n is at place n - 1
        self.results = {}              # change_id: what was answered

    def commit(self, change_id, file, base, text):
        if change_id in self.results:
            return self.results[change_id]
        now = self.files.get(file, (0, None))
        if self.check_base and base != now[0]:
            return None                                  # 409
        self.files[file] = (now[0] + 1, text)
        self.journal.append((file, now[0] + 1, text))
        self.results[change_id] = now[0] + 1
        return now[0] + 1


class Device:
    def __init__(self, name, server, ask):
        self.name, self.server, self.ask = name, server, ask
        # What is on the disk, so it survives a crash:
        self.disk = {}                 # file: text
        self.synced = {}               # file: (version, text)
        self.cursor = 0
        self.sending = None            # the change in progress
        self.count = 0

    def apply(self, file, version, text):
        mine = self.disk.get(file)
        before = self.synced.get(file, (0, None))
        if version <= before[0]:
            return
        if mine != before[1] and mine != text:      # both changed
            if text is None:
                self.synced[file] = (version, None)
                return                # edit against delete: edit wins
            if mine is not None:
                copy = f"{file} (conflicted copy, {self.name})"
                while copy in self.disk:
                    copy += "+"
                self.disk[copy] = mine
        if text is None:
            self.disk.pop(file, None)
        else:
            self.disk[file] = text
        self.synced[file] = (version, text)

    def sync(self):
        """Every yield is a moment when others act, or it crashes."""
        yield
        while self.ask and self.cursor < len(self.server.journal):
            self.apply(*self.server.journal[self.cursor])
            yield                      # applied, cursor not yet moved
            self.cursor += 1
        while True:
            if not self.sending:
                for file in sorted({*self.disk, *self.synced}):
                    base, text = self.synced.get(file, (0, None))
                    if self.disk.get(file) != text:
                        self.count += 1
                        self.sending = ((self.name, self.count), file,
                                        base, self.disk.get(file))
                        break
                else:
                    return
            change_id, file, base, text = self.sending
            yield
            version = self.server.commit(change_id, file, base, text)
            yield                      # done there, not noted here
            if version and version > self.synced.get(file, (0,))[0]:
                self.synced[file] = (version, text)
            self.sending = None
            if not version:
                return                 # 409: read the journal first


def play(seed, check_base=True, ask=True):
    rng = random.Random(seed)
    server = Server(check_base)
    devices = [Device(name, server, ask)
               for name in ("laptop", "phone", "pc")]
    replaced, written, heard = set(), set(), 0
    running = {}

    def person(device):
        """Edits, adds or deletes what is on the screen."""
        file = rng.choice(["a", "b", *device.disk])
        old = device.disk.pop(file, None)
        if old:
            replaced.add(old)
        if not old or rng.random() < 0.8:
            text = f"text {len(written)}"
            written.add(text)
            device.disk[file] = text

    def notify():
        nonlocal heard
        while heard < len(server.journal):
            for d in devices:
                if rng.random() < 0.7 and not ask:   # 30% are lost
                    d.apply(*server.journal[heard])
            heard += 1

    for _ in range(120):
        device = rng.choice(devices)
        if rng.random() < 0.1:
            person(device)
        elif rng.random() < 0.05:
            running.pop(device, None)                    # a crash
        elif next(running.setdefault(device, device.sync()), 1):
            del running[device]
        notify()
    for _ in range(12):                                  # all online
        for device in devices:
            for _ in device.sync():
                pass
            notify()
    now = {f: t for f, (_, t) in server.files.items() if t}
    same = all(d.disk == now for d in devices)
    return same, len(written - replaced - set(now.values()))


for title, rules in [
        ("journal, cursor and base version", {}),
        ("the last writer wins", {"check_base": False}),
        ("the notice carries the change", {"ask": False})]:
    results = [play(seed, **rules) for seed in range(5000)]
    print(f"{title:34}"
          f"{sum(not same for same, _ in results):6,} runs differ"
          f"{sum(lost for _, lost in results):7,} edits lost")
```

It takes about 10 seconds:

```text
journal, cursor and base version       0 runs differ      0 edits lost
the last writer wins                   0 runs differ  2,117 edits lost
the notice carries the change      4,732 runs differ  3,658 edits lost
```

1. **With the rules, 5,000 runs end with equal folders and no lost text.** Four rules do it: the base version, the state last agreed on, the cursor after the work, and the change that is written down before it is sent.
2. **Without the base version** the server takes everything. All devices agree in the end, and 2,117 texts are gone. That is the treacherous case: **everything looks synced.**
3. **If the notice carries the change and there is no journal to ask**, 30% lost notices leave the folders different in 4,732 of 5,000 runs.

Look at `apply` again, at its first test: `if version <= before[0]`. A device also reads its own changes in the journal, and after a crash it reads some twice. And look at the test after the commit, `version > ...`. When an old answer arrives late, it must not turn the note about a newer version back. Leave out that one condition and 96 of the 5,000 runs go wrong. You would not find that by trying the program by hand.

Dropbox tests its sync engine in this way, with a random seed for each run, and wrote that [every night we run tens of millions of randomized test runs](https://dropbox.tech/infrastructure/-testing-our-new-sync-engine).

### Try the store

Does an object store really refuse wrong bytes? It was tried with SeaweedFS 4.22, an open store with the S3 interface, with keys set, and an address signed for one block of 100,000 bytes:

| What was sent to the address | Answer |
|---|---|
| The right bytes, with the signed checksum header | 200 |
| Other bytes of the same length, same header | 400 `BadDigest` |
| Other bytes with their own, correct checksum | 403 `SignatureDoesNotMatch` |
| No checksum header | 403 `SignatureDoesNotMatch` |
| One byte more | 403 `SignatureDoesNotMatch` |
| The right request, an hour too late | 403 `Request has expired` |

Amazon documents the same for S3: when the checksum does not fit, it [fails the request with a BadDigest error](https://docs.aws.amazon.com/AmazonS3/latest/userguide/checking-object-integrity-upload.html). This was not tried there. One surprise is useful: the same store **without** any keys configured ignored the signature. It accepted other bytes and an address that had expired. A test against such a store proves nothing about your signatures.

## What it costs

`cost.py` uses the list prices of Amazon in Virginia, from [its public price files](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/using-ppslong.html), published on 14 December 2026 and read on 27 December. Storage and traffic get cheaper in steps, so the program needs the steps, not one price. It assumes that each changed byte goes to one other device, and that 3% of the people set up a new device in a month and fetch their 10 GB.

```python
HOURS, G = 730, 2**30              # a month; Amazon's "GB"


def tiers(amount, steps):
    """Each part of the amount at the price of its own step."""
    total, start = 0, 0
    for end, price in steps:
        total += max(0, min(amount, end) - start) * price
        start = end
    return total


END = float("inf")
STANDARD = [(51_200, 0.023), (512_000, 0.022), (END, 0.021)]
OUT = [(10_240, 0.09), (51_200, 0.085), (153_600, 0.07), (END, 0.05)]

stored = 10.1e15 / G
blocks = 7.4e9
ups = 10e6 * 30 * 1.48             # blocks a month
downs = ups + 0.03 * 1e6 * 7400    # one other device, and new devices
out = (600e12 + 0.03 * 1e6 * 10e9) / G

parts = {
    "object storage: 10.1 PB": tiers(stored, STANDARD),
    "sent to devices: 900 TB": tiers(out, OUT),
    "requests to object storage":
        ups * 5e-6 + (ups + downs) * 0.4e-6,
    "12 databases with standby, 500 GB":
        12 * (0.956 * HOURS + 500 * 0.23),
    "9 API, 30 notifiers, 2 workers": 41 * 0.0725 * HOURS,
    "directory database, Redis, balancers": 800,
}
total = sum(parts.values())
for name, dollars in parts.items():
    print(f"{name:38}{dollars:9,.0f} {dollars / total:5.0%}")
print(f"{'total, dollars a month':38}{total:9,.0f}")
print(f"for each person: {total / 1e6:.2f}")
print(f"for a million changes: {total / 300:,.0f}")

print("\nThe same bytes in classes that follow use (assumed: 20% used"
      "\nthis month, 10% in the last three, 70% not):")
smart = stored * (0.2 * 0.021 + 0.1 * 0.0125 + 0.7 * 0.004)
watch = blocks * 2.5e-6
print(f"  storage {smart:,.0f} + watching the objects {watch:,.0f}"
      f" = {smart + watch:,.0f}")
print(f"\nSharing blocks between people, for each 10% that it saves: "
      f"{stored * 0.1 * 0.021:,.0f}")
```

```text
object storage: 10.1 PB                 198,097   76%
sent to devices: 900 TB                  45,801   18%
requests to object storage                2,664    1%
12 databases with standby, 500 GB         9,755    4%
9 API, 30 notifiers, 2 workers            2,170    1%
directory database, Redis, balancers        800    0%
total, dollars a month                  259,286
for each person: 0.26
for a million changes: 864

The same bytes in classes that follow use (assumed: 20% used
this month, 10% in the last three, 70% not):
  storage 77,602 + watching the objects 18,500 = 96,102

Sharing blocks between people, for each 10% that it saves: 19,753
```

Not included: people, support, logs, backups, tax. Bytes that come in are free at this provider. The two lines with round numbers (800, and 500 GB of disk for each shard) are estimates.

Read it as a designer:

- **Three quarters of the bill is bytes that lie still.** All servers, databases and requests together are 6%. Making the API faster changes nothing here.
- **So the best change is a cheaper place for old bytes.** Most blocks are written once and hardly read again. Classes that follow use bring the storage from about $198,000 to $96,000, if our guess about old files is right. A fifth of that is a fee for watching 7.4 billion objects, so larger objects would pay here. Read [the rules of each class](https://docs.aws.amazon.com/AmazonS3/latest/userguide/storage-class-intro.html) first: some charge at least 30 days for each object.
- **Traffic is the second line: $45,801.** A device that finds a block on its own disk, or fetches it from another device in the same house, saves it. A provider without a fee for traffic changes the sum too. Cloudflare's R2 asks nothing for it, and [$0.0185 for a GB and month from January 2027](https://developers.cloudflare.com/r2/pricing/), which is about $174,000 in place of $198,000 + $45,801.

Notifiers have a trap in the price list. Amazon's Application Load Balancer counts [3,000 active connections](https://aws.amazon.com/elasticloadbalancing/pricing/) as one unit, its Network Load Balancer 100,000. A million idle connections are 334 units of the one, close to $2,000 a month at $0.008 an hour, and 10 units of the other. Put the notifiers behind the second kind.

At some size, owning disks is cheaper than renting them. Dropbox moved most of its data out of Amazon's cloud, and its papers for the stock exchange showed [$74.6 million less in operating costs over two years](https://www.datacenterknowledge.com/cloud/here-s-how-much-money-dropbox-saved-by-moving-out-of-the-cloud). It had far more data than we have. At 10 PB, rent.

### How much of it do you need?

| Size | Build | Leave out |
|---|---|---|
| **Start**, up to about 20,000 people | Stage 3: two servers, one managed database with a standby, object storage, a worker. Devices ask every 30 seconds | Notifiers, Redis, shards |
| **Growing**, towards a few hundred thousand | Stage 4, and cheaper classes for old blocks. One database of up to about 1 TB | Shards, a directory |
| **Large**, our brief | All of it | Sharing blocks between people, a second region, own disks |

What must be right from the first day: the journal in the same transaction, `base_version`, `change_id`, a random suffix in the key, and mark before delete. Each is cheap now. Added later, each means a new version of a program on a million devices that you cannot update by force.

## Find the limits, then scale

**At 5 times the people**, 60 shards. Commits and questions grow with them, and no shard feels its neighbours. The directory still fits on one machine, because it holds a few rows for each person. Nothing in the design changes, only the bill. That is the quality of a good shard key.

**One very busy folder** is the first real limit. Its commits wait for each other. If one takes 5 ms with its standby, about 200 a second is the most. Take several changes in one commit, up to 100, under one lock. If that is not enough, this folder should not be a synced folder.

**One very large audience** is the second. When 10,000 devices share a folder, one film of 1 GB means that 10 TB go out, for almost $500, and all ask within a second. The [last exercise](https://sanoy24.github.io/system-design-academy-site/design-file-storage/index.md#4-the-film-in-the-company-folder) works on that.

## When parts fail

| What fails | What people notice | Why, and what we do |
|---|---|---|
| One API server | Nothing, or one repeated request | The balancer removes it. `change_id` makes the repetition safe |
| All API servers | Nothing new arrives. Local files work | Devices keep their changes, and repeat with growing pauses |
| A shard | 1/12 of the folders stand still for a minute or so | 503. The standby takes over, with every confirmed commit |
| Directory | After 30 seconds no request can be checked | 503 for all. The smallest database, and the most important: its standby is practised first |
| Object storage | No new contents, no downloads | Renames and deletes still work. A device's cursor waits before the first change whose bytes it needs |
| Notifiers, or Redis | Changes arrive up to 10 minutes later | The devices' own question finds them. Nothing is lost |
| Worker | Nothing at all | Only the bill grows. An alarm on the age of its oldest task |
| A device dies | Its last changes, if they were never sent, are gone | The icon must say honestly "3 files wait" |
| A zone | A minute without commits for a third of the folders, or for all if the directory was there | See [where the parts stand](https://sanoy24.github.io/system-design-academy-site/design-file-storage/index.md#where-the-parts-stand) |
| Bad release of the device program | Possibly everybody's files | The worst one. See below |

Try each row on the map. The table has a pattern: **when something fails, changes come late, and none disappears.** This is because each step can be repeated and its result is judged by the database alone.

**After a long failure** all devices ask at once. If 1 million devices with 3 folders each come back within ten seconds, that is 300,000 questions a second for servers that were sized for 6,700. So a device waits a random time before it reconnects, up to ten minutes when the whole service was away. That spreads them to the 5,000 a second that we have anyway. [Realtime](https://sanoy24.github.io/system-design-academy-site/realtime/index.md#reconnecting-and-resuming) has more on such storms.

**A server can be replaced in a minute, a device cannot.** The device program runs on a million machines that are switched off, or that never update. If a release deletes files, the service passes the deletes on, faithfully. So new versions go to a thousand devices first, then to 1%, and the server watches how many files each version deletes. And the server keeps the power to refuse: an old program gets an answer that says "read only, please update".

## Run it every day

The general part is in [the first design](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#run-it-every-day). This is special here:

**Release a notifier slowly.** On a normal day it holds 33,000 connections. Tell its devices to connect elsewhere, spread over a minute: 550 new connections a second, each with 3 questions. Then stop it.

**Failover of a shard.** The old primary must be cut off for certain, or two machines give out number 43 in the same folder. The standby had every commit on disk before anybody got a 201, so numbers go on without a gap. If you ever promote a standby that is **behind**, treat it as a restore, as follows.

**Restore a shard to an earlier time.** Somebody deleted rows by mistake at 10:00, and you go back to 9:55 with [point-in-time recovery](https://sanoy24.github.io/system-design-academy-site/disaster-recovery/index.md#log-archiving-and-point-in-time-recovery). Two things are now wrong, and both are easy to forget.

*The bytes are gone.* After 9:55 the worker destroyed objects whose rows are back. So **bytes must live longer than the oldest backup to which you would return.** We keep the log of the database for 7 days. The bucket has versioning on: a delete by the worker [only adds a marker](https://docs.aws.amazon.com/AmazonS3/latest/userguide/DeletingObjectVersions.html), and a lifecycle rule removes the bytes 7 days later. With about 20 TB destroyed each day that is 140 TB more, some $2,700 a month. This is the insurance that makes the nightly backup worth anything.

*Devices know more than the server.* A device has applied number 5,000. The restored journal ends at 4,900. The device asks "after 5,000", gets nothing, and is content. Then others write new changes 4,901 to 5,000, and this device will never see them. So make every cursor too old at once:

```sql
UPDATE folders SET seq = seq + 1000000, oldest_seq = seq + 1000000,
                   restored_at = now();
```

Each device now gets a 410 and takes the full listing. But it has a file that the listing lacks. Normally that means "deleted while you were away", and the device removes it. After a restore it means "the server has forgotten it", and removing it would destroy the last copy. So the 410 says which of the two it is: `{"error": "cursor_too_old", "restored": true}`. Then a device deletes nothing, sends what the server lacks, and keeps both where they differ. The devices of the people are now repairing the service.

Microsoft's interface for OneDrive has the same two cases. A 410 comes with [`resyncChangesApplyDifferences` or `resyncChangesUploadDifferences`](https://learn.microsoft.com/en-us/graph/api/driveitem-delta?view=graph-rest-1.0), and the second tells the program to "Upload any local items that the service didn't return".

The steps, in order:

1. Stop the worker for this shard. Answer its folders with 503.
2. Restore to a **new** machine, and look at it. Keep the old one.
3. Bring back the objects that were deleted since 9:55, by removing their markers.
4. Move the numbers on, with the statement above.
5. Check for each `ready` block that was touched since 9:55 that its object exists. Run the audit.
6. Open the shard to 1% of its folders, then to all.
7. Start the worker again after a day.

**Rights.** The API's database user may not delete blocks or versions at all. Only the worker may, and the API servers' key for object storage allows no deletes either. A stolen API server then cannot destroy history.

## Know that it works

| Measure | Normal | Wake somebody when |
|---|---|---|
| Commits without a 5xx | Over 99.9% | Below 99% for 5 minutes |
| Time from a commit until a connected device asks for it, 99th percentile | Under 2 s | Over 5 s for 15 minutes |
| Test file, written each minute on one device and read on another | Right after 5 s | Three failures in a row |
| Versions whose block is missing, from 100,000 samples a day | **0** | At the first one |
| Audit: counters that are wrong | **0** | At the first one, and stop the worker |

**What does 99.9% allow?** 43 minutes in a month, or 300,000 of our 300 million commits. People work on during that time, so most will not notice ten bad minutes.

**There is no such allowance for lost files.** The fourth line has the target zero. Each day, take 100,000 random versions, and ask the store whether every block is there. It is the only alarm that would have found the race of hard decision 3 before a customer did.

These explain the rest. Look at them in working hours:

- **Changes found by the ten-minute question, though no notice came.** It should be near zero. This is the only way to see that notices get lost, because the design hides it so well.
- **Share of 409.** Well under 1% of commits. A jump after a release means that a device program forgets its base version.
- **Share of 422 at commits.** Near zero. Otherwise uploads are cleaned away too early.
- **Files deleted for each version of the device program.** The alarm against a bad release.
- **Oldest row in `deleting`.** Minutes. Days mean that the worker is stuck.

## Security and abuse

- **Check the folder at every request.** The question "may this person see folder 812?" belongs in front of all seven requests, also in front of `blocks/read`. A hash is a name and never a permission.
- **An address with a signature is a key.** Whoever has it can use it until it expires, [as with any presigned URL](https://sanoy24.github.io/system-design-academy-site/object-storage/index.md#presigned-urls). So 15 minutes for reading, and never in logs.
- **Paths are attacks.** `../../.ssh/authorized_keys` is a path too. The server refuses `..`, empty names and names that start with `/`. The device checks again, because it must not trust a server that may have a bug, and never writes through a symbolic link that leads out of the folder.
- **A public film store.** Public links attract those who share what is not theirs. Limit the traffic for each link and each day, and have a way to block a file by its hash that works in minutes.
- **Leaving.** When a person closes the account, the folders go, and the bytes after 30 days, and 7 more in the bucket. Say 37 days in the privacy notice, not "at once".

## Worked example: Monday, 9:12

Sam opens an attachment, and a program begins to encrypt Sam's files. It reads one, writes an unreadable copy named `.locked`, and goes on. To the sync program this looks like a very busy person.

**How fast does it spread?** The laptop sends at 20 Mbit/s. That is 75 files of 2 MB in a minute, and each reaches the phone and the desktop a few seconds later. All 5,000 files would take 67 minutes. **The line, which we usually curse, is now the brake.**

**Can the server see it?** It cannot read minds, but it can count. Nobody rewrites 500 existing files in ten minutes, except a few programs, such as one that changes tags in photos. So the rule is: at 500, stop accepting changes from **this device**, and ask the person on another device: "Your laptop changed 500 files. Was that you?" At 75 a minute that comes at 9:19, after 1 GB. A pause costs an honest person one click.

**Suppose the alarm fails.** At 9:52 Sam sees the strange names. 3,000 files are damaged, and 50 notes that demand money were added. What now?

1. **Stop the source.** Remove the laptop's token. Otherwise it undoes every repair.
2. **Find the last good moment**: 9:11.
3. **Ask the journal what to undo.** For each file, take its **first** change after 9:11. The version before that change is the good one, and `was_path` is its old name. If `was_path` is empty, there was no file then.

```sql
WITH after AS (
  SELECT DISTINCT ON (file_id)
         file_id, version - 1 AS good, was_path
  FROM journal
  WHERE folder_id = $1 AND at > $2
  ORDER BY file_id, seq
)
SELECT file_id, was_path, v.version, v.size
FROM after LEFT JOIN LATERAL (
  SELECT version, size FROM versions
  WHERE folder_id = $1 AND file_id = after.file_id AND version <= good
  ORDER BY version DESC LIMIT 1) AS v ON was_path IS NOT NULL
ORDER BY file_id;
```

The query was tried with exactly this damage in a folder of 5,000 files. It took 28 ms, and gave 3,050 rows: 3,000 files with a good version, and 50 without one.

4. **Commit the repair as ordinary changes.** For each of the 3,000, a `put` with the old path and the old hashes. The 50 get a `delete`. No version is destroyed, and the journal grows by 3,050 numbers. If 9:11 was the wrong moment, this repair can be undone in the same way.

**What travels?** Nothing up, because all old blocks are still there. The worker takes a version only 30 days after it ended. Down go 6 GB for each device, or nothing, if the device keeps replaced blocks for some days in a hidden folder. At 100 Mbit/s that is 8 minutes.

**What does it cost us?** 6 GB of encrypted rubbish for 30 days: 13 cents. This is what old versions are for.

**What would have broken it?** A rule such as "keep the last 10 versions". The program would only have to write each file eleven times. **Keep versions by time, not by number.** And malware with patience, that waits for 31 days, defeats us too. Against that there is only a backup that no device can change.

Dropbox sells this step under the name [Rewind](https://help.dropbox.com/delete-restore/rewind), and Microsoft lets people [restore an entire OneDrive](https://support.microsoft.com/en-us/office/restore-your-onedrive-fa231298-759d-41cf-bcd0-25ac53eb8a15) "to an earlier date within the last 30 days".

## Extend the design

### What if we must not be able to read the files?

With **end-to-end encryption** only the devices have the keys. Each folder gets a random key. The device encrypts every block before it is sent, and the server stores what it cannot read.

What happens to deduplication? Good encryption gives different output for the same input, so nothing would ever be found twice. Two changes keep our design whole:

- The name of a block becomes a **keyed hash** (an HMAC) of its bytes, made with the key of the folder. Equal blocks in one folder still have equal names. A stranger who has the same film cannot compute the name.
- The device asks by name as before. The checksum in the address is the one of the encrypted bytes.

**Our decision to stop at the folder fits this.** Deduplication between people does not: the key would have to follow from the content itself, and then whoever guesses the content can check the guess. That is the side channel again.

The price is high, and most of it is not in the storage. No preview, no search and no opening of a file in the browser on our side. Sharing means encrypting the folder's key for each member. If a member leaves, new files need a new key. And if a person loses all devices and the recovery key, the files are gone, and support cannot help. Apple offers this as a choice for iCloud, and says it plainly: ["If you lose access to your account, only you can recover this data"](https://support.apple.com/en-us/102651). Use a library that experts maintain, and do not design the encryption yourself.

### What if somebody renames a directory?

A directory in our tables is only the front part of a path. Renaming `Projects` with 5,000 files in it is therefore 5,000 changes. No bytes travel, but for some seconds other devices show half of the files under each name.

Make directories rows of their own. A file then has a `parent_id` and a name, and no path. Renaming is one change and one journal row, and it is visible all at once. [Dropbox did this](https://dropbox.tech/infrastructure/-testing-our-new-sync-engine) when it rewrote its sync engine.

The price is a new kind of conflict. Offline, one device moves `A` into `B`, and the other moves `B` into `A`. Both are allowed alone. Together they make a circle that hangs from nothing. So the commit must walk up the parents of the new place, and answer 409 if it meets the moved directory itself. The folder's lock makes that check safe.

Start with this form if you build today. Paths are used here because every row then explains itself.

## Other designs you will meet

**A message queue for each device.** Each change is put into a queue of every device that wants it. Popular in diagrams, and familiar from [messages](https://sanoy24.github.io/system-design-academy-site/message-queues/index.md). A device that is away for a month has a month of messages waiting, a folder with 10,000 members writes 10,000 copies of each change, and a new device needs another way to start. The journal stores each change once, and the devices keep the one number that differs.

**A server that cuts and joins.** The device sends whole files, and a service cuts them. That makes simple clients, for example a browser. But every byte then goes through our machines, and an edit in a 2 GB file sends 2 GB.

**The largest number of the clock wins.** Files and their times lie in a store such as Cassandra, and the newest time wins. It scales without shards of your own. But it is the last writer wins of `sync.py`, with clocks that are wrong: everything looks synced, and texts are gone.

**One pool of blocks for everybody.** It saves the most disk, and many drawings show it. You have seen the side channel. It also needs a counter that people on all shards change, so each commit becomes a transaction over several machines.

**A network drive.** Files stay on the server, and each read goes there. There are no conflicts and no copies, and without a network there are no files. It is right inside an office.

## Questions a reviewer will ask

<details><summary>Two different blocks have the same SHA-256. What then?</summary>

The second would never be stored, and its file would contain the first. With 7.4 billion blocks the chance that any two agree by accident is about 2 in 10^58. A disk that lies, or a bug in our code, is likelier by a factor that has no name. Nobody has published two inputs with the same SHA-256 either. That is why we do not use MD5 or SHA-1, for which people can make such pairs on purpose.

</details>

<details><summary>Why not trust the device when it says that an upload is done?</summary>

Because it may be wrong without being evil. It got a 200 from a proxy, or it runs a version with a bug. Then a `ready` row would have nothing behind it, and every later version with this block is broken too, since nobody sends a block that is there. One question to the store for each new block costs $178 a month at our size.

</details>

<details><summary>The journal keeps 30 days. What does a device do after five weeks?</summary>

It gets a 410, takes the full listing, and compares three things: the listing, what it last agreed on, and its disk. The device's own database makes the difference between "deleted there" and "new here", also after a year. Files that it created and never committed get a new `file_id`. A full listing of 5,000 files is about a megabyte, so this is not a disaster, only a comparison that we do not want for every device each minute.

</details>

<details><summary>Why PostgreSQL for five billion files, and not something that scales by itself?</summary>

Because the difficult part is one transaction over five tables, and it stays inside one folder. That is what a relational database does well, and folders are a natural line to cut along. Twelve ordinary databases are well understood. We pay for it with a directory, and with moving a folder by hand when a shard gets full.

</details>

<details><summary>Somebody edits a file on a plane for ten hours, saving every minute. What reaches the others?</summary>

One change. The device compares the disk with what it last agreed on, and not with every save. In between it has nothing to say. When it is online and somebody saves every minute, it waits until the file has been quiet for some seconds, and sends 600 versions in those ten hours. If that is too many, thin out old versions: all of the last day, then one an hour, then one a day.

</details>

<details><summary>What is the weakest point?</summary>

The program on the devices. It has the right to delete people's files, it runs in a million different surroundings, and we cannot call it back. Second is the promise between a `ready` row and its object, for which there is no foreign key. We check it when we write, we sample it every day, and we keep deleted bytes for a week, because we do not believe that we thought of everything.

</details>

## Trade-offs

| Decision | Instead of | Because | Redesign when |
|---|---|---|---|
| Fixed blocks of 4 MB | Content-defined chunks | The average file is 2 MB, large files change in place | A sample shows many inserts in large files |
| Blocks shared in a folder | Shared by everybody | No side channel, one shard, one counter | Hardly ever. Public data without secrets |
| Journal and cursor | A queue for each device | Each change stored once, any absence is alike | Devices need only the newest state |
| A notice without content | The change itself | Every hop may lose it | Half a second matters |
| Conflicted copy | Last writer wins, merging | Nothing is lost, no format must be understood | You own the format: then merge |
| Shards by folder | One database, or shards by person | Restore in half an hour, one transaction | Folders outgrow a machine |
| Versions for 30 days | A number of versions | An attacker cannot push them out | Law or customers ask for longer |

And when is none of this needed? If your program only has to **store** files for its users, and not keep devices in step, take object storage, one table and presigned addresses, and stop at stage 2 with whole files. If ten people want a common folder, buy one of the services below.

## In real systems

**Dropbox** wrote down in 2014 [how its sync worked](https://dropbox.tech/infrastructure/streaming-file-synchronization): files cut into 4 MB blocks named by SHA-256, a journal with a number that grows within each namespace, and a client that "keeps a cursor" for each of them. A commit that names unknown blocks is answered with "need blocks". The same article shows an improvement that we left out: the receiver starts to fetch blocks **before** the commit, so a large file arrives almost as soon as it is sent.

**Dropbox, again, rewrote the client** after years. The reason was not speed. [Files lacked a stable identifier that would be preserved across moves](https://dropbox.tech/infrastructure/rewriting-the-heart-of-our-sync-engine). This is why our `file_id` exists from the first day.

**Magic Pocket** is the store that Dropbox built for these blocks. Its team wrote about the checks that run all the time: ["more than 50% of the workload on our disks and databases is actually our own internal verification traffic"](https://dropbox.tech/infrastructure/pocket-watch). One of the checkers, the Trash Inspector, looks through what is about to be thrown away and verifies that it holds "only blocks that are deleted or have been moved".

**Git** has the same cleaner with the same race. Its manual says that when `git gc` runs beside another process, [there is a risk of it deleting an object that the other process is using](https://git-scm.com/docs/git-gc) but has not referred to yet. Git mostly relies on time: loose objects are kept for two weeks by default. The manual claims only that its measures "significantly mitigate" the problem.

**Syncthing** syncs without a central server. Its blocks are fixed inside a file, and [between 128 KiB and 16 MiB](https://docs.syncthing.net/specs/bep-v1.html) depending on the file. It [recognises conflicts](https://docs.syncthing.net/users/syncing.html) and keeps both files, with `.sync-conflict-` in the name. With no server that says who was first, the older modification time loses. It watches the disk and [scans it again every hour](https://docs.syncthing.net/users/config.html) by default.

## Common mistakes

**Using the time of the file to decide who wins.** Clocks of people's computers are wrong, and copying a file changes its time or keeps it, depending on the program. A device whose clock runs a day ahead wins every conflict for a day.

**Deleting what is missing.** The file is in the listing and not on the disk, so the device removes it on the server. But the external disk was only not plugged in. If the root of the folder has disappeared, or most of its files at once, stop and ask the person.

**Trusting "older than a day" in the cleaner.** The block that everybody shares is the oldest of all. Time makes the race rare, so it will not appear in your tests, only in a letter from a customer.

**Believing the file watcher.** It reports nearly everything. A program that unpacks an archive with 50,000 files fills its buffer, some files are never synced, and the icon says that all is well.

**Promising a snapshot.** Files travel one by one. A program that keeps its data in two files that must fit together, for example a database and its log, can find a new one beside an old one on the other device. Warn people about databases in synced folders.

## Exercises

### 1. A slow line

Someone uploads the 50 GB file (12,800 blocks of 4 MiB) with 10 Mbit/s. How long does it take? The device asks for 1,000 addresses at a time, and each is valid for an hour. What goes wrong if the line drops to 5 Mbit/s, and what is the smallest repair?

<details><summary>Solution</summary>

12,800 × 4,194,304 bytes × 8 bits / 10,000,000 = 42,950 seconds, about 12 hours. 1,000 blocks take 3,355 seconds, or 56 minutes, which just fits. At 5 Mbit/s they take 112 minutes, so nearly half of the addresses expire before they are used, and the store answers 403.

Nothing is lost: the device asks again and gets new addresses for the same rows. But it does so for hundreds of blocks each time. The smallest repair is in the device: ask only for as many blocks as fit into ten minutes at the speed that it sees, here about 90. Making the addresses valid for a day would work too, and would leave keys lying around for a day.

</details>

### 2. Forget to renew

In `race.py`, asking for a block makes it young again: `rows = change(rows, key, old=False)`. Replace this line by `pass`. Predict: is a file lost now? Then run it.

<details><summary>Solution</summary>

No. The result is still "nothing lost", with 193,725 states in place of 193,740. The renewal is not one of the three safety rules. Without it a device is told "it is there", and by the time of the commit the worker may have marked the block. The commit then answers 422, and the device sends the block after all.

So age is about work that is done twice, and the three rules are about loss. If safety depends on a time, some slow day will break it.

</details>

### 3. Turn two lines round

In `sync.py`, change the loop in `sync` so that the cursor moves first: `self.cursor += 1`, then `yield`, then `self.apply(*self.server.journal[self.cursor - 1])`. How many of the 5,000 runs end differently on the three devices, with all other rules in place?

<details><summary>Solution</summary>

2,588 runs differ, and 825 edits are lost. A crash at the `yield` now skips a change for good. The device continues with a file that it believes to be current. Texts are lost as well, because a device that has missed a delete or an edit then gives wrong answers in later comparisons.

The crash rate in the program is much higher than in life. But a million devices, each closed in the middle of something once a week, are 1.7 such moments every second.

</details>

### 4. The film in the company folder

A folder is shared with 10,000 devices in 40 offices. Every Monday somebody puts a new 2 GB film into it. Estimate the traffic and its price at $0.05 a GB. Then design something that lowers it by more than 90%, and say what new danger it brings.

<details><summary>Solution</summary>

20 TB each Monday, about 18,600 GB as Amazon counts, or $930. The notice wakes 10,000 devices in the same second, and they ask for 4.8 million addresses.

Let devices in one office find each other on the local network, and ask neighbours for a block by its hash before they ask us. Then each office fetches the film about once: 40 × 2 GB = 80 GB, 0.4% of before. The devices should also wait a random time of up to a minute, because otherwise all start at the same moment and nobody has anything to give.

The danger: a neighbour could send wrong bytes, or see what you ask for. The hash catches the first: the device checks each block against the hash from **our** journal. For the second, a device may only ask and answer after both have proved that they are members of the folder, for example with a secret that changes when the members change.

</details>

## Check your understanding

```quiz
? A folder contains a 600 MB log file that is not compressed. A program puts a new line at the very top each hour. You use fixed blocks of 4 MB. What is sent each hour?
% Scenario
+ The whole file :: Yes. Every byte moves, so every block gets a new hash. Content-defined chunks would send one or two pieces.
- One block, the first :: The first block pushes some bytes into the second, the second into the third, and so on to the end.
- Two blocks, the first and the last :: That would be right for a change in place and an addition at the end. An insert moves everything between them.
- Nothing, because the old lines are deduplicated :: Deduplication compares whole blocks. The old lines are there, but at other positions in their blocks.
@ chunking

? Why does a cut in content-defined chunking stay where it is, when bytes are inserted far in front of it?
- The position of each cut is stored with the file :: Nothing is stored. The new version is cut from the beginning, without looking at the old one.
- The hash of the whole file so far does not change much :: A hash of everything before would change completely, and so would all cuts.
+ It depends only on the last few bytes before it :: Yes. The window, 64 bytes here, contains the same bytes as before, so the same rule cuts at the same place.
- The insert is always put into a piece of its own :: It lands inside an existing piece, which becomes longer or is cut in two.
@ chunking

? Notifiers lose one notice in a hundred. What do people see?
- One change in a hundred never arrives on some devices :: That would be so if the notice carried the change. Here the change is in the journal.
+ Some changes arrive later, at most about ten minutes :: Yes. The next notice for the folder, a new connection or the device's own question finds everything after its cursor.
- Conflicted copies, because devices have different versions :: A device that is behind causes a conflict only if somebody also edits the same file on it.
- Nothing, because Redis sends the notice again :: Redis pub/sub stores nothing and repeats nothing.
@ sync

? A device gets a 201 lost on the way: its commit was stored, but the answer never came. It sends the same request again. What makes this safe?
- The `base_version`, because a second commit gets a 409 :: That alone would tell the device that somebody else changed the file, and it might make a conflicted copy of its own text.
- The hashes, because equal blocks are stored once :: They save the bytes. The version and the journal row would still be written again.
+ The same `change_id`, which finds the first result :: Yes. The server answers 200 with the number and version of the first time, and writes nothing.
- A timeout that is long enough :: No timeout tells the device whether the change was stored.
@ idempotency

? Your service marks a block `deleting`, commits, and then deletes the object. Commits accept only `ready` blocks. The key of the object is folder / hash. What is still wrong?
% Design challenge
- Nothing: mark first and check at commit are enough :: `race.py` finds a loss in seven steps when only these two rules are there.
- The worker should delete the object before it commits the mark :: That is the naive order. A commit in between would name a block that is gone.
- Devices should wait a day before they send a block again :: The person waits a day, and a delete that hangs longer still hits the new bytes.
+ A block that is sent again has the same key, and the late delete destroys it :: Yes. A random suffix gives the new object its own key, so the old delete cannot touch it.
@ garbage collection

? After a restore of a shard to a state of an hour ago, a device has a file that the server's listing does not contain. What must the device do?
% Scenario
- Delete the file, because it is not in the listing :: This is right in normal times, when the file was deleted elsewhere. After a restore it destroys the last copy.
+ Send the file to the server again :: Yes. The server has forgotten it. For this the 410 must say that a restore happened, because the device cannot see it.
- Nothing, the journal will repair it :: The journal was restored too. The change that created the file is not in it any more.
- Make a conflicted copy :: There are no two texts here, only one that the server does not know.
@ recovery

? The bill is $259,000 a month, of which 76% is storage of blocks and 6% all machines, databases and requests. Which change is worth the most work?
- Rewrite the API in a faster language :: All 41 machines together cost about $2,170 a month.
- Bigger databases, so that fewer shards are needed :: The databases are 4%, and fewer, larger ones cost about the same and take longer to restore.
- Share equal blocks between all people :: It saves perhaps some tens of thousands, and opens the side channel.
+ Move blocks that nobody reads to a cheaper class :: Yes. With the assumptions in the chapter it halves the largest line.
@ cost

? A colleague says: "Let us use deduplication over all customers. The hash is secret, since nobody can guess SHA-256." Explain why this is wrong.
= Nobody needs to guess a hash without knowing the content. An attacker who can write down the likely contents, for example a standard letter with each possible salary, computes their hashes and asks for each whether it is missing. "Not missing" tells them that somebody has this text. And hashes leak, in logs or by a stolen client database. If naming a hash is enough to get a block into one's own folder, a leaked hash is as good as the file. Inside one folder neither matters, because all who may ask may also read.
! Think about contents that differ in only a few places, and about what the answer "not missing" says.
@ deduplication
```

## Summary

- **Cut files into blocks and name them by their hash.** A broken upload continues, a small change sends little, and equal blocks are stored once. Fixed blocks fail when bytes are inserted. **Content-defined chunking** repairs that, and is worth it for large uncompressed streams, not for files of 2 MB.
- **Bytes and facts take different roads.** Devices send blocks straight to object storage with **presigned URLs** that sign the length and the checksum. A file changes only when a small commit names the blocks.
- **The journal is the truth, the notice is a bell.** Each device keeps a **cursor** and moves it after the work. So notices may get lost, and a week's absence is nothing special.
- **`base_version` finds a conflict, and a conflicted copy settles it** without losing or merging anything. The device needs to know what it **last agreed on** to tell "new there" from "deleted here".
- **Destroying is the dangerous part.** Mark first and commit, let every commit check the blocks, and give a block that comes back a new key. Age only saves work.
- **Deduplication stops at the folder**, because "is it missing?" tells a stranger what others have. The same line makes sharding simple.
- **Restores must be planned with the devices:** bytes outlive the oldest backup, cursors become invalid, and nobody deletes what the server has forgotten.

Here a file was a row of bytes, and we did not look inside. A photo is different: people want it small on a phone, large on a screen, and at once, everywhere in the world. One upload becomes up to eight smaller pictures, and somebody must compute them first. What does a visitor see in the meantime, and who pays for the pictures that nobody opens? That is [image hosting](https://sanoy24.github.io/system-design-academy-site/design-image-hosting/index.md).

## Mastery checklist

```checklist
I can explain with an example why one byte at the front changes every fixed block, and why a rolling hash repairs it
I can decide between fixed blocks, content-defined chunks and deltas from the kind of files, and say how to check the decision
I can describe an upload from the hash to the notice, and say what is left if it stops after each step
I can explain why a lost notice costs time and not a change, and what would break if the cursor moved first
I can fill in what a device does for each combination of changed, deleted and unchanged on both sides
I can tell the four-step story in which a cleaner loses a file, and name the three rules that end it
I can explain the side channel of deduplication to a colleague, and what stopping at the folder costs
I can bring back a damaged folder, and a restored database, without letting a device delete the last copy
I can estimate rows, shards, traffic and price for a given number of people, and name the two largest lines
```
