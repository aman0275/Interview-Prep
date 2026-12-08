# Production Spring services: APIs, security, caching, resilience, observability and testing
<!-- day: 6 | short: Production services -->

This is the "have you actually run services in production?" module. Interviewers probe how you design endpoints and errors, secure them, cache safely, survive slow dependencies, see what's happening, and prove it works with tests. You have real material for all of it, plus one honest gap (thin automated tests) that you should turn into a strength by explaining exactly how you'd fix it.

## REST APIs in Spring

### Controller, validation, errors
```java
@RestController
@RequestMapping("/api/v1/activities")
class ActivityController {
    private final ActivityService service;
    ActivityController(ActivityService service) { this.service = service; }

    @PostMapping
    ResponseEntity<ActivityDto> create(@Valid @RequestBody CreateActivityRequest req,
                                       @RequestHeader("Idempotency-Key") String key) {
        ActivityDto created = service.create(req, key);
        return ResponseEntity.created(URI.create("/api/v1/activities/" + created.id())).body(created);
    }
}

record CreateActivityRequest(@NotNull Long plantId, @NotBlank String category,
                             @Positive BigDecimal quantity, @NotBlank String unit) {}

@RestControllerAdvice
class ApiErrors {
    @ExceptionHandler(MethodArgumentNotValidException.class)
    ProblemDetail invalid(MethodArgumentNotValidException ex) {
        ProblemDetail pd = ProblemDetail.forStatus(HttpStatus.BAD_REQUEST);   // RFC 7807 (Boot 3)
        pd.setTitle("Validation failed");
        pd.setProperty("errors", ex.getFieldErrors().stream()
            .map(f -> Map.of("field", f.getField(), "message", f.getDefaultMessage())).toList());
        return pd;
    }
    @ExceptionHandler(NotFoundException.class)
    ProblemDetail notFound(NotFoundException ex) { return ProblemDetail.forStatusAndDetail(HttpStatus.NOT_FOUND, ex.getMessage()); }
}
```
**Senior points:**
- **Validate at the edge** (Bean Validation), enforce invariants in the domain.
- **One error format** for every endpoint (RFC 7807 problem details), with a correlation or trace ID; no stack traces to clients.
- **Status codes mean something:** 400 validation, 401 unauthenticated, 403 forbidden, 404, 409 conflict (version or state), 422 business rule, 429 rate limited, 503 overloaded with `Retry-After`.
- **Idempotency keys** for unsafe POSTs that clients retry (payments, uploads, orders).
- **Pagination** with cursors for large lists; **versioning** in the path or header; additive, backward-compatible changes.
- Keep entities out of API responses: DTOs (records) mapped with MapStruct, so the schema doesn't leak and lazy loading can't fire during serialisation.

> **From your work** — Your backend exposes about 430 endpoints across ~59 controllers, mostly POST-style RPC (306 POST, 118 GET). A good interview conversation: what you'd change with hindsight (resource-oriented GETs for reads so they're cacheable and idempotent, consistent error format, versioning). You also built a Spring Boot product-passport API (a PACT-style footprint exchange) with API-key and JWT auth and async access analytics, serving 677 products and 59K views, where an index cut session lookups from **9.1 ms to 0.03 ms**. And you maintained API collections (Bruno) with 647 requests across 4 services: contract documentation that doubles as smoke tests.

## Security with Spring Security

### The filter chain
Every request passes through a chain of servlet filters: CORS, CSRF, authentication (session, basic, bearer token), exception translation, then authorisation. In Boot 3 you define a `SecurityFilterChain` bean.

