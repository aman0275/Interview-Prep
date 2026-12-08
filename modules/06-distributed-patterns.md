# Distributed patterns

The patterns interviewers expect a senior engineer to use by name: distributed transactions and sagas, CQRS and event sourcing, service discovery, and the resilience set (timeouts, retries, circuit breakers, bulkheads, back-pressure).

## Distributed transactions: 2PC vs Saga

### Understand
In a monolith, one database transaction keeps an order, its payment and its stock reservation consistent. Split them into three services with three databases and you lose that. You need another way to keep them consistent, or to undo partial work.

### Two-phase commit (2PC)
A **coordinator** asks every participant to **prepare** (lock resources, promise to commit). If all vote yes, it tells them to **commit**; otherwise **abort**.

```
Coordinator ── prepare ──► A, B, C        (all lock and vote)
            ◄── yes/yes/yes
            ── commit ───► A, B, C
```
- **Pros:** atomic across resources; strong consistency.
- **Cons:** blocking: if the coordinator dies after prepare, participants hold locks until it returns. Latency of several round trips while holding locks. Every participant must support XA. Availability is the product of all participants'. Rare in microservices; common inside databases (and Spanner-like systems that run 2PC over Paxos groups).

### Saga
A saga splits a business transaction into a sequence of **local transactions**, each with a **compensating action** that semantically undoes it.

```
CreateOrder ─► ReservePayment ─► ReserveStock ─► ArrangeShipping
     ▲              │ fails? ◄────────┘
     └── CancelOrder ◄── RefundPayment ◄── (compensate in reverse)
```

**Choreography:** each service listens for events and emits its own (`OrderCreated` → Payment reserves → `PaymentReserved` → Inventory reserves…). No central brain. Good for 2–4 steps; becomes hard to follow beyond that ("who reacts to what?").

**Orchestration:** a central orchestrator (a service, **AWS Step Functions**, **Temporal**, Camunda) tells each participant what to do and runs compensations on failure. Easier to see, test and change; the orchestrator is a component you must make durable.

### Saga design details that interviewers probe
- **Compensations aren't rollbacks.** You can't un-send an email; you send a correction. A refund is a new transaction, not a delete.
- **Lack of isolation:** other requests can see intermediate states (an order "pending payment"). Use explicit states, semantic locks (a `PENDING` flag others respect), and commutative updates.
- **Pivot transaction:** the step after which the saga can only go forward (for example, once shipped). Put risky, reversible steps before it.
- **Every step and compensation must be idempotent and retryable**, since messages will be redelivered.
- **Use the outbox** to publish each step's event atomically with its local transaction.

### Say it
> **2 minutes** — For a transaction across services I use a saga rather than two-phase commit. 2PC holds locks across services and blocks if the coordinator fails, which kills availability. A saga runs each step as a local transaction and, if a later step fails, runs compensating actions in reverse: refund the payment, release the stock, cancel the order. For more than three or four steps I prefer orchestration, with something like Step Functions or Temporal, because the flow is visible in one place and timeouts and retries are handled for me. The things to design carefully are idempotency of every step, because messages get redelivered; publishing events through an outbox; and the fact that sagas aren't isolated, so other requests can see a half-finished order. I model that explicitly with states like `PENDING_PAYMENT`.

<details class="q"><summary>Scenario: design order checkout across Order, Payment and Inventory services.</summary>

Orchestrated saga: the Order service creates the order as `PENDING` and starts a Step Functions or Temporal workflow. Step 1: Inventory reserves stock (with a reservation expiry). Step 2: Payment authorises the card. Step 3: Order marks itself `CONFIRMED`; Inventory converts the reservation; Payment captures. If payment fails: release the reservation and mark the order `FAILED`. If inventory fails: mark `FAILED`, nothing to compensate. Each call carries an idempotency key (`orderId + step`). Events go out through outboxes. A timeout on each step triggers compensation. Reservations expire on their own, so a crashed orchestrator can't hold stock forever.

</details>

## CQRS (Command Query Responsibility Segregation)

### Understand
The model that's good for **writing** (normalised, validated, transactional) is usually bad for **reading** (dashboards want denormalised, pre-joined, searchable data). CQRS separates them: commands update the write model; queries read from one or more read models built for the queries.

```
Command ─► Write model (Postgres, normalised) ─► events/CDC ─► Projector ─► Read models
                                                                         ├─ Elasticsearch (search)
                                                                         ├─ Redis (hot counters)
Query ◄────────────────────────────────────────────────────────────────────┴─ Denormalised SQL view
```

### Trade-offs
- **Pros:** read and write sides scale and evolve independently; each read model is fast for its query.
- **Cons:** read models are **eventually consistent** (lag); more moving parts; you must handle projector failures and rebuilds.
- **Use when:** read and write patterns differ sharply, or reads dominate and need different storage (search, analytics). Don't use it for simple CRUD.

## Event sourcing

### Understand
Instead of storing current state, store the **sequence of events** that led to it (`AccountOpened`, `MoneyDeposited`, `MoneyWithdrawn`). Current state = replaying the events. The event log is the source of truth.

### How it works
- An **event store** (EventStoreDB, a Postgres table, Kafka with care) appends events per aggregate with a version number; optimistic concurrency rejects a write if the expected version doesn't match.
- **Snapshots** every N events avoid replaying millions of events.
- **Projections** build read models (usually with CQRS).

