# The senior questions, answered

These are the open questions that decide senior interviews. Each answer follows the same shape: **clarify → immediate actions → root causes → design fixes → how I'd prevent it**, ending with your own experience where it fits. Practise each out loud in about 3 minutes, then compress it to 60 seconds.

**Why this shape works.** Open questions like "what happens when traffic spikes 10×?" have no single answer, and the interviewer is listening for *how you think under pressure*. Clarifying shows you don't solve the wrong problem. Immediate actions show you protect users first. Root causes show you understand the mechanics. Design fixes and prevention show you make the problem go away for good, which is what separates a senior engineer from someone who's good at firefighting.

> **Rule of thumb** — If you only have 60 seconds, say one clarifying question, the first two things you'd do, the most likely root cause, and the one design change that prevents it. Then offer to go deeper: "I can go into the database side if that's useful."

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

**Why a durable log is the centre of the design.** It decouples producers from consumers: producers can keep writing at peak while consumers catch up at their own pace, a slow or broken consumer doesn't lose data, and new consumers (analytics, search indexing) can be added later and read the same history. Without it, the ingest API would have to call every downstream system synchronously, and the slowest one would decide how fast we can accept events.

```
producers ─► ingest API ─► [ durable log: partitioned, replicated, retained ] ─► consumer group A (processing)
                 202 once acked                                      ├─► consumer group B (S3 archive)
                                                                     └─► consumer group C (analytics)
```

> **From your work** — *"I built an ingestion pipeline like this: files of up to 267K records were parsed, batched by key into Kafka with compression, consumed with semaphore-based back-pressure and offset deduplication, and KEDA scaled consumers on lag while Karpenter added nodes."*

**Follow-up: "Kafka or SQS for this?"** SQS if each event is an independent task, ordering doesn't matter (or FIFO's throughput is enough), and nobody needs replay: zero operations and per-message retries with DLQs built in. Kafka (or Kinesis) when you need per-key ordering at high throughput, several consumer groups reading the same stream, or replay from retention. At billions of small events a day, Kafka is usually cheaper per message too.

**Follow-up: "How do you evolve the event schema without breaking consumers?"** Use a schema registry (Avro or Protobuf) with backward-compatible rules: only add optional fields with defaults, never remove or retype a field consumers use. Deploy consumers that understand the new field before producers send it. For breaking changes, publish a new versioned topic and run both until consumers migrate.

</details>

<details class="q"><summary>How would you handle a sudden 10x traffic spike?</summary>

**Immediately:** confirm it's real (not a bot attack or retry storm); find the saturating tier (usually the database or a dependency); raise minimum capacity if autoscaling lags; enable load shedding and protect critical paths (checkout, login); serve stale cache where acceptable; turn off expensive non-essential features; tighten rate limits on abusive clients.

**Why systems fail under spikes:** autoscaling takes minutes; cold caches; DB connections multiply with instances; retries amplify load; downstream third parties throttle.

**Design for it:** headroom (run at ~60%), scheduled scale-ups for known events, CDN and caching for read paths, queues to smooth writes, connection pooling via a proxy, rate limits and circuit breakers, graceful degradation, pre-warmed capacity (over-provisioning placeholder pods), and regular load tests at 10×.

**How the failure actually cascades.** Traffic jumps 10×. HPA notices after a scrape interval and asks for more pods; Karpenter needs a minute or two for new nodes; new pods take time to start and warm their JVMs and caches. Meanwhile existing pods are saturated, latency rises, clients time out and **retry**, which adds even more load. The new pods each open their own database connections, so the database hits its connection limit just as it's busiest. A traffic spike becomes a database outage. Every "design for it" item above breaks one link in that chain.

```
10× traffic ─► pods saturate ─► latency ↑ ─► client timeouts ─► retries (load ×2–3)
                    │                                                 │
             autoscale (minutes) ─► many new pods ─► DB connections ×N ─► DB falls over
Breakers:  headroom · CDN/cache · rate limits · retry budgets+jitter · RDS Proxy/PgBouncer · load shedding
```

**Load shedding, concretely.** When the service is overloaded, rejecting some requests quickly (HTTP 503 with `Retry-After`) is better than accepting all of them and timing out on every one. Prioritise: checkout and login get capacity first; recommendations and analytics are dropped first. An adaptive concurrency limit (accept only as many in-flight requests as the service can finish within its latency target) does this automatically.

