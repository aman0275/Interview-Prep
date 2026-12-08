# Databases: models, indexing and transactions

## SQL vs NoSQL

### Understand
Relational databases store data in tables with a fixed schema and let you query it any way you like with joins and transactions. NoSQL databases give up some of that flexibility (joins, ad-hoc queries, sometimes transactions) to get horizontal scale, flexible schemas, or predictable performance for known access patterns.

The real question isn't SQL vs NoSQL; it's **"what are my access patterns, consistency needs and scale?"**

### The NoSQL families

| Type | Model | Examples | Good for |
|---|---|---|---|
| Key-value | Key → blob | DynamoDB, Redis | Sessions, carts, lookups by ID |
| Document | Key → JSON document | MongoDB, DynamoDB, Couchbase | Aggregates read together, flexible schemas |
| Wide-column | Partition key → sorted columns | Cassandra, ScyllaDB, Bigtable | Huge write volumes, time series |
| Graph | Nodes and edges | Neo4j, Neptune | Relationships, recommendations, fraud rings |
| Search | Inverted index | Elasticsearch, OpenSearch | Full-text search, log analytics |
| Time series | Time-ordered metrics | TimescaleDB, InfluxDB | Metrics, IoT |

### Compare

| | Relational (PostgreSQL, MySQL) | NoSQL (DynamoDB, MongoDB, Cassandra) |
|---|---|---|
| Schema | Fixed, enforced | Flexible, enforced in the app |
| Queries | Any query, joins, aggregates | Designed for known access patterns |
| Transactions | Full ACID across tables | Limited (per item/document; some multi-item) |
| Scaling | Vertical + replicas; sharding is hard | Horizontal by design (partitioning built in) |
| Consistency | Strong | Tunable, often eventual by default |
| Performance | Great until a single node is the limit | Predictable at any scale for key lookups |
| Best for | Complex domains, reporting, money, unknown future queries | Massive scale, simple access patterns, flexible data |

### Say it
> **30 seconds** — I default to PostgreSQL because most domains are relational, need transactions, and evolve in ways you can't predict, and Postgres scales further than people think with good indexes, replicas and partitioning. I reach for NoSQL when the access patterns are well known and the scale or latency needs outgrow a single primary, like DynamoDB for a high-volume key-value workload with single-digit-millisecond reads at any scale, or Cassandra for huge write-heavy time series.

## PostgreSQL vs MySQL

| | PostgreSQL | MySQL (InnoDB) |
|---|---|---|
| Architecture | Process per connection | Thread per connection |
| MVCC | Old row versions stay in the table; **VACUUM** cleans them | Old versions in undo logs; purge thread |
| Primary key | Heap table; indexes point to tuples | **Clustered index**: rows stored in PK order; secondary indexes store the PK |
| Default isolation | Read Committed | Repeatable Read (with gap locks) |
| Features | Rich types (JSONB, arrays, ranges), GIN/GiST/BRIN indexes, partial and expression indexes, CTEs, window functions, extensions (PostGIS, pgvector, TimescaleDB) | Simpler, very fast for simple OLTP reads; mature replication; huge ecosystem |
| Replication | Physical streaming (WAL), logical replication | Binlog-based (row/statement), group replication |
| Pitfalls | Connection cost (needs pooling), vacuum and bloat, transaction ID wraparound | Random UUID PKs fragment the clustered index; fewer advanced features |

**Choose Postgres** for complex queries, JSON, extensions, strict correctness. **Choose MySQL** where the team and tooling are MySQL, for simple high-volume OLTP, or with Vitess for massive sharding. Both are excellent; Aurora offers both.

## MongoDB vs DynamoDB

| | MongoDB | DynamoDB |
|---|---|---|
| Model | Documents (BSON), rich queries, secondary indexes, aggregation pipeline | Key-value/document; access by partition key (+ sort key) or indexes |
| Query flexibility | High (ad-hoc queries, aggregations) | Low: design tables around queries |
| Scaling | Replica sets; sharding by shard key (you operate it, or Atlas) | Fully managed, automatic partitioning, any scale |
| Transactions | Multi-document ACID | `TransactWriteItems` up to 100 items |
| Consistency | Tunable read/write concerns | Eventually consistent or strongly consistent reads (within a region) |
| Ops and cost | Clusters to size (Atlas helps) | Serverless; on-demand or provisioned capacity |
| Pick when | Flexible document data, rich queries, multi-cloud | AWS, predictable key access, extreme scale, zero ops |

