# Choosing a database: data models, storage engines and object storage
<!-- day: 6 | short: Storage choices -->

"Which database would you use?" is the most common deep-dive question, and the wrong answer is a brand name without a reason. The right answer starts from **how the data is read and written**, how **correct** it must be, and how **big** it gets. Then you pick a data model, and only then a product.

Today we'll do that by following Shelfie as it acquires six very different kinds of data, and watching each one find the right home. The core track covers relational internals, isolation and DynamoDB in depth ([Databases](#10-databases)).

## The story: six kinds of data, six homes

Shelfie started with one Postgres database for everything. That was right. Over two years, new features brought new kinds of data, and some of them fit Postgres badly. Here's what happened.

### 1. Users, subscriptions and payments → relational
A premium subscription touches three tables at once: the user, the subscription and the payment. Either all three change or none must. People also ask unplanned questions ("how many premium users in Brazil signed up last month?").

**Home: a relational database (Postgres).** Transactions keep the three tables consistent; SQL answers questions nobody planned for. This stays in Postgres forever.

### 2. Login sessions and feature flags → key-value
Every request looks up a session by its ID. Nothing else: no joins, no filters, just "give me the value for this key", tens of thousands of times a second.

**Home: a key-value store (Redis, DynamoDB).** Lookups by key in about a millisecond, and it scales by spreading keys over nodes.

### 3. Direct messages → wide-column
DMs grow to 200,000 new messages a second. They're always read the same way: "the latest 50 messages in this conversation, newest first". They're never joined or updated.

**Home: a wide-column store (Cassandra, ScyllaDB) or DynamoDB.** Data is grouped by a partition key (`conversation_id`) and sorted within it (by message time), so "latest 50" is one fast read, and writes spread across many machines.

> **In the wild** — Discord has written publicly about this exact journey: messages moved from MongoDB to Cassandra as volume grew, and years later to ScyllaDB (a Cassandra-compatible store) to tame unpredictable latency. Their partition key combined the channel with a time bucket so no single partition grew forever, which is the same trick you'll use in the chat design on Day 12.

### 4. "Find shelves with fantasy books" → search engine
Users want to search captions with typos ("fantesy"), ranked by relevance, filtered by language. `LIKE '%fantasy%'` scans every row and can't rank.

**Home: a search engine (Elasticsearch, OpenSearch)**, fed from Postgres. It builds an **inverted index** (word → posts containing it), like the index at the back of a book. It's a *copy* for searching, not the source of truth.

### 5. Photos → object storage
Photos are megabytes each, millions of them, read through a CDN.

**Home: object storage (S3).** Cheap, effectively unlimited, extremely durable. The database stores only the photo's key and metadata.

### 6. "Which features do premium users use most?" → columnar analytics
The product team runs queries over billions of events: "average session length by country by week". On Postgres these take an hour and slow down the live app.

**Home: a columnar warehouse (ClickHouse, BigQuery, Redshift, Snowflake).** Storing each column separately means a query reading 3 columns out of 50 reads only those 3, compressed. Aggregations over billions of rows take seconds.

> **Remember this** — It's rarely "which database for the system". It's "which store for **each kind of data**", with one **source of truth** and derived copies (search index, cache, warehouse) kept in sync.

## The full map

| Family | Data model | Strengths | Weaknesses | Examples | Typical use |
|---|---|---|---|---|---|
| **Relational** | Tables, rows, joins, SQL | ACID transactions, constraints, ad-hoc queries, mature tooling | Write scaling beyond one primary needs sharding | PostgreSQL, MySQL, Aurora | Orders, payments, users, most business data |
| **Key-value** | Key → opaque value | Very fast, simple, scales horizontally | No queries beyond the key | Redis, DynamoDB, Memcached | Sessions, caches, carts, feature flags |
| **Document** | JSON documents, nested | Flexible schema, data shaped like objects, good single-document reads | Cross-document joins and transactions are weaker | MongoDB, Couchbase, Firestore | Catalogues, content, user profiles |
| **Wide-column** | Rows keyed by partition key, sorted columns within | Massive write throughput, linear scale, multi-region | Queries must follow the key design; no joins | Cassandra, ScyllaDB, Bigtable, HBase | Messages, time-ordered events, IoT |
| **Graph** | Nodes and edges | Multi-hop relationship queries | Hard to shard; niche | Neo4j, Neptune | Social graphs, fraud rings, recommendations |
| **Time-series** | Timestamped points by series | Compression, downsampling, time-window queries | Narrow purpose | TimescaleDB, InfluxDB, Prometheus | Metrics, sensor data |
| **Search engine** | Inverted index over documents | Full-text, relevance ranking, faceting, fuzzy matching | Not a system of record; near-real-time | Elasticsearch, OpenSearch, Solr | Product search, logs |
| **Columnar / OLAP** | Columns stored separately | Fast aggregations over billions of rows | Slow single-row updates | ClickHouse, BigQuery, Redshift, Snowflake | Analytics, dashboards |
| **Vector** | Embeddings with ANN indexes | Semantic similarity search | Approximate; memory-hungry | pgvector, OpenSearch, Pinecone, Milvus | RAG, recommendations |
| **NewSQL** | SQL with distributed transactions | Horizontal scale and strong consistency | Higher latency per write; cost | Spanner, CockroachDB, YugabyteDB | Global, strongly consistent data |

