# SQL vs NoSQL, sharding vs partitioning, and Bloom filters
<!-- day: 19 | short: Data decisions -->

Three data questions come up in almost every system design round, often in the first ten minutes: "**Which database, and why?**", "**How will you split the data when it grows?**" and "**How do you avoid a database lookup for something that isn't there?**". This module gives you a clear answer to each, with the reasoning interviewers want to hear.

## Part 1: SQL or NoSQL?

> **Story** — A startup picks MongoDB because "NoSQL scales". A year later, finance asks for "revenue by country, by plan, by month, excluding refunds". That's three joins and a group-by, so every report is a custom script that reads everything. Meanwhile, another team stores a billion IoT sensor readings a day in PostgreSQL on one machine, and the table is painful to write to and archive. Both picked the wrong tool for their **access pattern**. The database choice comes from **how you'll read and write the data**, not from fashion.

### The idea in plain words

- **SQL (relational)**: tables with a fixed schema, relationships via foreign keys and joins, **ACID transactions** across rows and tables, and a query language that can answer questions you didn't plan for.
- **NoSQL**: a family of databases that drop some of that (usually joins, cross-row transactions or a fixed schema) in exchange for easy horizontal scaling, a flexible schema or a data model that fits one access pattern very well.

| Family | Examples | Data model | Great for | Weak at |
|---|---|---|---|---|
| **Relational** | PostgreSQL, MySQL, Aurora | Tables, joins | Money, orders, users, anything relational; ad-hoc queries | Very high write volume on one primary; massive scale without sharding |
| **Key-value** | Redis, DynamoDB | key → value | Sessions, caches, lookups by id at huge scale | Queries by anything other than the key |
| **Document** | MongoDB, DynamoDB, Couchbase | JSON documents | Self-contained objects read together (a product with its variants); flexible schema | Many-to-many relationships, cross-document transactions at scale |
| **Wide-column** | Cassandra, ScyllaDB, Bigtable | Rows by partition key, sorted columns | Huge write volume: time series, messages, events | Ad-hoc queries; you design a table per query |
| **Graph** | Neo4j, Neptune | Nodes and edges | Friends of friends, fraud rings, recommendations | Simple bulk analytics |
| **Search** | Elasticsearch, OpenSearch | Inverted index | Full-text search, filters, facets | Being the source of truth |
| **Time series** | TimescaleDB, InfluxDB, Prometheus | Timestamped points | Metrics, sensor data, downsampling | General business data |

### How to decide: ask these five questions

| Question | Points to SQL if… | Points to NoSQL if… |
|---|---|---|
| Do I need transactions across several rows or tables? | Yes (money, inventory, bookings) | No, or only within one item |
| Are the queries known and fixed? | No, analysts will ask new questions | Yes, a few access patterns by key |
| How big and how fast? | Fits one primary (even a big one), with read replicas | Writes far beyond one machine (100K+ writes/s) |
| Is the data relational? | Many relationships and joins | Mostly self-contained items |
| Does the schema change constantly? | Stable, or JSONB columns cover the flexible bits | Truly varied per item |

> **Rule of thumb** — **Default to PostgreSQL** and move a specific workload to a specialised store when there's a clear reason: Cassandra or DynamoDB for massive write throughput, Redis for sub-millisecond lookups, Elasticsearch for text search, a time-series DB for metrics. Most real systems use several ("polyglot persistence").

> **Trap** — "NoSQL scales, SQL doesn't" is outdated. Relational databases scale reads with replicas and writes with sharding (Vitess for MySQL, Citus for Postgres) or distributed SQL (Spanner, CockroachDB, YugabyteDB, Aurora DSQL). The honest difference is that NoSQL systems are **built to shard from day one**, and make you design for it.

> **From your work** — Your LCA impact-factor migration from 69 fixed columns to a JSONB model keyed by (emission factor, methodology) is a modelling story: you traded strict columns for flexibility so new methodologies need no schema change, and verified the migration value by value with rollback. And the composite (company, product, year, month) index that replaced a two-index bitmap scan (18.9 s → 0.32 s scan time on preprod) shows "index for the query".

That JSONB story is the perfect answer to "when would you use a document model?": **inside PostgreSQL**, for the part of the data that varies, while keeping transactions and joins for everything else.

