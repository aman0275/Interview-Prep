# Data access in Java: JPA/Hibernate internals, N+1, batching, pools and transactions
<!-- day: 5 | short: Data access -->

Most Java performance problems in real services are data access problems, and this is where you have the strongest numbers: 220 SQL statements down to 13, N+1 removal from 2,147 ms to 156 ms, JDBC batching from 285.9 s to 1.6 s, and a set-based upsert from 143.9 s to 0.16 s. This module gives you the internals behind those wins so you can explain *why* they worked, which is what a senior interviewer is testing. The core track's [databases](#10-databases) and [database scaling](#11-database-scaling) modules cover indexes and sharding.

## JPA and Hibernate: the persistence context

- An **`EntityManager`** (Hibernate `Session`) owns a **persistence context**: a first-level cache of managed entities, keyed by ID, scoped to the transaction (in Spring).
- Load the same ID twice in one transaction → one SQL query, same Java object.
- **Dirty checking:** at flush, Hibernate compares each managed entity with its loaded snapshot and issues `UPDATE`s for changes. No `save()` call is needed for managed entities.
- **Flush** happens before commit, before a query whose results could be affected (`FlushMode.AUTO`), or on `flush()`.

### Entity states

| State | Meaning | Transitions |
|---|---|---|
| Transient | `new Order()`, not tracked | `persist()` → managed |
| Managed | Tracked by the persistence context; changes auto-saved | `detach()`/end of context → detached; `remove()` → removed |
| Detached | Was managed, context closed | `merge()` copies state into a managed instance |
| Removed | Scheduled for delete at flush | |

**Spring Data `save()`** calls `persist` for new entities and `merge` for others. `merge` on an entity with an assigned ID may first `SELECT` it to decide, a hidden extra query (implement `Persistable.isNew()` to avoid it).

### The cost of a big persistence context
Loading 100,000 entities in one transaction keeps all of them (plus snapshots for dirty checking) in memory, and every flush checks them all. For batch processing: process in chunks, `flush()` and `clear()` every N rows, use read-only queries or `StatelessSession`, or skip JPA and use JDBC.

## Fetching: lazy, eager and N+1

- `@ManyToOne` and `@OneToOne` are **EAGER** by default in JPA; `@OneToMany`/`@ManyToMany` are **LAZY**. **Make everything LAZY** and fetch what each use case needs explicitly. Eager associations load data you don't need, and can trigger N+1 on every query.
- Lazy associations are **proxies**: touching them runs a query. Outside a transaction (session closed) you get `LazyInitializationException`.

### The N+1 problem
```java
List<Supplier> suppliers = supplierRepo.findByCompany(companyId);   // 1 query
for (Supplier s : suppliers) {
    s.getCertificates().size();                                       // +1 query per supplier
}
```
1 query for the list + N queries for each association. Invisible in code, obvious in SQL logs.

**Fixes:**

| Fix | How | Trade-off |
|---|---|---|
| `JOIN FETCH` | `select s from Supplier s left join fetch s.certificates where …` | One query; duplicates parent rows (use `distinct`); can't paginate safely with collection fetches |
| `@EntityGraph` | Declare which associations to fetch per repository method | Same SQL, cleaner |
| Batch fetching | `@BatchSize(size = 100)` or `hibernate.default_batch_fetch_size` | Loads lazies in `IN (...)` chunks: 1 + N/100 queries |
| Two queries + `IN` | Load parents, then `WHERE parent_id IN (:ids)` and stitch in memory | Explicit, pagination-friendly |
| DTO projection | `select new …Dto(...)` or interface projections | Fetch only needed columns; no dirty checking |

**Detect it:** enable statistics (`hibernate.generate_statistics`), log SQL in tests, assert query counts in integration tests (e.g. with datasource-proxy), and watch for request-scoped query counts in APM.

