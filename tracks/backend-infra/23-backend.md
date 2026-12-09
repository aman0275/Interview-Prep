# Backend engineering: APIs, auth, concurrency and architecture style

## API gateways

### Understand
With many services, every one would otherwise need its own authentication, rate limiting, TLS, logging, CORS and routing. An **API gateway** is a single entry point that handles these cross-cutting concerns and routes to the right backend.

**The problem it solves, concretely.** Imagine 25 services, each exposed directly to the internet. Each team has to implement JWT validation (and get it right), rate limiting, CORS headers, TLS certificates and request logging. Some will do it slightly differently, one will forget, and clients have to know 25 hostnames. A gateway moves all of that into one well-tested place, gives clients one address, and lets services focus on business logic.

> **Analogy** — An API gateway is the reception desk of an office building. Visitors don't wander the corridors looking for the right team: reception checks their ID, signs them in, limits how many can enter at once, and directs them to the right floor. The teams upstairs trust that anyone reaching them has already been checked.

### What it does
Routing (path, host, version), authentication (JWT validation, API keys, OAuth introspection), rate limiting and quotas, request/response transformation, TLS termination, caching, request aggregation (the **backend-for-frontend** pattern: one gateway per client type), observability, canary routing.

```
                 ┌────────────────────── API gateway ──────────────────────┐
Mobile app ─┐    │ TLS → authN (JWT) → rate limit → route → log/trace      │ ──► orders-svc
Web SPA ────┼──► │ /orders/**  → orders   /payments/** → payments          │ ──► payments-svc
Partner ────┘    │ /v2/catalog/** → catalog (canary 5% → catalog-v2)       │ ──► catalog-svc
                 └─────────────────────────────────────────────────────────┘
```

**Backend-for-frontend (BFF).** A mobile app on a slow network wants one call that returns exactly the fields for a screen; a web app wants something different; partners want a stable versioned API. Rather than one gateway full of client-specific logic, each client type gets its own thin BFF that aggregates downstream calls into the shape that client needs.

**Options:** AWS API Gateway, Kong, Apigee, Envoy-based gateways, Spring Cloud Gateway, NGINX, and Kubernetes Gateway API implementations.

**Trade-offs:** a central component in the request path (make it HA, keep it thin), latency per hop, and the risk of business logic creeping in. **Gateway vs service mesh:** the gateway handles **north-south** traffic (clients → services); the mesh handles **east-west** (service → service).

**Common mistake:** letting the gateway become a "god service" with business rules, data joins and per-customer hacks. It then needs a deploy for every product change and becomes the bottleneck the gateway was meant to remove. Keep it to cross-cutting concerns.

## REST vs gRPC (vs GraphQL)

### Understand
- **REST:** resources over HTTP with standard verbs (`GET /orders/42`), usually JSON. Universal, human-readable, cacheable, works in every browser and tool.
- **gRPC:** remote procedure calls defined in **Protocol Buffers**, over **HTTP/2**, with generated clients and servers in many languages. Binary, fast, strongly typed, with streaming.
- **GraphQL:** a query language where clients ask for exactly the fields they need from a typed schema, through one endpoint.

**Why three styles exist.** REST grew out of how the web already worked (URLs, verbs, caching), so it's the universal default. gRPC came from Google's internal need for fast, typed calls between thousands of services in many languages, where JSON parsing and hand-written clients were a real cost. GraphQL came from Facebook's mobile apps, which needed different slices of the same data per screen and suffered from many round trips (under-fetching) or bloated responses (over-fetching).

### How gRPC works
- `.proto` file defines services and messages; `protoc` generates code.
- **Protobuf:** compact binary encoding with numbered fields, which also gives forward and backward compatibility (add fields with new numbers; never reuse numbers).
- **HTTP/2:** multiplexes many concurrent calls on one connection, header compression, flow control.
- Four call types: unary, server streaming, client streaming, bidirectional streaming.
- **Deadlines** propagate across calls; rich status codes; interceptors for auth and tracing.

