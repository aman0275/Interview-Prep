# Spring and Spring Boot internals: DI, proxies, transactions, events and lifecycle
<!-- day: 4 | short: Spring internals -->

Every Java backend interview eventually asks "how does `@Transactional` actually work?" and then "why didn't it work here?". The answers all come from three ideas: the **container** creates and wires beans, **proxies** wrap beans to add behaviour, and **auto-configuration** decides which beans exist. Understand those and you can explain transactions, `@Async`, caching, events and their failure modes.

## Inversion of control and dependency injection

- **IoC:** the container, not your code, creates objects and wires their dependencies. Your classes declare what they need.
- **Constructor injection** is the default choice: dependencies are explicit, fields can be `final`, objects are never half-built, and unit tests just call the constructor. Field injection (`@Autowired` on fields) hides dependencies and needs reflection in tests.

```java
@Service
public class EmissionService {
    private final FactorClient factorClient;
    private final ActivityRepository activities;

    public EmissionService(FactorClient factorClient, ActivityRepository activities) {  // no @Autowired needed
        this.factorClient = factorClient;
        this.activities = activities;
    }
}
```
- **Choosing between implementations:** `@Primary`, `@Qualifier("name")`, or inject `List<Processor>`/`Map<String, Processor>` to get all of them (the basis of plug-in processor registries).
- **Circular dependencies** are a design smell; Spring Boot 2.6+ forbids them by default. Fix by extracting a third component or using events.

> **From your work** — Your codebase leans on processor families selected at runtime: OCR processors per document type, Scope 3 category processors, the two-level `EnumMap` factory in the SBTi engine where processors self-register, and scoring processors chosen from JSON config. In Spring, that's "inject all beans of an interface and index them by a key" (`Map<Type, Processor>` built in the factory's constructor). It's a clean answer to "how do you avoid giant if/else blocks?"

## Bean lifecycle and scopes

```flow
title: Bean lifecycle (simplified)
d: Bean definition\n(scan, @Bean, auto-config) [store]
i: Instantiate\n(constructor injection)
p: Populate properties\n(setter/field injection)
a: Aware callbacks
b: BeanPostProcessor\nbefore init
n: @PostConstruct /\nafterPropertiesSet
c: BeanPostProcessor\nafter init (proxies!)
r: Ready in context [cache]
x: @PreDestroy\non shutdown [worker]
d -> i
i -> p
p -> a
a -> b
b -> n
n -> c
c -> r
r -> x
```

- **BeanPostProcessors** are how Spring adds features: the "after initialisation" step is where `@Transactional`, `@Async`, `@Cacheable` and AOP aspects **replace your bean with a proxy**.
- `@PostConstruct` runs after injection but **before** proxies are applied around the bean and possibly before the whole context is ready; don't call transactional methods on `this` from it. For "run when the app is ready", use `ApplicationReadyEvent` or `SmartLifecycle`.

| Scope | Instances | Note |
|---|---|---|
| `singleton` (default) | One per container | Must be thread-safe: no mutable request state in fields |
| `prototype` | New on every lookup | Injected into a singleton only once, unless you use `ObjectProvider` |
| `request` / `session` | Per HTTP request / session | Injected via a scoped proxy |

## Proxies and AOP: the key to everything

When a bean needs cross-cutting behaviour, Spring wraps it in a proxy: a **JDK dynamic proxy** (implements the bean's interfaces) or a **CGLIB subclass** (Spring Boot's default, so classes without interfaces work). The proxy runs the advice (start a transaction, check cache, submit to executor) around the call to the real object.

```seq
title: Calling a @Transactional method through the proxy
participants: Controller, Proxy, TxManager, Service, DB
Controller -> Proxy: placeOrder()
Proxy -> TxManager: begin (get connection, autocommit off)
Proxy -> Service: placeOrder() on the real bean
Service -> DB: SQL on the bound connection
Service --> Proxy: returns (or throws)
Proxy -> TxManager: commit, or rollback on RuntimeException
Proxy --> Controller: result
```

