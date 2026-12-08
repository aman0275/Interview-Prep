# Distributed patterns

The patterns interviewers expect a senior engineer to use by name: distributed transactions and sagas, CQRS and event sourcing, service discovery, and the resilience set (timeouts, retries, circuit breakers, bulkheads, back-pressure).

**How these patterns relate.** They all come from the facts in the previous module. Because one database transaction can't span services, you need **sagas**. Because one data model can't serve every query well, you get **CQRS**, often fed by **event sourcing**. Because instances move and fail, you need **service discovery**. And because remote calls fail partially and slowly, you need the **resilience toolkit**. When you answer a design question, these patterns tend to appear together: a saga's steps are made safe with idempotency and the outbox, its calls are protected by timeouts and circuit breakers, and its results are shown to users through a CQRS read model.

## Distributed transactions: 2PC vs Saga

### Understand
In a monolith, one database transaction keeps an order, its payment and its stock reservation consistent. Split them into three services with three databases and you lose that. You need another way to keep them consistent, or to undo partial work.

**The problem in one example.** Checkout must (1) create the order, (2) charge the card, (3) reserve stock. In a monolith: `BEGIN; insert order; insert payment; update stock; COMMIT;` and either all three happen or none. In microservices, step 2 might succeed and step 3 fail because the item just sold out. Now the customer has been charged for something you can't ship. Something must either make all three atomic (2PC) or undo step 2 (a saga).

### Two-phase commit (2PC)
A **coordinator** asks every participant to **prepare** (lock resources, promise to commit). If all vote yes, it tells them to **commit**; otherwise **abort**.

```
Coordinator ── prepare ──► A, B, C        (all lock and vote)
            ◄── yes/yes/yes
            ── commit ───► A, B, C
```
- **Pros:** atomic across resources; strong consistency.
- **Cons:** blocking: if the coordinator dies after prepare, participants hold locks until it returns. Latency of several round trips while holding locks. Every participant must support XA. Availability is the product of all participants'. Rare in microservices; common inside databases (and Spanner-like systems that run 2PC over Paxos groups).

**Why "blocking" is the killer.** After a participant votes "yes" in the prepare phase, it has promised to commit if told to, so it must keep its locks. If the coordinator crashes now, the participant can't decide alone: committing might be wrong (maybe someone voted no) and aborting might be wrong (maybe the coordinator already told others to commit). So it waits, holding locks on rows that other requests need, until the coordinator returns. **Availability multiplies:** three services each 99.9% available give about 99.7% for the whole transaction. Add the fact that HTTP services, Kafka and most NoSQL stores don't speak XA, and 2PC is rarely an option between microservices.

### Saga
A saga splits a business transaction into a sequence of **local transactions**, each with a **compensating action** that semantically undoes it.

```
CreateOrder ─► ReservePayment ─► ReserveStock ─► ArrangeShipping
     ▲              │ fails? ◄────────┘
     └── CancelOrder ◄── RefundPayment ◄── (compensate in reverse)
```

**The idea in plain words.** Don't try to make everything happen atomically. Do each step for real, committing it in its own service. If a later step fails, run "undo" steps for the ones already done, in reverse order. The system is briefly inconsistent (payment reserved but no stock), but it always ends up consistent: either everything happened or everything was compensated.

**Choreography:** each service listens for events and emits its own (`OrderCreated` → Payment reserves → `PaymentReserved` → Inventory reserves…). No central brain. Good for 2–4 steps; becomes hard to follow beyond that ("who reacts to what?").

**Orchestration:** a central orchestrator (a service, **AWS Step Functions**, **Temporal**, Camunda) tells each participant what to do and runs compensations on failure. Easier to see, test and change; the orchestrator is a component you must make durable.

```
Choreography                                  Orchestration
Order ─OrderCreated─► Payment                  Orchestrator ─ reserve ─► Inventory
Payment ─PaymentReserved─► Inventory           Orchestrator ─ charge  ─► Payment
Inventory ─StockFailed─► Payment (refund)      Orchestrator ─ (on failure) refund ─► Payment
Payment ─PaymentRefunded─► Order (cancel)      Orchestrator ─ confirm ─► Order
(the flow lives in everyone's head)            (the flow lives in one place)
```

| | Choreography | Orchestration |
|---|---|---|
| Coupling | Services know each other's events | Services know only the orchestrator's commands |
| Visibility | Flow is spread across services | One place shows the whole flow and its state |
| Failure handling | Each service must react to failure events | Orchestrator retries, times out and compensates |
| Best for | Short, stable flows (2–4 steps) | Longer flows, timeouts, human steps, frequent change |

