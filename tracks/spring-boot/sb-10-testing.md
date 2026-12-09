# Testing Spring Boot applications properly
<!-- day: 7 | short: Testing -->

Interviewers increasingly ask "how do you test this?" after every design answer, and senior candidates are expected to know the Spring Boot test toolbox well: what each slice loads, when to use mocks vs real infrastructure, why test suites get slow, and how to test Kafka, security and external APIs. This is also where you turn an honest gap (thin automated coverage in your main backend) into a credible plan. The [production services](#java-08-production-services) module in the Java track has the test pyramid overview.

## The toolbox

| Annotation / tool | Loads | Use for | Speed |
|---|---|---|---|
| Plain JUnit 5 + Mockito | Nothing from Spring | Domain logic, processors, calculations | Milliseconds |
| `@WebMvcTest(Controller.class)` | MVC infrastructure, that controller, advice, filters, security config if imported | Request mapping, validation, JSON, status codes, security rules | Fast |
| `@WebFluxTest` | WebFlux equivalent | Reactive controllers | Fast |
| `@DataJpaTest` | JPA, repositories, `TestEntityManager`; rolls back each test | Queries, mappings, projections | Fast–medium |
| `@JdbcTest`, `@DataRedisTest`, `@JsonTest`, `@RestClientTest` | One slice each | JDBC code, Redis repositories, serialisation, HTTP clients | Fast |
| `@SpringBootTest` | The whole application context | Integration across layers | Slow |
| `@SpringBootTest(webEnvironment = RANDOM_PORT)` | Whole app with a real server | End-to-end HTTP with `TestRestTemplate`/`WebTestClient` | Slowest |
| **Testcontainers** | Real Postgres, Kafka, Redis, LocalStack in Docker | Anything where the real thing behaves differently from a fake | Medium (container start) |
| `ApplicationContextRunner` | A tiny context you configure | Auto-configurations, conditional beans, starters | Very fast |

## Unit tests: the base of the pyramid
```java
class FactorMatcherTest {
    private final FactorClient client = mock(FactorClient.class);
    private final FailureRecorder failures = mock(FailureRecorder.class);
    private final FactorMatcher matcher = new FactorMatcher(client, failures);   // constructor injection pays off

    @Test
    void recordsReasonWhenClientFails() {
        when(client.batchFactors(any())).thenThrow(new FactorServiceUnavailable());
        assertThatThrownBy(() -> matcher.match(rows("cotton yarn")))
            .isInstanceOf(FactorServiceUnavailable.class);              // a failure must not become "no match"
        verifyNoInteractions(failures);                                 // the caller decides; nothing silently skipped
    }
}
```
- Test behaviour, not implementation: assert outputs and important interactions, not every call.
- Constructor injection means no Spring needed; inject a `Clock` for time-dependent logic.
- Parameterised tests (`@ParameterizedTest`, `@CsvSource`) for calculation tables, unit conversions and boundary values.

## Web slice with MockMvc
```java
@WebMvcTest(ActivityController.class)
@Import({SecurityConfig.class, ApiErrors.class})
class ActivityControllerTest {
    @Autowired MockMvc mvc;
    @MockitoBean ActivityService service;              // Boot 3.4+; @MockBean before

    @Test
    void rejectsNegativeQuantity() throws Exception {
        mvc.perform(post("/api/v1/activities")
                .with(jwt().authorities(new SimpleGrantedAuthority("ROLE_EDITOR")))
                .header("Idempotency-Key", "k-1")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"plantId":1,"category":"electricity","quantity":-5,"unit":"kWh"}"""))
           .andExpect(status().isBadRequest())
           .andExpect(jsonPath("$.errors[0].field").value("quantity"));
        verifyNoInteractions(service);
    }
}
```
- `@MockitoBean`/`@MockitoSpyBean` (Spring Framework 6.2 / Boot 3.4) replace the deprecated `@MockBean`/`@SpyBean`; same idea: put a Mockito mock into the context.
- `MockMvcTester` (Boot 3.4) offers AssertJ-style assertions; `WebTestClient` works for MVC and WebFlux.
- Slices don't load your `@Service`s or `@Configuration`s unless imported; that's the point (fast, focused).

## Repository tests against real Postgres
```java
@DataJpaTest
@AutoConfigureTestDatabase(replace = AutoConfigureTestDatabase.Replace.NONE)   // don't swap in H2
@Testcontainers
class SupplierRepositoryTest {
    @Container @ServiceConnection
    static PostgreSQLContainer<?> pg = new PostgreSQLContainer<>("postgres:16-alpine");

    @Autowired SupplierRepository repo;

    @Test
    void portfolioLoadsWithoutNPlusOne(@Autowired EntityManagerFactory emf) {
        Statistics stats = emf.unwrap(SessionFactory.class).getStatistics();
        stats.setStatisticsEnabled(true);
        repo.findPortfolio(42L);
        assertThat(stats.getPrepareStatementCount()).isLessThanOrEqualTo(2);    // lock in the N+1 fix
    }
}
```
- **`@ServiceConnection`** (Boot 3.1+) wires the container's URL and credentials into Spring automatically; no `@DynamicPropertySource` boilerplate.
- Run your **Flyway migrations** in tests so the schema is the real one (partitions, indexes, constraints, JSONB).
- Why not H2: different SQL dialect, no JSONB, different locking and `ON CONFLICT` behaviour, no partitions. H2 passing says little about production.

## Full integration tests
```java
@SpringBootTest(webEnvironment = WebEnvironment.RANDOM_PORT)
@Testcontainers
class IngestionFlowIT {
    @Container @ServiceConnection static PostgreSQLContainer<?> pg = new PostgreSQLContainer<>("postgres:16-alpine");
    @Container @ServiceConnection static KafkaContainer kafka = new KafkaContainer("apache/kafka-native:3.8.0");

    @Autowired KafkaTemplate<String, String> kafkaTemplate;
    @Autowired JdbcClient jdbc;

    @Test
    void fileRowsAreProcessedAndFailuresRecorded() {
        kafkaTemplate.send("scope3-rows", "upload-1", payloadWith(validRow(), rowWithUnknownMaterial()));
        await().atMost(Duration.ofSeconds(20)).untilAsserted(() -> {
            assertThat(count("select count(*) from activity where upload_id = 'upload-1'")).isEqualTo(1);
            assertThat(count("select count(*) from ingestion_failure where upload_id = 'upload-1' and reason = 'NO_FACTOR'")).isEqualTo(1);
        });
    }
}
```
- Use **Awaitility** for async assertions, never `Thread.sleep`.
- Test the nasty paths: the same message twice (idempotency), a failing downstream (WireMock returning 503 or timing out), a poison message reaching the DLT.

## External HTTP dependencies: WireMock
```java
@SpringBootTest
@EnableWireMock(@ConfigureWireMock(name = "factor-service", baseUrlProperties = "factor.url"))
class FactorClientIT {
    @InjectWireMock("factor-service") WireMockServer wm;
    @Autowired FactorClient client;

    @Test void timesOutAndFailsLoudly() {
        wm.stubFor(post("/batchEmissionFactor").willReturn(ok().withFixedDelay(10_000)));
        assertThatThrownBy(() -> client.batchFactors(keys())).isInstanceOf(FactorServiceUnavailable.class);
    }
}
```
- Simulate slow, failing and malformed responses; verify timeouts, retries and circuit breaker behaviour.
- `@RestClientTest` with `MockRestServiceServer` for client-only slices.

## Kafka testing
- **Testcontainers Kafka** (real broker) for realistic tests; `@EmbeddedKafka` (in-memory broker in the JVM) is faster to start but less realistic.
- Test serialisation round-trips, error handler routing to the DLT, retries, and consumer idempotency (send duplicates).

## Testing auto-configuration and starters
```java
class AuditAutoConfigurationTest {
    private final ApplicationContextRunner runner = new ApplicationContextRunner()
        .withConfiguration(AutoConfigurations.of(AuditAutoConfiguration.class));

    @Test void createsClientByDefault() {
        runner.withPropertyValues("audit.url=http://audit").run(ctx -> assertThat(ctx).hasSingleBean(AuditClient.class));
    }
    @Test void backsOffWhenUserDefinesOne() {
        runner.withBean(AuditClient.class, () -> mock(AuditClient.class))
              .run(ctx -> assertThat(ctx).hasSingleBean(AuditClient.class).getBean(AuditClient.class).isNotNull());
    }
}
```

## Why Spring test suites get slow (and how to fix it)
- Spring **caches application contexts** between tests with the same configuration. Every different combination of `@MockitoBean`s, properties, profiles or `@Import`s creates a **new context**, and starting contexts dominates suite time.
- **`@DirtiesContext`** throws the context away; avoid it.
- Fixes: shared base classes or meta-annotations with one standard configuration, few distinct mock sets, static (singleton) containers shared across test classes, slices instead of full contexts, parallel test execution where safe.
- Check how many contexts start (log `org.springframework.test.context.cache` at DEBUG).

## Other test types worth naming
- **Contract tests** (Pact, Spring Cloud Contract) between services.
- **Architecture tests** (ArchUnit, Spring Modulith's verification): "controllers don't call repositories directly", "no cycles between modules".
- **Mutation testing** (PIT) to check that tests actually catch bugs, not just execute lines.
- **Load tests** (Gatling, k6) for capacity; **smoke tests** after deploy (API collections).

## A plan for a codebase with thin coverage

> **From your work** — Be upfront: automated coverage in your main backend was thin, and quality relied on verification scripts, preprod data checks and API collections (Bruno, about **647 requests across 4 services**, which doubled as contract documentation and smoke tests). At Hashedin you wrote end-to-end Java integration tests across Amazon's services with **JUnit and Mockito**. Your plan, in order:
> 1. **Characterisation tests** with Testcontainers around the highest-risk flows: Scope 3 ingestion, emissions calculation, approvals, rankings. Pin current behaviour before changing it.
> 2. **Regression tests for every real incident**, starting with silent data loss (a failing factor lookup must produce a recorded failure, never a "successful" empty upload) and the timezone bug.
> 3. **Unit tests for processor families** (OCR, Scope 3 categories, scoring, SBTi targets): pure, fast, high value.
> 4. **Query-count assertions** to lock in performance fixes (N+1, batching).
> 5. **CI gates on new or changed code** rather than a global coverage target; convert the most valuable API collection requests into automated smoke tests after deploy.

## Say it

> **30 seconds** — Most tests are plain JUnit and Mockito on logic with constructor injection. Slices test one layer quickly: WebMvcTest for mapping, validation and security; DataJpaTest against real Postgres via Testcontainers and @ServiceConnection, not H2. A smaller set of SpringBootTest integration tests covers whole flows with real Postgres and Kafka, WireMock for external APIs, and Awaitility for async. I keep suites fast by reusing contexts, and I test failure paths: duplicates, timeouts, poison messages and cross-tenant access.

> **2 minutes** — I design for testability first: constructor injection, an injected Clock, pure processors. That makes the base of the pyramid plain unit tests that run in milliseconds. Above that, slices: WebMvcTest with MockitoBean services to check validation, error format and security rules including forbidden paths; DataJpaTest with a Testcontainers Postgres and real Flyway migrations, because H2 behaves differently for JSONB, ON CONFLICT and locking, and I assert query counts so N+1 fixes stay fixed. Integration tests start the app with real Postgres and Kafka through @ServiceConnection, send a message and await the outcome, including a duplicate, a poison message that should land in the DLT, and a WireMock dependency that times out and must fail loudly. Auto-configuration gets ApplicationContextRunner tests. Suite speed is mostly context caching, so I standardise test configurations and avoid DirtiesContext. In my last codebase coverage was thin, so my plan would be characterisation tests around ingestion and calculations, a regression test per incident, then CI gates on changed code.

## Scenarios

<details class="q"><summary>Your test suite takes 25 minutes and most time is spent "starting application context". Fix it.</summary>

Many distinct context configurations defeat Spring's context cache: different `@MockitoBean` sets, properties, profiles, or `@DirtiesContext`. Standardise on a few base configurations (meta-annotations), move mocks into shared test configs, remove `@DirtiesContext`, use slices where full contexts aren't needed, and share Testcontainers as static singletons. Measure context count before and after.
</details>

<details class="q"><summary>Repository tests pass on H2 but a query fails in production. What changes?</summary>

Run repository and integration tests against the same database engine and version as production with Testcontainers, apply the real Flyway migrations, and disable test database replacement (`@AutoConfigureTestDatabase(replace = NONE)`). H2 compatibility modes don't cover Postgres-specific SQL, JSONB, partitioning, locking semantics or `ON CONFLICT`.
</details>

<details class="q"><summary>How do you test that a Kafka consumer is idempotent?</summary>

In an integration test with a real broker (Testcontainers), publish the same message twice (same key and message ID), await processing, and assert the side effects happened once (row counts, external calls verified in WireMock). Also test a redelivery after a simulated failure mid-processing (throw once, then succeed) and assert no duplicates.
</details>

<details class="q"><summary>What's the difference between @MockitoBean and @Mock?</summary>

`@Mock` (Mockito) creates a mock in a plain unit test with no Spring context. `@MockitoBean` (Spring) replaces or adds a bean in the Spring application context with a mock, so components that inject that type get the mock; each distinct set of mocked beans creates a separate cached context.
</details>

## Traps

- H2 instead of the real database.
- `Thread.sleep` in async tests.
- Only testing happy paths.
- `@SpringBootTest` for everything.
- `@DirtiesContext` sprinkled around.
- Mocking what you own in integration tests.
- No security tests for forbidden access.
- Chasing a global coverage percentage instead of risk.