```proto
syntax = "proto3";
service OrderService {
  rpc GetOrder (GetOrderRequest) returns (Order);                 // unary
  rpc WatchOrders (WatchRequest) returns (stream OrderEvent);     // server streaming
}
message GetOrderRequest { string order_id = 1; }
message Order {
  string id = 1;
  string status = 2;
  int64 total_cents = 3;
  // field 4 was removed: reserve it so nobody reuses the number
  reserved 4;
  string currency = 5;   // added later; old clients simply ignore it
}
```

**Why numbered fields give compatibility.** On the wire, protobuf writes "field 3, value 4599", not "total_cents: 4599". An old client receiving a message with a new field 5 skips the number it doesn't know; a new server receiving an old message without field 5 uses the default. Renaming a field is safe (names aren't on the wire); changing a field's number or type, or reusing a deleted number, silently corrupts data.

**Why gRPC needs special load balancing.** HTTP/2 keeps one long-lived connection and multiplexes all calls over it. An L4 (TCP) load balancer balances *connections*, so every call from a client goes to the same backend pod and new pods get no traffic. You need an L7 balancer that understands HTTP/2 (Envoy, a service mesh, an ALB with gRPC support) or client-side load balancing.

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

**GraphQL's production gotchas.** Because the client writes the query, one request can ask for deeply nested data (orders → items → product → reviews → author…) and trigger thousands of database calls. You need query depth and cost limits, persisted (allow-listed) queries for public clients, and **DataLoader**-style batching to avoid N+1 queries in resolvers. Errors return HTTP 200 with an `errors` array, so monitoring needs to look inside responses.

> **From your work** — Your portalBackEnd exposed about 430 mostly POST **RPC-style REST** endpoints, documented contract-first as Bruno/OpenCollection collections, and streamed agent chat to the UI with **Server-Sent Events**. Be ready to discuss: *"RPC-style POST endpoints were pragmatic for complex filters, but they lose HTTP caching and idempotency semantics, so for a public API I'd design resource-oriented REST with idempotency keys on POSTs."*

**SSE vs WebSockets vs long polling.** Server-Sent Events are a one-way stream from server to client over plain HTTP: simple, auto-reconnecting, works through most proxies, ideal for streaming LLM tokens or progress updates. WebSockets are two-way and better for chat or collaborative editing where the client also sends a stream. Long polling is the fallback when neither works. For "server pushes updates, client sends occasional requests", SSE plus normal POSTs is usually simplest.

### REST design details that get asked
- **Idempotency:** GET, PUT, DELETE are idempotent by definition; POST isn't, so support an `Idempotency-Key` header for creates and payments.
- **Pagination:** **cursor-based** (`?after=<opaque cursor>`) is stable and fast on large tables; offset pagination gets slow (`OFFSET 1000000` scans) and skips or duplicates rows when data changes.
- **Versioning:** URL (`/v2/…`), header, or additive evolution without versions (preferred where possible).
- **Status codes:** 200/201/202/204; 400 vs 422; 401 (not authenticated) vs 403 (not allowed); 404; 409 conflict; 429; 500/502/503/504.
- **Errors:** a consistent error body (RFC 9457 problem details).
- **Long operations:** 202 Accepted + status resource.

**How an idempotency key works internally.**

```
POST /payments   Idempotency-Key: 7f3c…   {amount: 500}
  1. INSERT INTO idempotency(key, status='in_progress', request_hash)  -- unique on key
       ├─ conflict & status=completed → return the stored response (no second charge)
       ├─ conflict & status=in_progress → 409 "still processing", client retries later
       └─ conflict & different request_hash → 422 (same key reused for a different request)
  2. charge the card, create the payment
  3. UPDATE idempotency SET status='completed', response=… WHERE key=…   (same transaction as step 2 where possible)
```