```java
@Bean
SecurityFilterChain api(HttpSecurity http) throws Exception {
    return http
        .csrf(c -> c.disable())                         // stateless token API; keep CSRF for cookie sessions
        .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
        .authorizeHttpRequests(a -> a
            .requestMatchers("/actuator/health/**").permitAll()
            .requestMatchers(HttpMethod.POST, "/api/v1/admin/**").hasRole("ADMIN")
            .anyRequest().authenticated())
        .oauth2ResourceServer(o -> o.jwt(Customizer.withDefaults()))   // validates signature, exp, iss, aud
        .build();
}
```
- **JWT validation:** signature (public key from JWKS), expiry, issuer, audience; short-lived access tokens with refresh tokens; revocation needs a denylist or short lifetimes.
- **Method security:** `@PreAuthorize("hasRole('APPROVER')")` and object-level checks (does this user belong to this company?). **Tenant isolation** checks on every query are the bug class that matters most in multi-tenant SaaS (IDOR).
- **Other essentials:** rate-limit authentication endpoints, lock accounts after failures, sanitise inputs and encode outputs (XSS), use parameterised SQL only (no string concatenation, even in native queries), security headers (CSP, HSTS), secrets from a vault, dependency scanning.

> **From your work** — Your security hardening work: JWT auth with re-authentication for sensitive actions, permission gating, a rate-limited authenticate endpoint, input sanitising, a CSP header, 5-minute tokens and an unlock cron for locked accounts. Your admin tool used JWT roles (admin, editor, approver, viewer) with maker-checker approval. That covers authentication, authorisation and abuse protection in one story.

## Caching in Spring

- `@Cacheable("factors")`, `@CachePut`, `@CacheEvict` via proxies (self-invocation trap again).
- **Caffeine** for in-process (L1): nanosecond reads, bounded size, `expireAfterWrite`, `refreshAfterWrite` (serves the stale value while refreshing asynchronously), stats.
- **Redis** for shared (L2): survives restarts and is consistent across pods, at the cost of a network hop and serialisation.
- **Two-level caching** (L1 Caffeine in front of L2 Redis): fastest, but L1 copies on other pods go stale when data changes. Invalidate with **Redis pub/sub** ("key X changed") so every instance evicts its L1 entry, and keep L1 TTLs short as a safety net.
- **Stampede protection:** Caffeine's `get(key, loader)` computes once per key per JVM; across pods use request coalescing, locks or early refresh.
- **What not to cache:** per-user data in shared caches without the user in the key (data leaks), and anything you can't invalidate correctly.

```java
@Bean
CacheManager cacheManager() {
    CaffeineCacheManager m = new CaffeineCacheManager("factors", "units");
    m.setCaffeine(Caffeine.newBuilder().maximumSize(50_000).expireAfterWrite(Duration.ofMinutes(10)).recordStats());
    return m;
}
```

> **From your work** — You used Caffeine and Redis together (`@Cacheable`, L1 + L2) and Redis pub/sub to tell every instance to reload its startup maps, and API keys and JWTs cached in Caffeine in the passport service. In the governance tool, a 15-second cache invalidated on approval cut unit-conversion requests from about 1–2 s to under 1 ms. Each one is a cache with an explicit invalidation story, which is the part interviewers care about.

## Resilience: surviving slow and failing dependencies

**The most important rule: every remote call has a timeout.** Default HTTP client timeouts are often infinite; one slow dependency then holds every request thread and takes your service down with it.

| Pattern | What it does | Tool |
|---|---|---|
| **Timeouts** | Bound how long you wait (connect + read) | HTTP client config, `orTimeout`, `TimeLimiter` |
| **Retries with backoff + jitter** | Retry transient failures (timeouts, 503) a few times, only for idempotent operations | Resilience4j `Retry`, Spring Retry |
| **Circuit breaker** | After a failure-rate threshold, fail fast for a while, then probe | Resilience4j `CircuitBreaker` |
| **Bulkhead** | Separate thread pools or semaphores per dependency so one can't exhaust everything | Resilience4j `Bulkhead`, separate executors |
| **Rate limiter** | Respect a provider's quota | Resilience4j `RateLimiter` |
| **Fallback** | Cached or default response, or degrade the feature | `fallbackMethod`, explicit code |

```java
@CircuitBreaker(name = "factorService", fallbackMethod = "cachedFactors")
@Retry(name = "factorService")
@TimeLimiter(name = "factorService")
public CompletableFuture<Factors> factors(Request r) { ... }
```
- **Retry budgets:** retries multiply load (3 layers × 3 retries = 27 calls); retry at one layer, cap total attempts, and add jitter to avoid synchronised retry storms.
- **Never turn errors into "no data".** A fallback that returns an empty list can look like success downstream; return an explicit degraded result and record it.