### Consequences of the proxy model (the classic traps)
1. **Self-invocation bypasses the proxy.** `this.save()` inside the same class calls the real object directly: no transaction, no async, no cache. Fix: move the method to another bean, inject the proxy (`@Lazy` self-injection), or use `TransactionTemplate` programmatically.
2. **Only public methods** are intercepted by default (Spring 6 relaxed this for CGLIB class-based proxies, but don't rely on it).
3. **`final` classes and methods** can't be proxied by CGLIB.
4. **The proxy isn't there yet** during construction and `@PostConstruct`.
5. **Exceptions caught inside the method** never reach the proxy, so no rollback.

## @Transactional in depth

### What it does
Binds a connection to the current thread (`TransactionSynchronizationManager`), turns off autocommit, runs your method, then commits or rolls back. Everything on that thread using the same `DataSource` (JPA, `JdbcTemplate`) joins the transaction.

### Rollback rules
- Rolls back on **unchecked** exceptions and `Error`; **commits on checked exceptions** unless `rollbackFor = Exception.class`.
- If an inner `REQUIRED` method throws and the outer one catches it, the transaction is already **marked rollback-only**; the outer commit then fails with `UnexpectedRollbackException`.

### Propagation

| Propagation | Behaviour | Use |
|---|---|---|
| `REQUIRED` (default) | Join the existing transaction or start one | Almost everything |
| `REQUIRES_NEW` | Suspend the current one, start an independent transaction (a second connection) | Audit logs or outbox records that must persist even if the caller rolls back; beware pool exhaustion (two connections per request) |
| `NESTED` | Savepoint inside the current transaction | Partial rollback (JDBC only) |
| `SUPPORTS` / `NOT_SUPPORTED` / `NEVER` / `MANDATORY` | Join if present / suspend / fail if present / fail if absent | Rare |

### Isolation and read-only
- `isolation = READ_COMMITTED` (Postgres default), `REPEATABLE_READ`, `SERIALIZABLE`: covered with anomalies in the data access module.
- `readOnly = true`: Hibernate skips dirty checking and flush (faster for big reads), and routing data sources can send it to a replica.

### Transaction boundaries
- Put `@Transactional` on **service use cases**, not on repositories one by one and not on controllers.
- **Keep transactions short:** never call slow external HTTP services or LLMs inside a transaction: the connection is held the whole time, starving the pool.
- `@Transactional` on a method that spawns `@Async` work: the async thread is **not** in the transaction.

> **From your work** — Your codebase convention is exactly "`@Transactional` goes on use cases". The HikariCP pool going from 50 to 20 connections per pod (against RDS connection limits across many pods) makes short transactions non-negotiable: a transaction held open across a slow call ties up 1 of only 20 connections.

## Application events and @TransactionalEventListener

```java
@Transactional
public void saveAnswer(Answer a) {
    answers.save(a);
    events.publishEvent(new RankingRefreshEvent(a.companyId(), a.period()));
}

@Async
@TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
public void onRankingRefresh(RankingRefreshEvent e) {
    rankingService.refreshRanking(e.companyId(), e.period());   // reads committed data
}
```
- A plain `@EventListener` runs **synchronously, inside the publisher's transaction**, before commit: it may read uncommitted state, and if it throws, it rolls back the publisher.
- `@TransactionalEventListener(AFTER_COMMIT)` runs only if and after the transaction commits, so listeners see committed data and never act on rolled-back changes.
- **But AFTER_COMMIT events live in memory.** If the process crashes after commit and before the listener runs, the event is lost. For anything that must happen (sending to Kafka, emails, other services), use the **transactional outbox** (write an outbox row in the same transaction; a relay publishes it).
- In an AFTER_COMMIT listener, the original transaction is finished; database writes need a new transaction (`REQUIRES_NEW`), or they silently don't commit.

> **From your work** — This is your supplier-scorecard flow: save the answer, commit, then an `AFTER_COMMIT` + `@Async` listener recomputes the ranking with one CTE query. Your stated reason is the right one: the ranking must read committed answers, and a plain `@EventListener` could run before commit and read stale data. Raise the durability gap yourself: if the pod dies between commit and refresh, the ranking is stale until the next answer. Fixes: an outbox row, or a periodic reconciliation that recomputes rankings.

## @Async
- Runs the method on a `TaskExecutor` through a proxy (so self-invocation doesn't work either).
- **Configure your own executor**: Spring Boot auto-configures a `ThreadPoolTaskExecutor` (core 8, unbounded queue by default); define one with bounded sizes and a rejection policy.
- Return `void` (exceptions go to an `AsyncUncaughtExceptionHandler`) or `CompletableFuture<T>`.
- Context (security, MDC, tenant) doesn't propagate automatically: use a `TaskDecorator`.

## Spring Boot auto-configuration

- `@SpringBootApplication` = `@Configuration` + `@ComponentScan` + `@EnableAutoConfiguration`.
- Auto-configuration classes (listed in `META-INF/spring/…AutoConfiguration.imports` in Boot 2.7+/3) are **conditional**: `@ConditionalOnClass(DataSource.class)`, `@ConditionalOnMissingBean`, `@ConditionalOnProperty`. Add a starter → classes appear on the classpath → beans get configured, unless you defined your own (your bean wins).
- Debug with `--debug` (condition evaluation report) or the Actuator `conditions` endpoint.
- **Configuration:** `application.yml` + profiles (`application-prod.yml`), environment variables override files, `@ConfigurationProperties` for typed, validated config (prefer it over scattered `@Value`).
- **Externalised secrets:** inject from the environment or a secrets store (Key Vault CSI, AWS Secrets Manager), never from committed files.

## SmartLifecycle and startup/shutdown ordering
- `SmartLifecycle` beans start and stop in **phases**: higher phases start later and stop earlier. Consumers (Kafka listeners) should stop before the beans they depend on.
- `ApplicationReadyEvent`: the app is fully started; safe point to start background work.
- `server.shutdown=graceful` + `spring.lifecycle.timeout-per-shutdown-phase` control how long Spring waits.

> **From your work** — ScaleDownGuard is a `SmartLifecycle` bean: on stop it pauses listeners, acquires all permits and drains in-flight work. Be ready to explain why `SmartLifecycle` rather than `@PreDestroy`: phases give you ordering relative to the listener containers and web server, and `stop(Runnable callback)` supports asynchronous completion within the shutdown timeout.

## Spring Boot 2 → 3
- Java 17 baseline; `javax.*` → `jakarta.*` (JPA, validation, servlet); Hibernate 6; Spring Security 6 (lambda DSL, `SecurityFilterChain` beans, no `WebSecurityConfigurerAdapter`); Micrometer Observation API and tracing (Sleuth replaced by Micrometer Tracing); native image support; `ProblemDetail` for RFC 7807 errors; virtual threads in 3.2+.

## Say it

> **30 seconds** — Spring's container creates beans and injects dependencies, preferably through constructors. Features like @Transactional, @Async and @Cacheable come from post-processors that wrap beans in proxies, which is why self-invocation, private or final methods, and catching exceptions inside the method break them. Transactions roll back on unchecked exceptions, should sit on service use cases and stay short. AFTER_COMMIT listeners see committed data but are in-memory, so must-happen side effects go through an outbox.

> **2 minutes** — I think about Spring in three layers. The container builds beans from definitions, mostly via constructor injection, and lets me inject all implementations of an interface to build processor registries. Post-processors then wrap beans in CGLIB proxies, so @Transactional binds a connection to the thread, runs the method and commits or rolls back. That explains the classic bugs: calling a transactional method from the same class skips the proxy; checked exceptions commit by default; swallowing an inner exception leaves the transaction rollback-only. I keep transactions on use cases and short, because our pool is 20 connections per pod and holding one across an HTTP call starves everyone. For side effects I use AFTER_COMMIT listeners for best-effort work like ranking refreshes, and an outbox for anything that must be delivered. Auto-configuration is conditional beans, so my own bean always wins and the conditions report explains surprises. For lifecycle, SmartLifecycle phases let me stop consumers first and drain work before shutdown.

## Scenarios

<details class="q"><summary>A method annotated @Transactional is called from another method in the same class, and changes aren't rolled back on error. Why?</summary>

`this.method()` calls the target object directly, not the proxy, so no transaction is started by that annotation (the call joins whatever transaction the outer method had, if any). Fix: move the transactional method to a separate bean, call it through an injected proxy reference, or use `TransactionTemplate` for programmatic control.
</details>

<details class="q"><summary>You see `UnexpectedRollbackException: Transaction silently rolled back because it has been marked as rollback-only`. Explain.</summary>

An inner `@Transactional` (REQUIRED) method participating in the outer transaction threw a runtime exception; the proxy marked the shared transaction rollback-only. The outer method caught the exception and continued, then tried to commit, and Spring refused. Fix: let the exception propagate, or run the inner work in `REQUIRES_NEW` if it's genuinely independent, or don't make the inner method transactional if it shouldn't affect the outer outcome.
</details>

<details class="q"><summary>An event listener sends an email for a new order, but customers sometimes get emails for orders that don't exist. Why, and how do you fix it?</summary>

The listener is a plain `@EventListener`, running inside the transaction before commit; the email goes out, then the transaction rolls back. Use `@TransactionalEventListener(phase = AFTER_COMMIT)` so it only fires after a successful commit. For guaranteed delivery (no lost emails if the process crashes after commit), write an outbox row in the transaction and have a relay send it.
</details>

<details class="q"><summary>How would you build a plug-in architecture where each document type has its own processor, without a big switch?</summary>

Define an interface (`DocumentProcessor { DocumentType type(); Result process(Document d); }`), make each implementation a Spring bean, and in a factory's constructor inject `List<DocumentProcessor>` and index it into an `EnumMap<DocumentType, DocumentProcessor>`, failing fast on duplicates or missing types at startup. Adding a type means adding one class. With sealed types in Java 17+, you can also make the compiler check exhaustiveness.
</details>

## Traps

- Field injection everywhere.
- Mutable state in singleton beans.
- `@Transactional` on private methods or self-calls.
- Slow remote calls inside transactions.
- Relying on AFTER_COMMIT events for must-deliver side effects.
- Using the default unbounded `@Async` executor.
- `@PostConstruct` doing transactional work.