> **From your work** — Two of your wins live here. The supplier portfolio removed N+1 queries by loading in one batched `IN` query: **2,147 ms → 156 ms**. The same pattern in your Python matching service: its location resolver went from **5,553 queries to 11**. Also mention the correlated subquery replaced by a `LEFT JOIN` (**270 → 47 ms**), where you verified identical results across 105,715 rows before shipping: that verification step is what makes it a senior story.

### Open Session in View (OSIV)
Spring Boot enables `spring.jpa.open-in-view=true` by default (with a warning): the session stays open during view rendering and JSON serialisation, so lazy loads "just work" in controllers. Cost: database queries happen outside your service transaction, N+1 hides in serialisation, and connections are held longer. **Turn it off** and fetch explicitly in services.

## Writing efficiently: batching

### Why one-by-one inserts are slow
Each `INSERT` is a network round trip plus statement overhead. 10,000 rows × 1 ms = 10 s of pure latency.

### Hibernate batching
```yaml
spring.jpa.properties.hibernate:
  jdbc.batch_size: 50
  order_inserts: true         # group inserts by entity so batches aren't broken up
  order_updates: true
```
- **IDENTITY ids disable insert batching.** With `GenerationType.IDENTITY`, Hibernate must execute each insert immediately to learn the generated ID. Use **`SEQUENCE` with a pooled optimiser** (`allocationSize = 50`): Hibernate fetches a block of 50 IDs with one sequence call and assigns them in memory.
- For Postgres, add `reWriteBatchedInserts=true` to the JDBC URL so the driver rewrites batches into multi-row inserts.

> **From your work** — Your initiative save went from about **220 SQL statements to 13** using pooled sequences and Hibernate batching. Explain the mechanism: IDENTITY forced one round trip per row; a pooled sequence lets Hibernate assign IDs in memory, then `jdbc.batch_size` sends rows in batches.

### JDBC batching and set-based SQL
When you're inserting thousands of rows, JPA's per-entity machinery (persistence context, dirty checking, events) is overhead. Drop down:

```java
jdbcTemplate.batchUpdate(
    "INSERT INTO fem_answer (company_id, question_id, value) VALUES (?, ?, ?)",
    rows, 500,
    (ps, r) -> { ps.setLong(1, r.companyId()); ps.setLong(2, r.questionId()); ps.setString(3, r.value()); });
```

And when the work is "for each row, look something up and write", it's often one **set-based** statement:
```sql
INSERT INTO supplier_mapping (company_id, supplier_id, category)
SELECT :companyId, s.id, m.category
FROM staging_rows m JOIN supplier s ON s.normalised_name = m.normalised_name
ON CONFLICT (company_id, supplier_id) DO UPDATE SET category = EXCLUDED.category;
```

> **From your work** — Your two biggest numbers: Higg FEM ingest **285.9 s → 1.6 s** with JDBC batches of 500, and a Scope 3 supplier-mapping upsert **143.9 s → 0.16 s** by replacing per-row writes with set-based SQL. The principle to state: move the loop into the database. One statement over a set lets the database use joins and indexes once, instead of thousands of round trips.

## Connection pools: HikariCP

- Opening a database connection costs a TCP + TLS handshake + authentication (tens of ms). Pools keep connections open and lend them out.
- Key settings: `maximumPoolSize`, `minimumIdle` (Hikari recommends fixed-size: equal to max), `connectionTimeout` (how long a request waits for a connection; fail fast, e.g. 2–5 s), `maxLifetime` (shorter than any database or proxy idle timeout), `leakDetectionThreshold` (log connections held too long).
- **Bigger isn't better.** A database has a finite number of cores and disks; past a point more concurrent queries means more contention, context switching and lock waits. A starting formula from the PostgreSQL world: connections ≈ cores × 2 + effective spindles, **for the whole database**, divided across every pod.
- **Total connections = pods × pool size (+ other services, migrations, admin tools).** Autoscaling to 7 pods × 50 connections = 350 can exceed the database's `max_connections`.
- Symptoms of exhaustion: threads waiting in `HikariPool.getConnection`, `SQLTransientConnectionException: Connection is not available, request timed out`. Causes: pool too small for the concurrency, slow queries, transactions held across remote calls, leaks (connections not closed).
- At large scale, put **PgBouncer** or **RDS Proxy** in front to multiplex many client connections onto fewer server connections.