**Follow-up: "How do you tell a real spike from an attack?"** Look at who is sending: a real event (a sale, a TV mention) is spread across many users, IPs and normal user journeys; an attack or scraper concentrates on a few IPs, ASNs, user agents or one endpoint, with odd patterns (no static assets, no login). WAF rate-based rules and bot control handle the second; capacity handles the first. A retry storm shows up as the same clients repeating requests after errors.

**Follow-up: "Marketing tells you about a big launch next week. What do you do?"** Load test at the expected peak plus margin; pre-scale (raise HPA minimums, pre-provision nodes with placeholder pods); warm caches; check third-party quotas; agree a degradation plan (which features to turn off); set up a war room with dashboards; and freeze risky deploys around the launch.

</details>

<details class="q"><summary>What happens when Kafka consumers become slower than producers?</summary>

**What happens:** lag grows; data waits in Kafka (which is fine, that's the buffer) as long as **retention exceeds the catch-up time**. If not, unconsumed data is deleted and **lost**. End-to-end latency grows; downstream freshness degrades.

**Diagnose:** lag on all partitions or one? (All → throughput; one → hot key or a stuck message.) Did the produce rate jump, or did processing time per message rise (slow DB, slow API)? Are consumers rebalancing repeatedly (processing exceeding `max.poll.interval.ms`)?

**Fix:** scale consumers up to the partition count (autoscale on lag); increase partitions if needed (accepting key remapping); make each consumer faster (batching, parallelism per key inside a consumer, caching, removing synchronous calls); move poison messages to a DLT; protect the database from the extra consumers; tune `max.poll.records` and the poll interval so slow batches don't trigger rebalances.

**Prevent:** lag-in-time alerts, capacity planning with headroom, load tests, and retention sized for worst-case recovery.

**The catch-up maths.** Producers write 5,000 messages/s; consumers manage 4,000/s. Lag grows by 1,000/s, so 3.6 million messages an hour. If you then scale consumers to 8,000/s, they drain the backlog at 3,000/s net, which takes 20 minutes per hour of backlog. If retention is 24 hours and the problem lasted 30 hours unnoticed, the oldest 6 hours of unconsumed data are already gone. That's why lag *in time* ("the oldest unprocessed message is 40 minutes old") is the alert that matters, not lag in messages.

**The rebalance death spiral.** A consumer takes too long between polls (a slow batch, a blocked semaphore) and exceeds `max.poll.interval.ms`. The group coordinator assumes it's dead and rebalances, moving its partitions to other consumers, which pauses everyone. The uncommitted batch is reprocessed elsewhere, also slowly, triggering another rebalance. Throughput falls to near zero while CPU looks busy. Fixes: smaller `max.poll.records`, a longer poll interval, cooperative-sticky assignment to reduce stop-the-world rebalances, static group membership for planned restarts, and moving slow work off the poll thread.

> **From your work** — *"Our consumer deliberately stopped polling when all processing slots were full, so slowness showed up as lag in Kafka rather than as memory growth, and KEDA scaled pods on that lag."*

**Follow-up: "You're already at one consumer per partition. Now what?"** Scale inside each consumer: process different keys from the same partition in parallel while keeping per-key order (for example, Confluent's parallel consumer or a key-hashed worker pool), batch database writes, and remove synchronous downstream calls. Or add partitions, accepting that keys move to new partitions (ordering is only guaranteed per partition, so drain or pause producers for keys that strictly need order during the change).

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

**Where duplicates come from, as a timeline.**

```
consumer: read msg ─► write to DB (committed) ─► 💥 crash before committing offset / deleting from SQS
broker:   no ack received ─► redeliver msg to another consumer ─► DB write happens AGAIN unless idempotent
```

Nothing is wrong with the broker here; it did exactly what at-least-once promises. The only place to stop the duplicate effect is the consumer's write.

**"Absolute writes" vs "relative writes".** `SET balance = 150` is idempotent (doing it twice leaves 150). `SET balance = balance + 50` isn't (doing it twice adds 100). Prefer absolute writes or upserts of computed values where possible; when you must apply deltas, guard them with a processed-IDs table in the same transaction.

**Follow-up: "Why must the processed-ID insert be in the same transaction?"** If you record the ID first and crash before the side effect, the retry skips the message and the effect never happens (lost). If you do the effect first and crash before recording the ID, the retry repeats it (duplicate). Only one atomic transaction covering both avoids both failure modes. When the side effect is outside the database (an email), use the provider's idempotency key or an outbox, because no single transaction can cover both.

**Follow-up: "How long do you keep processed IDs?"** At least as long as a duplicate could arrive: broker retention plus the longest replay you'd do. Partition the table by day and drop old partitions, or use a TTL in Redis or DynamoDB for very high volumes.

</details>

<details class="q"><summary>How would you recover from a Kubernetes node failure?</summary>

**Automatic:** heartbeats stop → node `NotReady` (~40–50 s) → taints applied → pods evicted after their toleration (default 5 minutes) → ReplicaSets recreate pods elsewhere → Services route only to ready pods → Karpenter or Cluster Autoscaler replace capacity.

**Manual attention:** StatefulSet pods aren't recreated until the old pod is confirmed gone (delete the Node object or force-delete after confirming the instance is dead); EBS volumes may remain attached to the dead instance; check PDBs and capacity in that AZ.

**Make it a non-event:** ≥2–3 replicas spread across nodes and AZs (topology spread constraints, anti-affinity), PDBs, readiness probes, per-AZ headroom, shorter `tolerationSeconds` for latency-critical services, managed node auto-repair, and stateful data replicated at the application level (or managed services) rather than relying on one volume.

**The timeline, minute by minute.**

```
t=0        node dies (kernel panic, instance terminated, network partition)
t≈40–50 s  kubelet heartbeats (Lease) missed → node condition NotReady
           endpoints controller marks its pods not-ready → Services stop sending traffic there
t≈50 s     node.kubernetes.io/unreachable:NoExecute taint added
t≈5 min    default tolerationSeconds (300) expires → pods deleted → ReplicaSet creates replacements
t≈5–7 min  scheduler places them; Karpenter launches a node if there's no room
```

For a Deployment with 3 replicas spread across nodes, users barely notice: the dead pods stop getting traffic within a minute and the others carry the load. For a single-replica service, it's an outage of 5+ minutes, which is why replica count and spread matter more than recovery speed.

**Why StatefulSets wait.** Kubernetes can't tell a dead node from a network-partitioned one. If it started `db-0` elsewhere while the "dead" node was actually still running `db-0`, two pods with the same identity could write to the same data. So it waits until it's sure the old pod is gone, which in a partition means a human (or a node-lifecycle controller that confirms the instance is terminated) has to say so.

**Follow-up: "What would make you lower `tolerationSeconds`?"** For latency-critical stateless services, a 5-minute wait before rescheduling is long if you have few replicas. Lowering it to 30–60 s gets replacements started sooner, at the cost of more churn on brief network blips. With enough replicas and spread, the default is usually fine.

</details>

<details class="q"><summary>How would you reduce infrastructure costs without compromising reliability?</summary>

**Measure:** tag everything; cost per service, team, environment; find the top 5 line items (usually compute, databases, data transfer/NAT, storage, observability).

**Compute:** right-size requests from real usage (VPA recommendations); Karpenter consolidation for bin-packing; Spot for stateless, fault-tolerant and checkpointed work with broad instance diversity; Graviton; Savings Plans for the baseline; scale non-prod to zero off-hours.

**Data:** right-size databases (Performance Insights); reserved instances for steady DBs; Aurora I/O-Optimized vs Standard by I/O profile; storage tiering and lifecycle rules; delete orphaned volumes and snapshots; gp3 over gp2.

**Network:** VPC endpoints instead of NAT for AWS traffic; avoid needless cross-AZ chatter; CDN caching.

**Observability:** log retention, sampling, metric cardinality.

**Guardrails:** keep per-AZ headroom, PDBs, on-demand for stateful and long-running jobs, and watch SLOs while you cut.

**Why requests are usually the biggest lever on Kubernetes.** You pay for nodes, and nodes are sized by the *requests* of the pods on them, not by actual usage. A service that requests 2 CPU but uses 0.3 wastes 85% of what it reserves. Multiply by every service and the cluster may be 3× bigger than it needs to be. Right-sizing requests from real usage data (p95 over a couple of weeks plus margin), then letting Karpenter consolidate onto fewer, better-fitting nodes, often cuts compute cost substantially with no code change.

**How to cut safely.** Change one thing at a time, start in non-production, watch SLOs and error budgets after each change, and keep a rollback. Cost work that causes an outage costs more than it saves and kills trust in the next cost project.

> **From your work** — *"We kept long ingestion jobs on on-demand nodes because Spot's two-minute notice can't protect a two-hour job: cost optimisation has to respect workload shape. And on the LLM side, prompt caching plus tool-output caps cut the computed input cost per agent call by up to 40%."*

**Follow-up: "Your NAT gateway bill is huge. Why, and what do you do?"** NAT gateways charge per GB processed, so anything in private subnets talking to the internet or to AWS services through NAT (pulling images from ECR, writing to S3, calling DynamoDB) pays per byte. Add gateway endpoints for S3 and DynamoDB (free) and interface endpoints for ECR, STS, SQS and CloudWatch; cache container images; and check for a chatty service sending logs or data out unnecessarily.

**Follow-up: "Should everything run on Spot?"** No. Spot fits stateless, horizontally scaled services with several replicas across many instance types, and batch work that checkpoints. Keep on-demand for stateful systems, long jobs that can't checkpoint, and the minimum baseline your SLO depends on.

</details>

<details class="q"><summary>How would you troubleshoot increasing application latency?</summary>

**Scope:** which endpoints, which percentile, which instances, since when, correlated with what (deploy, traffic, data growth)?

**Follow the request:** traces to find the slow span (DB, downstream, internal). Then **USE** on resources: CPU and CPU throttling, memory and GC, thread and connection pool wait times, queue depth. Then the **database**: `pg_stat_statements`, plan changes, locks, bloat, replica lag. Then **dependencies and infrastructure**: downstream p99s, retries, DNS, noisy neighbours, cache hit rate.

**Act:** mitigate first (roll back, scale, shed), then fix the root cause, then add the missing alert.

**Rule:** gradual creep → growth (data, leaks, caches); step change → a change (deploy, config, dependency).

**A worked example of the method.** p99 on `/reports` went from 400 ms to 2 s over a week; p50 is unchanged. Only one endpoint and only the tail, so it's probably specific data, not a shared resource. Traces show the slow requests spend 1.6 s in one SQL query. `pg_stat_statements` shows that query's mean time has grown steadily, and `EXPLAIN ANALYZE` shows a sequential scan: the table has grown past the point where the planner prefers the index, or the query filters on a column that isn't indexed for large tenants. A composite index (or a query rewrite) fixes it; then we add a latency alert per endpoint so the next creep is caught at 600 ms, not 2 s.

**CPU throttling, a commonly missed cause.** In Kubernetes, a CPU *limit* lets a container use only its quota per 100 ms period. A JVM with many threads can burn its quota in 30 ms and then sit frozen for 70 ms, adding latency even though average CPU looks low. Check `container_cpu_cfs_throttled_periods_total`; the fix is usually raising or removing the CPU limit (keeping the request) rather than adding pods.

> **From your work** — *"A typical case for me: EXPLAIN ANALYZE showed a correlated subquery; rewriting it as a LEFT JOIN took it from 270 to 47 ms, and I verified 105,715 rows were identical before shipping."*

**Follow-up: "Why did you verify the rows were identical?"** A rewrite that's faster but returns slightly different results (duplicates from a join, NULL handling differences) is a correctness bug disguised as a performance win. Comparing the full result sets before and after proves the optimisation is safe.

</details>

<details class="q"><summary>How would you deploy a new version without downtime?</summary>

**Platform:** rolling (or canary) with readiness probes, `maxUnavailable: 0`, `maxSurge` ≥ 1; `preStop` sleep so routing updates before shutdown; graceful SIGTERM handling; grace period longer than the longest request; PDBs; enough replicas.

**Compatibility:** N and N−1 run together, so APIs, events and schema must be backward compatible. Database changes follow expand → migrate → switch → contract, with `lock_timeout`, `CREATE INDEX CONCURRENTLY` and `NOT VALID` constraints.

**Risk control:** canary with automated analysis (Argo Rollouts comparing error rate and p99 against stable) and automatic rollback; feature flags to separate deploy from release; blue-green when an instant switch is required.

**Why the `preStop` sleep matters.** When a pod is deleted, two things happen in parallel: the kubelet sends SIGTERM to the container, and the endpoints controller removes the pod from the Service so load balancers stop sending it traffic. The second can lag by a few seconds. If the app exits immediately on SIGTERM, requests still being routed to it fail. A short `preStop` sleep (5–10 s) keeps the pod serving until routing has caught up; then SIGTERM triggers a graceful shutdown that finishes in-flight requests.

**Expand → contract, with a real example (renaming a column).**

```
Release 1 (expand):   add new column full_name (nullable); app writes both name and full_name, reads name
Backfill:             copy name → full_name in batches
Release 2 (switch):   app reads full_name, still writes both
Release 3 (contract): app stops writing name;  later migration drops name
```

At every step, the old and new app versions both work against the current schema, so a rolling deploy (or a rollback) never breaks.

> **From your work** — *"Our Flyway migrations used `lock_timeout` and `NOT VALID` constraints validated separately, and our long-running workers drained their jobs on SIGTERM with a grace period of over two hours."*

**Follow-up: "Why `lock_timeout` on migrations?"** An `ALTER TABLE` needs a strong lock for a moment. If a long-running query holds a conflicting lock, the `ALTER` waits, and every new query on that table queues behind the `ALTER`: the table is effectively down. `lock_timeout` (a few seconds) makes the migration fail fast instead, so you retry later rather than causing an outage.

</details>

<details class="q"><summary>How would you design a highly available microservices architecture?</summary>

**Principles:** redundancy at every layer across ≥3 AZs; no single points of failure; static stability (survive an AZ loss without scaling); loose coupling (async where possible); failure isolation (bulkheads, cells); safe change.

**Layers:** DNS with health checks → CDN/WAF → L7 load balancer → Kubernetes services with replicas spread across AZs, PDBs, probes, autoscaling → resilience patterns on every call (timeouts, retries with jitter, circuit breakers, fallbacks) → async messaging with DLQs → databases with synchronous standbys and pooled connections, caches with replicas → observability with SLOs → CI/CD with canaries → DR in a second region sized by RPO/RTO.

**Explain trade-offs:** microservices add network failure modes, so only split where justified; consistency across services via sagas and outboxes; cost of multi-region vs business need.

**Static stability, explained.** If you run 3 AZs at 90% utilisation and one fails, the other two would need 135% capacity, so you depend on autoscaling working during an incident, which is exactly when it's most likely to be slow or constrained (everyone else in that region is scaling too). Running each AZ at about 60–65% means the survivors can absorb the lost third with no scaling at all. It costs more, and that's the trade-off to name.

**Cells, for the biggest systems.** Instead of one big deployment serving all customers, run several identical, independent copies ("cells"), each serving a subset of tenants, with a thin routing layer in front. A bad deploy or a poison request takes down one cell, not everyone. It limits blast radius at the cost of more infrastructure and a routing layer.

**Follow-up: "Where do retries become dangerous?"** When every layer retries: a request through 4 services, each retrying 3 times, can become 3⁴ = 81 calls to the bottom service during an incident. Retry at one layer (usually the edge or the caller nearest the failure), use retry budgets (for example, retries ≤ 10% of requests), exponential backoff with jitter, and only retry idempotent operations.

</details>

## More senior prompts to rehearse

<details class="q"><summary>Tell me about a production incident you handled.</summary>

Use **STAR with numbers**: Situation (what broke, impact), Task (your role), Action (how you diagnosed: metrics, traces, logs; the mitigation; the root-cause fix), Result (time to mitigate, what changed after: alerts, runbooks, design fixes). Close with the lesson. Pick a real one from your RCA and on-call work, for example a slow-query regression on the 187 GB database or a pipeline backlog, and rehearse it to 2 minutes.

**What interviewers listen for.** That you mitigated before you investigated deeply (users first); that you used evidence rather than guesses; that you communicated (status updates to stakeholders); that the fix addressed the root cause and not just the symptom; and that something changed afterwards (an alert, a runbook, a design change) so it can't happen the same way again. Blameless language ("the process allowed…" rather than "X broke it") signals maturity.

**A skeleton to fill with your real numbers.** "Ingestion latency alerts fired: files that normally finished in minutes were taking hours. I checked consumer lag (growing on every partition, so throughput, not a hot key) and traces (most time in one database write). I mitigated by scaling consumers and pausing a non-urgent batch job competing for the database. The root cause was a query whose plan changed as the table grew; I fixed the index and verified results were identical. Afterwards we added a lag-in-time alert and a slow-query dashboard. Time to mitigate was X minutes; the lesson was to alert on how old the oldest unprocessed item is, not on CPU."

**Follow-up: "What would you do differently?"** Have an honest answer ready: detected it sooner with a better alert, had a runbook so the mitigation was faster, or load-tested the growth path earlier.

</details>

<details class="q"><summary>Tell me about a technical decision you made that you'd change today.</summary>

Pick something honest and show the reasoning that changed: for example, *"We used `@TransactionalEventListener(AFTER_COMMIT)` with async handlers for derived updates. It was simple and correct for rollbacks, but a pod dying after commit loses the event, so we needed reconciliation crons. Today I'd use a transactional outbox with a relay, which makes the event durable with the commit."* Or Event Hubs vs MSK, or push-based deploys vs GitOps.

**Why this question is asked.** It tests self-awareness and whether you learn from production. A good answer shows the decision was reasonable at the time (with the constraints you had), what you learned from running it, and what you'd do now and why. Avoid picking something trivial, or something that blames others.

**Follow-up: "Why didn't you change it then?"** Be ready to talk about prioritisation: the reconciliation cron contained the risk at an acceptable cost, and other work had higher value. Knowing when "good enough with a safety net" is the right call is itself senior judgement.

</details>

<details class="q"><summary>How do you approach a migration (for example cloud-to-cloud or database)?</summary>

Inventory and dependencies → target architecture with infrastructure as code → migrate stateless parts first → data migration with replication or CDC, verification (counts, checksums, sampled comparisons) and a rollback plan → parallel runs where possible → staged cutover with a freeze window → monitoring and a rollback trigger → decommission later. Your Azure → AWS move (AKS → EKS, Event Hubs → SQS for some paths, Blob → S3, Azure Postgres → RDS) and the SBTi v1/v2 parallel run for 5 months are both strong stories.

**The principle underneath.** A migration is risky because you change many things at once and can't easily go back. Every step above reduces that risk: do the easy, reversible parts first; keep the old system running until the new one is proven; compare outputs rather than trusting them; and decide in advance what signal triggers a rollback, so nobody argues about it at 2 a.m.

**Why parallel runs are so valuable.** Running old and new side by side on the same inputs and comparing outputs catches differences that tests miss (edge cases in real data, rounding, time zones). It costs extra compute and comparison tooling, but turns a leap of faith into a measured switch.

**Follow-up: "How do you migrate a large Postgres database with minimal downtime?"** Use logical replication or a CDC tool (AWS DMS) to copy a snapshot and then stream ongoing changes to the target, verify row counts and checksums per table, rehearse the cutover, then during a short freeze stop writes, let replication catch up to zero lag, switch the application's connection string, and keep reverse replication or a snapshot ready for rollback.

</details>

<details class="q"><summary>How do you lead technically without formal authority?</summary>

Design docs with options and trade-offs written down; involve people early; decide with data (benchmarks, prototypes); code reviews that teach; unblock others; own the unglamorous work (on-call, migrations, verification scripts). As the most senior engineer at GreenStitch you ran task assignment, stand-ups, sprint management, code reviews, client calls and requirements. Describe it as "senior engineer responsibilities", with concrete examples of a decision you drove.

**What influence without authority actually looks like.** People follow a technical direction when they understand the reasoning, were heard before it was decided, and see it work. A written design doc with two or three options and honest trade-offs makes the reasoning visible and invites challenge. A small prototype or benchmark settles arguments faster than debate. Disagreeing and committing, once a decision is made, keeps the team moving.

**Follow-up: "Tell me about a time you disagreed with a decision."** Structure: what the decision was, why you disagreed (with evidence), how you raised it (privately first, with data), what happened, and what you did after (committed fully if overruled, or helped implement your proposal if accepted). The interviewer is checking that you can disagree constructively and still deliver.

</details>

<details class="q"><summary>How do you make sure the systems you build are maintainable by others?</summary>

Clear boundaries and names so the code explains itself; tests that document behaviour (especially for tricky business rules); design docs and short architecture decision records (ADRs) explaining *why*; runbooks for every alert; dashboards that a newcomer can read; consistent patterns across services (one way to do retries, config, logging); and code reviews that spread knowledge so no part of the system has a single owner. Measure it by how quickly a new engineer can ship a change safely and how often on-call needs to escalate to the original author.

**Follow-up: "How do you handle tech debt?"** Make it visible (a list with the cost of each item in incidents, slowness or risk), pay it down alongside feature work (a fixed share of each sprint, or as part of the features that touch that code), and prioritise debt that causes incidents or slows the team down most, rather than debt that's merely ugly.

</details>
