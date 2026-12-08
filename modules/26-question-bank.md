# Question bank, comparison cheat sheet and mock interviews

## The comparison cheat sheet

One line per comparison: the decision rule to say first, before the details.

| Comparison | Say this first |
|---|---|
| Kafka vs SQS | Log vs queue: Kafka for replayable, ordered streams consumed by many groups at high volume; SQS for zero-ops work distribution with per-message retries. |
| Kafka vs RabbitMQ | Kafka retains and replays with per-partition order and huge throughput; RabbitMQ routes flexibly with per-message acks, priorities and TTLs at moderate scale. |
| SQS vs SNS vs EventBridge | SQS buffers work for one consumer; SNS pushes copies to many subscribers instantly; EventBridge routes by content across teams and accounts with archive and replay. |
| Kafka vs Kinesis | Same log model; Kinesis is AWS-native and simpler with per-shard limits; Kafka (MSK) has the bigger ecosystem, higher ceilings and portability. |
| Sync vs async | Sync when the caller needs the answer now; async for side effects, fan-out, spikes and long work, accepting eventual consistency. |
| Horizontal vs vertical | Horizontal for stateless tiers (no ceiling, redundancy); vertical for the database as long as it lasts (no code change). |
| HPA vs VPA | HPA changes replica count; VPA changes per-pod resources; don't run both on the same metric. |
| Karpenter vs Cluster Autoscaler | CA scales fixed node groups; Karpenter launches right-sized instances directly and consolidates, faster and cheaper on AWS. |
| HPA/VPA vs CA/Karpenter | Pod autoscalers create demand; node autoscalers satisfy it. |
| Kubernetes vs ECS vs Swarm | Kubernetes for ecosystem and portability; ECS for AWS-only simplicity; Swarm only for small, simple setups. |
| EKS vs ECS vs EC2 | EKS for the Kubernetes ecosystem and multi-team platforms; ECS (Fargate) for least operations on AWS; EC2 for special needs. |
| Helm vs Kustomize | Helm packages and parameterises with release history; Kustomize patches plain YAML per environment. |
| Terraform vs CloudFormation | Terraform for multi-provider and a huge ecosystem (you own state); CloudFormation for AWS-only with managed state and automatic rollback. |
| Jenkins vs GitHub Actions | Jenkins for total control and on-premises legacy; Actions for low-maintenance pipelines next to the code with OIDC to the cloud. |
| Blue-green vs canary | Blue-green: instant switch and rollback at 2× cost; canary: gradual exposure with metric-based promotion, smallest blast radius. |
| SQL vs NoSQL | SQL for relational domains, transactions and unknown future queries; NoSQL for known access patterns at extreme scale. |
| PostgreSQL vs MySQL | Postgres for rich features and complex queries; MySQL for simple high-volume OLTP and Vitess-scale sharding; both excellent. |
| MongoDB vs DynamoDB | Mongo for flexible documents and rich queries; DynamoDB for serverless, predictable key access at any scale on AWS. |
| Replication vs sharding | Replication copies all data (availability, read scale); sharding splits data (write and size scale). |
| Partitioning vs sharding | Partitioning splits a table within one database; sharding splits data across databases. |
| Cache-aside vs write-through | Cache-aside loads on demand and deletes on write (default); write-through keeps the cache always fresh at the cost of slower writes. |
| Redis vs Memcached | Redis for data structures, persistence and replication; Memcached for simple multi-threaded caching. |
| REST vs gRPC | REST for public and browser APIs and caching; gRPC for fast, typed, streaming internal calls. |
| Monolith vs microservices | Start with a modular monolith; split along bounded contexts when teams or scaling needs justify the operational cost. |
| 2PC vs Saga | 2PC is atomic but blocking and fragile; sagas use local transactions plus compensations, available but not isolated. |
| Choreography vs orchestration | Choreography for short flows with no central brain; orchestration for long flows you need to see and change. |
| CQRS vs event sourcing | CQRS separates read and write models; event sourcing stores events as truth; independent but often combined. |
| ALB vs NLB | ALB for HTTP routing at L7; NLB for L4 performance, static IPs, TLS passthrough and PrivateLink. |
| Security group vs NACL | SGs are stateful allow lists on ENIs; NACLs are stateless subnet rules with allow and deny. |
| Liveness vs readiness vs startup | Liveness restarts a stuck process; readiness removes from traffic; startup protects slow starts. |
| Deployment vs StatefulSet | Deployment for interchangeable pods; StatefulSet for stable identity, storage and ordering. |
| Token bucket vs leaky bucket | Token bucket allows bursts up to capacity; leaky bucket smooths output to a constant rate. |
| JWT vs sessions | JWTs verify locally and scale but are hard to revoke; sessions revoke easily but need a shared store. |
| OAuth 2 vs OIDC | OAuth 2 delegates authorisation (access token); OIDC adds authentication (ID token). |
| Metrics vs logs vs traces | Metrics say something's wrong, traces say where, logs say exactly what. |
| Head vs tail sampling | Head is cheap but misses rare failures; tail keeps errors and slow traces but needs a collector tier. |

