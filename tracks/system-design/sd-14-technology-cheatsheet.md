# Technology picks: what to reach for, and how to defend it
<!-- day: 10 | short: Technology picks -->

Interviewers expect you to name real technologies, and then they ask "why that one?". This module is your quick-reference for that moment. For each common technology: what it is in one sentence, what it's great at, its limits, a few planning numbers, a line you can say, and the follow-up questions you'll get.

You don't need to read it top to bottom today. Skim it once, then come back during the designs on Days 11–17 whenever you're about to name a technology. The core track has deep modules on Kafka, SQS, Redis, Postgres and Kubernetes.

> **Rule of thumb** — Name a technology only when you can say why it beats the obvious alternative **for this requirement**. "Postgres, because we need transactions across orders and payments and 3k writes a second fits one primary" is a senior answer; "MongoDB because it scales" is not.

## How to defend any choice: the three-sentence formula

Whenever you name a technology, use this shape:
1. **The requirement:** "We need X." (a number, an access pattern, a guarantee)
2. **The pick and why:** "Y does X well because…"
3. **The cost you accept:** "The trade-off is Z, which is fine here because…"

For example: "We need 200k message writes a second, always read by conversation in time order. Cassandra fits because it's write-optimised and partitions by conversation with time-sorted rows. The trade-off is no joins and eventual consistency by default, which is fine because messages are never joined and we write at quorum."

## Databases

### PostgreSQL
- **In a sentence:** the dependable relational database: ACID transactions, rich SQL, JSONB, extensions (PostGIS, pgvector, TimescaleDB), MVCC.
- **Great at:** transactional business data, complex queries and joins, constraints that enforce correctness, moderate-scale everything.
- **Limits:** one primary takes all writes; scale with a bigger box, read replicas and table partitioning, then sharding (Citus) or another store. Connection-heavy (use a pooler).
- **Numbers:** thousands to tens of thousands of writes a second on a strong primary; terabytes with partitioning.
- **Say:** "Postgres as the system of record: transactions, constraints and flexible queries, and one primary comfortably handles our write rate."
- **Follow-ups:** isolation levels and anomalies, MVCC and vacuum, index types (B-tree, GIN, BRIN, partial, covering), replication lag, failover, connection pooling.

### MySQL
- **In a sentence:** the other big relational database, with a strong replication ecosystem and a long web-scale history.
- Similar role to Postgres. Postgres has richer features; MySQL has mature sharding tools such as **Vitess**.
- **In the wild:** Vitess was built at YouTube to shard MySQL, and Slack later moved onto it as well. It's a good name to drop for "how would you shard a relational database without rewriting the app?".

### DynamoDB
- **In a sentence:** AWS's managed key-value/document store: partition key + optional sort key, single-digit-millisecond latency at any scale, no servers to run.
- **Great at:** massive scale with predictable access patterns, serverless operations, global tables for multi-region, TTL, streams for CDC.
- **Limits:** queries must follow keys and indexes; 400 KB item limit; per-partition throughput (1,000 WCU / 3,000 RCU); hot partitions; transactions limited to 100 items; scans are expensive.
- **Say:** "DynamoDB, keyed by user with a time sort key, because the access patterns are fixed and I want unlimited scale with no operations; the cost is designing every query up front."
- **Follow-ups:** single-table design, GSI vs LSI, adaptive capacity, on-demand vs provisioned, conditional writes for optimistic locking.

### Cassandra / ScyllaDB
- **In a sentence:** a leaderless wide-column store: partition key → sorted rows, tunable consistency, LSM storage.
- **Great at:** very high write throughput, time-ordered data per key (messages, events, IoT), multi-datacentre replication, no single point of failure.
- **Limits:** one table per query shape (no joins, limited secondary indexes); large partitions and tombstones hurt; eventual consistency unless you use quorum reads and writes; lightweight transactions are slow.
- **Say:** "Cassandra partitioned by conversation and time bucket, sorted by message ID, at LOCAL_QUORUM: write-optimised and multi-region."
- **Follow-ups:** partition sizing (time buckets), consistency levels (ONE, QUORUM, LOCAL_QUORUM), compaction strategies, read repair and hinted handoff.
- **In the wild:** Netflix has long been one of the largest Cassandra users, and Discord ran messages on Cassandra before moving to ScyllaDB.

### MongoDB
- **In a sentence:** a document database: flexible JSON documents, secondary indexes, an aggregation pipeline, replica sets, sharding, multi-document transactions.
- **Great at:** data shaped like nested objects (catalogues, content, profiles), evolving schemas, developer speed.
- **Limits:** relationships across documents; a badly chosen shard key is expensive to fix; transactions cost more than in Postgres.

