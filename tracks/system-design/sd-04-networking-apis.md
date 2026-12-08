# Networking and API design
<!-- day: 2 | short: Networking and APIs -->

You don't need to be a network engineer for system design, but you do need to explain what happens between a client and your servers, why HTTP/2 or gRPC helps, and how to design an API that's safe to retry and easy to evolve. This module covers the network path, the protocols, the API styles and API design rules.

## What happens when you type a URL

### Understand
The classic question tests whether you can trace a request through every layer. Keep it to the steps that matter for design.

```seq
title: From URL to response
participants: Browser, DNS resolver, CDN edge, Load balancer, App server
Browser -> DNS resolver: resolve shop.example.com
DNS resolver --> Browser: IP of nearest edge (GeoDNS / anycast)
Browser -> CDN edge: TCP + TLS handshake
Browser -> CDN edge: GET /product/42
note CDN edge: cache hit? return immediately
CDN edge -> Load balancer: cache miss: forward to origin
Load balancer -> App server: route to a healthy instance
App server --> Load balancer: 200 OK + Cache-Control
Load balancer --> CDN edge: response
CDN edge --> Browser: response (and cache it)
```

1. **DNS**: the browser asks a recursive resolver, which walks root → TLD → authoritative servers (with caching at every level, controlled by TTLs). GeoDNS or anycast can return the nearest edge.
2. **TCP handshake** (SYN, SYN-ACK, ACK): one round trip.
3. **TLS handshake**: TLS 1.3 adds one more round trip (zero on resumption).
4. **HTTP request** to a CDN edge or load balancer, which terminates TLS and forwards to a healthy server.
5. **The server** authenticates, runs business logic, reads caches and databases, and responds.

> **Rule of thumb** — Connection setup costs 2–3 round trips before the first byte. That's why connection reuse (keep-alive, HTTP/2), CDNs close to users, and TLS termination at the edge matter so much for latency.

## The layers that matter

| Layer (OSI) | What it does | Why you care in design |
|---|---|---|
| **L7 Application** | HTTP, gRPC, WebSocket, DNS | L7 load balancers route by path, header, cookie |
| **L4 Transport** | TCP, UDP, QUIC | L4 load balancers route by IP and port; faster, protocol-agnostic |
| **L3 Network** | IP addressing and routing | Anycast, VPCs, subnets, private IPs |
| L2/L1 | Links and physical | Rarely relevant in interviews |

### TCP vs UDP
| | TCP | UDP |
|---|---|---|
| Connection | Handshake, connection state | None |
| Delivery | Reliable, ordered, retransmits | Best effort, may lose or reorder |
| Flow and congestion control | Yes | No (application decides) |
| Head-of-line blocking | Yes: one lost packet stalls the stream | No |
| Use for | APIs, databases, file transfer | Video calls, gaming, DNS, metrics, QUIC |

### HTTP versions
| Version | Key idea | Limitation it fixed |
|---|---|---|
| **HTTP/1.1** | Text protocol, keep-alive connections | One request at a time per connection, so browsers open ~6 connections |
| **HTTP/2** | Binary, **multiplexed streams** on one connection, header compression, server push (now deprecated) | Application-level head-of-line blocking; still suffers TCP-level blocking |
| **HTTP/3** | HTTP over **QUIC** (UDP), independent streams, faster handshakes, connection migration across networks | TCP head-of-line blocking; slow handshakes on mobile |

### HTTPS and TLS
- TLS gives **confidentiality** (encryption), **integrity** (tamper detection) and **authentication** (certificates signed by a trusted CA).
- The handshake uses asymmetric crypto to agree a symmetric session key; the data then flows with fast symmetric encryption.
- **Where to terminate TLS:** at the CDN or load balancer (simple, offloads CPU), and re-encrypt inside the network if you need zero trust; **mTLS** between services authenticates both sides (often via a service mesh).

### Proxies
- **Forward proxy**: sits in front of **clients**, hides them from servers (corporate egress, content filtering).
- **Reverse proxy**: sits in front of **servers**, hides them from clients: TLS termination, load balancing, caching, compression, rate limiting (Nginx, Envoy, HAProxy, cloud load balancers).

### Checksums
A checksum (CRC32, MD5, SHA-256) detects corruption in transit or at rest. TCP has a weak 16-bit checksum; storage systems and object stores (S3 supports checksums on upload) add stronger end-to-end checks. Use them for file uploads and replication.

## API styles