> **In the wild** — Discord stored messages in MongoDB, moved to Cassandra in 2017 when billions of messages outgrew a single replica set, and later moved to ScyllaDB (a Cassandra-compatible engine) to fix latency spikes from garbage collection and compaction. Their message table is partitioned by (channel, time bucket), because the one query that matters is "recent messages in this channel". It's a textbook case of choosing a store from the access pattern.

### Consistency vocabulary to have ready

- **ACID** (SQL): Atomic, Consistent, Isolated, Durable.
- **BASE** (many NoSQL stores): Basically Available, Soft state, Eventually consistent.
- Many NoSQL stores let you **tune** it: Cassandra's `QUORUM` reads and writes (R + W > N) give read-your-writes; DynamoDB offers strongly consistent reads on request.

## Part 2: partitioning vs sharding

> **Story** — An orders table reaches 2 billion rows. Queries for "this month" scan years of data, and deleting old data with `DELETE` takes hours and bloats the table. The team **partitions** the table by month inside the same PostgreSQL server: "this month" now touches one partition, and archiving is `DROP` of an old partition, which is instant. A year later, writes exceed what one server can handle, so they **shard**: customers are split across four PostgreSQL servers by customer id. Same idea, splitting data, but at two different levels.

### The difference in one table

| | Partitioning | Sharding |
|---|---|---|
| What | Split one table into pieces | Split data across **separate database servers** |
| Where the pieces live | Same database server | Different servers (each a "shard") |
| Main goal | Query speed (partition pruning), easy archiving, maintenance | Scale **writes and storage** beyond one machine |
| Who routes queries | The database, automatically | Your app, a proxy (Vitess, Citus), or the database (if distributed) |
| Cross-piece queries and transactions | Normal SQL | Hard: scatter-gather queries, distributed transactions |
| Complexity | Low | High |

> **Say it** — "Partitioning splits a table inside one database, mostly for query performance and easy archiving. Sharding is horizontal partitioning **across machines**, to scale writes and storage. Every shard is a partition, but not every partition is a shard. I'd partition first and shard only when one primary can't take the write load."

Terminology note: many people (and NoSQL docs) say "partition" for what's really a shard, as in "Cassandra partitions" or "Kafka partitions". Ask or state which you mean.

### Ways to split

| Strategy | How | Good | Bad |
|---|---|---|---|
| **Range** | By value ranges: dates, A–M / N–Z | Range scans are fast; easy to archive by time | Hot spots (all new writes hit the latest range) |
| **Hash** | `hash(key) mod N` | Even spread | Range queries hit every shard; changing N moves most keys |
| **Consistent hashing** | Keys and nodes on a ring | Adding a node moves only ~1/N of keys | More complex; needs virtual nodes for balance |
| **Directory / lookup** | A table maps key → shard | Full control; can move one big tenant | The lookup service is a dependency |
| **Geo** | By region | Data residency, low latency | Uneven regions |

### Choosing the shard key (the most important decision)

A good shard key:
1. **Spreads load evenly** (high cardinality, no celebrity key).
2. **Keeps most queries on one shard** (the key is in most WHERE clauses).
3. **Keeps transactions on one shard** (an order and its items share the key).

For a SaaS product, **tenant id** is the classic choice, with a directory so one giant tenant can move to its own shard.

> **Trap** — Sharding by a timestamp sends every new write to one shard (the hot "latest" range). Sharding by a random id spreads writes but makes "all orders for customer X" a scatter-gather across every shard. Pick the key from your top query.

> **From your work** — Your Scope 3 carbon-summary table (about 82M rows) was partitioned, and the composite index you added to it took a query from 47.4 s to 8.6 s on preprod. In an interview, explain why: the query filtered on the partition key, so pruning cut the partitions, and the composite index served the remaining filter and sort.

> **From your work** — The Kafka ingestion keyed batches per key so related records stayed ordered within a partition, and the 82M-row `scope3_carbon_summary` table was partitioned in Postgres with per-partition indexes built `CONCURRENTLY`. Both are partitioning stories: one for ordering and throughput, one for query performance and maintenance.

### What sharding costs you