> **From your work** — Your silent-data-loss RCA is the perfect resilience story: the matching-service client turned any failure into an empty list, so a transport error became "no factor found", rows were skipped without a reason, and the upload reported SUCCESS with zero rows. The lesson to state: a fallback must be distinguishable from a real answer, and every skip must record why.

## Observability

- **Actuator:** `/actuator/health` with **liveness** (is the process alive? restart if not) and **readiness** (should it get traffic? includes dependencies like the DB) groups for Kubernetes probes; `/metrics`, `/prometheus`, `/info`.
- **Micrometer:** timers, counters, gauges with low-cardinality tags; auto-instrumented HTTP server requests, JVM, Hikari pool, executors, caches. Add business metrics (files processed, rows failed, rankings refreshed) and **failure counters** with reasons.
- **Tracing:** Micrometer Tracing / OpenTelemetry propagates a trace ID across HTTP and Kafka; put it in logs via MDC.
- **Structured logging** (JSON), one correlation ID per request or message, no sensitive data in logs.
- **Alert on symptoms** (error rate, latency SLOs, consumer lag, rows processed = 0) rather than every cause.

> **From your work** — You owned production on-call and RCA with Micrometer/Prometheus metrics, failure counters and Grafana dashboards, including a Prometheus federation scrape rule. When asked "how do you know it's working?", answer with the specific signals: consumer lag, upload success rate (89K uploads at 96.7% success), failure counters by reason, pool wait times.

## Testing a Spring service

```flow
title: The test pyramid for a Spring service
u: Unit tests\nJUnit 5 + Mockito (many, ms) [worker]
s: Slice tests\n@WebMvcTest, @DataJpaTest [worker]
i: Integration tests\n@SpringBootTest + Testcontainers [worker]
c: Contract tests\n(Pact / Spring Cloud Contract) [worker]
e: End-to-end / smoke\n(few, slow) [worker]
u -> s
s -> i
i -> c
c -> e
```

| Level | What | Tools |
|---|---|---|
| Unit | Domain logic, processors, calculations; no Spring context | JUnit 5, Mockito, AssertJ |
| Slice | Controller mapping, validation, JSON (`@WebMvcTest`); repository queries (`@DataJpaTest`) | Spring Boot test slices |
| Integration | Real Postgres, Kafka, Redis in Docker; whole flows | **Testcontainers**, `@SpringBootTest`, `@ServiceConnection` (Boot 3.1+) |
| Contract | Consumer and provider agree on API shape | Pact, Spring Cloud Contract |
| E2E / smoke | A few critical journeys against a deployed environment | API collections, Playwright |

```java
@SpringBootTest
@Testcontainers
class IngestionIT {
    @Container @ServiceConnection
    static PostgreSQLContainer<?> pg = new PostgreSQLContainer<>("postgres:16");

    @Autowired IngestionService ingestion;
    @Autowired JdbcTemplate jdbc;

    @Test void recordsFailureReasonWhenFactorMissing() {
        ingestion.process(fileWith(rowWithUnknownMaterial()));
        assertThat(jdbc.queryForObject("select count(*) from ingestion_failure where reason = 'NO_FACTOR'", Integer.class))
            .isEqualTo(1);    // the regression test for the silent-data-loss bug
    }
}
```
- **Why Testcontainers over H2:** H2 doesn't behave like Postgres (JSONB, partitions, `ON CONFLICT`, locking, native SQL), so H2 tests pass while production fails.
- Mock at boundaries you don't own (external HTTP with WireMock); don't mock what you own (repositories) in integration tests.
- Test the nasty paths: retries, idempotency (process the same message twice), timeouts, partial failures.

