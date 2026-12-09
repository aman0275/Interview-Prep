# Spring Data in practice: repositories, queries, projections, multiple data sources and Redis
<!-- day: 3 | short: Spring Data -->

The Java track's [data access](#java-07-data-access) module covers Hibernate internals: the persistence context, N+1, batching, pools and locking. This module is about the **Spring Data** layer on top and the decisions around it: when derived queries stop being a good idea, projections, dynamic filters, pagination at scale, auditing, choosing between JPA, `JdbcTemplate`/`JdbcClient` and Spring Data JDBC, read replicas and multiple data sources, Redis, and migrations in Boot.

## Repositories: what Spring Data generates

```java
public interface ActivityRepository extends JpaRepository<Activity, Long>, JpaSpecificationExecutor<Activity> {

    List<Activity> findByCompanyIdAndPeriodAndStatus(long companyId, YearMonth period, Status status);   // derived

    @Query("select a from Activity a join fetch a.plant where a.upload.id = :uploadId")                  // JPQL
    List<Activity> findWithPlantByUpload(long uploadId);

    @Query(value = """
        SELECT category, SUM(emissions_kg) AS total
        FROM activity WHERE company_id = :companyId AND period BETWEEN :from AND :to
        GROUP BY category ORDER BY total DESC
        """, nativeQuery = true)                                                                          // native
    List<CategoryTotal> totalsByCategory(long companyId, LocalDate from, LocalDate to);

    @Modifying(clearAutomatically = true)
    @Query("update Activity a set a.status = :status where a.upload.id = :uploadId")
    int markUpload(long uploadId, Status status);
}

public interface CategoryTotal { String getCategory(); BigDecimal getTotal(); }   // interface projection
```
- **Derived queries** are great for simple lookups; past two or three conditions they become unreadable method names. Switch to `@Query`.
- **Native queries** for Postgres features (window functions, CTEs, `ON CONFLICT`, JSONB operators, partition-friendly predicates). Keep them as text blocks or constants near the repository, and test them against real Postgres.
- `@Modifying` bulk updates skip the persistence context and entity lifecycle callbacks; clear the context and remember `@Version` isn't incremented unless you do it in the query.
- Repositories are **transactional by default** (read-only for reads), but your service's `@Transactional` boundary is what matters.

> **From your work** — Your codebase convention was native SQL as static constants on DAO methods, `@Transactional` on use cases, and entities resolved only through one service (`EntityService.resolveOrCreate`). Those are good conventions to explain: native SQL where Postgres features matter, one place that owns entity creation (so deduplication rules live in one spot), and transaction boundaries at the use case.

## Projections: fetch only what you need

| Kind | Example | Notes |
|---|---|---|
| Interface (closed) | `interface SupplierSummary { Long getId(); String getName(); }` | Spring generates the SELECT of just those columns |
| Class / record DTO | `select new com.x.SupplierRow(s.id, s.name) from Supplier s` | Type-safe, immutable; works in JPQL |
| Dynamic | `<T> List<T> findByCompanyId(long id, Class<T> type)` | Caller picks the projection |
| Open (SpEL `@Value`) | `@Value("#{target.first + ' ' + target.last}")` | Loads full entities; avoid for performance |

Read endpoints should return projections: fewer columns, no dirty-checking snapshots, no lazy-loading traps.

## Dynamic filters: Specifications, Querydsl, Criteria
For search screens with optional filters, don't write 2ⁿ repository methods:

```java
static Specification<Supplier> hasCompany(long id) { return (r, q, cb) -> cb.equal(r.get("companyId"), id); }
static Specification<Supplier> nameLike(String s) {
    return (r, q, cb) -> s.isBlank() ? null : cb.like(cb.lower(r.get("name")), "%" + s.toLowerCase() + "%");
}
supplierRepo.findAll(hasCompany(companyId).and(nameLike(q)).and(inCountry(country)), pageable);
```
- Specifications (JPA Criteria under the hood) compose predicates; `null` means "no filter".
- **Querydsl** or **jOOQ** give type-safe, generated query builders; jOOQ shines for SQL-heavy apps.
- Watch indexes: `lower(name) LIKE '%x%'` can't use a B-tree index; use `pg_trgm` GIN indexes or full-text search for substring search.

## Pagination at scale

