# Object Storage and Large-Scale Storage

> File, block and object storage compared, writes traced through metadata and data nodes, and Reed-Solomon coding built and weighed against copies.

Source: https://sanoy24.github.io/system-design-academy-site/object-storage/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> Whole copies are simple and expensive. Split data into coded pieces, and you save space but work harder at every repair.

A photo site has one server and a folder of uploads. Then there are two servers, and each has half of the photos. Then the disk fills. Someone suggests a bigger disk, then a shared network drive, then three copies of everything. At a few hundred million files, listing a folder takes minutes, a failed disk takes a day to restore, and the bill for three copies is the largest in the company.

Services such as Amazon S3 offer another shape: put bytes under a name, get them back by the name, and ask for almost nothing else. This chapter is about what that narrow contract makes possible inside, and what it costs you outside.

## What you will learn

By the end of this chapter you should be able to:

- Choose between file, block and object storage for a given need.
- Trace a write and a read through metadata and data nodes, and place the commit point.
- Explain why small objects are packed into large volumes, and how compaction and scrubbing work.
- Build parity and Reed-Solomon coding, and compare it with replication in space, repair and reads.
- Estimate durability, and say why correlated failures break the estimate.
- Use multipart upload, range reads, conditional writes, versioning and lifecycle rules correctly.

