# The senior questions, answered

These are the open questions that decide senior interviews. Each answer follows the same shape: **clarify → immediate actions → root causes → design fixes → how I'd prevent it**, ending with your own experience where it fits. Practise each out loud in about 3 minutes, then compress it to 60 seconds.

<details class="q"><summary>How would you design a system handling millions of events daily?</summary>

**Clarify:** what kind of events, how many exactly (10M/day is ~120/s; 1B/day is ~12,000/s), peak vs average, latency to process, ordering needs, can we lose or duplicate, how long to keep them, who consumes them.

**Shape of the answer:**
1. **Ingest** through a stateless, autoscaled API behind a load balancer with auth and rate limits, returning `202` once the event is durably in the log.
2. **Durable log** at the centre: Kafka (MSK) or Kinesis, partitioned by the entity that needs ordering, replication factor 3, `acks=all`.
3. **Processing** by consumer groups that scale with lag up to the partition count; idempotent writes keyed by event ID; batched database writes.
4. **Storage** split by temperature: hot queryable data in a partitioned database or DynamoDB, raw archive in S3 for replay and analytics.
5. **Failure handling:** retries with backoff, DLQs with alarms and redrive, poison-message isolation.
6. **Observability:** lag in time, end-to-end latency, DLQ depth, per-tenant throughput.

**Senior extras:** replay strategy, schema evolution with a registry, hot-key handling, cost (Kafka vs SQS at this volume), and how it grows 10×.

> **From your work** — *"I built an ingestion pipeline like this: files of up to 267K records were parsed, batched by key into Kafka with compression, consumed with semaphore-based back-pressure and offset deduplication, and KEDA scaled consumers on lag while Karpenter added nodes."*

</details>

<details class="q"><summary>How would you handle a sudden 10x traffic spike?</summary>

**Immediately:** confirm it's real (not a bot attack or retry storm); find the saturating tier (usually the database or a dependency); raise minimum capacity if autoscaling lags; enable load shedding and protect critical paths (checkout, login); serve stale cache where acceptable; turn off expensive non-essential features; tighten rate limits on abusive clients.

**Why systems fail under spikes:** autoscaling takes minutes; cold caches; DB connections multiply with instances; retries amplify load; downstream third parties throttle.

**Design for it:** headroom (run at ~60%), scheduled scale-ups for known events, CDN and caching for read paths, queues to smooth writes, connection pooling via a proxy, rate limits and circuit breakers, graceful degradation, pre-warmed capacity (over-provisioning placeholder pods), and regular load tests at 10×.

</details>

<details class="q"><summary>What happens when Kafka consumers become slower than producers?</summary>

