# Backend engineering: APIs, auth, concurrency and architecture style

## API gateways

### Understand
With many services, every one would otherwise need its own authentication, rate limiting, TLS, logging, CORS and routing. An **API gateway** is a single entry point that handles these cross-cutting concerns and routes to the right backend.

### What it does
Routing (path, host, version), authentication (JWT validation, API keys, OAuth introspection), rate limiting and quotas, request/response transformation, TLS termination, caching, request aggregation (the **backend-for-frontend** pattern: one gateway per client type), observability, canary routing.

**Options:** AWS API Gateway, Kong, Apigee, Envoy-based gateways, Spring Cloud Gateway, NGINX, and Kubernetes Gateway API implementations.

**Trade-offs:** a central component in the request path (make it HA, keep it thin), latency per hop, and the risk of business logic creeping in. **Gateway vs service mesh:** the gateway handles **north-south** traffic (clients → services); the mesh handles **east-west** (service → service).

## REST vs gRPC (vs GraphQL)

### Understand
- **REST:** resources over HTTP with standard verbs (`GET /orders/42`), usually JSON. Universal, human-readable, cacheable, works in every browser and tool.
- **gRPC:** remote procedure calls defined in **Protocol Buffers**, over **HTTP/2**, with generated clients and servers in many languages. Binary, fast, strongly typed, with streaming.
- **GraphQL:** a query language where clients ask for exactly the fields they need from a typed schema, through one endpoint.

### How gRPC works
- `.proto` file defines services and messages; `protoc` generates code.
- **Protobuf:** compact binary encoding with numbered fields, which also gives forward and backward compatibility (add fields with new numbers; never reuse numbers).
- **HTTP/2:** multiplexes many concurrent calls on one connection, header compression, flow control.
- Four call types: unary, server streaming, client streaming, bidirectional streaming.
- **Deadlines** propagate across calls; rich status codes; interceptors for auth and tracing.

### Compare

| | REST (JSON/HTTP) | gRPC | GraphQL |
|---|---|---|---|
| Contract | OpenAPI (optional) | `.proto` (required, code-gen) | Schema (required) |
| Payload | Text JSON, larger | Binary protobuf, ~3–10× smaller, faster to parse | JSON |
| Transport | HTTP/1.1 or 2 | HTTP/2 | HTTP |
| Streaming | Limited (SSE, WebSockets) | Native, bidirectional | Subscriptions |
| Browser support | Native | Needs gRPC-Web or a proxy | Native |
| Caching | HTTP caching (CDN, ETags) | Not HTTP-cacheable | Hard (single endpoint, POST) |
| Tooling and debugging | curl, browsers, everything | Special tools (grpcurl, Postman supports it) | GraphiQL, special tools |
| Load balancing | Easy (per request) | Needs L7 or client-side (long-lived connections) | Easy |
| Best for | Public APIs, browser clients, simple CRUD | Internal service-to-service, low latency, polyglot, streaming | Many client types needing different shapes of data, aggregating many sources |

### How to decide
> *"For public and browser-facing APIs I use REST: universal, cacheable, easy to debug. For high-volume internal calls between services, especially polyglot ones or where I need streaming and strict contracts, gRPC, which gives smaller payloads, HTTP/2 multiplexing and generated clients. GraphQL is worth it when many different clients need different views of the same data, typically a backend-for-frontend, at the cost of harder caching and query-cost control."*

> **From your work** — Your portalBackEnd exposed about 430 mostly POST **RPC-style REST** endpoints, documented contract-first as Bruno/OpenCollection collections, and streamed agent chat to the UI with **Server-Sent Events**. Be ready to discuss: *"RPC-style POST endpoints were pragmatic for complex filters, but they lose HTTP caching and idempotency semantics, so for a public API I'd design resource-oriented REST with idempotency keys on POSTs."*