## Rapid-fire questions

Answer each out loud in one or two sentences, then open to check.

### Messaging
<details class="q"><summary>What limits consumer parallelism in Kafka?</summary>

The number of partitions: each partition goes to one consumer per group, so extra consumers sit idle.

</details>
<details class="q"><summary>What does `min.insync.replicas=2` with `acks=all` guarantee?</summary>

A write is acknowledged only when at least two in-sync replicas have it; if fewer are in sync, the producer gets an error instead of a weakly durable write.

</details>
<details class="q"><summary>What happens if you add partitions to a keyed topic?</summary>

`hash(key) % partitions` changes, so new events for a key may go to a different partition than older ones: per-key ordering breaks across the change.

</details>
<details class="q"><summary>What is the SQS visibility timeout?</summary>

How long a received message stays hidden from other consumers; if it isn't deleted in time it reappears for redelivery.

</details>
<details class="q"><summary>How does SQS FIFO get parallelism?</summary>

Through message group IDs: order is strict within a group, and different groups are processed in parallel.

</details>
<details class="q"><summary>What's a poison message and how do you handle it?</summary>

A message that always fails; retry a bounded number of times, then move it to a DLQ with error details and an alarm, so it doesn't block or waste capacity.

</details>
<details class="q"><summary>What is the transactional outbox?</summary>

Writing the event into an outbox table in the same database transaction as the state change, then relaying it to the broker, to avoid the dual-write problem.

</details>
<details class="q"><summary>What's a consumer rebalance and why is it painful?</summary>

Reassigning partitions when group membership changes; consumers pause (fully, with eager rebalancing), so lag spikes. Cooperative rebalancing, static membership and KIP-848 reduce the pain.

</details>
<details class="q"><summary>What is log compaction?</summary>

A retention mode that keeps at least the latest record per key, deleting older values; a null value (tombstone) deletes the key.

</details>
<details class="q"><summary>Why is Kafka fast?</summary>

Sequential appends, the OS page cache, zero-copy transfer, batching and compression end to end, and a broker that doesn't track per-message state.

</details>

### Distributed systems
<details class="q"><summary>CAP in one sentence?</summary>

During a network partition you must choose between consistency (refuse requests) and availability (answer with possibly stale data).

</details>
<details class="q"><summary>Why are consensus clusters odd-sized?</summary>

Majority quorums: 3 nodes tolerate 1 failure and 4 nodes also tolerate only 1, so the extra even node adds cost without fault tolerance.

</details>
<details class="q"><summary>What's a fencing token?</summary>

An increasing number issued with a lock; storage rejects writes with older tokens, stopping a paused former lock holder from corrupting data.

</details>
<details class="q"><summary>Retry with exponential backoff: why add jitter?</summary>

So clients don't retry in synchronised waves that hammer a recovering service.

</details>
<details class="q"><summary>Circuit breaker states?</summary>

Closed (normal), open (fail fast after too many failures), half-open (allow trial calls to test recovery).