### Compare
| | REST (JSON over HTTP) | gRPC | GraphQL |
|---|---|---|---|
| Model | Resources and HTTP verbs | Remote procedure calls defined in protobuf | One endpoint, client asks for exactly the fields it needs |
| Payload | JSON (text) | Protobuf (binary, compact) | JSON |
| Transport | HTTP/1.1 or 2 | HTTP/2 | HTTP |
| Streaming | Limited (SSE, chunked) | Client, server and bidirectional streaming | Subscriptions |
| Contract | OpenAPI (optional) | Strict, generated clients | Schema with types |
| Caching | Easy with HTTP caches and CDNs | Hard | Hard (POST, varying queries) |
| Best for | Public APIs, browser clients, simplicity | Internal service-to-service, low latency, polyglot | Many client types with varied data needs (mobile + web) |
| Pitfalls | Over- or under-fetching; chatty | Browser support needs a proxy; harder to debug | N+1 resolvers, expensive queries, complex rate limiting |

> **Rule of thumb** — REST for public and browser-facing APIs; gRPC between internal services when latency and contracts matter; GraphQL when many clients need different shapes of the same data. Mixing them is normal: GraphQL or a BFF at the edge, gRPC inside.

## Designing a good API

### Resources and verbs
```
GET    /v1/orders?status=open&limit=20&cursor=eyJpZCI6...   list (paginated)
POST   /v1/orders                     Idempotency-Key: 7f3c…   create
GET    /v1/orders/{id}                                         read
PATCH  /v1/orders/{id}                                         partial update
DELETE /v1/orders/{id}                                         delete
POST   /v1/orders/{id}/cancel                                  action that isn't CRUD
```

| Verb | Safe | Idempotent | Use |
|---|---|---|---|
| GET | Yes | Yes | Read |
| PUT | No | Yes | Replace whole resource |
| DELETE | No | Yes | Remove |
| PATCH | No | Not necessarily | Partial update |
| POST | No | **No** (make it idempotent with a key) | Create, actions |

### Status codes to use correctly
`200` OK · `201` Created · `202` Accepted (async processing) · `204` No Content · `400` bad input · `401` not authenticated · `403` not allowed · `404` not found · `409` conflict (version mismatch, duplicate) · `422` validation failed · `429` rate limited (with `Retry-After`) · `500` server bug · `502/503/504` upstream or overload problems.

### Pagination
| | Offset (`?page=5&size=20`) | Cursor / keyset (`?after=<last_id>`) |
|---|---|---|
| How | `LIMIT 20 OFFSET 80` | `WHERE (created_at, id) < (:ts, :id) ORDER BY … LIMIT 20` |
| Deep pages | Slow: the DB scans and discards all skipped rows | Fast: uses the index directly |
| Concurrent inserts | Items shift: duplicates or gaps | Stable |
| Jump to page N | Easy | Not possible |
| Use | Small admin tables | Feeds, timelines, any large or changing list |

### Idempotency
Retries are unavoidable (timeouts, mobile networks). Make creating and money-moving operations safe to retry:
1. The client generates an **`Idempotency-Key`** (a UUID) per logical operation.
2. The server stores `key → (request hash, status, response)` with a TTL (24 hours is common), atomically with the operation.
3. A retry with the same key returns the stored response; the same key with a different body returns `422`/`409`.

### Versioning and evolution
- Version in the path (`/v1/`) or a header; never break existing clients.
- **Additive changes** (new optional fields, new endpoints) don't need a new version. Removing or renaming fields does.
- Clients must ignore unknown fields; servers must tolerate missing optional ones (protobuf does this by design).

