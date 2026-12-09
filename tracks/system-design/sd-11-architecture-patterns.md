# Architecture patterns: monoliths, microservices, events, serverless and multi-region
<!-- day: 9 | short: Architecture patterns -->

So far we've grown Shelfie's **infrastructure**: more servers, caches, replicas, shards. Today we grow its **shape**: how the code is split, how the parts talk, and how it spreads across regions. Senior candidates are expected to know not just what each pattern is, but **when it's a mistake**, because the most expensive architecture errors come from adopting a pattern before the problem it solves exists.

We'll follow Shelfie's engineering team from 5 people to 150, and watch each pattern arrive with a reason. The core track covers monolith vs microservices ([Backend](#23-backend)) and resilience patterns ([Distributed patterns](#06-distributed-patterns)).

## Act 1. Five engineers: the monolith

Shelfie's first two years ran as one application: one codebase, one deploy, one database. Every feature touched the same code, deploys took ten minutes, debugging meant reading one log. That was **exactly right**.

A monolith is simple to build, test, deploy and debug, and transactions are local. Its problems only appear with growth: one slow feature needs the whole app scaled, one bad deploy takes everything down, and many engineers start colliding in the same code.

> **Rule of thumb** — Start with a monolith (ideally a **modular** one). Extract a service only for a concrete reason: a different scaling profile, a different release cadence, a separate team, or a failure you need to isolate. "Microservices because Netflix does it" is not a reason.

## Act 2. Twenty-five engineers: the modular monolith

By 25 engineers, merges conflict daily, and a change to payments broke the feed. Rather than splitting into services, the team draws **hard internal boundaries**: `users`, `posts`, `feed`, `payments` and `notifications` become modules with their own packages and database schemas, talking only through internal interfaces. No module reads another module's tables.

It's still one deployable, with no network calls between modules, but the code now has seams. If one module ever needs to become a service, the cut is already drawn.

> **Analogy** — A modular monolith is a house with proper rooms. Everyone still lives under one roof and shares the plumbing, but the kitchen doesn't spill into the bedroom, and if you ever need to build an extension for the kitchen, the walls are already in the right place.

> **In the wild** — Shopify is the well-known example: it chose to keep a very large Ruby on Rails application as a modular monolith, enforcing boundaries between components, rather than splitting into hundreds of services. It shows that a monolith can scale to a large company if the modules are disciplined.

## Act 3. Eighty engineers: extracting services

Now there are real reasons to split:
- **Media processing** needs GPU machines and scales with uploads, not with page views.
- **Payments** must deploy rarely and carefully, with an audit trail; the feed team deploys twenty times a day.
- **Search** is owned by a separate team with its own on-call.

So those three become **microservices**: independently deployable, each **owning its own data**, talking via APIs or events.

What it costs, and what to say: every call between services is now a network call that can be slow or fail; data is spread across databases so there are no cross-service transactions; you need tracing to debug a request; and each service needs its own pipeline, dashboards and on-call.

> **In the wild** — Two public stories make the trade-off vivid. Segment wrote "Goodbye Microservices" (2018), explaining how they moved over a hundred small destination services back into one service because the operational overhead outweighed the benefit. Amazon Prime Video's team wrote in 2023 that moving one monitoring pipeline from distributed serverless components into a single process cut its infrastructure cost dramatically. Neither says microservices are bad; both say the split must pay for itself.

### The styles, side by side

| Style | What it is | Pros | Cons | Choose when |
|---|---|---|---|---|
| **Monolith** | One deployable unit | Simple to build, test, deploy and debug; transactions are local | Scaling and deploying as one; teams collide; one bug can take down all | Early product, small team, unclear domain |
| **Modular monolith** | One deployable with strict internal module boundaries | Most of the clarity of services without the distributed-systems tax | Discipline needed to keep modules separate | The default for most teams up to dozens of engineers |
| **Microservices** | Independently deployable services owning their data | Independent scaling and deploys, team autonomy, fault isolation | Network failures, distributed data, observability and ops cost | Many teams, distinct scaling needs, clear domain boundaries |
| **Event-driven** | Services communicate by publishing and reacting to events | Loose coupling, easy to add consumers, absorbs spikes | Eventual consistency, hard to trace flows, schema evolution | Workflows with many reactions, integration, audit trails |
| **Serverless** | Functions and managed services, no servers to run | No idle cost, scales to zero and up fast, little ops | Cold starts, execution limits, vendor lock-in, harder local testing | Spiky or low traffic, glue code, event processing |
| **Peer-to-peer** | Nodes act as both client and server | No central bottleneck, resilient | Hard to secure and coordinate | File sharing, WebRTC media, blockchains |
| **Hexagonal (ports and adapters)** | Business logic in the centre, infrastructure behind interfaces | Testable, swappable infrastructure | More abstraction | Complex domains, long-lived code |

### Patterns that come with microservices
Each one exists because splitting into services created a new problem:

| Pattern | Problem it solves | How |
|---|---|---|
| **Service discovery** | How does a service find healthy copies of another? | Client-side (a registry like Consul/Eureka; the client picks) or server-side (a load balancer or Kubernetes Service DNS) |
| **API gateway** | One entry point for clients | Routing, auth, quotas, aggregation at the edge |
| **Backend for frontend (BFF)** | Mobile and web need different shapes | One thin API layer per client type |
| **Sidecar** | Cross-cutting concerns in every service | A helper container next to each app (proxy, log shipper, secrets agent) |
| **Circuit breaker** | A failing dependency drags callers down | Stop calling after repeated failures; fail fast; probe to recover |
| **Bulkhead** | One slow dependency uses up all threads | Separate pools or limits per dependency |
| **Strangler fig** | Replacing a legacy system without a big-bang rewrite | Route features one at a time from old to new behind a facade |
| **Database per service** | Services coupled through a shared schema | Each service owns its data; others use its API or events |
| **Service mesh** | Retries, mTLS, telemetry in every language | Proxies handle it outside the app code |

> **Analogy** — A circuit breaker works like the one in your house: when a fault keeps tripping, it cuts the circuit so the rest of the house stays safe, and after a while it lets a little current through to test whether the fault has gone.

> **From your work** — The SBTi target engine rewrite is a strangler story at module level: v1 and v2 ran in parallel for about five months before the 2,068-line v1 module was deleted. That's how a senior answers "how do you replace a critical system safely?": parallel run, compare outputs, cut over, then delete.

## Act 4. Services that react: event-driven design

### The situation
When a user publishes a post, six things should happen: update followers' feeds, index it for search, run moderation, notify close friends, update analytics and award a badge. If the post service calls all six directly, it's slow, it fails when any one fails, and every new feature means editing the post service.

Instead, the post service publishes one event, `PostPublished`, and each interested service subscribes. Adding a seventh reaction needs no change to the post service.

```flow
title: Choreography: services react to events
dir: LR
o: Order service
k: Event bus\n(Kafka / SNS) [queue]
p: Payment service
i: Inventory service
n: Notification service
o --> k : OrderPlaced
k --> p
k --> i
k --> n
```

### Choreography or orchestration?
Events are great for **reactions**. They're worse for **processes** where order matters and failures need undoing, because nobody owns the overall flow.

> **Analogy** — Choreography is a dance where everyone knows their part and reacts to the music and each other; there's no one in charge, and it's beautiful until someone misses a step and nobody notices. Orchestration is an orchestra with a conductor: less freedom for each player, but someone always knows where the piece is.

| | Choreography | Orchestration |
|---|---|---|
| Control | Each service decides how to react to events | A central workflow engine tells services what to do |
| Coupling | Low; producers don't know consumers | The orchestrator knows every step |
| Visibility | The flow is implicit; you need tracing to see it | The flow is explicit and monitorable |
| Failure handling | Spread across services | Central: retries, compensations, timeouts |
| Tools | Kafka, SNS/SQS, EventBridge | Temporal, AWS Step Functions, Camunda |
| Use | Fan-out reactions (notifications, analytics, search indexing) | Business processes with ordering and compensation (orders, onboarding, payments) |

### What goes in an event?
- **Event notification:** "Order 42 placed" with just an ID; consumers call back for details. Small, but creates callbacks.
- **Event-carried state transfer:** the event includes the data consumers need. No callbacks, bigger events, consumers keep local copies.
- **Event sourcing:** the event log *is* the source of truth; current state is rebuilt by replaying events.

## Act 5. Different shapes for reading and writing: CQRS and event sourcing

### The situation
Shelfie's admin dashboard needs posts grouped by country, language and moderation status, with full-text search. The write side needs strict validation and transactions. One schema can't serve both well.

- **CQRS (command query responsibility segregation):** split the **write model** (validates commands, enforces rules) from one or more **read models** (denormalised views, each shaped for a query). Read models update from events, so they're eventually consistent.
- **Event sourcing:** store every change as an immutable event; current state is a projection. You get a full audit trail, "time travel", and the ability to build brand-new read models from history. The cost: schema evolution of old events, snapshots for long streams, and a learning curve.

```flow
title: CQRS with read models fed by events
c: Client [client]
cmd: Command API\nvalidate + write
w: Write store\n(Postgres) [db]
ob: Outbox / CDC [queue]
p: Projectors [worker]
r1: Search view\n(Elasticsearch) [db]
r2: Dashboard view\n(Redis) [cache]
q: Query API
c -> cmd : commands
cmd -> w
w --> ob
ob --> p
p --> r1, r2
c -> q : queries
q -> r1, r2
```

> **Analogy** — A bank statement is event sourcing: the bank doesn't just store "balance: £1,240", it stores every deposit and withdrawal, and the balance is the sum. You can always explain how you got here, and you can compute new views (spending by category) from the same history.

> **Rule of thumb** — Use CQRS when reads and writes have very different shapes or scale (a write model in Postgres, read models in Elasticsearch and Redis). Use event sourcing when the **history itself matters**: ledgers, audit-heavy domains, collaborative timelines. Don't use either just because they're interesting.

## Act 6. Users on every continent: multi-region

### Why go multi-region
Three reasons, and you should say which applies: **lower latency** for users far away, **surviving a full region outage**, and **data residency** (keep EU data in the EU). It's also the most expensive and complex step in this whole track, so state the requirement first.

### A ladder of options, cheapest first
Two numbers decide: **RTO** (how long you can be down) and **RPO** (how much recent data you can lose).

> **Bad** — **Backup and restore.** Backups are copied to another region; after a disaster, you rebuild. Cheap, but RTO and RPO are both measured in hours.

> **Good** — **Warm standby or active-passive.** A copy of the stack runs in region 2 (scaled down, or full but idle) with data replicating continuously. On failure, scale it up and switch DNS. Minutes of downtime, seconds of lost data.

> **Great** — **Active-active**, only when the requirement justifies it. All regions serve traffic and accept writes. Near-zero RTO and RPO, but now you must solve **write conflicts** and global consistency.

| Pattern | How | RTO / RPO | Complexity |
|---|---|---|---|
| **Backup and restore** | Backups copied to another region; rebuild on disaster | Hours / hours | Low |
| **Pilot light / warm standby** | A scaled-down copy runs in region 2 with replicated data; scale up on failover | Minutes / seconds–minutes | Medium |
| **Active-passive** | Full copy in region 2, traffic only in region 1; DNS failover | Minutes / seconds | Medium |
| **Active-active** | All regions serve traffic and accept writes | Near zero / near zero | High: write conflicts, global consistency |

### The data problem in active-active
- **Give each user a home region:** that region takes all their writes; other regions serve reads or forward writes. No conflicts at all. This is the most common answer.
- **Multi-leader with conflict resolution:** last-write-wins (simple, loses data), CRDTs, or application-level merging.
- **Globally consistent databases** (Spanner, CockroachDB, DynamoDB global tables with care): consensus across regions costs write latency (tens to hundreds of ms).

### Cells: limiting the blast radius
Split the system into many independent **cells**, each a complete stack serving a subset of customers. A bad deploy or a poison request breaks one cell, not everyone. A thin router maps each customer to a cell.

```flow
title: Cell-based architecture
r: Cell router\ncustomer -> cell [lb]
c1: Cell 1\nfull stack + data
c2: Cell 2\nfull stack + data
c3: Cell N\nfull stack + data
u: Clients [client]
u -> r
r -> c1, c2, c3
```

> **Analogy** — Cells are the watertight compartments in a ship's hull. A breach floods one compartment; the ship stays afloat.

> **In the wild** — AWS has described building many of its own services as cells, deploying changes one cell at a time so a bad change reaches only a small slice of customers. Slack has written about moving to a cellular architecture so that a problem in one availability zone can be drained without a full outage.

## Always mention: security and observability

Say these briefly in every design; go deeper if asked:
- **Edge:** TLS everywhere, WAF and DDoS protection, rate limits.
- **Identity:** OAuth/OIDC for users, short-lived tokens, mTLS or signed tokens between services; SAML or OIDC for enterprise SSO.
- **Authorisation:** RBAC/ABAC, tenant isolation enforced in the data layer.
- **Data:** encryption at rest (KMS) and in transit, secrets in a secrets manager (never in code or config), PII minimisation, audit logs.
- **Observability:** RED metrics per service, distributed tracing with a propagated trace ID, structured logs, SLOs with burn-rate alerts ([Observability](#22-observability)).

> **Remember this** — Monolith → modular monolith → services, each step for a stated reason. Events for reactions, an orchestrator for processes. CQRS when read and write shapes differ; event sourcing when history matters. Multi-region: pick by RTO/RPO, home each user in one region, use cells to limit blast radius.

## Say it

> **30 seconds** — I start with a modular monolith and extract services only for a concrete reason: different scaling, release cadence, team ownership or failure isolation. Between services I prefer events for reactions and fan-out, and an orchestrator for business workflows that need ordering and compensation. CQRS separates write and read models when their shapes differ, and I go multi-region only when latency, regional failure or residency requires it, usually by giving each user a home region.

> **2 minutes** — Microservices buy independent deploys and scaling at the cost of network failures, distributed data and operational load, so each service owns its data and exposes an API or events; I add discovery, a gateway, circuit breakers and bulkheads, and replace legacy systems with the strangler pattern. Event-driven designs come in two flavours: choreography for loosely coupled reactions like notifications and indexing, and orchestration with Temporal or Step Functions for processes that need visibility and compensations. CQRS gives each query its own read model fed by events; event sourcing makes the event log the truth when history matters. Serverless suits spiky or glue workloads where cold starts are acceptable. For multi-region I choose between backup-restore, warm standby, active-passive and active-active based on RTO and RPO, and in active-active I avoid write conflicts by homing each user in one region. Cells limit blast radius. Security and observability are part of every design, not afterthoughts.

## Practice

<details class="q"><summary>A startup with 6 engineers wants to start with 15 microservices. Your advice?</summary>

Start with a modular monolith: clear module boundaries (separate packages, no cross-module table access, internal interfaces), one database with a schema per module, one deploy pipeline. Six engineers can't operate 15 services well (deploys, on-call, tracing, versioning, data consistency). Extract a service when a module has a distinct scaling need (for example media processing), a separate team, or needs isolation. The module boundaries make extraction cheap later.
</details>

<details class="q"><summary>The order flow spans orders, payments, inventory and shipping, implemented as event choreography. Nobody can tell why some orders get stuck. What do you change?</summary>

Move the business process to an orchestrator (Temporal, Step Functions, or a state machine in the order service) that owns the order's state, calls each step, retries with backoff, runs compensations, and times out. Each order's progress is now visible and queryable. Keep choreography for side effects that don't affect the outcome (emails, analytics). Add tracing with correlation IDs either way.
</details>

<details class="q"><summary>You need EU customer data to stay in the EU but the product is global. Design the approach.</summary>

Region-pinned data: each tenant has a home region recorded in a global directory; the routing layer (or GeoDNS plus a check) sends their traffic to that region's stack; their data, backups and logs stay in-region. Global services (auth directory, billing) hold only non-residency data or are replicated per region. Cross-region analytics use anonymised or aggregated data. This is effectively cell-based per region.
</details>

<details class="q"><summary>When is serverless a bad fit?</summary>

Steady high traffic (always-on containers are cheaper per request), latency-sensitive paths where cold starts hurt (unless you pay for provisioned capacity), long-running or stateful work beyond execution limits, workloads needing many persistent database connections (functions can exhaust them), and teams that need easy local debugging. It shines for spiky or low traffic, glue between managed services, scheduled jobs and event processing.
</details>

<details class="q"><summary>What is a "distributed monolith" and how do you recognise one?</summary>

Services that are deployed separately but can't change separately: they share a database schema, call each other synchronously in long chains, must be released together, and one failing takes the others down. You get the costs of microservices (network calls, harder debugging) without the benefits (independent deploys and scaling). Signs: lockstep releases, cross-service table reads, cascading failures. Fixes: give each service its own data, replace chains of calls with events or a cached local copy, and merge services that always change together.
</details>

## Traps

- Microservices sharing one database schema (a distributed monolith).
- Choreography for complex business processes with no single owner of state.
- Event sourcing everywhere because it's interesting.
- Active-active multi-region without a conflict strategy.
- Forgetting the operational cost (deploys, tracing, on-call) of every new service.
