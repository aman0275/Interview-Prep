# How services talk: networking and API design
<!-- day: 4 | short: Networking and APIs -->

Every box you draw is connected by arrows, and every arrow is a network call. Today you'll learn what actually happens along those arrows, why some protocols are faster than others, and how to design an API that's safe to retry and easy to change later. You don't need to be a network engineer. You need to explain the path, and make good choices about it.

We'll go in the order a request travels: from typing a URL, through the network layers, to the API itself, and finally who's allowed to call it.

## 1. The journey of one request

### The situation
A Shelfie user in Mumbai taps a bookshelf post. 300 ms later, it's on screen. In those 300 ms, the request found the right server out of millions on the internet, set up a secure connection, got past a load balancer and reached your code. "What happens when you type a URL?" is a classic interview question because it tests whether you can trace a request through every layer.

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

### Step by step
1. **DNS: find the address.** The browser asks a resolver, which walks root → top-level domain (`.com`) → the domain's own name servers, caching at every level for as long as the record's TTL allows. GeoDNS or anycast can hand back the *nearest* edge server.
2. **TCP handshake: open a connection.** SYN, SYN-ACK, ACK: one round trip.
3. **TLS handshake: make it secure.** TLS 1.3 adds one more round trip (zero when resuming a recent session).
4. **The HTTP request** reaches a CDN edge or load balancer, which decrypts it (terminates TLS) and forwards it to a healthy server.
5. **Your server** authenticates the user, runs the logic, reads caches and databases, and responds.

> **Analogy** — DNS is the phone book; the TCP handshake is dialling and hearing "hello?"; TLS is agreeing a secret code word before you talk; the HTTP request is finally asking your question. Each step is a round trip, and from Mumbai to Virginia a round trip is roughly 200 ms.

> **Rule of thumb** — Connection setup costs 2–3 round trips before the first byte. That's why connection reuse (keep-alive, HTTP/2), CDNs close to users, and terminating TLS at the edge matter so much for latency.

## 2. The layers, and why you care

You'll hear "L4" and "L7" constantly, especially about load balancers. Only three layers matter in design interviews:

| Layer (OSI) | What it does | Why you care in design |
|---|---|---|
| **L7 Application** | HTTP, gRPC, WebSocket, DNS | L7 load balancers can route by path, header or cookie (`/api/*` here, `/images/*` there) |
| **L4 Transport** | TCP, UDP, QUIC | L4 load balancers route by IP and port only: faster, work for any protocol |
| **L3 Network** | IP addressing and routing | Anycast, VPCs, subnets, private IPs |
| L2/L1 | Links and physical | Rarely relevant in interviews |

### TCP or UDP?

| | TCP | UDP |
|---|---|---|
| Connection | Handshake, connection state | None |
| Delivery | Reliable, ordered, retransmits lost packets | Best effort, may lose or reorder |
| Flow and congestion control | Yes | No (the application decides) |
| Head-of-line blocking | Yes: one lost packet stalls everything behind it | No |
| Use for | APIs, databases, file transfer | Video calls, gaming, DNS, metrics, QUIC |

> **Analogy** — TCP is registered post: every letter is tracked, delivered in order, and resent if lost, but one lost letter holds up all the ones after it. UDP is shouting across a room: fast, and if a word is lost you carry on. On a video call you'd rather skip a frame than freeze waiting for it.

### HTTP, version by version
Each version fixed the main pain of the one before:

| Version | Key idea | Pain it fixed |
|---|---|---|
| **HTTP/1.1** | Text protocol, keep-alive connections | — but only one request at a time per connection, so browsers open about 6 connections |
| **HTTP/2** | Binary, **many parallel streams on one connection**, header compression | Requests queuing behind each other; still stalls when TCP loses a packet |
| **HTTP/3** | HTTP over **QUIC** (built on UDP): independent streams, faster handshakes, survives switching from Wi-Fi to mobile data | TCP-level head-of-line blocking; slow handshakes on mobile |

> **In the wild** — Google developed QUIC to make its own services faster on unreliable mobile networks, and it was later standardised as the basis of HTTP/3. Today most major sites and CDNs support it. The practical lesson: mobile-heavy products benefit most, because they lose packets and switch networks constantly.

### HTTPS and TLS
- TLS gives **confidentiality** (encryption), **integrity** (tamper detection) and **authentication** (certificates signed by a trusted authority).
- The handshake uses slow asymmetric crypto once, to agree a key; the data then flows with fast symmetric encryption.
- **Where to terminate TLS:** at the CDN or load balancer (simple, offloads CPU), re-encrypting inside the network if you need zero trust. **mTLS** between services authenticates *both* sides, often via a service mesh.