### REST design details that get asked
- **Idempotency:** GET, PUT, DELETE are idempotent by definition; POST isn't, so support an `Idempotency-Key` header for creates and payments.
- **Pagination:** **cursor-based** (`?after=<opaque cursor>`) is stable and fast on large tables; offset pagination gets slow (`OFFSET 1000000` scans) and skips or duplicates rows when data changes.
- **Versioning:** URL (`/v2/…`), header, or additive evolution without versions (preferred where possible).
- **Status codes:** 200/201/202/204; 400 vs 422; 401 (not authenticated) vs 403 (not allowed); 404; 409 conflict; 429; 500/502/503/504.
- **Errors:** a consistent error body (RFC 9457 problem details).
- **Long operations:** 202 Accepted + status resource.

## Authentication and authorisation

### Understand
- **Authentication (authN):** who are you?
- **Authorisation (authZ):** what may you do? (RBAC by role, ABAC by attributes, ReBAC by relationships, as in Google Zanzibar / OpenFGA.)

### Sessions vs tokens
- **Server-side sessions:** a random session ID cookie; state in Redis. Easy to revoke; needs a shared store.
- **Self-contained tokens (JWT):** the token carries signed claims; any service can verify it without a lookup. Scales well; hard to revoke before expiry.

### JWT
- Structure: `header.payload.signature`, each base64url-encoded. Header has `alg` and `kid`; payload has claims (`sub`, `iss`, `aud`, `exp`, `iat`, scopes, roles).
- **Signed, not encrypted:** anyone can read the payload. Never put secrets in it.
- **Signing:** HS256 (shared secret: every verifier can also mint tokens) vs **RS256/ES256** (private key signs, public keys verify; publish via a **JWKS** endpoint, rotate with `kid`). Prefer asymmetric for multi-service systems.
- **Validation checklist:** signature with an allow-listed algorithm (reject `alg: none` and algorithm-confusion attacks), `exp` (with small clock skew), `iss`, `aud`, then scopes.
- **Revocation:** short-lived access tokens (5–15 minutes) plus **refresh tokens** (longer-lived, stored securely, **rotated** on every use with reuse detection), and a denylist for emergencies.
- **Storage in browsers:** `HttpOnly`, `Secure`, `SameSite` cookies are safer against XSS than `localStorage`; handle CSRF accordingly.

### OAuth 2.0 and OpenID Connect
- **OAuth 2.0** is **delegated authorisation**: a client gets an **access token** to call an API on behalf of a user (or itself), without handling the user's password.
- **OpenID Connect (OIDC)** adds **authentication** on top: an **ID token** (a JWT about the user) and a userinfo endpoint. "Log in with Google" is OIDC.
- **Roles:** resource owner (user), client (app), authorisation server (Okta, Auth0, Cognito, Keycloak), resource server (your API).
- **Flows:**
  - **Authorization Code + PKCE:** for web, mobile and single-page apps. The user logs in at the auth server, which redirects back with a short-lived code; the client exchanges code (+ PKCE verifier) for tokens. The standard.
  - **Client Credentials:** service-to-service, no user.
  - **Device Code:** TVs and CLIs.
  - **Refresh token** grant to renew access tokens.
  - **Implicit** and **password** grants are deprecated (OAuth 2.1 removes them).
- **Scopes** limit what a token can do; **audience** limits where it's valid.

### Service-to-service auth
mTLS (often via a mesh, with SPIFFE identities), OAuth client credentials with short-lived tokens, or cloud IAM (IRSA/Pod Identity, SigV4). Zero-trust: authenticate every call, even inside the network.

> **From your work** — portalBackEnd used Spring Security with JWT (jjwt), **5-minute tokens**, re-authentication, a rate-limited authenticate endpoint, input sanitising and a CSP header; rocketData used API keys plus JWT cached in Caffeine; nexus kept `auth_token` and `company_id` in session attributes the LLM never saw. That last one is a strong multi-tenant security story: tenant context never enters the model's prompt.

### Say it
> **30 seconds** — OAuth 2 is about delegated authorisation: an app gets an access token to call an API on a user's behalf without their password. OpenID Connect adds authentication with an ID token. For user-facing apps I use the authorization code flow with PKCE; for service-to-service, client credentials or mTLS. Access tokens are short-lived JWTs signed with asymmetric keys, so services verify them locally against the issuer's JWKS, and refresh tokens are rotated. The JWT checks I never skip are signature with a fixed algorithm, expiry, issuer and audience.

