# Microservices with Spring Boot and Spring Cloud
<!-- day: 6 | short: Spring Cloud microservices -->

"How would you split this into microservices, and what does Spring give you for it?" Spring Cloud provides building blocks for distributed systems: a gateway, configuration, service discovery, declarative clients, resilience, tracing and messaging abstractions. On Kubernetes, the platform already does some of these jobs, so a senior answer knows **which pieces you still need and which ones Kubernetes replaces**. The core track's [backend module](#23-backend) covers monolith vs microservices; this module is about building them with Spring.

## The landscape

```flow
title: A Spring microservices platform on Kubernetes
u: Clients [client]
gw: Spring Cloud Gateway\nauth, routing, rate limits [lb]
a: Orders service
b: Inventory service
c: Payments service
k: Kafka / SQS\n(events) [queue]
cfg: Config: ConfigMaps,\nSecrets (or Config Server) [store]
o: Tracing + metrics\n(OTel, Prometheus) [worker]
u -> gw
gw -> a
gw -> b
a -> c : HTTP (RestClient)
a --> k : OrderPlaced
k --> b
cfg --> a
a --> o
```

| Concern | Spring Cloud option | Kubernetes-native alternative |
|---|---|---|
| Edge routing, auth, rate limiting | **Spring Cloud Gateway** | Ingress controller, API gateway (Kong, AWS API Gateway), service mesh |
| Service discovery | Eureka, Consul | **Kubernetes Services + DNS** (`http://inventory:8080`) |
| Client-side load balancing | Spring Cloud LoadBalancer | kube-proxy / mesh |
| Central configuration | Spring Cloud Config Server | **ConfigMaps, Secrets**, external secrets operator |
| Declarative HTTP clients | OpenFeign | Spring's HTTP interfaces (`@HttpExchange`) with `RestClient` |
| Resilience | Spring Cloud Circuit Breaker + Resilience4j | Mesh retries/timeouts (Istio, Linkerd), plus app-level Resilience4j |
| Tracing | Micrometer Tracing + OpenTelemetry | Same, or mesh-generated spans |
| Messaging abstraction | Spring Cloud Stream (binders for Kafka, Rabbit) | Use Spring Kafka directly |

> **Rule of thumb** — On Kubernetes, use the platform for discovery, load balancing and configuration; use Spring for what lives inside the app: resilience around calls, tracing, declarative clients, and the gateway if you want routing logic in Java.

## Spring Cloud Gateway
- Built on WebFlux (non-blocking, Netty); a newer MVC variant exists. Routes match on predicates (path, host, header, method) and apply **filters** (rewrite path, add headers, strip prefixes, retry, circuit breaker, request rate limiter with Redis).

```yaml
spring:
  cloud:
    gateway:
      routes:
        - id: orders
          uri: http://orders:8080
          predicates: [ "Path=/api/orders/**" ]
          filters:
            - name: RequestRateLimiter
              args: { redis-rate-limiter.replenishRate: 50, redis-rate-limiter.burstCapacity: 100 }
            - name: CircuitBreaker
              args: { name: orders, fallbackUri: forward:/fallback/orders }
```
- Typical gateway responsibilities: TLS termination (or at the load balancer), **JWT validation** once at the edge (services still check authorisation), rate limiting per client, request IDs, CORS, routing and canary splits.
- Keep business logic out of the gateway; it becomes a bottleneck and a deployment coupling point.

## Declarative clients: HTTP interfaces and OpenFeign
```java
@HttpExchange("/api/v1/inventory")
interface InventoryClient {
    @GetExchange("/{sku}")
    StockLevel stock(@PathVariable String sku);
    @PostExchange("/reservations")
    Reservation reserve(@RequestBody ReserveRequest req);
}

@Bean
InventoryClient inventoryClient(RestClient.Builder b) {
    RestClient rc = b.baseUrl("http://inventory:8080").requestFactory(withTimeouts(2, 5)).build();
    return HttpServiceProxyFactory.builderFor(RestClientAdapter.create(rc)).build().createClient(InventoryClient.class);
}
```
- Spring 6 HTTP interfaces need no extra dependency; OpenFeign (Spring Cloud) is similar and widely used in existing code.
- Same rules as any client: explicit timeouts, retries only for idempotent calls, map errors explicitly, propagate trace and auth headers.

