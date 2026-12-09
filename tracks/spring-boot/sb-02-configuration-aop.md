# Configuration classes, conditional beans and AOP in Spring Boot
<!-- day: 1 | short: Configuration and AOP -->

Once you know how Boot assembles an application, the next layer is shaping it yourself: `@Configuration` classes and their proxying, bean ordering and conditional beans, and writing your own aspects for cross-cutting concerns such as auditing, timing and tenancy. These are favourite "how would you…" questions because they reveal whether you understand the proxy model (the [Spring internals](#java-06-spring-core) module) well enough to use it.

## @Configuration and @Bean

```java
@Configuration(proxyBeanMethods = false)    // Boot's own configs use 'false' for faster startup
public class ExecutorConfig {

    @Bean
    ThreadPoolTaskExecutor asyncExecutor(AsyncProperties p) {
        ThreadPoolTaskExecutor ex = new ThreadPoolTaskExecutor();
        ex.setCorePoolSize(p.core());           // e.g. 20
        ex.setMaxPoolSize(p.max());             // 40
        ex.setQueueCapacity(p.queue());         // 500
        ex.setRejectedExecutionHandler(new ThreadPoolExecutor.CallerRunsPolicy());
        ex.setThreadNamePrefix("async-");
        ex.setTaskDecorator(new MdcTaskDecorator());   // carry logging context to async threads
        ex.setWaitForTasksToCompleteOnShutdown(true);
        ex.setAwaitTerminationSeconds(60);
        return ex;
    }
}
```

### Full vs lite mode
- `@Configuration` classes are **CGLIB-proxied by default** (`proxyBeanMethods = true`): calling one `@Bean` method from another returns the **same singleton** from the container, not a new object.
- With `proxyBeanMethods = false` ("lite" mode, also how `@Bean` methods in `@Component` classes behave), inter-bean method calls create **new instances**. Inject dependencies as method parameters instead, which works in both modes and is the recommended style.

### @Component vs @Bean
- `@Component` (and `@Service`, `@Repository`, `@Controller`): for your own classes, found by scanning.
- `@Bean`: for third-party classes you can't annotate, or when construction needs logic (choose an implementation, configure an executor).
- `@Repository` also enables exception translation (SQL exceptions → Spring's `DataAccessException` hierarchy).

### Importing and composing configuration
- `@Import(SomeConfig.class)` to compose configs explicitly; `@ImportAutoConfiguration` in tests.
- `@EnableXxx` annotations (`@EnableScheduling`, `@EnableAsync`, `@EnableCaching`, `@EnableKafka`) import configuration that registers post-processors.

## Conditional and ordered beans in your own code

```java
@Bean
@ConditionalOnProperty(name = "genai.client", havingValue = "bedrock")
LlmClient bedrockClient(BedrockRuntimeClient sdk) { return new BedrockLlmClient(sdk); }

@Bean
@ConditionalOnProperty(name = "genai.client", havingValue = "openai", matchIfMissing = true)
LlmClient openAiClient(OpenAiProperties p) { return new OpenAiLlmClient(p); }
```
- One interface, implementations chosen by configuration: switch providers per environment without code changes.
- `@Profile("local")` for dev-only beans; `@ConditionalOnMissingBean` in shared libraries so apps can override.
- **Ordering** of beans in collections: `@Order` or `Ordered` (filters, interceptors, handler lists).
- **Lazy beans:** `@Lazy` defers creation to first use (faster startup, but errors surface later); `spring.main.lazy-initialization=true` globally (good for dev, risky for prod because startup no longer validates wiring).

> **From your work** — Choosing an implementation by a config flag is exactly what your Python matching service does with its LLM client (OpenAI or Bedrock behind one interface, switched by `GENAI_CLIENT`). In Spring Boot it's two conditional beans, and the rest of the code depends only on the interface.

## Extension points (know they exist)

| Extension point | Runs | Used for |
|---|---|---|
| `EnvironmentPostProcessor` | Before the context exists | Add property sources (secrets, remote config) |
| `ApplicationContextInitializer` | Before refresh | Programmatic context setup, test containers in old setups |
| `BeanFactoryPostProcessor` / `BeanDefinitionRegistryPostProcessor` | After definitions load, before instantiation | Modify or register bean definitions dynamically |
| `BeanPostProcessor` | Around each bean's initialisation | Wrap beans in proxies, validate or decorate them |
| `SmartInitializingSingleton` | After all singletons are created | Cross-bean checks (e.g. validate a processor registry is complete) |
| `SmartLifecycle` | Start/stop in phases | Consumers, schedulers, graceful drain |
| `ApplicationListener` / `@EventListener` | On events | React to startup, refresh, custom events |

## AOP: aspects for cross-cutting concerns

### Vocabulary
- **Aspect:** a class holding cross-cutting logic. **Advice:** what runs (`@Before`, `@AfterReturning`, `@AfterThrowing`, `@After`, `@Around`). **Pointcut:** where it runs (an expression matching method executions). **Join point:** a specific method execution.
- Spring AOP is **proxy-based**: only calls through the proxy to public methods of Spring beans are advised. AspectJ weaving (compile- or load-time) can advise anything, including self-calls and private methods, at the cost of build complexity.

### Writing a custom annotation-driven aspect
```java
@Target(ElementType.METHOD) @Retention(RetentionPolicy.RUNTIME)
public @interface Audited { String action(); }

@Aspect
@Component
class AuditAspect {
    private final AuditRepository audit;
    private final CurrentUser currentUser;
    AuditAspect(AuditRepository audit, CurrentUser currentUser) { this.audit = audit; this.currentUser = currentUser; }

    @Around("@annotation(audited)")
    Object around(ProceedingJoinPoint pjp, Audited audited) throws Throwable {
        long start = System.nanoTime();
        try {
            Object result = pjp.proceed();
            audit.save(AuditEntry.success(audited.action(), currentUser.id(), argsSummary(pjp), elapsed(start)));
            return result;
        } catch (Throwable t) {
            audit.save(AuditEntry.failure(audited.action(), currentUser.id(), t.getClass().getSimpleName()));
            throw t;                                     // never swallow
        }
    }
}

@Service
class EmissionFactorAdminService {
    @Audited(action = "APPROVE_FACTOR")
    @Transactional
    public void approve(long changeId) { ... }
}
```
**Points interviewers probe:**
- **Ordering with other proxies:** if the audit write must be in the same transaction as the business change, the transaction advice must wrap the audit advice (set `@Order` on the aspect; transaction advice ordering via `@EnableTransactionManagement(order = …)`). If the audit must survive a rollback, write it with `REQUIRES_NEW` or after the transaction.
- **Rethrow** from `@Around`; swallowing changes the method's behaviour and breaks rollback.
- Keep aspects cheap; they run on every advised call.
- Don't put business logic in aspects; they're for concerns that are the same everywhere (auditing, metrics, tracing, tenancy checks, retries).
- Spring's own features are aspects: `@Transactional`, `@Cacheable`, `@Async`, `@Retryable`, `@PreAuthorize`, Micrometer's `@Timed`/`@Observed`.

> **From your work** — Your platform has maker-checker approval with history tables and audit logs, and audit sign-off snapshots. An `@Audited` aspect is a clean way to explain how you'd make auditing consistent across many endpoints without copy-pasting audit calls, and what you'd watch for (transaction ordering, rollback semantics).

### Filters vs interceptors vs aspects

| Mechanism | Sees | Use for |
|---|---|---|
| Servlet `Filter` | Raw HTTP request/response, before Spring MVC | Security, CORS, request logging, correlation IDs, compression |
| `HandlerInterceptor` | The chosen handler (controller method), before and after | Per-endpoint checks, timing by handler, locale |
| AOP aspect | Any Spring bean method | Business-level cross-cutting: auditing, metrics on services, retries |

## Say it

> **30 seconds** — I write configuration as @Configuration classes with dependencies passed as @Bean method parameters, use conditional beans to pick implementations by configuration, and @ConditionalOnMissingBean in shared code so apps can override. For cross-cutting concerns I write annotation-driven @Around aspects that always rethrow, and I order them deliberately relative to the transaction proxy. Filters handle raw HTTP, interceptors handle per-handler logic, aspects handle service-level concerns.

> **2 minutes** — Configuration classes are proxied by default so inter-bean calls return singletons, but I avoid relying on that by injecting dependencies as method parameters, which also lets me use proxyBeanMethods false for faster startup. When an interface has several implementations, like an LLM client for OpenAI or Bedrock, I register them with ConditionalOnProperty so environments switch by configuration. For cross-cutting concerns, the proxy model is both the tool and the constraint: an @Audited annotation with an @Around aspect gives consistent audit records across every approval endpoint, but it only sees calls through the proxy, so self-invocation isn't audited, and I decide explicitly whether the audit write belongs inside the business transaction or must survive its rollback. I keep aspects small and generic, and for HTTP-level concerns like correlation IDs I use a filter instead.

## Scenarios

<details class="q"><summary>An @Around aspect on a service method stops working when the method is called from another method in the same class. Why?</summary>

Spring AOP is proxy-based. An internal call (`this.method()`) goes straight to the target object and never passes through the proxy, so no advice runs. Fix: move the advised method to another bean, call through an injected self-reference, or use AspectJ weaving if self-invocation must be advised.
</details>

<details class="q"><summary>Your audit aspect records "APPROVED" but the approval transaction later rolls back. How do you fix the inconsistency?</summary>

Decide what the audit means. If it records completed business changes, write it inside the same transaction (the transaction advice must wrap the audit advice, so a rollback also removes the audit row), or record it in an AFTER_COMMIT listener. If it records attempts (security audit), write it in `REQUIRES_NEW` and record the outcome (success or failure) explicitly.
</details>

<details class="q"><summary>When would you choose a servlet filter over a HandlerInterceptor or an aspect?</summary>

A filter when the concern applies to raw HTTP regardless of which controller handles it, including requests that never reach MVC (static resources, errors, security): correlation IDs, request logging, CORS, authentication. An interceptor when you need the resolved handler. An aspect when the concern is about service methods, independent of HTTP (also triggered by Kafka listeners or schedulers).
</details>

## Traps

- Relying on `@Bean` inter-method calls in lite mode.
- Swallowing exceptions in `@Around` advice.
- Aspects with business logic.
- Assuming aspects apply to self-calls or private methods.
- Global lazy initialisation in production.
- Forgetting aspect order relative to `@Transactional`.
