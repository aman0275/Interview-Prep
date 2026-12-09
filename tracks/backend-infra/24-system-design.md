# System design playbook

## Why system design interviews exist

A system design interview is a simulation of the first design meeting for a new feature: a vague problem, limited time, and a colleague who wants to see how you think. There's no single right answer. The interviewer is judging whether you would be safe to give an ambiguous, important project to: whether you ask the right questions, size the problem, pick reasonable building blocks, spot what will break, and explain trade-offs clearly.

> **Analogy** — It's like an architect's first meeting with a client. A good architect doesn't start drawing a staircase. They ask how many people will live there, the budget, the plot size and what matters most, then sketch the overall shape, and only then detail the tricky parts like the foundations on a slope.

**What a weak answer looks like:** jumping straight to "I'd use Kafka and Cassandra", drawing 15 boxes with no numbers, never mentioning failures, and going silent while thinking. **What a strong answer looks like:** clarifies scope, does quick maths, draws a simple working design first, traces one request through it, then goes deep on the two or three hardest parts with explicit trade-offs and failure handling.

## The framework (45–60 minutes)

| Phase | Time | What you do | What they're judging |
|---|---|---|---|
| **1. Requirements** | 5 min | Functional (what it does) and non-functional (scale, latency, consistency, availability, durability). Agree on scope. | Do you ask before building? |
| **2. Estimates** | 3–5 min | Requests/s (average and peak), storage per day and per year, bandwidth, read/write ratio | Can you size things? |
| **3. API and data model** | 5 min | Key endpoints or events; core entities and access patterns | Clarity, contract thinking |
| **4. High-level design** | 10 min | Boxes and arrows: clients, edge, services, data stores, queues. Trace one request end to end. | Can you build a working whole? |
| **5. Deep dives** | 15–20 min | The 2–3 hardest parts: scaling the hot path, consistency, failure handling | Depth, trade-offs |
| **6. Wrap-up** | 5 min | Bottlenecks, failure modes, monitoring, what you'd do next, what you'd change at 10× | Senior judgement |

> **Rule of thumb** — Drive the conversation. Say what you're doing ("Let me pin down requirements, then do quick estimates") and check in ("I'd like to go deep on the ingestion path; is that where you want to focus?").

### Each phase, in more detail

**1. Requirements.** Split them into functional ("users can upload files and see results") and non-functional ("no data loss once accepted, results within 5 minutes, 99.9% available"). The non-functional ones drive almost every technical choice, so ask about them explicitly: How many users and requests? Read-heavy or write-heavy? Is stale data acceptable, and for how long? What happens if we lose a message? Global or one region? Then write down what's out of scope, so you don't spend 10 minutes on login.

**2. Estimates.** The point isn't precision; it's knowing whether you need one database or fifty. Round aggressively (1 day ≈ 10⁵ seconds). Compute average and peak requests per second, storage per day and per year, and the read/write ratio. Then *say what the numbers mean*: "3,000 writes per second at peak is fine for one well-tuned Postgres with batching; 90 TB a year means raw data goes to object storage."

**3. API and data model.** Two or three key endpoints or events with their important fields (including an idempotency key for writes), and the main entities with their **access patterns** ("fetch a tenant's events by time range", "look up by event ID"). Access patterns decide keys, indexes and partitioning.

**4. High-level design.** Start simple and complete: client → edge → service → database, plus a queue if work is asynchronous. Then **trace one request end to end** out loud. This proves the design works before you optimise it.

**5. Deep dives.** Pick the riskiest parts (often the write path at peak, consistency or duplicates, and a failure scenario). For each, state the problem, two options, the trade-off and your choice.

**6. Wrap-up.** Name the bottleneck at 10×, the failure you worry most about, how you'd monitor it (SLOs, lag, DLQ), and what you'd build next. This is where seniority shows.

