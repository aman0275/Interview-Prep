# The edge: load balancers, gateways and CDNs
<!-- day: 5 | short: Edge and traffic -->

Everything between the user and your services is called the **edge**: DNS, CDNs, load balancers and gateways. You met each of these briefly on Day 1. Today you'll see how they work, how to choose between their options, and what to say about them. The edge decides latency for users far away, protects you from overload and attacks, and lets you deploy without downtime.

The core track covers load-balancing basics ([Scaling](#07-scaling)). This module builds from one load balancer up to global traffic routing, then gateways, then CDNs.

## 1. Load balancers: one address, many servers

### The situation
Shelfie runs eight app servers. Two problems keep happening. Every deploy causes a burst of errors as servers restart mid-request. And when one server's disk fills up, a quarter of users get errors for twenty minutes until someone notices. A good load balancer fixes both.

### What it does
A load balancer gives clients **one stable address**, spreads requests across **healthy** backends, removes failed ones automatically, and lets servers leave gracefully during deploys. It's also a natural place to terminate TLS and enforce limits.

> **Analogy** — The host at a busy restaurant. Guests don't pick a table; the host seats them where there's room, skips the section whose waiter went home sick, and stops seating guests in a section that's closing while its last diners finish.

### L4 or L7?
Remember the layers from yesterday. A load balancer can work at either:

| | L4 (transport) | L7 (application) |
|---|---|---|
| Sees | IPs, ports, TCP/UDP | HTTP method, path, headers, cookies |
| Routing | Per connection | Per request (by path, by header, canary weights) |
| Speed | Very fast, low overhead | More CPU (parses HTTP, terminates TLS) |
| Features | Pass-through TLS, any protocol | TLS termination, retries, compression, auth, WAF |
| AWS | Network Load Balancer | Application Load Balancer |
| Use | WebSockets at huge scale, databases, non-HTTP, static IPs | Web APIs, microservice routing, canaries |

### Choosing where each request goes
Different traffic shapes need different algorithms. Start with the simplest that fits:

| Algorithm | How | Good when | Weakness |
|---|---|---|---|
| **Round robin** | Next server in turn | Identical servers, similar requests | Ignores how busy each server is |
| **Weighted round robin** | Bigger servers get more turns | Mixed instance sizes, canaries (5% weight) | Static |
| **Least connections** | Fewest open connections | Long-lived connections (WebSockets), varied request times | Needs connection tracking |
| **Least response time** | Fastest recent responses | Uneven backends | Can oscillate |
| **IP hash / sticky sessions** | Same client → same server | Legacy stateful apps | Uneven load; failover loses sessions |
| **Consistent hashing** | Hash a request key onto a ring | Caches and sharded backends (same key → same node) | Needs virtual nodes for balance |
| **Power of two choices** | Pick two at random, send to the less busy | Large fleets; near-optimal with almost no coordination | |

> **Analogy** — Power of two choices is how most people pick a supermarket queue: you don't survey all twenty tills, you glance at the two nearest and join the shorter one. Mathematically, that tiny bit of choice removes almost all of the worst-case pile-ups of picking at random.

> **In the wild** — Modern proxies use this idea directly: Envoy's least-request balancing samples a couple of hosts and picks the less loaded one, and NGINX offers a "random two" mode. You'll sound current if you mention it for large fleets.

### Health checks and draining
- **Active checks:** the load balancer calls `/health` every few seconds; a few failures in a row remove the instance.
- **Passive checks (outlier detection):** eject backends that return errors or time out on real traffic.
- **Check the right things.** A health endpoint should test what *this instance* needs to serve, not every dependency. If every instance checks the shared database, one database blip removes all of them at once and turns a small problem into a total outage.
- **Connection draining (deregistration delay):** during a deploy, stop sending new requests to the instance but let in-flight ones finish. That's the fix for Shelfie's deploy errors.

### Who balances the balancer?
Managed load balancers are already redundant across zones, which is why you draw one box. Self-managed ones run as an active-passive pair sharing a **virtual IP** (keepalived/VRRP), or as several active nodes behind DNS or anycast.

## 2. Global traffic: sending users to the nearest region

### The situation
Shelfie opens a second region in Singapore for its Asian users. Now there's a new question: how does a user in Jakarta end up in Singapore, and a user in Paris end up in Frankfurt? And if Singapore goes down, how do Jakarta users get moved?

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

### Four ways to do it
- **DNS load balancing:** the DNS server returns different IPs (round robin, weighted, by latency, by location). Simple, but clients and resolvers cache the answer for the TTL, so **failover takes minutes**.
- **GeoDNS / latency-based routing** (Route 53, Cloudflare): send users to the nearest or fastest region, with health checks for regional failover.
- **Anycast:** the *same* IP address is announced from many locations, and internet routing (BGP) delivers each packet to the nearest one. Failover is fast because a failed location simply stops announcing.
- **Global load balancers** (AWS Global Accelerator, Google Cloud's global LB): anycast entry points that carry traffic over the provider's private backbone to regional backends.

> **Analogy** — Anycast is like the emergency number. Everyone in the country dials the same three digits, and the phone network connects them to the nearest call centre. Nobody needs to know which centre that is, and if one closes, calls go to the next nearest.

> **In the wild** — Cloudflare runs its whole network on anycast: the same IP addresses are announced from hundreds of cities, so a user is automatically served by a nearby data centre, and a flood of attack traffic is spread across all of them instead of hitting one.

## 3. Gateways and meshes: one front door, one set of rules

### The situation
Shelfie now has twelve services. Each one checks login tokens slightly differently, two forgot rate limiting, and the mobile team has to know twelve hostnames. A security review finds one service that accepts expired tokens. You need a single front door.

### What each component does

| Component | Responsibilities | Examples |
|---|---|---|
| **Reverse proxy** | TLS termination, routing, compression, caching, buffering slow clients | Nginx, HAProxy, Envoy |
| **API gateway** | All of the above, plus authentication, per-client rate limits and quotas, request validation, API keys, request/response transformation, analytics, versioned routing | AWS API Gateway, Kong, Apigee, Spring Cloud Gateway |
| **Service mesh** | Service-to-service traffic inside the cluster: mTLS, retries, timeouts, circuit breaking, traffic splitting, telemetry, via sidecars or node proxies | Istio, Linkerd |
| **Backend for frontend (BFF)** | One gateway per client type (web, iOS, partner), shaping responses for it | A GraphQL or REST layer per app |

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

> **Analogy** — The API gateway is a building's reception desk: everyone coming in from outside signs in, shows ID and gets a visitor badge. The service mesh is the building's internal phone system: colleagues call each other directly, but every line is private and logged.

> **Rule of thumb** — Gateways handle **north-south** traffic (clients to services: auth, quotas, public contracts). The mesh handles **east-west** (service to service: mTLS, retries, telemetry). Keep business logic out of both.

### Gateway pitfalls
- It's a shared choke point: keep it horizontally scalable and stateless (rate-limit counters in Redis), with its config in version control.
- Don't let it become a "god gateway" full of business rules; that recreates a monolith with worse tooling.
- Watch the latency it adds, especially if it calls an auth service per request (validate JWTs locally instead).

## 4. CDNs: a copy of your content in every city

### The situation
Shelfie runs a "Bookshelf of the Year" contest, and the winning photo goes viral: 2 million views in an hour, from every continent. Without a CDN, every view crosses the world to your servers, which fall over. With a CDN, your origin serves the photo a handful of times, and edge servers near users serve the rest.

### What it is
A CDN is a globally distributed cache: hundreds of **edge locations** holding copies of content close to users. It cuts latency (tens of ms instead of 100+), takes load off your origin servers, and absorbs traffic spikes and DDoS attacks.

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

### Pull or push?

| | Pull CDN | Push CDN |
|---|---|---|
| How | Edges fetch from origin on the first miss, then cache by TTL | You upload content to the CDN in advance |
| Good for | Websites, APIs, user-generated content: most cases | Large, predictable files (game patches, video libraries) |
| Cost | Only popular content is stored | Pay to store everything everywhere |
| First request | Slower (a miss) | Fast |

### Telling the CDN what to cache
- `Cache-Control: public, max-age=31536000, immutable` for **versioned** static files (`app.3f9c1.js`): cache forever, and change the file name to deploy a new version.
- `Cache-Control: max-age=60, stale-while-revalidate=300` for semi-dynamic pages: serve a slightly old copy instantly while fetching a fresh one in the background.
- `private` or `no-store` for personal data.
- **ETag / Last-Modified** let clients check cheaply whether their copy is still good (`304 Not Modified`).
- **Invalidation:** you can purge by path or tag, but prefer versioned URLs; purges are slow to spread and often rate-limited.
- **Cache key design:** include only what changes the response (the path, a few headers). Varying on cookies makes every request unique and destroys the hit rate.

### More than static files
- **Dynamic acceleration:** even uncacheable API calls get faster, thanks to TLS termination at the edge and warm backbone connections to the origin.
- **Signed URLs or cookies** for private content (paid videos), with short expiry.
- **Edge compute** (CloudFront Functions, Cloudflare Workers): redirects, A/B bucketing, auth checks and header rewrites, run at the edge.
- **Origin shield:** one regional cache layer in front of the origin, so a global miss reaches the origin once, not once from every edge.
- **Security:** WAF rules, bot management, DDoS absorption and rate limiting at the edge.

> **Remember this** — L4 for speed and long connections, L7 for smart routing. Health checks test only the instance itself; drain before you deploy. Anycast for fast global failover, DNS when minutes are fine. Gateway for the outside world, mesh for the inside. Version your static files and cache them forever.

## Say it

> **30 seconds** — The edge is DNS, CDN, load balancers and gateways. Load balancers spread traffic over healthy instances: L4 for raw speed and long-lived connections, L7 for path routing, TLS termination and canaries. An API gateway adds auth, quotas and API management for clients, and a service mesh handles service-to-service concerns like mTLS and retries. A CDN caches content near users to cut latency and offload the origin.

> **2 minutes** — Global users first hit GeoDNS or anycast, which sends them to the nearest healthy region; DNS failover is limited by TTLs, anycast is faster. In the region, a load balancer terminates TLS and routes per request at L7, or per connection at L4 for WebSockets and non-HTTP. I pick the algorithm by traffic shape: round robin for uniform requests, least connections for long-lived connections, consistent hashing when the same key should hit the same backend, and power of two choices at large scale. Health checks remove failed instances and connection draining keeps deploys clean. The API gateway is where client-facing concerns live, like authentication, per-client quotas and validation, kept stateless and free of business logic. For CDNs I use pull mode for most content, versioned file names with long max-age for static assets, short TTLs with stale-while-revalidate for semi-dynamic pages, signed URLs for private media, and an origin shield so misses don't stampede the origin.

## Practice

<details class="q"><summary>After a deploy, one instance gets far more WebSocket connections than the others. Why, and how do you fix it?</summary>

Long-lived connections stay where they were made. Instances that were up during a reconnect wave took most connections; new instances get few, and round robin only balances *new* connections. Use least-connections balancing, cap connections per instance (reject over the cap so the client retries elsewhere), and rebalance slowly by asking a fraction of clients on hot instances to reconnect.
</details>

<details class="q"><summary>Your static site's CDN hit ratio is 20%. What do you check?</summary>

The cache key: are cookies, query strings or headers (like `User-Agent`) included, making every request unique? The `Cache-Control` headers: is the origin sending `no-cache` or `private`? Are TTLs too short? Are assets versioned so they can be cached for a long time? Is there an origin shield? Fix the key to include only what changes the response, send long TTLs for versioned assets, and normalise query strings.
</details>

<details class="q"><summary>Where would you enforce per-customer API rate limits: gateway, service or both?</summary>

At the gateway for coarse per-client quotas (requests per second per API key, before any work is done), with counters in a shared store like Redis so all gateway instances agree. In the service for business limits that need context (for example "max 5 exports per hour per tenant", or cost-based limits on expensive endpoints). Both return `429` with `Retry-After`. The load balancer or WAF handles abusive traffic before either.
</details>

<details class="q"><summary>A database outage made every app instance fail its health check, and the load balancer removed all of them. What went wrong?</summary>

The health check tested a shared dependency. When the database blipped, every instance looked unhealthy at the same moment, so the load balancer had nowhere to send traffic, turning a partial outage (some requests fail) into a total one (all requests fail, including ones that didn't need the database). Health checks should test only the instance itself (process up, can accept requests). Track dependency health separately in metrics and alerts, and let the app degrade (cached data, friendly errors) rather than disappear.
</details>

<details class="q"><summary>Your users are global and you need regional failover within a minute. DNS or anycast?</summary>

Anycast (or a global load balancer built on it). DNS-based failover depends on TTLs, and many resolvers and clients cache longer than the TTL says, so some users keep hitting the dead region for minutes. With anycast, the failed location withdraws its route and traffic shifts to the next nearest one quickly. You still need the data layer ready to serve from the other region, which is the hard part.
</details>

## Traps

- Health checks that test every dependency, so one database blip removes every instance.
- Sticky sessions as a substitute for stateless design.
- Relying on DNS for fast failover with long TTLs.
- Purging the CDN on every deploy instead of versioning assets.
- Business logic in the API gateway.