</details>
<details class="q"><summary>What does R + W > N give you?</summary>

Read and write quorums overlap, so every read touches at least one replica with the latest acknowledged write.

</details>

### Scaling, caching and databases
<details class="q"><summary>What's a cache stampede and two fixes?</summary>

Many requests miss the same expired hot key at once and hit the database; fix with single-flight loading (or a per-key lock) and stale-while-revalidate or early refresh.

</details>
<details class="q"><summary>Why delete instead of update the cache on writes?</summary>

Updates from concurrent writers can land out of order and leave stale data permanently; deleting makes the next read load the current value.

</details>
<details class="q"><summary>Why does Redis' single thread matter?</summary>

Commands are atomic without locks, but one slow command (KEYS, huge DEL) blocks every client.

</details>
<details class="q"><summary>When does Postgres ignore an index?</summary>

When the filter isn't selective, a function or cast wraps the column, the composite index order doesn't match, a leading wildcard is used, or statistics are stale.

</details>
<details class="q"><summary>What's write skew?</summary>

Two transactions read overlapping data, each makes a valid decision, and together they violate an invariant; only serializable isolation or explicit locks prevent it.

</details>
<details class="q"><summary>What is `SELECT … FOR UPDATE SKIP LOCKED` for?</summary>

Letting many workers claim different rows from a jobs table concurrently without blocking each other.

</details>
<details class="q"><summary>What's the problem with offset pagination at scale?</summary>

Large offsets scan and discard rows (slow) and rows shift when data changes (duplicates or gaps); cursor pagination fixes both.

</details>
<details class="q"><summary>Why can autoscaling break the database?</summary>

Each pod opens its own pool, so connections = pods × pool size, which can exceed `max_connections`; use a pooler and cap pool sizes.

</details>
<details class="q"><summary>Good shard key properties?</summary>

High cardinality, even load, matches the dominant query so most queries hit one shard, and keeps transactional data together.

</details>

### Kubernetes and platform
<details class="q"><summary>What does exit code 137 mean?</summary>

The container was killed with SIGKILL, usually the OOM killer after exceeding its memory limit.

</details>
<details class="q"><summary>What happens when a container exceeds its CPU limit?</summary>

It's throttled by the CFS quota (paused for the rest of the period), causing latency, not a crash.

</details>
<details class="q"><summary>Does the scheduler use requests or actual usage?</summary>

Requests.

</details>
<details class="q"><summary>Why must liveness probes not check the database?</summary>

A database blip would fail every pod's liveness and restart the whole fleet, turning a dependency hiccup into an outage.

</details>
<details class="q"><summary>What does a PodDisruptionBudget protect against?</summary>

Voluntary disruptions (drains, upgrades, Karpenter consolidation) taking down too many replicas at once; not node crashes.

</details>
<details class="q"><summary>What are Kubernetes Secrets, really?</summary>

Base64-encoded values in etcd; protect them with encryption at rest, RBAC, and preferably an external secret store.

</details>
<details class="q"><summary>Karpenter NodePool vs EC2NodeClass?</summary>

NodePool says what nodes are allowed and how they can be disrupted; EC2NodeClass says how to launch them on AWS (AMI, subnets, security groups, role, disks).

</details>
<details class="q"><summary>How do you stop Karpenter disrupting a long job?</summary>

The `karpenter.sh/do-not-disrupt: "true"` annotation on the pod, plus a `WhenEmpty` policy or disruption budgets on its NodePool.

</details>
<details class="q"><summary>Does `helm rollback` undo database migrations?</summary>

No. It re-applies an earlier release's manifests as a new revision; data changes stay.

</details>
<details class="q"><summary>Why remote state with locking in Terraform?</summary>

Shared, durable state for the team, with locking so two applies can't corrupt it; encrypted because state contains secrets.

</details>
<details class="q"><summary>`count` vs `for_each`?</summary>

`for_each` keys instances by stable map keys; `count` uses indexes, so removing one item shifts and recreates the rest.

</details>
<details class="q"><summary>What's a NAT gateway cost trap?</summary>

