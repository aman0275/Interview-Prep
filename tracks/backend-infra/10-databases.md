# Databases: models, indexing and transactions

**Why databases deserve the most prep time.** In most backend systems, the database is the component that holds the truth, is hardest to scale, and causes the most outages and slowdowns. Interviewers know this, so they probe it deeply: why you chose a database, how indexes actually work, what isolation level you're running and what anomalies it allows. This module builds that understanding from the ground up; the next module covers scaling it.

## SQL vs NoSQL

### Understand
Relational databases store data in tables with a fixed schema and let you query it any way you like with joins and transactions. NoSQL databases give up some of that flexibility (joins, ad-hoc queries, sometimes transactions) to get horizontal scale, flexible schemas, or predictable performance for known access patterns.

The real question isn't SQL vs NoSQL; it's **"what are my access patterns, consistency needs and scale?"**

**Why NoSQL databases exist.** Relational databases were designed for one machine. Joins and multi-row transactions are easy when all the data is in one place, and very hard when it's spread over 100 machines: a join may need data from many of them, and a transaction must coordinate them. In the 2000s, companies like Amazon and Google hit the limit of one machine and built systems that **partition data by key** across many machines from the start. To make that work, they dropped (or limited) the features that need cross-machine coordination: joins, ad-hoc queries, multi-item transactions. In exchange, they get near-unlimited scale and predictable latency, as long as you access data the way the table was designed for.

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

**"Schemaless" is a myth.** NoSQL data still has a schema; it's just enforced by your application code instead of the database. If version 1 of your app wrote `{"name": "Ann"}` and version 2 expects `{"firstName": ..., "lastName": ...}`, your code must handle both forever (or migrate the data). Flexibility helps when shapes genuinely vary (product attributes per category); it hurts when it hides inconsistent data.

### Say it
> **30 seconds** — I default to PostgreSQL because most domains are relational, need transactions, and evolve in ways you can't predict, and Postgres scales further than people think with good indexes, replicas and partitioning. I reach for NoSQL when the access patterns are well known and the scale or latency needs outgrow a single primary, like DynamoDB for a high-volume key-value workload with single-digit-millisecond reads at any scale, or Cassandra for huge write-heavy time series.

> **2 minutes** — My first questions are about access patterns, consistency and scale. If the domain has relationships, needs transactions across entities, or I can't predict tomorrow's queries, I pick a relational database, usually Postgres: one machine goes a very long way with good indexes, read replicas, connection pooling and partitioning, and JSONB covers the parts whose shape varies. I move a workload to NoSQL when I know exactly how it'll be accessed and need scale or latency guarantees one primary can't give: DynamoDB for key-based access at any scale with no operations, Cassandra or Scylla for very write-heavy time series, Elasticsearch for full-text search as a secondary store. The cost of NoSQL is that you design the table around the queries up front, joins move into the application, and new query patterns can mean new indexes or even a data migration. Many systems use both: Postgres as the source of truth, with specialised stores fed from it.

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

**Two differences worth explaining in an interview:**
- **Clustered index (MySQL) vs heap (Postgres).** InnoDB stores the table's rows *inside* the primary-key B-tree, sorted by primary key. A lookup by PK is one tree walk, and range scans by PK are very fast. But inserting random keys (random UUIDv4) lands rows on random pages, causing page splits and fragmentation; that's why sequential keys (auto-increment, UUIDv7) matter more in MySQL. Postgres stores rows in a heap in arrival order, and every index (including the PK) points into the heap.
- **Process per connection (Postgres).** Each connection is an OS process using several MB of memory, so thousands of direct connections hurt. That's why Postgres almost always runs behind a pooler (PgBouncer, RDS Proxy).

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

**How DynamoDB finds an item, and why design starts from queries.** DynamoDB hashes the partition key to pick one partition (one small group of servers), then uses the sort key to find items within it. That's why any lookup by key is fast at any table size. But a query by anything else (say, "all orders with status SHIPPED") has no key to hash, so without an index it must `Scan` every partition. So with DynamoDB you list your queries first and design keys and GSIs to answer each one:

| Access pattern | Key design |
|---|---|
| Get customer by ID | `PK=CUSTOMER#42`, `SK=PROFILE` |
| Customer's orders, newest first | `PK=CUSTOMER#42`, `SK begins_with ORDER#`, scan backwards |
| Order by order ID | GSI1: `GSI1PK=ORDER#o-9` |
| Orders by status for ops dashboard | GSI2: `GSI2PK=STATUS#SHIPPED#<shard>`, `GSI2SK=date` (sharded to avoid a hot key) |

> **From your work** — At Hashedin you worked with MongoDB for Elevance Health (conditional data-fix scripts and script optimisation); at GreenStitch PostgreSQL was the core store, with JSONB for flexible LCA impact factors (one row per methodology). That's a good answer to "when have you used a document model inside a relational DB?": JSONB gave schema flexibility where the shape varied, while keeping joins and transactions for everything else.

## Indexing

### Understand
Without an index, finding rows means scanning the table. An index is a separate sorted structure that maps values to row locations, so lookups become logarithmic. Every index speeds reads and **slows writes** (each insert updates every index) and uses storage.

> **Analogy** — An index is the index at the back of a textbook. To find "photosynthesis" you don't read all 800 pages; you look it up alphabetically and jump to page 312. But every time the author adds a page, the index must be updated too, and a book with an index for every word would be twice as thick.

### How a B-tree lookup works
A B-tree is a wide, shallow tree of fixed-size pages (8 KB in Postgres). Each internal page holds hundreds of keys pointing to child pages; leaf pages hold keys pointing to rows, and leaves are linked left to right for range scans.

```
                     [ 100 | 500 ]                       ← root page
            ┌───────────┼─────────────┐
     [ 20 | 60 ]   [ 200 | 350 ]   [ 700 | 900 ]          ← internal pages
      ...            │
               [201 202 ... 349] ─► [350 351 ...] ─► ...  ← leaf pages, linked for range scans
                 │
                 └─► row location (heap page 8812, slot 4)
```

Because each page holds hundreds of keys, a table with a billion rows needs only about 4 levels. A lookup reads ~4 pages (mostly already cached in memory), instead of scanning millions. Range queries (`WHERE created_at BETWEEN …`) find the start, then walk the linked leaves.

