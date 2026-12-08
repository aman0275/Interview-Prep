# Architecture patterns: microservices, event-driven, serverless and multi-region
<!-- day: 6 | short: Architecture patterns -->

Architecture patterns describe how you split a system and how the parts talk. Seniors are expected to know not just what each pattern is, but **when it's a mistake**. The core track covers monolith vs microservices and service design ([Backend](#23-backend)) and resilience patterns ([Distributed patterns](#06-distributed-patterns)); this module is the system-design catalogue.

## The architecture styles

| Style | What it is | Pros | Cons | Choose when |
|---|---|---|---|---|
| **Monolith** | One deployable unit | Simple to build, test, deploy and debug; transactions are local | Scaling and deploying as one; teams collide; one bug can take down all | Early product, small team, unclear domain |
| **Modular monolith** | One deployable with strict internal module boundaries | Most of the clarity of services without the distributed-systems tax | Discipline needed to keep modules separate | The default for most teams up to dozens of engineers |
| **Microservices** | Independently deployable services owning their data | Independent scaling and deploys, team autonomy, fault isolation | Network failures, distributed data, observability and ops cost | Many teams, distinct scaling needs, clear domain boundaries |
| **Event-driven** | Services communicate by publishing and reacting to events | Loose coupling, easy to add consumers, absorbs spikes | Eventual consistency, hard to trace flows, schema evolution | Workflows with many reactions, integration, audit trails |
| **Serverless** | Functions and managed services, no servers to run | No idle cost, scales to zero and up fast, little ops | Cold starts, execution limits, vendor lock-in, harder local testing | Spiky or low traffic, glue code, event processing |
| **Peer-to-peer** | Nodes act as both client and server | No central bottleneck, resilient | Hard to secure and coordinate | File sharing, WebRTC media, blockchains |
| **Hexagonal (ports and adapters)** | Business logic in the centre, infrastructure behind interfaces | Testable, swappable infrastructure | More abstraction | Complex domains, long-lived code |

> **Rule of thumb** — Start with a modular monolith; extract a service when there's a concrete reason: a different scaling profile, a different release cadence, a separate team, or a failure you need to isolate. "Microservices because Netflix does it" is not a reason.

## Event-driven architecture

### Choreography vs orchestration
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

| | Choreography | Orchestration |
|---|---|---|
| Control | Each service decides how to react to events | A central workflow engine tells services what to do |
| Coupling | Low; producers don't know consumers | The orchestrator knows every step |
| Visibility | Flow is implicit; needs tracing to understand | Flow is explicit and monitorable |
| Failure handling | Spread across services | Central: retries, compensations, timeouts |
| Tools | Kafka, SNS/SQS, EventBridge | Temporal, AWS Step Functions, Camunda |
| Use | Fan-out reactions (notifications, analytics, search indexing) | Business processes with ordering and compensation (orders, onboarding, payments) |

### Event types
- **Event notification:** "Order 42 placed" with an ID; consumers call back for details. Small, but creates callbacks.
- **Event-carried state transfer:** the event includes the data consumers need. No callbacks, larger events, consumers keep local copies.
- **Event sourcing:** the event log *is* the source of truth; state is rebuilt by replaying events.

## CQRS and event sourcing

- **CQRS (command query responsibility segregation):** separate the write model (validates commands, enforces invariants) from read models (denormalised views optimised per query). Read models update from events, so they're eventually consistent.
- **Event sourcing:** store every state change as an immutable event; current state is a projection. Gives a full audit trail, time travel and the ability to build new read models from history. Costs: complex schema evolution, snapshots for long streams, and a learning curve.
- Use CQRS when reads and writes have very different shapes or scale (a write model in Postgres, read models in Elasticsearch and Redis). Use event sourcing when the history itself matters: ledgers, audit-heavy domains, collaborative timelines.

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

## Microservices patterns

| Pattern | Problem it solves | How |
|---|---|---|
| **Service discovery** | How does a service find healthy instances of another? | Client-side (service registry like Consul/Eureka, client picks) or server-side (load balancer or Kubernetes Service DNS) |
| **API gateway** | One entry point for clients | Routing, auth, quotas, aggregation at the edge |
| **Backend for frontend (BFF)** | Mobile and web need different shapes | One thin API layer per client type |
| **Sidecar** | Cross-cutting concerns in every service | A helper container next to each app container (proxy, log shipper, secrets agent) |
| **Circuit breaker** | A failing dependency drags callers down | Stop calling after repeated failures; fail fast; probe to recover |
| **Bulkhead** | One slow dependency exhausts all threads | Separate pools or limits per dependency |
| **Strangler fig** | Replacing a legacy system without a big-bang rewrite | Route features one at a time from old to new behind a facade |
| **Database per service** | Services coupled through a shared schema | Each service owns its data; others use its API or events |
| **Service mesh** | Retries, mTLS, telemetry in every language | Proxies handle it outside the app code |

> **From your work** — The SBTi target engine rewrite is a strangler story at module level: v1 and v2 ran in parallel for about five months before the 2,068-line v1 module was deleted. That's how a senior answers "how do you replace a critical system safely?": parallel run, compare outputs, cut over, then delete.