## Under the hood: why some databases write faster

Why does Cassandra take 200,000 writes a second when Postgres struggles at a fraction of that on one node? It's mostly down to the **storage engine**: how data is laid out on disk.

### B-tree: a well-organised filing cabinet (most relational databases)
- Data lives in fixed-size pages arranged as a balanced tree. Finding a row walks root → leaf in 3–4 page reads.
- Updates change pages **in place** (plus a write-ahead log for crash safety).
- **Good at:** reads and range scans, with predictable latency. **Costly:** random writes, because each may touch several pages scattered on disk.

> **Analogy** — A B-tree is a filing cabinet kept perfectly in order. Finding a file is quick, but every new file must be slotted into exactly the right drawer, which is slow when hundreds arrive every second.

### LSM tree: a notebook that's tidied later (Cassandra, RocksDB, ScyllaDB, HBase)

```flow
title: LSM tree write and read path
w: Write [client]
wal: Commit log (WAL)\nsequential append [store]
mem: Memtable\nsorted, in memory [cache]
sst: SSTables on disk\nimmutable, sorted [db]
cmp: Compaction\nmerge + drop old [worker]
r: Read [client]
bf: Bloom filters\nskip files [cache]
w -> wal : 1. append
w -> mem : 2. insert
mem --> sst : flush when full
sst --> cmp
cmp --> sst : merged files
r -> mem
r -> bf : if not in memtable
bf -> sst : only likely files
```

- Writes are appended to a commit log (sequential) and inserted into a sorted in-memory table. When that fills, it's written to disk as an immutable sorted file (an SSTable). **Every disk write is sequential**, which is why it's so fast.
- Reads check memory first, then the files from newest to oldest. **Bloom filters** (a tiny structure that answers "definitely not here" or "maybe here") skip files that can't contain the key.
- **Compaction** merges files in the background, throwing away overwritten and deleted data.

> **Analogy** — An LSM tree is a notebook. New entries are just written on the next line, which is very fast. Finding something means checking the latest pages first. Every night someone rewrites the notebook neatly, merging duplicates. That nightly tidy-up is compaction, and it costs effort.

| | B-tree | LSM tree |
|---|---|---|
| Write throughput | Moderate (random I/O) | High (sequential I/O) |
| Read latency | Low, predictable | Higher, varies with the number of files |
| Space | Some fragmentation | Temporary duplicates until compaction |
| Best for | Read-heavy, transactional | Write-heavy, append-mostly |

## Deciding: five questions in order

```flow
title: Picking a database from requirements
q: Access patterns +\nconsistency + scale [client]
tx: Need multi-row transactions,\njoins, ad-hoc queries?
pg: Relational\n(Postgres) [db]
big: Writes beyond one primary,\nor multi-region writes?
nsql: Distributed SQL\n(Spanner, Cockroach) [db]
kv: Simple key lookups,\nhuge scale?
dyn: Key-value / wide-column\n(DynamoDB, Cassandra) [db]
spec: Special query shape?
sp: Search / graph / time-series /\nvector / OLAP [db]
q -> tx
tx -> pg : yes, fits one primary
tx -> big : yes, but huge
big -> nsql
q -> kv
kv -> dyn : yes
q -> spec
spec -> sp
```

1. **What are the access patterns?** List the queries and how often each runs. "Get messages for a conversation ordered by time" points to wide-column; "find orders by status and date range, join customers" points to relational.
2. **How correct must it be?** Money and inventory need transactions; feeds and counters don't.
3. **How big?** Writes per second and data per year. One Postgres primary handles a lot: thousands to tens of thousands of writes a second, and terabytes with partitioning.
4. **How flexible must queries be?** Unknown future questions favour relational; fixed, high-volume queries favour NoSQL designed around them.
5. **Who runs it?** Managed services (Aurora, DynamoDB) vs operating clusters yourself.

