# Reactive Spring: WebFlux, Reactor and when (not) to use it
<!-- day: 2 | short: WebFlux and reactive -->

Senior candidates are expected to know what reactive programming is for, how WebFlux differs from MVC, the one rule you must never break (don't block the event loop), and how virtual threads changed the trade-off in 2023+. You don't need to have built a reactive service to answer well; you need to explain when you would and wouldn't.

## The problem reactive solves
- Thread-per-request (MVC on platform threads) ties up a thread for every in-flight request, including while it waits on I/O. Ten thousand concurrent slow calls need ten thousand threads (memory, context switching).
- Reactive (non-blocking) I/O uses a **small number of event-loop threads** (≈ cores). A request registers a callback and releases the thread while waiting; when data arrives, an event-loop thread continues the work.
- Plus **back-pressure**: consumers signal how much they can handle (`request(n)`), so fast producers can't overwhelm slow consumers.

```flow
title: MVC vs WebFlux threading
r1: Requests [client]
t: Tomcat pool\n200 threads, each waits [worker]
r2: Requests [client]
n: Netty event loops\n≈ CPU cores [worker]
d: Downstream I/O [ext]
r1 -> t : thread per request
t -> d : blocking call
r2 -> n : non-blocking
n -> d : callback when ready
```

## Reactor basics
- **`Mono<T>`:** 0 or 1 value (or error). **`Flux<T>`:** 0 to N values (or error), possibly infinite.
- **Nothing happens until you subscribe.** Building a pipeline is just describing it; WebFlux subscribes when it writes the response.
- Operators: `map` (sync transform), `flatMap` (async transform, concurrent, unordered), `concatMap` (async, sequential, ordered), `filter`, `zip` (combine), `switchIfEmpty`, `onErrorResume`/`onErrorReturn`, `retryWhen(Retry.backoff(…))`, `timeout`, `buffer`/`window`, `limitRate`.

```java
public Mono<ReportDto> report(long companyId) {
    Mono<Company> company = companyRepo.findById(companyId)                 // R2DBC: non-blocking
        .switchIfEmpty(Mono.error(new NotFoundException(companyId)));
    Flux<Factor> factors = factorClient.get().uri("/factors?company={id}", companyId)
        .retrieve().bodyToFlux(Factor.class)
        .timeout(Duration.ofSeconds(3))
        .retryWhen(Retry.backoff(2, Duration.ofMillis(200)).jitter(0.5));

    return Mono.zip(company, factors.collectList())
        .map(t -> ReportDto.of(t.getT1(), t.getT2()))
        .onErrorResume(TimeoutException.class, e -> Mono.just(ReportDto.degraded(companyId)));
}
```

### flatMap concurrency
`flux.flatMap(id -> client.fetch(id), 10)`: at most 10 in flight, results in completion order. `concatMap` for strict order (one at a time). `flatMapSequential` for concurrency with ordered output. Unbounded `flatMap` (default concurrency 256) can overwhelm a downstream service.

### Schedulers
- WebFlux handlers run on Netty event-loop threads. **Never block them** (`Thread.sleep`, JDBC, blocking HTTP clients, `block()`), or the whole server stalls with only a handful of threads.
- If you must call blocking code: `Mono.fromCallable(() -> blockingCall()).subscribeOn(Schedulers.boundedElastic())`, a bounded pool for blocking work.
- `publishOn` switches the thread for downstream operators; `subscribeOn` affects where the source subscribes.
- **BlockHound** detects blocking calls on non-blocking threads in tests.

### Errors and debugging
- Errors are signals that travel down the pipeline; handle them with `onErrorResume`/`onErrorMap`, never with try/catch around pipeline construction.
- Stack traces are hard to read (assembly vs execution); `Hooks.onOperatorDebug()` in development or the `checkpoint("name")` operator and Reactor's debug agent help.
- Context (security, tracing, tenant) flows through **Reactor `Context`**, not `ThreadLocal` (threads change mid-pipeline). Micrometer context-propagation bridges MDC and tracing.

## The reactive stack in Spring

| Layer | Blocking stack | Reactive stack |
|---|---|---|
| Server | Tomcat (Servlet) | Netty (default), or Servlet 3.1+ non-blocking |
| Web | Spring MVC | Spring WebFlux (annotated controllers or functional routes) |
| HTTP client | RestClient / RestTemplate | WebClient |
| SQL | JDBC, JPA | **R2DBC** (no JPA: no lazy loading, no persistence context) |
| NoSQL | Spring Data Mongo/Redis | Reactive Mongo, Reactive Redis (Lettuce) |
| Messaging | Spring Kafka | Reactor Kafka |
| Security | Spring Security (servlet) | Spring Security WebFlux (`SecurityWebFilterChain`) |

**Everything in the request path must be non-blocking** for WebFlux to pay off. One JDBC call on the event loop undoes the benefit. That's why mixing JPA with WebFlux is a classic mistake.

## Choosing: MVC, MVC + virtual threads, or WebFlux

| | MVC (platform threads) | MVC + virtual threads (Java 21, Boot 3.2+) | WebFlux |
|---|---|---|---|
| Code style | Simple, blocking | Simple, blocking | Operators, functional |
| Concurrency of waiting requests | Limited by threads (hundreds) | Very high | Very high |
| Ecosystem | Everything (JPA, JDBC) | Everything | Must be reactive end to end |
| Back-pressure | Bounded queues | Semaphores, explicit | Built into Reactive Streams |
| Debugging, onboarding | Easy | Easy | Harder |
| Best for | Most CRUD and business services | I/O-heavy services on modern Java | Streaming, gateways, very high fan-out, SSE/WebSocket at scale |

> **Rule of thumb** — In 2026, start with Spring MVC. On Java 21+, enable virtual threads when the service spends most of its time waiting on I/O. Choose WebFlux when you need streaming with back-pressure, are building an edge component like an API gateway (Spring Cloud Gateway is built on WebFlux), or already have an end-to-end reactive stack.

> **From your work** — Your platform is Spring MVC with JPA, blocking I/O and explicit concurrency control (semaphores, bounded executors, CompletableFuture fan-out), which is the right call for a data-heavy business application with a relational database at its core. If asked "why not WebFlux?", say: JPA and JDBC would block the event loop, the team's debugging cost would rise, and the throughput limit was the database, not threads. If asked what you'd do on Java 21, virtual threads would give most of the concurrency benefit with no rewrite.

## WebSockets and SSE
- **SSE** (`Flux<ServerSentEvent<T>>` in WebFlux, `SseEmitter` in MVC): server → client streams over HTTP, auto-reconnect, simple through proxies. Good for progress and notifications.
- **WebSockets** (`WebSocketHandler`, or STOMP over WebSocket with `@MessageMapping` in MVC): two-way. To scale across pods, broadcast through a broker (Redis pub/sub, Kafka) because each connection lives on one pod.

## Say it

> **30 seconds** — Reactive means non-blocking I/O on a few event-loop threads with back-pressure, using Reactor's Mono and Flux. It only pays off if the whole path is non-blocking, so WebFlux pairs with WebClient, R2DBC and reactive drivers, never JPA. Blocking the event loop is the cardinal sin. Today I default to Spring MVC, add virtual threads on Java 21 for I/O-heavy services, and choose WebFlux for streaming, gateways or very high fan-out.

> **2 minutes** — Thread-per-request wastes a thread for every request that's waiting on I/O. WebFlux runs on Netty with roughly one event-loop thread per core; requests register callbacks and release the thread while waiting, and Reactive Streams adds back-pressure so consumers control demand. In code that means Mono and Flux pipelines that do nothing until subscribed, flatMap with a concurrency limit for fan-out, timeout and retryWhen with backoff, and errors handled as signals. The catch is that every call in the path must be non-blocking: one JDBC call on the event loop stalls the server, so JPA doesn't fit and you move to R2DBC, with no lazy loading or persistence context. Context also flows through Reactor's Context instead of ThreadLocals. With virtual threads in Java 21, blocking MVC code gets most of the concurrency benefit without that cost, so for a typical data-heavy service with Postgres, like the ones I've built, I'd choose MVC with virtual threads, and keep WebFlux for gateways, streaming APIs and fan-out-heavy aggregators.

## Scenarios

<details class="q"><summary>A WebFlux service handles 50 requests/s fine but collapses at 200 with only 8 threads busy. What's likely wrong?</summary>

Something blocks the event loop: a JDBC call, a blocking SDK, `block()`, synchronous logging to a slow appender, or heavy CPU work. With ~8 event-loop threads, a few blocked calls stop all request processing. Find it with BlockHound in tests or thread dumps (event-loop threads stuck in blocking frames). Fix: use non-blocking clients, or offload blocking calls with `subscribeOn(Schedulers.boundedElastic())`, and move CPU-heavy work to a bounded parallel scheduler.
</details>

<details class="q"><summary>You call `Mono.just(repo.findById(id))` in a reactive controller. What's the problem?</summary>

`Mono.just` evaluates its argument immediately, on the calling thread, so the blocking repository call runs eagerly on the event loop at assembly time. Use `Mono.fromCallable(() -> repo.findById(id)).subscribeOn(Schedulers.boundedElastic())` if it must be blocking, or a reactive repository that returns `Mono` itself.
</details>

<details class="q"><summary>Your team wants to move a Spring MVC + JPA service to WebFlux "for performance". How do you respond?</summary>

Ask where the bottleneck is. If it's the database or downstream services, WebFlux won't help; it just changes how threads wait. Migrating means replacing JPA with R2DBC (losing lazy loading and the persistence context), rewriting code in operators, retraining the team and harder debugging. If thread count really is the limit, upgrading to Java 21 and enabling virtual threads gives most of the benefit with minimal code change. Keep WebFlux for parts that need streaming or back-pressure.
</details>

## Traps

- Blocking calls on event-loop threads.
- JPA in a WebFlux app.
- `Mono.just(blockingCall())`.
- Unbounded `flatMap` fan-out.
- ThreadLocal-based context in reactive code.
- Calling `block()` inside a reactive pipeline.
- Choosing WebFlux by default for CRUD services.
