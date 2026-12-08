# System design playbook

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

### Numbers to have ready
- 1 day ≈ 86,400 s ≈ 10⁵ s. So **1M/day ≈ 12/s**, **100M/day ≈ 1,200/s**, **1B/day ≈ 12,000/s**. Peak ≈ 2–5× average.
- Memory read ~100 ns; SSD random read ~100 µs; same-AZ network round trip ~0.5 ms; cross-region ~50–150 ms.
- A single Postgres primary: thousands to tens of thousands of simple writes/s with good hardware and batching; much higher reads with caching and replicas.
- Redis: ~100k+ ops/s per shard. Kafka: hundreds of MB/s per broker. One Kafka partition: ~10 MB/s is a safe planning figure.
- 1 KB × 100M/day = 100 GB/day ≈ 36 TB/year.

## Worked design 1: an event pipeline handling millions of events a day

**Prompt:** *"Design a system that ingests events from many producers (devices, apps, partner files), processes them, and stores results for querying. Expect 50M events/day, growing 5×."*

### Requirements (ask, then state)
- Functional: accept events via HTTP API and file upload; validate; enrich; compute derived values; store raw and processed; query by tenant and time; replay after bugs.
- Non-functional: no event loss once accepted; duplicates tolerated but no double-counting; per-entity ordering; processing within minutes; 99.9% availability of ingestion; multi-tenant isolation.

### Estimates
- 50M/day ≈ 600/s average, ~3,000/s peak; at 5× growth ~15,000/s peak.
- 1 KB/event → 50 GB/day raw → ~18 TB/year; 5× → 90 TB/year (so raw goes to object storage, hot data to a database with partitioning).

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

> **From your work** — This *is* your Scope 3 ingestion pipeline, scaled up. Your real numbers: files of up to 267,408 records processed in 839 s, 89K file uploads at a 96.7% success rate, 92M activity rows. Your real design choices: a batching producer (per key, 500 or timer, GZIP), a semaphore-gated consumer with ack-after-slot, offset-id dedup, per-category fault isolation, a RETRIGGER status and reconciliation cron, KEDA on lag, Karpenter nodes, and a graceful drain. Use them, then say what you'd change at 5×: move from Event Hubs to MSK for tiered storage and transactions, add a DLT, and add an outbox for the status updates.

## Worked design 2: a highly available microservices platform on AWS

**Prompt:** *"Design the platform for an e-commerce company moving from a monolith to microservices. 99.95% availability target."*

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

## Worked design 3: a distributed job scheduler / task queue

**Prompt:** *"Users schedule jobs (run at a time or on a cron). Millions of jobs per day. Each must run once."*

- **Store:** `jobs` table (`id`, `tenant`, `next_run_at`, `status`, `attempts`, `payload`), indexed on `(status, next_run_at)`, partitioned by time if huge.
- **Dispatcher:** several replicas; each polls `SELECT … WHERE status='SCHEDULED' AND next_run_at <= now() ORDER BY next_run_at LIMIT 500 FOR UPDATE SKIP LOCKED`, marks them `QUEUED`, and pushes to SQS/Kafka. `SKIP LOCKED` lets dispatchers work in parallel without double dispatch.
- **Workers:** consume, execute with an idempotency key (`job_id + scheduled_time`), report success or failure; retries with backoff; DLQ after N attempts.
- **Leases and recovery:** jobs in `RUNNING` with an expired lease (heartbeat missed) are re-queued by a reaper.
- **Cron:** after each run, compute the next `next_run_at`.
- **Scale beyond one DB:** shard jobs by tenant or hash; or use a time-bucketed design (Redis sorted sets by timestamp per shard; DynamoDB with time-bucket partitions); or managed **EventBridge Scheduler**.
- **"Exactly once":** at-least-once dispatch + idempotent job execution.

## Worked design 4: a notification service

Brief version: API accepts notification requests (idempotency key) → validate and store → per-channel queues (email, SMS, push) with priority queues for transactional vs marketing → channel workers call providers (SES, SNS, FCM/APNs) through outbound rate limiters per provider, with retries and failover to a secondary provider → status tracking and webhooks → user preferences and quiet hours checked before sending → dedupe window to avoid duplicates → templates versioned. Deep dives: rate limits per provider and per user, priority isolation, retry without duplicate sends, and observability on delivery rates.

## How senior candidates stand out in system design

- **Start with requirements and numbers**, and let them drive choices out loud.
- **Name failure modes** for every component you draw, and what happens when it fails.
- **Talk about operations:** deploys, migrations, monitoring, on-call, cost.
- **Evolve the design:** "At today's scale, one Postgres is fine; at 10× I'd add X; at 100× Y."
- **Trade-offs, not perfection:** state what you're giving up.
- **Use your experience:** "When we did this, the thing that actually bit us was…"
