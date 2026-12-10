# Authentication, authorisation, fault tolerance and scalability
<!-- day: 19 | short: Auth and fault tolerance -->

Two topics that interviewers love to probe at the end of a design: "**How do users log in, and how do you make sure they only see their own data?**" and "**What happens when a part of this fails, and how does it grow 10×?**". Neither needs exotic knowledge. They need a clear vocabulary and a few standard patterns, explained with reasons.

## Part 1: authentication and authorisation

> **Story** — A hotel. At the front desk you show your passport: that proves **who you are** (authentication). You get a key card. The card opens **your room and the gym, but not other rooms or the staff office** (authorisation). The card expires at checkout (token expiry), and if you lose it, the desk can cancel it (revocation). Every login system is this hotel.

| | Authentication (AuthN) | Authorisation (AuthZ) |
|---|---|---|
| Question | **Who are you?** | **What are you allowed to do?** |
| Happens | First | After authentication, on every request |
| Failure | 401 Unauthorized (really "unauthenticated") | 403 Forbidden |
| Examples | Password + MFA, SSO, API key, client certificate | Roles, permissions, ownership checks, policies |

### Sessions vs tokens

| | Server session (cookie) | Token (JWT) |
|---|---|---|
| What the client holds | A random session id in a cookie | A signed token containing claims (user id, roles, expiry) |
| Where the state lives | Server-side store (Redis, DB) | Inside the token; the server just checks the signature |
| Revoke instantly | Yes: delete the session | Hard: valid until it expires (use short expiry + refresh tokens, or a deny-list) |
| Scales across services | Every service needs the session store | Any service with the public key can verify it |
| Best for | Classic web apps | APIs, mobile apps, microservices |

**A JWT** has three parts: header, payload (claims such as `sub`, `exp`, `roles`) and signature. It's **signed, not encrypted**: anyone can read the payload, so never put secrets in it. Verify the signature, the expiry, the issuer and the audience on every request, and prefer asymmetric keys (RS256/ES256) so services only need the public key.

> **Rule of thumb** — Short-lived access tokens (5–15 minutes) plus a longer-lived **refresh token** that can be revoked. That gives stateless checks on every request and a way to cut someone off within minutes.

> **From your work** — portalBackEnd used Spring Security with JWT (jjwt), **5-minute tokens**, re-authentication, a rate-limited authenticate endpoint, input sanitising and a CSP header; rocketData used API keys plus JWT cached in Caffeine; nexus kept `auth_token` and `company_id` in session attributes the LLM never saw. That last one is a strong multi-tenant security story: tenant context never enters the model's prompt.

### OAuth 2.0 and OpenID Connect, without the jargon

- **OAuth 2.0** is about **delegated authorisation**: "let this app read my Google Calendar" without giving it your password. The app gets an **access token** with limited **scopes**.
- **OpenID Connect (OIDC)** adds **authentication** on top: an **ID token** that says who the user is. "Sign in with Google" is OIDC.

| Flow | Use for |
|---|---|
| **Authorization Code + PKCE** | Web and mobile apps with a user (the standard choice today) |
| **Client Credentials** | Service-to-service, no user involved |
| Device Code | TVs and CLIs without a browser |
| ~~Implicit~~, ~~Password~~ | Deprecated: don't propose them |

```seq
title: Sign in with an identity provider (Authorization Code + PKCE)
participants: Browser, App, IdP, API
Browser -> App: click "Sign in"
App --> Browser: redirect to IdP with a code challenge
Browser -> IdP: log in (+ MFA)
IdP --> Browser: redirect back with a one-time code
Browser -> App: the code
App -> IdP: exchange code + code verifier
IdP --> App: ID token + access token + refresh token
App -> API: request with the access token
note API: verify signature, expiry, audience, scopes
```

### Authorisation models

