# Database scaling: replication, partitioning, sharding and pooling

**What we're solving.** A single database server runs out of something: CPU (too many or too expensive queries), memory (the hot data no longer fits in cache), disk I/O, connections, or storage. Each scaling technique targets a different one of these limits, so the first step is always to find out *which* limit you're hitting. Replication helps reads and availability; partitioning helps big tables; sharding helps writes and total size; pooling helps connections.

| Limit you're hitting | Typical symptom | First tools |
|---|---|---|
| Expensive queries | High CPU, slow queries in `pg_stat_statements` | Indexes, query rewrites, caching |
| Too many reads | CPU high, mostly SELECTs | Caching, read replicas |
| Too many writes | WAL volume, lock waits, I/O saturation | Batching, vertical scale, then sharding |
| Huge tables | Slow scans, slow vacuum, bloated indexes | Partitioning, archiving |
| Connections | "too many connections", memory pressure | Pooling (PgBouncer, RDS Proxy) |

## The order of operations

Scaling a database is expensive and risky, so do the cheap things first:

1. **Fix queries and indexes** (often a 10–100× win). Remove N+1 queries; batch writes.
2. **Connection pooling** (Postgres especially).
3. **Caching** hot reads.
4. **Vertical scaling** (bigger instance, faster storage, more IOPS).
5. **Read replicas** for read-heavy load.
6. **Partitioning** big tables within one database.
7. **Moving data out:** archive cold data; send analytics to a warehouse; use specialised stores (search, time series).
8. **Sharding** (or a distributed SQL database) when writes or data size truly exceed one primary.

> **Rule of thumb** — Sharding is a one-way door that touches every query. Interviewers want to see that you know how far you can get before it.