- **Cross-shard queries**: scatter to every shard, gather and merge (slow, and the slowest shard decides).
- **Cross-shard transactions**: two-phase commit or a saga, both complex.
- **Resharding**: moving data while live (consistent hashing or many small virtual shards make it easier).
- **Unique constraints and ids** across shards: use globally unique ids (Snowflake-style, UUIDv7).
- **Operations**: backups, schema migrations and monitoring times N.

> **Rule of thumb** — Before sharding, try in order: better indexes and queries → caching → read replicas → partitioning → a bigger machine → archive cold data. Shard when **writes or storage** truly exceed one primary.

## Part 3: Bloom filters

> **Story** — A web crawler has visited 5 billion URLs. Before fetching a new URL, it must check "have I seen this?". A hash set of 5 billion URLs needs hundreds of gigabytes of memory. A **Bloom filter** answers the same question in a few gigabytes, with a small, controllable chance of saying "seen" when it wasn't, and **never** saying "not seen" when it was. For a crawler, skipping a tiny fraction of new pages is perfectly acceptable.

### The idea in plain words

A Bloom filter is a **bit array** plus **k hash functions**. It answers "is x in the set?" with either:
- "**Definitely not**", or
- "**Probably yes**" (with a false-positive rate you choose).

```flow
title: Bloom filter: add and check
x: "apple" [client]
h: k hash functions
b: Set bits 2, 5, 9 in the bit array
q: Check "pear": bits 3, 5, 11
n: Any bit is 0 → definitely not present
y: All bits are 1 → probably present
x -> h
h -> b
q -> n : a bit is 0
q -> y : all 1
```

- **Add**: hash the item with each of the k functions and set those k bits to 1.
- **Check**: if **any** of the k bits is 0, the item was never added. If **all** are 1, it was probably added, or other items happened to set those bits (a false positive).

> **Analogy** — A guest list where, instead of names, you tick three boxes for each guest based on their name. When someone arrives and any of their three boxes is empty, you know for certain they're not invited. If all three are ticked, they're probably invited, but other guests might have ticked those same boxes.

### Numbers worth remembering

- About **10 bits per item** with ~7 hash functions gives about a **1% false-positive rate**. So 1 billion items need about 1.2 GB, compared with tens of gigabytes for the items themselves.
- Each extra ~5 bits per item cuts the false-positive rate by about 10×.
- Add and check are O(k), effectively constant.

### Limits

| Limit | Workaround |
|---|---|
| Can't delete (clearing a bit could remove other items) | **Counting Bloom filter** (small counters instead of bits), or a **cuckoo filter** (supports delete) |
| False-positive rate rises as you add more than planned | Size for the expected count, or use a scalable Bloom filter that adds layers |
| Can't list the items | It's a membership test only |

### Where Bloom filters are used

| Where | Why |
|---|---|
| **LSM-tree databases** (Cassandra, RocksDB, HBase, ScyllaDB) | Each on-disk file (SSTable) has a Bloom filter, so a read skips files that can't contain the key, saving disk reads |
| Web crawlers | "Already seen this URL?" for billions of URLs |
| Caches | Avoid caching one-hit wonders: only cache an item the second time it's requested |
| Cache penetration defence | Reject requests for ids that can't exist before they hit the database |
| Username availability, weak-password checks | Fast "definitely not taken / not in the list" |
| Redis | `BF.ADD` / `BF.EXISTS` (RedisBloom module, built into Redis Stack and Redis 8) |

> **In the wild** — Akamai found that about three-quarters of the objects its CDN cached were requested only once ("one-hit wonders"). They used a Bloom filter to cache an object only on its **second** request, which freed a large share of cache space for content people actually came back for. Cassandra and RocksDB use per-file Bloom filters so a key lookup reads only the few files that might hold it.

> **Say it** — "A Bloom filter is a bit array plus k hash functions. It can say 'definitely not present' or 'probably present'. False negatives are impossible; false positives are tunable, about 1% at 10 bits per item. I'd use it in front of an expensive lookup that's usually negative, like checking whether a URL was crawled or whether a key could be in an SSTable."

## Bad, good, great: "choose the database for a chat app's messages"

> **Bad** — "MongoDB, because NoSQL is scalable."