### Saga design details that interviewers probe
- **Compensations aren't rollbacks.** You can't un-send an email; you send a correction. A refund is a new transaction, not a delete.
- **Lack of isolation:** other requests can see intermediate states (an order "pending payment"). Use explicit states, semantic locks (a `PENDING` flag others respect), and commutative updates.
- **Pivot transaction:** the step after which the saga can only go forward (for example, once shipped). Put risky, reversible steps before it.
- **Every step and compensation must be idempotent and retryable**, since messages will be redelivered.
- **Use the outbox** to publish each step's event atomically with its local transaction.
- **Compensations can fail too.** They must be retried until they succeed (that's why they must be idempotent), and anything that still fails goes to a human queue with an alert.

### Say it
> **30 seconds** — When a business transaction spans services, I use a saga: each step is a local transaction in one service, and if a later step fails, compensating actions undo the earlier ones in reverse. I avoid two-phase commit between services because it holds locks and blocks if the coordinator fails. For longer flows I use an orchestrator like Step Functions or Temporal, and every step is idempotent.

> **2 minutes** — For a transaction across services I use a saga rather than two-phase commit. 2PC holds locks across services and blocks if the coordinator fails, which kills availability. A saga runs each step as a local transaction and, if a later step fails, runs compensating actions in reverse: refund the payment, release the stock, cancel the order. For more than three or four steps I prefer orchestration, with something like Step Functions or Temporal, because the flow is visible in one place and timeouts and retries are handled for me. The things to design carefully are idempotency of every step, because messages get redelivered; publishing events through an outbox; and the fact that sagas aren't isolated, so other requests can see a half-finished order. I model that explicitly with states like `PENDING_PAYMENT`.

<details class="q"><summary>Scenario: design order checkout across Order, Payment and Inventory services.</summary>

Orchestrated saga: the Order service creates the order as `PENDING` and starts a Step Functions or Temporal workflow. Step 1: Inventory reserves stock (with a reservation expiry). Step 2: Payment authorises the card. Step 3: Order marks itself `CONFIRMED`; Inventory converts the reservation; Payment captures. If payment fails: release the reservation and mark the order `FAILED`. If inventory fails: mark `FAILED`, nothing to compensate. Each call carries an idempotency key (`orderId + step`). Events go out through outboxes. A timeout on each step triggers compensation. Reservations expire on their own, so a crashed orchestrator can't hold stock forever.

**Follow-up: why reserve stock before charging?** Because releasing a reservation is cheap and invisible to the customer, while refunding a charge is visible and costs fees. Put the cheapest-to-undo steps first and the hardest-to-undo step (capture, shipping) last, as the pivot.

**Follow-up: the orchestrator crashes mid-saga. What happens?** A durable orchestrator (Step Functions, Temporal) persists every step's result, so it resumes where it stopped. If you built your own, you must store saga state in a database and have a recovery job pick up sagas stuck in a state for too long.

</details>

<details class="q"><summary>Interview: what does "sagas lack isolation" mean, and how do you deal with it?</summary>

In a database transaction, nobody sees your half-done work until you commit. In a saga, each step commits separately, so other requests can see intermediate states: an order that's paid but not yet confirmed, or stock that's reserved and might be released. Problems include a customer seeing "paid" then "cancelled", or a report counting a reservation that later disappears. I handle it by making the intermediate states explicit and visible (`PENDING`, `RESERVED`), having other operations respect them (you can't ship a `PENDING` order: a semantic lock), designing updates to be commutative where possible (increments rather than overwrites), and re-reading values before acting on them.

</details>

## CQRS (Command Query Responsibility Segregation)

### Understand
The model that's good for **writing** (normalised, validated, transactional) is usually bad for **reading** (dashboards want denormalised, pre-joined, searchable data). CQRS separates them: commands update the write model; queries read from one or more read models built for the queries.

**A concrete example.** An e-commerce order is written as normalised rows across `orders`, `order_items`, `payments`, `shipments`, with constraints that keep it correct. But the customer's "My orders" page wants one document per order with product names, images, status and tracking, and the support team wants to search orders by email, product or postcode. Doing that with joins across six tables on every page view is slow, and full-text search on Postgres rows is limited. With CQRS, every change to an order emits an event; a **projector** turns those events into an Elasticsearch document for support search and a denormalised row for the "My orders" page. Writes stay correct and simple; reads stay fast.

```
Command ─► Write model (Postgres, normalised) ─► events/CDC ─► Projector ─► Read models
                                                                         ├─ Elasticsearch (search)
                                                                         ├─ Redis (hot counters)
Query ◄────────────────────────────────────────────────────────────────────┴─ Denormalised SQL view
```

### How the read side stays in sync
- The write side publishes events through an **outbox** or **CDC** (Debezium reading the database log), so no change is missed.
- Projectors consume events and update read models **idempotently** (upsert by ID, ignore events with an older version), because events can arrive twice.
- If a projector has a bug, you fix it, wipe the read model and **rebuild** it by replaying events from the start (from Kafka with long retention, or from the event store).
- The UI must tolerate **lag**: after a user submits a command, either show the result optimistically, or wait until the read model reaches the command's version.

### Trade-offs
- **Pros:** read and write sides scale and evolve independently; each read model is fast for its query.
- **Cons:** read models are **eventually consistent** (lag); more moving parts; you must handle projector failures and rebuilds.
- **Use when:** read and write patterns differ sharply, or reads dominate and need different storage (search, analytics). Don't use it for simple CRUD.

> **Rule of thumb** — A read replica, a materialised view or a search index fed from your main database is already "CQRS-lite". You don't need a framework to apply the idea.

## Event sourcing

### Understand
Instead of storing current state, store the **sequence of events** that led to it (`AccountOpened`, `MoneyDeposited`, `MoneyWithdrawn`). Current state = replaying the events. The event log is the source of truth.

**Why anyone would do this.** A normal table stores only the latest balance: `balance = 70`. You can't answer "how did it get to 70?" or "what was it on 1 March?" unless you also built audit tables. With event sourcing, the history *is* the data:

```
Account 42 events                      State after replay
v1 AccountOpened                       balance = 0
v2 MoneyDeposited   amount=100         balance = 100
v3 MoneyWithdrawn   amount=30          balance = 70
```

Accounting has worked this way for centuries: a ledger of entries, never an overwritten balance.

### How it works
- An **event store** (EventStoreDB, a Postgres table, Kafka with care) appends events per aggregate with a version number; optimistic concurrency rejects a write if the expected version doesn't match.
- **Snapshots** every N events avoid replaying millions of events.
- **Projections** build read models (usually with CQRS).

```sql
-- append-only event table with optimistic concurrency
CREATE TABLE events (
  aggregate_id  text,
  version       int,
  type          text,
  payload       jsonb,
  created_at    timestamptz DEFAULT now(),
  PRIMARY KEY (aggregate_id, version)     -- two writers expecting version 4 → one fails
);
```

To handle a command, load the aggregate's events (or the latest snapshot plus later events), rebuild its state, validate the command against that state ("is the balance enough?"), then append the new event with `version = current + 1`. If another request appended version 4 first, the primary key rejects yours and you retry with fresh state.

### Trade-offs
- **Pros:** full audit trail, time travel ("what was the balance on 1 March?"), rebuild new read models from history, natural fit for event-driven systems.
- **Cons:** schema evolution of events is hard forever (upcasting old events); querying current state needs projections; GDPR deletion conflicts with immutable logs (crypto-shredding helps); a steep learning curve for the team.
- **Use when:** audit and history are core requirements (ledgers, compliance, workflows). Avoid it for ordinary CRUD.

**Crypto-shredding** in one line: encrypt each user's personal data in events with a per-user key; to "delete" the user, delete the key, and the events become unreadable.

> **From your work** — Your audit sign-off froze snapshots into `audit_carbon_summary`, and anomaly overrides were replayed after recompute. That's event-sourcing-adjacent thinking (history and replay) without the full pattern, a good place to say *"we needed auditability, but full event sourcing would have been overkill, so we used snapshot freezing plus history tables."*

### Traps
- Treating CQRS and event sourcing as one thing. They're often used together but are independent.
- Using Kafka with deletion retention as your only event store (events disappear).
- Putting "state" in events (`BalanceChangedTo 70`) instead of facts (`MoneyWithdrawn 30`): you lose the meaning that makes replay and audit valuable.

<details class="q"><summary>Interview: what's the difference between CQRS and event sourcing, and when would you use each?</summary>

CQRS is about **reading and writing through different models**: the write side is optimised for correctness, read models are optimised for queries and kept in sync asynchronously. Event sourcing is about **how you store the write side**: as an append-only list of events instead of current state. You can do CQRS without event sourcing (Postgres for writes, CDC into Elasticsearch for reads), and event sourcing almost always uses CQRS, because querying current state across many aggregates from raw events is impractical. I'd use CQRS when read patterns differ a lot from writes; event sourcing only when the history itself is a requirement, like a financial ledger or an audit-heavy workflow.

**Follow-up: how do you change the shape of an event that's been stored for years?** You can't edit stored events, so you version them: new code writes `v2`, and an **upcaster** converts old `v1` events to `v2` when they are read. Additive changes (new optional fields) are easiest; renaming or splitting events needs upcasters or a one-off migration into a new stream.

</details>

## Service discovery

### Understand
In dynamic environments instances come and go with new IPs. Callers need to find healthy instances.

**Why it's needed.** In the old world, a service lived on a fixed server with a fixed IP in a config file. With autoscaling and containers, instances start and stop all the time, each with a new IP, and some are unhealthy. A caller needs an up-to-date list of *healthy* instances, and someone has to spread requests across them.

| Approach | How | Examples |
|---|---|---|
| **Server-side discovery** | Caller hits a stable address; a load balancer or proxy picks the instance | Kubernetes Service (ClusterIP + kube-proxy), AWS ALB, service mesh sidecars |
| **Client-side discovery** | Caller queries a registry and load-balances itself | Netflix Eureka + Ribbon, Consul with client libraries, gRPC with xDS |
| **DNS-based** | Name resolves to instance IPs | Kubernetes headless Services, Route 53, AWS Cloud Map |

In Kubernetes you rarely build this yourself: `orders.prod.svc.cluster.local` resolves via CoreDNS to the Service's virtual IP, and kube-proxy (or Cilium's eBPF) routes to a ready pod. The list of ready pods (the **EndpointSlice**) is updated automatically by readiness probes, so a pod failing its probe stops receiving traffic within seconds.

**Server-side vs client-side, in one sentence each.** Server-side keeps clients simple (they call one address) but adds a hop; client-side avoids the hop and allows smarter balancing (for example, least-loaded), but every client needs the library and the logic.

**Trap:** DNS caching. JVMs historically cached DNS forever; clients that resolve once at start-up miss changes. Know your client's TTL behaviour.

**Trap:** long-lived connections (gRPC, HTTP/2) to a Kubernetes ClusterIP. The connection is balanced once, when it opens, and then every request rides it to the same pod. New pods get no traffic. Use a headless Service with client-side balancing, or a mesh or proxy that balances per request.

## The resilience toolkit

**Why this toolkit exists.** In a chain of services, one slow dependency is worse than a dead one. A dead service fails fast; a slow one holds your threads and connections hostage while you wait. If every request to your service waits 30 seconds for a stuck dependency, your thread pool fills up within seconds and you stop serving *everything*, including requests that never needed that dependency. That's a **cascading failure**, and these tools exist to stop it.

```
Users ─► API (200 threads) ─► Recommendations (slow: 10 s)
         all 200 threads blocked waiting ⇒ API returns errors for EVERY page
```

### Timeouts
Every network call needs one, shorter than the caller's own timeout (**timeout budgets** shrink as you go deeper). No timeout means one slow dependency ties up every thread.

**How to set one.** Look at the dependency's normal latency: if its p99 is 150 ms, a timeout of 300–500 ms catches real problems without failing normal slow requests. Then check the budget: if your own client gives you 2 seconds and you make two sequential calls, each must time out well under 1 second. Set both **connect** timeouts (short, e.g. 1 s: a host that doesn't accept connections is down) and **read** timeouts (based on p99). Many libraries default to *no* timeout, so check.

