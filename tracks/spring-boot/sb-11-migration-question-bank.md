# Boot 3 migration playbook and Spring Boot question bank
<!-- day: 8 | short: Migration and question bank -->

Two things close the Spring track. First, the **Boot 2.7 → 3.x migration**: many companies are still doing it or just finished, so "walk me through how you'd upgrade" is a common senior question that tests planning, risk management and depth across the stack. Second, a **rapid-fire question bank** across every Spring module, with prompts for deep dives and a self-score table for your mock rounds.

## What changes in Boot 3

| Area | Change | What breaks |
|---|---|---|
| **Java baseline** | Java 17 minimum (21 recommended for virtual threads) | Build images, CI, older libraries |
| **Jakarta EE 9+** | `javax.*` → `jakarta.*` (servlet, persistence, validation, annotation, transaction, mail) | Every import; libraries that still use `javax` must be upgraded or replaced |
| **Spring Framework 6** | AOT support, HTTP interfaces, `ProblemDetail`, observability | Removed deprecated APIs; `trailing slash` matching off by default (`/users/` no longer matches `/users`) |
| **Hibernate 6** | New SQL generation, type system, sequence naming, stricter query parsing | HQL/JPQL that relied on lenient parsing; custom types (`UserType` changes); ID generator defaults; some native query result mappings |
| **Spring Security 6** | `WebSecurityConfigurerAdapter` removed (already deprecated in 5.7); `authorizeRequests` → `authorizeHttpRequests`; `antMatchers` → `requestMatchers`; `@EnableGlobalMethodSecurity` → `@EnableMethodSecurity` | All security config classes |
| **Observability** | Spring Cloud Sleuth → **Micrometer Tracing**; Observation API | Tracing config, log patterns (`traceId`), custom span code |
| **Configuration properties** | Many renamed or removed (e.g. `spring.redis.*` → `spring.data.redis.*`) | Startup failures or silently ignored properties |
| **HTTP clients** | `RestTemplate` still works; `RestClient` (3.2) is the modern sync client | Nothing breaks; plan the move |
| **Libraries** | Need Jakarta-compatible versions: Springdoc 2, Flyway 9+, Hibernate Validator 8, Jackson 2.14+, Resilience4j 2, Spring Cloud 2022.0+ | Dependency resolution and runtime `ClassNotFoundException` for `javax.*` |

## The playbook

```flow
title: Boot 2.x → 3.x upgrade, step by step
a: Get to Boot 2.7\nand Java 17
b: Fix deprecations\n(2.7 warnings)
c: Upgrade libraries\nto Jakarta versions
d: OpenRewrite recipe\nBoot 3 migration [worker]
e: Fix compile, config,\nsecurity, Hibernate
f: Tests + preprod\nsoak, compare metrics
g: Canary rollout\nthen full [lb]
a -> b
b -> c
c -> d
d -> e
e -> f
f -> g
```

1. **Inventory first:** Boot and Spring Cloud versions, Java version, all dependencies and whether a Jakarta-compatible version exists (and anything that will never get one), custom security config, custom Hibernate types, Sleuth usage, properties files. Estimate per area.
2. **Get to Boot 2.7 and Java 17 first** (small, separate releases). Turn on deprecation warnings and fix them: 2.7 deprecates most of what 3.0 removes, and the **`spring-boot-properties-migrator`** dependency reports renamed properties at startup.
3. **Upgrade third-party libraries** to versions that support both (where possible) or line them up for the switch.
4. **Automate the mechanical work with OpenRewrite** (`org.openrewrite.java.spring.boot3.UpgradeSpringBoot_3_x`): `javax` → `jakarta` imports, security DSL changes, property renames, deprecated API replacements. Review the diff; it gets you most of the way, not all.
5. **Fix what's left by hand:** Hibernate 6 query and type issues, security config semantics, trailing-slash matching, tracing, custom auto-configuration (`spring.factories` → `AutoConfiguration.imports`).
6. **Verify:** full test suite, a preprod soak with production-like data, compare key metrics (latency, error rates, query counts, memory) before and after, check logs for warnings.
7. **Roll out gradually:** canary one service or pod group, watch dashboards, then the rest. Keep the previous image ready for rollback; avoid bundling database migrations into the same release.

> **Rule of thumb** — Upgrade in small steps that each go to production: Java 17, then Boot 2.7 with no deprecations, then libraries, then Boot 3. A big-bang upgrade mixes too many changes to diagnose when something goes wrong.