You need [quorums](https://sanoy24.github.io/system-design-academy-site/quorums/index.md), [consistent hashing](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md) and [consensus](https://sanoy24.github.io/system-design-academy-site/raft-paxos/index.md).

## A cloakroom

At a cloakroom you hand over a coat and get a ticket. You do not know which hook it hangs on, and you do not care. The staff may move it. To change what is in a pocket, you take the coat back and hand it in again.

That is object storage: a name for a whole thing, with its place hidden. The comparison is weak in one way. A cloakroom has one coat. A storage service keeps pieces of it on many machines, so that a burning rack does not take it.

## Three kinds of storage

| Kind | You work with | Change part of it | Typical use |
|---|---|---|---|
| **Block** | Numbered fixed-size blocks, like a disk | Yes | Databases, virtual machine disks |
| **File** | Folders, files, permissions | Yes | Shared working directories |
| **Object** | Whole values under keys, over HTTP | No, replace it | Media, backups, logs, data lakes |

Block storage gives a raw disk, and a file system or database builds on it. File storage adds names in a tree, with rename, locks and writes in the middle of a file. Keeping those promises across many machines takes a lot of coordination. **Object storage** drops most of them. An object is written whole, then never edited. It has a key, the bytes, and some metadata.

Because objects do not change, copies cannot half-disagree, caches are simple, and any machine holding the pieces can serve them.

## Keys, namespace and prefixes

A **bucket** holds objects, and a **key** names one inside it. The namespace of an S3 general purpose bucket is [flat](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-folders.html): `photos/2026/cat.jpg` is one string that happens to contain slashes. A "folder" is a **prefix** that keys share. A listing with a delimiter groups keys by the text up to the next `/`, which gives the appearance of directories.

This has consequences. There is no cheap rename of a folder: every object under it must be copied to a new key and the old one deleted, one by one, with no transaction around them. Counting what is "in a folder" means listing it. (S3 also has a separate **directory bucket** type with a [real hierarchy](https://docs.aws.amazon.com/AmazonS3/latest/userguide/Welcome.html).)

Prefixes also matter for load. S3 documents [at least 3,500 writes or 11,000 reads a second per partitioned prefix](https://docs.aws.amazon.com/AmazonS3/latest/userguide/optimizing-performance.html), scaling gradually, with `503 Slow Down` answers while it does. Partitions follow traffic, and a slash has no special meaning to them.

## Inside: metadata and data apart

A storage service splits into two systems with very different jobs.

```mermaid
flowchart TB
  C["Client"] --> F["Front end"]
  F --> M["Metadata store"]
  F --> D["Data nodes"]
```

The **front end** checks identity and routes. The **metadata store** maps `bucket + key` to a record: size, checksum, version, and where the pieces are. It is small per object but busy, needs ordering and strong consistency, and is partitioned, with each partition typically replicated by [consensus](https://sanoy24.github.io/system-design-academy-site/raft-paxos/index.md). The **data nodes** hold huge amounts of bytes that never change.

### The write path

1. The front end chooses **data nodes** in different failure domains, using a placement rule.
2. It streams the bytes to them, or splits them into coded fragments first.
3. Each node writes and confirms with a checksum.
4. When enough have confirmed, the front end **commits the metadata record**.
5. Only now does it answer success.

Step 4 is the moment the object exists. A crash before it leaves bytes that nothing points to, which wastes space but harms nobody. The opposite order would let a reader find a record whose bytes are missing.

### The read path

The front end looks up the record, fetches the bytes or enough fragments from the nodes, checks them against the checksum, and streams them back. If one copy is slow or damaged, it uses another.

Since [December 2020](https://aws.amazon.com/about-aws/whats-new/2020/12/amazon-s3-now-delivers-strong-read-after-write-consistency-automatically-for-all-applications/), [S3 has strong read-after-write consistency](https://docs.aws.amazon.com/AmazonS3/latest/userguide/Welcome.html): after a successful `PUT` or `DELETE`, later reads and listings show it. An update to one key is atomic, so a reader gets the old object or the new one, never a mixture. Much older advice about "eventually consistent S3" is out of date. Three limits remain. Two concurrent `PUT`s to one key end with last writer wins. Nothing is atomic across keys. And some bucket settings still spread with a delay. Other services that speak the S3 API make their own promises, so check them.

## Many small objects

Storing each object as a file costs more than it seems. To read one, a file system may first read directory entries and the file's inode. Facebook's photo system found that [several disk operations were needed to read one photo](https://www.usenix.org/legacy/event/osdi10/tech/full_papers/Beaver.pdf), mostly for metadata.

Its answer, **Haystack**, appends many photos into large **volume** files of around 100 GB and keeps an index in memory from photo to offset and size, at about 10 bytes per photo on average. A read is then one seek and one read. Each entry, called a **needle**, carries its key, size and checksum.

Appending has the usual [log](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md) consequences. A delete only marks. **Compaction** copies the live objects to a new volume and then drops the old one. And the index can be rebuilt by reading the volume from the start.

## Surviving lost disks

### Replication

Keep three copies on three machines. Any two may be lost. Reads can use whichever is nearest or least busy, and repair is a plain copy. The price is **three bytes stored for every byte**.

### Parity

**Erasure coding** splits data into **k data fragments** and computes **m parity fragments**, each stored on a different machine. The simplest is **XOR** parity. XOR works bit by bit, and anything XORed twice disappears. So with `p = a ⊕ b ⊕ c`, a lost `b` is `a ⊕ p ⊕ c`. One extra fragment protects three, but only against one loss.

### Reed-Solomon

To survive several losses, each parity fragment must be a **different** combination of the data, so that the losses leave enough independent equations to solve. **Reed-Solomon** codes do this. The arithmetic is done in a **finite field** with 256 elements, written **GF(256)**: every byte is a number, addition is XOR, multiplication has its own rule that never leaves the range 0 to 255, and every number except 0 has an inverse. So equations can be solved exactly, with no rounding.

`RS(k, m)` has a useful guarantee: **any k of the k + m fragments rebuild the data**. So any m may be lost.

| Scheme | Bytes per byte | Losses survived | Fragments read to repair one |
|---|---|---|---|
| 3 copies | 3.00 | 2 | 1 |
| RS(6,3) | 1.50 | 3 | 6 |
| RS(10,4) | 1.40 | 4 | 10 |
| LRC(12,2,2) | 1.33 | any 3 | 6 |

The last column is the price. To rebuild one lost 100 MB fragment under RS(10,4), about 1 GB crosses the network and is read from ten disks. A normal read of a healthy object needs no decoding, because the data fragments are the data itself. A read while a fragment is missing, a **degraded read**, must fetch k fragments and compute.

Coding also costs processor time, more round trips for small objects, and more complex updates. That is why systems often replicate new, popular or small data, and **erasure-code it later**, when it cools. Facebook's f4 moved warm data from an [effective replication factor of 3.6 down to 2.8 and then 2.1](https://files.usenix.org/s3fs-public/cdn/osdi14-paper-muralidhar.pdf), using Reed-Solomon(10,4) inside a data center and more coding across sites.

### Local reconstruction codes

Most repairs replace a single fragment. **Local reconstruction codes (LRC)** exploit this. LRC(12,2,2) splits 12 data fragments into two groups of 6, gives each group its own local parity, and adds 2 global parities. One lost data fragment is rebuilt from its group alone: 6 reads, not 12. Azure's [paper](https://www.usenix.org/system/files/conference/atc12/atc12-final181_0.pdf) reports that this cuts overhead to 1.33x and that any three losses can be repaired. Not every set of four can, unlike a Reed-Solomon code with four parities.

## Placement across failure domains

A **failure domain** is a set of things that fail together: a disk, a machine, a rack with its switch and power, a data center, a region. Fragments of one object must go in different domains, at the level you want to survive. [Consistent hashing](https://sanoy24.github.io/system-design-academy-site/consistent-hashing/index.md) or a placement table spreads the choice, with that rule added.

RS(6,3) has 9 fragments. To survive the loss of a whole zone with 3 zones, put 3 in each: losing a zone loses 3, which is just survivable, with nothing left over for a bad disk during the outage. Repair across zones also uses the expensive network. S3 Standard stores objects [across at least three Availability Zones](https://docs.aws.amazon.com/AmazonS3/latest/userguide/DataDurability.html). Copying to another region is a separate decision, covered in [disaster recovery](https://sanoy24.github.io/system-design-academy-site/disaster-recovery/index.md).

## Durability, and how it is calculated

**Durability** is the chance that a stored object is still intact after some time. **Availability** is the chance that you can reach it now. AWS says S3 Standard is [designed for 99.999999999% durability and 99.99% availability over a year](https://docs.aws.amazon.com/AmazonS3/latest/userguide/DataDurability.html). "Eleven nines" is a design figure for the first. It is not a promise of the second, and it says nothing about your own `DELETE`.

The basic calculation is this. Disks fail at some yearly rate. A lost fragment is rebuilt within some hours. Data is lost only if more than m fragments fail inside one such window. If failures are **independent**, each extra fragment multiplies a small probability again, so the result becomes tiny very fast. Faster repair shortens the window and helps as much as better disks.

The weak word is independent. Real disks fail together: one power supply, one bad batch, one firmware bug, one cooling failure, one mistaken command. A study of Google's storage found that [most large bursts of failures are tied to racks](https://static.googleusercontent.com/media/research.google.com/en//pubs/archive/36737.pdf), and that ignoring correlation typically **overestimates availability by at least two orders of magnitude**. So calculated nines are an upper bound. Also outside the formula: software bugs that write wrong data to every copy, operator mistakes, and attackers. These need versioning, [Object Lock and backups](https://sanoy24.github.io/system-design-academy-site/disaster-recovery/index.md), not more fragments.

### Scrubbing and checksums

A disk can return wrong bytes, or lose a sector nobody has read for months. If that is found only after other copies have failed, it is too late. So every object or block carries a **checksum**, verified on each read, and a background job called **scrubbing** reads everything on a schedule, finds damage and repairs it from healthy fragments. Never repair from a copy you have not verified, or compaction and repair will faithfully spread the damage.

## The features you use from outside

### Multipart upload and range reads

A **multipart upload** sends an object in parts: start it, upload parts in any order and in parallel, then **complete** it with the list of parts. A failed part is sent again alone. S3's limits are [10,000 parts of 5 MiB to 5 GiB each (the last may be smaller), and an object of up to 48.8 TiB](https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html). A single `PUT` carries [up to 5 GB](https://docs.aws.amazon.com/AmazonS3/latest/userguide/upload-objects.html), and AWS suggests multipart from about 100 MB. These limits have grown, so do not hard-code old ones.

Parts of an upload that is never completed **stay, and are billed**. Set a lifecycle rule to [abort incomplete uploads](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpu-abort-incomplete-mpu-lifecycle-config.html).

A **range read** asks for some bytes of an object, with the HTTP `Range` header. It lets a video player seek, a download resume, and a query engine read one column of a large file.

An **ETag** identifies a version of the content. It is [not always an MD5 of the bytes](https://docs.aws.amazon.com/AmazonS3/latest/API/API_Object.html): for multipart uploads and some kinds of encryption it is something else. To verify integrity, use the checksum features, not a guess about the ETag.

### Conditional writes

Since [August 2024](https://aws.amazon.com/about-aws/whats-new/2024/08/amazon-s3-conditional-writes/) S3 accepts [preconditions on writes](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html). The first form came then, the second in [November 2024](https://aws.amazon.com/about-aws/whats-new/2024/11/amazon-s3-functionality-conditional-writes/):

- `If-None-Match: *` writes only if the key does not exist.
- `If-Match: <etag>` writes only if the object is still the one you read.

A failed precondition returns `412`. Concurrent operations can also return `409`, and then you retry. This is [compare-and-set](https://sanoy24.github.io/system-design-academy-site/key-value-document/index.md), for one key. It can stop two workers from both creating a result, or stop a lost update. It is not a transaction across keys.

### Versioning, lifecycle and storage classes

With **versioning** on, an overwrite adds a version and a simple delete adds a [**delete marker**](https://docs.aws.amazon.com/AmazonS3/latest/userguide/DeleteMarker.html): a `GET` now answers 404, but old versions remain and can be read by version ID. This protects against mistakes, and it costs storage for every old version until you remove them.

A **lifecycle rule** moves or deletes objects by age: expire logs after 90 days, remove old versions after 30, abort stale uploads.

A **storage class** trades price per byte against retrieval cost, delay and minimum time. S3's [colder classes](https://docs.aws.amazon.com/AmazonS3/latest/userguide/storage-class-intro.html) charge for retrieval and have minimum durations: 30 days for Standard-IA, 90 for the first two Glacier classes, 180 for Deep Archive, which takes hours to restore. One Zone classes live in one zone and do not survive its loss. Moving millions of tiny objects to a cold class can cost more than it saves.

### Presigned URLs

[Stateless scaling](https://sanoy24.github.io/system-design-academy-site/stateless-scaling/index.md) introduced the **presigned URL**, which lets a browser upload or download directly. Treat it as a [bearer token: anyone holding it can use it, repeatedly, until it expires](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html), and an upload to an existing key replaces it. Use short lifetimes, a new random key for each upload, and check the object before you trust it.

## Orphans and garbage collection

Your database says which user owns which photo, and the store holds the photo. They cannot be updated in one transaction, so choose which failure to allow. **Upload first, then record.** A crash leaves an **orphan**, an object nothing refers to. For deletes, remove the record first, then the object. Again the worst case is an orphan, never a broken link.

A **garbage collector** removes orphans: list what is stored, subtract what is referenced, delete the rest. It has a dangerous race: an upload in progress looks exactly like an orphan. So collect only objects **older than a grace period** far longer than any upload, and have the commit check that its data is still there.

## Large file systems

Distributed file systems use the same split with a file interface. The **Google File System** had [one master for metadata, and chunk servers storing 64 MB chunks, three replicas by default](https://static.googleusercontent.com/media/research.google.com/en//archive/gfs-sosp2003.pdf). Clients asked the master where a chunk was, then moved data directly with chunk servers, so the master never carried the bytes. It reclaimed deleted and orphaned chunks lazily. **HDFS** follows the same design and also offers [erasure coding policies such as RS-6-3](https://hadoop.apache.org/docs/stable/hadoop-project-dist/hadoop-hdfs/HDFSErasureCoding.html).

One master limits how many files can exist. GFS's successor, **Colossus**, spreads metadata over many [curators that store it in Bigtable, with clients moving data directly to the disk servers and background custodians repairing it](https://cloud.google.com/blog/products/storage-data-transfer/a-peek-behind-colossus-googles-file-system).

## Build it

### 1. A volume of small objects

Save this as `volume.py`. It packs objects into one file, compacts it, survives a torn write and finds a damaged byte.

```python
import os
import struct
import zlib

HEADER = struct.Struct("<IIB")     # key, size, deleted flag
CRC = struct.Struct("<I")

class Volume:
    """Many small objects appended to one large file."""
    def __init__(self, path):
        self.path = path
        self.index = {}            # key -> (offset, size), in memory
        open(path, "ab").close()
        self.recover()

    def append(self, key, data, deleted=0):
        head = HEADER.pack(key, len(data), deleted)
        with open(self.path, "ab") as f:
            offset = f.tell()
            f.write(head + data + CRC.pack(zlib.crc32(head + data)))
            f.flush()
            os.fsync(f.fileno())
        return offset

    def put(self, key, data):
        self.index[key] = (self.append(key, data), len(data))

    def delete(self, key):
        self.append(key, b"", deleted=1)
        self.index.pop(key, None)

    def record(self, f, offset, size):
        f.seek(offset)
        blob = f.read(HEADER.size + size)
        good = f.read(CRC.size) == CRC.pack(zlib.crc32(blob))
        return good, blob[HEADER.size:]

    def get(self, key):            # one seek, one read
        with open(self.path, "rb") as f:
            good, data = self.record(f, *self.index[key])
        if not good:
            raise ValueError(f"object {key} is damaged")
        return data

    def recover(self):
        """Rebuild the index by reading the file from the start."""
        end = 0
        with open(self.path, "rb") as f:
            while len(head := f.read(HEADER.size)) == HEADER.size:
                key, size, deleted = HEADER.unpack(head)
                good, _ = self.record(f, end, size)
                if not good:
                    break          # torn last write
                if deleted:
                    self.index.pop(key, None)
                else:
                    self.index[key] = (end, size)
                end = f.tell()
        os.truncate(self.path, end)

    def scrub(self):
        with open(self.path, "rb") as f:
            return [k for k, at in self.index.items()
                    if not self.record(f, *at)[0]]

    def compact(self):
        new = self.path + ".new"
        if os.path.exists(new):
            os.remove(new)
        copy = Volume(new)
        for key in self.index:
            copy.put(key, self.get(key))   # a damaged one stops this
        os.replace(new, self.path)
        self.index = copy.index

if os.path.exists("vol.dat"):
    os.remove("vol.dat")
v = Volume("vol.dat")
for key in range(1, 1001):
    v.put(key, bytes([key % 251]) * 1000)
for key in range(1, 1001, 2):
    v.delete(key)
def report(label):
    print(f"{label:<14} {len(v.index)} objects,"
          f" file {os.path.getsize('vol.dat'):,} bytes")

report("after deletes")
v.compact()
report("compacted")

with open("vol.dat", "ab") as f:          # a crash in mid-write
    f.write(HEADER.pack(5000, 1000, 0) + b"half")
v = Volume("vol.dat")
report("after restart")

offset, _ = v.index[10]                   # one bit goes bad on disk
with open("vol.dat", "r+b") as f:
    f.seek(offset + HEADER.size + 500)
    byte = f.read(1)[0]
    f.seek(-1, 1)
    f.write(bytes([byte ^ 1]))
print("scrub finds", v.scrub())
try:
    v.get(10)
except ValueError as err:
    print("read says:", err)
os.remove("vol.dat")
```

```text
after deletes  500 objects, file 1,019,500 bytes
compacted      500 objects, file 506,500 bytes
after restart  500 objects, file 506,500 bytes
scrub finds [10]
read says: object 10 is damaged
```

Deleting half of the objects made the file **larger**, because each delete appends a marker. Compaction halved it. The half record from the "crash" was cut off at restart. A single flipped bit was found by the checksum, and the read failed instead of returning wrong bytes. A real system would now fetch a good copy. This toy stops at the first bad record when it recovers, so damage in the middle would hide everything after it: real volumes keep index checkpoints and other copies.

### 2. Parity and Reed-Solomon

Save this as `rs.py`. The `matrix` function stacks an identity matrix, which leaves the data unchanged, on a **Cauchy matrix**, whose every square part can be inverted. That property is what makes any k rows solvable.

```python
import itertools
import random

# GF(256): a byte is a number; + is XOR; * uses log tables.
EXP, LOG = [0] * 512, [0] * 256
x = 1
for i in range(255):
    EXP[i] = EXP[i + 255] = x
    LOG[x] = i
    x <<= 1
    if x & 256:
        x ^= 0x11d

def mul(a, b):
    return EXP[LOG[a] + LOG[b]] if a and b else 0

def inverse(a):
    return EXP[255 - LOG[a]]

def combine(coefficients, shards):
    """Sum of coefficient * shard, byte by byte."""
    out = 0
    for c, shard in zip(coefficients, shards):
        table = bytes(mul(c, b) for b in range(256))
        out ^= int.from_bytes(shard.translate(table))
    return out.to_bytes(len(shards[0]))

def matrix(k, m):
    """Identity rows keep the data; Cauchy rows make parity."""
    rows = [[int(i == j) for j in range(k)] for i in range(k)]
    rows += [[inverse((k + p) ^ j) for j in range(k)]
             for p in range(m)]
    return rows

def invert(rows):
    """Gauss-Jordan elimination over GF(256)."""
    n = len(rows)
    a = [r + [int(i == j) for j in range(n)]
         for i, r in enumerate(rows)]
    for col in range(n):
        pivot = next(r for r in range(col, n) if a[r][col])
        a[col], a[pivot] = a[pivot], a[col]
        scale = inverse(a[col][col])
        a[col] = [mul(scale, v) for v in a[col]]
        for r in range(n):
            if r != col and a[r][col]:
                f = a[r][col]
                a[r] = [v ^ mul(f, w) for v, w in zip(a[r], a[col])]
    return [row[n:] for row in a]

def encode(data, k, m):
    size = -(-len(data) // k)
    data = data.ljust(size * k, b"\0")
    shards = [data[i * size:(i + 1) * size] for i in range(k)]
    return shards + [combine(row, shards) for row in matrix(k, m)[k:]]

def decode(have, k, m):
    """have maps shard number to bytes. Any k of them will do."""
    if len(have) < k:
        raise ValueError(f"only {len(have)} shards, need {k}")
    use = sorted(have)[:k]
    undo = invert([matrix(k, m)[i] for i in use])
    parts = [have[i] for i in use]
    return b"".join(combine(row, parts) for row in undo)

random.seed(3)
data = random.randbytes(600_000)

# 1. XOR parity: one extra shard, survives one loss.
a, b, c = data[:200_000], data[200_000:400_000], data[400_000:]
p = combine([1, 1, 1], [a, b, c])
print("XOR rebuilds lost b:", combine([1, 1, 1], [a, p, c]) == b)

# 2. Reed-Solomon 6 + 3: try every way of losing three shards.
K, M = 6, 3
shards = encode(data, K, M)
ok = 0
for lost in itertools.combinations(range(K + M), M):
    have = {i: s for i, s in enumerate(shards) if i not in lost}
    ok += decode(have, K, M) == data
print(f"RS({K},{M}): {ok} of "
      f"{len(list(itertools.combinations(range(9), 3)))} "
      "three-shard losses recovered")
try:
    decode({i: shards[i] for i in range(5)}, K, M)
except ValueError as err:
    print("four lost:", err)
print(f"stored {sum(map(len, shards)):,} bytes for {len(data):,}")
print(f"rebuilding one {len(shards[0]):,}-byte shard"
      f" reads {K * len(shards[0]):,} bytes")
```

```text
XOR rebuilds lost b: True
RS(6,3): 84 of 84 three-shard losses recovered
four lost: only 5 shards, need 6
stored 900,000 bytes for 600,000
rebuilding one 100,000-byte shard reads 600,000 bytes
```

All 84 ways of losing three of nine fragments were recovered, and four losses were correctly refused. The last line shows the trade: 1.5 bytes stored per byte, and six bytes read for each byte repaired. It is written for clarity, not speed.

### 3. The durability arithmetic

Save this as `durability.py`. All its inputs are **example assumptions**. It computes one object's yearly chance of loss, first with independent failures, then adding one correlated event a year.

```python
from math import comb

AFR = 0.02            # example: 2% of disks fail in a year
REPAIR_HOURS = 24     # example: time to rebuild a lost fragment
BURST = 0.01          # example: once a year, 1% of all disks
YEAR = 8760           #          die together (power cut, restart)

def more_than(m, n, p):
    """Probability that more than m of n independent things fail."""
    return sum(comb(n, i) * p**i * (1 - p)**(n - i)
               for i in range(m + 1, n + 1))

print("scheme    bytes  survives  yearly loss   with burst")
for name, n, k in (("2 copies", 2, 1), ("3 copies", 3, 1),
                   ("RS(6,3)", 9, 6), ("RS(10,4)", 14, 10)):
    m = n - k
    window = AFR * REPAIR_HOURS / YEAR
    independent = YEAR / REPAIR_HOURS * more_than(m, n, window)
    burst = more_than(m, n, BURST)
    print(f"{name:<9} {n / k:.2f}x {m:>6}     {independent:9.1e}"
          f"    {independent + burst:9.1e}")

print("\n3 copies, all in one rack that burns with chance 0.001:")
rack, disks = 0.001, more_than(2, 3, AFR * REPAIR_HOURS / YEAR)
print(f"  loss per year {rack + YEAR / REPAIR_HOURS * disks:.1e}")
```

```text
scheme    bytes  survives  yearly loss   with burst
2 copies  2.00x      1       1.1e-06      1.0e-04
3 copies  3.00x      2       6.0e-11      1.0e-06
RS(6,3)   1.50x      3       4.1e-13      1.2e-06
RS(10,4)  1.40x      4       3.6e-16      1.9e-07

3 copies, all in one rack that burns with chance 0.001:
  loss per year 1.0e-03
```

With independent failures, RS(10,4) looks absurdly safe. One yearly event that kills 1% of disks together dominates every row. RS(6,3) does no better than 3 copies under it, although it survives one more loss, because it has more fragments that can be hit. And copies placed in one rack are only as safe as the rack: a chance of 1 in 1,000, not 6 in 100 billion. The model is rough: it ignores repair speed after a burst and many other causes. Trust its comparisons more than its digits.

### 4. The S3 API

Start a local S3-compatible server, SeaweedFS. It has no credentials here, so bind it to your own machine only:

```bash
docker run -d --name s3demo -p 127.0.0.1:47020:8333 \
  chrislusf/seaweedfs:4.22 server -s3
```

On PowerShell, write that on one line without the `\`. Wait a few seconds, save this as `s3demo.py`, and remove the container afterwards with `docker rm -f s3demo`.

```python
import hashlib
import re
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:47020"
BUCKET = "/chapter-demo"

def call(method, path, body=None, **headers):
    """One HTTP request. Header names use _ for -."""
    req = urllib.request.Request(BASE + path, body, method=method)
    for name, value in headers.items():
        req.add_header(name.replace("_", "-"), value)
    try:
        with urllib.request.urlopen(req) as res:
            return res.status, res.headers, res.read()
    except urllib.error.HTTPError as err:
        return err.code, err.headers, err.read()

def md5(data):
    return hashlib.md5(data).hexdigest()

call("PUT", BUCKET)
for key in ("photos/2026/cat.txt", "photos/2026/dog.txt",
            "photos/readme.txt"):
    call("PUT", f"{BUCKET}/{key}", key.encode())
query = "list-type=2&prefix=photos/&delimiter=/"
_, _, xml = call("GET", f"{BUCKET}?{query}")
print("keys:           ", re.findall(rb"<Key>(.*?)</Key>", xml))
print("common prefixes:",
      re.findall(rb"<CommonPrefixes><Prefix>(.*?)</Prefix>", xml))

data = bytes(range(256)) * 40_000                       # about 10 MB
key = f"{BUCKET}/big.bin"
_, head, _ = call("PUT", key, data)
same = head["ETag"].strip('"') == md5(data)
print("\nsingle PUT: ETag is the MD5:", same)
status, head, part = call("GET", key, Range="bytes=1000000-1000009")
print("range read:", status, head["Content-Range"], list(part[:4]))

status, _, xml = call("POST", key + "?uploads", b"")
upload = re.search(rb"<UploadId>(.*?)</UploadId>", xml)[1].decode()
size, etags = 5 * 1024 * 1024, []
pieces = [data[i:i + size] for i in range(0, len(data), size)]
for n in reversed(range(1, len(pieces) + 1)):           # any order
    query = f"partNumber={n}&uploadId={upload}"
    _, head, _ = call("PUT", f"{key}?{query}", pieces[n - 1])
    etags.insert(0, head["ETag"])
listed = "".join(
    f"<Part><PartNumber>{n}</PartNumber><ETag>{e}</ETag></Part>"
    for n, e in enumerate(etags, 1))
body = f"<CompleteMultipartUpload>{listed}</CompleteMultipartUpload>"
status, _, _ = call("POST", f"{key}?uploadId={upload}", body.encode())
_, head, got = call("GET", key)
etag = head["ETag"].strip('"')
print(f"multipart, {len(pieces)} parts: status {status},"
      f" bytes equal {got == data}")
print("  ETag ends in", etag[32:],
      "- is it the MD5?", etag == md5(data))

lock = f"{BUCKET}/leader.txt"
call("DELETE", lock)
first = call("PUT", lock, b"worker A", If_None_Match="*")[0]
second = call("PUT", lock, b"worker B", If_None_Match="*")[0]
print("\ncreate only if absent: A", first, " B", second)
_, head, _ = call("GET", lock)
seen = head["ETag"]                    # both workers read this
first = call("PUT", lock, b"A's edit", If_Match=seen)[0]
second = call("PUT", lock, b"B's edit", If_Match=seen)[0]
print("replace only if unchanged: A", first, " B", second)
print("stored:", call("GET", lock)[2])
```

```text
keys:            [b'photos/readme.txt']
common prefixes: [b'photos/2026/']

single PUT: ETag is the MD5: True
range read: 206 bytes 1000000-1000009/10240000 [64, 65, 66, 67]
multipart, 2 parts: status 200, bytes equal True
  ETag ends in -2 - is it the MD5? False

create only if absent: A 200  B 412
replace only if unchanged: A 200  B 412
stored: b"A's edit"
```

The listing shows one key and one "folder" made from a prefix. The single `PUT` produced an MD5 ETag and the multipart one did not. Of two workers that tried to create `leader.txt`, one got `412`. Of two that edited the version they had both read, the second was refused and must read again. This shows one server's behaviour. It says nothing about S3's durability, and another implementation may differ.

### 5. A garbage collector

Save this as `orphans.py`. The collector runs in the middle of an upload.

```python
chunks = {}            # chunk id -> time written
objects = {}           # key -> list of chunk ids (the metadata)

def upload(key, ids, start):
    """Chunks first, metadata last. Yields between the steps."""
    for n, chunk in enumerate(ids):
        chunks[chunk] = start + n
        yield
    missing = [c for c in ids if c not in chunks]
    if missing:
        print(f"  {key}: commit refused, {missing} collected")
    else:
        objects[key] = ids
        print(f"  {key}: committed")

def collect(now, grace):
    used = {c for ids in objects.values() for c in ids}
    for chunk in list(chunks):
        if chunk not in used and now - chunks[chunk] >= grace:
            del chunks[chunk]

def run(title, grace):
    chunks.clear(), objects.clear()
    print(title)
    chunks["crashed-1"] = 0                    # nobody will commit it
    job = upload("video", ["v1", "v2", "v3"], start=100)
    next(job), next(job)                       # two chunks written
    collect(now=102, grace=grace)              # collector runs now
    for _ in job:
        pass
    print("  chunks left:", sorted(chunks))

run("no grace period", grace=0)
run("grace period of 60", grace=60)
```

```text
no grace period
  video: commit refused, ['v1', 'v2'] collected
  chunks left: ['v3']
grace period of 60
  video: committed
  chunks left: ['v1', 'v2', 'v3']
```

With no grace period the collector removed two chunks of a live upload. The commit check saved the store from a broken object, and left `v3` as a new orphan. With a grace period the upload succeeded, and the chunk of the crashed upload was still removed. In a real system the check and the commit must be atomic with respect to the collector, and an upload slower than the grace period must be refused.

## Worked example

A service stores user videos: 2,000 uploads a day, averaging 500 MB, kept for years. Downloads are heavy for a week and then rare. These are example numbers.

**Volume.** 2,000 × 500 MB = 1 TB a day, about 365 TB in the first year of logical data.

**Do not pass bytes through the application.** 1 TB a day is about 11.6 MB/s on average, and peaks are higher. Give browsers presigned multipart uploads. With 16 MiB parts, a 500 MB file is 30 parts, and a dropped connection costs one part.

**Commit point.** The client says "complete". The server checks size and checksum, then marks the video ready in the database. Objects without a ready row are orphans after a few days.

**If you run the storage yourself.** Three copies of 365 TB need 1,095 TB of disk. RS(6,3) needs 548 TB, and it saves half. But repairing a failed 20 TB disk then means reading about 120 TB. Spread over 200 disks, each reads 600 GB, which at 100 MB/s of spare speed is under two hours. Spread repair over many disks, or the window stays long.

**If you use a service.** Keep new videos in the standard class. After 30 days move them to an infrequent-access class with millisecond reads, and compare the retrieval fees with the saving on your real access pattern. Keep versioning on for a short time, and add a rule to abort incomplete uploads.

**Serving.** Put a [CDN](https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/index.md) in front, and let players use range reads.

## Trade-offs

| Choice | Gains | Pays | Suits |
|---|---|---|---|
| Replication | Simple, fast repair and reads | 3x space | Hot and small data |
| Erasure coding | About 1.5x space or less | Repair traffic, CPU | Large, cool data |
| Managed object store | No disks to run | Per-request and egress fees | Most teams |
| Database blob column | One transaction | Bloated backups and cache | Small files, few of them |

You do not need object storage for a few thousand small files on one machine with good backups. Do not use it where you must change bytes in place, append constantly, rename trees or lock files.

## In real systems

**Amazon S3** documents the behaviour this chapter relies on: a flat namespace, strong consistency per key, conditional writes, multipart upload and storage across zones. It does **not** lock objects for concurrent writers.

**Facebook** ran two designs for two temperatures: Haystack for hot photos, packed into replicated volumes, and f4 for warm ones, erasure coded.

**Azure Storage** adopted LRC to cut both its space overhead and its repair reads.

**MinIO** was a popular S3-compatible server to run yourself. Its open source repository was [archived in April 2026 and is marked as no longer maintained](https://github.com/minio/minio). Check the state of any project before you build on it. **SeaweedFS**, used above, is one other choice.

## Common mistakes

**Recording the database row before the upload finishes.** Users see broken images.

**Keeping the only copy of important data with versioning off.** One wrong script deletes it, and durability does not help.

**Treating eleven nines as uptime.** A region can be unreachable while every object is safe. Plan for failed requests, with [retries and backoff](https://sanoy24.github.io/system-design-academy-site/failure-handling/index.md).

**Treating the ETag as an MD5.** Verification fails on the first multipart upload.

**Forgetting incomplete uploads and old versions.** The bill grows while listings show nothing.

**Collecting orphans with no grace period.** It deletes uploads in progress.

**Making a bucket public to share one file.** Use a presigned URL or a CDN with access control.

**Never testing a repair or restore.** An untested path fails when needed.

## Exercises

### 1. Parity by hand

`a = 1100`, `b = 1010`, `c = 0110`. Compute the XOR parity, then recover `b` from the others.

<details><summary>Solution</summary>

`p = a ⊕ b ⊕ c`. `1100 ⊕ 1010 = 0110`, and `0110 ⊕ 0110 = 0000`, so `p = 0000`. Then `b = a ⊕ p ⊕ c = 1100 ⊕ 0000 ⊕ 0110 = 1010`.

</details>

### 2. Choose a code

You have 3 zones and want to survive the loss of one zone **and** one more disk. You consider RS(6,3) with 3 fragments per zone, and RS(8,7) with 5 per zone. Which works, and what does it cost?

<details><summary>Solution</summary>

RS(6,3): a zone takes 3 of 9, leaving exactly the 6 needed. One more loss destroys data. It fails the requirement. RS(8,7): a zone takes 5 of 15, leaving 10, and 8 are needed, so two more may be lost. It works, at 15/8 = 1.88 bytes per byte, with repairs that read 8 fragments, often across zones.

</details>

### 3. Change the assumptions

In `durability.py`, set `REPAIR_HOURS = 240`. Predict which column changes, and by roughly what factor for 3 copies.

<details><summary>Solution</summary>

Only the independent part depends on the repair window. For 3 copies it needs all three to fail in one window. The chance in a window is about `p³`, which grows 1,000 times when `p` grows 10 times, but there are 10 times fewer windows, so the yearly figure grows about 100 times, to about 6e-9. The burst column hardly moves, because the burst term, 1e-6, is far larger.

</details>

### 4. Design

Users replace their profile picture often. Pages cache the old one for days. Design keys and clean-up.

<details><summary>Solution</summary>

Never overwrite. Write each picture to a new key that contains a random id or a content hash, then update the user's row to point to it. Caches can keep any key for a year, because its content never changes. The old object becomes an orphan: delete it after a grace period longer than any cached page, or let the collector find it. Use `If-None-Match: *` so that a mistake can never overwrite an existing picture.

</details>

## Check your understanding

```quiz
? A team wants to rename the "folder" `2025/` holding two million objects in a general purpose S3 bucket. What happens?
% Scenario
- One metadata change renames the prefix :: There is no directory entry to change. The prefix is part of each key.
+ Every object must be copied and deleted :: Yes. Two million separate operations, with no atomic switch.
- Listings update while the bytes stay put :: A key is the object's name. A new name means a new object.
- The bucket must be recreated :: Nothing about renaming needs a new bucket.
@ namespace

? An upload service writes the bytes to data nodes, then commits metadata. It crashes between the two. What can a reader see?
% Failure
+ No object; unreferenced bytes remain :: Yes. The metadata commit is when the object exists.
- A partial object :: Nothing points at the bytes, so no reader can find them.
- An object that fails its checksum :: There is no record to read and compare.
- An error until repair finishes the commit :: Repair restores lost fragments. It does not invent a commit.
@ write path

? Under RS(10,4), how much must be read to rebuild one lost 256 MB fragment?
% Calculation
= Ten fragments of 256 MB each, about 2.56 GB, because any 10 of the 14 are needed to solve for the data. With 3 copies it would be 256 MB. LRC-style local groups reduce this.
! How many fragments does decoding need?
@ erasure coding

? Why does RS(k, m) use different combinations of the data for each parity, rather than m copies of the XOR parity?
% Mechanism
- XOR is too slow for large fragments :: XOR is the cheapest operation involved.
+ Identical parities add no new equation :: Yes. Losing two data fragments leaves two unknowns, which one equation cannot solve.
- XOR cannot be computed across machines :: It can. The problem is the information it holds.
- Copies of parity take more space than other parities :: Every parity fragment has the same size.
@ erasure coding

? A durability model predicts fifteen nines for 3 copies on random disks. What most likely makes reality worse?
% Judgement
- The formula is wrong for three copies :: The arithmetic is right for its assumptions.
- Disks fail less often than assumed :: That would make reality better.
+ Failures are not independent :: Yes. Shared power, racks, batches, software and people take several copies at once.
- Checksums add failure modes :: They find damage early, which improves durability.
@ durability

? Two workers must not both produce `report.csv`. Which request helps?
% Design
+ PUT with `If-None-Match: *` :: Yes. The second writer gets `412` and knows the result exists.
- HEAD first, then PUT if absent :: Both can see "absent" before either writes.
- PUT, then compare the ETag with the MD5 :: That checks content, and the second PUT has already overwritten.
- Turn on versioning :: Both writes are kept as versions. Neither is stopped.
@ conditional writes

? Storage costs rise although listings show the same objects. Which cause fits best?
% Debugging
- Delete markers hold the full data :: A delete marker has no data.
+ Old versions or unfinished uploads :: Yes. Neither appears in a normal listing, and both are billed.
- Range reads create copies :: A range read returns bytes and stores nothing.
- Strong consistency needs extra replicas per read :: Reading does not add stored copies.
@ lifecycle

? Why does a garbage collector need a grace period?
% Mechanism
- To give compaction time to run first :: Orphan collection does not depend on compaction.
- Because listings are eventually consistent in S3 :: S3 listings are strongly consistent.
+ An upload in progress looks like an orphan :: Yes. Its bytes exist and nothing refers to them yet.
- So that deletes can be undone by users :: Versioning serves that purpose.
@ garbage collection

? S3 Standard is designed for eleven nines of durability. Which statement follows?
% Judgement
- Requests fail once in a hundred billion :: That would be availability, which has its own, much lower figure.
- A deleted object can always be recovered :: Only with versioning or a backup.
+ Loss by the service's own failures is designed to be very rare :: Yes. It is a design target for stored data, not for access or your mistakes.
- A second region is never needed :: A region can be unreachable, or an account compromised.
@ durability
```

## Summary

- **Object storage** keeps whole, unchanging values under flat keys. Folders are **prefixes**.
- **Metadata** and **data** are separate. Committing the metadata is when a write happens.
- Small objects are appended into large **volumes**, then **compacted** and **scrubbed**.
- **Replication** is simple and dear. **Erasure coding** saves space and pays in repair traffic. **LRC** makes the common repair cheaper.
- Durability arithmetic assumes independence. **Correlated failures**, bugs and people break it.
- S3 is strongly consistent per key and supports **conditional writes**. Neither gives transactions across keys.
- Upload before you record, and collect **orphans** with a grace period.

Stored data is often only the start. Millions of events land in buckets and logs all day, and someone wants totals, rankings and alerts from them within seconds, while late events are still arriving. That is [stream processing](https://sanoy24.github.io/system-design-academy-site/stream-processing/index.md).

## Mastery checklist

```checklist
I can choose between block, file and object storage and say why.
I can trace a write and name the moment the object exists.
I can rebuild a lost fragment with XOR and explain what Reed-Solomon adds.
I can compare 3 copies with RS(6,3) in space, loss tolerance and repair reads.
I can explain why calculated durability is optimistic.
I can use multipart, range and conditional requests correctly.
I can remove orphans without deleting live uploads.
```