### Retries with exponential backoff and jitter
Retry only **idempotent** operations and **transient** errors (timeouts, 503, throttling), with backoff `random(0, min(cap, base × 2^n))`. Use **retry budgets** (for example, retries ≤ 10% of requests) so retries can't multiply load during an outage. Retry at one layer only.

**Why backoff and jitter.** If a service blips and 1,000 clients retry immediately, then again after exactly 1 s, then exactly 2 s, they hit the recovering service in synchronised waves and knock it over again. Exponential backoff spreads retries over increasing intervals; **jitter** (randomness) breaks the synchronisation so retries arrive as a smooth trickle.

```
attempt 1 fails → wait random(0, 100 ms)
attempt 2 fails → wait random(0, 200 ms)
attempt 3 fails → wait random(0, 400 ms)
attempt 4 fails → give up, return error (or DLQ)
```

**Why retry at one layer only.** If the browser retries 3 times, the API gateway retries 3 times, and the service retries its database 3 times, one user click can become 27 database calls during an outage. Pick the layer closest to the failure and turn retries off elsewhere.

### Circuit breaker
Stops calling a dependency that's failing, so you fail fast and give it room to recover.

```
CLOSED ──(failure rate > 50% over last N calls)──► OPEN ──(wait 30 s)──► HALF-OPEN
  ▲                                                                      │
  └────────────(trial calls succeed)─────────────────────────────────────┘
                                         (trial calls fail) ──► OPEN
```
In **OPEN**, calls fail immediately, ideally with a **fallback** (cached data, a default, a degraded feature). Libraries: Resilience4j (Java), Polly (.NET); service meshes like Istio can do it as outlier detection.