**What an N+1 query is (it's the most common win).** Loading 50 orders and then, in a loop, loading each order's customer: 1 query for the orders + 50 queries for customers = 51 round trips. ORMs do this silently with lazy loading. Replace it with one join or one `WHERE id IN (...)` query: 2 round trips. At 2 ms per round trip, that's 100 ms saved per page, and 49 fewer queries for the database to run.

## Replication

### Understand
Keep copies of the data on several machines to survive failures (**availability**) and to spread reads (**scale**).

### How it works
- **Leader-follower (primary-replica):** all writes go to the leader, which ships its change log (Postgres WAL, MySQL binlog) to followers. Most common.
- **Multi-leader:** several nodes accept writes and exchange changes. Needed for multi-region writes; conflicts must be resolved (last-write-wins, CRDTs, app logic).
- **Leaderless (Dynamo-style):** clients write to several replicas with quorums (Cassandra, DynamoDB internally).

```
                 writes                 WAL stream
App ───────────────────► Primary ─────────────────┬──► Replica 1 ─┐
App ◄── reads (fresh) ─── Primary                  └──► Replica 2 ─┼─ reads (may lag)
App ◄────────────────────────────────────────────────────────────────┘
```

**Why replicas apply the change log rather than re-running queries.** The primary records exactly which bytes or rows changed (the WAL). Replaying that is deterministic and cheap. Re-running SQL statements could produce different results (`now()`, `random()`, a different row order), which is why MySQL moved from statement-based to row-based replication by default.

### Synchronous vs asynchronous
| | Synchronous | Asynchronous | Semi-synchronous |
|---|---|---|---|
| Commit waits for | Replica(s) to confirm | Leader only | At least one replica |
| Data loss on leader failure | None | Last few transactions | None if that replica survives |
| Write latency | Higher | Lowest | Medium |
| Availability | A slow replica blocks writes | Best | Balanced |

### Replication lag problems
Reading from async replicas can break **read-your-writes** and **monotonic reads** (see the fundamentals module). Fixes: read your own writes from the primary, sticky replica routing, or wait for the replica's position to pass the write's LSN.

**What causes lag to grow.** A replica replays changes with limited parallelism, so a burst of writes (a big backfill, a bulk delete) creates a backlog. A long query on the replica can conflict with changes it must apply (Postgres pauses replay up to `max_standby_streaming_delay`, then cancels the query). An undersized replica (smaller than the primary) can't keep up. Monitor lag in seconds and bytes, and alert on it.

### Failover
Detect the failed primary, promote the most up-to-date replica, repoint clients (DNS or proxy), and **fence** the old primary so it can't accept writes if it comes back (split brain). Managed services do this in about 30–120 seconds (RDS Multi-AZ) or faster (Aurora, typically under 30 seconds; RDS Proxy shortens client recovery).

**What the application sees during failover.** Existing connections break; in-flight transactions fail; DNS points to the new primary only after its TTL expires, and clients that cache DNS keep trying the dead address. So applications need: connection-pool validation (test connections before use or on error), retry logic for transient connection errors on idempotent operations, short DNS caching, and ideally a proxy (RDS Proxy) that holds client connections open and reconnects to the new primary behind them.

### Aurora's twist
Aurora separates compute from storage. Storage is a distributed volume with **six copies across three AZs**; writes need 4 of 6, reads 3 of 6. The primary ships only **redo log records** to storage, not pages. Replicas read the same shared storage, so replica lag is typically milliseconds and adding a replica copies no data. Failover promotes a replica quickly. Aurora Serverless v2 scales capacity in fine steps.

```
Classic RDS:  Primary (own disk) ──WAL──► Replica (own disk, full copy)       lag: ms to seconds
Aurora:       Writer ──redo log──► [ shared storage: 6 copies across 3 AZs ] ◄── Readers (no copy)
              quorum write 4/6, read 3/6 → survives losing an AZ plus one more copy
```

<details class="q"><summary>Interview: synchronous or asynchronous replication — which would you use?</summary>

It's a trade between data loss and latency. For critical data where losing even the last second of committed transactions is unacceptable (payments, orders), I want at least one synchronous standby in another AZ, accepting a few milliseconds more commit latency; that's what RDS Multi-AZ gives you. For read replicas used to scale reads, asynchronous, because they shouldn't slow writes down, and I handle the lag in the app. Across regions, almost always asynchronous, because synchronous would add 50–100 ms to every commit; so I accept an RPO of seconds for regional disasters.

**Follow-up: what if the synchronous standby is slow or down?** Writes stall, because commits wait for it. That's why setups use "any 1 of 2 standbys" (quorum commit) or managed services that drop to async or replace the standby automatically.

</details>

## Partitioning (within one database)

### Understand
Split one huge table into smaller physical pieces (partitions) that look like one table. Queries that filter on the partition key only touch relevant partitions (**partition pruning**), maintenance gets cheaper, and old data can be dropped instantly.

**Why it helps.** A 500 GB `events` table has huge indexes that don't fit in memory, takes hours to vacuum, and deleting old rows with `DELETE … WHERE created_at < …` generates enormous WAL, bloat and lock pressure. Split it by month: each month's partition and its indexes are small; queries for "last 7 days" touch one or two partitions; vacuum works on small pieces; and dropping a year-old month is `DROP TABLE events_2025_11`, instant and clean.

### How it works (Postgres declarative partitioning)
- **Range:** by date (`created_at` per month). The classic for time-series and logs; drop a month with `DROP TABLE` (instant) instead of a huge `DELETE`.
- **List:** by region or tenant category.
- **Hash:** spread evenly by a key when there's no natural range.
- Indexes are created per partition. Unique constraints must include the partition key.

```sql
CREATE TABLE events (
  id          bigint,
  tenant_id   int,
  created_at  timestamptz NOT NULL,
  payload     jsonb,
  PRIMARY KEY (id, created_at)                -- must include the partition key
) PARTITION BY RANGE (created_at);

CREATE TABLE events_2026_12 PARTITION OF events
  FOR VALUES FROM ('2026-12-01') TO ('2027-01-01');

-- this query only touches events_2026_12 (partition pruning):
SELECT * FROM events WHERE created_at >= '2026-12-01' AND tenant_id = 7;
```

Create future partitions ahead of time (a scheduled job or `pg_partman`), or inserts for a month with no partition fail.

### Pitfalls
- Queries that don't filter on the partition key scan **every** partition.
- Too many partitions (thousands) slow planning.
- The partition key must match your dominant query pattern.

> **From your work** — Your Scope 3 carbon-summary table (about 82M rows) was partitioned, and the composite index you added to it took a query from 47.4 s to 8.6 s on preprod. In an interview, explain why: the query filtered on the partition key, so pruning cut the partitions, and the composite index served the remaining filter and sort.

**Partitioning vs sharding, in one line.** Partitioning splits a table into pieces on **one** database server; sharding splits data across **many** servers. Partitioning helps manageability and query pruning but doesn't add CPU, memory or write capacity; sharding does.

## Sharding (across databases)

### Understand
Split data across several independent database servers, each holding a subset (a **shard**). It's the way to scale **writes** and **data size** past one machine.

```
              ┌─ router / directory: tenant 7 → shard B ─┐
App ─► query ─┤                                          │
              ├──► Shard A (tenants 1–1000)             │
              ├──► Shard B (tenants 1001–2000) ◄─────────┘
              └──► Shard C (tenant 42: one huge tenant, alone)
```

### Choosing a shard key (the whole game)
A good shard key:
- has **high cardinality** and spreads load evenly (no hot shard),
- matches the dominant access pattern, so most queries hit **one** shard,
- keeps data that's transacted together on the same shard (for example all of one tenant's data).