### Redis / Valkey
- **In a sentence:** an in-memory data-structure server: strings, hashes, lists, sets, sorted sets, streams, HyperLogLog, geo, pub/sub and Lua scripts.
- **Great at:** caching, sessions, rate-limit counters, leaderboards (sorted sets), distributed locks (with care), queues and streams, real-time presence.
- **Limits:** memory cost; one thread executes commands per shard; its persistence (RDB/AOF) isn't a primary database's durability; cluster mode limits multi-key operations to one hash slot.
- **Numbers:** ~100k+ operations a second per shard, sub-millisecond latency.
- **Say:** "Redis for anything that must answer in under a millisecond: the cache, rate-limit counters and the leaderboard sorted set. It's not the source of truth."

### Memcached
- Simple, multi-threaded, in-memory key-value cache. Pick it for pure caching of large volumes of simple values; pick Redis when you need data structures, persistence or replication.

### Elasticsearch / OpenSearch
- **In a sentence:** a distributed search engine built on Lucene inverted indexes.
- **Great at:** full-text search with relevance, fuzzy matching, facets and aggregations, log analytics.
- **Limits:** near-real-time (refresh ~1 s), not a system of record, mapping changes need reindexing, heavy on memory and operations.
- **Say:** "OpenSearch as a derived search index fed by CDC from Postgres; if it's lost, we rebuild it."
- **Follow-ups:** shards and replicas, analysers, keeping it in sync with the database (CDC), reindexing with aliases.

### ClickHouse / Druid / Pinot
- Columnar OLAP stores for real-time analytics on billions of rows with sub-second aggregations. Use them for dashboards, ad-click analytics and observability backends. Not for transactional updates.

### Neo4j / Neptune
- Graph databases for multi-hop relationship queries (friends of friends, fraud rings). You can often model social graphs in a key-value or relational store instead; use a graph database when traversals are deep and frequent.

### Vector databases
- pgvector, OpenSearch k-NN, Pinecone, Milvus, Qdrant, Weaviate: store embeddings with approximate-nearest-neighbour indexes (HNSW, IVF). Covered in the AI track.

## Messaging and streaming

### Choosing in three questions
1. **Do several independent consumers each need every event, possibly replayed later?** → a log (Kafka, Kinesis).
2. **Is it just work to hand out to a pool of workers?** → a queue (SQS, RabbitMQ).
3. **Do you need to fan one event out to several queues or services, with routing rules?** → pub/sub (SNS, EventBridge), usually feeding queues.

> **Analogy** — A queue is a to-do pile: each task is taken by one worker and then it's gone. A log is a newspaper archive: anyone can read any issue, in order, as many times as they like, and reading doesn't remove it.

| Technology | Model | Great at | Limits | Pick when |
|---|---|---|---|---|
| **Kafka** | Partitioned, replicated log; consumer groups track offsets | Very high throughput, replay, ordering per key, many independent consumers, stream processing | Operational weight (less with managed MSK/Confluent), partition count caps consumer parallelism, no per-message delay or priority | Event streaming, CDC, analytics pipelines, event-driven backbones |
| **SQS** | Managed queue; visibility timeout; standard or FIFO | Zero operations, scales automatically, DLQs, per-message processing | No replay, max 14-day retention, FIFO throughput limits per group | Task queues, decoupling, buffering work |
| **SNS / EventBridge** | Managed pub/sub / event bus with rules | Fan-out to many subscribers, content-based routing, SaaS integrations | Push-based; pair with SQS for durability | Fan-out and event routing on AWS |
| **RabbitMQ** | Broker with exchanges and queues | Flexible routing, priorities, per-message acks, delays via plugins | Lower throughput than Kafka, no long-term replay (streams aside) | Complex routing, RPC-style work queues |
| **Kinesis** | Managed sharded stream | Kafka-like streaming on AWS without brokers | Shard limits, shorter retention by default | AWS-native streaming |
| **Redis Streams / pub/sub** | In-memory log / fire-and-forget pub/sub | Low latency, simple | Memory-bound; pub/sub has no persistence | Lightweight real-time fan-out, small queues |

## Storage and compute

| Technology | What it's for | Notes |
|---|---|---|
| **Amazon S3 (object storage)** | Blobs, media, backups, data lake | Effectively unlimited; 3,500 writes / 5,500 reads per second per prefix; strong read-after-write consistency; lifecycle tiers; presigned URLs; event notifications |
| **CDN (CloudFront, Cloudflare, Akamai)** | Edge caching and delivery | Static assets, media segments, API acceleration, WAF |
| **ZooKeeper / etcd / Consul** | Coordination: leader election, config, service discovery, locks | Consensus-based; small data only; etcd backs Kubernetes |
| **Flink** | Stateful stream processing | Event-time windows, exactly-once state, large state |
| **Spark** | Batch (and micro-batch streaming) at scale | ETL, ML feature generation, large joins |
| **Kubernetes** | Running containers at scale | Autoscaling (HPA/KEDA/Karpenter), self-healing, rolling deploys |
| **AWS Lambda** | Event-driven functions | Spiky or glue workloads; 15-minute limit; cold starts |
| **Temporal / Step Functions** | Durable workflow orchestration | Sagas, long-running business processes with retries and timers |