### Trade-offs
- **Pros:** full audit trail, time travel ("what was the balance on 1 March?"), rebuild new read models from history, natural fit for event-driven systems.
- **Cons:** schema evolution of events is hard forever (upcasting old events); querying current state needs projections; GDPR deletion conflicts with immutable logs (crypto-shredding helps); a steep learning curve for the team.
- **Use when:** audit and history are core requirements (ledgers, compliance, workflows). Avoid it for ordinary CRUD.

> **From your work** — Your audit sign-off froze snapshots into `audit_carbon_summary`, and anomaly overrides were replayed after recompute. That's event-sourcing-adjacent thinking (history and replay) without the full pattern, a good place to say *"we needed auditability, but full event sourcing would have been overkill, so we used snapshot freezing plus history tables."*

### Traps
- Treating CQRS and event sourcing as one thing. They're often used together but are independent.
- Using Kafka with deletion retention as your only event store (events disappear).

## Service discovery

### Understand
In dynamic environments instances come and go with new IPs. Callers need to find healthy instances.

| Approach | How | Examples |
|---|---|---|
| **Server-side discovery** | Caller hits a stable address; a load balancer or proxy picks the instance | Kubernetes Service (ClusterIP + kube-proxy), AWS ALB, service mesh sidecars |
| **Client-side discovery** | Caller queries a registry and load-balances itself | Netflix Eureka + Ribbon, Consul with client libraries, gRPC with xDS |
| **DNS-based** | Name resolves to instance IPs | Kubernetes headless Services, Route 53, AWS Cloud Map |

In Kubernetes you rarely build this yourself: `orders.prod.svc.cluster.local` resolves via CoreDNS to the Service's virtual IP, and kube-proxy (or Cilium's eBPF) routes to a ready pod.

**Trap:** DNS caching. JVMs historically cached DNS forever; clients that resolve once at start-up miss changes. Know your client's TTL behaviour.

## The resilience toolkit

### Timeouts
Every network call needs one, shorter than the caller's own timeout (**timeout budgets** shrink as you go deeper). No timeout means one slow dependency ties up every thread.

### Retries with exponential backoff and jitter
Retry only **idempotent** operations and **transient** errors (timeouts, 503, throttling), with backoff `random(0, min(cap, base × 2^n))`. Use **retry budgets** (for example, retries ≤ 10% of requests) so retries can't multiply load during an outage. Retry at one layer only.

### Circuit breaker
Stops calling a dependency that's failing, so you fail fast and give it room to recover.

```
CLOSED ──(failure rate > 50% over last N calls)──► OPEN ──(wait 30 s)──► HALF-OPEN
  ▲                                                                      │
  └────────────(trial calls succeed)─────────────────────────────────────┘
                                         (trial calls fail) ──► OPEN
```
In **OPEN**, calls fail immediately, ideally with a **fallback** (cached data, a default, a degraded feature). Libraries: Resilience4j (Java), Polly (.NET); service meshes like Istio can do it as outlier detection.

### Bulkheads
Isolate resources so one failing dependency can't take everything down: separate thread pools or connection pools per downstream, separate queues per tenant or priority, separate node pools per workload.

> **From your work** — Your Scope 3 consumer isolated failures per emission category, so one category's bad data didn't fail the file, and the per-queue SQS limiter kept LCA sensitivity jobs from starving other work. Both are bulkheads; name them that way.

### Back-pressure
When a consumer can't keep up, tell the producer to slow down instead of buffering without limit. Forms: bounded queues that block or reject; TCP flow control; reactive streams' `request(n)`; HTTP 429 or 503 with `Retry-After`; Kafka consumers simply not polling. The opposite of back-pressure is an unbounded in-memory queue, which ends in an out-of-memory crash.

### Load shedding and graceful degradation
When overloaded, reject low-priority work early (cheaply, at the edge) to protect the important work, and turn off expensive non-essential features (recommendations, personalisation) before core flows fail.

### Say it
> **2 minutes** — For resilience between services, I start with timeouts on every call, sized from the dependency's p99 and the caller's own deadline. Retries go only on idempotent calls and transient errors, with exponential backoff and jitter and a retry budget, so we don't amplify an outage. A circuit breaker wraps each dependency: once the failure rate crosses a threshold it opens and we fail fast with a fallback, then it half-opens to probe recovery. Bulkheads, meaning separate pools per dependency, stop one slow service from exhausting all our threads. And at the system level, back-pressure and load shedding: bounded queues, 429s with `Retry-After`, and dropping low-priority work first.

<details class="q"><summary>Scenario: the recommendations service slows to 10-second responses and your product page, which calls it, goes down. Why, and how do you fix it?</summary>

The product page's request threads all block waiting on recommendations, so the pool is exhausted and even requests that don't need recommendations fail: a cascading failure. Fix: a timeout on the recommendations call (say 200 ms, based on its normal p99), a circuit breaker that opens when it's failing so we stop waiting at all, a fallback (popular items from cache, or hide the widget), and a bulkhead (a separate, small thread or connection pool for that dependency). Longer term, load the widget asynchronously on the client so it isn't on the critical path.

</details>

## Traps
- Retrying non-idempotent calls (charges, emails) without idempotency keys.
- Circuit breakers with no fallback: you just fail faster, which is still better than hanging, but say what the user sees.
- Retry storms after an outage: synchronized clients without jitter hammer the recovering service.
- Thinking the service mesh removes the need to understand these patterns; it just moves where you configure them.