## Multi-region architecture

### Why go multi-region
Lower latency for global users, surviving a full region outage, and data residency (keep EU data in the EU). It's also the most expensive and complex step, so state the requirement first.

| Pattern | How | RTO / RPO | Complexity |
|---|---|---|---|
| **Backup and restore** | Backups copied to another region; rebuild on disaster | Hours / hours | Low |
| **Pilot light / warm standby** | A scaled-down copy runs in region 2 with replicated data; scale up on failover | Minutes / seconds–minutes | Medium |
| **Active-passive** | Full copy in region 2, traffic only in region 1; DNS failover | Minutes / seconds | Medium |
| **Active-active** | All regions serve traffic and accept writes | Near zero / near zero | High: write conflicts, global consistency |

### The data problem in active-active
- **Partition users by home region:** each user's data has one home region that takes their writes; other regions serve reads or proxy writes. Avoids conflicts entirely. Most common.
- **Multi-leader with conflict resolution:** last-write-wins (simple, lossy), CRDTs, or application-level merging.
- **Globally consistent databases** (Spanner, CockroachDB, DynamoDB global tables with care): consensus across regions costs write latency (tens to hundreds of ms).

### Cell-based architecture
Split the system into many independent **cells**, each a full stack serving a subset of customers. A bad deploy or a poison request affects one cell, not everyone. A thin routing layer maps customers to cells. Used by AWS services, Slack and others to limit blast radius.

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

## Security and observability in every design

Mention these briefly in any design; go deeper if asked:
- **Edge:** TLS everywhere, WAF and DDoS protection, rate limits.
- **Identity:** OAuth/OIDC for users, short-lived tokens, mTLS or signed tokens between services; SAML or OIDC for enterprise SSO.
- **Authorisation:** RBAC/ABAC, tenant isolation enforced in the data layer.
- **Data:** encryption at rest (KMS), encryption in transit, secrets in a manager (never in code or config), PII minimisation, audit logs.
- **Observability:** RED metrics per service, distributed tracing with a propagated trace ID, structured logs, SLOs with burn-rate alerts ([Observability](#22-observability)).

## Say it

> **30 seconds** — I start with a modular monolith and extract services only for a concrete reason: different scaling, release cadence, team ownership or failure isolation. Between services I prefer events for reactions and fan-out, and an orchestrator for business workflows that need ordering and compensation. CQRS separates write and read models when their shapes differ, and I go multi-region only when latency, regional failure or residency requires it, usually by giving each user a home region.

> **2 minutes** — Microservices buy independent deploys and scaling at the cost of network failures, distributed data and operational load, so each service owns its data and exposes an API or events; I add discovery, a gateway, circuit breakers and bulkheads, and replace legacy systems with the strangler pattern. Event-driven designs come in two flavours: choreography for loosely coupled reactions like notifications and indexing, and orchestration with Temporal or Step Functions for processes that need visibility and compensations. CQRS gives each query its own read model fed by events; event sourcing makes the event log the truth when history matters. Serverless suits spiky or glue workloads where cold starts are acceptable. For multi-region I choose between backup-restore, warm standby, active-passive and active-active based on RTO and RPO, and in active-active I avoid write conflicts by homing each user in one region. Cells limit blast radius. Security and observability are part of every design, not afterthoughts.

## Scenarios

<details class="q"><summary>A startup with 6 engineers wants to start with 15 microservices. Your advice?</summary>

Start with a modular monolith: clear module boundaries (separate packages, no cross-module table access, internal interfaces), one database with schemas per module, one deploy pipeline. Six engineers can't operate 15 services well (deploys, on-call, tracing, versioning, data consistency). Extract a service when a module has a distinct scaling need (e.g., media processing), a separate team, or needs isolation. The module boundaries make extraction cheap later.
</details>

<details class="q"><summary>The order flow spans orders, payments, inventory and shipping, implemented as event choreography. Nobody can tell why some orders get stuck. What do you change?</summary>

Move the business process to an orchestrator (Temporal, Step Functions, or a state machine in the order service) that owns the order's state, calls each step, retries with backoff, runs compensations, and times out. Each order's progress is now visible and queryable. Keep choreography for side effects that don't affect the outcome (emails, analytics). Add tracing with correlation IDs either way.
</details>

<details class="q"><summary>You need EU customer data to stay in the EU but the product is global. Design the approach.</summary>

Region-pinned data: each tenant has a home region recorded in a global directory; the routing layer (or GeoDNS plus a check) sends their traffic to that region's stack; their data, backups and logs stay in-region. Global services (auth directory, billing) hold only non-residency data or are replicated per region. Cross-region analytics use anonymised or aggregated data. This is effectively cell-based per region.
</details>

## Traps

- Microservices sharing one database schema (a distributed monolith).
- Choreography for complex business processes with no single owner of state.
- Event sourcing everywhere because it's interesting.
- Active-active multi-region without a conflict strategy.
- Forgetting the operational cost (deploys, tracing, on-call) of every new service.