> **Analogy** — An electrical circuit breaker trips when there's a fault, so the wiring doesn't catch fire. You don't keep flipping it back on every second; you wait, then try once. If it trips again, you wait longer.

**A typical Resilience4j setup, explained.** Sliding window of the last 100 calls; open if more than 50% fail **or** more than 50% are slower than 2 s (slow calls count, because slowness is what causes cascading failures); minimum 20 calls before judging (so 1 failure out of 2 doesn't trip it); stay open 30 s; then allow 5 trial calls in half-open.

### Bulkheads
Isolate resources so one failing dependency can't take everything down: separate thread pools or connection pools per downstream, separate queues per tenant or priority, separate node pools per workload.

> **Analogy** — Ships are divided into watertight compartments (bulkheads). A hole floods one compartment, not the whole ship.

> **From your work** — Your Scope 3 consumer isolated failures per emission category, so one category's bad data didn't fail the file, and the per-queue SQS limiter kept LCA sensitivity jobs from starving other work. Both are bulkheads; name them that way.

### Back-pressure
When a consumer can't keep up, tell the producer to slow down instead of buffering without limit. Forms: bounded queues that block or reject; TCP flow control; reactive streams' `request(n)`; HTTP 429 or 503 with `Retry-After`; Kafka consumers simply not polling. The opposite of back-pressure is an unbounded in-memory queue, which ends in an out-of-memory crash.

### Load shedding and graceful degradation
When overloaded, reject low-priority work early (cheaply, at the edge) to protect the important work, and turn off expensive non-essential features (recommendations, personalisation) before core flows fail.

**How the tools fit together on one call:**

```
request ─► bulkhead (max 20 concurrent calls to Payments)
        ─► circuit breaker (open? → fallback immediately)
        ─► retry (only if idempotent, max 2, backoff + jitter)
        ─► timeout (500 ms per attempt)
        ─► Payments service
```

### Say it
> **2 minutes** — For resilience between services, I start with timeouts on every call, sized from the dependency's p99 and the caller's own deadline. Retries go only on idempotent calls and transient errors, with exponential backoff and jitter and a retry budget, so we don't amplify an outage. A circuit breaker wraps each dependency: once the failure rate crosses a threshold it opens and we fail fast with a fallback, then it half-opens to probe recovery. Bulkheads, meaning separate pools per dependency, stop one slow service from exhausting all our threads. And at the system level, back-pressure and load shedding: bounded queues, 429s with `Retry-After`, and dropping low-priority work first.

<details class="q"><summary>Scenario: the recommendations service slows to 10-second responses and your product page, which calls it, goes down. Why, and how do you fix it?</summary>

The product page's request threads all block waiting on recommendations, so the pool is exhausted and even requests that don't need recommendations fail: a cascading failure. Fix: a timeout on the recommendations call (say 200 ms, based on its normal p99), a circuit breaker that opens when it's failing so we stop waiting at all, a fallback (popular items from cache, or hide the widget), and a bulkhead (a separate, small thread or connection pool for that dependency). Longer term, load the widget asynchronously on the client so it isn't on the critical path.

**Follow-up: how would you have caught this before users did?** Alert on the dependency's latency percentiles and the circuit breaker's state changes, watch thread-pool saturation on the caller, and run a failure-injection test (add latency to the dependency in staging) to confirm the timeout and fallback actually work.

</details>

<details class="q"><summary>Interview: when should you NOT retry?</summary>

When the operation isn't idempotent and you have no idempotency key (a charge, an email, an increment). When the error isn't transient: a 400 or 422 will fail the same way every time, and a 401 or 403 needs new credentials, not another attempt. When retries are already happening at another layer. When the circuit breaker is open. And when the caller's deadline has nearly run out: a retry that can't finish in time just wastes the dependency's capacity. A 429 or 503 with `Retry-After` is retryable, but only after the time it tells you.

</details>

## Traps
- Retrying non-idempotent calls (charges, emails) without idempotency keys.
- Circuit breakers with no fallback: you just fail faster, which is still better than hanging, but say what the user sees.
- Retry storms after an outage: synchronized clients without jitter hammer the recovering service.
- Thinking the service mesh removes the need to understand these patterns; it just moves where you configure them.
- No timeout on the HTTP client because "the library has a default" (often it's infinite).