### Proxies
- **Forward proxy:** sits in front of **clients** and hides them from servers (corporate internet access, content filtering).
- **Reverse proxy:** sits in front of **servers** and hides them from clients: TLS termination, load balancing, caching, compression, rate limiting (Nginx, Envoy, HAProxy, cloud load balancers). Tomorrow's module goes deeper.

### Checksums
A checksum (CRC32, MD5, SHA-256) detects corrupted data in transit or at rest. TCP's own checksum is weak (16 bits), so storage systems and object stores add stronger end-to-end checks (S3 supports checksums on upload). Use them for file uploads and replication.

## 3. Choosing an API style

### The situation
Shelfie now has a web app, an iPhone app, an Android app, and fifteen internal services calling each other. The mobile team complains that the feed endpoint sends 40 fields when they need 6, and they need three calls to build one screen. The backend team complains that internal JSON calls are slow and keep breaking when someone renames a field. Different callers, different needs.

### The three styles

| | REST (JSON over HTTP) | gRPC | GraphQL |
|---|---|---|---|
| Model | Resources and HTTP verbs | Remote procedure calls defined in protobuf | One endpoint; the client asks for exactly the fields it needs |
| Payload | JSON (text) | Protobuf (binary, compact) | JSON |
| Transport | HTTP/1.1 or 2 | HTTP/2 | HTTP |
| Streaming | Limited (SSE, chunked) | Client, server and two-way streaming | Subscriptions |
| Contract | OpenAPI (optional) | Strict, generated clients | Schema with types |
| Caching | Easy with HTTP caches and CDNs | Hard | Hard (POST, varying queries) |
| Best for | Public APIs, browser clients, simplicity | Internal service-to-service, low latency, many languages | Many client types with different data needs (mobile + web) |
| Pitfalls | Over- or under-fetching; chatty | Browsers need a proxy; harder to debug | N+1 resolvers, expensive queries, complex rate limiting |

> **In the wild** — Facebook built GraphQL for its mobile apps, where many small REST calls over slow networks hurt, and later open-sourced it. Google built gRPC from its internal RPC system for service-to-service traffic. Stripe's public API is a famously clean REST design. Each tool came from a specific pain, which is how you should justify choosing it.

> **Rule of thumb** — REST for public and browser-facing APIs; gRPC between internal services when latency and contracts matter; GraphQL (or a backend-for-frontend) when many clients need different shapes of the same data. Mixing is normal: GraphQL or a BFF at the edge, gRPC inside.

## 4. Designing a good API

A good API is predictable, safe to retry and easy to change without breaking anyone. Here are the rules, each tied to the problem it prevents.

### Resources and verbs
```http
GET    /v1/orders?status=open&limit=20&cursor=eyJpZCI6...   list (paginated)
POST   /v1/orders                     Idempotency-Key: 7f3c…   create
GET    /v1/orders/{id}                                         read
PATCH  /v1/orders/{id}                                         partial update
DELETE /v1/orders/{id}                                         delete
POST   /v1/orders/{id}/cancel                                  an action that isn't CRUD
```

| Verb | Safe (no side effects) | Idempotent (repeat = same result) | Use |
|---|---|---|---|
| GET | Yes | Yes | Read |
| PUT | No | Yes | Replace a whole resource |
| DELETE | No | Yes | Remove |
| PATCH | No | Not necessarily | Partial update |
| POST | No | **No** (make it idempotent with a key) | Create, actions |

### Status codes, used correctly
`200` OK · `201` Created · `202` Accepted (processing later) · `204` No Content · `400` bad input · `401` not authenticated · `403` not allowed · `404` not found · `409` conflict (version mismatch, duplicate) · `422` validation failed · `429` rate limited (with `Retry-After`) · `500` server bug · `502/503/504` upstream or overload problems.

### Pagination: the problem of page 5,000
A user scrolls far back in their activity history and the app freezes. The API uses `?page=5000`, and the database must read and throw away 100,000 rows to find page 5,000.

> **Bad** — **Return everything.** Fine for 20 rows; for 2 million it times out and runs the client out of memory.

> **Good** — **Offset pagination** (`LIMIT 20 OFFSET 80`). Easy and supports "jump to page N", but deep pages get slower and slower, and if new items arrive while you scroll, items shift and you see duplicates or gaps.