## Concurrency, multithreading and thread pools

### Understand
Concurrency is about **dealing with** many things at once (structure); parallelism is **doing** many things at once (execution on multiple cores). Backend services are mostly **I/O-bound** (waiting on databases and networks), so the main question is how to keep many requests in flight without wasting resources.

### Models
| Model | How | Examples | Trade-off |
|---|---|---|---|
| Thread per request | Each request holds an OS thread; blocking I/O | Classic Spring MVC on Tomcat | Simple code; threads are heavy (~1 MB stack), so thousands max |
| Event loop / async I/O | Few threads, non-blocking I/O, callbacks/futures | Node.js, Netty, Spring WebFlux, Python asyncio | Huge concurrency; blocking calls stall everything; harder code |
| **Virtual threads** (Java 21) | Cheap JVM-managed threads mounted on few carrier threads; blocking I/O unmounts them | Spring Boot 3.2+ with `spring.threads.virtual.enabled` | Thread-per-request simplicity at async scale; watch pinning (fixed in Java 24 for `synchronized`) and that downstream limits (DB pools) still apply |
| Goroutines / coroutines | Lightweight tasks scheduled by the runtime | Go, Kotlin | Similar benefits |

### Thread pools
- Why: creating threads is expensive and unbounded threads exhaust memory. Pools reuse a bounded set.
- **Java `ThreadPoolExecutor`** parameters: core size, max size, keep-alive, **work queue** (bounded!), **rejection policy** (`AbortPolicy` throws; `CallerRunsPolicy` runs in the caller, giving back-pressure; `DiscardPolicy`; `DiscardOldestPolicy`). Note: with an unbounded queue, the pool never grows beyond core size.
- **Sizing:**
  - CPU-bound: about the number of cores (maybe +1).
  - I/O-bound: `cores × (1 + wait time / compute time)`, then measure. A pool calling a database is also capped by the DB pool size: 200 threads sharing 20 connections just queue.
- **Bulkheads:** separate pools per downstream so one slow dependency can't consume every thread.
- **Monitor:** active threads, queue size, rejections, task wait time.

### Concurrency hazards
- **Race conditions:** check-then-act and read-modify-write on shared state. Fix: atomics (`AtomicLong`, CAS), locks, or avoid shared mutable state (immutability, confinement, message passing).
- **Visibility:** without synchronisation, one thread's write may not be seen by another (`volatile`, happens-before rules).
- **Deadlock:** circular waiting on locks. Prevent with a global lock order, timeouts (`tryLock`), fewer locks.
- **Livelock and starvation.**
- **Distributed races:** in-process locks don't work across pods; use DB constraints, optimistic locking or distributed locks.

### Java tools worth naming
`ConcurrentHashMap` (`computeIfAbsent` for atomic per-key init), `ReentrantLock` and `ReadWriteLock`, `Semaphore` (limit concurrency), `CountDownLatch`, `CompletableFuture` (fan-out/fan-in with `allOf`; always pass your own executor rather than the common pool), `ExecutorService`, structured concurrency (preview/incubating in recent Java).