### DynamoDB in depth (frequently asked)
- **Primary key:** partition key (hashed to choose a partition) or partition key + sort key (items in a partition sorted by sort key, enabling range queries like "orders for customer X in March").
- **Partitions:** each handles up to about 3,000 read units and 1,000 write units per second, and 10 GB. **Adaptive capacity** shifts throughput to hot partitions, but one hot key still has a ceiling. Choose high-cardinality partition keys.
- **GSI** (global secondary index): different partition and sort key, its own capacity, eventually consistent. **LSI:** same partition key, different sort key, defined at creation, strongly consistent option.
- **Single-table design:** store several entity types in one table with generic keys (`PK=CUSTOMER#42`, `SK=ORDER#2026-12-01`) so one query fetches related items. Powerful, but rigid: changing access patterns is costly.
- **Capacity modes:** on-demand (pay per request, instant scale) or provisioned with auto scaling (cheaper at steady load).
- **Extras:** items up to 400 KB; TTL for automatic expiry; **DynamoDB Streams** for CDC (feed Lambda, build projections); DAX (in-memory cache); global tables (multi-region, multi-active replication).
- **Avoid:** `Scan` in hot paths, low-cardinality partition keys (status, date), and large items.

> **From your work** — At Hashedin you worked with MongoDB for Elevance Health (conditional data-fix scripts and script optimisation); at GreenStitch PostgreSQL was the core store, with JSONB for flexible LCA impact factors (one row per methodology). That's a good answer to "when have you used a document model inside a relational DB?": JSONB gave schema flexibility where the shape varied, while keeping joins and transactions for everything else.

## Indexing

### Understand
Without an index, finding rows means scanning the table. An index is a separate sorted structure that maps values to row locations, so lookups become logarithmic. Every index speeds reads and **slows writes** (each insert updates every index) and uses storage.