> **Great** — **Cursor (keyset) pagination.** Return an opaque cursor encoding the last item's sort key; the next query is `WHERE (created_at, id) < (:ts, :id) ORDER BY created_at DESC, id DESC LIMIT 20`. Every page is a fast index lookup, at any depth, and inserts don't shift anything. The cost: no jumping to page N.

| | Offset (`?page=5&size=20`) | Cursor / keyset (`?after=<last_id>`) |
|---|---|---|
| How | `LIMIT 20 OFFSET 80` | `WHERE (created_at, id) < (:ts, :id) ORDER BY … LIMIT 20` |
| Deep pages | Slow: scans and discards all skipped rows | Fast: uses the index directly |
| Concurrent inserts | Items shift: duplicates or gaps | Stable |
| Jump to page N | Easy | Not possible |
| Use | Small admin tables | Feeds, timelines, any large or changing list |

### Idempotency: the double-charge story
A user on a train taps "Pay". The request reaches the server and the payment succeeds, but the response is lost in a tunnel. The app times out and retries. Without protection, the user is charged twice. Retries are unavoidable on real networks, so operations that create things or move money must be **safe to repeat**:

1. The client generates an **`Idempotency-Key`** (a UUID) per logical operation, and reuses it on every retry.
2. The server stores `key → (request hash, status, response)` with a TTL (24 hours is common), **in the same transaction** as the operation itself.
3. A retry with the same key gets the stored response; the same key with a different body gets `422`/`409`.

```seq
title: A retried payment with an idempotency key
participants: App, Payments API, Database
App -> Payments API: POST /payments (Idempotency-Key: k1)
Payments API -> Database: insert key k1 + charge, one transaction
Payments API --> App: 201 (response lost in a tunnel)
App -> Payments API: retry POST /payments (Idempotency-Key: k1)
Payments API -> Database: key k1 exists
Payments API --> App: same 201 response, no second charge
```

> **In the wild** — Stripe popularised the `Idempotency-Key` header in its public API, and many payment and fintech APIs now copy the pattern. Naming it in an interview shows you've thought about real-world retries, not just happy paths.

### Changing an API without breaking anyone
- Put a version in the path (`/v1/`) or a header, and never break existing clients.
- **Additive changes** (new optional fields, new endpoints) don't need a new version. Removing or renaming fields does.
- Clients must ignore unknown fields; servers must tolerate missing optional ones (protobuf does this by design).

