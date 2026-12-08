# Data structures for scale: geo indexes, probabilistic structures, Merkle trees and CRDTs
<!-- day: 5 | short: Data structures -->

Large systems rely on a handful of clever data structures that trade a little accuracy or flexibility for huge savings in memory and time. When an interviewer asks "how do you find drivers within 2 km?", "how do you count unique visitors across a billion events?" or "how do you avoid re-crawling a URL?", the answer is one of these.

## Geospatial indexes

### Understand
A normal B-tree index can't efficiently answer "what's near this point?", because nearness depends on two dimensions. Geospatial indexes map 2D space into structures that can be searched by region.

### Compare
| Structure | How | Strengths | Weaknesses | Used by |
|---|---|---|---|---|
| **Geohash** | Interleave latitude and longitude bits into a base-32 string; a shared prefix means nearby cells (`tdr1v`) | Works in any key-value store or B-tree (prefix query); easy to shard | Edge effects: neighbours across a cell boundary have different prefixes, so query the cell plus its 8 neighbours | Redis GEO, many proximity services |
| **Quadtree** | Recursively split a square into four until each cell has at most N points | Adapts to density (small cells downtown, big in the countryside) | In-memory, must be rebuilt or updated; harder to distribute | Proximity search for static places (Yelp) |
| **R-tree** | Tree of bounding rectangles | Shapes and polygons, not just points | Complex updates | PostGIS, spatial databases |
| **S2 (Google) / H3 (Uber)** | Hierarchical cells on a sphere (S2: squares on a cube projected; H3: hexagons) | Uniform cells, good neighbour maths (hexagons have equal-distance neighbours) | Library dependency | Google Maps, Uber dispatch and pricing |

```flow
title: Finding nearby drivers with geohash cells
q: Rider at\ngeohash tdr1v [client]
svc: Location service
idx: Cell index\ncell -> driver IDs [cache]
f: Filter by exact\ndistance, rank
q -> svc : nearby(lat, lng, 2 km)
svc -> idx : cell + 8 neighbours
idx -> f : candidates
```

> **Rule of thumb** — Moving objects (drivers, couriers): geohash or H3 cells in an in-memory store, updated every few seconds. Static places (restaurants): a quadtree or PostGIS index rebuilt periodically. Always query neighbouring cells, then filter by exact distance.

## Probabilistic data structures

### Bloom filter: "definitely not" or "probably yes"
- A bit array of m bits and k hash functions. To add an item, set the k bits; to check, test them: if any is 0, the item is **definitely not** in the set; if all are 1, it's **probably** in the set.
- **No false negatives**, tunable false positives. About **10 bits per item gives ~1% false positives** (with k ≈ 7).
- Can't delete items (a **counting Bloom filter** or **cuckoo filter** can).
- Uses: skip disk reads in LSM trees (Cassandra, RocksDB), "has this URL been crawled?", "is this username taken?" pre-check, malicious-URL lists, avoiding cache lookups for keys that don't exist.

### Count-min sketch: approximate frequencies
- A small 2D array of counters with one hash function per row. Increment one counter per row; estimate a count as the **minimum** across rows.
- Never underestimates; overestimates slightly (hash collisions).
- Uses: **top-K / heavy hitters** (trending hashtags, most-viewed videos), rate limiting by frequency, network monitoring, with memory independent of the number of distinct items.

### HyperLogLog: approximate distinct counts
- Hash each item and track the maximum number of leading zeros seen across many registers; that estimates how many distinct items exist.
- **~12 KB** estimates billions of distinct items with **~0.8% error** (Redis `PFADD`/`PFCOUNT`).
- **Mergeable:** union of per-day or per-server sketches is just a register-wise max, so you can count unique users per day and combine for weeks.
- Uses: unique visitors, unique searches, distinct IPs.

### Comparison
| Question | Structure | Memory | Error |
|---|---|---|---|
| Is X in the set? | Bloom / cuckoo filter | ~10 bits per item | False positives only |
| How many times did X occur? | Count-min sketch | Fixed (KB–MB) | Overestimates |
| How many distinct items? | HyperLogLog | ~12 KB | ~1% |
| Which items are most frequent? | Count-min sketch + min-heap (or Space-Saving) | Fixed | Approximate |
| Are these two documents similar? | MinHash + locality-sensitive hashing | Small signature per doc | Approximate Jaccard similarity |

## Ordered structures

- **Skip list:** linked lists with express lanes; O(log n) search, insert and range scans, simple to make concurrent. Redis **sorted sets** use a skip list + hash table, which is why `ZADD`/`ZRANGE` power leaderboards and time-ordered feeds.
- **Trie (prefix tree):** each path is a prefix; powers **typeahead** (store the top-K completions at each node so a lookup is one walk).
- **Inverted index:** term → list of document IDs (postings), the core of search engines. Postings are sorted and compressed; queries intersect lists.
- **Min-heap of size K:** top-K of a stream in O(n log K).

