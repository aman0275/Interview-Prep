# Technology cheat sheet: what to reach for and why
<!-- day: 7 | short: Technology picks -->

Interviewers expect you to name real technologies and defend them. This cheat sheet gives, for each common technology, what it is, what it's great at, its limits, planning numbers, and the follow-up questions you'll get. The core track has deep modules on Kafka, SQS, Redis, Postgres and Kubernetes; use this page for quick recall during mock interviews.

> **Rule of thumb** — Name a technology only when you can say why it beats the obvious alternative for *this* requirement. "Postgres, because we need transactions across orders and payments and 3k writes/s fits one primary" is a senior answer; "MongoDB because it scales" is not.

## Databases

### PostgreSQL
- **What:** relational database with ACID transactions, rich SQL, JSONB, extensions (PostGIS, pgvector, TimescaleDB), MVCC.
- **Great at:** transactional business data, complex queries and joins, constraints that enforce correctness, moderate-scale everything.
- **Limits:** one primary takes all writes; vertical scaling, read replicas, table partitioning, then sharding (Citus) or another store. Connection-heavy (use a pooler).
- **Numbers:** thousands to tens of thousands of writes/s on a strong primary; terabytes with partitioning.
- **Follow-ups:** isolation levels and anomalies, MVCC and vacuum, index types (B-tree, GIN, BRIN, partial, covering), replication lag, failover, connection pooling.

### MySQL
- Similar role to Postgres; strong replication ecosystem, huge web-scale history (Vitess for sharding, as at YouTube and Slack). Pick based on team familiarity; Postgres has richer features, MySQL has mature sharding tools.

### DynamoDB
- **What:** managed key-value/document store; partition key + optional sort key; single-digit-ms latency at any scale.
- **Great at:** massive scale with predictable access patterns, serverless (no ops), global tables for multi-region, TTL, streams for CDC.
- **Limits:** queries must follow keys and indexes; 400 KB item limit; per-partition throughput (1,000 WCU / 3,000 RCU); hot partitions; transactions limited to 100 items; scans are expensive.
- **Follow-ups:** single-table design, GSI vs LSI, adaptive capacity, on-demand vs provisioned, conditional writes for optimistic locking.

### Cassandra / ScyllaDB
- **What:** leaderless wide-column store; partition key → sorted rows; tunable consistency; LSM storage.
- **Great at:** very high write throughput, time-ordered data per key (messages, events, IoT), multi-datacentre replication, no single point of failure.
- **Limits:** model per query (no joins, limited secondary indexes); large partitions and tombstones hurt; eventual consistency unless quorum reads/writes; lightweight transactions are slow.
- **Follow-ups:** partition sizing (time buckets), consistency levels (ONE, QUORUM, LOCAL_QUORUM), compaction strategies, read repair and hinted handoff.

### MongoDB
- **What:** document database with flexible JSON documents, secondary indexes, aggregation pipeline, replica sets, sharding, multi-document transactions.
- **Great at:** data shaped like nested objects (catalogues, content, profiles), evolving schemas, developer speed.
- **Limits:** cross-document relationships, choosing a shard key badly is expensive to fix, transactions are costlier than in Postgres.

### Redis / Valkey
- **What:** in-memory data structure server: strings, hashes, lists, sets, sorted sets, streams, HyperLogLog, geo, pub/sub, Lua scripts.
- **Great at:** caching, sessions, rate limiting counters, leaderboards (sorted sets), distributed locks (with care), queues and streams, real-time presence.
- **Limits:** memory cost; single-threaded command execution per shard; persistence (RDB/AOF) is not a primary database's durability; cluster mode limits multi-key operations to one hash slot.
- **Numbers:** ~100k+ ops/s per shard, sub-millisecond latency.

### Memcached
- Simple, multi-threaded, in-memory key-value cache. Pick it for pure caching of large volumes of simple values; pick Redis when you need data structures, persistence or replication.

### Elasticsearch / OpenSearch
- **What:** distributed search engine on Lucene inverted indexes.
- **Great at:** full-text search with relevance, fuzzy matching, facets and aggregations, log analytics.
- **Limits:** near-real-time (refresh ~1 s), not a system of record, mapping changes need reindexing, heavy on memory and operations.
- **Follow-ups:** shards and replicas, analysers, keeping in sync with the database (CDC), reindex with aliases.

### ClickHouse / Druid / Pinot
- Columnar OLAP stores for real-time analytics on billions of rows with sub-second aggregations. Use for dashboards, ad-click analytics, observability backends. Not for transactional updates.

### Neo4j / Neptune
- Graph databases for multi-hop relationship queries (friends of friends, fraud rings). Often you can model social graphs in a key-value or relational store instead; use a graph DB when traversals are deep and frequent.

### Vector databases
- pgvector, OpenSearch k-NN, Pinecone, Milvus, Qdrant, Weaviate: store embeddings with approximate nearest neighbour indexes (HNSW, IVF). Covered in the AI track.

## Messaging and streaming