> **Good** — "The main query is 'latest messages in a conversation', with huge write volume and simple access, so a wide-column store like Cassandra partitioned by conversation id, clustered by time."

> **Great** — All of that, plus **time-bucketing** the partition key (conversation id + month) so a very active group doesn't create one enormous partition, a Snowflake-style id that sorts by time, user and conversation metadata in PostgreSQL (relational, transactional, low volume), Bloom filters already helping reads inside the LSM engine, and an explicit consistency choice (local quorum within a region).

> **Remember this** —
> - Pick the database from the **access pattern**: transactions and ad-hoc queries → SQL; huge writes by key → wide-column/KV; text → search; relationships → graph.
> - Default to PostgreSQL; add specialised stores for clear reasons. JSONB covers "flexible schema" inside SQL.
> - Partitioning = split a table on one server (pruning, archiving). Sharding = split across servers (write and storage scale).
> - Shard key: even spread, on most queries, keeps transactions on one shard. Tenant id is the SaaS classic.
> - Bloom filter: "definitely not" or "probably yes"; ~10 bits per item for 1%; no deletes; used in LSM stores, crawlers and caches.

## Practice

<details class="q"><summary>You're designing a banking ledger. SQL or NoSQL, and why?</summary>

SQL. You need multi-row ACID transactions (debit and credit together), strong consistency, constraints that prevent invalid states, and auditors will run ad-hoc queries. Scale is usually manageable with a strong primary, replicas and partitioning by time or account. If it outgrows that, distributed SQL (Spanner, CockroachDB) keeps the guarantees while scaling out.
</details>

<details class="q"><summary>What's the difference between vertical partitioning and horizontal partitioning?</summary>

Horizontal partitioning splits **rows** (orders from January in one partition, February in another); sharding is horizontal partitioning across servers. Vertical partitioning splits **columns** (rarely used large columns like a description or a blob move to a separate table), which speeds up queries that only need the hot columns.
</details>

<details class="q"><summary>Your SaaS app shards by tenant id, and one tenant is now 40% of all traffic. What do you do?</summary>

Use a directory-based mapping so that tenant can move to a dedicated shard (or a set of shards with a secondary key such as tenant + user). Add per-tenant rate limits and quotas so one tenant can't starve others, and check whether caching or read replicas for that tenant's reads help first.
</details>

<details class="q"><summary>Can a Bloom filter give a false negative? What would cause wrong answers in practice?</summary>

Not by design: every added item set all its k bits, and bits are never cleared. In practice you get "false negatives" only from bugs: using different hash functions or seeds when adding and checking, losing the filter on restart without rebuilding it, or deleting by clearing bits in a plain Bloom filter.
</details>

<details class="q"><summary>Why does Cassandra need Bloom filters at all?</summary>

It's an LSM-tree store: data is spread over many immutable SSTable files on disk. A read for one key might otherwise check every file. Each SSTable's Bloom filter, held in memory, tells Cassandra which files definitely don't have the key, so most reads touch only one or two files.
</details>

<details class="q"><summary>When would you choose DynamoDB over PostgreSQL for a new service?</summary>

When the access patterns are few and known (get and put by key, query by partition key plus sort range), traffic is large or very spiky, you want no servers to manage and predictable single-digit-millisecond latency at any scale, and you don't need ad-hoc joins. You design the table around the queries (single-table design) and accept that new query types may need new indexes or a copy of the data.
</details>

## Traps

- Choosing NoSQL "because it scales" without naming the access pattern.
- Using "partitioning" and "sharding" interchangeably without saying which you mean.
- Sharding before trying indexes, caching, replicas and partitioning.
- A shard key that creates a hot shard (timestamps, celebrity tenants).
- Forgetting cross-shard queries and transactions in the design.
- Treating a Bloom filter's "yes" as certain, or trying to delete from it.

## Learn more

- [Choosing a database](#sd-07-storage-choices), [Scaling data](#sd-08-scaling-data), [Database scaling](#11-database-scaling), [Data structures for scale](#sd-10-data-structures-scale).
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapters 2 (data models), 3 (storage engines) and 6 (partitioning).
- Arpit Bhayani's videos and blog posts on database internals, sharding and Bloom filters ([arpitbhayani.me](https://arpitbhayani.me)).
