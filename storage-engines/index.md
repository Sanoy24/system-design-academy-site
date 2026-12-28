# Storage Engines: Pages, Logs and Trees

> Pages and buffer pools, B+tree searches and page splits, write-ahead logging, and LSM trees with memtables, SSTables, tombstones and compaction.

Source: https://sanoy24.github.io/system-design-academy-site/storage-engines/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Write the change to a log before you say "done". After a crash, the log is what brings the data back.

A bank moves 50 from Alice to Bob. The database says "done". One millisecond later the power fails.

When the machine comes back, the money must have moved. Not half of it, with Alice debited and Bob not credited. Yet the disk was never asked to change two places at once, because it cannot. And most of the database's changes, at the moment of the failure, were still only in memory.

The same database must also find one account among a hundred million in a few thousandths of a second, on a device that is far slower than the processor. Both problems are solved by one part of the database, and the choices made there explain why one database is quick to read and another quick to write.

## What you will learn

A **storage engine** is the part of a database that keeps data in files, finds it again and keeps it safe. By the end of this chapter you should be able to:

- Explain why databases read and write in pages, and what a buffer pool does.
- Trace a search through a B+tree and estimate how many pages it touches.
- Explain page splits, and why random keys make indexes bigger.
- State the write-ahead logging rule and say what a crash can and cannot lose.
- Describe an LSM tree: memtable, SSTables, tombstones and compaction.
- Compare the two designs by write, read and space amplification.

