# Choosing storage: databases, data models and object storage
<!-- day: 4 | short: Storage choices -->

"Which database?" is the most common deep-dive question, and the wrong answer is a brand name without a reason. The right answer starts from **access patterns, consistency needs and scale**, then picks a data model, then a product. The core track covers relational internals, isolation and DynamoDB in depth ([Databases](#10-databases)); this module gives you the full map and a decision process.

## The database families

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

## How storage engines work: B-trees vs LSM trees

### B-tree (most relational databases)
- Data lives in fixed-size pages organised as a balanced tree. A lookup walks root → leaf in 3–4 page reads.
- Updates modify pages **in place** (plus a write-ahead log for crash safety).
- **Good at:** reads and range scans; predictable latency. **Costly:** random writes (each may touch several pages).

### LSM tree (Cassandra, RocksDB, ScyllaDB, HBase, DynamoDB-style stores)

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

- Writes go to a commit log (sequential) and an in-memory sorted table; when it fills, it's flushed as an immutable sorted file (SSTable). **Writes are always sequential**, so they're very fast.
- Reads check the memtable, then SSTables from newest to oldest; **Bloom filters** skip files that can't contain the key.
- **Compaction** merges files in the background, dropping overwritten and deleted (tombstoned) data.
- **Trade-off:** fast writes, slower and less predictable reads, compaction uses I/O and CPU.

| | B-tree | LSM tree |
|---|---|---|
| Write throughput | Moderate (random I/O) | High (sequential I/O) |
| Read latency | Low, predictable | Higher, varies with file count |
| Space | Some fragmentation | Temporary duplicates until compaction |
| Best for | Read-heavy, transactional | Write-heavy, append-mostly |

## SQL vs NoSQL: how to decide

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

Ask in this order:
1. **What are the access patterns?** List the queries with their frequency. "Get messages for a conversation ordered by time" points to wide-column; "find orders by status and date range, join customers" points to relational.
2. **What consistency is needed?** Money and inventory need transactions; feeds and counters don't.
3. **What's the scale?** Writes per second and data size per year. One Postgres primary handles a lot (thousands to tens of thousands of writes/s, terabytes with partitioning).
4. **What's the query flexibility needed?** Unknown future queries favour relational; fixed, high-volume queries favour NoSQL designed around them.
5. **Operational cost:** managed services (Aurora, DynamoDB) vs running clusters yourself.

> **Rule of thumb** — Default to PostgreSQL. Move away only for a reason you can state with numbers: write rate beyond one primary, multi-region active-active writes, a query shape it's bad at (full-text relevance, graph traversal, analytics over billions of rows), or extreme latency at simple key lookups.

### ACID vs BASE
- **ACID** (relational): Atomic, Consistent, Isolated, Durable. Transactions either fully happen or not at all.
- **BASE** (many NoSQL): Basically Available, Soft state, Eventually consistent. Favour availability and scale; resolve conflicts later.
- Modern lines are blurred: DynamoDB and MongoDB support transactions; Postgres can be eventually consistent on async replicas.

## Data modelling for scale

### Model around queries
- **Relational:** normalise first (one fact in one place), then add indexes for the queries you have, then denormalise selectively where joins are too slow.
- **NoSQL (DynamoDB, Cassandra):** start from the query list and design one table (or a few) whose partition and sort keys serve them directly. Duplicate data across tables if needed; there are no joins to save you.

### Denormalisation and materialised views
- **Denormalise** (store `author_name` on each post) to avoid joins on hot reads. Cost: updates must touch many rows; you accept some staleness or update asynchronously.
- **Materialised views** precompute query results (a leaderboard, a daily summary); refresh on a schedule or incrementally from events.
- **Counters:** don't `SELECT COUNT(*)` on hot paths; maintain counters (in Redis or a counter table) updated by events.

### Indexes
- Every index speeds reads and slows writes (and uses space). Index the queries you run, in the order of their predicates (equality columns first, then range, then sort).
- Composite and covering indexes avoid table lookups; partial indexes cover hot subsets (`WHERE status = 'pending'`).
- In NoSQL, secondary indexes are either **local** (within a partition: cheap, limited) or **global** (separate partitioned index: eventually consistent, extra write cost).

> **From your work** — Your LCA impact-factor migration from 69 fixed columns to a JSONB model keyed by (emission factor, methodology) is a modelling story: you traded strict columns for flexibility so new methodologies need no schema change, and verified the migration value by value with rollback. And the composite (company, product, year, month) index that replaced a two-index bitmap scan (18.9 s → 0.32 s scan time on preprod) shows "index for the query".

## Storage systems: block, file and object

| | Block storage | File storage | Object storage |
|---|---|---|---|
| Model | Raw disk volumes | Hierarchical files and folders | Flat namespace of objects (key → bytes + metadata) |
| Access | Mounted by one machine (mostly) | Shared over NFS/SMB | HTTP API (PUT/GET) |
| Performance | Lowest latency, high IOPS | Moderate | Higher latency, massive throughput |
| Scale | Size of a volume | Large | Practically unlimited |
| Durability | Replicated in a zone | Replicated | Very high (S3 is designed for 11 nines) via replication or erasure coding |
| Examples | EBS, local NVMe | EFS, NFS, HDFS | S3, GCS, Azure Blob |
| Use | Databases, VM disks | Shared config, legacy apps, ML training data | Media, backups, logs, data lakes, static sites |

### Object storage patterns you'll use in every media design
- **Presigned URLs:** the client uploads or downloads directly to object storage with a short-lived signed URL, so large files never pass through your app servers.
- **Multipart upload:** large files are split into parts uploaded in parallel and retried individually.
- **Events on upload** (S3 → SQS/EventBridge/Lambda) trigger processing: thumbnails, virus scans, transcoding.
- **Lifecycle policies** move old objects to cheaper tiers (infrequent access, archive) and delete them on schedule.
- **Erasure coding** stores data as k data fragments + m parity fragments (for example 10 + 4); any 10 of 14 rebuild the object. Much less overhead than 3× replication for the same durability.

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

## Say it

> **30 seconds** — I choose storage from access patterns, consistency and scale, not brand names. Relational by default for transactions and flexible queries; key-value or wide-column when writes or data size outgrow one primary and the access patterns are simple and known; specialised stores for search, graphs, time series, analytics or vectors. Large files go to object storage with presigned uploads, never through the app or into the database.

> **2 minutes** — I list the main queries and their rates first. If I need multi-row transactions, joins and ad-hoc queries and the writes fit a single primary, Postgres, with indexes designed for those queries and partitioning for big tables. If the write rate or multi-region requirement exceeds that, I either shard, use distributed SQL like Spanner or CockroachDB when I still need strong consistency, or use Cassandra or DynamoDB with the table designed around the partition key when the access patterns are fixed. Under the hood that's B-trees for read-heavy work versus LSM trees, which turn random writes into sequential ones at the cost of compaction and slower reads. I add Elasticsearch for full-text, a columnar store for analytics, and keep the system of record in the primary database, syncing the others by CDC or events. Blobs go to object storage: presigned URLs, multipart uploads, events to trigger processing, and lifecycle rules for cost.

## Scenarios

<details class="q"><summary>Design the storage for a chat app's messages: 200k writes/s, read by conversation in time order.</summary>

Wide-column (Cassandra/ScyllaDB) or DynamoDB: partition key `conversation_id` (plus a time bucket like month to cap partition size for very active conversations), clustering/sort key `message_id` (time-sortable, like a Snowflake ID) descending. Writes are appends spread across partitions; "latest 50 messages" is one partition range read. No joins needed; user and conversation metadata live in a relational store. Replication factor 3; quorum writes for durability.
</details>

<details class="q"><summary>Product search needs typo tolerance, relevance ranking and filters. Postgres has the catalogue. What do you add?</summary>

Elasticsearch/OpenSearch as a derived read model: index products with analysers (stemming, synonyms), fuzzy matching and facets. Keep Postgres as the source of truth and sync changes through CDC (Debezium → Kafka → indexer) or an outbox, so the index is eventually consistent within seconds. Rebuild the index from Postgres when mappings change (alias swap for zero downtime).
</details>

<details class="q"><summary>Why not store user-uploaded videos in the database as BLOBs?</summary>

Databases are expensive per GB, bloat backups and replication, and stream large objects poorly. Object storage is cheaper, effectively unlimited, serves high throughput, integrates with CDNs and lifecycle tiers, and supports direct client uploads with presigned URLs. Store only metadata and the object key in the database.
</details>

## Traps

- Choosing NoSQL "because it scales" without naming the access pattern.
- Forgetting that every index slows writes.
- Using Elasticsearch as the system of record.
- Uploading large files through application servers.
- Designing a Cassandra table without thinking about partition size and hot partitions.