### B-tree vs LSM-tree
- **B-tree** (Postgres, MySQL): a balanced tree of pages; updates in place. Fast reads and range scans; random writes cost page updates. The default for OLTP.
- **LSM-tree** (Cassandra, RocksDB, ScyllaDB, DynamoDB's storage engine is its own): writes go to an in-memory table and a log, flushed as sorted immutable files (SSTables) and **compacted** in the background. Very fast writes; reads may check several files (Bloom filters help); compaction costs I/O. Great for write-heavy workloads.

**Why LSM writes are fast.** A B-tree update must find the right page on disk and modify it in place: random I/O. An LSM-tree just appends to a log and an in-memory sorted table; when that fills, it's written out as one sequential file. Disks (and SSDs) are much faster at sequential writes. The cost moves to reads (check memory, then several files, newest first) and to background compaction that merges files.

### Index types and techniques (Postgres)
- **Composite index** `(tenant_id, created_at)`: works for queries filtering on the **leftmost prefix** (`tenant_id`, or `tenant_id` + `created_at`), not on `created_at` alone. Put equality columns first, then range or sort columns.
- **Covering index** (`INCLUDE (amount)`): the query can be answered from the index alone (index-only scan).
- **Partial index** `WHERE status = 'PENDING'`: small and fast for a hot subset.
- **Expression index** `ON lower(email)`: for queries on computed values.
- **GIN** for JSONB, arrays and full-text; **GiST** for geometry and ranges; **BRIN** for huge naturally ordered tables (time series), tiny and cheap.
- **Hash** indexes for equality only (rarely needed).
- **`CREATE INDEX CONCURRENTLY`** builds without blocking writes (slower, can't run in a transaction, can leave an invalid index if it fails).

**Why composite column order matters, with a phone book.** A phone book is sorted by (last name, first name). Finding "Sharma, Aman" is fast. Finding all "Sharma"s is fast. Finding everyone called "Aman" is slow: they're scattered across the book. Same for an index on `(tenant_id, created_at)`: it's sorted by tenant first, then by date within each tenant.

```sql
-- index: (tenant_id, created_at)
WHERE tenant_id = 7                                   -- uses index ✓
WHERE tenant_id = 7 AND created_at > now() - '7 days' -- uses index fully ✓
WHERE tenant_id = 7 ORDER BY created_at DESC LIMIT 20 -- index gives order for free ✓
WHERE created_at > now() - '7 days'                   -- can't use it efficiently ✗
```

### Reading a query plan
`EXPLAIN (ANALYZE, BUFFERS)` shows the plan with real timings. Watch for: `Seq Scan` on big tables, estimated vs actual row counts far apart (stale statistics; run `ANALYZE`), `Nested Loop` over many rows, sorts spilling to disk, and high buffer reads.

```
Index Scan using orders_tenant_created_idx on orders  (cost=0.43..812.20 rows=200 width=64)
                                                      (actual time=0.04..1.10 rows=187 loops=1)
  Index Cond: ((tenant_id = 7) AND (created_at > ...))
  Buffers: shared hit=190
Planning Time: 0.2 ms   Execution Time: 1.3 ms
```

How to read it: the node type (Index Scan, good), estimated rows (200) vs actual (187), close, so statistics are healthy; `shared hit` means pages came from memory, not disk. If you saw `Seq Scan … rows=4,000,000` with `Rows Removed by Filter: 3,999,800`, the database read four million rows to return two hundred: you need an index.

**Why the planner ignores your index:** the filter isn't selective (it matches 30% of rows, so a sequential scan is cheaper), a function or type cast on the column (`WHERE date(created_at) = …`), a leading wildcard (`LIKE '%abc'`), the wrong column order in a composite index, or stale statistics.

> **From your work** — Your strongest database stories: a composite index on the partitioned `scope3_carbon_summary` table took a query from 47.4 s to 8.6 s (measured on preprod), a session-id index in rocketData took a lookup from 9.1 ms to 0.03 ms, a correlated subquery rewritten as a LEFT JOIN went from 270 to 47 ms with 105,715 rows verified identical, and per-row supplier upserts replaced by a set-based upsert went from 143.9 s to 0.16 s. Tell these as "EXPLAIN ANALYZE showed X, I changed Y, verified results identical, measured Z".

<details class="q"><summary>Interview: you add an index and the query is still slow. What could be going on?</summary>

First check the plan actually uses it (`EXPLAIN ANALYZE`). If not: the filter wraps the column in a function or cast, the composite order doesn't match the filter's leftmost columns, the predicate isn't selective enough that the planner prefers a sequential scan, or statistics are stale. If it does use the index but is still slow: it's fetching many rows from the heap one by one (consider a covering index with `INCLUDE`, so it's an index-only scan), pages aren't in memory (high `shared read`), the slow part is a sort or join elsewhere in the plan, or it isn't slow execution at all but lock waits. And check the index is valid: a failed `CREATE INDEX CONCURRENTLY` leaves an invalid index that's never used.

**Follow-up: what's the cost of adding indexes?** Every insert, update of an indexed column, and delete must update each index, so write latency and WAL volume grow; indexes use disk and memory (pushing useful data out of cache); and they slow down vacuum. I remove unused indexes (check `pg_stat_user_indexes` for zero scans).

</details>

## Transactions, isolation and concurrency

### ACID
- **Atomicity:** all or nothing (via the write-ahead log and rollback).
- **Consistency:** constraints hold before and after.
- **Isolation:** concurrent transactions don't see each other's partial work (to a chosen degree).
- **Durability:** committed means it survives a crash (WAL flushed to disk).

**How durability actually works: the write-ahead log.** Before changing data pages, the database appends a description of the change to the WAL and flushes it to disk. Only then does `COMMIT` return. The data pages themselves are written later, lazily. If the server crashes, it replays the WAL on startup to redo committed changes. That's why commit latency is dominated by the WAL flush (an fsync), and why the WAL is also what replication ships to replicas.

### Isolation levels and the anomalies they allow

| Level | Dirty read | Non-repeatable read | Phantom | Lost update / write skew |
|---|---|---|---|---|
| Read Uncommitted | Possible | Possible | Possible | Possible |
| Read Committed (Postgres default) | No | Possible | Possible | Possible |
| Repeatable Read (MySQL default; Postgres = snapshot isolation) | No | No | Postgres: no; MySQL: prevented with gap locks | Write skew possible |
| Serializable | No | No | No | No |

**The anomalies in plain words:**
- **Dirty read:** you see another transaction's uncommitted change, which it then rolls back. You acted on data that never existed.
- **Non-repeatable read:** you read a row twice in one transaction and get different values, because someone committed an update in between.
- **Phantom:** you run the same query twice (`WHERE status = 'PENDING'`) and new rows appear, because someone inserted matching rows.
- **Lost update:** two transactions read a balance of 100, each adds 10, both write 110. Fix: `UPDATE … SET balance = balance + 10` (atomic), `SELECT … FOR UPDATE`, or optimistic locking.
- **Write skew:** two doctors each check "at least one other doctor is on call", both go off call. Each read was valid; together they break the rule. Only Serializable (Postgres SSI) or explicit locks prevent it.

**Lost update, step by step:**

```
T1: SELECT balance → 100              T2: SELECT balance → 100
T1: UPDATE balance = 110; COMMIT      T2: UPDATE balance = 110; COMMIT
→ final balance 110, but two deposits of 10 were made. One update was lost.
Fix: UPDATE accounts SET balance = balance + 10 WHERE id = 42;   -- the DB does read+write atomically
```

### MVCC (how Postgres gives readers and writers no blocking)
Each row version carries the transaction IDs that created (`xmin`) and deleted (`xmax`) it. A transaction sees only versions committed before its snapshot. Updates write a **new version**; old ones become dead tuples that **VACUUM** reclaims. Consequences: long-running transactions block cleanup and cause **bloat**; autovacuum tuning matters; transaction ID wraparound must be prevented by vacuum freezing.

```
UPDATE price from 10 to 12 by transaction 501:
  version A: price=10  xmin=400  xmax=501   ← still visible to transactions whose snapshot predates 501
  version B: price=12  xmin=501  xmax=–     ← visible to transactions starting after 501 commits
A long report started at transaction 450 keeps reading version A, without blocking the writer.
VACUUM can remove version A only after no running transaction can still see it.
```

That last line is why one forgotten open transaction (an idle session in a transaction for hours) makes tables bloat: VACUUM can't remove any dead versions newer than that transaction's snapshot.

### Optimistic vs pessimistic locking
- **Pessimistic:** `SELECT … FOR UPDATE` locks the row until commit. Good under high contention; risk of deadlocks and blocking.
- **Optimistic:** a `version` column; `UPDATE … WHERE id = ? AND version = ?`; zero rows updated means someone else won, so retry. Good when conflicts are rare (JPA `@Version`).
- **`FOR UPDATE SKIP LOCKED`:** lets many workers pull different rows from a jobs table without blocking each other. A solid job queue in Postgres.

```sql
-- a worker claims the next job without blocking other workers
BEGIN;
SELECT id, payload FROM jobs
 WHERE status = 'PENDING'
 ORDER BY created_at
 LIMIT 1
 FOR UPDATE SKIP LOCKED;           -- rows locked by other workers are skipped, not waited on
UPDATE jobs SET status = 'RUNNING' WHERE id = :id;
COMMIT;
```

### Deadlocks
Two transactions lock rows in opposite orders. Databases detect and kill one. Prevent them by locking in a consistent order, keeping transactions short, and indexing foreign keys.

```
T1: lock row A ... wants row B (held by T2) → waits
T2: lock row B ... wants row A (held by T1) → waits     → deadlock; Postgres aborts one after deadlock_timeout
Fix: both lock in the same order (always A then B, e.g. ORDER BY id ... FOR UPDATE)
```

<details class="q"><summary>Interview: which isolation level do you use, and how do you deal with its anomalies?</summary>

I use the default, Read Committed in Postgres, for most work, because it's fast and doesn't cause serialization failures. Then I handle the specific anomalies where they matter: lost updates with atomic SQL (`SET qty = qty - 1 WHERE qty >= 1`) or optimistic locking with a version column; check-then-act races with unique constraints or `SELECT … FOR UPDATE`; and for genuine multi-row invariants (write skew, like "at least one doctor on call"), either an explicit lock on a shared row or a Serializable transaction for that operation, with a retry loop for serialization failures. I'd use Repeatable Read for reports that need a consistent snapshot across several queries.

**Follow-up: what does Serializable cost in Postgres?** It tracks read/write dependencies (SSI) and aborts transactions that could produce a non-serializable result, so the application must retry on serialization failures, and under contention abort rates rise. It's correct and often fine for small critical transactions, not something to turn on globally without testing.

</details>

## Zero-downtime schema changes
- **Expand and contract:** add the new column (nullable) → deploy code that writes both → backfill in batches → switch reads → stop writing the old → drop it later.
- Use `lock_timeout` so a DDL statement waiting for a lock doesn't queue every other query behind it.
- Add constraints as `NOT VALID`, then `VALIDATE CONSTRAINT` separately (a weaker lock).
- `CREATE INDEX CONCURRENTLY`.
- Avoid rewriting large tables (changing a column type, adding a volatile default in old versions).

**Why `lock_timeout` matters so much.** `ALTER TABLE` needs an exclusive lock, briefly. If a long-running query holds a conflicting lock, the `ALTER` waits, and every new query on that table queues *behind the ALTER*. A two-second migration becomes a ten-minute outage. With `lock_timeout = '5s'` (or 30 s), the ALTER gives up instead, and you retry later.

**Renaming a column with expand and contract:**

```
1. Expand:   ADD COLUMN full_name (nullable)
2. Deploy:   app writes both name and full_name; reads name
3. Backfill: UPDATE ... SET full_name = name in batches of 10,000
4. Deploy:   app reads full_name (still writes both)
5. Deploy:   app stops writing name
6. Contract: DROP COLUMN name (weeks later)
Each step is backwards compatible, so any deploy can be rolled back.
```

> **From your work** — Flyway in production with `lock_timeout='30s'` and constraints added `NOT VALID` then validated, plus "rename-swap" cutovers and verified, reversible migrations. That is exactly what a senior interviewer wants to hear.

## Scenarios

<details class="q"><summary>A query that was fast last month now takes 12 seconds. How do you investigate?</summary>

`EXPLAIN (ANALYZE, BUFFERS)` the query and compare with the expected plan. Common causes: data growth crossed a threshold so the planner switched to a sequential scan or a different join; stale statistics (estimated vs actual rows wildly off → `ANALYZE`); table or index bloat from a long-running transaction blocking vacuum; parameter-sensitive plans (a generic plan chosen for a skewed value); a missing index for a new filter; lock waits rather than slow execution (check `pg_stat_activity` and `pg_locks`). Fix the root cause, verify identical results, and measure before and after. Then add `pg_stat_statements` monitoring so regressions show up earlier.

</details>

<details class="q"><summary>Prevent overselling: 100 units of stock, thousands of concurrent buyers.</summary>

Make the decrement atomic and conditional in the database: `UPDATE inventory SET qty = qty - 1 WHERE sku = ? AND qty >= 1`, and check the affected row count. No read-then-write in the application. For extreme contention on one SKU (flash sale), move the counter to Redis with an atomic `DECR` or a Lua script, and reconcile to the database asynchronously, or pre-split stock into several buckets. Wrap the purchase in a reservation with an expiry so abandoned checkouts release stock.

**Follow-up: why not `SELECT qty` then `UPDATE` in the app?** Between the read and the write, other buyers read the same value; all see "1 left", all write 0, and you sell the last unit many times. The conditional `UPDATE` makes the check and the change one atomic step.

</details>

<details class="q"><summary>Interview: design the schema for a multi-tenant SaaS where every query filters by tenant.</summary>

Shared tables with a `tenant_id` column on every tenant-owned table, and `tenant_id` as the **first** column of most composite indexes and unique constraints (`UNIQUE (tenant_id, email)`), so every query uses an index scoped to one tenant. Enforce isolation in more than one place: application code always adds the tenant filter (a repository base class or Hibernate filter), and Postgres **row-level security** policies as a backstop. Very large tenants can later be moved to their own partition or database (partitioning by `tenant_id`, or a tenant-to-shard lookup table). Watch noisy neighbours: per-tenant rate limits and query timeouts.

</details>

## Traps
- Indexing every column (slows writes, confuses the planner).
- Composite index column order wrong for the query.
- Assuming Repeatable Read prevents write skew.
- Long transactions in Postgres (bloat, lock pile-ups).
- `ALTER TABLE` on a big table without thinking about locks.
- Choosing DynamoDB and then needing ad-hoc queries.
- Read-then-write in application code for counters and stock.
