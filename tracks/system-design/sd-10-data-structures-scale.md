# Data structures for scale: geo indexes, sketches, Merkle trees and CRDTs
<!-- day: 8 | short: Data structures -->

Some interview questions sound impossible until you know the trick: "find drivers within 2 km among millions", "count unique visitors across a billion events in a few kilobytes", "never crawl the same URL twice among ten billion". Each trick is a data structure that gives up a little accuracy or flexibility in exchange for enormous savings in memory and time.

You don't need to implement these. You need to know **which question each one answers**, roughly how it works, and its catch. We'll meet them through eight questions Shelfie's team actually asked.

## Question 1. "Show book clubs near me"

### Why it's hard
A normal index sorts by one value. "Near" depends on two (latitude and longitude). Sorting by latitude finds places at the right latitude anywhere on Earth; that's useless.

### The trick: turn 2D into 1D
Split the map into cells, give each cell a label, and index by the label.

| Structure | How | Strengths | Weaknesses | Used by |
|---|---|---|---|---|
| **Geohash** | Interleave latitude and longitude bits into a base-32 string; a shared prefix means nearby cells (`tdr1v`) | Works in any key-value store or B-tree (prefix query); easy to shard | Edge effects: neighbours across a cell boundary have different prefixes, so query the cell plus its 8 neighbours | Redis GEO, many proximity services |
| **Quadtree** | Recursively split a square into four until each cell holds at most N points | Adapts to density (small cells downtown, big ones in the countryside) | In memory; must be rebuilt or updated; harder to distribute | Proximity search for static places (Yelp-style) |
| **R-tree** | A tree of bounding rectangles | Shapes and polygons, not just points | Complex updates | PostGIS, spatial databases |
| **S2 (Google) / H3 (Uber)** | Hierarchical cells on a sphere (S2: squares; H3: hexagons) | Uniform cells, neat neighbour maths (hexagon neighbours are all the same distance away) | Library dependency | Google Maps, Uber dispatch and pricing |

> **Analogy** — A geohash is a postcode. Houses with postcodes starting "SW1" are near each other, so you can find neighbours by matching the start of the code. But two houses on opposite sides of a postcode boundary can be next door with different codes, which is why you always check the neighbouring cells too.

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

> **In the wild** — Uber open-sourced H3, its hexagonal grid, after using it for dispatch and surge pricing. Hexagons matter because every neighbour is the same distance from the centre, which squares can't offer (diagonal neighbours are farther), so smoothing prices or demand across neighbouring cells behaves evenly.

> **Rule of thumb** — Moving things (drivers, couriers): geohash or H3 cells in an in-memory store, updated every few seconds. Static places (restaurants): a quadtree or PostGIS index, rebuilt periodically. Always search neighbouring cells, then filter by exact distance.

## Question 2. "Have we seen this before?" — Bloom filters

### The situation
Shelfie's link-preview crawler has fetched 10 billion URLs. Before fetching a new one, it must check whether it's already done so. A set of 10 billion URLs would take hundreds of gigabytes of memory.

### The trick
A **Bloom filter** is a long array of bits and a few hash functions. To add an item, hash it k ways and set those k bits. To check an item, look at its k bits:
- if **any bit is 0**, the item is **definitely not** in the set;
- if **all are 1**, it's **probably** in the set (other items may have set those bits).

So: **no false negatives, a few false positives.** About **10 bits per item gives ~1% false positives** (with about 7 hash functions). 10 billion URLs fit in ~12.5 GB instead of hundreds.

> **Analogy** — A bouncer with a vague memory of faces. If they've never seen anything like you, you definitely haven't been in tonight. If you look familiar, you *probably* have, though occasionally they mix you up with someone similar.

Catches: you can't remove items (a **counting Bloom filter** or **cuckoo filter** can), and you must size it for the number of items in advance.

Uses: skipping disk reads in LSM trees (Cassandra, RocksDB check a Bloom filter before opening each file), "has this URL been crawled?", a quick "is this username taken?" pre-check, malicious-URL lists, avoiding cache lookups for keys that don't exist.

## Question 3. "What's trending?" — count-min sketch

### The situation
Shelfie wants a "trending books this hour" list. There are millions of distinct titles, mentioned thousands of times a second. Keeping an exact counter per title per hour is a lot of memory; most titles appear once and never again.

### The trick
A **count-min sketch** is a small grid of counters, one hash function per row. To count an item, increment one counter in each row. To estimate an item's count, look up its counter in each row and take the **minimum** (collisions only ever add, so the smallest is the most accurate).
- It never underestimates; it overestimates slightly.
- Memory is fixed, no matter how many distinct items you see.
- Pair it with a **min-heap of size K** to keep the current top K: that's "trending".

Uses: trending hashtags, most-viewed videos, frequency-based rate limiting, network monitoring.