Keys expire after a window (for example 24 hours). Without this, a client that times out and retries can charge the customer twice.

**Cursor pagination, why it's better.** Offset pagination (`LIMIT 50 OFFSET 100000`) makes the database read and throw away 100,000 rows, and if a row is inserted while the user pages, they see a duplicate or miss one. A cursor encodes the last row's sort key (`created_at, id`), and the next page is `WHERE (created_at, id) < (:c, :id) ORDER BY created_at DESC, id DESC LIMIT 50`, which uses an index and is stable under inserts.

**Error body example (RFC 9457):**

```json
{ "type": "https://api.example.com/errors/insufficient-funds",
  "title": "Insufficient funds", "status": 422,
  "detail": "Balance 30.00 is less than 50.00", "instance": "/payments/abc", "trace_id": "4bf92f…" }
```

## Authentication and authorisation

### Understand
- **Authentication (authN):** who are you?
- **Authorisation (authZ):** what may you do? (RBAC by role, ABAC by attributes, ReBAC by relationships, as in Google Zanzibar / OpenFGA.)

> **Analogy** — Authentication is the passport check at the airport: proving you are who you say you are. Authorisation is the boarding pass: it decides which flight and seat you may use. A valid passport doesn't get you onto every plane.

**The three authorisation models with examples.** RBAC: "admins can delete reports" (simple, but roles multiply). ABAC: "users can edit reports where `report.tenant_id == user.tenant_id` and `report.status == draft`" (flexible rules on attributes). ReBAC: "you can view a document if you're a member of a team that is an editor of the folder containing it" (Google Drive-style sharing, modelled as a graph of relationships). Multi-tenant SaaS usually combines RBAC within a tenant plus a hard tenant-isolation check on every query.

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

```
eyJhbGciOiJSUzI1NiIsImtpZCI6ImsxIn0 . eyJzdWIiOiJ1LTQyIiwiYXVkIjoib3JkZXJzIiwiZXhwIjoxNzY1Mjc…} . SflKxw…
      header {"alg":"RS256","kid":"k1"}      payload {"sub":"u-42","aud":"orders","exp":…,"scope":"orders:read"}   signature
```

**How verification works step by step.** The service reads `kid` from the header, fetches (and caches) the issuer's public keys from its JWKS URL, checks the signature with the key for that `kid` using the algorithm *it* expects (not whatever the header claims), then checks `exp`, `iss` and `aud`, and finally whether the scopes allow this operation. No network call to the auth server is needed per request, which is why JWTs scale.

**Algorithm-confusion attack, in one line.** If a verifier trusts the header's `alg`, an attacker can set `alg: HS256` and sign the token with the server's *public* RSA key as the HMAC secret; a naive library then "verifies" it. Pinning the expected algorithm prevents it.

**Refresh-token rotation with reuse detection.** Each time the client uses a refresh token, the server issues a new one and invalidates the old. If an old token is ever presented again, someone has stolen it (the legitimate client already moved on), so the server revokes the whole token family and forces a fresh login.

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

```
Authorization Code + PKCE
 Browser/App                         Auth server (Okta/Cognito)              Your API
   │ 1. make code_verifier (random), code_challenge = SHA256(verifier)
   │ 2. redirect ─► /authorize?client_id&redirect_uri&scope&code_challenge
   │                                   user logs in, consents
   │ 3. ◄── redirect back with ?code=abc (short-lived, single use)
   │ 4. POST /token  code=abc + code_verifier ─►  checks SHA256(verifier)==challenge
   │ 5. ◄── access_token (+ id_token, refresh_token)
   │ 6. GET /orders  Authorization: Bearer <access_token> ───────────────────► verify JWT locally
```

**Why PKCE exists.** A mobile or single-page app can't keep a client secret (anyone can read the app's code). Without PKCE, a malicious app that intercepts the redirect could exchange the stolen `code` for tokens. With PKCE, only the app that created the random `code_verifier` can complete step 4, because the auth server checks it against the challenge sent in step 2.