> **From your work** — Your concurrency toolbox was broad: semaphores for Kafka back-pressure and SFTP jobs, per-key `ReentrantLock`s for per-(company, period) ranking, `ConcurrentHashMap`, `CompletableFuture` fan-out per emission category, a bounded async pool (core 20, max 40, queue 500, `CallerRunsPolicy`), a dedicated audit-freeze executor, a single-thread SFTP executor, and asyncio locks in Python (Atlas' coalesced reloads). Pick two and know them deeply: the semaphore-gated consumer and the per-key lock.

### Say it
> **2 minutes** — Most backend work is I/O-bound, so I size pools from how long threads wait, not from core count, and I always bound the queue and pick a rejection policy deliberately. `CallerRunsPolicy` is my default for internal work because it turns overload into back-pressure. I keep separate pools per dependency as bulkheads, and I remember the database pool is the real cap: more threads than connections only creates queueing. For shared state I prefer immutability or confinement, then atomics and concurrent collections, then locks with a consistent order. Across instances, in-memory locks are useless, so I use database constraints, optimistic locking or advisory locks. On Java 21 I'd consider virtual threads for blocking-I/O-heavy services: you get the simplicity of thread-per-request with far higher concurrency, as long as you still limit concurrency toward the database.

## Monolith vs microservices

### Compare

| | Monolith | Modular monolith | Microservices |
|---|---|---|---|
| Deploy unit | One | One, with enforced module boundaries | Many, independent |
| Team scaling | Hard beyond ~2–3 teams | Better | Teams own services end to end |
| Calls | In-process (fast, transactional) | In-process | Network (latency, failures, versioning) |
| Data | One database, joins and transactions | One database, schema per module | Database per service; sagas, eventual consistency |
| Scaling | Whole app | Whole app | Per service |
| Operations | Simple | Simple | Complex: CI/CD per service, observability, tracing, platform |
| Failure isolation | One bug can take down everything | Same | Better (with resilience patterns) |
| Best for | Early products, small teams, unclear domains | Most growing products | Large organisations, clear domain boundaries, different scaling or tech needs |

### How to decide
Microservices solve **organisational scaling** (many teams shipping independently) and **heterogeneous scaling** needs. They cost a lot in operational complexity and distributed-systems problems. Start with a well-modularised monolith; extract services along **bounded contexts** (domain-driven design) when a team, a scaling need, or a deployment cadence justifies it, using the **strangler fig** pattern (route specific functionality to the new service bit by bit behind a gateway).

**Distributed monolith warning signs:** services that must deploy together, chatty synchronous calls in long chains, a shared database, and one change touching five repos.

> **From your work** — Your architecture is a good honest example: **portalBackEnd was a Spring Boot monolith** (~430 endpoints, ~169K lines) with **separate services** where needs differed: EFF (Python ML, different runtime and scaling), carbon-ledger (SQS-driven LLM pipeline), nexus (agents on Bedrock AgentCore), rocketData (read API on its own deploy). That's "modular monolith plus extracted services for distinct runtime or scaling needs", a mature answer.

### Say it
> **30 seconds** — I'd start with a modular monolith unless there's a clear reason not to: in-process calls, one database with real transactions, one deploy. I'd split out a service when there's a real driver: a team that needs to ship independently, a part with very different scaling or runtime needs like an ML service, or a reliability boundary. Microservices trade code complexity for operational and distributed-systems complexity, so you need solid CI/CD, observability, and patterns like sagas and outboxes before they pay off.

## Scenarios

<details class="q"><summary>An endpoint calls five downstream services one after another and takes 2 seconds. Speed it up.</summary>

Map the dependencies: which calls depend on each other's results? Run the independent ones **in parallel** (`CompletableFuture.allOf` with a dedicated executor, or async I/O), with a timeout per call and an overall deadline. Cache stable responses. Remove calls that aren't needed for the response (move side effects to async events). Batch per-item calls (N+1 across services) into bulk endpoints. Consider a read model (CQRS) that precomputes the aggregate. Make optional data degrade gracefully (return partial results with a circuit breaker). Measure with tracing before and after.

</details>

<details class="q"><summary>Under load, the service's thread pool is exhausted and everything times out, though CPU is low.</summary>

Threads are blocked waiting, usually on a slow dependency or the database connection pool. Check thread dumps (what are threads waiting on?), pool wait time, downstream latency. Fixes: timeouts on all calls; bulkheads (separate pools per dependency); circuit breakers; right-size the DB pool vs thread count; reduce work per request; or move to virtual threads or async I/O if threads are simply too scarce for the I/O-bound workload, while still capping DB concurrency.

</details>

## Traps
- Putting sensitive data in JWT payloads ("it's encrypted" — it isn't).
- Long-lived JWTs without a revocation strategy.
- Using the implicit flow for new SPAs.
- Unbounded thread pool queues (memory and latency explode) or unbounded thread creation.
- `CompletableFuture` on the common ForkJoinPool for blocking I/O.
- Microservices sharing one database ("distributed monolith").
- gRPC behind an L4 load balancer.