### Numbers to have ready
- 1 day ≈ 86,400 s ≈ 10⁵ s. So **1M/day ≈ 12/s**, **100M/day ≈ 1,200/s**, **1B/day ≈ 12,000/s**. Peak ≈ 2–5× average.
- Memory read ~100 ns; SSD random read ~100 µs; same-AZ network round trip ~0.5 ms; cross-region ~50–150 ms.
- A single Postgres primary: thousands to tens of thousands of simple writes/s with good hardware and batching; much higher reads with caching and replicas.
- Redis: ~100k+ ops/s per shard. Kafka: hundreds of MB/s per broker. One Kafka partition: ~10 MB/s is a safe planning figure.
- 1 KB × 100M/day = 100 GB/day ≈ 36 TB/year.

**How to use these numbers in the room.** They turn opinions into decisions. "Cross-region is 50–150 ms, so a synchronous cross-region write on every checkout adds visible latency; I'll replicate asynchronously and accept a small RPO." "Each Kafka partition handles about 10 MB/s; at 15 MB/s peak, 48 partitions gives plenty of headroom and lets us scale consumers to 48." "Memory is 1,000× faster than SSD, so a hot-key lookup belongs in Redis, not a database round trip."

**A worked estimate, spoken aloud.** "100M events a day is about 1,200 per second on average. Peaks are usually 3–5× average, so I'll design for about 5,000 per second. At 1 KB each that's 5 MB/s at peak, which Kafka handles easily with a handful of partitions, but I'll use more partitions for consumer parallelism. Storage is 100 GB a day, around 36 TB a year, so I don't want all of that in Postgres; raw goes to S3 and only processed, queryable data stays hot."

## Worked design 1: an event pipeline handling millions of events a day

**Prompt:** *"Design a system that ingests events from many producers (devices, apps, partner files), processes them, and stores results for querying. Expect 50M events/day, growing 5×."*

### Requirements (ask, then state)
- Functional: accept events via HTTP API and file upload; validate; enrich; compute derived values; store raw and processed; query by tenant and time; replay after bugs.
- Non-functional: no event loss once accepted; duplicates tolerated but no double-counting; per-entity ordering; processing within minutes; 99.9% availability of ingestion; multi-tenant isolation.

### Estimates
- 50M/day ≈ 600/s average, ~3,000/s peak; at 5× growth ~15,000/s peak.
- 1 KB/event → 50 GB/day raw → ~18 TB/year; 5× → 90 TB/year (so raw goes to object storage, hot data to a database with partitioning).

### API sketch
```
POST /v1/events            Idempotency-Key per event batch; body: [{event_id?, tenant, entity, ts, type, payload}]
   → 202 Accepted {accepted: n, rejected: [{index, reason}]}
POST /v1/uploads           → {upload_url (pre-signed S3 PUT), upload_id}
GET  /v1/uploads/{id}      → {status: RECEIVED | PROCESSING | DONE | FAILED, counts, errors_url}
GET  /v1/results?tenant=&entity=&from=&to=&cursor=
```

**Why 202 and not 201.** The API accepts the event durably but hasn't processed it yet. 202 tells clients exactly that, and the upload status resource lets them follow progress. Pre-signed S3 URLs mean large files go straight to S3, never through our API servers.

### High-level design
```
Producers ─► API Gateway/ALB ─► Ingest API (stateless, autoscaled)
              (auth, rate limits)      │ validate, assign event_id, 202 Accepted
Partner files ─► S3 ─► S3 event ─► SQS ─► File splitter workers ─┐
                                                                 ▼
                                   Kafka topic "events.raw" (key = tenant:entity, 48+ partitions, RF3)
                                         │                       │                     │
                           Processor group (enrich,       S3 sink (Connect)      Analytics/stream
                           compute, idempotent upsert)    raw archive, replay     consumers
                                         │
                       Postgres (partitioned by month, tenant-scoped indexes)  +  Redis cache for hot queries
                                         │
                                  Query API  ◄── clients
         DLT/DLQ per stage + alarms · KEDA autoscaling on lag · OpenTelemetry tracing across hops
```