### Service-to-service auth
mTLS (often via a mesh, with SPIFFE identities), OAuth client credentials with short-lived tokens, or cloud IAM (IRSA/Pod Identity, SigV4). Zero-trust: authenticate every call, even inside the network.

**User context across services.** When orders calls payments on behalf of a user, either forward the user's access token (simple, but payments then accepts a token whose audience is orders), or use **token exchange** (RFC 8693) to get a token scoped for payments that still says which user it's for. Never let an internal service trust a plain `X-User-Id` header that any caller could set.

> **From your work** — portalBackEnd used Spring Security with JWT (jjwt), **5-minute tokens**, re-authentication, a rate-limited authenticate endpoint, input sanitising and a CSP header; rocketData used API keys plus JWT cached in Caffeine; nexus kept `auth_token` and `company_id` in session attributes the LLM never saw. That last one is a strong multi-tenant security story: tenant context never enters the model's prompt.

### Say it
> **30 seconds** — OAuth 2 is about delegated authorisation: an app gets an access token to call an API on a user's behalf without their password. OpenID Connect adds authentication with an ID token. For user-facing apps I use the authorization code flow with PKCE; for service-to-service, client credentials or mTLS. Access tokens are short-lived JWTs signed with asymmetric keys, so services verify them locally against the issuer's JWKS, and refresh tokens are rotated. The JWT checks I never skip are signature with a fixed algorithm, expiry, issuer and audience.

<details class="q"><summary>Interview: how would you log a user out everywhere immediately if you use JWTs?</summary>

JWTs can't be "deleted" because services verify them locally. Options, usually combined: keep access tokens short-lived (5–15 minutes) so the exposure window is small; revoke the user's refresh tokens at the auth server so no new access tokens are issued; and for immediate effect, keep a small denylist of revoked token IDs (`jti`) or a per-user "tokens issued before T are invalid" timestamp in Redis that services (or the gateway) check. The gateway is the natural place for that check so every service doesn't need it.

**Follow-up: why not just use server-side sessions then?** For a single web app, sessions are often simpler and revocation is trivial. JWTs win when many services need to verify identity without calling a central store on every request. Many systems use both: a session cookie at the edge (BFF) and short-lived JWTs between the BFF and services.

</details>

<details class="q"><summary>Interview: where would you enforce multi-tenant isolation?</summary>

In layers. The tenant ID comes from the verified token, never from a request parameter. The service layer applies it to every query (a repository base class or Hibernate filter that always adds `tenant_id = :tenant`), and ideally the database enforces it too, with PostgreSQL row-level security policies keyed on a session variable. Tests specifically try to read another tenant's data. Caches and object storage keys include the tenant ID. For AI features, tenant context stays in server-side state and is never placed in the prompt, so prompt injection can't change it.

</details>

## Concurrency, multithreading and thread pools

### Understand
Concurrency is about **dealing with** many things at once (structure); parallelism is **doing** many things at once (execution on multiple cores). Backend services are mostly **I/O-bound** (waiting on databases and networks), so the main question is how to keep many requests in flight without wasting resources.

> **Analogy** — A restaurant with one chef who starts the pasta, then chops salad while the water boils, is concurrent. Three chefs cooking three dishes at the same moment is parallel. Most backend "cooking" is waiting for water to boil (the database, the network), so the trick is not to have a chef stand idle staring at the pot.