## Question 4. "How many different people visited?" — HyperLogLog

### The situation
The marketing team wants unique visitors per day, per week and per month, for every one of 50,000 public profiles. Storing every visitor ID per profile per day is enormous.

### The trick
**HyperLogLog** hashes each visitor and keeps track of the longest run of leading zeros it has seen (across many small registers). Seeing a hash starting with 20 zeros is rare, so it suggests you've seen around a million distinct items.
- About **12 KB** estimates billions of distinct items with **~0.8% error** (Redis `PFADD` / `PFCOUNT`).
- **Mergeable:** combining two sketches is just taking the max of each register. Count per day, then merge seven days for the week, with no double counting.

> **Analogy** — If someone tells you the longest losing streak they've seen at a coin-flipping table was 20 tails in a row, you can guess they've watched roughly a million flips. HyperLogLog guesses "how many" from "how rare is the rarest thing I've seen", averaged over many registers to cut the luck.

> **Trap** — Adding up daily unique counts to get weekly uniques. Someone who visited every day is counted seven times. Merge the sketches instead.

### Summary of the sketches

| Question | Structure | Memory | Error |
|---|---|---|---|
| Is X in the set? | Bloom / cuckoo filter | ~10 bits per item | False positives only |
| How many times did X occur? | Count-min sketch | Fixed (KB–MB) | Overestimates |
| How many distinct items? | HyperLogLog | ~12 KB | ~1% |
| Which items are most frequent? | Count-min sketch + min-heap (or Space-Saving) | Fixed | Approximate |
| Are these two documents similar? | MinHash + locality-sensitive hashing | A small signature per document | Approximate Jaccard similarity |

## Question 5. "Top readers this month" and "search as you type" — ordered structures

- **Skip list:** a sorted linked list with "express lanes" that skip ahead, giving O(log n) search, insert and range scans, and easy concurrency. Redis **sorted sets** use a skip list plus a hash table, which is why `ZADD` / `ZRANGE` power leaderboards and time-ordered feeds.
- **Trie (prefix tree):** each path from the root spells a prefix. It powers **typeahead**: store the top-K completions at each node, so answering "boo…" is a single walk.
- **Inverted index:** term → sorted list of document IDs. It's the heart of every search engine; queries intersect the lists.
- **Min-heap of size K:** the top K of a stream in O(n log K).

> **Analogy** — A skip list is a train line with local and express services. To get far, you ride the express and change to the local for the last few stops, instead of stopping everywhere.

## Question 6. "Which of our billion rows differ?" — Merkle trees

### The situation
Two replicas of Shelfie's data should be identical, but one missed some writes during an outage. Comparing a billion rows one by one over the network would take hours.

### The trick
A **Merkle tree** hashes each block of data, then hashes pairs of hashes, up to a single root hash that summarises everything. Two replicas compare roots; if they match, done. If not, compare the two children, and descend **only into the branches that differ**. Finding a handful of differences costs O(changes × log n), not O(all data).

Uses: anti-entropy repair in Cassandra and Dynamo-style stores, Git (commits and trees are Merkle structures), file sync (Dropbox-style chunk comparison), blockchains, certificate transparency, verifying downloads.

> **Analogy** — Two people checking whether their copies of a 1,000-page book match. They compare a checksum for each half, then for each quarter of the half that differs, and so on, until they find the one changed page, instead of reading all 1,000 pages aloud.

## Question 7. "Two people editing the same list at once" — CRDTs and OT

### The situation
Shelfie adds shared reading lists. Two friends edit the same list at the same moment, one on a plane with no signal. When everyone syncs, both edits must survive, and everyone must end up with the same list.

Two approaches:

| | Operational transformation (OT) | CRDTs (conflict-free replicated data types) |
|---|---|---|
| Idea | A central server transforms each incoming operation against concurrent ones so they apply in a consistent order | Data types designed so concurrent updates always merge to the same result, in any order |
| Coordination | Needs a central server to order operations | None: peer to peer, offline-friendly |
| Complexity | Transformation functions are notoriously tricky | Extra metadata (IDs per character or element) |
| Used by | Google Docs | Local-first and offline apps, Redis Enterprise active-active, Riak, Automerge, Yjs |

Simple CRDTs to know:
- **G-counter:** one counter per replica; the value is the sum; merging takes the max of each (likes counted in several regions).
- **PN-counter:** two G-counters, one for increments and one for decrements.
- **LWW-register:** keep the value with the latest timestamp (simple, but can lose concurrent writes).
- **OR-set:** a set with add and remove, where a concurrent add and remove resolve as "add wins".

> **In the wild** — Google Docs is the classic OT system, with Google's servers ordering every edit. Figma has written that its multiplayer engine borrows ideas from CRDTs while still using a central server as the final authority, a pragmatic middle path you can cite when asked to choose.