## Resilience4j in Spring Boot
```yaml
resilience4j:
  circuitbreaker:
    instances:
      inventory: { slidingWindowSize: 50, failureRateThreshold: 50, waitDurationInOpenState: 30s, slowCallDurationThreshold: 2s }
  retry:
    instances:
      inventory: { maxAttempts: 3, waitDuration: 200ms, enableExponentialBackoff: true, retryExceptions: [java.io.IOException] }
  bulkhead:
    instances:
      inventory: { maxConcurrentCalls: 20 }
  timelimiter:
    instances:
      inventory: { timeoutDuration: 3s }
```
- **Order of decorators** matters: Retry wraps CircuitBreaker wraps RateLimiter wraps TimeLimiter wraps Bulkhead (the default aspect order). Retries counted by the breaker can open it faster; know which you want.
- Expose state via Actuator (`/actuator/circuitbreakers`) and metrics; alert when breakers open.
- Fallbacks must be honest: a cached value marked as stale, a degraded response, or a clear error. Not silent empty data.

## Configuration across services
- **ConfigMaps and Secrets** mounted as env vars or files, with `spring.config.import=optional:configtree:/etc/config/` for file-based ones. Changes need a rollout (or Spring Cloud Kubernetes reload).
- **Spring Cloud Config Server** serves config from Git per application and profile, with refresh (`@RefreshScope`, `/actuator/refresh`, or Spring Cloud Bus to broadcast). Useful outside Kubernetes or for frequently changing config; another component to run and secure.
- **Feature flags** (Unleash, LaunchDarkly, a simple DB table with caching) for runtime toggles; don't overload configuration for this.

## Distributed tracing and correlation
- **Micrometer Tracing** (Boot 3; Spring Cloud Sleuth in Boot 2) with an OpenTelemetry or Brave bridge: creates spans for incoming HTTP requests, outgoing `RestClient`/`WebClient` calls, Kafka produce and consume, JDBC (with extra instrumentation), and propagates W3C `traceparent` headers.
- Trace IDs appear in logs via MDC automatically (`%X{traceId}`), so one ID links logs across services.
- Sample sensibly (e.g. 10% of normal traffic, 100% of errors via tail sampling in the collector).