### Models
| Model | How | Examples | Trade-off |
|---|---|---|---|
| Thread per request | Each request holds an OS thread; blocking I/O | Classic Spring MVC on Tomcat | Simple code; threads are heavy (~1 MB stack), so thousands max |
| Event loop / async I/O | Few threads, non-blocking I/O, callbacks/futures | Node.js, Netty, Spring WebFlux, Python asyncio | Huge concurrency; blocking calls stall everything; harder code |
| **Virtual threads** (Java 21) | Cheap JVM-managed threads mounted on few carrier threads; blocking I/O unmounts them | Spring Boot 3.2+ with `spring.threads.virtual.enabled` | Thread-per-request simplicity at async scale; watch pinning (fixed in Java 24 for `synchronized`) and that downstream limits (DB pools) still apply |
| Goroutines / coroutines | Lightweight tasks scheduled by the runtime | Go, Kotlin | Similar benefits |

**How virtual threads work.** A virtual thread is a Java object, not an OS thread. When it makes a blocking call (JDBC, HTTP), the JVM saves its stack to the heap and frees the underlying "carrier" OS thread to run another virtual thread. When the I/O completes, it's mounted again on some carrier. So you can have a million virtual threads on a handful of OS threads, writing ordinary blocking code. **Pinning** happens when a virtual thread can't unmount (for example inside `synchronized` before Java 24, or native calls), which ties up a carrier.

**The event-loop trap.** In Node.js, Netty or asyncio, one thread serves thousands of connections by never waiting. A single blocking call (a synchronous file read, a CPU-heavy JSON parse, `time.sleep`) freezes every connection on that loop. Blocking work must be moved to a separate worker pool.

### Thread pools
- Why: creating threads is expensive and unbounded threads exhaust memory. Pools reuse a bounded set.
- **Java `ThreadPoolExecutor`** parameters: core size, max size, keep-alive, **work queue** (bounded!), **rejection policy** (`AbortPolicy` throws; `CallerRunsPolicy` runs in the caller, giving back-pressure; `DiscardPolicy`; `DiscardOldestPolicy`). Note: with an unbounded queue, the pool never grows beyond core size.
- **Sizing:**
  - CPU-bound: about the number of cores (maybe +1).
  - I/O-bound: `cores × (1 + wait time / compute time)`, then measure. A pool calling a database is also capped by the DB pool size: 200 threads sharing 20 connections just queue.
- **Bulkheads:** separate pools per downstream so one slow dependency can't consume every thread.
- **Monitor:** active threads, queue size, rejections, task wait time.

**The order a `ThreadPoolExecutor` actually uses (a classic gotcha).**

```
task arrives
  ├─ running threads < core?           → start a new thread
  ├─ else queue has space?             → put it in the queue        ← threads beyond core NOT created yet
  ├─ else running threads < max?       → start a new thread (up to max)
  └─ else                              → rejection policy (Abort / CallerRuns / Discard…)
```

So the pool only grows past core when the queue is *full*. With an unbounded `LinkedBlockingQueue`, it never grows, and "max size" is meaningless; the queue just grows until memory or latency blows up.

```java
ThreadPoolExecutor pool = new ThreadPoolExecutor(
    20, 40, 60, TimeUnit.SECONDS,
    new ArrayBlockingQueue<>(500),                  // bounded
    new ThreadFactoryBuilder().setNameFormat("report-%d").build(),
    new ThreadPoolExecutor.CallerRunsPolicy());     // overload → caller slows down (back-pressure)
```

**Worked sizing example.** A request spends 10 ms of CPU and 90 ms waiting on the database, on an 8-core machine. `8 × (1 + 90/10) = 80` threads keeps the CPUs busy. But if the HikariCP pool has 20 connections, only 20 of those 80 threads can be talking to the database at once; the other 60 wait for a connection. The real limit is the smallest pool on the path.

### Concurrency hazards
- **Race conditions:** check-then-act and read-modify-write on shared state. Fix: atomics (`AtomicLong`, CAS), locks, or avoid shared mutable state (immutability, confinement, message passing).
- **Visibility:** without synchronisation, one thread's write may not be seen by another (`volatile`, happens-before rules).
- **Deadlock:** circular waiting on locks. Prevent with a global lock order, timeouts (`tryLock`), fewer locks.
- **Livelock and starvation.**
- **Distributed races:** in-process locks don't work across pods; use DB constraints, optimistic locking or distributed locks.