> **From your work** — Be honest: automated test coverage in your main backend was thin, and quality relied on verification scripts, preprod data checks and API collections. Don't hide it; explain your plan, which is a senior answer: (1) Testcontainers integration tests around the riskiest flows first (ingestion, emissions calculation, approvals), starting with regression tests for real incidents like the silent-data-loss bug; (2) unit tests for processor families, which are pure and easy to test; (3) query-count assertions to lock in N+1 fixes; (4) run them in CI with a coverage gate on new code only. At Hashedin you wrote end-to-end Java integration tests across Amazon's services with JUnit and Mockito, so you've done this before.

## Say it

> **30 seconds** — I validate at the edge, return one problem-details error format, and use idempotency keys for retried writes. Spring Security handles JWT validation in the filter chain, and I enforce tenant checks on every query. Caching is Caffeine in-process plus Redis shared, with pub/sub invalidation. Every remote call has a timeout, with retries, circuit breakers and bulkheads, and fallbacks that never pretend to be real data. Actuator probes, Micrometer metrics and trace IDs make it observable, and Testcontainers integration tests prove it against real infrastructure.

> **2 minutes** — For APIs, I keep entities out of responses with record DTOs, validate with Bean Validation, map exceptions centrally to problem details, and design status codes deliberately. Security is a stateless filter chain validating JWT signature, expiry, issuer and audience, plus method-level and tenant checks. In our platform we added rate-limited login, short-lived tokens, re-authentication for sensitive actions and CSP. For caching, I use Caffeine for hot reference data, Redis where state must be shared, and Redis pub/sub so every pod drops stale L1 entries. Resilience starts with timeouts on everything, then a single layer of jittered retries for idempotent calls, circuit breakers and separate executors per dependency. The incident that taught me most was a client turning failures into empty results, so now fallbacks are explicit and every skipped row records a reason. Observability: liveness and readiness probes, Micrometer metrics including failure counters by reason, trace IDs in logs, and alerts on symptoms like lag and zero-row uploads. Testing is where I'd invest first in that codebase: Testcontainers integration tests around ingestion and calculations, starting with regression tests for real incidents.

## Scenarios

<details class="q"><summary>A downstream service starts responding in 30 seconds instead of 200 ms. Within minutes your service is down too. Why, and what would have prevented it?</summary>

Without (or with long) timeouts, every request thread waits on the slow dependency; the Tomcat thread pool and DB connections fill up, and requests that don't even need that dependency queue behind them. Prevention: a short read timeout; a circuit breaker that opens after a failure-rate threshold so calls fail fast; a bulkhead (separate pool or semaphore) limiting how many threads can be waiting on that dependency; and a fallback or graceful degradation for the feature.
</details>

<details class="q"><summary>After deploying a two-level cache, users on different pods see different values for the same factor for up to 10 minutes. Fix it.</summary>

L1 entries on other pods are stale after an update. On write, evict L2 and publish an invalidation message (Redis pub/sub or a Kafka topic); every pod subscribes and evicts its L1 entry. Keep L1 TTLs short as a safety net in case a message is missed, and consider `refreshAfterWrite` for hot keys. For data that must be immediately consistent, skip L1.
</details>

<details class="q"><summary>Why use readiness and liveness probes separately? What goes wrong if liveness checks the database?</summary>

Readiness decides whether the pod receives traffic (remove it while starting, overloaded or when its dependencies are down); liveness decides whether to restart it (it's stuck). If liveness checks the database, a database blip makes Kubernetes restart every pod at once, turning a short outage into a long one with cold starts. Liveness should check only the process itself; readiness can include critical dependencies.
</details>

<details class="q"><summary>You join a team with almost no automated tests on a large Spring codebase. What's your plan?</summary>

Don't try to reach a coverage number across the board. Start where risk and change are highest: write Testcontainers integration tests around the core flows (characterisation tests that pin current behaviour), add regression tests for every production incident, unit-test pure logic as you touch it, and add a CI gate on coverage of new or changed code. Make tests fast and reliable so people trust them. Track escaped defects and incident counts to show it's working.
</details>

## Traps

- No timeouts on HTTP clients.
- Retries on non-idempotent calls.
- Fallbacks that look like real data.
- Liveness probes that check dependencies.
- Shared caches without tenant or user keys.
- Testing against H2 instead of Postgres.
- High-cardinality metric tags.
- Returning entities from controllers.
