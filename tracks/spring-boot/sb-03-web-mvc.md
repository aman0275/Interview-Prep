# Spring MVC in depth: request lifecycle, controllers, JSON, errors and HTTP clients
<!-- day: 2 | short: Spring MVC -->

"Walk me through what happens when a request hits your Spring Boot app" is a standard senior question. A strong answer names every hop (Tomcat thread, filter chain, `DispatcherServlet`, handler mapping, argument resolvers, message converters, exception resolvers) and knows where to plug in. This module also covers the parts of the web layer that cause production issues: Tomcat thread pools, JSON configuration, large uploads, streaming, and calling other services safely.

## The request lifecycle

```seq
title: An HTTP request through Spring MVC
participants: Tomcat, Filters, Dispatcher, Controller, Service
Tomcat -> Filters: worker thread from pool (max 200)
Filters -> Filters: security, CORS, logging, MDC
Filters -> Dispatcher: DispatcherServlet.doDispatch
Dispatcher -> Dispatcher: HandlerMapping finds method
Dispatcher -> Dispatcher: interceptors preHandle
Dispatcher -> Controller: args resolved + @Valid
Controller -> Service: business call (tx proxy)
Service --> Controller: result or exception
Controller --> Dispatcher: return value
Dispatcher -> Dispatcher: converter writes JSON
Dispatcher --> Tomcat: response; postHandle, afterCompletion
```