> **From your work** — You right-sized HikariCP from **50 to 20 per pod** against RDS connection limits. Connect it to autoscaling: KEDA could scale to 7 pods, so per-pod pool size × max pods must fit the database's limit with headroom for migrations and admin. That's the reasoning interviewers want.

## Transactions, isolation and locking

### Isolation levels and anomalies

| Level | Dirty read | Non-repeatable read | Phantom | Postgres notes |
|---|---|---|---|---|
| Read uncommitted | Possible | Possible | Possible | Treated as read committed |
| **Read committed** (Postgres default) | No | Possible | Possible | Each statement sees a fresh snapshot |
| Repeatable read | No | No | Possible in standard; prevented in Postgres | Snapshot per transaction; may fail with serialization errors on conflicting writes |
| Serializable | No | No | No | SSI: retry on serialization failure |

**Lost updates** under read committed: two transactions read balance 100, both write 100 − 30. Fixes below.

### Optimistic vs pessimistic locking

| | Optimistic (`@Version`) | Pessimistic (`SELECT … FOR UPDATE`) |
|---|---|---|
| How | Version column checked in `UPDATE … WHERE id = ? AND version = ?`; zero rows → `OptimisticLockException` | Row lock held until commit |
| Best for | Low contention, user-facing edits, long think time | High contention on hot rows, short transactions |
| Failure mode | Retries under contention | Blocking, deadlocks if lock order differs |

```java
@Entity class Account {
    @Id Long id;
    @Version long version;     // Hibernate increments and checks automatically
    long balanceMinor;
}

// Pessimistic in Spring Data
@Lock(LockModeType.PESSIMISTIC_WRITE)
@Query("select a from Account a where a.id = :id")
Optional<Account> lockById(Long id);
```
- Often best of all: an **atomic conditional update** (`UPDATE … SET balance = balance - :amt WHERE id = :id AND balance >= :amt`) with no read at all.
- **Advisory locks** (`pg_advisory_xact_lock(key)`) serialise application-level operations across pods without locking rows.