### Other essentials
- **Filtering, sorting, sparse fields:** `?status=open&sort=-created_at&fields=id,total`.
- **Errors** in one consistent shape: `{ "error": { "code": "INSUFFICIENT_FUNDS", "message": "...", "request_id": "..." } }`.
- **Long operations:** return `202 Accepted` with a job URL (`/v1/jobs/{id}`) to poll, or call a webhook when done.
- **Lost updates:** use optimistic concurrency with `ETag` + `If-Match`, and return `412`/`409` on a mismatch.
- **Rate limits** with `429` and `Retry-After` ([Rate limiting](#09-rate-limiting)).

## 5. Who's calling? Authentication and authorisation

Two different questions: **authentication** is *who are you?*; **authorisation** is *what may you do?* (by role, by attributes, by ownership of the tenant or record).

| Mechanism | How | Best for |
|---|---|---|
| **Session cookie** | The server stores the session; the browser sends an opaque ID | Server-rendered web apps; easy to revoke |
| **JWT (bearer token)** | A signed token carries claims; any service can verify it without a lookup | Stateless APIs and microservices; keep short-lived, because revocation is hard |
| **OAuth 2.0 / OIDC** | Delegated access via an identity provider; OIDC adds identity (an ID token) | "Log in with Google", SSO, third-party access |
| **API keys** | A static secret per client | Server-to-server, partner APIs (rotate, scope) |
| **mTLS** | Both sides present certificates | Service-to-service zero trust |

> **Analogy** — A JWT is a festival wristband: any gate can check it at a glance without phoning the box office, which is fast. But if someone's wristband should be cancelled, every gate still lets them in until it expires. That's why JWTs are kept short-lived.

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

In multi-tenant systems, always take the tenant from the **authenticated token** on every query, never from a request parameter the caller controls.

> **From your work** — Your stack used Spring Security with JWT, API-key + JWT auth on the product-passport API, rate-limited auth endpoints, CSP and short-lived tokens. In the AI platform, tenant identity was passed as session attributes the model never sees. That's a strong "how do you enforce tenant isolation" answer.

> **Remember this** — Setup costs round trips, so reuse connections and terminate TLS near users. REST outside, gRPC inside, GraphQL when clients differ. Cursor pagination for anything big. Every create and payment takes an idempotency key. Tenant comes from the token.

## Say it

> **30 seconds** — A request goes through DNS, a TCP and TLS handshake, then a CDN or load balancer that terminates TLS and routes to a healthy server. Setup costs a few round trips, so I reuse connections and terminate TLS close to users. For APIs I use REST for public and browser clients, gRPC between internal services, and GraphQL when many clients need different data shapes, and I make every create or payment call idempotent with an idempotency key.

> **2 minutes** — DNS resolves the name, often with GeoDNS or anycast picking the nearest edge. Then a TCP handshake and a TLS 1.3 handshake, which is why HTTP/2 multiplexing and keep-alive matter, and HTTP/3 over QUIC helps mobile clients by removing TCP head-of-line blocking and surviving network changes. A reverse proxy or load balancer terminates TLS, applies rate limits and routes at L7. For API design I model resources with correct verbs and status codes, use cursor pagination for anything large or changing, version only for breaking changes, and keep evolution additive. POST isn't idempotent, so clients send an idempotency key that the server stores atomically with the result and replays on retry. Long-running work returns 202 with a job resource or a webhook. For auth, short-lived JWTs or OAuth/OIDC at the edge, mTLS inside, and tenant checks taken from the token, never from the request.

## Practice

<details class="q"><summary>Mobile users on flaky networks complain that payments are sometimes charged twice. What's wrong and how do you fix it?</summary>

The client times out and retries a non-idempotent POST, but the first request actually succeeded. Fix: the client generates an `Idempotency-Key` per payment attempt and reuses it on retry; the server records the key with the result in the same transaction as the charge (unique constraint), and returns the stored response for duplicates. Also pass the key to the payment provider (Stripe-style APIs support this), so the downstream charge is idempotent too.
</details>

<details class="q"><summary>An endpoint lists a user's 2 million events with `?page=N`. Deep pages take 10 seconds. Fix it.</summary>

Offset pagination makes the database read and discard N×size rows. Switch to keyset (cursor) pagination: `WHERE user_id = ? AND (created_at, id) < (?, ?) ORDER BY created_at DESC, id DESC LIMIT 50` with an index on `(user_id, created_at DESC, id DESC)`. Return an opaque cursor encoding the last `(created_at, id)`. Each page is now an index range scan, constant time regardless of depth. If users truly need "jump to page 500", offer search or date filters instead.
</details>

<details class="q"><summary>Should internal microservices talk REST or gRPC?</summary>

gRPC if latency, throughput and strict contracts matter: binary protobuf, HTTP/2 multiplexing, generated clients in every language, deadlines and streaming built in. REST if teams value simplicity, human-readable debugging, or many services are already HTTP/JSON. Either way, the bigger wins are timeouts, retries with backoff and idempotency, and backward-compatible schema evolution. Also ask whether the call should be asynchronous (events) rather than RPC at all.
</details>

<details class="q"><summary>Walk me through what happens when I type a URL and press Enter. Keep it to two minutes.</summary>

DNS first: the browser asks a resolver, which uses cached answers or walks root, TLD and authoritative servers; GeoDNS or anycast can return the nearest edge. Then a TCP handshake and a TLS handshake (TLS 1.3 is one round trip), so a few round trips before any data. The browser sends the HTTP request to a CDN edge, which returns cached content or forwards to the origin's load balancer. The load balancer terminates TLS if the CDN didn't, picks a healthy server, and the server authenticates, runs the logic, reads caches and databases and responds with cache headers. Then the browser parses the HTML and fetches more resources, mostly from the CDN, reusing the same HTTP/2 connection. I'd mention where latency goes: round trips, so CDNs, connection reuse and HTTP/3 help.
</details>

<details class="q"><summary>Why are JWTs hard to revoke, and what do you do about it?</summary>

A JWT is verified by its signature alone; no service looks it up, so there's nothing central to delete. Fixes: keep access tokens short-lived (minutes) and use refresh tokens, which are stored server-side and can be revoked; keep a small deny-list of revoked token IDs (checked in a fast cache) for emergencies like a stolen token; and rotate signing keys if needed. For browser apps that need instant logout, server-side sessions are simpler.
</details>

## Traps

- Saying JWTs can be revoked easily. They can't without a deny-list or short expiry plus refresh tokens.
- Using offset pagination for feeds.
- Treating POST retries as safe.
- Breaking clients by renaming fields instead of adding new ones.
- Taking the tenant ID from a query parameter instead of the authenticated token.