### Other essentials
- **Filtering, sorting, sparse fields:** `?status=open&sort=-created_at&fields=id,total`.
- **Errors** as a consistent body: `{ "error": { "code": "INSUFFICIENT_FUNDS", "message": "...", "request_id": "..." } }`.
- **Long operations:** return `202 Accepted` with a job URL (`/v1/jobs/{id}`) to poll, or a webhook on completion.
- **Optimistic concurrency:** `ETag` + `If-Match` header, return `412`/`409` on mismatch.
- **Rate limits** with `429` and `Retry-After` ([Rate limiting](#09-rate-limiting)).

## Authentication and authorisation

| Mechanism | How | Best for |
|---|---|---|
| **Session cookie** | Server stores session; browser sends an opaque ID | Server-rendered web apps; easy revocation |
| **JWT (bearer token)** | Signed token carries claims; any service can verify without a lookup | Stateless APIs and microservices; keep short-lived because revocation is hard |
| **OAuth 2.0 / OIDC** | Delegated authorisation via an identity provider; OIDC adds identity (ID token) | "Log in with Google", SSO, third-party access |
| **API keys** | Static secret per client | Server-to-server, partner APIs (rotate, scope) |
| **mTLS** | Both sides present certificates | Service-to-service zero trust |

```seq
title: OAuth 2.0 authorisation code flow with PKCE
participants: User, App, Auth server, API
User -> App: click "Sign in"
App -> Auth server: redirect with client_id, scope, code_challenge
User -> Auth server: log in and consent
Auth server --> App: redirect back with authorization code
App -> Auth server: exchange code + code_verifier
Auth server --> App: access token (short) + refresh token
App -> API: call with Authorization: Bearer token
API --> App: data (after verifying signature, expiry, scopes)
```

- **Authentication** = who you are; **authorisation** = what you may do (RBAC by role, ABAC by attributes, ownership checks by tenant).
- In multi-tenant systems, enforce the tenant from the token on every query, never from a request parameter.

> **From your work** — Your stack used Spring Security with JWT, API-key + JWT auth on the product-passport API, rate-limited auth endpoints, CSP and short-lived tokens. In the AI platform, tenant identity was passed as session attributes the model never sees. That's a strong "how do you enforce tenant isolation" answer.

## Say it

> **30 seconds** — A request goes through DNS, a TCP and TLS handshake, then a CDN or load balancer that terminates TLS and routes to a healthy server. Connection setup costs a few round trips, so reuse connections and terminate TLS close to users. For APIs I use REST for public and browser clients, gRPC between internal services, and GraphQL when many clients need different data shapes, and I make every create or payment call idempotent with an idempotency key.

> **2 minutes** — DNS resolves the name, often with GeoDNS or anycast picking the nearest edge. Then a TCP handshake and a TLS 1.3 handshake, which is why HTTP/2 multiplexing and keep-alive matter, and HTTP/3 over QUIC helps mobile clients by removing TCP head-of-line blocking and surviving network changes. A reverse proxy or load balancer terminates TLS, applies rate limits and routes at L7. For API design I model resources with correct verbs and status codes, use cursor pagination for anything large or changing, version only for breaking changes, and keep evolution additive. POST isn't idempotent, so clients send an idempotency key that the server stores atomically with the result and replays on retry. Long-running work returns 202 with a job resource or a webhook. For auth, short-lived JWTs or OAuth/OIDC at the edge, mTLS inside, and tenant checks taken from the token, never from the request.

## Scenarios

<details class="q"><summary>Mobile users on flaky networks complain that payments are sometimes charged twice. What's wrong and how do you fix it?</summary>

The client times out and retries a non-idempotent POST; the first request actually succeeded. Fix: the client generates an `Idempotency-Key` per payment attempt and reuses it on retry; the server records the key with the result in the same transaction as the charge (unique constraint), and returns the stored response for duplicates. Also pass the key to the payment provider (Stripe-style APIs support this), so the downstream charge is idempotent too.
</details>

<details class="q"><summary>An endpoint lists a user's 2 million events with `?page=N`. Deep pages take 10 seconds. Fix it.</summary>

Offset pagination makes the database read and discard N×size rows. Switch to keyset (cursor) pagination: `WHERE user_id = ? AND (created_at, id) < (?, ?) ORDER BY created_at DESC, id DESC LIMIT 50` with an index on `(user_id, created_at DESC, id DESC)`. Return an opaque cursor encoding the last `(created_at, id)`. Each page is now an index range scan, constant time regardless of depth. If users truly need "jump to page 500", offer search or date filters instead.
</details>

<details class="q"><summary>Should internal microservices talk REST or gRPC?</summary>

gRPC if latency, throughput and strict contracts matter: binary protobuf, HTTP/2 multiplexing, generated clients in every language, deadlines and streaming built in. REST if teams value simplicity, human-readable debugging, or many services are already HTTP/JSON. Either way, the bigger wins are timeouts, retries with backoff and idempotency, and backward-compatible schema evolution. Also consider whether the call should be asynchronous (events) rather than RPC at all.
</details>

## Traps

- Saying JWTs can be revoked easily. They can't without a deny-list or short expiry plus refresh tokens.
- Using offset pagination for feeds.
- Treating POST retries as safe.
- Breaking clients by renaming fields instead of adding new ones.
- Taking the tenant ID from a query parameter instead of the authenticated token.