| Model | How it decides | Example |
|---|---|---|
| **RBAC** (role-based) | User has roles; roles have permissions | `admin`, `editor`, `viewer` |
| **ABAC** (attribute-based) | Rules on attributes of user, resource and context | "Managers can approve expenses under ₹1 lakh in their own department during work hours" |
| **ReBAC** (relationship-based) | Relationships in a graph | Google Docs: "editors of this folder can edit files in it" (Google Zanzibar) |
| Ownership checks | Resource's owner or tenant must match the caller | Every multi-tenant query: `WHERE tenant_id = :callerTenant` |

> **Trap** — The most common real-world security bug is **broken object-level authorisation** (number one on the OWASP API Security Top 10): `GET /invoices/123` checks that you're logged in, but not that invoice 123 is **yours**. Always check ownership or tenant on the server for every object, never trust an id from the client on its own.

### Where to enforce what

| Layer | Does |
|---|---|
| API gateway | Verify token signature and expiry, rate limit, coarse scope checks |
| Each service | Fine-grained authorisation: "can this user do this to this object?" |
| Database | Tenant filter in every query; optionally row-level security (PostgreSQL RLS) as a safety net |
| Service-to-service | mTLS (service identity) or client-credentials tokens; never "it's inside the VPC, so it's trusted" (zero trust) |

### Security basics to mention quickly

- Passwords: hash with **bcrypt, scrypt or Argon2**, never plain SHA; add MFA.
- Rate limit login and password reset; lock out or slow down after failures.
- Secrets in a secrets manager (AWS Secrets Manager, Vault, Key Vault), never in code or images.
- HTTPS everywhere; HSTS; secure, HttpOnly, SameSite cookies; CSRF protection for cookie sessions.

> **Say it** — "Authentication proves who you are; authorisation decides what you can do. For an API I'd use OIDC with an identity provider, short-lived JWT access tokens verified at the gateway, and refresh tokens that can be revoked. Authorisation is RBAC for coarse permissions plus an ownership or tenant check on every object in each service, because broken object-level authorisation is the most common API vulnerability."

## Part 2: fault tolerance

> **Story** — A recommendations service slows down. The product page calls it with no timeout, so each page request waits. Threads fill up, the product page stops responding, the gateway retries, the load triples, and the **whole site** goes down because of a feature nobody would miss for an hour. Fault tolerance is mostly about making sure **one small failure stays small**.

### The vocabulary

| Term | Meaning |
|---|---|
| **Availability** | % of time the system serves requests (99.9% ≈ 8.8 hours down a year; 99.99% ≈ 53 minutes) |
| **Reliability** | It does the **right thing** (no lost or wrong data), not just stays up |
| **Fault tolerance** | Keeps working (maybe degraded) when parts fail |
| **Resilience** | Recovers quickly after failure |
| **Redundancy** | Spare copies so there's no single point of failure |
| **RPO** | Recovery point objective: how much data you can afford to lose |
| **RTO** | Recovery time objective: how long you can be down |

> **From your work** — The silent data-loss bug you root-caused is a reliability story, not an availability one: the system stayed up and reported SUCCESS while skipping rows for 14 uploads across 6 companies. The fix was to make failures loud (record and surface errors instead of converting an exception to an empty list). Use it when asked "what's the difference between available and reliable?"

### The patterns, each with the failure it prevents

| Pattern | What it does | Prevents |
|---|---|---|
| **Timeouts** | Every remote call has a deadline | Threads waiting forever on a slow dependency |
| **Retries with exponential backoff + jitter** | Retry transient errors, spacing them out randomly | Giving up on a blip, without causing a synchronised retry storm |
| **Idempotency keys** | Retried requests have the same effect as one | Double charges and duplicate orders from retries |
| **Circuit breaker** | After many failures, stop calling for a while, then test with a few calls | Hammering a dying service; wasting your own threads |
| **Bulkhead** | Separate thread or connection pools per dependency | One slow dependency using up all your capacity |
| **Fallback / graceful degradation** | Return cached, default or partial data | A non-critical failure breaking the whole page |
| **Rate limiting and load shedding** | Reject excess traffic early (429 / 503) | Overload collapsing everything |
| **Queues for async work** | Buffer work between services | Spikes hitting the database directly |
| **Health checks and auto-replacement** | Remove unhealthy instances, start new ones | Traffic going to dead nodes |
| **Replication + failover** | Copies in other zones; promote on failure | Losing a node or zone |
| **Dead-letter queues** | Park messages that keep failing | One poison message blocking a queue |