## Question 8. Putting it together

| You're asked to… | Reach for |
|---|---|
| Find things near a point | Geohash / H3 cells (+ neighbours), quadtree for static places |
| Skip work for items you've already seen | Bloom filter |
| Find the most frequent items in a stream | Count-min sketch + heap |
| Count distinct users cheaply, across days | HyperLogLog (merge, don't add) |
| Rank by score, page through ranks | Sorted set (skip list) |
| Autocomplete | Trie with cached top-K per node |
| Sync replicas efficiently | Merkle tree |
| Merge concurrent edits without a server | CRDT |

> **Remember this** — Each structure answers one question cheaply by accepting a small cost: cells need neighbour checks, Bloom filters give false positives, sketches give approximate counts, CRDTs carry extra metadata. Say the question, the structure and its catch.

## Say it

> **30 seconds** — For proximity I index locations with geohash or H3 cells and query the cell plus its neighbours, then filter by exact distance; quadtrees suit static places with uneven density. For scale with small memory I use probabilistic structures: Bloom filters for membership with no false negatives, count-min sketch for frequencies and heavy hitters, HyperLogLog for distinct counts in about 12 KB. Merkle trees let replicas find differences cheaply, and CRDTs merge concurrent edits without coordination.

> **2 minutes** — Geohash interleaves latitude and longitude bits so a shared prefix means nearby, which works in any key-value store, but cells have edges, so I search the eight neighbours too. Uber's H3 uses hexagons, which have uniform neighbour distances, good for dispatch and surge pricing. A Bloom filter with about ten bits per item gives roughly one percent false positives and is used in LSM trees to skip files and in crawlers to skip seen URLs. Count-min sketch estimates frequencies in fixed memory and, paired with a heap, gives trending top-K. HyperLogLog counts billions of distinct items in kilobytes with under one percent error, and sketches merge, so per-day counts roll up to weeks. Skip lists back Redis sorted sets for leaderboards; tries with cached top completions power typeahead; inverted indexes power search. For replica repair, Merkle trees narrow differences to a few branches. For collaborative editing, OT needs a central server to transform operations, while CRDTs merge in any order, which suits offline and multi-region.

## Practice

<details class="q"><summary>A web crawler must avoid re-crawling 10 billion URLs it has already seen. A hash set would need hundreds of GB. What do you use?</summary>

A Bloom filter: at ~10 bits per URL, 10B URLs need ~12.5 GB for ~1% false positives (sharded across nodes by URL hash). A false positive means occasionally skipping an unseen URL, acceptable for a crawler; there are no false negatives, so nothing is crawled twice because of the filter. Keep the authoritative "last crawled" timestamps in a key-value store for recrawl scheduling.
</details>

<details class="q"><summary>Show the top 10 trending hashtags in the last hour across 500k tweets per second.</summary>

Stream processing: partition hashtag events across workers; each keeps a count-min sketch plus a min-heap of size K per one-minute window, or exact counts per hashtag if the cardinality per window is manageable. Every minute, workers emit their local top-K; an aggregator merges them into a global top-K and a sliding one-hour view (sum the last 60 minute-windows). Cache the result in Redis for reads. Approximate counts are acceptable for "trending".
</details>

<details class="q"><summary>Count daily unique visitors for 50,000 websites, then report weekly uniques.</summary>

One HyperLogLog per site per day (~12 KB each → 600 MB a day for all sites). Add visitor IDs with `PFADD`. Weekly uniques = `PFMERGE` of the seven daily sketches; no double counting of repeat visitors, which summing daily counts would cause. Error is under 1%, fine for analytics.
</details>

<details class="q"><summary>Your proximity search misses a driver who is 50 metres away. Why?</summary>

The driver is in a neighbouring geohash cell: rider and driver sit on opposite sides of a cell boundary, so their geohashes don't share the prefix you queried. Always query the rider's cell plus its 8 neighbours (or the H3 ring around the cell), then filter candidates by exact distance. Also check the cell size matches the search radius; cells much smaller than the radius need a wider ring.
</details>

<details class="q"><summary>Why can't you delete from a standard Bloom filter, and what do you use if you need to?</summary>

Each bit may be shared by many items. Clearing the bits for one item could clear bits another item also set, creating false negatives, which breaks the filter's main promise. If you need deletion, use a counting Bloom filter (small counters instead of bits, decremented on delete) or a cuckoo filter, which stores small fingerprints and supports deletion with similar memory.
</details>

## Traps

- Querying only one geohash cell (misses neighbours across the boundary).
- Expecting a Bloom filter to support deletion or to have no false positives.
- Summing daily unique counts to get weekly uniques.
- Using last-write-wins for collaborative text (silently drops edits).