**A race condition you can see.**

```java
// BROKEN: two threads both read 5, both write 6 → one increment lost
if (!cache.containsKey(k)) { cache.put(k, load(k)); }   // check-then-act: both may load
count = count + 1;                                         // read-modify-write

// FIXED
cache.computeIfAbsent(k, this::load);                      // atomic per key in ConcurrentHashMap
counter.incrementAndGet();                                 // AtomicLong uses CAS
```

**Deadlock, the classic shape.** Thread A locks account 1 then waits for account 2; thread B locks account 2 then waits for account 1. Neither can proceed. The fix is a global order: always lock the lower account ID first. The same thing happens in databases with row locks, which is why the database detects deadlocks and aborts one transaction, and why the application must retry.

**Distributed version of the same race.** Two pods both check "is this coupon unused?" and both redeem it. A JVM lock can't help because they're different JVMs. Use a database constraint (unique on `coupon_id` in redemptions), a conditional update (`UPDATE coupons SET used=true WHERE id=? AND used=false` and check rows affected), optimistic locking with a version column, or a distributed lock with a fencing token.

### Java tools worth naming
`ConcurrentHashMap` (`computeIfAbsent` for atomic per-key init), `ReentrantLock` and `ReadWriteLock`, `Semaphore` (limit concurrency), `CountDownLatch`, `CompletableFuture` (fan-out/fan-in with `allOf`; always pass your own executor rather than the common pool), `ExecutorService`, structured concurrency (preview/incubating in recent Java).

```java
// Fan-out to independent downstream calls with timeouts and a dedicated pool
var profile  = supplyAsync(() -> profiles.get(id), ioPool).orTimeout(300, MILLISECONDS);
var orders   = supplyAsync(() -> orderSvc.recent(id), ioPool).orTimeout(300, MILLISECONDS);
var loyalty  = supplyAsync(() -> loyaltySvc.points(id), ioPool)
                 .completeOnTimeout(Points.UNKNOWN, 200, MILLISECONDS);   // optional: degrade
return allOf(profile, orders, loyalty)
         .thenApply(v -> new Dashboard(profile.join(), orders.join(), loyalty.join()));
```

**Why not the common pool.** `CompletableFuture.supplyAsync` without an executor uses `ForkJoinPool.commonPool()`, sized to cores minus one and shared by the whole JVM (including parallel streams). Blocking I/O on it starves everything else that uses it.

> **From your work** — Your concurrency toolbox was broad: semaphores for Kafka back-pressure and SFTP jobs, per-key `ReentrantLock`s for per-(company, period) ranking, `ConcurrentHashMap`, `CompletableFuture` fan-out per emission category, a bounded async pool (core 20, max 40, queue 500, `CallerRunsPolicy`), a dedicated audit-freeze executor, a single-thread SFTP executor, and asyncio locks in Python (Atlas' coalesced reloads). Pick two and know them deeply: the semaphore-gated consumer and the per-key lock.

**The per-key lock pattern, explained.** You want ranking for (company A, March) to run one at a time, but (company A, March) and (company B, March) to run in parallel. One global lock would serialise everything. Instead keep a `ConcurrentHashMap<Key, ReentrantLock>` and `computeIfAbsent(key, k -> new ReentrantLock())`, then lock only that key's lock. Watch for: the map growing forever (evict idle locks or use a striped lock such as Guava's `Striped`), and that this only works within one JVM; across pods you need a database or distributed lock.

**The semaphore-gated consumer, explained.** A Kafka listener receives records faster than downstream can process them. A `Semaphore(n)` is acquired before submitting each record's work to a pool and released when the work finishes. When all n permits are in use, the listener thread blocks, which stops it polling, so Kafka naturally holds the backlog instead of the JVM's memory. Keep `max.poll.interval.ms` above the worst-case wait, or pause the partitions instead of blocking, so the consumer isn't kicked out of the group.