## Merkle trees

- A tree where each leaf is the hash of a data block and each parent is the hash of its children. The root summarises the whole data set.
- Two replicas compare roots; if they differ, they descend only into differing branches, so syncing costs O(changes × log n), not O(data).
- Uses: **anti-entropy repair** in Cassandra/Dynamo, Git (commits and trees), blockchain, file sync (Dropbox-style chunk diffs), certificate transparency, verifying downloads.

## Collaboration structures: CRDTs and operational transformation

Real-time collaborative editing (Google Docs, Figma) and offline-first apps let several users change the same data concurrently. Two approaches merge their changes:

| | Operational transformation (OT) | CRDTs (conflict-free replicated data types) |
|---|---|---|
| Idea | A central server transforms each incoming operation against concurrent ones so they apply in a consistent order | Data types designed so concurrent updates always merge to the same result, in any order |
| Coordination | Needs a central server to order operations | None: peer to peer, offline-friendly |
| Complexity | Transformation functions are notoriously tricky | Metadata overhead (IDs per character or element) |
| Used by | Google Docs | Figma-style apps, Redis Enterprise active-active, Riak, Automerge, Yjs |

Simple CRDTs to know:
- **G-counter:** one counter per replica; value = sum; merge = element-wise max (likes counted in several regions).
- **PN-counter:** two G-counters (increments, decrements).
- **LWW-register:** keep the value with the latest timestamp (simple, can lose concurrent writes).
- **OR-set:** add/remove set where concurrent add and remove resolve as "add wins".

## Say it

> **30 seconds** — For proximity I index locations with geohash or H3 cells and query the cell plus its neighbours, then filter by exact distance; quadtrees suit static places with uneven density. For scale with small memory I use probabilistic structures: Bloom filters for membership with no false negatives, count-min sketch for frequencies and heavy hitters, HyperLogLog for distinct counts in about 12 KB. Merkle trees let replicas find differences cheaply, and CRDTs merge concurrent edits without coordination.

> **2 minutes** — Geohash interleaves latitude and longitude bits so a shared prefix means nearby, which works in any key-value store, but cells have edges, so I search the eight neighbours too. Uber's H3 uses hexagons, which have uniform neighbour distances, good for dispatch and surge pricing. A Bloom filter with about ten bits per item gives roughly one percent false positives and is used in LSM trees to skip files and in crawlers to skip seen URLs. Count-min sketch estimates frequencies in fixed memory and, paired with a heap, gives trending top-K. HyperLogLog counts billions of distinct items in kilobytes with under one percent error, and sketches merge, so per-day counts roll up to weeks. Skip lists back Redis sorted sets for leaderboards; tries with cached top completions power typeahead; inverted indexes power search. For replica repair, Merkle trees narrow differences to a few branches. For collaborative editing, OT needs a central server to transform operations, while CRDTs merge in any order, which suits offline and multi-region.

## Scenarios

<details class="q"><summary>A web crawler must avoid re-crawling 10 billion URLs it has already seen. A hash set would need hundreds of GB. What do you use?</summary>

A Bloom filter: at ~10 bits per URL, 10B URLs need ~12.5 GB for ~1% false positives (sharded across nodes by URL hash). A false positive means occasionally skipping an unseen URL, acceptable for a crawler; there are no false negatives, so nothing is crawled twice because of the filter. Keep the authoritative "last crawled" timestamps in a key-value store for recrawl scheduling.
</details>

<details class="q"><summary>Show the top 10 trending hashtags in the last hour across 500k tweets per second.</summary>

Stream processing: partition hashtag events across workers; each keeps a count-min sketch plus a min-heap of size K per one-minute window, or exact counts per hashtag if the cardinality per window is manageable. Every minute, workers emit their local top-K; an aggregator merges them into a global top-K and a sliding one-hour view (sum the last 60 minute-windows). Cache the result in Redis for reads. Approximate counts are acceptable for "trending".
</details>

<details class="q"><summary>Count daily unique visitors for 50,000 websites, then report weekly uniques.</summary>

One HyperLogLog per site per day (~12 KB each → 600 MB/day for all sites). Add visitor IDs with `PFADD`. Weekly uniques = `PFMERGE` of the seven daily sketches; no double counting of repeat visitors, which summing daily counts would cause. Error is under 1%, fine for analytics.
</details>

## Traps

- Querying only one geohash cell (misses neighbours across the boundary).
- Expecting a Bloom filter to support deletion or to have no false positives.
- Summing daily unique counts to get weekly uniques.
- Using last-write-wins for collaborative text (silently drops edits).