### B-tree vs LSM-tree
- **B-tree** (Postgres, MySQL): a balanced tree of pages; updates in place. Fast reads and range scans; random writes cost page updates. The default for OLTP.
- **LSM-tree** (Cassandra, RocksDB, ScyllaDB, DynamoDB's storage engine is its own): writes go to an in-memory table and a log, flushed as sorted immutable files (SSTables) and **compacted** in the background. Very fast writes; reads may check several files (Bloom filters help); compaction costs I/O. Great for write-heavy workloads.

### Index types and techniques (Postgres)
- **Composite index** `(tenant_id, created_at)`: works for queries filtering on the **leftmost prefix** (`tenant_id`, or `tenant_id` + `created_at`), not on `created_at` alone. Put equality columns first, then range or sort columns.
- **Covering index** (`INCLUDE (amount)`): the query can be answered from the index alone (index-only scan).
- **Partial index** `WHERE status = 'PENDING'`: small and fast for a hot subset.
- **Expression index** `ON lower(email)`: for queries on computed values.
- **GIN** for JSONB, arrays and full-text; **GiST** for geometry and ranges; **BRIN** for huge naturally ordered tables (time series), tiny and cheap.
- **Hash** indexes for equality only (rarely needed).
- **`CREATE INDEX CONCURRENTLY`** builds without blocking writes (slower, can't run in a transaction, can leave an invalid index if it fails).

### Reading a query plan
`EXPLAIN (ANALYZE, BUFFERS)` shows the plan with real timings. Watch for: `Seq Scan` on big tables, estimated vs actual row counts far apart (stale statistics; run `ANALYZE`), `Nested Loop` over many rows, sorts spilling to disk, and high buffer reads.

**Why the planner ignores your index:** the filter isn't selective (it matches 30% of rows, so a sequential scan is cheaper), a function or type cast on the column (`WHERE date(created_at) = …`), a leading wildcard (`LIKE '%abc'`), the wrong column order in a composite index, or stale statistics.

> **From your work** — Your strongest database stories: a composite index on the partitioned `scope3_carbon_summary` table took a query from 47.4 s to 8.6 s (measured on preprod), a session-id index in rocketData took a lookup from 9.1 ms to 0.03 ms, a correlated subquery rewritten as a LEFT JOIN went from 270 to 47 ms with 105,715 rows verified identical, and per-row supplier upserts replaced by a set-based upsert went from 143.9 s to 0.16 s. Tell these as "EXPLAIN ANALYZE showed X, I changed Y, verified results identical, measured Z".

## Transactions, isolation and concurrency

### ACID
- **Atomicity:** all or nothing (via the write-ahead log and rollback).
- **Consistency:** constraints hold before and after.
- **Isolation:** concurrent transactions don't see each other's partial work (to a chosen degree).
- **Durability:** committed means it survives a crash (WAL flushed to disk).

### Isolation levels and the anomalies they allow

| Level | Dirty read | Non-repeatable read | Phantom | Lost update / write skew |
|---|---|---|---|---|
| Read Uncommitted | Possible | Possible | Possible | Possible |
| Read Committed (Postgres default) | No | Possible | Possible | Possible |
| Repeatable Read (MySQL default; Postgres = snapshot isolation) | No | No | Postgres: no; MySQL: prevented with gap locks | Write skew possible |
| Serializable | No | No | No | No |

- **Lost update:** two transactions read a balance of 100, each adds 10, both write 110. Fix: `UPDATE … SET balance = balance + 10` (atomic), `SELECT … FOR UPDATE`, or optimistic locking.
- **Write skew:** two doctors each check "at least one other doctor is on call", both go off call. Each read was valid; together they break the rule. Only Serializable (Postgres SSI) or explicit locks prevent it.

### MVCC (how Postgres gives readers and writers no blocking)
Each row version carries the transaction IDs that created (`xmin`) and deleted (`xmax`) it. A transaction sees only versions committed before its snapshot. Updates write a **new version**; old ones become dead tuples that **VACUUM** reclaims. Consequences: long-running transactions block cleanup and cause **bloat**; autovacuum tuning matters; transaction ID wraparound must be prevented by vacuum freezing.

### Optimistic vs pessimistic locking
- **Pessimistic:** `SELECT … FOR UPDATE` locks the row until commit. Good under high contention; risk of deadlocks and blocking.
- **Optimistic:** a `version` column; `UPDATE … WHERE id = ? AND version = ?`; zero rows updated means someone else won, so retry. Good when conflicts are rare (JPA `@Version`).
- **`FOR UPDATE SKIP LOCKED`:** lets many workers pull different rows from a jobs table without blocking each other. A solid job queue in Postgres.

### Deadlocks
Two transactions lock rows in opposite orders. Databases detect and kill one. Prevent them by locking in a consistent order, keeping transactions short, and indexing foreign keys.

## Zero-downtime schema changes
- **Expand and contract:** add the new column (nullable) → deploy code that writes both → backfill in batches → switch reads → stop writing the old → drop it later.
- Use `lock_timeout` so a DDL statement waiting for a lock doesn't queue every other query behind it.
- Add constraints as `NOT VALID`, then `VALIDATE CONSTRAINT` separately (a weaker lock).
- `CREATE INDEX CONCURRENTLY`.
- Avoid rewriting large tables (changing a column type, adding a volatile default in old versions).

> **From your work** — Flyway in production with `lock_timeout='30s'` and constraints added `NOT VALID` then validated, plus "rename-swap" cutovers and verified, reversible migrations. That is exactly what a senior interviewer wants to hear.

## Scenarios

<details class="q"><summary>A query that was fast last month now takes 12 seconds. How do you investigate?</summary>

`EXPLAIN (ANALYZE, BUFFERS)` the query and compare with the expected plan. Common causes: data growth crossed a threshold so the planner switched to a sequential scan or a different join; stale statistics (estimated vs actual rows wildly off → `ANALYZE`); table or index bloat from a long-running transaction blocking vacuum; parameter-sensitive plans (a generic plan chosen for a skewed value); a missing index for a new filter; lock waits rather than slow execution (check `pg_stat_activity` and `pg_locks`). Fix the root cause, verify identical results, and measure before and after. Then add `pg_stat_statements` monitoring so regressions show up earlier.

</details>

<details class="q"><summary>Prevent overselling: 100 units of stock, thousands of concurrent buyers.</summary>

Make the decrement atomic and conditional in the database: `UPDATE inventory SET qty = qty - 1 WHERE sku = ? AND qty >= 1`, and check the affected row count. No read-then-write in the application. For extreme contention on one SKU (flash sale), move the counter to Redis with an atomic `DECR` or a Lua script, and reconcile to the database asynchronously, or pre-split stock into several buckets. Wrap the purchase in a reservation with an expiry so abandoned checkouts release stock.

</details>

## Traps
- Indexing every column (slows writes, confuses the planner).
- Composite index column order wrong for the query.
- Assuming Repeatable Read prevents write skew.
- Long transactions in Postgres (bloat, lock pile-ups).
- `ALTER TABLE` on a big table without thinking about locks.
- Choosing DynamoDB and then needing ad-hoc queries.
