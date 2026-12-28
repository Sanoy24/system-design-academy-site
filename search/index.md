# Search Infrastructure and Indexing

> Trace text into an inverted index, calculate a BM25 score, and learn why new documents appear late, deep paging is slow, and reindexing is hard.

Source: https://sanoy24.github.io/system-design-academy-site/search/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Do not search the texts for a word. Prepare a list for each word of the texts that contain it.

A shop has a search box. A customer types `running shoes` and the database runs `WHERE title LIKE '%running shoes%'`. It reads every row, because an ordinary index is sorted by the start of the text and the pattern has no fixed start. It misses "Shoes for running", because the words are in another order. It misses "run", because the letters differ. And the rows it does find come back in no useful order.

All four problems have the same cause. The database is comparing characters, and the customer is asking about **words and meaning**. A search system changes what is stored, so that finding words is fast and ordering results by usefulness is possible. It also adds a second copy of your data, which must be kept correct.

## What you will learn

By the end of this chapter you should be able to:

- Trace a piece of text through analysis into an inverted index, and answer word and phrase queries from it.
- Calculate a BM25 score and explain why it ranks differently from TF-IDF.
- Explain segments, refresh, merge and deletes, and why a new document is not searchable at once.
- Describe how a sharded search works, and what deep paging and per-shard statistics cost.
- Keep a search index in step with a database, and rebuild it without downtime.
- Choose a spatial index, and say what approximate vector search gives up.