## Schema migrations
- Use **Flyway** or Liquibase: versioned scripts, applied once, recorded in a history table, run at startup or as a separate job.
- **Zero-downtime rules** (expand → migrate → contract): add nullable columns or columns with defaults; backfill in batches; deploy code that writes both; switch reads; drop the old column in a later release.
- Avoid long locks: `CREATE INDEX CONCURRENTLY` (Postgres; can't run inside a transaction), add constraints `NOT VALID` then `VALIDATE CONSTRAINT` separately, and set `lock_timeout` so a migration fails fast instead of queueing behind a long query and blocking all traffic.

> **From your work** — Your backend ran with `ddl-auto=none` and hand-run idempotent SQL scripts (about 25 scripts and 174 `CREATE INDEX` statements), then introduced Flyway for prod with `lock_timeout='30s'` and constraints added `NOT VALID` then validated separately. On partitioned tables you built indexes per partition `CONCURRENTLY` and then attached them, because `CREATE INDEX CONCURRENTLY` isn't supported on the partitioned parent. That's real migration experience, a strong senior signal.

## Spring Data JPA tips
- Derived queries are fine for simple lookups; use `@Query` (JPQL or native) for anything non-trivial.
- **Pagination:** `Pageable` runs a count query too; for large tables use **keyset pagination** (`WHERE id > :lastId ORDER BY id LIMIT 50`) instead of `OFFSET`, which scans and discards rows.
- **Projections** for read endpoints; entities for writes.
- `@Modifying` bulk updates bypass the persistence context: clear it afterwards (`clearAutomatically = true`).
- Streaming large results: `Stream<T>` with a read-only transaction and fetch size, or `JdbcTemplate` with a `RowCallbackHandler`.

## Say it

> **30 seconds** — Hibernate tracks managed entities in a persistence context and writes changes at flush through dirty checking. I make associations lazy and fetch per use case with join fetch, entity graphs or batched IN queries to avoid N+1. For writes, IDENTITY IDs kill batching, so I use pooled sequences with jdbc.batch_size, and for bulk work I drop to JDBC batches or set-based SQL. Pools are sized against the database's total connection budget across pods, transactions stay short, and I choose optimistic locking, row locks or conditional updates based on contention.

> **2 minutes** — Most of my performance wins were data access. Saving an initiative issued about 220 statements because IDENTITY IDs forced one insert at a time; switching to a pooled sequence with Hibernate batching got it to 13. The supplier portfolio had classic N+1, fixed with one batched IN query, from 2,147 to 156 ms. For bulk ingestion I bypassed JPA: JDBC batches of 500 took a Higg FEM ingest from 285.9 seconds to 1.6, and replacing a per-row upsert with one set-based INSERT … ON CONFLICT took 143.9 seconds to 0.16. Behind those: the persistence context is a cache with a cost, so batch jobs flush and clear in chunks; OSIV is off so queries stay in services. HikariCP went from 50 to 20 per pod because pool size times max pods has to fit RDS limits. For concurrency I default to atomic conditional updates, use @Version where users edit the same record, and advisory locks for cross-pod critical sections. Migrations run through Flyway with lock timeouts and NOT VALID constraints so they never block production traffic.

## Scenarios

<details class="q"><summary>An endpoint that lists 50 orders with their items takes 2 seconds and runs 51 queries. Walk through the fix and how you'd prevent regressions.</summary>

It's N+1: one query for orders, one per order for items (lazy loading, likely during JSON serialisation with OSIV on). Fix: fetch items with the orders (`join fetch` or `@EntityGraph`), or load items in one `WHERE order_id IN (...)` query; better still, return a DTO projection with only the needed columns. Turn OSIV off so lazy loading in the web layer fails loudly. Prevent regressions with an integration test that asserts the query count (datasource-proxy or Hibernate statistics), and SQL logging in development.
</details>

<details class="q"><summary>You set `hibernate.jdbc.batch_size=50`, but inserts still go one by one. Why?</summary>

Most likely the entity uses `GenerationType.IDENTITY`, which disables insert batching because Hibernate needs each generated ID immediately. Switch to a sequence with a pooled optimiser. Other causes: inserts of different entity types interleaved (set `order_inserts=true`), a flush after every save, or (on Postgres) missing `reWriteBatchedInserts=true` so the driver still sends statements individually, just pipelined.
</details>

<details class="q"><summary>After autoscaling to more pods, the database starts refusing connections. What happened and what do you change?</summary>

Each pod has its own pool; total connections = pods × pool size, which passed the database's `max_connections`. Fix: reduce per-pod pool size (most services need far fewer connections than threads), cap the autoscaler's max replicas against the connection budget, add PgBouncer or RDS Proxy to multiplex, and make sure transactions don't hold connections across remote calls. Alert on pool wait time and active connections.
</details>

<details class="q"><summary>Two admins edit the same emission factor at the same time; one silently overwrites the other. How do you prevent this?</summary>

Optimistic locking: add a `@Version` column; the form carries the version it loaded; the update includes `WHERE version = ?`; the second save fails with an optimistic lock exception, and the UI shows "this record changed, reload". For governance-heavy data, a maker-checker workflow (edits create pending changes approved separately, with history) also prevents silent overwrites and gives an audit trail.
</details>

## Traps

- EAGER associations.
- OSIV left on.
- IDENTITY IDs with batching expectations.
- Saving 100K entities in one persistence context.
- Huge pools "for performance".
- Remote calls inside transactions.
- `OFFSET` pagination on large tables.
- Migrations without lock timeouts.
- Bulk `@Modifying` updates followed by stale entity reads.