**Trace one event through it.** A device posts an event. The gateway authenticates it and applies the tenant's rate limit. The ingest API validates the schema, assigns an `event_id` if none was given, produces to `events.raw` keyed by `tenant:entity` and waits for the `acks=all` acknowledgement, then returns 202. A processor in the consumer group reads it from its partition, enriches it (reference data cached in memory or Redis), computes derived values, and in one Postgres transaction inserts the event ID into a processed-events table and upserts the results. It commits the Kafka offset after the transaction. In parallel, Kafka Connect writes the raw event to S3. The query API reads results from Postgres, with hot dashboard queries cached in Redis.

**Why Kafka in the middle and not just SQS.** We need per-entity ordering at high throughput, several independent consumers (processing, archive, analytics) reading the same stream, and replay. Kafka gives all three: partitions keyed by entity, consumer groups, and retention. SQS is still the right tool for the file-arrival notifications, where each file is one independent task.

### Deep dives to offer
1. **No loss at ingest:** the API returns 202 only after Kafka acknowledges with `acks=all`, `min.insync.replicas=2`. If Kafka is unavailable, return 503 (clients retry with backoff), or buffer through an outbox. Files land in S3 first (durable), then get split.
2. **No double counting:** every event gets an `event_id` (client-provided idempotency key, or a hash of content + source). Processors upsert with `ON CONFLICT (event_id) DO NOTHING` in the same transaction as derived updates.
3. **Ordering:** key by `tenant:entity`; processors run per-key ordered work; version checks reject stale updates.
4. **Back-pressure and scaling:** consumers pull at their own rate; KEDA scales on lag up to the partition count; database writes are batched; DB connections capped via a pooler.
5. **Failures:** transient → retry with backoff; poison events → DLT with the error, alarm, redrive tool; per-tenant isolation so one tenant's bad data doesn't block others (separate partitions, or route failing tenants to a parking topic).
6. **Replay:** raw events archived in S3 (and Kafka retention of 7 days). To reprocess after a bug: new consumer group or offset reset; idempotent processing makes replay safe.
7. **Hot tenants:** a tenant producing 50% of traffic overloads its partitions. Sub-key large tenants (`tenant:entity` already spreads them) or give them dedicated topics.
8. **Storage:** Postgres partitioned by month, with indexes on `(tenant_id, entity_id, ts)`; older partitions detached and archived; analytics on S3 with Athena or a warehouse.
9. **Observability:** lag in time per consumer group, DLQ depth, end-to-end latency (event timestamp → processed), per-tenant ingest rates.

**The idempotent processing step, in SQL.**

```sql
BEGIN;
INSERT INTO processed_events(event_id, processed_at) VALUES (:id, now())
  ON CONFLICT (event_id) DO NOTHING;                 -- 0 rows → duplicate: skip the rest
-- only if 1 row inserted:
INSERT INTO entity_totals(tenant_id, entity_id, period, total)
  VALUES (:t, :e, :p, :v)
  ON CONFLICT (tenant_id, entity_id, period) DO UPDATE SET total = entity_totals.total + EXCLUDED.total;
COMMIT;   -- then commit the Kafka offset
```

If the consumer crashes after the database commit but before the offset commit, Kafka redelivers the event, the first insert finds the ID already there, and nothing is counted twice. That's how "at-least-once delivery + idempotent processing" gives effectively-once results.