| Technology | Model | Great at | Limits | Pick when |
|---|---|---|---|---|
| **Kafka** | Partitioned, replicated log; consumer groups track offsets | Very high throughput, replay, ordering per key, many independent consumers, stream processing | Operational weight (less with managed MSK/Confluent), partition count caps consumer parallelism, no per-message delay or priority | Event streaming, CDC, analytics pipelines, event-driven backbones |
| **SQS** | Managed queue; visibility timeout; standard or FIFO | Zero ops, scales automatically, DLQs, per-message processing | No replay, max 14-day retention, FIFO throughput limits per group | Task queues, decoupling, buffering work |
| **SNS / EventBridge** | Managed pub/sub / event bus with rules | Fan-out to many subscribers, content-based routing, SaaS integrations | Push-based; pair with SQS for durability | Fan-out and event routing on AWS |
| **RabbitMQ** | Broker with exchanges and queues | Flexible routing, priorities, per-message acks, delays via plugins | Lower throughput than Kafka, no long-term replay (streams aside) | Complex routing, RPC-style work queues |
| **Kinesis** | Managed sharded stream | Kafka-like streaming on AWS without brokers | Shard limits, shorter retention by default | AWS-native streaming |
| **Redis Streams / pub/sub** | In-memory log / fire-and-forget pub/sub | Low latency, simple | Memory bound; pub/sub has no persistence | Lightweight real-time fan-out, small queues |

## Storage and compute

| Technology | What it's for | Notes |
|---|---|---|
| **Amazon S3 (object storage)** | Blobs, media, backups, data lake | Effectively unlimited; 3,500 writes/5,500 reads per second per prefix; strong read-after-write consistency; lifecycle tiers; presigned URLs; event notifications |
| **CDN (CloudFront, Cloudflare, Akamai)** | Edge caching and delivery | Static assets, media segments, API acceleration, WAF |
| **ZooKeeper / etcd / Consul** | Coordination: leader election, config, service discovery, locks | Consensus-based; small data only; etcd backs Kubernetes |
| **Flink** | Stateful stream processing | Event-time windows, exactly-once state, large state |
| **Spark** | Batch (and micro-batch streaming) at scale | ETL, ML feature generation, large joins |
| **Kubernetes** | Running containers at scale | Autoscaling (HPA/KEDA/Karpenter), self-healing, rolling deploys |
| **AWS Lambda** | Event-driven functions | Spiky or glue workloads; 15-minute limit; cold starts |
| **Temporal / Step Functions** | Durable workflow orchestration | Sagas, long-running business processes with retries and timers |

## A sensible default stack

When the interviewer has no constraints, this stack is easy to defend and lets you focus on the hard parts:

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

Then swap components only when a requirement forces it: Cassandra or DynamoDB for write rates beyond one primary, Flink for real-time aggregation, ClickHouse for analytics, WebSocket gateways for real-time.

## Say it

> **30 seconds** — My default stack is Postgres for the system of record, Redis for caching and counters, Kafka or SQS for asynchronous work, S3 plus a CDN for files, and stateless services on Kubernetes behind a gateway. I swap a component only when a number or a requirement forces it, such as Cassandra or DynamoDB for write rates beyond one primary, Elasticsearch for full-text, or ClickHouse for analytics.

> **2 minutes** — Each technology has a sweet spot. Postgres for transactions and flexible queries up to the limits of one primary. DynamoDB when access patterns are fixed and I want unlimited scale with no operations, at the cost of designing tables around keys. Cassandra for write-heavy, time-ordered data across data centres. Redis for anything that must be sub-millisecond: caches, rate limits, leaderboards, presence. Kafka when I need replay, ordering per key and many consumers; SQS when I just need a reliable task queue with no operations. Elasticsearch for relevance search, kept in sync by CDC. S3 for blobs with presigned uploads. Flink for stateful streaming with event-time windows. ZooKeeper or etcd for coordination. I always say the limit I'm accepting: Kafka's partition count caps parallelism, DynamoDB punishes hot partitions, Elasticsearch isn't a source of truth.

## Scenarios

<details class="q"><summary>Kafka or SQS for an order-processing pipeline with 5 downstream consumers?</summary>

If the five consumers each need every order event independently, may need replay after a bug, and ordering per order matters: Kafka (or SNS fan-out to five SQS queues if you want zero operations and don't need replay). If it's one task queue processed by a worker pool: SQS. The deciding questions are replay, multiple independent consumers, ordering and operational appetite.
</details>

<details class="q"><summary>Redis or Memcached for a cache?</summary>

Memcached for a simple, large, multi-threaded string cache where losing everything on restart is fine. Redis when you also need data structures (sorted sets, hashes), atomic operations (INCR, Lua), replication and failover, persistence, pub/sub or streams. Most teams choose Redis (or Valkey) for flexibility.
</details>

## Traps

- Naming five databases in one design without saying why each is needed.
- Using Elasticsearch or Redis as the only copy of important data.
- Choosing Kafka for a simple job queue that SQS would handle with zero operations.
- Forgetting operational cost when choosing self-managed clusters.