### Hibernate 6 gotchas worth naming
- Queries that Hibernate 5 accepted loosely may fail to parse; implicit joins and some functions changed.
- `@Type` and custom `UserType` APIs changed; JSON columns can use the built-in `@JdbcTypeCode(SqlTypes.JSON)` instead of a third-party type library.
- ID generation: sequence naming and `hibernate.id.new_generator_mappings` defaults; check that existing sequences are used, not new ones created.
- Different SQL is generated: run query-count and performance comparisons on hot paths, and check plans for important queries.

> **From your work** — You've done large migrations with a verification-first habit: the **SBTi v1 → v2 parallel run**, the **LCA JSONB verified migration**, and the **AKS → EKS migration**. Use the same structure for the Boot 3 answer: inventory, small safe steps, automated changes reviewed by humans, run old and new side by side or compare metrics before switching, and a rollback plan. That's what interviewers are testing, more than the list of `javax` packages.

## Question bank

### Boot fundamentals and configuration
<details class="q"><summary>What does @SpringBootApplication do?</summary>

It combines `@SpringBootConfiguration` (a `@Configuration`), `@EnableAutoConfiguration` (load auto-configurations listed in `AutoConfiguration.imports`, applied conditionally) and `@ComponentScan` (scan the package of the class and below). See [Boot fundamentals](#sb-01-boot-fundamentals).
</details>

<details class="q"><summary>How does auto-configuration decide what to create, and how do you override it?</summary>

Each auto-configuration class is guarded by conditions: `@ConditionalOnClass` (library present), `@ConditionalOnMissingBean` (you haven't defined one), `@ConditionalOnProperty`, and others. Define your own bean of that type to make it back off, set properties to tune it, or exclude it (`@SpringBootApplication(exclude=…)`). `--debug` or `/actuator/conditions` shows the evaluation report.
</details>

<details class="q"><summary>Order of property sources, roughly?</summary>

Command-line arguments beat Java system properties, which beat OS environment variables, which beat config files. Among files (Boot 2.4+), later wins: `application.yml` inside the jar < `application-{profile}.yml` inside the jar < `application.yml` outside the jar < `application-{profile}.yml` outside the jar. `@PropertySource` and default properties come last. In practice: defaults in the jar, environment-specific values from env vars or mounted config, secrets from a secrets manager.
</details>

<details class="q"><summary>@ConfigurationProperties vs @Value?</summary>

`@ConfigurationProperties` binds a group of properties to a typed (ideally immutable record) object with validation (`@Validated`), relaxed binding and IDE metadata; `@Value` injects single values with SpEL. Prefer `@ConfigurationProperties` for anything beyond one or two values.
</details>

<details class="q"><summary>Full vs lite @Configuration?</summary>

In full mode (`@Configuration`, `proxyBeanMethods=true`), the class is CGLIB-proxied so calls between `@Bean` methods return the singleton bean. In lite mode (`proxyBeanMethods=false` or `@Bean` in a `@Component`), calls between `@Bean` methods create new instances. Lite mode starts faster; inject dependencies as method parameters instead of calling other `@Bean` methods. See [configuration and AOP](#sb-02-configuration-aop).
</details>

<details class="q"><summary>Why doesn't @Transactional (or @Async, @Cacheable) work when called from the same class?</summary>

These annotations work through proxies; a call from one method to another on `this` bypasses the proxy, so no advice runs. Move the method to another bean, inject the proxy (self-injection), or use AspectJ weaving.
</details>

<details class="q"><summary>Filter vs HandlerInterceptor vs aspect?</summary>

Filters (servlet level) see every request, including static and error dispatches; good for security, logging, request IDs, CORS. Interceptors (Spring MVC) see handler-mapped requests and know which controller method runs; good for per-handler concerns. Aspects wrap Spring bean methods anywhere (services, repositories); good for cross-cutting business concerns like auditing.
</details>

### Web, MVC and WebFlux
<details class="q"><summary>Walk through a request in Spring MVC.</summary>

Tomcat thread → filters → `DispatcherServlet` → `HandlerMapping` finds the controller method → interceptors' `preHandle` → `HandlerAdapter` resolves arguments (path variables, `@RequestBody` via message converters, validation) → controller runs → return value handled (message converter writes JSON) → interceptors' `postHandle`/`afterCompletion`; exceptions go to `@ControllerAdvice` handlers. See [Spring MVC](#sb-03-web-mvc).
</details>

<details class="q"><summary>How do you return consistent errors?</summary>

A `@RestControllerAdvice` that maps exceptions to RFC 9457 `ProblemDetail` responses (type, title, status, detail, plus fields like validation errors and a trace ID), with `spring.mvc.problemdetails.enabled=true` for framework exceptions. Never return stack traces.
</details>

<details class="q"><summary>When would you choose WebFlux over MVC today?</summary>

When the service is dominated by very high concurrency of I/O waits with streaming (gateways, proxies, SSE fan-out), the whole stack is non-blocking (R2DBC, reactive clients), and the team knows Reactor. For typical CRUD services on Java 21, MVC with virtual threads gets most of the scalability with simpler code. See [WebFlux](#sb-04-webflux-reactive).
</details>

<details class="q"><summary>What happens if you block inside a WebFlux handler?</summary>

You block one of the few event-loop threads (about one per core), so all requests on that loop stall; under load, throughput collapses. Use non-blocking clients, or isolate unavoidable blocking calls with `subscribeOn(Schedulers.boundedElastic())`; detect it in tests with BlockHound.
</details>

<details class="q"><summary>RestTemplate, WebClient or RestClient?</summary>

`RestClient` (Boot 3.2+) for new synchronous code (fluent API, same infrastructure as RestTemplate); `WebClient` for reactive or streaming code; `RestTemplate` is in maintenance mode. Whatever you choose: connection and read timeouts, a connection pool, and explicit error handling.
</details>

### Data
<details class="q"><summary>What is the N+1 problem and how do you fix it in Spring Data JPA?</summary>

Loading N parents and then lazily loading each one's children issues 1 + N queries. Fix with a fetch join (`JOIN FETCH`) or `@EntityGraph` for the specific use case, batch fetching (`hibernate.default_batch_fetch_size`), or a DTO projection query that selects exactly what's needed. Detect with SQL logging or query-count assertions. See [Spring Data](#sb-05-spring-data).
</details>

<details class="q"><summary>Why is open-in-view a problem?</summary>

`spring.jpa.open-in-view=true` (default, with a warning) keeps the persistence context and a DB connection open for the whole web request, so lazy loading can happen during JSON serialisation: hidden queries, N+1 in the view layer, and connections held for longer. Turn it off and load what you need in the service layer.
</details>

<details class="q"><summary>Page vs Slice vs keyset pagination?</summary>

`Page` runs a count query (total pages, expensive on big tables); `Slice` fetches one extra row to know if there's a next page; offset pagination slows down on deep pages. Keyset (seek) pagination (`WHERE id > :last ORDER BY id LIMIT n`, Spring Data's `Window`/`ScrollPosition`) is stable and fast at any depth, but can't jump to arbitrary pages.
</details>

<details class="q"><summary>How do you route reads to a replica?</summary>

An `AbstractRoutingDataSource` that picks the replica when the current transaction is read-only (`@Transactional(readOnly = true)`), wrapped in a `LazyConnectionDataSourceProxy` so the decision happens after the transaction attributes are set. Be aware of replication lag (read-your-writes cases stay on the primary).
</details>

<details class="q"><summary>@Transactional propagation: REQUIRED vs REQUIRES_NEW, and why does a checked exception not roll back?</summary>

`REQUIRED` joins the existing transaction or starts one; `REQUIRES_NEW` suspends the current one and starts an independent one (e.g. audit logs that must persist even if the main work rolls back). By default only unchecked exceptions and errors trigger rollback; use `rollbackFor = Exception.class` for checked ones.
</details>

### Security
<details class="q"><summary>Explain the Spring Security filter chain in one minute.</summary>

`DelegatingFilterProxy` (servlet filter) → `FilterChainProxy` (Spring bean) → the first matching `SecurityFilterChain`, an ordered list of filters (CORS, CSRF, authentication filters, exception translation, authorisation). Authentication filters call the `AuthenticationManager`, whose providers verify credentials; the result goes into the `SecurityContextHolder`. See [Spring Security](#sb-06-security).
</details>

<details class="q"><summary>What does a resource server check on a JWT?</summary>

Signature against the issuer's public keys (JWKS), expiry and not-before (with small clock skew), issuer, and audience; then claims are mapped to authorities. Keep tokens short-lived and have a revocation plan.
</details>

<details class="q"><summary>How do you prevent one tenant reading another tenant's data?</summary>

Take the tenant from the authenticated principal, never from the request; scope every query by tenant (centrally: repository conventions, Hibernate filters or Postgres row-level security); add ownership checks with method security; and write cross-tenant tests for every endpoint.
</details>

### Messaging and scheduling
<details class="q"><summary>How does Spring Kafka handle a message that always fails?</summary>

`DefaultErrorHandler` retries with a backoff, then a recoverer, typically `DeadLetterPublishingRecoverer`, publishes it to a dead-letter topic with exception headers. Mark validation and deserialisation errors as not retryable, and use `ErrorHandlingDeserializer` so bad payloads reach the handler. See [messaging](#sb-07-messaging-batch-scheduling).
</details>

<details class="q"><summary>How do you make a consumer idempotent?</summary>

Record a message or business ID in a processed-messages table in the same database transaction as the side effects (unique key rejects duplicates), or make writes naturally idempotent (upserts by business key, conditional updates).
</details>

<details class="q"><summary>Why does a @Scheduled job run multiple times in production?</summary>

Every replica runs it. Use ShedLock or an advisory lock, leader election, or an external scheduler (Kubernetes CronJob), and make the job idempotent anyway.
</details>

### Microservices and operations
<details class="q"><summary>What does Spring Cloud give you that Kubernetes doesn't?</summary>

In-app concerns: Resilience4j integration (circuit breakers, retries, bulkheads), declarative HTTP clients, the Gateway with Java routing logic, Micrometer Tracing, Spring Cloud Stream. Discovery, load balancing and configuration are usually better handled by Kubernetes Services, DNS, ConfigMaps and Secrets. See [Spring Cloud](#sb-08-spring-cloud-microservices).
</details>

<details class="q"><summary>Liveness vs readiness: what goes in each?</summary>

Liveness reflects the app process only (restart if broken); readiness includes dependencies needed to serve traffic (take out of rotation, don't restart). A database in liveness turns a DB outage into a restart storm. See [production ops](#sb-09-production-ops).
</details>

<details class="q"><summary>How does graceful shutdown work in Boot?</summary>

With `server.shutdown=graceful`, on SIGTERM readiness flips to refusing traffic, the server stops accepting new requests and waits for in-flight ones, then `SmartLifecycle` beans stop in phase order (listener containers, schedulers), bounded by `spring.lifecycle.timeout-per-shutdown-phase`. Pair it with a `preStop` sleep and a grace period longer than the drain.
</details>

<details class="q"><summary>Why are your percentile dashboards wrong if you average p99 across pods?</summary>

Percentiles don't average. Publish histograms and compute `histogram_quantile` across all pods' buckets in Prometheus.
</details>

### Testing
<details class="q"><summary>@WebMvcTest vs @SpringBootTest?</summary>

`@WebMvcTest` loads only the MVC layer for the named controllers (fast; services are mocked with `@MockitoBean`); `@SpringBootTest` loads the whole application context (slow, for integration). See [testing](#sb-10-testing).
</details>

<details class="q"><summary>Why use Testcontainers instead of H2?</summary>

The real engine catches dialect, JSONB, locking, constraint and migration differences that H2 hides. `@ServiceConnection` wires containers in with no boilerplate.
</details>

<details class="q"><summary>Why is the test suite slow, and what's the number one fix?</summary>

Too many distinct application contexts (different mocks, properties, profiles, `@DirtiesContext`) defeat context caching. Standardise test configurations and stop dirtying contexts.
</details>

### Upgrade and internals
<details class="q"><summary>What's the riskiest part of a Boot 2 → 3 upgrade, in your view?</summary>

Usually Hibernate 6 (query parsing, types, ID generators, different SQL changing performance) and third-party libraries without Jakarta versions; security config is mechanical but must be re-tested carefully. Mitigate with small steps, OpenRewrite for mechanical changes, query-count and performance comparisons, and a canary rollout.
</details>

<details class="q"><summary>What's AOT and when would you use a native image?</summary>

Spring AOT processes the application at build time (bean definitions, proxies, reflection hints) so it can be compiled with GraalVM into a native executable: millisecond startup and lower memory, at the cost of long builds, closed-world restrictions and no JIT peak performance. Good for scale-to-zero functions, CLIs and very spiky workloads; usually not worth it for long-running services.
</details>

## Deep-dive prompts (talk for 5 minutes each)
1. Design the security for a multi-tenant SaaS API with partner API keys, user JWTs and an admin console.
2. Build a Kafka consumer for hour-long file jobs on autoscaled pods: delivery semantics, back-pressure, shutdown, recovery.
3. Your Spring Boot service's p99 doubled after a release. Walk through the investigation.
4. Plan the Boot 3 upgrade of a 400-endpoint monolith with thin test coverage.
5. Split a monolith's reporting module into a service: data ownership, events, consistency, rollout.

## Self-score

| Area | 1 (shaky) – 5 (could teach it) | Weakest point to revisit |
|---|---|---|
| Auto-configuration and configuration | | |
| Bean lifecycle, proxies, AOP | | |
| MVC request lifecycle and errors | | |
| WebFlux and virtual threads | | |
| Spring Data, transactions, N+1 | | |
| Security: filter chain, JWT, tenancy | | |
| Kafka/SQS consumers and scheduling | | |
| Microservices with Spring Cloud | | |
| Actuator, metrics, shutdown, tuning | | |
| Testing strategy | | |
| Boot 3 migration | | |