> **Trap** — Retries without backoff, jitter and a limit turn a small outage into a big one: every client retries at the same moment and multiplies the load. Retry only **idempotent** operations (or ones with idempotency keys), cap the attempts, and use a **retry budget** (for example, retries may add at most 10% extra load).

> **From your work** — Your KEDA setup scaled on Kafka lag plus SQS depth: at a combined backlog of 3 or more, go to 7 pods, otherwise 1, with a 60-second scale-up and 300-second scale-down stabilisation. Explain *why* the scale-down is slower: jobs ran for hours, and scaling down too eagerly would interrupt work, so you also had the graceful drain guard and a long termination grace period.

### Redundancy at every level

| Level | Failure | Protection |
|---|---|---|
| Instance | A server crashes | Several instances behind a load balancer, health checks |
| Availability zone | A data centre loses power | Spread instances and database replicas across 2–3 AZs |
| Region | A whole region has an outage | Multi-region: active-passive (standby) or active-active (much harder) |
| Dependency | A third-party API is down | Timeouts, circuit breaker, fallback, a second provider |
| Data | Corruption, bad deploy, deleted table | Backups with point-in-time recovery, **tested restores** |
| Deploy | A bad release | Canary or blue-green deploys, feature flags, fast rollback |

> **In the wild** — Netflix built **Chaos Monkey** to randomly kill production instances during business hours, so engineers had to design services that survive instance loss as a matter of routine. The point wasn't the chaos; it was proving fault tolerance continuously instead of hoping it works on the bad day.

## Part 3: scalability