Typical keys: `tenant_id` for B2B SaaS, `user_id` for consumer apps. Bad keys: `country` (skewed), `created_at` (all writes go to the newest shard).

**Why `created_at` is a bad shard key, concretely.** With range sharding by date, every new write lands on the shard holding "now". One shard is at 100% while the others, holding old data, sit idle. You've scaled storage but not writes, which was the whole point.

### Strategies
| Strategy | How | Pros | Cons |
|---|---|---|---|
| Range | Key ranges per shard | Range queries; simple | Hotspots on recent or popular ranges |
| Hash | `hash(key) % N` | Even spread | Resharding moves almost everything; no range queries |
| Consistent hashing | Hash ring with virtual nodes | Adding a shard moves only ~1/N of keys | More complex routing |
| Directory / lookup | A service maps key → shard | Flexible; move tenants individually; isolate big tenants | The lookup is a dependency (cache it) |

### What sharding costs you
- **Cross-shard queries** (scatter-gather) are slow; **cross-shard joins** and **transactions** are hard (sagas or 2PC).
- **Global unique IDs:** no single sequence. Use UUIDv7, Snowflake-style IDs (timestamp + machine + sequence), or ID ranges per shard.
- **Resharding:** moving data while live (double writes, backfill, cutover).
- **Operations:** N databases to back up, migrate, monitor.
- **Uneven tenants:** one giant tenant may need its own shard.

**Why IDs need thought.** With one database, `BIGSERIAL` gives unique, increasing IDs. With ten shards, each has its own sequence and they collide. Options: random UUIDv4 (unique, but random order fragments B-tree indexes), **UUIDv7** (time-ordered UUIDs: unique and index-friendly), or **Snowflake IDs**: a 64-bit number made of a timestamp (41 bits), a machine/shard ID (10 bits) and a per-millisecond sequence (12 bits), so they're unique, roughly time-sorted, and generated without coordination.