> **Rule of thumb** — Default to PostgreSQL. Move away only for a reason you can state with numbers: a write rate beyond one primary, multi-region active-active writes, a query shape it's bad at (full-text relevance, graph traversal, analytics over billions of rows), or extreme latency on simple key lookups.

### ACID vs BASE
- **ACID** (relational): Atomic, Consistent, Isolated, Durable. A transaction happens completely or not at all.
- **BASE** (many NoSQL stores): Basically Available, Soft state, Eventually consistent. Favours availability and scale; conflicts are resolved later.
- The line is blurry now: DynamoDB and MongoDB support transactions, and Postgres read replicas are eventually consistent.

## Modelling data for scale

### Design around the questions you'll ask
- **Relational:** normalise first (each fact in one place), add indexes for the queries you have, then denormalise selectively where joins are too slow.
- **NoSQL (DynamoDB, Cassandra):** start from the list of queries and design the table so its partition and sort keys answer them directly. Duplicate data across tables if you must; there are no joins to save you.

### Denormalisation, materialised views and counters
- **Denormalise** (store `author_name` on each post) to avoid joins on hot reads. Cost: a name change must update many rows, so you accept some staleness or update asynchronously.
- **Materialised views** precompute query results (a leaderboard, a daily summary), refreshed on a schedule or incrementally from events.
- **Counters:** never `SELECT COUNT(*)` on a hot path; keep a counter (in Redis or a counter table) updated by events.

### Indexes
- Every index speeds up reads and slows down writes (and takes space). Index the queries you actually run, with columns in the order of the query: equality columns first, then range, then sort.
- Composite and covering indexes avoid going back to the table; partial indexes cover hot subsets (`WHERE status = 'pending'`).
- In NoSQL, secondary indexes are either **local** (within one partition: cheap, limited) or **global** (a separate partitioned index: eventually consistent, extra write cost).

> **From your work** — Your LCA impact-factor migration from 69 fixed columns to a JSONB model keyed by (emission factor, methodology) is a modelling story: you traded strict columns for flexibility so new methodologies need no schema change, and verified the migration value by value with rollback. And the composite (company, product, year, month) index that replaced a two-index bitmap scan (18.9 s → 0.32 s scan time on preprod) shows "index for the query".

## Files and blobs: block, file and object storage

| | Block storage | File storage | Object storage |
|---|---|---|---|
| Model | Raw disk volumes | Folders and files | Flat namespace of objects (key → bytes + metadata) |
| Access | Mounted by one machine (mostly) | Shared over NFS/SMB | HTTP API (PUT/GET) |
| Performance | Lowest latency, high IOPS | Moderate | Higher latency, massive throughput |
| Scale | Size of a volume | Large | Practically unlimited |
| Durability | Replicated within a zone | Replicated | Very high (S3 is designed for 11 nines) via replication or erasure coding |
| Examples | EBS, local NVMe | EFS, NFS, HDFS | S3, GCS, Azure Blob |
| Use | Databases, VM disks | Shared config, legacy apps, ML training data | Media, backups, logs, data lakes, static sites |

> **Analogy** — Block storage is a hard drive plugged into one computer. File storage is a shared network drive with folders. Object storage is a vast warehouse with a numbered ticket for every box: you can't edit part of a box, but you can store unlimited boxes and fetch any one by its ticket.

### The upload pattern you'll use in every media design
- **Presigned URLs:** the client uploads or downloads directly to object storage with a short-lived signed URL, so large files never pass through your app servers.
- **Multipart upload:** large files are split into parts uploaded in parallel, each retried on its own.
- **Events on upload** (S3 → SQS/EventBridge/Lambda) trigger processing: thumbnails, virus scans, transcoding.
- **Lifecycle policies** move old objects to cheaper tiers (infrequent access, archive) and delete them on schedule.
- **Erasure coding** stores data as k data pieces + m parity pieces (for example 10 + 4); any 10 of the 14 rebuild the object. Much less overhead than keeping 3 full copies, for the same durability.

```seq
title: Direct-to-storage upload with a presigned URL
participants: Client, API, Object storage, Queue, Worker
Client -> API: POST /uploads {filename, size}
API --> Client: presigned PUT URL (expires in 15 min) + upload_id
Client -> Object storage: PUT file (multipart if large)
Object storage -> Queue: ObjectCreated event
Queue -> Worker: process (scan, thumbnail, parse)
Worker -> API: mark upload_id ready
```