## A sensible default stack

When the interviewer gives no constraints, this stack is easy to defend and lets you spend your time on the hard parts:

```flow
title: A defensible default stack
u: Clients [client]
cdn: CDN + WAF [lb]
lb: Load balancer / API gateway [lb]
svc: Stateless services\n(Kubernetes, autoscaled)
pg: PostgreSQL\nprimary + replicas [db]
rd: Redis\ncache, counters [cache]
k: Kafka / SQS [queue]
wk: Workers [worker]
s3: S3 [store]
es: OpenSearch\n(if search) [db]
u -> cdn
cdn -> lb
lb -> svc
svc -> rd
svc -> pg
svc --> k : events / jobs
k --> wk
wk -> s3
wk --> es : index
```

Then swap a component only when a requirement forces it:

| If the requirement says… | Swap in |
|---|---|
| Writes beyond one primary, simple access patterns | Cassandra / ScyllaDB or DynamoDB |
| Strong consistency across regions | Spanner / CockroachDB |
| Relevance search, typos, facets | Elasticsearch / OpenSearch |
| Real-time aggregation over streams | Flink (or Kafka Streams) |
| Analytics over billions of rows | ClickHouse / Druid / BigQuery |
| Server push to millions of clients | A WebSocket/SSE gateway tier |
| Long multi-step business processes | Temporal / Step Functions |

> **Remember this** — Postgres, Redis, Kafka or SQS, S3 + CDN, stateless services: start there. Swap a piece only when a number or a requirement forces it, and say the limit you're accepting with every pick.

## Say it

> **30 seconds** — My default stack is Postgres for the system of record, Redis for caching and counters, Kafka or SQS for asynchronous work, S3 plus a CDN for files, and stateless services on Kubernetes behind a gateway. I swap a component only when a number or a requirement forces it, such as Cassandra or DynamoDB for write rates beyond one primary, Elasticsearch for full-text, or ClickHouse for analytics.

> **2 minutes** — Each technology has a sweet spot. Postgres for transactions and flexible queries up to the limits of one primary. DynamoDB when access patterns are fixed and I want unlimited scale with no operations, at the cost of designing tables around keys. Cassandra for write-heavy, time-ordered data across data centres. Redis for anything that must be sub-millisecond: caches, rate limits, leaderboards, presence. Kafka when I need replay, ordering per key and many consumers; SQS when I just need a reliable task queue with no operations. Elasticsearch for relevance search, kept in sync by CDC. S3 for blobs with presigned uploads. Flink for stateful streaming with event-time windows. ZooKeeper or etcd for coordination. I always say the limit I'm accepting: Kafka's partition count caps parallelism, DynamoDB punishes hot partitions, Elasticsearch isn't a source of truth.

## Practice

<details class="q"><summary>Kafka or SQS for an order-processing pipeline with 5 downstream consumers?</summary>

If the five consumers each need every order event independently, may need replay after a bug, and ordering per order matters: Kafka (or SNS fan-out to five SQS queues if you want zero operations and don't need replay). If it's one task queue processed by a worker pool: SQS. The deciding questions are replay, multiple independent consumers, ordering and operational appetite.
</details>

<details class="q"><summary>Redis or Memcached for a cache?</summary>

Memcached for a simple, large, multi-threaded string cache where losing everything on restart is fine. Redis when you also need data structures (sorted sets, hashes), atomic operations (INCR, Lua), replication and failover, persistence, pub/sub or streams. Most teams choose Redis (or Valkey) for flexibility.
</details>

<details class="q"><summary>Use the three-sentence formula to defend choosing DynamoDB for a shopping cart.</summary>

"Carts are read and written by user ID only, at very high volume around sales, and must stay available even during failures. DynamoDB fits because a cart is one item keyed by user ID, latency stays in single-digit milliseconds at any scale, and on-demand capacity absorbs sale spikes with no operations. The cost is that I can't query carts any other way without adding an index, and items are capped at 400 KB, both fine for carts."
</details>

<details class="q"><summary>The interviewer asks: "Why not put everything in Kafka and skip the database?"</summary>

Kafka is a durable log, great for moving events and replaying them, but it isn't a database: no indexes for arbitrary lookups, no updates in place, no constraints or transactions across entities in the way a database offers. You'd end up rebuilding a database by materialising state from the log, which is what Kafka Streams state stores or a CDC pipeline into a database do. Use Kafka as the backbone between systems and a database as the queryable source of truth (or, in event sourcing, the log is the truth and you still build queryable projections).
</details>

## Traps

- Naming five databases in one design without saying why each is needed.
- Using Elasticsearch or Redis as the only copy of important data.
- Choosing Kafka for a simple job queue that SQS would handle with zero operations.
- Forgetting operational cost when choosing self-managed clusters.