### Alternatives before or instead of DIY sharding
- **Citus** (distributed Postgres), **Vitess** (MySQL sharding, YouTube's), **Aurora Limitless Database**.
- **Distributed SQL:** CockroachDB, YugabyteDB, Spanner, TiDB: sharding, replication and distributed transactions built in, at a latency cost.
- **DynamoDB / Cassandra** if the access patterns fit.

### Say it
> **2 minutes** — Before sharding I'd exhaust query tuning, pooling, caching, vertical scaling, read replicas and partitioning, because sharding changes every query. When writes or data size genuinely outgrow one primary, the key decision is the shard key. For a B2B SaaS I'd shard by tenant ID: it has high cardinality, nearly every query is scoped to a tenant so it hits one shard, and a tenant's transactions stay local. I'd use a directory mapping tenants to shards rather than plain hashing, so I can move a big tenant onto its own shard and rebalance without rehashing everything. The costs I'd plan for are cross-shard reporting, which I'd move to a warehouse fed by CDC; globally unique IDs, which I'd generate with something like UUIDv7 or Snowflake IDs; and the resharding process itself, double-writing and backfilling with a verified cutover. And I'd seriously consider Citus or Aurora Limitless instead of building the routing myself.

## Connection pooling

### Understand
Opening a database connection is expensive (TLS, auth, and in Postgres **a whole OS process** of several MB per connection). Databases support a limited number of connections, and performance collapses well before the limit due to contention. Pools reuse a small number of connections.

**Why more connections can make things slower.** A database server with 8 CPU cores can only *execute* about 8 queries at any instant (more if they're waiting on disk). With 500 active connections, the other 492 queries are waiting, while the server spends effort switching between them, managing locks and memory. Throughput goes *down* and latency goes up. A pool of ~20 connections feeding the database at the rate it can actually work is faster than 500 all pushing at once. That's counter-intuitive, and interviewers love it.

### Layers
- **Application pool:** HikariCP (Java), SQLAlchemy pool, `pgxpool`. Each app instance holds N connections.
- **External pooler:** **PgBouncer** or **RDS Proxy** between many app instances and the database, multiplexing thousands of client connections onto a few hundred server connections.

```
40 pods × Hikari pool 20 = 800 client connections
            │
            ▼
   PgBouncer / RDS Proxy  (transaction mode)
            │  ~100 server connections, reused per transaction
            ▼
        PostgreSQL
```

### PgBouncer modes
- **Session:** a client keeps one server connection for its session. Safe, little gain.
- **Transaction:** a server connection is assigned per transaction. Big gain; but session features break: session-level advisory locks, `SET` without `LOCAL`, `LISTEN/NOTIFY`, and (in older versions) prepared statements.
- **Statement:** per statement; no multi-statement transactions.

### Sizing
A small pool usually beats a big one: active connections beyond roughly `2 × CPU cores` (plus disks) of the DB server mostly queue and contend. The total that matters is **pods × pool size**, which grows with autoscaling:

```
40 pods × 20 connections = 800 connections  → over a typical RDS max_connections (memory-based)
```
So cap pool sizes, put a pooler in front, and include max pods in the calculation.

**What to watch in the app pool.** HikariCP exposes active, idle and **pending** (threads waiting for a connection) counts, plus connection acquire time. Rising pending with the database not busy means the pool is too small or connections are held too long (a slow external call made inside a transaction is a classic cause). Rising pending *and* a busy database means the database is the bottleneck, and a bigger pool will make it worse.

> **From your work** — You reduced HikariCP from 50 to 20 connections per pod to stay inside RDS connection limits, because autoscaling multiplied pods. This is a great answer to "what broke when you scaled out?". Add the next step you'd take: RDS Proxy or PgBouncer in transaction mode, while keeping advisory-lock users on direct connections.

<details class="q"><summary>Interview: how do you size a connection pool?</summary>

From the database backwards, not from request concurrency forwards. Work out how many queries the database can usefully run at once (roughly a small multiple of its CPU cores), subtract headroom for admin, migrations and other services, and divide by the maximum number of app instances. That gives the per-instance pool size, often 10–20. Then validate with metrics: if threads wait for connections while the database is idle, raise it or find connections held too long; if the database is saturated, lower it. With autoscaling, the maximum replica count must be part of the calculation, or put a pooler in front so the instance count stops mattering.

**Follow-up: why not just raise `max_connections` on Postgres?** Each connection is a process with its own memory, and more concurrent queries contend for CPU and locks. Above a certain point, throughput falls. A pooler is the right fix.

</details>

## Scenarios

<details class="q"><summary>Your Postgres primary is at 90% CPU. Reads are 85% of traffic. What do you do?</summary>

First, find what's expensive: `pg_stat_statements` sorted by total time. Usually a few queries dominate, so fix them (indexes, rewrites, removing N+1s). Then: cache hot reads in Redis; move read-only traffic (reports, dashboards, search pages) to read replicas, handling read-your-writes for user-facing paths; use a pooler so connection overhead isn't burning CPU. If it's still high, scale the instance vertically while planning partitioning or archiving for the largest tables. Only consider sharding if write volume is the problem, which it isn't here.

</details>

<details class="q"><summary>"too many connections" errors appear after autoscaling kicks in. Explain and fix.</summary>

Each new pod opens its full pool, so connections = pods × pool size, which crossed `max_connections`. Short term: lower the per-pod pool size and cap max replicas. Proper fix: a connection pooler (RDS Proxy or PgBouncer in transaction mode) so app instances can scale without multiplying server connections; size the pool from what the DB can actually execute concurrently, not from request concurrency. Also check for connection leaks (connections not returned) and long idle-in-transaction sessions.

</details>

<details class="q"><summary>You're asked to shard a single-tenant-per-row SaaS database of 5 TB. Plan the migration.</summary>

Pick `tenant_id` as the shard key; build a directory service (tenant → shard) cached everywhere. Add a routing layer in the data-access code. New shards start empty. Migrate tenants one at a time: copy historical data with a backfill, stream ongoing changes with logical replication or CDC, verify row counts and checksums, briefly block writes for that tenant (or use a dual-write window), flip the directory entry, then monitor. Keep the old copy for rollback for a period. Move cross-tenant reporting to a warehouse first, because it won't work across shards. Start with small, low-risk tenants.

</details>

<details class="q"><summary>Interview: a table has grown to 2 billion rows and queries on recent data are slowing down. What do you do?</summary>

Recent-data queries on a huge table usually point to time-based partitioning. Partition by `created_at` (monthly or weekly, depending on volume), so queries for recent data prune to a few small partitions with small, cached indexes. Migrate by creating the partitioned table, copying data in batches (or attaching existing data as a partition), and switching over with a rename during a short window. Then set a retention policy: detach and archive old partitions to S3 (or a cheaper store) instead of deleting rows. Check the dominant queries all filter on the partition key; anything that doesn't will now scan every partition and needs a rethink. Make sure future partitions are created automatically.

</details>

## Traps
- Jumping to sharding first.
- Shard keys that create hot shards (time-based, low cardinality).
- Ignoring replica lag in user-facing reads.
- Pool sizes that look fine per pod but break the database at max replicas.
- PgBouncer transaction mode with session-level features (advisory locks, `SET`).
- Making slow external calls while holding a database transaction (and its connection) open.