| Approach | Spring Data | Cost on large tables |
|---|---|---|
| `Page<T>` (offset + count) | `findAll(Pageable)` | Runs a `COUNT(*)` every request; `OFFSET 100000` scans and discards rows |
| `Slice<T>` | Return type `Slice` | No count; fetches size + 1 to know if there's a next page |
| **Keyset / scrolling** | `Window<T>` with `ScrollPosition.keyset()` (Spring Data 3.1+), or `WHERE (created_at, id) < (:c, :id) ORDER BY created_at DESC, id DESC LIMIT 50` | Constant cost per page using an index |

Use offset pages for small admin lists, keyset for feeds, exports and infinite scroll.

## Auditing and entity callbacks
```java
@EnableJpaAuditing
@Configuration class JpaConfig {
    @Bean AuditorAware<String> auditor(CurrentUser u) { return () -> Optional.ofNullable(u.idOrNull()); }
}

@MappedSuperclass @EntityListeners(AuditingEntityListener.class)
abstract class Audited {
    @CreatedDate Instant createdAt;  @CreatedBy String createdBy;
    @LastModifiedDate Instant updatedAt;  @LastModifiedBy String updatedBy;
    @Version long version;
}
```
- Covers "who changed this row last". For full history (every version), use history tables, Hibernate Envers, or CDC into an audit store.
- **Soft deletes:** `@SQLDelete` + `@SQLRestriction` (Hibernate 6.3+; `@Where` before) hide deleted rows automatically, but every native query must remember the filter, and unique constraints need partial indexes (`WHERE is_deleted = false`).

> **From your work** — Your supplier rankings filter on `is_soft_deleted` and re-trigger ranking when a supplier is deleted, and governance data uses maker-checker history tables with audit logs. Soft-delete consistency across native queries is a real trap you can talk about from experience.

## JPA, JDBC or Spring Data JDBC?

| Tool | Strengths | Use for |
|---|---|---|
| Spring Data JPA (Hibernate) | Rich object mapping, dirty checking, lazy loading, caching | Domain-rich CRUD with aggregates |
| `JdbcTemplate` / `NamedParameterJdbcTemplate` / **`JdbcClient`** (Boot 3.2+) | Full SQL control, batching, no magic, fast | Reporting, bulk ingest, set-based SQL, performance-critical paths |
| Spring Data JDBC | Simple aggregate persistence, no lazy loading or persistence context | Services that want repositories without Hibernate complexity |
| jOOQ | Type-safe SQL DSL from the schema | SQL-heavy applications |
| R2DBC | Non-blocking SQL | WebFlux services |

Mixing is normal: JPA for the domain model, `JdbcTemplate` for bulk and analytics, in the same transaction (both use the same `DataSource` and transaction manager). Remember to flush JPA before running JDBC that reads the same rows.

```java
// Boot 3.2+ JdbcClient
List<PlantTotal> totals = jdbc.sql("""
        SELECT plant_id, SUM(emissions_kg) total FROM activity
        WHERE company_id = :c AND period = :p GROUP BY plant_id""")
    .param("c", companyId).param("p", period)
    .query(PlantTotal.class).list();
```

## Multiple data sources and read replicas

### Two databases
- Define two `DataSource` beans, two `EntityManagerFactory`s and two transaction managers, each scanning its own packages; mark one `@Primary`. Boot's auto-configuration backs off once you define them.
- A transaction spans **one** data source. Writes to both aren't atomic: use an outbox, a saga, or accept eventual consistency. Avoid XA/JTA unless you truly need it.