**What happens:** lag grows; data waits in Kafka (which is fine, that's the buffer) as long as **retention exceeds the catch-up time**. If not, unconsumed data is deleted and **lost**. End-to-end latency grows; downstream freshness degrades.

**Diagnose:** lag on all partitions or one? (All → throughput; one → hot key or a stuck message.) Did the produce rate jump, or did processing time per message rise (slow DB, slow API)? Are consumers rebalancing repeatedly (processing exceeding `max.poll.interval.ms`)?

**Fix:** scale consumers up to the partition count (autoscale on lag); increase partitions if needed (accepting key remapping); make each consumer faster (batching, parallelism per key inside a consumer, caching, removing synchronous calls); move poison messages to a DLT; protect the database from the extra consumers; tune `max.poll.records` and the poll interval so slow batches don't trigger rebalances.

**Prevent:** lag-in-time alerts, capacity planning with headroom, load tests, and retention sized for worst-case recovery.

> **From your work** — *"Our consumer deliberately stopped polling when all processing slots were full, so slowness showed up as lag in Kafka rather than as memory growth, and KEDA scaled pods on that lag."*

</details>

<details class="q"><summary>How would you prevent duplicate message processing?</summary>

**Accept the premise:** every broker delivers at least once in practice (consumer crashes after processing but before ack/commit; visibility timeouts; producer retries). So prevent duplicate **effects**, not duplicate deliveries.

1. **Idempotent producers** (Kafka `enable.idempotence`, SQS FIFO deduplication IDs) to avoid duplicates at the source.
2. **Unique IDs** on every message (business ID or event ID).
3. **Idempotent consumers:** record processed IDs in a table with a unique constraint **in the same transaction** as the side effect; or use upserts and absolute writes; or version checks.
4. **External side effects** (payments, emails): pass an idempotency key to the provider; store the outcome.
5. **Kafka-to-Kafka:** transactions + `read_committed` give exactly-once processing.
6. **Correct ack timing:** ack/commit after processing; set visibility timeouts above p99 processing time.

**Say the boundary:** "exactly-once delivery doesn't exist across systems; exactly-once effect does, via idempotency."

</details>

<details class="q"><summary>How would you recover from a Kubernetes node failure?</summary>

**Automatic:** heartbeats stop → node `NotReady` (~40–50 s) → taints applied → pods evicted after their toleration (default 5 minutes) → ReplicaSets recreate pods elsewhere → Services route only to ready pods → Karpenter or Cluster Autoscaler replace capacity.

**Manual attention:** StatefulSet pods aren't recreated until the old pod is confirmed gone (delete the Node object or force-delete after confirming the instance is dead); EBS volumes may remain attached to the dead instance; check PDBs and capacity in that AZ.

**Make it a non-event:** ≥2–3 replicas spread across nodes and AZs (topology spread constraints, anti-affinity), PDBs, readiness probes, per-AZ headroom, shorter `tolerationSeconds` for latency-critical services, managed node auto-repair, and stateful data replicated at the application level (or managed services) rather than relying on one volume.

</details>

<details class="q"><summary>How would you reduce infrastructure costs without compromising reliability?</summary>

**Measure:** tag everything; cost per service, team, environment; find the top 5 line items (usually compute, databases, data transfer/NAT, storage, observability).

**Compute:** right-size requests from real usage (VPA recommendations); Karpenter consolidation for bin-packing; Spot for stateless, fault-tolerant and checkpointed work with broad instance diversity; Graviton; Savings Plans for the baseline; scale non-prod to zero off-hours.

**Data:** right-size databases (Performance Insights); reserved instances for steady DBs; Aurora I/O-Optimized vs Standard by I/O profile; storage tiering and lifecycle rules; delete orphaned volumes and snapshots; gp3 over gp2.

**Network:** VPC endpoints instead of NAT for AWS traffic; avoid needless cross-AZ chatter; CDN caching.

**Observability:** log retention, sampling, metric cardinality.

**Guardrails:** keep per-AZ headroom, PDBs, on-demand for stateful and long-running jobs, and watch SLOs while you cut.

> **From your work** — *"We kept long ingestion jobs on on-demand nodes because Spot's two-minute notice can't protect a two-hour job: cost optimisation has to respect workload shape. And on the LLM side, prompt caching plus tool-output caps cut the computed input cost per agent call by up to 40%."*

</details>

<details class="q"><summary>How would you troubleshoot increasing application latency?</summary>

**Scope:** which endpoints, which percentile, which instances, since when, correlated with what (deploy, traffic, data growth)?

**Follow the request:** traces to find the slow span (DB, downstream, internal). Then **USE** on resources: CPU and CPU throttling, memory and GC, thread and connection pool wait times, queue depth. Then the **database**: `pg_stat_statements`, plan changes, locks, bloat, replica lag. Then **dependencies and infrastructure**: downstream p99s, retries, DNS, noisy neighbours, cache hit rate.

**Act:** mitigate first (roll back, scale, shed), then fix the root cause, then add the missing alert.

**Rule:** gradual creep → growth (data, leaks, caches); step change → a change (deploy, config, dependency).

> **From your work** — *"A typical case for me: EXPLAIN ANALYZE showed a correlated subquery; rewriting it as a LEFT JOIN took it from 270 to 47 ms, and I verified 105,715 rows were identical before shipping."*

</details>

<details class="q"><summary>How would you deploy a new version without downtime?</summary>

**Platform:** rolling (or canary) with readiness probes, `maxUnavailable: 0`, `maxSurge` ≥ 1; `preStop` sleep so routing updates before shutdown; graceful SIGTERM handling; grace period longer than the longest request; PDBs; enough replicas.

**Compatibility:** N and N−1 run together, so APIs, events and schema must be backward compatible. Database changes follow expand → migrate → switch → contract, with `lock_timeout`, `CREATE INDEX CONCURRENTLY` and `NOT VALID` constraints.

**Risk control:** canary with automated analysis (Argo Rollouts comparing error rate and p99 against stable) and automatic rollback; feature flags to separate deploy from release; blue-green when an instant switch is required.

> **From your work** — *"Our Flyway migrations used `lock_timeout` and `NOT VALID` constraints validated separately, and our long-running workers drained their jobs on SIGTERM with a grace period of over two hours."*

</details>

<details class="q"><summary>How would you design a highly available microservices architecture?</summary>

**Principles:** redundancy at every layer across ≥3 AZs; no single points of failure; static stability (survive an AZ loss without scaling); loose coupling (async where possible); failure isolation (bulkheads, cells); safe change.

**Layers:** DNS with health checks → CDN/WAF → L7 load balancer → Kubernetes services with replicas spread across AZs, PDBs, probes, autoscaling → resilience patterns on every call (timeouts, retries with jitter, circuit breakers, fallbacks) → async messaging with DLQs → databases with synchronous standbys and pooled connections, caches with replicas → observability with SLOs → CI/CD with canaries → DR in a second region sized by RPO/RTO.

**Explain trade-offs:** microservices add network failure modes, so only split where justified; consistency across services via sagas and outboxes; cost of multi-region vs business need.

</details>

## More senior prompts to rehearse

<details class="q"><summary>Tell me about a production incident you handled.</summary>

Use **STAR with numbers**: Situation (what broke, impact), Task (your role), Action (how you diagnosed: metrics, traces, logs; the mitigation; the root-cause fix), Result (time to mitigate, what changed after: alerts, runbooks, design fixes). Close with the lesson. Pick a real one from your RCA and on-call work, for example a slow-query regression on the 187 GB database or a pipeline backlog, and rehearse it to 2 minutes.

</details>

<details class="q"><summary>Tell me about a technical decision you made that you'd change today.</summary>

Pick something honest and show the reasoning that changed: for example, *"We used `@TransactionalEventListener(AFTER_COMMIT)` with async handlers for derived updates. It was simple and correct for rollbacks, but a pod dying after commit loses the event, so we needed reconciliation crons. Today I'd use a transactional outbox with a relay, which makes the event durable with the commit."* Or Event Hubs vs MSK, or push-based deploys vs GitOps.

</details>

<details class="q"><summary>How do you approach a migration (for example cloud-to-cloud or database)?</summary>

Inventory and dependencies → target architecture with infrastructure as code → migrate stateless parts first → data migration with replication or CDC, verification (counts, checksums, sampled comparisons) and a rollback plan → parallel runs where possible → staged cutover with a freeze window → monitoring and a rollback trigger → decommission later. Your Azure → AWS move (AKS → EKS, Event Hubs → SQS for some paths, Blob → S3, Azure Postgres → RDS) and the SBTi v1/v2 parallel run for 5 months are both strong stories.

</details>

<details class="q"><summary>How do you lead technically without formal authority?</summary>

Design docs with options and trade-offs written down; involve people early; decide with data (benchmarks, prototypes); code reviews that teach; unblock others; own the unglamorous work (on-call, migrations, verification scripts). As the most senior engineer at GreenStitch you ran task assignment, stand-ups, sprint management, code reviews, client calls and requirements. Describe it as "senior engineer responsibilities", with concrete examples of a decision you drove.

</details>