> **From your work** — The AI-Agent and Atlas apps uploaded directly to Azure Blob with SAS URLs, the Azure equivalent of presigned URLs; after the AWS migration, file jobs moved to S3 with SQS-driven workers. That's exactly this pattern.

> **Remember this** — Access patterns first, product last. Postgres by default. LSM for write-heavy, B-tree for read-heavy. One source of truth, derived copies for search and analytics. Blobs in object storage via presigned URLs.

## Say it

> **30 seconds** — I choose storage from access patterns, consistency and scale, not brand names. Relational by default for transactions and flexible queries; key-value or wide-column when writes or data size outgrow one primary and the access patterns are simple and known; specialised stores for search, graphs, time series, analytics or vectors. Large files go to object storage with presigned uploads, never through the app or into the database.

> **2 minutes** — I list the main queries and their rates first. If I need multi-row transactions, joins and ad-hoc queries and the writes fit a single primary, Postgres, with indexes designed for those queries and partitioning for big tables. If the write rate or a multi-region requirement exceeds that, I either shard, use distributed SQL like Spanner or CockroachDB when I still need strong consistency, or use Cassandra or DynamoDB with the table designed around the partition key when the access patterns are fixed. Under the hood that's B-trees for read-heavy work versus LSM trees, which turn random writes into sequential ones at the cost of compaction and slower reads. I add Elasticsearch for full-text, a columnar store for analytics, and keep the system of record in the primary database, syncing the others by CDC or events. Blobs go to object storage: presigned URLs, multipart uploads, events to trigger processing, and lifecycle rules for cost.

## Practice

<details class="q"><summary>Design the storage for a chat app's messages: 200k writes/s, read by conversation in time order.</summary>

Wide-column (Cassandra/ScyllaDB) or DynamoDB: partition key `conversation_id` (plus a time bucket like month to cap partition size for very active conversations), clustering/sort key `message_id` (time-sortable, like a Snowflake ID) descending. Writes are appends spread across partitions; "latest 50 messages" is one partition range read. No joins needed; user and conversation metadata live in a relational store. Replication factor 3; quorum writes for durability.
</details>

<details class="q"><summary>Product search needs typo tolerance, relevance ranking and filters. Postgres has the catalogue. What do you add?</summary>

Elasticsearch/OpenSearch as a derived read model: index products with analysers (stemming, synonyms), fuzzy matching and facets. Keep Postgres as the source of truth and sync changes through CDC (Debezium → Kafka → indexer) or an outbox, so the index is eventually consistent within seconds. Rebuild the index from Postgres when mappings change (alias swap for zero downtime).
</details>

<details class="q"><summary>Why not store user-uploaded videos in the database as BLOBs?</summary>

Databases are expensive per GB, bloat backups and replication, and stream large objects poorly. Object storage is cheaper, effectively unlimited, serves high throughput, integrates with CDNs and lifecycle tiers, and supports direct client uploads with presigned URLs. Store only metadata and the object key in the database.
</details>

<details class="q"><summary>Explain in plain words why Cassandra writes faster than Postgres on one node.</summary>

Postgres uses a B-tree: each write must find its exact place in a sorted structure on disk and update pages there, which means random disk I/O. Cassandra uses an LSM tree: each write is appended to a log and put in a sorted in-memory table; when that fills, it's written out as one sequential file. Sequential writes are far cheaper than random ones. The cost shows up on reads (which may check several files, helped by Bloom filters) and in background compaction.
</details>

<details class="q"><summary>A teammate wants to move everything from Postgres to MongoDB "for flexibility". How do you respond?</summary>

Ask which access pattern hurts today. If the pain is a schema that changes often for one part of the data, Postgres JSONB columns give document-style flexibility without losing transactions for the rest. If the data is genuinely document-shaped, read by ID, with few cross-document relationships (a product catalogue), a document store can be a good fit for that part. But moving payments, users and anything needing joins or multi-row transactions would trade away guarantees for no measured gain. Decide per kind of data, with numbers.
</details>

## Traps

- Choosing NoSQL "because it scales" without naming the access pattern.
- Forgetting that every index slows writes.
- Using Elasticsearch as the system of record.
- Uploading large files through application servers.
- Designing a Cassandra table without thinking about partition size and hot partitions.