You need [storage engines](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md), [Kafka](https://sanoy24.github.io/system-design-academy-site/kafka/index.md) and [partitioning and sharding](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md).

## The index at the back of a book

To find every page of a cookery book that mentions saffron, you turn to the back and read off `12, 48, 201`. Someone did the reading once, so that every later lookup is short. For saffron **and** rice, you walk the two lists together and keep the numbers on both.

The comparison is weak in two ways. A search index changes all day, and a search engine must decide which page is **most useful** and put it first.

## Analysis: turning text into terms

Before anything is indexed, the text goes through **analysis**: a fixed pipeline that turns it into a list of **terms**, the exact strings the index stores.

1. **Tokenise.** Split the text into **tokens**, roughly words. Splitting on spaces is not enough: think of `e-mail`, `C++`, or Chinese and Japanese, which do not put spaces between words.
2. **Normalise.** Lower-case the tokens, and often fold accents so that `café` and `cafe` match.
3. **Drop stop words** (optional). **Stop words** are very common words such as "the" and "of". Dropping them makes the index smaller, and makes it impossible to search for `to be or not to be`. Elasticsearch's standard analyzer [removes none unless you configure it](https://www.elastic.co/docs/reference/text-analysis/analysis-standard-analyzer).
4. **Stem.** A **stemmer** cuts word endings so that "shoes" and "shoe" become one term. A stem need not be a real word. Stemmers are rules, so they make mistakes: they can join words that should stay apart, and miss forms such as "ran".

The one rule that matters most: **the query must be analysed the same way as the documents.** Otherwise a search for "shoes" looks up a term that was never stored. Analysis is chosen per field and per language, a product code should not be stemmed at all, and changing the analyzer means indexing every document again.

## The inverted index

A table maps a document to its words. An **inverted index** maps each term to the documents that contain it. That list is the term's **postings list**.

| Term | Postings: document (positions) |
|---|---|
| `leather` | 3 (0) |
| `shoe` | 1 (1), 3 (1), 4 (3, 6), 5 (0) |
| `trail` | 1 (3), 2 (0), 5 (13) |

Each posting holds the document number, how often the term occurs there, and often the **positions**, counted in words. The terms themselves live in a sorted **term dictionary**, so one can be found without reading the others.

### AND is a merge

To answer `trail AND shoe`, take the two postings lists, both sorted by document number, and walk them together. Compare the two heads. If they are equal, that document matches: advance both. Otherwise advance the smaller one, since it cannot appear later in the other list. `OR` keeps everything seen, and `NOT` removes what the second list holds.

The work grows with the length of the lists, not with the size of the collection. But a common word has a very long list. If the other word is rare, walking millions of entries to find a thousand is wasteful. So postings are stored in **blocks** with **skip data**: the last document number of each block, and sometimes of groups of blocks. A reader looking for document 8,000,000 can jump over every block that ends before it.

### Compression by gaps

A sorted list of document numbers can be stored as the differences between neighbours, called **gaps** or **deltas**. `1000007, 1000009, 1000018` becomes `1000007, 2, 9`. Common terms have small gaps, and small numbers fit in few bytes. A simple code is **varint**: 7 bits of the number per byte, with the eighth bit saying that more follow.

Lucene, the library inside Elasticsearch and OpenSearch, stores [document gaps in bit-packed blocks of 128](https://lucene.apache.org/core/9_12_0/core/org/apache/lucene/codecs/lucene912/Lucene912PostingsFormat.html), where one bit width fits the largest gap in the block, with leftovers in varint form and skip data between blocks. Formats change between Lucene versions.

### Phrase queries need positions

`"trail running"` must not match "trail map of the running club". The engine first finds documents with both terms, then checks positions: is there a position *p* where `trail` is at *p* and `run` is at *p* + 1? This is why positions are stored, and why phrase queries cost more than plain AND. Removing a stop word must leave its position empty, or "map of running" and "map running" would look the same.

## Ranking: which match is best

A query may match a million documents. The customer reads ten. Each match therefore gets a **score**.

### TF-IDF

Two intuitions come first. A document that uses a query word often is probably more about it: that is **term frequency** (TF). A word that appears in few documents tells you more than a word that appears in most: that is **inverse document frequency** (IDF). The classic score multiplies them and adds over the query terms: `tf × log(N / df)`, where `N` is the number of documents and `df`, the **document frequency**, is how many contain the term.

It has two faults. Ten occurrences score ten times as much as one, although the tenth adds little evidence, so stuffing a page with a word pays. And a long document collects more occurrences just by being long.

### BM25

**BM25** repairs both. It is the default ranking function in Lucene. For one term:

```text
idf    = ln(1 + (N - df + 0.5) / (df + 0.5))
norm   = k1 × (1 - b + b × doc_length / average_length)
score  = idf × tf / (tf + norm)
```

The document's score is the sum over the query terms. Lucene documents [this IDF formula and the defaults `k1 = 1.2` and `b = 0.75`](https://lucene.apache.org/core/9_12_0/core/org/apache/lucene/search/similarities/BM25Similarity.html). Many textbooks also multiply by `(k1 + 1)`. Lucene 8 kept that older form in a separate, [deprecated class](https://lucene.apache.org/core/8_6_0/misc/org/apache/lucene/search/similarity/LegacyBM25Similarity.html). The factor is the same for every term, so it does not change the order of plain text scores, only their size.

- **`k1` controls saturation.** With a document of average length, `tf / (tf + 1.2)` is 0.45 for one occurrence, 0.63 for two, 0.81 for five and 0.94 for twenty. The score rises fast and then flattens. A higher `k1` flattens later.

- **`b` controls the length penalty.** At `b = 0` length is ignored. At `b = 1` the penalty is in full proportion to length. With one occurrence and an average length of 5.17 terms, a 2-term document gets 0.61 of the maximum and a 14-term document gets 0.27.

A score is not a probability. It only orders the results of one query, so do not compare scores across queries or set one fixed cut-off.

Text score is rarely the whole ranking. Shops mix in popularity, stock or location, and a more expensive **reranking** step may reorder the best few hundred.

## How the index changes: segments

A postings list is compact because it is sorted and packed. Inserting into the middle of one would mean rewriting it. So search engines do what [LSM trees](https://sanoy24.github.io/system-design-academy-site/storage-engines/index.md) do: **never change a file, write new ones**.

A **segment** is a small, complete, immutable inverted index over a batch of documents.

```mermaid
flowchart TB
  W["New document"] --> B["Buffer in memory"]
  W --> L["Translog on disk"]
  B -->|refresh| S["New segment: searchable"]
  S -->|merge| M["Larger segment"]
```

1. A new document goes into an in-memory buffer, where searches cannot see it, and the operation is recorded in a log.
2. A **refresh** turns the buffer into a new segment and opens it for searching. The segment may still be only in the operating system's cache, not on disk.
3. A search asks every segment and combines the answers.
4. A **delete** cannot remove anything from a segment. It marks the document as deleted, and searches filter it out.
5. An **update** is a delete of the old version and an add of the new one.
6. A **merge** combines small segments into a larger one, leaving deleted documents out. Only now is the space free.

This gives **near-real-time** search: a document becomes visible after a short delay. Three words are often confused:

| Operation | What it does | What it is for |
|---|---|---|
| Refresh | Makes recent changes searchable | Visibility |
| Translog fsync | Forces the log of operations to disk | Durability |
| Flush | A Lucene commit; starts a new translog | Shorter recovery |

In Elasticsearch, a write is protected by the [translog, which is fsynced before the request is acknowledged under the default `request` durability](https://www.elastic.co/docs/reference/elasticsearch/index-settings/translog). So a document can be safe on disk and not yet searchable, and refreshing more often makes nothing safer.

The refresh interval has a detail that surprises people. The documented default is `1s` (`5s` on Elastic's Serverless offering), but [if you have not set it explicitly, a shard with no search traffic for 30 seconds stops refreshing in the background](https://www.elastic.co/docs/reference/elasticsearch/index-settings/index-modules). The next search to reach it triggers the pending refresh. Setting the value explicitly turns this behaviour off. During a large load, refreshing rarely or not at all saves work: every refresh creates a small segment that must later be merged.

Deleted documents have one more effect. Until a merge, Lucene's document frequency [still counts them](https://lucene.apache.org/core/9_12_0/core/org/apache/lucene/index/IndexReader.html), so scores on a heavily updated index shift a little as merges happen.

## Searching many shards

One machine holds only so much. A large index is split into **shards**, each a complete inverted index over part of the documents, with [replicas](https://sanoy24.github.io/system-design-academy-site/replication/index.md) for more read capacity and safety. Splitting **by document** is the usual choice: every shard can answer any query for its own documents, but every query must ask every shard. That is [scatter-gather](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md).

In Elasticsearch the usual search runs in two phases, called **query then fetch**.

1. The coordinator sends the query to one copy of every shard.
2. Each shard returns only **ids and scores** of its own best results, not the documents.
3. The coordinator merges the lists and picks the winners.
4. It fetches the full documents for the winners alone.

The response is only as fast as the slowest shard, which is [tail latency amplification](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md). If a shard fails or times out, the engine must choose between an error and a partial result that looks complete. Decide which your product can accept, and check the response for failed shards.

### Deep paging

For page 1,000 with 10 results a page, no shard knows which of its documents are the global numbers 9,991 to 10,000. Each must produce its own best 10,000, and the coordinator must merge all of them to throw almost all away. Elasticsearch therefore [limits `from + size` to 10,000 by default](https://www.elastic.co/docs/reference/elasticsearch/index-settings/index-modules).

The better way is a cursor. [`search_after` sends the sort values of the last hit, and a **point in time** keeps the view steady between pages](https://www.elastic.co/docs/reference/elasticsearch/rest-apis/paginate-search-results). Each shard then returns only the next 10 after that position. You give up jumping straight to page 700, which users rarely need. This is [cursor pagination](https://sanoy24.github.io/system-design-academy-site/rest-apis/index.md) again.

### Each shard has its own statistics

IDF depends on how rare a word is. By default Elasticsearch [calculates scores per shard](https://www.elastic.co/blog/practical-bm25-part-1-how-shards-affect-relevance-scoring-in-elasticsearch), from that shard's own counts. If documents are spread evenly by a hash, the counts are alike and the error is small. It grows with tiny indexes, or when you route documents so that each shard holds a different kind. The search type `dfs_query_then_fetch` first gathers term statistics from all shards, at the price of an extra round trip.

## Feeding the index from the database

The search index is a **derived copy**, a [projection](https://sanoy24.github.io/system-design-academy-site/event-sourcing-cqrs/index.md). The database stays the source of truth. The copy must be fed.

Writing to the database and then to the search engine from the application is a [dual write](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md#the-dual-write): a crash between the two leaves them different for ever. Send the changes through a [transactional outbox or change data capture](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md) instead, usually by way of a log such as Kafka, which the indexer reads.

An **indexer** reads the changes in order, builds each search document, often by joining several tables, and writes it. It saves its position only after the write, so after a crash it repeats work and does not lose it.

That means [at-least-once delivery](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md), so writes must be safe to repeat and safe to arrive late:

- Use the database's key as the document id, so a repeat overwrites and does not duplicate.
- Send a version that grows with each change. With Elasticsearch's `version_type=external`, a write [succeeds only if its version is greater than the stored one](https://www.elastic.co/docs/api/doc/elasticsearch/operation/operation-index).
- Treat deletes with care. A delayed older update can bring a deleted document back once the engine has forgotten the version of the deletion. Elasticsearch remembers it for [`index.gc_deletes`, 60 seconds by default](https://www.elastic.co/docs/reference/elasticsearch/index-settings/index-modules). If your delays can be longer, keep a "deleted" marker as an ordinary document and filter it out in queries.

### Rebuilding behind an alias

A new analyzer or a new field needs every document indexed again. An **alias** is a name that points to an index and can be moved.

1. Create `products_v2` with the new settings.
2. Note the current position in the change log, and send changes from there to both `v1` and `v2`, with version checks.
3. Copy all rows into `v2`. A slow copy cannot overwrite a newer change, because its version is lower. A delete during a long copy needs its marker kept, or `gc_deletes` raised on `v2`, or the old row returns.
4. Compare the two: counts, a sample of documents, and the results of common queries.
5. Move the alias from `v1` to `v2` in one operation. Keep `v1` until you trust `v2`.

The application only ever uses the alias. Also run a periodic [reconciliation](https://sanoy24.github.io/system-design-academy-site/cross-service-consistency/index.md) against the database: pipelines drop things, and nobody notices a product that is merely missing from search.

## Measuring quality: precision and recall

**Precision** is the share of returned results that are relevant. **Recall** is the share of all relevant documents that were returned. If 8 of the 10 results are relevant and the collection holds 40 relevant documents, precision is 0.8 and recall is 8 / 40 = 0.2.

They pull against each other: stemming and synonyms raise recall and can lower precision. To measure either you need **judgements**, real queries with documents marked relevant or not. Run that set before each ranking change.

## Places on a map

"Cafés within 500 m" is a search in two dimensions. A B-tree sorted by latitude narrows one of them and leaves a strip around the whole planet.

A **geohash** turns two numbers into one string. It halves the range of longitude, then of latitude, in turn, and writes a bit for which half the point is in. [Five bits make one letter](https://en.wikipedia.org/wiki/Geohash). Each extra letter shrinks the cell, so a shared prefix means a shared cell, and an ordinary sorted index can find everything with that prefix.

The reverse is **not** true. Two points a few metres apart, on opposite sides of a cell boundary, [may share a short prefix or none](https://en.wikipedia.org/wiki/Geohash). The repair is to search the point's cell **and its eight neighbours**, using cells no smaller than the radius, and then to compute the exact distance for each candidate.

Other structures answer the same question:

| Structure | How it divides space | Note |
|---|---|---|
| Geohash | Fixed grid, one string per point | Works in any sorted index |
| **Quadtree** | A square splits into four when full | Small cells where data is dense |
| **R-tree** | Nested boxes around the data | Handles lines and areas |
| S2 and H3 | Hierarchy of cells over a sphere | A region becomes a set of ids |

A **quadtree** adapts to density, which suits a city centre beside an empty sea. It is usually kept in memory. An **R-tree** groups nearby objects under bounding boxes, and is what [PostGIS builds on PostgreSQL's GiST index](https://postgis.net/workshops/postgis-intro/indexing.html): the boxes find candidates, then an exact geometry test checks them. **S2** divides the sphere into [cells starting from the six faces of a cube, numbered along a Hilbert curve into 64-bit ids](http://s2geometry.io/devguide/s2cell_hierarchy), so that cells with near ids are near on the ground. **H3** uses [hexagons, with twelve pentagons at each resolution](https://h3geo.org/docs/core-library/overview/).

All of these share the same pattern: **a cheap, rough filter, then an exact check**. Moving objects add a cost: each movement may change a cell, so the index takes a high write rate.

## Vector and hybrid search

Word matching cannot see that "sofa" and "couch" mean the same without a synonym list. **Vector search** uses a machine-learned model to turn each text into an **embedding**, a list of hundreds of numbers, placed so that texts with similar meaning lie close together. The query is embedded too, and the answer is its nearest neighbours.

Finding the exact nearest means comparing with every vector. **Approximate nearest neighbour** (ANN) indexes look at a small part instead and may miss some true neighbours. **HNSW** (hierarchical navigable small world) links each vector to some near ones, in [layers: a sparse top layer to travel far, denser layers below to home in](https://arxiv.org/abs/1603.09320). The PostgreSQL extension pgvector [searches exactly by default, and an ANN index trades some recall for speed](https://github.com/pgvector/pgvector). The price is memory, slower building, awkward filtering, and results that depend on a model: change the model and every embedding must be computed again.

Vectors are weak where exact words matter, such as a part number `XR-2200`. **Hybrid search** runs both and combines the two rankings. Their scores are on different scales, so adding them is meaningless. **Reciprocal rank fusion** uses only the positions: each list gives a document `1 / (k + rank)`, and the sums are compared. Elasticsearch [uses `k = 60` by default](https://www.elastic.co/docs/reference/elasticsearch/rest-apis/reciprocal-rank-fusion). A document that is second in both lists gets 2/62 = 0.0323, and beats one that is first in only one list, with 1/61 = 0.0164.

## Build it

### 1. Analysis, index and ranking

Save this as `minisearch.py`. It builds an inverted index with positions, answers AND and phrase queries, and scores with TF-IDF and BM25.

```python
import math
import re

STOP = {"a", "an", "and", "for", "in", "of", "the", "to", "with"}

def stem(word):
    """A toy, far weaker than the Porter or Snowball stemmers."""
    if word.endswith(("ches", "shes", "sses", "xes")):
        return word[:-2]                  # "boxes" -> "box"
    for end in ("ing", "s"):
        if word.endswith(end) and len(word) - len(end) >= 3:
            word = word[:-len(end)]
            if end == "ing" and word[-1] == word[-2]:
                word = word[:-1]          # "running" -> "run"
            break
    return word

def analyze(text):
    """Text in, (term, position) pairs out."""
    words = re.findall(r"[a-z0-9]+", text.lower())
    return [(stem(w), i) for i, w in enumerate(words)
            if w not in STOP]

DOCS = {
    1: "Running shoes for trail running",
    2: "Trail map of the running club",
    3: "Leather shoes",
    4: "A guide to shoe repair and shoe care",
    5: "Shoes, socks and everything a runner needs for the long run "
       "on a trail in the hills, with advice about food and water",
    6: "Water bottle",
}

index = {}      # term -> {doc id: [positions]}
length = {}     # doc id -> number of terms
for doc, text in DOCS.items():
    pairs = analyze(text)
    length[doc] = len(pairs)
    for term, pos in pairs:
        index.setdefault(term, {}).setdefault(doc, []).append(pos)

N = len(DOCS)
AVG = sum(length.values()) / N

def terms_of(query):
    return [t for t, _ in analyze(query)]

def match_all(query):
    lists = [set(index.get(t, {})) for t in terms_of(query)]
    return sorted(set.intersection(*lists)) if lists else []

def phrase(query):
    pairs = analyze(query)
    first = pairs[0][1]
    hits = []
    for doc in match_all(query):
        starts = set(index[pairs[0][0]][doc])
        for term, pos in pairs[1:]:
            starts &= {p - (pos - first) for p in index[term][doc]}
        if starts:
            hits.append(doc)
    return hits

def idf(term):
    n = len(index.get(term, {}))
    return math.log(1 + (N - n + 0.5) / (n + 0.5))

def bm25(query, doc, k1=1.2, b=0.75):
    score = 0.0
    for term in terms_of(query):
        tf = len(index.get(term, {}).get(doc, []))
        if tf:
            norm = k1 * (1 - b + b * length[doc] / AVG)
            score += idf(term) * tf / (tf + norm)
    return score

def tf_idf(query, doc):
    return sum(len(index.get(t, {}).get(doc, [])) *
               math.log(N / len(index[t]))
               for t in terms_of(query) if t in index)

print("analyze:", analyze("The Runners were running in the Hills"))
print("postings for 'shoe':", index["shoe"])
print("postings for 'trail':", index["trail"])
print("AND   'trail running':", match_all("trail running"))
print("phrase 'trail running':", phrase("trail running"))
print("phrase 'running shoes':", phrase("running shoes"))
query = "trail shoes"
print(f"\nN={N} average length={AVG:.2f}")
for t in terms_of(query):
    print(f"  {t}: in {len(index[t])} documents, idf={idf(t):.3f}")
print("doc len  tf-idf  bm25  text")
for doc in sorted(DOCS, key=lambda d: -bm25(query, d)):
    if bm25(query, doc):
        print(f"{doc:>3} {length[doc]:>3}  {tf_idf(query, doc):6.3f} "
              f"{bm25(query, doc):5.3f}  {DOCS[doc][:34]}")
```

```text
analyze: [('runner', 1), ('were', 2), ('run', 3), ('hill', 6)]
postings for 'shoe': {1: [1], 3: [1], 4: [3, 6], 5: [0]}
postings for 'trail': {1: [3], 2: [0], 5: [13]}
AND   'trail running': [1, 2, 5]
phrase 'trail running': [1]
phrase 'running shoes': [1]

N=6 average length=5.17
  trail: in 3 documents, idf=0.693
  shoe: in 4 documents, idf=0.442
doc len  tf-idf  bm25  text
  1   4   1.099 0.568  Running shoes for trail running
  2   4   0.693 0.347  Trail map of the running club
  5  14   1.099 0.304  Shoes, socks and everything a runn
  4   5   0.811 0.279  A guide to shoe repair and shoe ca
  3   2   0.405 0.268  Leather shoes
```

In the first line, "were" was kept and "runners" became "runner", which will not match "run". Every stemmer draws such lines somewhere. `AND` finds three documents for "trail running", but the phrase matches only the first. TF-IDF gives the long document 5 the same score as document 1, while BM25 puts it third.

### 2. Gaps and skipping

Save this as `postings.py`. It makes two postings lists over ten million document numbers, compresses them, and intersects them two ways. It takes several seconds.

```python
import random

def to_gaps(ids):
    return [ids[0]] + [b - a for a, b in zip(ids, ids[1:])]

def varint(n):
    """7 bits per byte; the high bit says 'more bytes follow'."""
    out = bytearray()
    while n >= 128:
        out.append((n & 127) | 128)
        n >>= 7
    out.append(n)
    return bytes(out)

def merge_and(a, b):
    i = j = steps = 0
    out = []
    while i < len(a) and j < len(b):
        steps += 1
        if a[i] == b[j]:
            out.append(a[i]); i += 1; j += 1
        elif a[i] < b[j]:
            i += 1
        else:
            j += 1
    return out, steps

def skip_and(short, long, block=128):
    """Jump over whole blocks of the long list by their last id."""
    last = [long[min(i + block, len(long)) - 1]
            for i in range(0, len(long), block)]
    out, b, i, steps = [], 0, 0, 0
    for doc in short:
        while b < len(last) and last[b] < doc:
            b += 1; steps += 1
            i = b * block
        while i < len(long) and long[i] < doc:
            i += 1; steps += 1
        if i < len(long) and long[i] == doc:
            out.append(doc)
    return out, steps

random.seed(7)
DOCS = 10_000_000
common = sorted(random.sample(range(DOCS), 2_000_000))
rare = sorted(random.sample(range(DOCS), 1_000))

for name, ids in (("common", common), ("rare", rare)):
    data = b"".join(varint(g) for g in to_gaps(ids))
    n = len(ids)
    print(f"{name:<6} {n:>9,} ids, as ints {n * 4:>9,} B"
          f" varint {len(data):>9,} B")

a, steps_merge = merge_and(rare, common)
b, steps_skip = skip_and(rare, common)
assert a == b
print(f"\nboth terms: {len(a)} documents")
print(f"merge the two lists: {steps_merge:>9,} steps")
print(f"skip in blocks:      {steps_skip:>9,} steps")
```

```text
common 2,000,000 ids, as ints 8,000,000 B varint 2,000,000 B
rare       1,000 ids, as ints     4,000 B varint     2,169 B

both terms: 195 documents
merge the two lists: 1,999,904 steps
skip in blocks:         77,347 steps
```

The common term is in one document in five, so its gaps are small and take one byte each in place of four. The rare term's gaps take about two. Skipping reaches the same 195 documents in about a twenty-sixth of the steps. Step counts ignore the cost of decoding, so they show the shape of the saving, not a speed.

### 3. Segments

Save this as `segments.py`. Each segment is shown as `documents-deleted`.

```python
class Segment:
    """Written once. Only the set of deleted ids ever changes."""
    def __init__(self, docs):
        self.docs = dict(docs)
        self.deleted = set()
        self.index = {}
        for key, text in self.docs.items():
            for term in set(text.lower().split()):
                self.index.setdefault(term, set()).add(key)

class Index:
    def __init__(self):
        self.segments, self.buffer, self.deletes = [], {}, set()

    def delete(self, key):
        self.buffer.pop(key, None)
        self.deletes.add(key)

    def put(self, key, text):          # update = delete + add
        self.buffer[key] = text

    def refresh(self):
        for seg in self.segments:      # hide old copies and deletions
            gone = self.deletes | set(self.buffer)
            seg.deleted |= gone & set(seg.docs)
        self.deletes = set()
        if self.buffer:
            self.segments.append(Segment(self.buffer))
            self.buffer = {}

    def search(self, term):
        return sorted(k for s in self.segments
                      for k in s.index.get(term, ())
                      if k not in s.deleted)

    def doc_freq(self, term):      # still counts deleted documents
        return sum(len(s.index.get(term, ())) for s in self.segments)

    def merge(self):
        live = {k: t for s in self.segments
                for k, t in s.docs.items() if k not in s.deleted}
        self.segments = [Segment(live)]

def show(label, ix):
    shape = [f"{len(s.docs)}-{len(s.deleted)}" for s in ix.segments]
    print(f"{label:<23} red={ix.search('red')!s:<12}"
          f" df={ix.doc_freq('red')}  segments={shape}")

ix = Index()
ix.put("p1", "red shoe")
ix.put("p2", "red hat")
show("added, not refreshed", ix)
ix.refresh()
show("after refresh", ix)
ix.put("p1", "blue shoe")
show("p1 updated, no refresh", ix)
ix.refresh()
show("after refresh", ix)
ix.delete("p2")
show("p2 deleted, no refresh", ix)
ix.refresh()
show("after refresh", ix)
ix.merge()
show("after merge", ix)
```

```text
added, not refreshed    red=[]           df=0  segments=[]
after refresh           red=['p1', 'p2'] df=2  segments=['2-0']
p1 updated, no refresh  red=['p1', 'p2'] df=2  segments=['2-0']
after refresh           red=['p2']       df=2  segments=['2-1', '1-0']
p2 deleted, no refresh  red=['p2']       df=2  segments=['2-1', '1-0']
after refresh           red=[]           df=2  segments=['2-2', '1-0']
after merge             red=[]           df=0  segments=['1-0']
```

Between a change and the next refresh, searches see the old state, including a document that has been deleted. After the deletes, `red` matches nothing while its document frequency still says 2. Only the merge removes the dead entries.

### 4. Shards

Save this as `shards.py`. The first table scores four equal documents on two shards. The second counts what query then fetch moves.

```python
import heapq
import math
import random

def idf(n_docs, df):
    return math.log(1 + (n_docs - df + 0.5) / (df + 0.5))

# Equal-length documents, each with one of the query words once.
# Shard A is a sports shop's stock, shard B a garden shop's.
shards = {
    "A": {"docs": 1000, "df": {"waterproof": 10, "boots": 400}},
    "B": {"docs": 1000, "df": {"waterproof": 200, "boots": 20}},
}
hits = {"a1 (has 'waterproof')": ("A", "waterproof"),
        "a2 (has 'boots')": ("A", "boots"),
        "b1 (has 'waterproof')": ("B", "waterproof"),
        "b2 (has 'boots')": ("B", "boots")}

total = sum(s["docs"] for s in shards.values())
glob = {t: sum(s["df"][t] for s in shards.values())
        for t in ("waterproof", "boots")}
print("document                 per-shard  global")
for name, (shard, term) in hits.items():
    s = shards[shard]
    print(f"{name:<24} {idf(s['docs'], s['df'][term]):8.3f}"
          f" {idf(total, glob[term]):7.3f}")

# Query then fetch: what moves between shards and coordinator.
random.seed(1)
SHARDS = 5
scores = [sorted((random.random() for _ in range(100_000)),
                 reverse=True) for _ in range(SHARDS)]
print("\n from  size  entries sent to coordinator  documents fetched")
for start in (0, 90, 9_990):
    size = 10
    lists = [s[:start + size] for s in scores]     # each shard's top
    merged = heapq.merge(*lists, reverse=True)
    page = list(merged)[start:start + size]
    print(f"{start:>5} {size:>5} {sum(map(len, lists)):>12,}"
          f" {len(page):>30}")
```

```text
document                 per-shard  global
a1 (has 'waterproof')       4.557   2.252
a2 (has 'boots')            0.916   1.560
b1 (has 'waterproof')       1.608   2.252
b2 (has 'boots')            3.888   1.560

 from  size  entries sent to coordinator  documents fetched
    0    10           50                             10
   90    10          500                             10
 9990    10       50,000                             10
```

With per-shard statistics, a1 scores five times as much as a2, and b1 less than half as much as b2, only because of where each document lives. With global statistics, the two "waterproof" documents tie, as they should. The second table shows the cost of depth: the page is always 10 documents, but the coordinator handles 50,000 entries for page 1,000.

### 5. Feeding an index

Save this as `feed.py`. It delivers two old changes again, late, and then rebuilds behind an alias.

```python
# Changes as they left the database: (log position, product, text).
CHANGES = [
    (1, "p1", "red shoe"),
    (2, "p2", "green hat"),
    (3, "p4", "tan belt"),
    (4, "p1", "red boot"),
    (5, "p2", None),                    # deleted
]
# A retry delivers two of them late, after newer ones.
DELIVERED = CHANGES + CHANGES[:2]

def apply_blind(index, change):
    _, key, text = change
    if text is None:
        index.pop(key, None)
    else:
        index[key] = text

def apply_versioned(index, change):
    version, key, text = change
    if version <= index.get(key, (0, None))[0]:
        return                          # old news
    index[key] = (version, text)        # None stays as a tombstone

def visible(index):
    rows = {k: v[1] if isinstance(v, tuple) else v
            for k, v in index.items()}
    return {k: t for k, t in sorted(rows.items()) if t is not None}

truth, blind, safe = {}, {}, {}
for change in CHANGES:
    apply_blind(truth, change)
for change in DELIVERED:
    apply_blind(blind, change)
    apply_versioned(safe, change)
print("database\n ", visible(truth))
print("no version\n ", visible(blind))
print("version checked\n ", visible(safe))

# Rebuild: fill a new index during changes, then move the alias.
alias = {"products": safe}
snapshot = [(4, "p1", "red boot"),       # the table as of position 5
            (3, "p4", "tan belt")]
new_index = {}
for change in [(6, "p3", "blue scarf"),  # arrive during the copy
               (7, "p1", "black boot"),
               (8, "p4", None)]:
    apply_versioned(alias["products"], change)
    apply_versioned(new_index, change)   # written to both
for row in snapshot:                     # the slow copy lands last
    apply_versioned(new_index, row)
alias["products"] = new_index
print("after swap\n ", visible(alias["products"]))
```

```text
database
  {'p1': 'red boot', 'p4': 'tan belt'}
no version
  {'p1': 'red shoe', 'p2': 'green hat', 'p4': 'tan belt'}
version checked
  {'p1': 'red boot', 'p4': 'tan belt'}
after swap
  {'p1': 'black boot', 'p3': 'blue scarf'}
```

Without a version check the late repeats win: the old title returns and the deleted `p2` is back. With the check, the index matches the database. In the rebuild, the slow copy tries to restore the old `p1` and the deleted `p4`, and both are refused because the live changes have higher versions. The deletion is remembered as a tombstone. Remove the tombstone and `p4` returns.

### 6. Geohash

Save this as `geo.py`.

```python
import math

B32 = "0123456789bcdefghjkmnpqrstuvwxyz"

def geohash(lat, lon, length=7):
    """Halve longitude, then latitude, in turn; 5 bits per letter."""
    ranges = [[-180.0, 180.0], [-90.0, 90.0]]
    value = (lon, lat)
    bits = []
    for i in range(length * 5):
        r = ranges[i % 2]
        mid = (r[0] + r[1]) / 2
        upper = value[i % 2] >= mid
        r[0 if upper else 1] = mid
        bits.append("1" if upper else "0")
    return "".join(B32[int("".join(bits[i:i + 5]), 2)]
                   for i in range(0, len(bits), 5))

def cell_size(length):
    """Height and width of one cell in degrees."""
    bits = length * 5
    return 180 / 2 ** (bits // 2), 360 / 2 ** (bits - bits // 2)

def metres(a, b):
    """Great-circle distance on a sphere (haversine)."""
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    h = (math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) *
         math.sin(math.radians(b[1] - a[1]) / 2) ** 2)
    return 2 * 6_371_000 * math.asin(math.sqrt(h))

def neighbourhood(lat, lon, length):
    """The cell holding the point and the eight around it."""
    dlat, dlon = cell_size(length)
    return {geohash(lat + i * dlat, lon + j * dlon, length)
            for i in (-1, 0, 1) for j in (-1, 0, 1)}

you = (51.5072, -0.0001)                  # just west of Greenwich
cafes = {"east": (51.5072, 0.0001), "west": (51.5072, -0.0060),
         "far": (51.5200, -0.0001)}
mine = geohash(*you)
print("you ", mine)
for name, at in cafes.items():
    code = geohash(*at)
    shared = 0
    while shared < 7 and code[shared] == mine[shared]:
        shared += 1
    print(f"{name:<5}{code}  shares {shared} letters,"
          f" {metres(you, at):6.0f} m away")

LENGTH, RADIUS = 6, 500
codes = {n: geohash(*at) for n, at in cafes.items()}
prefix = [n for n, c in codes.items() if c.startswith(mine[:LENGTH])]
cells = neighbourhood(*you, LENGTH)
nine = [n for n, c in codes.items() if c[:LENGTH] in cells]
exact = [n for n in nine if metres(you, cafes[n]) <= RADIUS]
print(f"\nsame cell of length {LENGTH}: {prefix}")
print(f"nine cells:            {nine}")
print(f"then filter {RADIUS} m:     {exact}")
h, w = cell_size(LENGTH)
print(f"a length {LENGTH} cell here is about "
      f"{h * 111_195:.0f} m by "
      f"{w * 111_195 * math.cos(math.radians(you[0])):.0f} m")
```

```text
you  gcpvpbx
east u10j008  shares 0 letters,     14 m away
west gcpvpbe  shares 6 letters,    408 m away
far  gcpvpfz  shares 5 letters,   1423 m away

same cell of length 6: ['west']
nine cells:            ['east', 'west']
then filter 500 m:     ['east', 'west']
a length 6 cell here is about 611 m by 760 m
```

The café 14 m east shares **no** letters with you, because the Greenwich meridian is a boundary at the very first split. The café 408 m west shares six. A prefix search finds only the distant one. The nine-cell search finds both.

### 7. PostgreSQL's full-text search

PostgreSQL has analysis, an inverted index (GIN) and ranking built in. Start a server, save the SQL below as `fts.sql`, and run it:

```bash
docker run -d --name search-pg -e POSTGRES_PASSWORD=pw postgres:18
docker cp fts.sql search-pg:/tmp/fts.sql
docker exec search-pg psql -U postgres -q -f /tmp/fts.sql
```

Wait a few seconds after the first command. Remove the container afterwards with `docker rm -f search-pg`.

```sql
CREATE TABLE product (
  id     int PRIMARY KEY,
  title  text NOT NULL,
  words  tsvector GENERATED ALWAYS AS
         (to_tsvector('english', title)) STORED);
CREATE INDEX product_words ON product USING gin (words);

INSERT INTO product (id, title) VALUES
  (1, 'Running shoes for trail running'),
  (2, 'Leather shoes'),
  (3, 'A guide to shoe repair and shoe care'),
  (4, 'Trail map of the running club');
INSERT INTO product (id, title)
  SELECT g, 'Water bottle number ' || g
  FROM generate_series(5, 20000) g;
VACUUM ANALYZE product;

SELECT id, ts_rank(words, q) AS rank, title
FROM product, websearch_to_tsquery('english', 'trail shoe') q
WHERE words @@ q ORDER BY rank DESC, id;

EXPLAIN (COSTS OFF) SELECT id FROM product
WHERE words @@ websearch_to_tsquery('english', 'leather shoe');
```

This output is from PostgreSQL 18.4. The rank is a small number with no meaning of its own:

```text
 id |    rank     |              title              
----+-------------+---------------------------------
  1 | 0.098500855 | Running shoes for trail running
(1 row)

                            QUERY PLAN                            
------------------------------------------------------------------
 Bitmap Heap Scan on product
   Recheck Cond: (words @@ '''leather'' & ''shoe'''::tsquery)
   ->  Bitmap Index Scan on product_words
         Index Cond: (words @@ '''leather'' & ''shoe'''::tsquery)
(4 rows)
```

The `tsvector` column holds the analysed title, and the plan shows the GIN index in use.

Two limits matter. The built-in ranking functions [use no global information](https://www.postgresql.org/docs/current/textsearch-controls.html), so there is no IDF: a rare word weighs no more than a common one. That is not BM25. And a GIN index may hold new entries in an [unsorted pending list until vacuum or a size limit moves them](https://www.postgresql.org/docs/current/gin.html), which every search must also scan.

## Worked example

An online shop has 2 million products, 20 price or stock changes a second, and 300 searches a second at peak. These are example numbers.

**Start with PostgreSQL?** For search by title and description, filtered by category and ordered mostly by sales, full-text search needs no second system, pipeline or lag. Choose it, and measure.

**What would force a change?** Relevance that must weigh rare words (BM25), typo tolerance, synonyms per language, counts beside every filter, or search load that hurts the transactional database. Suppose the shop needs the first three.

**Size the index.** Say each product's indexed fields come to 2 KB, and the index is about as large as the text: 4 GB for one copy. Measure this with a sample, because it depends heavily on the fields. That fits one shard easily. More shards would add fan-out and uneven statistics for no gain. Keep **one primary shard and two replicas**: 12 GB on disk, and any copy can answer a search.

**Plan the freshness.** 20 changes a second is small. With a change feed of about a second and a refresh of 1 s, a change is searchable in about 2 s, when nothing is backed up. So never read your own write through search: after a seller saves a product, show it from the database.

**Do not trust the index with money.** The stock and price in a result may be seconds old. Check both against the database at checkout.

## Trade-offs

| Choice | Good at | Pays with | Suits |
|---|---|---|---|
| `LIKE '%x%'` scan | Nothing to set up | Reads all rows; no ranking | Small admin tables |
| Database full text | One system, no lag | Simpler ranking and analysis | Most applications at first |
| Search engine | Ranking, analysis, sharding | A second copy to run and feed | Search is the product |
| Vector search | Matching by meaning | Memory, models, approximation | Natural-language queries |

You do not need a search engine for lookups by id or a few fields, or for data small enough to filter in the database.

## In real systems

**Elasticsearch and OpenSearch** are both built on Lucene, though their settings and features now differ. Their history matters for licensing. In January 2021 Elastic announced that from version 7.11 the code would move [from Apache 2.0 to a choice of SSPL or the Elastic License](https://www.elastic.co/blog/licensing-change). OpenSearch is a fork [derived from Elasticsearch 7.10.2, under Apache 2.0](https://opensearch.org/faq/). In August 2024 Elastic [added AGPL as a further option](https://www.elastic.co/blog/elasticsearch-is-open-source-again), and in September 2024 AWS [moved OpenSearch to a foundation under the Linux Foundation](https://www.linuxfoundation.org/press/linux-foundation-announces-opensearch-software-foundation-to-foster-open-collaboration-in-search-and-analytics).

**GitHub** built its own code search. Words are the wrong unit for code, so it indexes [**ngrams**, short runs of characters](https://blog.github.com/engineering/architecture-optimization/the-technology-behind-githubs-new-code-search/), which find substrings. It shards by the content's Git object id, which spreads documents evenly and stores identical files once, and each query goes to every shard. The same post reports that the pipeline can re-index the corpus in about 18 hours.

**Redis** keeps places in a [sorted set whose score is a 52-bit geohash](https://redis.io/docs/latest/commands/geoadd/), and searches an area by checking the cell and its eight neighbours, then discarding what lies outside the shape. It treats the Earth as a sphere and documents an error of up to 0.5%.

**Uber** published H3, and uses hexagonal cells for [pricing and dispatch, measuring supply and demand in each](https://www.uber.com/blog/h3/). Its stated reason for hexagons is that they reduce the error introduced as people move through a city.

## Common mistakes

**Analysing documents and queries differently.** The term looked up was never stored, and the search returns nothing, with no error.

**Treating the search index as the source of truth.** It may lag, lose documents in the pipeline, or need a rebuild. Keep the truth elsewhere.

**Refreshing after every write to make tests pass.** In production it creates a flood of tiny segments and heavy merging.

**Searching only one geohash cell.** Users near a boundary get missing or distant results, and only some users, so tests in one place pass.

## Exercises

### 1. By hand

A collection has `N = 1,000` documents. A term appears in 10 of them, and occurs 3 times in a document of average length. Calculate its BM25 contribution with the defaults.

<details><summary>Solution</summary>

`idf = ln(1 + (1000 - 10 + 0.5) / 10.5) = ln(95.33) = 4.557`. For average length, `norm = k1 = 1.2`. So `tf / (tf + norm) = 3 / 4.2 = 0.714`, and the score is `4.557 × 0.714 = 3.26`.

</details>

### 2. Turn the knobs

In `minisearch.py`, set `b=0`, and predict the new order for "trail shoes". Then run it.

<details><summary>Solution</summary>

With `b = 0`, `norm` is 1.2 for every document, so only counts and IDF matter. Documents 1 and 5 hold both words once and tie at 0.516, followed by 2 (0.315), 4 (0.276) and 3 (0.201). The long document 5 no longer pays for being long.

</details>

### 3. A late delete

A product is deleted at version 9. Two minutes later a retried write of version 8 arrives at an Elasticsearch index with default settings, using external versions. What happens, and what would you change?

<details><summary>Solution</summary>

The version of the deletion is remembered for `index.gc_deletes`, 60 seconds by default. After two minutes it is gone, so version 8 is accepted and the deleted product reappears. Keep a `deleted: true` document at version 9 and filter it from results, or raise the setting above the longest possible delay. A queue's retention and dead-letter replays can make that delay days, so the marker is safer.

</details>

### 4. Design

Drivers send their position every 4 seconds. Riders ask for the nearest free drivers. 100,000 drivers are on line (an example number). Design the index.

<details><summary>Solution</summary>

That is 25,000 updates a second, and only the latest position matters. Keep it in memory, not in a search engine whose segments would churn. Map each driver to a cell (geohash, S2 or H3) and keep a set of drivers per cell. An update touches the index only when the driver changes cell. A query reads the rider's cell and the ring around it, widening if too few are found, then sorts by exact distance or travel time. Shard by region, and query two shards at a border. Expire drivers who stop reporting.

</details>

## Check your understanding

```quiz
? A search for "boots" returns nothing, although many titles contain "Boots". The documents were indexed with lower casing and stemming. What is the likely cause?
% Debugging
- The index needs a merge before lower-cased terms appear :: Merging combines segments. It does not change which terms exist.
+ The query is not analysed like the documents :: Yes. The index holds `boot`, and the raw query string is a different term.
- BM25 scored every match as zero because the word is common :: Lucene's IDF is always above zero.
- Too few shards :: A shard count affects capacity and statistics, not whether a term matches.
@ analysis

? Page A uses a word 40 times and page B uses it 4 times. Both have average length. With default BM25, how do their term parts compare?
% Calculation
- A scores ten times as much :: That is raw TF-IDF. BM25 saturates.
+ A scores somewhat more, far less than double :: Yes. 40/41.2 = 0.97 against 4/5.2 = 0.77.
- They score the same :: The function still rises with every occurrence, only slowly.
- B scores more, because A is stuffed :: BM25 does not punish repetition as such. It only penalises length.
@ BM25

? A test indexes a document and searches at once. It fails now and then. Why, and what is the honest fix?
% Scenario
= The document is in the buffer or log but no refresh has made a segment searchable yet. In the test, wait for the refresh (Elasticsearch can hold the response until one happens) rather than force a refresh after every write in production. In the product, show the user's own new data from the database.
! Which step makes a document visible?
@ near-real-time

? Elasticsearch has acknowledged a write under default translog durability, and the node loses power before the next refresh. What happens to the document?
% Failure
- It is lost, because it was never refreshed :: Refresh controls visibility. The log protects the operation.
+ It is recovered from the translog :: Yes. The log was fsynced before the acknowledgement.
- It survives only if a flush had happened :: A flush shortens recovery. The translog covers what is not yet committed.
- It is recovered from the database by itself :: The engine knows nothing about your database.
@ durability

? A dashboard lets users jump to result 500,000 of a sharded search. What is the problem?
% Scenario
- The last shard holds those results, so it becomes hot :: Ranks are spread over all shards. No shard owns a range of the ranking.
+ Every shard must produce 500,000 entries to be merged :: Yes, and the coordinator discards nearly all of them.
- BM25 scores become negative that deep :: They do not. Lucene's formula stays positive.
- Nothing, because only 10 documents are fetched :: The fetch is small. The query phase is not.
@ deep paging

? The indexer can receive old changes again after newer ones. Which protects the index?
% Design
- A larger refresh interval :: That delays visibility and orders nothing.
- A new document id for every change :: Then each change adds another copy of the product.
+ A version from the source, checked on write :: Yes. An older version is refused, and deletions need their version kept too.
- Writing from the application to both stores :: That brings in the dual write and still has no order.
@ feeding

? A user stands 10 m from a café and the app does not list it, though it searches by the user's geohash prefix. What is the fix?
% Debugging
- Use a longer prefix for accuracy :: A longer prefix is a smaller cell, which misses even more.
- Store latitude and longitude in two B-tree indexes and drop cells :: It can work, but each index alone returns a huge strip.
+ Search the neighbouring cells, then filter by distance :: Yes. Close points can lie across a boundary with little or no shared prefix.
- Switch the café's coordinates to longitude first :: Order matters to some APIs, but the symptom here is at a boundary.
@ geospatial

? A search returns 10 results, 6 of them relevant. The index holds 30 relevant documents. What are precision and recall?
% Calculation
+ 0.6 and 0.2 :: Yes. 6 of the 10 returned, and 6 of the 30 that exist.
- 0.2 and 0.6 :: The two are swapped. Precision is measured over what was returned.
- 0.6 and 0.6 :: Recall is divided by all relevant documents, not by the results.
- 0.33 and 0.2 :: That divides 10 by 30 for precision, which counts irrelevant results as hits.
@ quality

```

## Summary

- Queries must go through the same **analysis** as documents.
- An **inverted index** maps a term to a **postings list**, compressed by gaps, with positions for phrases.
- **BM25** weighs rare words, lets repetition **saturate** and penalises length.
- **Segments** are immutable: **refresh** gives visibility, the **translog** durability, **merge** reclaims space.
- Sharded search is **scatter-gather**, with costs for deep pages and local statistics.
- The index is a **derived copy**: feed it with versions, and rebuild behind an **alias**.

A search index holds pointers and short fields. The photos, videos and documents they point to can be a thousand times larger, and must survive disk failures for years. Where do those bytes live, and how are they kept without three full copies of everything? That is [object storage](https://sanoy24.github.io/system-design-academy-site/object-storage/index.md).

## Mastery checklist

```checklist
I can analyse a sentence into terms and say what each step loses.
I can answer AND and phrase queries from postings lists by hand.
I can calculate a BM25 score and explain what k1 and b change.
I can explain the difference between refresh, fsync and flush.
I can say what query then fetch moves and why deep pages are costly.
I can feed an index so that repeated and late changes do no harm.
I can rebuild an index behind an alias without downtime.
I can find nearby places without losing those across a cell boundary.
```