### Say it
> **2 minutes** — Most backend work is I/O-bound, so I size pools from how long threads wait, not from core count, and I always bound the queue and pick a rejection policy deliberately. `CallerRunsPolicy` is my default for internal work because it turns overload into back-pressure. I keep separate pools per dependency as bulkheads, and I remember the database pool is the real cap: more threads than connections only creates queueing. For shared state I prefer immutability or confinement, then atomics and concurrent collections, then locks with a consistent order. Across instances, in-memory locks are useless, so I use database constraints, optimistic locking or advisory locks. On Java 21 I'd consider virtual threads for blocking-I/O-heavy services: you get the simplicity of thread-per-request with far higher concurrency, as long as you still limit concurrency toward the database.

<details class="q"><summary>Interview: would you switch a Spring MVC service to virtual threads? What could go wrong?</summary>

For an I/O-heavy service with many concurrent requests blocked on HTTP or JDBC, yes: it's a one-line change in Spring Boot 3.2+ and removes the Tomcat thread cap as a limit. What can go wrong: the bottleneck moves downstream, so with 10,000 concurrent requests and a 20-connection DB pool you now have 9,980 virtual threads queued for connections (keep a semaphore or rate limit in front of scarce resources); `ThreadLocal`-heavy code creates a copy per virtual thread, which can use a lot of memory; pinning in `synchronized` blocks or native code on older JDKs reduces throughput; and CPU-bound work gains nothing. I'd load test before and after, watching connection-pool wait time and p99.

**Follow-up: virtual threads vs WebFlux?** Both give high concurrency for I/O-bound work. Virtual threads keep ordinary blocking code, stack traces and debugging; WebFlux gives explicit back-pressure and streaming operators but much harder code. For new blocking-style services I'd pick virtual threads; WebFlux still makes sense for streaming pipelines.

</details>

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

**What "modular" actually means in a modular monolith.** Each module (billing, catalog, reporting) has a public API (interfaces or application services) and hides everything else; other modules can't reach into its tables or internal classes. Tools such as Spring Modulith or ArchUnit tests enforce the boundaries in CI. Modules talk through those APIs or in-process events. This gives most of the design benefits of microservices, and if a module later needs to become a service, the seam is already there.

**Strangler fig, step by step.**

```
1. Gateway routes everything → monolith
2. Build new "invoicing" service; gateway routes /invoices/** → new service, rest → monolith
3. Data: new service owns its tables; sync from monolith via CDC/outbox during migration
4. Repeat for the next bounded context; monolith shrinks until it can be retired (or stays as the core)
```

**Distributed monolith warning signs:** services that must deploy together, chatty synchronous calls in long chains, a shared database, and one change touching five repos.

> **From your work** — Your architecture is a good honest example: **portalBackEnd was a Spring Boot monolith** (~430 endpoints, ~169K lines) with **separate services** where needs differed: EFF (Python ML, different runtime and scaling), carbon-ledger (SQS-driven LLM pipeline), nexus (agents on Bedrock AgentCore), rocketData (read API on its own deploy). That's "modular monolith plus extracted services for distinct runtime or scaling needs", a mature answer.

### Say it
> **30 seconds** — I'd start with a modular monolith unless there's a clear reason not to: in-process calls, one database with real transactions, one deploy. I'd split out a service when there's a real driver: a team that needs to ship independently, a part with very different scaling or runtime needs like an ML service, or a reliability boundary. Microservices trade code complexity for operational and distributed-systems complexity, so you need solid CI/CD, observability, and patterns like sagas and outboxes before they pay off.

<details class="q"><summary>Interview: how do you decide the boundaries when splitting a service out?</summary>