1. **Tomcat** accepts the connection (NIO connector) and hands the request to a worker thread from its pool (`server.tomcat.threads.max`, default 200).
2. **Servlet filters** run in order: Spring Security's `FilterChainProxy`, CORS, request logging, your correlation-ID filter.
3. **`DispatcherServlet`** (the front controller) asks its **`HandlerMapping`s** which handler matches (`RequestMappingHandlerMapping` for `@RequestMapping` methods).
4. **`HandlerInterceptor.preHandle`** runs.
5. The **`HandlerAdapter`** invokes the method: **`HandlerMethodArgumentResolver`s** build arguments (`@PathVariable`, `@RequestParam`, `@RequestBody` via an `HttpMessageConverter`, `@AuthenticationPrincipal`, `Pageable`), and `@Valid` triggers Bean Validation.
6. The controller calls services (through their transactional proxies).
7. The return value is handled by **`HandlerMethodReturnValueHandler`s**: `@ResponseBody`/`ResponseEntity` → an `HttpMessageConverter` chosen by content negotiation (Jackson for JSON).
8. Exceptions go to **`HandlerExceptionResolver`s**: `@ExceptionHandler` in the controller or a `@ControllerAdvice`, then `ResponseStatusException`, then defaults (Boot's `/error`).
9. `postHandle` / `afterCompletion` interceptors run; filters unwind; the thread returns to the pool.

**Where to plug in:** custom argument resolvers (e.g. resolve the current tenant from the token), message converters (CSV output), interceptors (per-handler timing), `@ControllerAdvice` (errors, global model attributes), `WebMvcConfigurer` (CORS, formatters, path matching).

## Controllers that hold up in production

```java
@RestController
@RequestMapping("/api/v1/companies/{companyId}/suppliers")
@Validated
class SupplierController {
    private final SupplierService service;
    SupplierController(SupplierService service) { this.service = service; }

    @GetMapping
    Page<SupplierSummary> list(@PathVariable long companyId,
                               @RequestParam(defaultValue = "") String q,
                               @PageableDefault(size = 50, sort = "name") Pageable page,
                               @AuthenticationPrincipal AppUser user) {
        user.requireCompany(companyId);                 // tenant check: never trust the path
        return service.search(companyId, q, page);      // DTO projection, not entities
    }

    @PatchMapping("/{id}")
    SupplierDto update(@PathVariable long companyId, @PathVariable long id,
                       @Valid @RequestBody UpdateSupplier req,
                       @RequestHeader(HttpHeaders.IF_MATCH) String etag) {
        return service.update(companyId, id, req, etag);   // optimistic concurrency via ETag/version
    }
}
```
- **Thin controllers:** HTTP mapping, validation, authorisation context; logic lives in services.
- **DTOs in and out** (records), never entities: no accidental lazy loading, no over-posting (a client setting fields it shouldn't), and a stable API when the schema changes.
- **Validation:** `@Valid` on bodies; `@Validated` on the class for `@RequestParam`/`@PathVariable` constraints; **validation groups** for create vs update rules; custom constraint annotations for domain checks (`@ValidUnit`).
- **Optimistic concurrency over HTTP:** return an `ETag` (the version), require `If-Match` on updates, respond 412 Precondition Failed on mismatch.
- **Idempotency** for POSTs clients retry (an `Idempotency-Key` header stored with the result).

### Error handling
- One `@RestControllerAdvice` mapping domain exceptions to statuses with **RFC 7807 problem details** (`ProblemDetail` in Boot 3; `spring.mvc.problemdetails.enabled=true` for built-in exceptions).
- Include a `traceId`; never return stack traces or SQL messages; log server errors once (at the boundary) with context.
- Map validation errors to field-level messages; 409 for state conflicts; 422 for business rule violations.

## JSON with Jackson
- Configure via `spring.jackson.*` or a `Jackson2ObjectMapperBuilderCustomizer`, not by replacing the `ObjectMapper`.
- Dates: `java.time` with ISO-8601 strings (`spring.jackson.serialization.write-dates-as-timestamps=false`), and always be explicit about **time zones** (store UTC, render in the user's zone).
- `FAIL_ON_UNKNOWN_PROPERTIES=false` for tolerant readers between services; strict for public input where typos should fail.
- Money as strings or integer minor units, not floating-point doubles.
- Large payloads: stream with `StreamingResponseBody` or write NDJSON; Jackson's streaming API (`JsonGenerator`) for huge exports.

> **From your work** — The timezone bug you fixed is a great web-layer anecdote: Postgres interpreted `UTC+5:30` as a POSIX zone where `+` means west of Greenwich, so the session clock was 11 hours off; the fix pinned the IANA zone `Asia/Kolkata`. The general rule you can state: use IANA zone IDs, store UTC, and convert at the edges.

## File uploads and large responses
- Multipart limits: `spring.servlet.multipart.max-file-size` and `max-request-size`; reject early.
- Don't load big uploads into memory: stream to object storage (or better, **presigned S3 URLs** so the client uploads directly), then process asynchronously and return 202 Accepted with a status URL.
- Long-running processing never runs on the request thread; the request records a job and a worker (queue consumer) does the work.
- For large downloads, redirect to a presigned URL rather than proxying bytes through the app.

> **From your work** — Your platform handles Excel templates, SFTP drops and supporting documents (PDFs and images for OCR), with S3 reads going through signed redirects and file processing done by queue-driven workers with semaphores. That's the pattern above: accept, store, enqueue, process asynchronously, expose status.

## Async and streaming in MVC
- Returning `Callable`, `DeferredResult` or `CompletableFuture` frees the Tomcat thread while work completes elsewhere (Servlet async). Useful for long-polling or waiting on events.
- `SseEmitter` for server-sent events (progress updates, notifications); `ResponseBodyEmitter` for streaming chunks.
- With **virtual threads** (`spring.threads.virtual.enabled=true`, Boot 3.2+), plain blocking controllers scale to many concurrent requests, which removes most reasons for servlet async.

## Tomcat and server tuning
- `server.tomcat.threads.max` (default 200): concurrent requests being processed. `server.tomcat.accept-count` (default 100): connections queued when all threads are busy. `server.tomcat.max-connections` (default 8,192 for NIO).
- More threads don't help when they all wait on a 20-connection database pool; size against the bottleneck (see [data access](#java-07-data-access)).
- `server.shutdown=graceful` lets in-flight requests finish on SIGTERM; combine with readiness turning false first.
- Compression (`server.compression.enabled`), HTTP/2 (`server.http2.enabled`), and request timeouts at the gateway or load balancer.

## Calling other services: HTTP clients

| Client | Style | Notes |
|---|---|---|
| `RestTemplate` | Blocking, template methods | In maintenance mode; fine in existing code |
| **`RestClient`** (Boot 3.2+) | Blocking, fluent | The modern default for blocking code; pairs well with virtual threads |
| `WebClient` | Non-blocking, reactive | For WebFlux or high-fan-out async calls |
| HTTP interfaces (`@HttpExchange`) / OpenFeign | Declarative interface | Less boilerplate; Feign via Spring Cloud |

```java
@Bean
RestClient factorClient(RestClient.Builder builder, FactorProperties p) {
    var factory = new JdkClientHttpRequestFactory(HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(2)).build());
    factory.setReadTimeout(Duration.ofSeconds(5));              // never rely on defaults
    return builder.baseUrl(p.url()).requestFactory(factory)
        .defaultHeader("Authorization", "Bearer " + p.token())
        .build();
}
```
- **Always set connect and read timeouts.** Use the auto-configured builder so tracing and metrics are applied.
- Batch calls where the API allows (one `/batchEmissionFactor` request instead of one call per row).
- Wrap with Resilience4j (timeouts, retries with jitter for idempotent calls, circuit breaker); map errors to domain exceptions explicitly; never turn failures into empty results.

## API documentation and versioning
- **springdoc-openapi** generates OpenAPI from controllers and Bean Validation annotations; publish it and use it for client generation and contract checks.
- Version in the path (`/api/v1`) for public APIs; evolve additively (new optional fields), deprecate with headers and timelines.

## Say it

> **30 seconds** — A request takes a Tomcat worker thread, passes through the servlet filters including Spring Security, reaches the DispatcherServlet, which finds the handler, runs interceptors, resolves and validates arguments, calls the controller, converts the return value with Jackson, and maps exceptions through ControllerAdvice. I keep controllers thin with DTOs, put errors in one problem-details format, push large files to object storage and async workers, and give every outbound HTTP client explicit timeouts and resilience.

> **2 minutes** — Tomcat's NIO connector accepts the connection and hands it to one of up to 200 worker threads. Filters run first, security, CORS, logging and the correlation ID in MDC, then the DispatcherServlet asks the handler mappings for the controller method, runs interceptors, and the handler adapter resolves arguments: path variables, the body through the Jackson message converter, the authenticated principal, a Pageable, with Bean Validation on anything marked @Valid. The controller delegates to a service through its transactional proxy and returns a DTO, which the return-value handler serialises. Exceptions go to a @RestControllerAdvice that returns problem details with a trace ID. In production the important parts are around that: tenant checks on every request, ETags or versions for concurrent edits, uploads that go to S3 and get processed by queue workers with a 202 and status URL, thread pools sized against the database pool rather than set high, graceful shutdown, and outbound RestClient or WebClient calls with explicit connect and read timeouts, retries only for idempotent calls, and circuit breakers.

## Scenarios

<details class="q"><summary>Under load, requests queue and time out, but CPU is low. Tomcat threads are all busy. What's happening?</summary>

The worker threads are blocked waiting: usually on the database pool (threads far outnumber connections), a slow downstream call without a timeout, or a lock. Thread dumps show where they wait. Raising `threads.max` makes it worse (more waiters). Fix the bottleneck: shorter transactions, faster queries, timeouts and circuit breakers on dependencies, bulkheads for slow endpoints, or async processing for long work. Virtual threads help only if the bottleneck is thread count, not the downstream resource.
</details>

<details class="q"><summary>A client can set `role=ADMIN` by adding it to a JSON update body. How did that happen and how do you prevent it?</summary>

Mass assignment / over-posting: the controller binds the request body directly into an entity (or a DTO with too many fields), and the service saves it. Use request DTOs that contain only the fields the client may change, map explicitly (MapStruct), enforce authorisation for sensitive fields in the service, and never bind entities from requests.
</details>

<details class="q"><summary>Users upload 200 MB Excel files and the pods run out of memory. Redesign the flow.</summary>

Stop buffering uploads in the app: issue a presigned S3 URL so the client uploads directly; the app receives a completion callback or the client confirms. Enqueue a processing job (SQS/Kafka) and return 202 with a job ID. A worker streams the file from S3 with a streaming parser (not loading the whole workbook), processes rows in batches, records progress and failures per row, and exposes status for polling or SSE. Limit concurrent jobs per pod with a semaphore.
</details>

## Traps

- Entities in request or response bodies.
- No tenant or ownership check because "the UI only shows their IDs".
- Replacing Boot's `ObjectMapper`.
- Default (infinite) HTTP client timeouts.
- Long work on request threads.
- Raising Tomcat threads to fix database waits.
- Stack traces in error responses.
