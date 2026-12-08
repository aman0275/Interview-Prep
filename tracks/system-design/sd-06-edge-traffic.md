# Load balancers, proxies, API gateways and CDNs
<!-- day: 3 | short: Edge and traffic -->

Everything between the user and your services is the **edge**: DNS, CDNs, load balancers, gateways. It decides latency for global users, protects you from overload and attacks, and lets you deploy without downtime. The core track covers load-balancing basics ([Scaling](#07-scaling)); this module goes further into algorithms, global traffic, gateways and CDNs.

## Load balancers

### Understand
A load balancer spreads requests across healthy backends, removes failed ones, and gives clients one stable address. It's also where you terminate TLS, enforce limits and drain instances during deploys.

### L4 vs L7
| | L4 (transport) | L7 (application) |
|---|---|---|
| Sees | IPs, ports, TCP/UDP | HTTP method, path, headers, cookies |
| Routing | Per connection | Per request (path-based, header-based, canary weights) |
| Speed | Very fast, low overhead | More CPU (parses HTTP, terminates TLS) |
| Features | Pass-through TLS, any protocol | TLS termination, retries, compression, auth, WAF |
| AWS | Network Load Balancer | Application Load Balancer |
| Use | WebSockets at huge scale, databases, non-HTTP, static IPs | Web APIs, microservice routing, canaries |

### Algorithms
| Algorithm | How | Good when | Weakness |
|---|---|---|---|
| **Round robin** | Next server in turn | Identical servers, similar requests | Ignores load |
| **Weighted round robin** | More turns for bigger servers | Mixed instance sizes, canaries (5% weight) | Static |
| **Least connections** | Fewest open connections | Long-lived connections (WebSockets), varied request times | Needs connection tracking |
| **Least response time** | Fastest recent responses | Heterogeneous backends | Can oscillate |
| **IP hash / sticky sessions** | Same client → same server | Legacy stateful apps | Uneven load; failover loses sessions |
| **Consistent hashing** | Hash request key onto a ring | Caches and sharded backends (same key → same node) | Needs virtual nodes for balance |
| **Power of two choices** | Pick two at random, send to the less loaded | Large fleets; near-optimal with little coordination | |

### Health checks and draining
- **Active checks**: the load balancer calls `/health` every few seconds; N failures remove the instance.
- **Passive checks (outlier detection)**: eject backends that return errors or time out on real traffic.
- Health endpoints should check what the instance needs to serve (not every dependency, or one database blip removes every instance at once).
- **Connection draining (deregistration delay)**: during deploys, stop sending new requests but let in-flight ones finish.

### Keeping the load balancer available
Managed load balancers are already redundant across zones. Self-managed ones run as an active-passive pair sharing a **virtual IP** (keepalived/VRRP) or several active nodes behind DNS or anycast.

## Global traffic management

```flow
title: Routing global users to the nearest healthy region
u1: Users in Europe [client]
u2: Users in Asia [client]
dns: GeoDNS / anycast\nhealth-checked [lb]
eu: EU region\nLB + services
ap: APAC region\nLB + services
u1 -> dns
u2 -> dns
dns -> eu : nearest healthy
dns -> ap : nearest healthy
eu <-> ap : async replication
```

- **DNS load balancing**: the DNS server returns different IPs (round robin, weighted, latency-based, geolocation). Simple, but clients and resolvers cache answers for the TTL, so failover takes minutes.
- **GeoDNS / latency-based routing** (Route 53, Cloudflare): send users to the nearest or fastest region; combine with health checks for regional failover.
- **Anycast**: the same IP is announced from many locations; internet routing (BGP) sends packets to the nearest one. Used by CDNs and DNS providers; failover is fast because routes withdraw automatically.
- **Global load balancers** (AWS Global Accelerator, Google Cloud's global LB): anycast entry points that forward over the provider's backbone to regional backends.

## Reverse proxies and API gateways

### What each does
| Component | Responsibilities | Examples |
|---|---|---|
| **Reverse proxy** | TLS termination, routing, compression, caching, buffering slow clients | Nginx, HAProxy, Envoy |
| **API gateway** | Everything above, plus authentication, rate limiting and quotas per client, request validation, API keys, request/response transformation, analytics, versioned routing | AWS API Gateway, Kong, Apigee, Spring Cloud Gateway |
| **Service mesh** | Service-to-service traffic inside the cluster: mTLS, retries, timeouts, circuit breaking, traffic splitting, telemetry, via sidecars or node proxies | Istio, Linkerd |
| **Backend for frontend (BFF)** | One gateway per client type (web, iOS, partner) shaping responses for it | A GraphQL or REST layer per app |

```flow
title: North-south vs east-west traffic
c: Clients [client]
gw: API gateway\nauth, quotas [lb]
a: Orders
b: Payments
d: Inventory
c -> gw : north-south
gw -> a
a -> b : east-west (mesh)
a -> d : east-west (mesh)
```

> **Rule of thumb** — Gateways handle **north-south** concerns (clients to services: auth, quotas, public contracts). The mesh handles **east-west** (service to service: mTLS, retries, telemetry). Don't put business logic in either.

### Gateway pitfalls
- It's a shared choke point: make it horizontally scalable and stateless (rate-limit counters in Redis), and keep its config in version control.
- Don't let it become a "god gateway" with business rules; that recreates a monolith with worse tooling.
- Watch the latency it adds, especially if it calls an auth service per request (validate JWTs locally instead).

## Content delivery networks (CDNs)

### Understand
A CDN is a globally distributed cache: hundreds of **edge locations** store copies of content close to users. It cuts latency (tens of ms instead of 100+), offloads origin servers, absorbs traffic spikes and DDoS attacks.

### How it works
```seq
title: Pull CDN request
participants: User, Edge (Mumbai), Regional cache, Origin (S3 / app)
User -> Edge (Mumbai): GET /img/cat.jpg
note Edge (Mumbai): miss
Edge (Mumbai) -> Regional cache: fetch
note Regional cache: miss
Regional cache -> Origin (S3 / app): fetch (only once per region)
Origin (S3 / app) --> Regional cache: 200 + Cache-Control: max-age=86400
Regional cache --> Edge (Mumbai): object
Edge (Mumbai) --> User: object (cached for the next user)
```

| | Pull CDN | Push CDN |
|---|---|---|
| How | Edges fetch from origin on the first miss, then cache by TTL | You upload content to the CDN ahead of time |
| Good for | Websites, APIs, user-generated content, most cases | Large, predictable files (game patches, video libraries) |
| Cost | Only popular content is stored | Pay to store everything everywhere |
| First request | Slower (miss) | Fast |

### Caching controls
- `Cache-Control: public, max-age=31536000, immutable` for **versioned** static assets (`app.3f9c1.js`): cache forever, change the file name to deploy.
- `Cache-Control: max-age=60, stale-while-revalidate=300` for semi-dynamic pages.
- `private` or `no-store` for personal data.
- **ETag / Last-Modified** let clients revalidate cheaply (`304 Not Modified`).
- **Invalidation**: purge by path or tag, but prefer versioned URLs; purges are slow to propagate and often rate-limited.
- **Cache key design**: include only what changes the response (path, a few headers); varying on cookies destroys hit rates.

### Beyond static files
- **Dynamic acceleration**: even uncacheable requests benefit from TLS termination at the edge and persistent backbone connections to origin.
- **Signed URLs / cookies** for private content (paid videos), with short expiry.
- **Edge compute** (CloudFront Functions, Cloudflare Workers): redirects, A/B bucketing, auth checks, header rewriting at the edge.
- **Origin shield**: one regional cache layer in front of origin so a global miss hits origin once, not from every edge.
- **Security**: WAF rules, bot management, DDoS absorption, rate limiting at the edge.

## Say it

> **30 seconds** — The edge is DNS, CDN, load balancers and gateways. Load balancers spread traffic over healthy instances: L4 for raw speed and long-lived connections, L7 for path routing, TLS termination and canaries. An API gateway adds auth, quotas and API management for clients, and a service mesh handles service-to-service concerns like mTLS and retries. A CDN caches content near users to cut latency and offload the origin.

> **2 minutes** — Global users first hit GeoDNS or anycast, which sends them to the nearest healthy region; DNS failover is limited by TTLs, anycast is faster. In the region, a load balancer terminates TLS and routes per request at L7, or per connection at L4 for WebSockets and non-HTTP. I pick the algorithm by traffic shape: round robin for uniform requests, least connections for long-lived connections, consistent hashing when the same key should hit the same backend, and power of two choices at large scale. Health checks remove failed instances and connection draining keeps deploys clean. The API gateway is where client-facing concerns live, like authentication, per-client quotas and validation, kept stateless and free of business logic. For CDNs I use pull mode for most content, versioned file names with long max-age for static assets, short TTLs with stale-while-revalidate for semi-dynamic pages, signed URLs for private media, and an origin shield so misses don't stampede the origin.

## Scenarios

<details class="q"><summary>After a deploy, one instance gets far more WebSocket connections than the others. Why, and how do you fix it?</summary>

Long-lived connections stay where they were made. Instances that were up during a reconnect wave took most connections; new instances get few, and round robin only balances new connections. Use least-connections balancing, cap connections per instance (reject over the cap so the client retries elsewhere), and rebalance slowly by asking a fraction of clients on hot instances to reconnect.
</details>

<details class="q"><summary>Your static site's hit ratio on the CDN is 20%. What do you check?</summary>

The cache key: are cookies, query strings or headers (like `User-Agent`) included, making every request unique? `Cache-Control` headers: is origin sending `no-cache` or `private`? TTLs too short? Are assets versioned so they can be cached for a long time? Is there an origin shield? Fix the key to include only what changes the response, send long TTLs for versioned assets, and normalise query strings.
</details>

<details class="q"><summary>Where would you enforce per-customer API rate limits: gateway, service or both?</summary>

At the gateway for coarse per-client quotas (requests per second per API key, before any work is done), with counters in a shared store like Redis so all gateway instances agree. In the service for business limits that need context (for example "max 5 exports per hour per tenant", or cost-based limits on expensive endpoints). Both return `429` with `Retry-After`. The load balancer or WAF handles abusive traffic before either.
</details>

## Traps

- Health checks that test every dependency, so one database blip removes every instance.
- Sticky sessions as a substitute for stateless design.
- Relying on DNS for fast failover with long TTLs.
- Purging the CDN on every deploy instead of versioning assets.
- Business logic in the API gateway.