Follow the business domain, not technical layers. A good boundary is a bounded context: a part of the domain with its own language and rules (billing, catalog, fulfilment) that can own its data and change mostly on its own. Signals: data that's written mainly by one area, a team that already owns that area, and few synchronous calls needed to complete its work. Bad boundaries are "the user service" that every request calls synchronously, or splitting by layer (an "API service" and a "database service"). Before extracting, I'd look at the module's dependencies in the code and its tables' foreign keys: if half the monolith joins to its tables, it isn't ready to split.

**Follow-up: how do you handle data the new service needs from the monolith?** Ask for it through an API for live reads, or keep a local read-only copy fed by events (CDC or outbox) for data it needs often. Never let both write the same tables.

</details>

## Scenarios

<details class="q"><summary>An endpoint calls five downstream services one after another and takes 2 seconds. Speed it up.</summary>

Map the dependencies: which calls depend on each other's results? Run the independent ones **in parallel** (`CompletableFuture.allOf` with a dedicated executor, or async I/O), with a timeout per call and an overall deadline. Cache stable responses. Remove calls that aren't needed for the response (move side effects to async events). Batch per-item calls (N+1 across services) into bulk endpoints. Consider a read model (CQRS) that precomputes the aggregate. Make optional data degrade gracefully (return partial results with a circuit breaker). Measure with tracing before and after.

**Worked numbers.** Calls of 400, 300, 500, 400 and 400 ms in sequence take 2 s. If A must come first and B–E only need A's result, the time becomes 400 + max(300, 500, 400, 400) = 900 ms. Caching E (stable reference data) and moving D (sending an analytics event) to async drops it further. The slowest remaining parallel call now decides the latency, so that's where the next optimisation goes.

</details>

<details class="q"><summary>Under load, the service's thread pool is exhausted and everything times out, though CPU is low.</summary>

Threads are blocked waiting, usually on a slow dependency or the database connection pool. Check thread dumps (what are threads waiting on?), pool wait time, downstream latency. Fixes: timeouts on all calls; bulkheads (separate pools per dependency); circuit breakers; right-size the DB pool vs thread count; reduce work per request; or move to virtual threads or async I/O if threads are simply too scarce for the I/O-bound workload, while still capping DB concurrency.

**What the thread dump typically shows.** Hundreds of threads in `WAITING` on `HikariPool.getConnection` (database pool exhausted, often because of slow queries or a long transaction holding connections), or in `RUNNABLE` inside `SocketInputStream.read` on one downstream host (that dependency is slow and there's no timeout). Either way, the low CPU is the clue: the service isn't working hard, it's waiting.

</details>

<details class="q"><summary>Two pods occasionally process the same "send invoice" job and customers get two emails. Fix it.</summary>

This is a distributed race: both pods pick up the job before either marks it done. Make claiming atomic in the database: `UPDATE jobs SET status='running', owner=:pod WHERE id=:id AND status='pending'` and proceed only if one row was updated, or use `SELECT … FOR UPDATE SKIP LOCKED` to let each pod grab different rows. Make the side effect idempotent too: record `invoice_sent` with a unique key per invoice before or atomically with sending, or pass an idempotency key to the email provider. Also check why duplicates happen at all (a scheduler running on every replica instead of one leader, or a queue redelivering after a visibility timeout shorter than the processing time).

</details>

## Traps
- Putting sensitive data in JWT payloads ("it's encrypted" — it isn't).
- Long-lived JWTs without a revocation strategy.
- Using the implicit flow for new SPAs.
- Unbounded thread pool queues (memory and latency explode) or unbounded thread creation.
- `CompletableFuture` on the common ForkJoinPool for blocking I/O.
- Microservices sharing one database ("distributed monolith").
- gRPC behind an L4 load balancer.
- Trusting the JWT header's `alg` instead of pinning the algorithm.
- Trusting a tenant or user ID from a request parameter or header rather than the verified token.
- Expecting a `ThreadPoolExecutor` to grow to max size while using an unbounded queue.
- Fixing a cross-pod race with `synchronized`.