### Read replica routing
```java
class RoutingDataSource extends AbstractRoutingDataSource {
    @Override protected Object determineCurrentLookupKey() {
        return TransactionSynchronizationManager.isCurrentTransactionReadOnly() ? "replica" : "primary";
    }
}
```
- Route `@Transactional(readOnly = true)` to the replica. Wrap the routing data source in a `LazyConnectionDataSourceProxy` so the connection is fetched after the transaction's read-only flag is known.
- **Replica lag:** read-your-writes breaks (a user saves, then lists, and doesn't see the change). Route a user's reads to the primary for a short window after a write, or keep critical reads on the primary.

## Spring Data Redis
- `RedisTemplate`/`StringRedisTemplate` for direct commands; Spring Cache with `RedisCacheManager` for `@Cacheable`; Redis repositories exist but are rarely the right model.
- Configure serialisation explicitly (JSON, not JDK serialisation), TTLs per cache, key prefixes per service and version (`svc:v2:factor:42`) so deploys with changed classes don't read incompatible data.
- Pub/sub (`RedisMessageListenerContainer`) for cache invalidation and "reload" broadcasts; Redis Streams if you need persistence and consumer groups.
- Lettuce (default client) is thread-safe and multiplexes one connection; set command timeouts.

> **From your work** — You used Redis both as a cache and for pub/sub to tell every instance to reload its startup maps, in front of Caffeine as L1. In an interview, mention the details that make it safe: TTLs as a safety net if a message is missed, and versioned key prefixes across deploys.

## Migrations in Boot
- Add Flyway (or Liquibase); Boot runs pending migrations at startup against the primary data source (`spring.flyway.*`). Turn off Hibernate schema generation (`spring.jpa.hibernate.ddl-auto=none` or `validate`).
- In Kubernetes with many replicas, migrations at startup race; Flyway's lock handles it, but long migrations delay every pod's readiness. Many teams run migrations as a **separate Job** before the rollout.
- Backward-compatible migrations only (expand/contract), `lock_timeout`, `CREATE INDEX CONCURRENTLY` in non-transactional migrations, `NOT VALID` constraints then `VALIDATE`.

> **From your work** — You moved from hand-run idempotent SQL scripts (about 25 scripts and 174 `CREATE INDEX` statements, with `ddl-auto=none`) to Flyway in prod with `lock_timeout='30s'` and `NOT VALID` constraints. Good follow-ups to have ready: how you baselined an existing schema in Flyway (`baselineOnMigrate`), and why you'd run migrations as a pre-deploy job.

## Say it

> **30 seconds** — I use Spring Data repositories for simple lookups, @Query with JPQL or native SQL once queries get real, and projections for reads. Dynamic filters use Specifications, large lists use keyset pagination, and auditing fields come from Spring Data auditing with history tables where full history matters. Bulk and analytical work goes through JdbcTemplate or JdbcClient in the same transaction. Read-only transactions can route to replicas with an AbstractRoutingDataSource, minding replica lag, and migrations run through Flyway with lock-safe, backward-compatible changes.

> **2 minutes** — Spring Data's value is removing boilerplate, not hiding SQL. I keep derived queries short and switch to @Query or native SQL for anything that needs Postgres features like CTEs, window functions or ON CONFLICT; our convention was native SQL as constants near the DAO, tested against real Postgres. Reads return interface or record projections so we don't pay for entities and dirty checking, and search screens compose Specifications rather than multiplying repository methods. For big lists I avoid offset paging because COUNT and OFFSET get slow, and use keyset scrolling. JPA is for the domain model; bulk ingest and reporting go through JdbcTemplate batches or set-based SQL, which is where I got the biggest wins. With replicas, I route readOnly transactions through a routing data source behind a lazy connection proxy and keep read-your-writes paths on the primary. Redis sits behind Spring Cache with JSON serialisation, versioned keys and TTLs, plus pub/sub for invalidation. And schema changes go through Flyway, ideally as a pre-deploy job, with lock timeouts and NOT VALID constraints so they never block traffic.

## Scenarios

<details class="q"><summary>An admin list endpoint with `Page<T>` gets slower as the table grows, even for page 1. Why?</summary>

Every `Page` request runs a `SELECT COUNT(*)` with the same filters, which scans a large share of the table; deep pages also use `OFFSET`, which reads and discards rows. Options: return `Slice` (no count), cache or estimate counts, add an index that covers the filter, or move to keyset scrolling for large or unbounded lists.
</details>

<details class="q"><summary>After adding read replicas, users report "my change disappeared" right after saving. Explain and fix.</summary>

The save hit the primary; the following read (a readOnly transaction) was routed to a replica that hadn't caught up (replication lag). Fix: route reads that must reflect the user's own writes to the primary (for a short time after a write, or for specific endpoints), monitor replica lag and stop routing to replicas that fall behind, and keep the UI optimistic with the saved response.
</details>

<details class="q"><summary>You need to write to Postgres and to a second database in one operation. How do you keep them consistent?</summary>

Avoid distributed transactions if possible. Commit to the primary database with an outbox row in the same transaction; a relay applies the change to the second store idempotently (retrying until it succeeds). If both writes are business steps, model a saga with compensations. XA/JTA works across XA-capable resources but adds latency and operational fragility, and isn't supported by many managed services.
</details>

## Traps

- Six-condition derived method names.
- Open projections that load whole entities.
- `COUNT(*)` on every page of a big table.
- Bulk `@Modifying` without clearing the persistence context.
- Native queries that forget the soft-delete filter.
- Writing to two data sources and assuming atomicity.
- JDK serialisation in Redis.
- Hibernate `ddl-auto=update` in production.