Per-GB processing on traffic to AWS services like S3 and ECR; use VPC endpoints instead.

</details>

### Backend, auth and observability
<details class="q"><summary>Is a JWT encrypted?</summary>

No, it's signed; anyone can decode the payload, so never put secrets in it.

</details>
<details class="q"><summary>Which OAuth flow for a single-page app?</summary>

Authorization Code with PKCE.

</details>
<details class="q"><summary>How do you size an I/O-bound thread pool?</summary>

Roughly cores × (1 + wait time / compute time), then measure, and cap by downstream limits like the database pool.

</details>
<details class="q"><summary>Why not average p99s across instances?</summary>

Percentiles don't average mathematically; aggregate the histograms, then compute the percentile.

</details>
<details class="q"><summary>What kills Prometheus memory?</summary>

High label cardinality: unbounded values like user IDs or raw URLs.

</details>
<details class="q"><summary>Why can gRPC load-balance badly?</summary>

It uses long-lived HTTP/2 connections, so an L4 balancer pins all of a client's calls to one backend; use L7 or client-side balancing.

</details>

## Mock interview scripts

Run each with a timer. Record yourself. Afterwards, score: did you clarify, estimate, state trade-offs, name failure modes, and bring in your experience?

### Mock 1: system design (45 minutes)
*"Design a file-ingestion platform: enterprise customers upload CSV/Excel files of up to 500,000 rows; rows are validated, enriched by an ML service, and stored for reporting. 100 customers, 2,000 files a day, spiky at month end."*

Checkpoints: upload directly to S3 with presigned URLs; event → queue; splitter → chunked messages on Kafka or SQS; per-file progress tracking; idempotent chunk processing; ML service calls batched with back-pressure and a circuit breaker; partial failure reporting per row; autoscaling on backlog (KEDA + Karpenter); month-end spike handling; graceful shutdown for long jobs; a per-tenant fairness strategy so one big customer doesn't starve others; retries and DLQ; reporting store design (partitioned tables, indexes); observability.

> **From your work** — This is almost your Scope 3 pipeline. The risk is rambling about your system; keep to the framework and use your experience as evidence at the deep-dive points.

### Mock 2: deep dive (20 minutes)
*"Tell me about Kafka."* Let the interviewer pull: 30-second answer → architecture → durability settings → consumer groups and rebalancing → exactly-once boundaries → lag and slow consumers → your Event Hubs experience and what differs.

### Mock 3: platform troubleshooting (20 minutes)
*"After yesterday's deploy, p99 latency doubled and some pods restart every few hours."* Expect to cover: deploy diff, rollback, memory growth and OOM kills (137), CPU throttling from new limits, GC, connection pool exhaustion, traces, and what alert should have fired.

### Mock 4: trade-off grilling (15 minutes)
Rapid "why not X?" questions: Why Kafka not SQS? Why EKS not ECS? Why Karpenter not Cluster Autoscaler? Why Terraform not CloudFormation? Why Postgres not DynamoDB? Why canary not blue-green? Answer each with the requirement that decides it, the cost you accept, and when you'd switch.

### Mock 5: behavioural with technical depth (20 minutes)
- The hardest technical problem you solved (use a performance story with before and after numbers).
- A production incident (STAR, with mitigation then root cause).
- A decision you'd change (the AFTER_COMMIT listener vs outbox story).
- A migration you led (Azure → AWS).
- How you raised the bar for others (code reviews, verification scripts, contract docs).

## Final-week checklist

- [ ] I can give the 30-second answer for every module without notes.
- [ ] I can draw Kafka, Kubernetes, and my ingestion pipeline from memory in under a minute each.
- [ ] I can trace `kubectl apply` → running pod, and a request from DNS to database.
- [ ] I can answer all nine senior questions in 3 minutes and in 60 seconds.
- [ ] I have five stories with numbers: performance, incident, migration, design decision, leadership.
- [ ] I know the comparison cheat sheet's first lines by heart.
- [ ] I've done at least two timed mock system designs out loud.