**What changes at 5× (15,000/s peak).** Kafka is still comfortable; add partitions early (they're hard to change later without breaking key ordering). Postgres becomes the pressure point: batch upserts (hundreds of rows per statement), use a connection pooler, move read-heavy dashboards to a replica or a pre-aggregated table, and if a single primary still can't keep up, shard by tenant. Raw archive and analytics stay on S3 with Athena or a warehouse.

> **From your work** — This *is* your Scope 3 ingestion pipeline, scaled up. Your real numbers: files of up to 267,408 records processed in 839 s, 89K file uploads at a 96.7% success rate, 92M activity rows. Your real design choices: a batching producer (per key, 500 or timer, GZIP), a semaphore-gated consumer with ack-after-slot, offset-id dedup, per-category fault isolation, a RETRIGGER status and reconciliation cron, KEDA on lag, Karpenter nodes, and a graceful drain. Use them, then say what you'd change at 5×: move from Event Hubs to MSK for tiered storage and transactions, add a DLT, and add an outbox for the status updates.

<details class="q"><summary>Follow-ups the interviewer is likely to ask on design 1</summary>

**"What if Kafka is down for 10 minutes?"** The ingest API can't get acknowledgements, so it returns 503 and well-behaved clients retry with backoff; file uploads still land in S3 and their SQS notifications wait. If dropping requests is unacceptable, the API writes to a local durable buffer or an outbox table and a relay publishes when Kafka is back. Either way, nothing is acknowledged that isn't durable.

**"How do you know no events were lost end to end?"** Reconciliation: count accepted events per tenant per hour at ingest (a metric or a small table), count processed events per tenant per hour, and alert on a gap that persists beyond the expected processing delay. For files, the upload record stores the expected row count and the processors report how many succeeded and failed.

**"A bug computed wrong values for 3 days. How do you fix the data?"** Deploy the fix, then replay: start a new consumer group from 3 days ago (Kafka retention covers it) or reload from the S3 archive, writing to the same tables with idempotent upserts that *recompute* rather than add (or into a new table you swap in). Rate-limit the replay so it doesn't starve live traffic.

**"How would you test this at 5× before it happens?"** A load test replaying production-shaped traffic (realistic key skew, including one huge tenant) into a staging cluster, watching lag, database CPU and p99, and running a failure drill (kill a broker, kill consumers mid-batch) during the test.

</details>

## Worked design 2: a highly available microservices platform on AWS

**Prompt:** *"Design the platform for an e-commerce company moving from a monolith to microservices. 99.95% availability target."*

**What 99.95% means in practice.** About 22 minutes of downtime per month. That rules out "a human fixes it" for most failures: a single AZ outage, a bad deploy or a node failure must be handled automatically. It also means the dependencies on the critical path (DNS, load balancer, database) each need better availability than the target, since availabilities multiply: four dependencies at 99.99% each give about 99.96% together.

```
Route 53 (latency + failover) ─► CloudFront (+ WAF, Shield) ─► ALB (3 AZs)
   ─► EKS: Gateway/Ingress ─► services (orders, payments, catalogue, users, …)
         · ≥3 replicas each, topology spread across AZs, PDBs, HPA + Karpenter
         · readiness/liveness/startup probes, graceful shutdown, Argo Rollouts canaries
         · service-to-service: timeouts, retries+jitter, circuit breakers (lib or Istio ambient mTLS)
   ─► Async backbone: MSK (domain events) + SQS per worker service, DLQs everywhere
   ─► Data: Aurora PostgreSQL (Multi-AZ, RDS Proxy) per bounded context; DynamoDB for carts/sessions;
            ElastiCache (Valkey) cluster; OpenSearch for catalogue search (fed by CDC)
   ─► Ops: Terraform (network/EKS/data stacks per account), Argo CD (apps), GitHub Actions (CI + OIDC)
           OpenTelemetry → Prometheus/Grafana/Tempo; SLO burn-rate alerts; runbooks
   ─► DR: cross-region Aurora Global Database, ECR replication, warm standby in region 2, quarterly drills
```
Key trade-offs to say aloud: checkout as an orchestrated saga (Step Functions or Temporal); the catalogue read path heavily cached and CDN-fronted; payments isolated (separate node pool and database, stricter change control); strangler-fig migration from the monolith behind the gateway, one bounded context at a time; per-AZ headroom so losing an AZ needs no scaling (static stability).

**Walk through how it survives the common failures.**

| Failure | What happens | Why users don't notice (much) |
|---|---|---|
| One pod crashes | Readiness fails, it's removed from endpoints, the Deployment replaces it | ≥3 replicas; retries on idempotent calls |
| A node dies | Pods rescheduled; Karpenter adds capacity if needed | Topology spread means no service has all replicas on one node; PDBs during voluntary drains |
| An AZ goes down | ALB stops routing to it; Aurora fails over to a standby in another AZ (~30 s) | Each AZ runs with headroom for the lost third of traffic (static stability) |
| Bad deploy | Argo Rollouts canary at 5%, analysis on error rate and latency fails, automatic rollback | Only a small slice of traffic sees it, briefly |
| Payment provider slow | Circuit breaker opens; checkout saga parks orders as "payment pending" and retries | Catalogue and browsing unaffected (bulkheads, isolated pools) |
| Region lost | Route 53 failover to warm standby; Aurora Global promotes secondary | RPO about a second of data; RTO tens of minutes; practised in drills |

**Why the checkout is a saga.** Creating an order, reserving stock, charging the card and scheduling shipment touch four services with four databases, so there's no single transaction. An orchestrator (Step Functions or Temporal) runs the steps and, if one fails, runs compensating actions (release stock, refund) so the system ends in a consistent state. The orchestrator also makes the flow visible: you can see exactly which step each order is on.

<details class="q"><summary>Follow-ups the interviewer is likely to ask on design 2</summary>

**"Why EKS and not ECS or Lambda?"** EKS if the company wants a portable platform, already has Kubernetes skills, and needs the ecosystem (Karpenter, Argo, mesh, KEDA). ECS on Fargate is simpler to run and fine for a small team with only AWS. Lambda suits spiky, event-driven pieces (image resizing, webhooks) rather than the core always-on services. A mix is normal.

**"Database per service sounds expensive. Do you really need it?"** The principle is that a service *owns* its data and no other service writes its tables. That can start as separate schemas on one Aurora cluster with separate users and permissions, and move to separate clusters for services with different load or criticality (payments). Separate clusters for every small service is usually waste.

**"How do you migrate without a big-bang cutover?"** Strangler fig behind the gateway: extract one bounded context at a time (catalogue first, as it's read-heavy and low-risk), sync its data with CDC while both run, route a small percentage of traffic, compare results, then move fully. Payments and checkout come later, once the platform patterns are proven.

</details>

## Worked design 3: a distributed job scheduler / task queue

**Prompt:** *"Users schedule jobs (run at a time or on a cron). Millions of jobs per day. Each must run once."*

- **Store:** `jobs` table (`id`, `tenant`, `next_run_at`, `status`, `attempts`, `payload`), indexed on `(status, next_run_at)`, partitioned by time if huge.
- **Dispatcher:** several replicas; each polls `SELECT … WHERE status='SCHEDULED' AND next_run_at <= now() ORDER BY next_run_at LIMIT 500 FOR UPDATE SKIP LOCKED`, marks them `QUEUED`, and pushes to SQS/Kafka. `SKIP LOCKED` lets dispatchers work in parallel without double dispatch.
- **Workers:** consume, execute with an idempotency key (`job_id + scheduled_time`), report success or failure; retries with backoff; DLQ after N attempts.
- **Leases and recovery:** jobs in `RUNNING` with an expired lease (heartbeat missed) are re-queued by a reaper.
- **Cron:** after each run, compute the next `next_run_at`.
- **Scale beyond one DB:** shard jobs by tenant or hash; or use a time-bucketed design (Redis sorted sets by timestamp per shard; DynamoDB with time-bucket partitions); or managed **EventBridge Scheduler**.
- **"Exactly once":** at-least-once dispatch + idempotent job execution.

**The job lifecycle as a state machine.**

```
SCHEDULED ──(dispatcher claims, SKIP LOCKED)──► QUEUED ──(worker picks up, takes lease)──► RUNNING
    ▲                                                                                     │   │
    │  cron: compute next_run_at                                    success ◄─────────────┘   │ failure
    └──────────────────────── SUCCEEDED ◄──────────────────────────────┘                      ▼
                                                        attempts < N → SCHEDULED (next_run_at = now + backoff)
                                                        attempts ≥ N → FAILED (DLQ, alert)
            RUNNING with lease expired (worker died) ──reaper──► SCHEDULED (attempts+1)
```

**Why `FOR UPDATE SKIP LOCKED` is the key trick.** Without it, five dispatcher replicas running the same query would all lock the same first 500 rows, and four would wait. With `SKIP LOCKED`, each dispatcher skips rows another transaction has already locked and takes the next ones, so they work in parallel and no job is claimed twice. It turns a plain Postgres table into a reliable work queue.

**Why a lease and not just "RUNNING".** If a worker crashes mid-job, the row stays `RUNNING` forever. A lease (`lease_until = now() + 2 min`, renewed by a heartbeat) lets a reaper detect dead workers and reschedule their jobs. That's also why execution must be idempotent: a slow (not dead) worker whose lease expired might still finish, so the job could run twice.

**Worked numbers.** 10M jobs a day is about 115 per second on average, with sharp peaks on the hour (everyone schedules "at 09:00"). A dispatcher batch of 500 every 200 ms across 3 replicas gives ~7,500 per second of dispatch capacity, plenty for a spike. The `(status, next_run_at)` index keeps the poll query cheap; completed jobs move to a history table or are dropped by partition so the hot table stays small.

<details class="q"><summary>Follow-ups the interviewer is likely to ask on design 3</summary>

**"Everyone schedules jobs at midnight. What happens?"** A thundering herd: millions of jobs become due at once. Add jitter for jobs that don't need an exact time, spread cron jobs across the minute by hashing the job ID, rate-limit dispatch per tenant so one tenant can't flood the workers, and autoscale workers on queue depth (KEDA) ahead of known peaks.

**"How accurate is the timing?"** Within roughly the poll interval plus queue delay, so seconds. If sub-second accuracy is needed, use a timing wheel or a sorted set in Redis with a dedicated precise dispatcher, but most business jobs don't need it.

**"Would you just use EventBridge Scheduler or Temporal?"** Often yes. EventBridge Scheduler handles millions of one-off and cron schedules without running anything; Temporal adds durable multi-step workflows with retries and timers. I'd build my own only for features they lack, like custom per-tenant fairness, or to avoid a dependency.

</details>

## Worked design 4: a notification service

Brief version: API accepts notification requests (idempotency key) → validate and store → per-channel queues (email, SMS, push) with priority queues for transactional vs marketing → channel workers call providers (SES, SNS, FCM/APNs) through outbound rate limiters per provider, with retries and failover to a secondary provider → status tracking and webhooks → user preferences and quiet hours checked before sending → dedupe window to avoid duplicates → templates versioned. Deep dives: rate limits per provider and per user, priority isolation, retry without duplicate sends, and observability on delivery rates.

```
Producers (orders, auth, marketing) ─► Notification API (idempotency key, auth)
                                           │ store request (status=ACCEPTED)
                                           ▼
                           Preference & policy check (opt-outs, quiet hours, frequency caps, dedupe)
                                           │ render template (versioned, localised)
              ┌────────────────────────────┼────────────────────────────┐
        email.high / email.low      sms.high / sms.low          push.high / push.low     (SQS queues + DLQs)
              │                            │                            │
        Email workers ─► rate limiter ─► SES (fallback: 2nd provider)   …                 → status updates
                                           │
                     Delivery events (bounces, delivered, opened) via webhooks/SNS ─► status store ─► client webhooks
```

**Why separate priority queues.** A marketing campaign to 5 million users must never delay a password-reset email. Separate high and low queues per channel, with dedicated workers (or a weighted share) for high priority, keep transactional messages fast no matter how big the campaign is.

**Why outbound rate limiters.** Providers enforce sending limits (messages per second per account, and per-destination limits for SMS). Exceeding them causes throttling or account suspension. A token bucket per provider (shared across workers, for example in Redis) keeps us under the limit; excess messages wait in the queue rather than failing.

**Avoiding duplicate sends on retry.** The provider call is the side effect we can't undo. Record "attempting send for notification X" before calling and "sent with provider ID Y" after; on retry, check the record first, and pass our notification ID as the provider's idempotency or deduplication key where supported. A short dedupe window (for example, same user + same template + same payload within 10 minutes) also catches upstream services that publish the same event twice.

<details class="q"><summary>Follow-ups the interviewer is likely to ask on design 4</summary>

**"The email provider goes down. What happens?"** Calls fail and the circuit breaker for that provider opens; high-priority messages fail over to the secondary provider, low-priority ones wait in the queue and retry with backoff once the breaker half-opens. DLQs catch messages that exhaust retries, with alerts. Status stays "pending" so clients can see what's delayed.

**"How do you handle a user with 10 devices for push?"** Store device tokens per user, fan out one push per active token, and clean up tokens the provider reports as invalid. Respect per-user frequency caps across all devices so the user isn't spammed.

**"How do you measure success?"** Per channel and provider: accepted → sent → delivered rates, provider error codes, end-to-end latency for high-priority messages (with an SLO, for example 99% of password resets delivered to the provider within 10 seconds), bounce and complaint rates for email reputation, and queue age.

</details>

## How senior candidates stand out in system design

- **Start with requirements and numbers**, and let them drive choices out loud.
- **Name failure modes** for every component you draw, and what happens when it fails.
- **Talk about operations:** deploys, migrations, monitoring, on-call, cost.
- **Evolve the design:** "At today's scale, one Postgres is fine; at 10× I'd add X; at 100× Y."
- **Trade-offs, not perfection:** state what you're giving up.
- **Use your experience:** "When we did this, the thing that actually bit us was…"

### Phrases that show seniority

- "Before I pick a database, what's the read/write ratio and how stale can reads be?"
- "Let me trace one request through this to check it works before we optimise."
- "The risk I'm most worried about here is the hot tenant; here's how I'd contain it."
- "I'm choosing at-least-once with idempotent writes rather than trying for exactly-once across systems, because…"
- "For version one I'd keep this in Postgres; the trigger for moving it to X would be Y."
- "How would we know it's broken? I'd alert on lag in seconds and DLQ depth, not on CPU."

### Common mistakes

- **Over-engineering on day one:** Kafka, Cassandra, Kubernetes and a service mesh for 50 requests a second. Interviewers want you to match the design to the numbers.
- **Never mentioning failure:** every arrow can fail; say what happens.
- **Hand-waving consistency:** "it's eventually consistent" without saying how long, what the user sees, and how duplicates are handled.
- **Ignoring the data model:** the access patterns decide keys, indexes and partitioning, which decide whether the design scales.
- **Talking non-stop or going silent:** think aloud, but check in with the interviewer so they can steer you to what they care about.

<details class="q"><summary>Interview: "Design a URL shortener" — the 10-minute version</summary>

**Requirements:** create a short link for a long URL; redirect quickly; optional custom alias and expiry; 100M new links a month, reads 100× writes. **Estimates:** ~40 writes/s, ~4,000 reads/s average, peaks of ~20,000 reads/s; 100M × 500 bytes ≈ 50 GB a month. **Design:** a create API generates a short code (base62 of a unique ID from a sequence or a Snowflake-style generator, 7 characters gives 62⁷ ≈ 3.5 trillion codes) and stores `code → url` in a key-value store (DynamoDB, or Postgres to start). Redirects are a `GET /{code}` that checks a cache (Redis or CDN edge) then the store and returns a 301 (cacheable, cheaper) or 302 (if we need click analytics on every hit). **Deep dives:** hot links cached at the CDN; click analytics sent asynchronously to a queue rather than written on the redirect path; abuse prevention (rate limits, malware URL checks); expiry via TTL.

**Follow-up: why not hash the URL for the code?** Hashes collide when truncated to 7 characters, so you'd need collision checks; and the same URL from two users would get the same code, which breaks per-user analytics and deletion. A unique ID encoded in base62 avoids both.

</details>
