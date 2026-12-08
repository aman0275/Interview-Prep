# Database scaling: replication, partitioning, sharding and pooling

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

## Replication

### Understand
Keep copies of the data on several machines to survive failures (**availability**) and to spread reads (**scale**).

### How it works
- **Leader-follower (primary-replica):** all writes go to the leader, which ships its change log (Postgres WAL, MySQL binlog) to followers. Most common.
- **Multi-leader:** several nodes accept writes and exchange changes. Needed for multi-region writes; conflicts must be resolved (last-write-wins, CRDTs, app logic).
- **Leaderless (Dynamo-style):** clients write to several replicas with quorums (Cassandra, DynamoDB internally).

### Synchronous vs asynchronous
| | Synchronous | Asynchronous | Semi-synchronous |
|---|---|---|---|
| Commit waits for | Replica(s) to confirm | Leader only | At least one replica |
| Data loss on leader failure | None | Last few transactions | None if that replica survives |
| Write latency | Higher | Lowest | Medium |
| Availability | A slow replica blocks writes | Best | Balanced |

### Replication lag problems
Reading from async replicas can break **read-your-writes** and **monotonic reads** (see the fundamentals module). Fixes: read your own writes from the primary, sticky replica routing, or wait for the replica's position to pass the write's LSN.

### Failover
Detect the failed primary, promote the most up-to-date replica, repoint clients (DNS or proxy), and **fence** the old primary so it can't accept writes if it comes back (split brain). Managed services do this in about 30–120 seconds (RDS Multi-AZ) or faster (Aurora, typically under 30 seconds; RDS Proxy shortens client recovery).

### Aurora's twist
Aurora separates compute from storage. Storage is a distributed volume with **six copies across three AZs**; writes need 4 of 6, reads 3 of 6. The primary ships only **redo log records** to storage, not pages. Replicas read the same shared storage, so replica lag is typically milliseconds and adding a replica copies no data. Failover promotes a replica quickly. Aurora Serverless v2 scales capacity in fine steps.

## Partitioning (within one database)

### Understand
Split one huge table into smaller physical pieces (partitions) that look like one table. Queries that filter on the partition key only touch relevant partitions (**partition pruning**), maintenance gets cheaper, and old data can be dropped instantly.

### How it works (Postgres declarative partitioning)
- **Range:** by date (`created_at` per month). The classic for time-series and logs; drop a month with `DROP TABLE` (instant) instead of a huge `DELETE`.
- **List:** by region or tenant category.
- **Hash:** spread evenly by a key when there's no natural range.
- Indexes are created per partition. Unique constraints must include the partition key.

### Pitfalls
- Queries that don't filter on the partition key scan **every** partition.
- Too many partitions (thousands) slow planning.
- The partition key must match your dominant query pattern.

> **From your work** — Your Scope 3 carbon-summary table (about 82M rows) was partitioned, and the composite index you added to it took a query from 47.4 s to 8.6 s on preprod. In an interview, explain why: the query filtered on the partition key, so pruning cut the partitions, and the composite index served the remaining filter and sort.

## Sharding (across databases)

### Understand
Split data across several independent database servers, each holding a subset (a **shard**). It's the way to scale **writes** and **data size** past one machine.

### Choosing a shard key (the whole game)
A good shard key:
- has **high cardinality** and spreads load evenly (no hot shard),
- matches the dominant access pattern, so most queries hit **one** shard,
- keeps data that's transacted together on the same shard (for example all of one tenant's data).

Typical keys: `tenant_id` for B2B SaaS, `user_id` for consumer apps. Bad keys: `country` (skewed), `created_at` (all writes go to the newest shard).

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

### Alternatives before or instead of DIY sharding
- **Citus** (distributed Postgres), **Vitess** (MySQL sharding, YouTube's), **Aurora Limitless Database**.
- **Distributed SQL:** CockroachDB, YugabyteDB, Spanner, TiDB: sharding, replication and distributed transactions built in, at a latency cost.
- **DynamoDB / Cassandra** if the access patterns fit.

### Say it
> **2 minutes** — Before sharding I'd exhaust query tuning, pooling, caching, vertical scaling, read replicas and partitioning, because sharding changes every query. When writes or data size genuinely outgrow one primary, the key decision is the shard key. For a B2B SaaS I'd shard by tenant ID: it has high cardinality, nearly every query is scoped to a tenant so it hits one shard, and a tenant's transactions stay local. I'd use a directory mapping tenants to shards rather than plain hashing, so I can move a big tenant onto its own shard and rebalance without rehashing everything. The costs I'd plan for are cross-shard reporting, which I'd move to a warehouse fed by CDC; globally unique IDs, which I'd generate with something like UUIDv7 or Snowflake IDs; and the resharding process itself, double-writing and backfilling with a verified cutover. And I'd seriously consider Citus or Aurora Limitless instead of building the routing myself.

## Connection pooling

### Understand
Opening a database connection is expensive (TLS, auth, and in Postgres **a whole OS process** of several MB per connection). Databases support a limited number of connections, and performance collapses well before the limit due to contention. Pools reuse a small number of connections.

### Layers
- **Application pool:** HikariCP (Java), SQLAlchemy pool, `pgxpool`. Each app instance holds N connections.
- **External pooler:** **PgBouncer** or **RDS Proxy** between many app instances and the database, multiplexing thousands of client connections onto a few hundred server connections.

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

> **From your work** — You reduced HikariCP from 50 to 20 connections per pod to stay inside RDS connection limits, because autoscaling multiplied pods. This is a great answer to "what broke when you scaled out?". Add the next step you'd take: RDS Proxy or PgBouncer in transaction mode, while keeping advisory-lock users on direct connections.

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

## Traps
- Jumping to sharding first.
- Shard keys that create hot shards (time-based, low cardinality).
- Ignoring replica lag in user-facing reads.
- Pool sizes that look fine per pod but break the database at max replicas.
- PgBouncer transaction mode with session-level features (advisory locks, `SET`).