## Events between services: Spring Cloud Stream vs Spring Kafka
- **Spring Cloud Stream** abstracts the broker behind functional beans (`Function<Order, Invoice>`, `Consumer<Event>`) and binders; switching brokers becomes configuration. Good for simple pipelines; the abstraction hides broker-specific controls (manual acks, partition-aware tuning).
- **Spring Kafka** directly gives full control and is the more common choice for complex consumers (see the [messaging module](#sb-07-messaging-batch-scheduling)).
- Event design: versioned schemas (Avro/Protobuf with a schema registry, or JSON with compatibility rules), events named in the past tense (`OrderPlaced`), carry IDs plus the data consumers need, and consumers tolerant of unknown fields.

## Data ownership and consistency
- **Database per service:** no shared tables; other services get data via APIs or events. Shared databases couple deployments and schemas.
- Cross-service workflows are **sagas** (choreographed with events or orchestrated by a coordinator), each step idempotent with a compensating action. Spring has no built-in saga framework in core; teams use a state machine in the orchestrating service, Temporal, or Camunda.
- **Outbox + CDC** for reliable event publication; **idempotent consumers** everywhere.
- Queries that need data from many services: API composition (gateway or BFF aggregates) or a read model built from events (CQRS).

## Contract testing
- Services evolve independently, so integration breaks show up late. **Consumer-driven contracts** (Pact, Spring Cloud Contract): consumers publish expectations; providers verify them in CI before deploying.
- Plus backward-compatible API changes, versioned endpoints and schema compatibility checks for events.

## When not to use microservices
- A small team, an unclear domain, or a product still finding its shape: a **modular monolith** (clear packages or modules with enforced boundaries, e.g. Spring Modulith, one deployable) gets most of the benefits with far less operational cost. Extract a service when it needs independent scaling, a different technology, or an independent release cadence.

> **From your work** — Your platform is a realistic hybrid you can describe confidently: a large Spring Boot monolith (about 430 endpoints, layered into controllers, services and DAOs, with modules like the accounting core, Scope 3 ingestion, LCA, SBTi, ESG and the supplier scorecard), plus separately deployed services where they needed different technology or scaling: the Python ML matching service (FastAPI), the Bedrock agent platform, the Scope 3 analyser worker on SQS, and the Spring Boot product-passport API. Communication mixes HTTP (the backend calls the matching service's batch endpoint and invokes agents, streaming SSE to the portal) and queues (Kafka/Event Hubs, SQS). That's a good answer to "monolith or microservices?": extract where the reasons are real.

## Say it

> **30 seconds** — On Kubernetes I let the platform handle discovery, load balancing and configuration through Services, ConfigMaps and Secrets. Inside services I use RestClient-based HTTP interfaces with timeouts, Resilience4j for circuit breakers, retries and bulkheads, and Micrometer Tracing with OpenTelemetry for end-to-end traces. Spring Cloud Gateway handles edge routing, JWT validation and rate limits. Each service owns its data; cross-service workflows are sagas with outbox-published events and idempotent consumers, and contract tests keep APIs compatible.

> **2 minutes** — I start by asking whether the system should be split at all; a modular monolith is often the right first step, and services are extracted when they need independent scaling, technology or release cadence, which is how our platform evolved: a large Spring Boot core plus a Python ML service, an agent platform and queue-driven workers. When services are justified, Kubernetes DNS replaces Eureka and ConfigMaps replace a config server in most cases. At the edge, Spring Cloud Gateway or a managed gateway validates tokens once, rate-limits per client with Redis and routes, with canary splits. Between services, synchronous calls use declarative HTTP interfaces over RestClient with explicit timeouts, wrapped in Resilience4j with honest fallbacks, and metrics on breaker state. Anything that changes state across services goes through events: outbox in the owning service's database, Kafka between services, idempotent consumers, and a saga with compensations for multi-step workflows. Micrometer Tracing propagates traceparent through HTTP and Kafka so logs and spans line up, and consumer-driven contract tests in CI catch breaking changes before deploy.

## Scenarios

<details class="q"><summary>Do you need Eureka on Kubernetes?</summary>

Usually not. Kubernetes Services give a stable DNS name and load-balance across healthy pods (using readiness probes), so `http://inventory:8080` is discovery. Eureka adds value mainly outside Kubernetes, in hybrid environments, or when you need client-side load-balancing features the platform doesn't give you. A service mesh adds mTLS, retries and traffic splitting at the platform level.
</details>

<details class="q"><summary>Order service calls inventory, which calls pricing; pricing gets slow and orders start failing. How do you contain it?</summary>

Timeouts at every hop, shorter as you go deeper (so callers don't time out after callees finish), circuit breakers on inventory→pricing and orders→inventory, bulkheads so slow pricing calls can't take all threads, and fallbacks (cached prices with a staleness flag, or degrade the feature). Avoid retry amplification by retrying at only one layer. Longer term, ask whether order placement should depend synchronously on pricing at all (cache prices locally, update by events).
</details>

<details class="q"><summary>Two services share one database "temporarily". What risks would you raise?</summary>

Schema changes by one team break the other; deployments become coupled; there's no clear owner of data or invariants; one service's heavy queries hurt the other; and the boundary never gets fixed. Mitigate with separate schemas and users, read-only access through views, or move the data behind an API or events owned by one service, with a plan and date to finish the split.
</details>

## Traps

- Microservices by default for a small team.
- Eureka and Config Server on Kubernetes without a reason.
- Business logic in the gateway.
- Synchronous call chains for every request.
- Shared databases.
- Retries at every layer.
- No contract tests.
- Publishing events inside DB transactions without an outbox.