You need [relational databases and SQL](https://sanoy24.github.io/system-design-academy-site/relational-sql/index.md), for tables, rows and keys. From [inside a server](https://sanoy24.github.io/system-design-academy-site/inside-a-server/index.md) you need memory, disk, the latency numbers and `fsync`.

## Start with a shop's account books

A shopkeeper keeps a neat ledger with one page per customer. It is easy to look someone up, because the pages are in name order. But writing into it is slow: find the page, find the line, write, put the book back.

During a busy hour the shopkeeper does something else. Every sale goes at the bottom of a **day book**, one line after another, which takes seconds. In the evening they copy the lines into the ledger pages. If someone knocks coffee over the ledger halfway through, the day book still says what should be there.

The day book is a **log**. The ledger is a sorted structure made for finding things. A database has both, for the same reasons. The comparison is weak in one way: a shopkeeper notices a half-written line. A program reading a half-written record after a crash must be given a way to detect it.

## Pages: the unit of everything

A disk is not read one byte at a time. The operating system and the drive move data in blocks, and a database builds on that by dividing its files into **pages** of a fixed size: [8 KB in PostgreSQL](https://www.postgresql.org/docs/current/storage-page-layout.html), [16 KB by default in InnoDB](https://mariadb.com/kb/en/innodb-limitations/) (the engine of MySQL and MariaDB), 4 KB by default in current SQLite. To read one row of 60 bytes, the engine reads the whole page it lives in. To change it, it eventually writes the whole page back.

### Random and sequential

Reading pages that lie next to each other is **sequential I/O**. Reading pages scattered around the file is **random I/O**. On a spinning disk the difference is enormous, because every jump costs about 10 ms of moving the arm. On an SSD there is no arm and the gap is much smaller, but it remains: one large request moves data more efficiently than many small ones, operating systems read ahead when they see a sequence, and SSDs handle a stream of appends with less internal work than scattered overwrites.

So two habits run through every storage engine: **put things that are read together close together**, and **turn scattered writes into sequential ones**.

### The buffer pool

Memory is around a hundred times faster to reach than an SSD read. The engine therefore keeps recently used pages in memory, in the **buffer pool** (PostgreSQL calls it shared buffers, [typically 128 MB](https://www.postgresql.org/docs/current/runtime-config-resource.html) by default, and usually raised).

- A read that finds its page there is a **hit** and costs no I/O.
- A change is made to the page **in memory**. That page is now **dirty**: it differs from the copy on disk.
- Dirty pages are written back later, so that a page changed a hundred times may be written once.
- When the pool is full, a page not used recently is dropped to make room.

That second point is fast and alarming. A committed change may exist only in memory. The log, two sections below, is what makes this safe.

## The heap: where rows live

The simplest way to store a table is to put each new row in any page with room. This pile of pages in no particular order is called a **heap**. (It has nothing to do with the heap data structure or the memory heap.)

Inside a page, PostgreSQL keeps a small array of pointers at the front and the row data packed from the back. A row's address is therefore a pair: **page number and position in the array**. The extra step through the array lets the engine move rows around inside a page without changing their addresses.

You can see the addresses. This loads a million short rows into PostgreSQL 18 and asks for the hidden column `ctid`. (To try it, start a server with `docker run --name pages -e POSTGRES_PASSWORD=learn -d postgres:18` and open `docker exec -it pages psql -U postgres`.)

```text
CREATE TABLE reading (id bigint, note text);
INSERT INTO reading SELECT g, 'sensor reading ' || g
FROM generate_series(1, 1000000) AS g;
SELECT ctid, id FROM reading WHERE id IN (1, 2, 500000);

   ctid    |   id
-----------+--------
 (0,1)     |      1
 (0,2)     |      2
 (3676,64) | 500000
```

Row 500,000 is the 64th entry on page 3676. The whole table took 7,353 pages, about 136 rows a page.

A heap is perfect for adding rows and terrible for finding them. To find `id = 500000` with nothing else to help, the database must read all 7,353 pages. This is a **sequential scan**. We need a structure that says where to look.

## B-trees

The classic answer is the **B-tree**, and in practice its variant the **B+tree**. It is a sorted tree of pages:

- **Leaf pages**, at the bottom, hold the keys in order, each with the value or with the address of the row. In a B+tree, only the leaves hold the data.
- **Internal pages** hold only separator keys and pointers to child pages: "keys below 366 are down here".
- The **root** is the single page at the top.
- Leaves are **linked to their neighbours**, so reading a range means finding its start and then walking sideways.

Database manuals usually say "B-tree" and mean this. [PostgreSQL's B-tree](https://www.postgresql.org/docs/current/btree.html), for one, keeps data in the leaves and links the pages of each level.

```mermaid
flowchart TB
  R["Root<br/>| 300 | 600 |"]
  A["Internal<br/>| 100 | 200 |"]
  B["Internal<br/>| 700 | 800 |"]
  L1["Leaf<br/>100 ... 199"]
  L2["Leaf<br/>200 ... 299"]
  L3["Leaf<br/>600 ... 699"]
  R -->|below 300| A
  R -->|600 and up| B
  A -->|100 to 199| L1
  A -->|200 to 299| L2
  B -->|below 700| L3
```

(Only some children are drawn, and the links between neighbouring leaves are left out.) To find key 250:

1. Read the root. 250 is below 300, so follow the left pointer.
2. Read that internal page. 250 is 200 or more, so follow the pointer to its leaf.
3. Read the leaf, find 250 among its sorted keys, and take the row's address.
4. Read the heap page at that address.

To find everything from 250 to 650, do steps 1 to 3 once, then follow the links from leaf to leaf until a key exceeds 650.

### Fanout: why the tree stays short

The number of children of a page is its **fanout**. A page of 8 KB holds hundreds of keys and pointers, so the fanout is in the hundreds, and the number of keys reachable multiplies by that at every level.

For the million-row table, an index on a `bigint` column came out like this:

```text
CREATE INDEX reading_id ON reading (id);
CREATE EXTENSION pageinspect;
CREATE EXTENSION pgstattuple;

SELECT pg_size_pretty(pg_relation_size('reading_id')) AS size,
       level FROM bt_metap('reading_id');

 size  | level
-------+-------
 21 MB |     2

SELECT avg_leaf_density, leaf_pages FROM pgstatindex('reading_id');

 avg_leaf_density | leaf_pages
------------------+------------
            90.01 |       2733
```

`level 2` is the height of the root above the leaves, so three levels of pages: root, internal, leaf. The 2,733 leaves hold about **366** entries each. (The two extra functions come from the extensions `pageinspect` and `pgstattuple`, shipped with PostgreSQL.) Asking for one row then shows the cost:

```text
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, TIMING OFF, SUMMARY OFF)
SELECT note FROM reading WHERE id = 500000;

 Index Scan using reading_id on reading (actual rows=1.00 loops=1)
   Index Cond: (id = 500000)
   Index Searches: 1
   Buffers: shared hit=4
```

`EXPLAIN` asks the database how it ran the query; [query optimization](https://sanoy24.github.io/system-design-academy-site/query-optimization/index.md) teaches it in full. Here one line matters: **4 pages**, namely three of the index and one of the heap, instead of 7,353.

With a fanout of a few hundred, each further level multiplies the capacity by a few hundred: three levels hold tens of millions of keys, four hold billions. The top levels are tiny (here, about a dozen pages above 2,733 leaves) and stay in the buffer pool, so a search often costs one or two real reads even in a very large table.

### Inserts and page splits

The keys in a leaf stay sorted, so a new key has exactly one place to go. If that leaf is full, the engine performs a **page split**: it allocates a new page, moves part of the entries to it, and adds a separator to the parent. If the parent is full it splits too, and so on upwards. When the root splits, a new root is created and the tree grows one level. The tree grows at the top, so every leaf stays at the same depth.

A split writes several pages and, while it happens, other work on those pages has to be coordinated. It also affects size. Here are two tables with the same million keys, one inserted in increasing order and one in random order:

```text
CREATE TABLE in_order (k bigint PRIMARY KEY);
CREATE TABLE at_random (k bigint PRIMARY KEY);
INSERT INTO in_order SELECT g FROM generate_series(1, 1000000) AS g;
INSERT INTO at_random
SELECT g FROM generate_series(1, 1000000) AS g ORDER BY random();

      name      | leaf_pages | avg_leaf_density | size
----------------+------------+------------------+-------
 in_order_pkey  |       2733 |            90.01 | 21 MB
 at_random_pkey |       3701 |            66.54 | 29 MB
```

The exact numbers for random order vary a little between runs.

- **Increasing keys** always arrive at the right-hand edge. PostgreSQL splits that last page unevenly, leaving it 90% full, its [default fill factor](https://www.postgresql.org/docs/current/sql-createindex.html), and carries on with the new page.
- **Random keys** land anywhere. A full page splits into two partly filled ones, and settles around two-thirds full. The index is about a third larger.

Size is not the whole cost. With increasing keys, only the right edge needs to be in memory to insert. With random keys, such as random UUIDs, every leaf is a target, so once the index no longer fits in the buffer pool, most inserts need a random read first. This is the main reason many teams prefer identifiers that increase with time. [The URL shortener design](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md) covers ways to generate identifiers.

Deleting is the reverse problem: it leaves gaps. PostgreSQL does not merge half-empty neighbours, and only reuses a page once it is completely empty, so an index after heavy deletes [can stay bloated](https://www.postgresql.org/docs/current/routine-reindex.html) until it is rebuilt.

### Relatives of the B-tree

The B+tree answers equality, ranges and sorted order, which is why it is the default. Other structures give up some of that for something else:

| Structure | Good for | Gives up |
|---|---|---|
| Hash index | Exact match on one value | Ranges and ordering |
| Inverted index | Finding rows that contain a word or array element | Costlier updates |
| Block range index (BRIN) | Huge tables whose values follow insertion order | Precision: it narrows to blocks of pages |
| Spatial trees | "What is near this point?" | Simplicity |

Choosing and using indexes is [the next chapter](https://sanoy24.github.io/system-design-academy-site/indexing/index.md). Text search and places on a map return in [search infrastructure](https://sanoy24.github.io/system-design-academy-site/search/index.md).

## The write-ahead log

Return to the bank. A transfer changes two rows, perhaps on two pages, plus their indexes. The disk writes one thing at a time. A crash in the middle leaves a mixture. Worse, one 8 KB page is written by the drive in smaller sectors, so a crash can leave **a single page half old and half new**, called a **torn page**.

Writing every changed page to disk before answering would be slow (many random writes) and still not safe (any of them can be interrupted).

The solution is the **write-ahead log** (WAL): a file that is only ever appended to, in which each change is described **before** it is applied to the data files. The rule, [as PostgreSQL states it](https://www.postgresql.org/docs/current/wal-intro.html), is that data files may be written only after the log records describing those changes have been flushed to permanent storage.

```mermaid
sequenceDiagram
  participant A as Application
  participant D as Database memory
  participant L as Log on disk
  participant F as Data files
  A->>D: change two rows
  D->>D: edit pages in the buffer pool
  A->>D: commit
  D->>L: append records, then fsync
  L-->>D: stored
  D-->>A: done
  Note over D,F: later, in the background
  D->>F: write the dirty pages
```

1. The pages are changed in memory, and a record of each change is prepared for the log.
2. On commit, the engine appends the records, including one saying "this transaction committed", and calls `fsync`, which waits until the drive reports them stored.
3. Only then does it answer "done".
4. The changed pages reach the data files later.

**If the machine crashes,** the database starts up, reads the log and **replays** it: each change that had not reached the data files is applied again. A transaction whose commit record is in the log is preserved. One without it is treated as never having happened. How a database begins and ends transactions, and undoes partial ones, is the subject of [transactions and ACID](https://sanoy24.github.io/system-design-academy-site/transactions/index.md), which also explains **checkpoints**: points at which dirty pages are forced out so that replay can start there instead of at the beginning of time.

**What about torn pages?** A log record that says "change bytes 100 to 140" cannot repair a page that is now garbage. So PostgreSQL writes a [complete image of each page](https://www.postgresql.org/docs/current/wal-reliability.html) into the log the first time the page changes after a checkpoint, and replay starts from that clean copy. The log records also carry checksums, so a half-written record at the end is recognised and discarded.

The full-page image is visible. In this test one small row was changed just after a checkpoint, then a second row on the same page, and the growth of the log was measured each time:

```text
 first_change | second_change
--------------+---------------
        10672 |           112
```

About 10 KB for the first (mostly images of pages touched), **112 bytes** for the second. Over three runs the first varied between 10,600 and 11,800 bytes. The second stayed at 112.

### Why this is fast, and what commit costs

A transaction touching ten scattered pages now waits for **one sequential write**, not ten random ones. And many transactions committing at once can share a single `fsync`: the engine gathers their records and flushes them together. This is **group commit**.

The `fsync` is the expensive part, and it sets a floor on how long a commit takes. Some databases let you skip the wait (`synchronous_commit = off` in PostgreSQL). Commits become much faster, and a crash [can lose](https://www.postgresql.org/docs/current/wal-async-commit.html) the last fraction of a second of transactions that were reported as done. The data stays consistent, but "done" no longer means "safe". That is a business decision, not only a technical one.

The guarantee also rests on the hardware telling the truth. A drive or virtual disk that reports a write as stored while it is still in a volatile cache breaks it. And the log protects against crashes, not against losing the disk: for that you need copies elsewhere, which is [replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md) and backups.

### The log as an idea

Look at what the log is: a sequence of records, **in one agreed order, each with a position**, only ever added to at the end. PostgreSQL calls the position a log sequence number (LSN). Start from a known state, apply the records in order, and you arrive at exactly the same result every time.

That property is useful far beyond recovery:

- A second server that receives the records and applies them becomes a copy of the first. PostgreSQL does this by [shipping its WAL](https://www.postgresql.org/docs/current/warm-standby.html), covered in [replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md).
- A search index or a cache can be kept up to date by following the same stream of changes.
- [Consensus with Raft](https://sanoy24.github.io/system-design-academy-site/consensus-raft/index.md) is, at heart, a way for several machines to [agree on one log](https://raft.github.io/) even when some of them fail.

Keep one caution. Replaying must not do damage when a record is applied twice, because a crash can happen during recovery. "Set the balance to 50" is safe to repeat. "Add 50" is not, unless you remember which records you have already applied, which is exactly what positions are for.

## LSM trees

A B-tree updates data where it lies. Each change to a random key eventually rewrites a page somewhere. For a workload made mostly of writes, such as messages, sensor readings or click events, there is another design: never update in place.

The **log-structured merge tree** (LSM tree) was described by [O'Neil and colleagues](https://www.cs.umb.edu/~poneil/lsmtree.pdf) as an index that defers and batches changes. The form in common use, with these names, appears in Google's [Bigtable paper](https://static.googleusercontent.com/media/research.google.com/en//archive/bigtable-osdi06.pdf):

```mermaid
flowchart TB
  W["Write"] --> L["1. Append to the log"]
  W --> M["2. Memtable<br/>sorted, in memory"]
  M -->|full| S["3. New SSTable<br/>sorted file, never changed"]
  S --> C["4. Compaction<br/>merges SSTables"]
  C --> B["Fewer, larger SSTables"]
```

1. The write is appended to a write-ahead log, so it survives a crash.
2. It is added to the **memtable**, a sorted structure in memory. The write is now complete: no page was read and nothing was overwritten.
3. When the memtable is full, it is written out in one sequential pass as an **SSTable** (sorted string table): a file of keys in order that is **never modified** again. The log up to that point can then be discarded.
4. In the background, **compaction** merges SSTables into new ones and deletes the old.

### Reading

The newest value of a key may be in the memtable or in any SSTable. A read looks in the memtable first, then in the SSTables from newest to oldest, and stops at the first one that has the key. Each file is sorted and has its own small index, so checking one is cheap, but checking many adds up. The worst case is a key that does not exist: every file has to be asked.

The usual help is a **Bloom filter** for each file: a small structure in memory that answers "this key is definitely not here" or "it might be". It never misses a key that is present, but it sometimes says "might" for one that is absent. It lets a read skip most files. How it works is taught with [caching failure modes](https://sanoy24.github.io/system-design-academy-site/distributed-caching/index.md).

### Deleting

You cannot remove a key from a file that is never modified. A delete instead writes a marker called a **tombstone**, which hides older values. The space is freed only when compaction merges the tombstone with everything older. So deleting data makes an LSM database **bigger** before it makes it smaller.

### Compaction

Compaction reads several sorted files and merges them, keeping only the newest value of each key. Because the inputs are sorted, this is one sequential pass. Without it, files pile up, reads slow down and dead data fills the disk. The two main strategies [trade one cost for another](https://github.com/facebook/rocksdb/wiki/Compaction):

- **Tiered** (size-tiered): when there are several files of similar size, merge them into a larger one. Each piece of data is rewritten fewer times, but more files exist, and old versions linger.
- **Leveled:** files are arranged in levels, each about ten times larger than the one above, and within a level (below the first) keys do not overlap. A read checks about one file per level and little space is wasted, but data is rewritten more often.

Compaction is not free work that happens elsewhere. It uses the same disk as your queries. If writes arrive faster than compaction can merge, files accumulate, reads get slower and slower, and the engine eventually has to **slow or stall writes**. A system that looked wonderful in a short load test can fail this way after an hour.

## The three amplifications

Storage engines are compared with three ratios. The names are [used by RocksDB's authors](https://github.com/facebook/rocksdb/wiki/RocksDB-Tuning-Guide), among others.

- **Write amplification:** bytes written to disk for each byte the application wrote.
- **Read amplification:** work done for each read, such as pages or files examined.
- **Space amplification:** size on disk divided by the size of the live data.

**A B-tree.** Change a 100-byte row and, if nothing else on that page changes before it is flushed, 8 KB is written: a write amplification of about 80, plus the log. If many changes hit the same page before the flush, they share that cost. Reads touch one page per level. Pages partly empty give a space amplification of around 1.5 when two-thirds full.

**A leveled LSM tree.** The byte is written to the log, then to an SSTable, then rewritten each time it moves down a level. Merging into a level ten times larger can rewrite up to about ten old bytes per new one, so with several levels the total can reach the tens. The reads may touch a file per level. Old versions take little space, around 10% extra, because the last level holds most of the data.

So "LSM trees write less" is too simple. Their main advantage is that the writes are **large and sequential**, and that a write needs **no read** first. Both designs amplify; they do it at different times and in different patterns.

You cannot minimise all three at once. Merging more often lowers read and space amplification and raises write amplification. Merging less does the opposite.

## Build it

The programs need only Python 3.

### A small log-structured store

Save as `store.py`:

```python
import json
import os
import zlib

class Store:
    """A tiny key-value store: a log, a memtable and SSTables."""

    def __init__(self, folder, limit=4):
        os.makedirs(folder, exist_ok=True)
        self.folder, self.limit = folder, limit
        self.memtable = {}                 # recent writes, in memory
        self.tables = sorted(n for n in os.listdir(folder)
                             if n.endswith(".sst"))       # oldest first
        self.written = 0                   # bytes this object wrote
        self.recover()
        self.log = open(self.path("wal.log"), "ab")

    def path(self, name):
        return os.path.join(self.folder, name)

    def recover(self):
        """Replay the log. Stop at the first damaged record."""
        self.replayed, good = 0, 0
        if not os.path.exists(self.path("wal.log")):
            return
        with open(self.path("wal.log"), "rb") as log:
            for line in log:
                crc, _, body = line.rstrip(b"\n").partition(b" ")
                if (not line.endswith(b"\n")
                        or crc != b"%08x" % zlib.crc32(body)):
                    break                  # half-written by a crash
                key, value = json.loads(body)
                self.memtable[key] = value
                self.replayed += 1
                good += len(line)
        os.truncate(self.path("wal.log"), good)

    def put(self, key, value):
        body = json.dumps([key, value]).encode()
        record = b"%08x %s\n" % (zlib.crc32(body), body)
        self.log.write(record)             # 1. into the log
        self.log.flush()
        os.fsync(self.log.fileno())        # 2. wait for the disk
        self.written += len(record)
        self.memtable[key] = value         # 3. only now apply it
        if len(self.memtable) >= self.limit:
            self.flush()

    def delete(self, key):
        self.put(key, None)                # a tombstone

    def write_table(self, data):
        numbers = [int(n[:-4]) for n in self.tables]
        name = f"{max(numbers, default=0) + 1:04}.sst"
        text = json.dumps(dict(sorted(data.items()))).encode()
        with open(self.path("new.tmp"), "wb") as file:
            file.write(text)
            file.flush()
            os.fsync(file.fileno())
        os.replace(self.path("new.tmp"), self.path(name))  # all or none
        self.written += len(text)
        return name

    def flush(self):
        self.tables.append(self.write_table(self.memtable))
        self.memtable = {}
        self.log.truncate(0)               # the table has it all now

    def read_table(self, name):
        with open(self.path(name), "rb") as file:
            return json.load(file)

    def get(self, key):
        """Return (value, number of SSTables opened)."""
        if key in self.memtable:
            return self.memtable[key], 0
        for opened, name in enumerate(reversed(self.tables), 1):
            data = self.read_table(name)   # newest first
            if key in data:
                return data[key], opened
        return None, len(self.tables)

    def compact(self):
        """Merge every SSTable into one, dropping dead values."""
        merged = {}
        for name in self.tables:           # later tables win
            merged.update(self.read_table(name))
        live = {k: v for k, v in merged.items() if v is not None}
        old, new = list(self.tables), self.write_table(live)
        for name in old:                   # delete oldest first
            os.remove(self.path(name))
        self.tables = [new]

    def size(self):
        return sum(os.path.getsize(self.path(n)) for n in self.tables)
```

Three lines carry the safety. `put` calls `fsync` before changing the memtable. A new table is written under a temporary name and then renamed in one step, so a reader never sees half a file. And `recover` stops at the first record whose checksum does not match.

The order of deletion in `compact` matters too. The merged file has no tombstone for `user3`. If the program died after removing the file with the tombstone but before removing an older one that still holds the value, the deleted user would **come back**. Removing oldest first prevents it.

Now use it. Save as `demo.py`:

```python
import shutil
from store import Store

shutil.rmtree("data", ignore_errors=True)
db = Store("data")

for round_number in range(1, 4):           # the same 8 keys, 3 times
    for i in range(8):
        db.put(f"user{i}", f"visit {round_number}")
db.delete("user3")
for i in range(3):
    db.put(f"extra{i}", "x")

def report(label):
    print(label)
    print(f"  SSTables: {len(db.tables)}, {db.size()} bytes")
    for key in ["extra2", "user0", "user3", "nobody"]:
        value, opened = db.get(key)
        print(f"  {key:<7}{str(value):<9}tables opened: {opened}")

report("Before compaction")
db.compact()
report("After compaction")
```

```text
Before compaction
  SSTables: 7, 540 bytes
  extra2 x        tables opened: 1
  user0  visit 3  tables opened: 3
  user3  None     tables opened: 1
  nobody None     tables opened: 7
After compaction
  SSTables: 1, 185 bytes
  extra2 x        tables opened: 1
  user0  visit 3  tables opened: 1
  user3  None     tables opened: 1
  nobody None     tables opened: 1
```

The missing key `nobody` cost seven file reads, the case a Bloom filter removes. Compaction shrank 540 bytes to 185, since most were old versions.

### Crash it

Save as `crash.py`. A child process writes two records and dies without cleaning up. Then we add half a record, as a crash during a write might leave:

```python
import os
import shutil
import subprocess
import sys
from store import Store

if sys.argv[1:] == ["child"]:
    db = Store("crashed", limit=100)
    db.put("alice", "100")
    db.put("bob", "50")
    os._exit(1)                # die at once: no flush, no close

shutil.rmtree("crashed", ignore_errors=True)
subprocess.run([sys.executable, __file__, "child"])
with open("crashed/wal.log", "ab") as log:     # a torn third record
    log.write(b'1234abcd ["carol", "7')

db = Store("crashed", limit=100)
print("records replayed:", db.replayed)
for name in ["alice", "bob", "carol"]:
    print(name, db.get(name)[0])
```

```text
records replayed: 2
alice 100
bob 50
carol None
```

The two acknowledged writes survived and the torn one was discarded. Be honest about the limit of this test: killing a process does not lose the operating system's page cache, so it would pass even without `fsync`. Only a real power cut, or a tool that simulates one, tests that. A serious engine also flushes the folder after a rename on Linux, handles damage in the middle of files, and much more.

### What an fsync costs

Save as `fsync_cost.py`:

```python
import os
import time

RECORD = b"x" * 100
COUNT = 500

def run(label, per_sync):
    with open("speed.log", "wb") as log:
        start = time.perf_counter()
        for i in range(1, COUNT + 1):
            log.write(RECORD)
            if per_sync and i % per_sync == 0:
                log.flush()
                os.fsync(log.fileno())
        log.flush()
        seconds = time.perf_counter() - start
    print(f"{label:<22}{seconds * 1000:>8.1f} ms"
          f"{COUNT / seconds:>12,.0f} records/s")

run("no fsync", 0)
run("fsync every record", 1)
run("fsync every 50", 50)
os.remove("speed.log")
```

One run on a Windows laptop with an SSD:

```text
no fsync                   0.3 ms   1,777,462 records/s
fsync every record       221.8 ms       2,254 records/s
fsync every 50             6.0 ms      83,777 records/s
```

Your numbers will differ a great deal with the drive and system, and they varied between runs (about 1,200 to 2,400 records a second with an `fsync` each). The ratios are the lesson: waiting for the disk on every record was hundreds of times slower than not waiting, and waiting once per 50 records was more than 30 times faster than waiting every time. The first line is fast because nothing is guaranteed.

## Worked example: a sensor service

A service receives 20,000 readings a second, each about 100 bytes, keyed by sensor and time. Reads are mostly "the last hour for one sensor". All figures are examples.

**Raw volume.** 20,000 × 100 = 2 MB a second, about 173 GB a day.

**B-tree with random page targets.** Suppose there are far more sensors than pages that fit in memory, and readings for one sensor are spread out. In the worst case each insert dirties a different 8 KB page: 20,000 × 8 KB = 160 MB a second of random page writes, **80 times** the raw data, plus 20,000 reads a second to fetch those pages first.

**The same B-tree with time-ordered keys.** If the key starts with time, inserts fill the right-hand edge, many share each page, and the writes fall close to the raw 2 MB a second. But "one sensor, last hour" now has its rows scattered among every other sensor's. Key order decides which side pays.

**An LSM tree.** Writes go to the log and the memtable: 2 MB a second sequentially. With a write amplification of, say, 20 from compaction, the disk writes 40 MB a second, all in large sequential pieces and with no reads first. A query for one sensor finds its keys adjacent within each SSTable.

The LSM design fits this load better. It would be the wrong choice for a user account table read constantly and rarely written, where a B-tree answers each read from one place and has no compaction to compete with.

## Trade-offs

| Concern | B-tree | LSM tree |
|---|---|---|
| Writes | Update pages in place, often random | Append, then merge in the background |
| Point reads | One path through one tree | Memtable plus several files |
| Range reads | Walk linked leaves | Merge results from several files |
| Space | Partly empty pages | Old versions and tombstones until compaction |
| Surprises | Splits and bloat | Compaction falling behind, write stalls |
| Typical users | PostgreSQL, InnoDB, SQLite | RocksDB, Cassandra, Bigtable |

The table describes tendencies. Caching, compression, settings and hardware can reverse a particular comparison, so measure with your own data and keep the test running long enough for compaction or bloat to appear.

## In real systems

**PostgreSQL** stores tables as heaps, with B-tree indexes pointing into them and a WAL for safety, as measured above.

**SQLite** keeps tables and indexes as B-trees in one file. By default it protects changes with a rollback journal, and offers a [write-ahead log mode](https://www.sqlite.org/wal.html) in which readers are not blocked by a writer.

**RocksDB**, a storage engine that many databases embed, is built from a [memtable, sorted table files and a log](https://github.com/facebook/rocksdb/wiki/RocksDB-Overview).

**Apache Cassandra** documents the same parts under its own names: a [commit log, memtables and SSTables](https://cassandra.apache.org/doc/latest/cassandra/architecture/storage-engine.html), merged by compaction.

## Common mistakes

**Believing commit means the data files are updated.** It means the log is safe.

**Turning off `fsync` for speed in production.** A power failure or operating system crash can then corrupt the whole database, not only lose recent writes. PostgreSQL's `synchronous_commit = off` is a much milder choice than `fsync = off`.

**Deleting the WAL to free disk space.** It holds changes that the data files do not have yet.

**Using random identifiers as keys on a large table without thinking.** Inserts then touch every part of the index.

**Testing an LSM database for five minutes.** Compaction debt has not arrived yet.

**Expecting deletes to free space at once.** In both designs, space comes back later, if at all, through cleanup.

**Treating the log as a backup.** It is on the same machine, and it faithfully records your mistaken `DELETE` too.

## Exercises

### 1. Count the pages

A table has 100 million rows, 100 rows per heap page. An index has a fanout of 300 at every level, leaves included. Roughly how many levels does the index need, and how many pages does one lookup read? Compare with a sequential scan.

<details><summary>Solution</summary>

300³ = 27 million, which is too few. 300⁴ = 8.1 billion, so **4 levels**. A lookup reads 4 index pages plus 1 heap page, **5 pages**. A scan reads 100,000,000 ÷ 100 = **1,000,000 pages**. With the upper levels cached, the lookup may need only one or two reads from disk.

</details>

### 2. What survives?

A database has committed T1 and is in the middle of T2, which has changed pages in memory. One of T2's dirty pages has already been written to the data file. Power fails. What happens on restart? Why was it legal to write that page?

<details><summary>Solution</summary>

T1's changes are replayed from the log if they had not reached the files. T2 has no commit record, so its changes must not count. Writing the page early was allowed because the **log records for it were flushed first**, which is all the write-ahead rule demands. The engine must therefore have a way to undo or ignore T2's changes: PostgreSQL ignores row versions made by transactions that never committed, and other engines keep undo records. [Transactions and ACID](https://sanoy24.github.io/system-design-academy-site/transactions/index.md) explains both.

</details>

### 3. Break the store

In `store.py`, change `compact` to delete the newest file first. Describe a crash that would then bring a deleted key back.

<details><summary>Solution</summary>

Suppose the value of `user3` is in file 0002 and its tombstone in file 0006. The merged file contains neither. If files are removed newest first and the program dies after deleting 0006 but before 0002, on restart the only trace of `user3` is the old value in 0002, because the merged file says nothing about it. A read finds it. The deleted data has returned.

</details>

### 4. Count the writes

Add to the end of `demo.py` a line that prints `db.written`, and compute the write amplification, taking the user data to be the length of every key and value written. The run makes 28 writes.

<details><summary>Solution</summary>

```python
data = sum(len(f"user{i}visit {r}") for r in (1, 2, 3)
           for i in range(8))
data += len("user3") + sum(len(f"extra{i}x") for i in range(3))
print(db.written, data, round(db.written / data, 1))
```

It prints `1545 314 4.9`. About five bytes written for each byte of data: the log records with their checksums, the flushed tables and the compaction. The figure for this toy depends on its text format, and says nothing about a real engine. The method, bytes written over bytes of data, is the same.

</details>

### 5. Pick an engine

For each, say which design you would start with and what you would watch: (a) a shop's product catalogue; (b) a chat system storing every message; (c) a table of user sessions, rewritten on every request.

<details><summary>Solution</summary>

- (a) A B-tree. Read often, written rarely, with range and sorted queries. Watch the buffer pool hit rate.
- (b) An LSM tree is a natural fit: constant appends, reads mostly of recent messages in one conversation. Watch compaction backlog and disk space. A B-tree also works at modest volume, and avoiding a second database has real value.
- (c) Either. The problem is heavy rewriting of the same keys: watch table and index bloat in a B-tree, compaction and tombstones in an LSM tree. If losing sessions is acceptable, an in-memory store may be simpler than both.

</details>

## Check your understanding

```quiz
? A query needs one 60-byte row that is not in memory. What does the storage engine read from disk?
- Exactly 60 bytes, the row itself :: Data is moved and cached in fixed-size units.
+ The whole page containing the row :: Yes. Which is why keeping rows that are used together on one page pays off.
- The whole table, to find where the row is :: Only a sequential scan does that. With an index or an address it is not needed.
- Only the log records that created the row :: The log is for recovery. Ordinary reads use the data files and the buffer pool.
@ pages

? Why can a B+tree with a billion keys be only about four or five levels deep?
- It compresses the keys so that all of them fit in the root :: One page cannot hold a billion keys.
- It keeps the whole tree in memory, so depth does not matter :: Large trees do not fit, and depth is still the number of pages on a path.
+ Each page has hundreds of children, so capacity multiplies fast :: Right. That is the fanout.
- It splits the keys into two halves at every level :: That is a binary tree, which would need about thirty levels.
@ B-trees

? After switching primary keys from a counter to random UUIDs, inserts into a large table became much slower. What is the likeliest reason?
% Debugging
+ Inserts now land all over the index, so more pages must be read and split :: Yes. With a counter, only the right-hand edge had to be in memory.
- Random keys cannot be stored in a B-tree, so it became a heap :: A B-tree stores any comparable key.
- A UUID is too long to be written to the write-ahead log :: The log records it like any other value.
- The database must now sort the whole table after each insert :: The tree keeps itself ordered. Nothing sorts the table.
! Where did new keys go before, and where do they go now?
@ page splits

? When may a database write a changed data page to disk?
- Only after the transaction that changed it has committed :: Some engines write earlier and rely on being able to undo or ignore the change.
- Only during a checkpoint, never at any other time :: Pages can be written whenever the engine needs buffer space.
- At any time, since the log is written afterwards :: That order is exactly what write-ahead logging forbids.
+ Only after the log records describing the change are safely stored :: Right. Then a crash can always be repaired from the log.
@ write-ahead log

? A team sets PostgreSQL's `synchronous_commit` to off to speed up writes. What have they accepted?
% Scenario
+ A crash can lose some recently acknowledged transactions :: Yes. The data stays consistent, but "done" is reported before the log is safely stored.
- A crash is likely to corrupt the whole database :: That is the risk of turning `fsync` off, which is a different setting.
- Other sessions can no longer see committed changes :: Visibility is not affected.
- The write-ahead log is no longer written at all :: It is still written, only without waiting for it at commit.
@ durability

? In an LSM tree, what does a delete do at the moment it is requested?
- Finds the key in each SSTable and erases it there :: SSTables are never modified.
- Removes the key from the log so it cannot be replayed :: The log is append-only.
+ Writes a marker that hides older values :: Right. The tombstone and the old values are removed later by compaction.
- Rewrites the newest SSTable without the key :: That would make every delete rewrite a file.
@ LSM trees

? A key-value store on an LSM tree slows down on reads of keys that do not exist. What would help most?
% Architecture analysis
- A larger write-ahead log :: The log is not consulted on ordinary reads.
+ A Bloom filter on each SSTable :: Yes. It rules a file out without reading it, which is the worst case here.
- More frequent `fsync` calls :: That affects how durable writes are, not reads.
- Storing the SSTables in random key order :: Sorted order is what makes searching a file cheap.
! How many files must be checked before the answer "not found" is certain?
@ LSM trees

? A colleague says "LSM trees are better than B-trees because they write less". How would you answer?
% Design challenge
! Count how often one byte is rewritten as it moves through the levels.
! What does a write need to read first in each design?
= It is too simple. An LSM tree rewrites data several times during compaction, so its **write amplification** can be high. Its advantages are that writes are **large and sequential** and need **no read first**. It pays with work spread over several files on reads, space for old versions, and background compaction that can fall behind. The choice depends on the mix of reads and writes, the key pattern and the hardware, and should be measured.
@ trade-offs
```

## Summary

- A database reads and writes **pages**, keeps them in a **buffer pool**, and works to make disk access rare and sequential.
- A **heap** holds rows in no order. A **B+tree** is a shallow, sorted tree with a large **fanout** and linked leaves; inserts can cause **page splits**, and random keys leave pages emptier.
- The **write-ahead log** is flushed before data pages and before "done". After a crash it is replayed.
- A log is an ordered, append-only sequence. That idea returns in replication and consensus.
- An **LSM tree** appends to a log and a **memtable**, flushes immutable **SSTables**, marks deletes with **tombstones** and merges by **compaction**.
- Designs trade **write, read and space amplification** against each other.

You now know what an index is made of. The next question is which indexes a table should have, in what column order, and what each one costs: [database indexing](https://sanoy24.github.io/system-design-academy-site/indexing/index.md).

## Mastery checklist

Tick an item when you can do it without looking back.

```checklist
I can explain why a database works in pages and what the buffer pool saves
I can trace a lookup and a range query through a B+tree
I can estimate the height of an index from its fanout and row count
I can explain why random keys give a larger index and slower inserts
I can state the write-ahead logging rule and say what a crash can lose
I can describe the write and read paths of an LSM tree, including deletes
I can define write, read and space amplification and give an example of each
I ran the store, crashed it and can explain what survived and why
```