> **Analogy** — A restaurant getting busier. **Vertical scaling** is hiring a faster chef (works until there's no faster chef). **Horizontal scaling** is adding more chefs and stations (works far longer, but they need to coordinate). **Caching** is pre-making popular dishes. **Queues** are the order tickets that let the kitchen work at its own pace. **Sharding** is opening a second restaurant across town.

| Technique | Scales | Catch |
|---|---|---|
| Vertical (bigger machine) | Everything, simply | A ceiling and a single point of failure |
| **Stateless app servers** + load balancer | Request handling, horizontally | State must move to a DB, cache or token |
| Caching (CDN, Redis, in-process) | Reads | Staleness and invalidation |
| Read replicas | Database reads | Replication lag |
| Queues and async workers | Spiky or slow work | Eventual consistency; need idempotency |
| Partitioning / sharding | Writes and storage | Cross-shard queries and transactions |
| Autoscaling | Capacity follows demand | Scale-up delay; scale on the **right signal** (queue lag, not just CPU) |
| CDN and edge | Static and cacheable content, globally | Cache invalidation |

> **Rule of thumb** — Find the bottleneck first: usually the database, then a single-threaded or stateful component, then a downstream dependency. Remove state from app servers, cache reads, queue the writes you can, and shard only the data that must grow beyond one machine.

## Bad, good, great: "what happens if the payment provider is down?"

> **Bad** — "We retry until it works." Unbounded retries pile up and may charge twice.

> **Good** — Timeouts, a few retries with backoff and jitter, an idempotency key per payment so retries can't double-charge, and a circuit breaker that fails fast and shows "try again shortly".

> **Great** — All of that, plus: accept the order and move it to a **pending payment** state processed by a queue, so the checkout stays up; reconcile against the provider's records later to catch payments whose result was unknown; optionally fail over to a second provider for new payments; alert on the breaker opening and the pending queue growing; and run a game day to prove the fallback works.

> **Remember this** —
> - AuthN = who are you (401); AuthZ = what can you do (403).
> - Short-lived JWT access tokens + revocable refresh tokens; JWTs are signed, not encrypted.
> - OIDC = login; OAuth 2.0 = delegated access. Use Authorization Code + PKCE.
> - Check object ownership and tenant on every request (OWASP API #1).
> - Fault tolerance kit: timeouts, retries with backoff and jitter, idempotency, circuit breakers, bulkheads, fallbacks, load shedding, DLQs, multi-AZ.
> - Available ≠ reliable. Scale stateless servers horizontally, cache reads, queue writes, shard last.

> **30 seconds** — "For auth I'd use an identity provider with OIDC, short-lived JWTs verified at the gateway and refresh tokens we can revoke, with RBAC plus a tenant and ownership check on every object. For fault tolerance, every remote call gets a timeout, retries with backoff and jitter only for idempotent work, a circuit breaker and its own bulkhead, and non-critical features degrade instead of failing the page. For scale I keep servers stateless behind a load balancer, cache reads, push slow work onto queues and autoscale on queue lag, and shard the database only when writes outgrow one primary."

## Practice

<details class="q"><summary>A user is fired. Their JWT is valid for another 50 minutes. How do you cut them off now?</summary>

Shorter access tokens make this rare (5–15 minutes). To cut off immediately: revoke the refresh token at the identity provider and keep a small **deny-list** of revoked token ids (`jti`) or a "tokens issued before time T are invalid for user X" record in a fast store such as Redis, checked at the gateway. That reintroduces a little state, which is the price of instant revocation.
</details>

<details class="q"><summary>Where should authorisation live: the API gateway or each service?</summary>

Both, for different things. The gateway rejects unauthenticated requests and checks coarse scopes and rate limits. Each service makes the fine-grained decision ("can this user edit this document?"), because only it knows the resource's owner and state. A central policy engine (OPA, Cedar) can hold the rules while services enforce them.
</details>

<details class="q"><summary>Explain a circuit breaker's three states.</summary>

**Closed**: calls go through and failures are counted. When the failure rate passes a threshold, it goes **open**: calls fail immediately (or use a fallback) for a cooldown period. Then **half-open**: a few trial calls are allowed; if they succeed it closes again, otherwise it reopens. It protects both the failing service (no hammering) and the caller (no wasted threads).
</details>

<details class="q"><summary>What's the difference between availability and durability?</summary>

Availability is whether you can use the system right now; durability is whether data you saved is still there later. S3, for example, is designed for 99.999999999% durability but a lower availability target: a request might fail briefly, but the object isn't lost. A system can be up and still lose data (reliability problem), or be down with all data safe.
</details>

<details class="q"><summary>Your service autoscales on CPU, but a queue backlog still grows for hours. Why?</summary>

The workers are I/O-bound (waiting on a database or an LLM), so CPU stays low while work piles up. Scale on the signal that measures demand: queue depth or consumer lag (for example with KEDA), and check the downstream can take more parallel load, otherwise more workers just move the bottleneck.
</details>

## Traps

- Mixing up 401 and 403, or authentication and authorisation.
- Putting secrets in a JWT, or never checking `aud` and `exp`.
- Checking login but not ownership of the object.
- Retries without backoff, jitter, limits or idempotency.
- No timeouts on remote calls.
- Backups nobody has ever restored.
- Autoscaling on CPU for I/O-bound queue workers.

## Learn more

- [Backend engineering: APIs, auth](#23-backend), [Reliability](#12-reliability), [Spring Security in depth](#sb-06-security), [Core trade-offs](#sd-03-core-principles).
- OWASP API Security Top 10; the Google SRE book; Michael Nygard, *Release It!* (stability patterns).
