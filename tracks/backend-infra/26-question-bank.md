# Question bank, comparison cheat sheet and mock interviews

## How to use this page

This page is for **retrieval practice**: you learn far more by trying to answer from memory and then checking than by re-reading. Go through the cheat sheet and say the first line of each comparison aloud before reading it. For the rapid-fire questions, answer out loud in one or two sentences, then open the answer. Mark the ones you got wrong and come back to them in two days. The mock interviews at the end are where it comes together: timed, out loud, recorded.

> **Rule of thumb** — In a real interview, a comparison question ("Kafka or SQS?") is best answered in three beats: the decision rule in one sentence, the requirement that would push you one way or the other, and the cost you accept with your choice. The cheat sheet gives you the first beat; the modules give you the other two.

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

### Turning a cheat-sheet line into a full answer

Take "Kafka vs SQS". The first line is the rule. Then add the deciding requirement and the cost:

> *"Log versus queue. If I need several independent consumers reading the same events, per-key ordering at high throughput, or the ability to replay after a bug, I'd pick Kafka, and accept running (or paying for) a cluster and managing partitions and consumer lag. If each message is an independent task for one consumer group and I want zero operations, per-message retries and a built-in DLQ, I'd pick SQS, and accept no replay and limited ordering (FIFO groups). In my work, file-arrival notifications were a natural SQS fit while the high-volume activity stream suited Kafka."*

The same three-beat pattern works for every row: **rule → what tips the decision → the price you pay**, ideally with one line from your own experience.

## Rapid-fire questions

Answer each out loud in one or two sentences, then open to check. Each answer has the short version first, then a line on *why*, which is what a follow-up question will probe.

### Messaging
<details class="q"><summary>What limits consumer parallelism in Kafka?</summary>

The number of partitions: each partition goes to one consumer per group, so extra consumers sit idle.

**Why:** a partition is consumed by one member of a group at a time so that its order is preserved. To go beyond that, process different keys from one partition in parallel inside the consumer, or add partitions.

</details>
<details class="q"><summary>What does `min.insync.replicas=2` with `acks=all` guarantee?</summary>

A write is acknowledged only when at least two in-sync replicas have it; if fewer are in sync, the producer gets an error instead of a weakly durable write.

**Why:** with replication factor 3, this survives one broker failure without losing acknowledged data, while still accepting writes when one broker is down. It deliberately trades availability (writes fail if two brokers are down) for durability.

</details>
<details class="q"><summary>What happens if you add partitions to a keyed topic?</summary>

`hash(key) % partitions` changes, so new events for a key may go to a different partition than older ones: per-key ordering breaks across the change.

**Why:** consumers of the new partition may process a key's new events before consumers of the old partition finish its older ones. Plan partition counts generously up front, or migrate to a new topic.

</details>
<details class="q"><summary>What is the SQS visibility timeout?</summary>

How long a received message stays hidden from other consumers; if it isn't deleted in time it reappears for redelivery.

**Why:** SQS has no idea whether a consumer crashed or is just slow, so the timeout is its way of retrying. Set it above your p99 processing time, or extend it with `ChangeMessageVisibility` for long work, or you'll process messages twice.

</details>
<details class="q"><summary>How does SQS FIFO get parallelism?</summary>

Through message group IDs: order is strict within a group, and different groups are processed in parallel.

**Why:** while one message from a group is in flight, the rest of that group waits, so a single group ID means one-at-a-time processing. Use a group per entity (for example, per order).

</details>
<details class="q"><summary>What's a poison message and how do you handle it?</summary>

A message that always fails; retry a bounded number of times, then move it to a DLQ with error details and an alarm, so it doesn't block or waste capacity.

**Why:** in an ordered stream (a Kafka partition, a FIFO group), an endlessly retried poison message blocks everything behind it. Bounded retries plus a DLQ keep the line moving, and a redrive tool lets you replay it once fixed.

</details>
<details class="q"><summary>What is the transactional outbox?</summary>

Writing the event into an outbox table in the same database transaction as the state change, then relaying it to the broker, to avoid the dual-write problem.

**Why:** writing to the database and the broker separately means a crash between them leaves one done and the other not. The outbox makes the event part of the same commit; the relay (a poller or CDC with Debezium) publishes it at least once.

</details>
<details class="q"><summary>What's a consumer rebalance and why is it painful?</summary>

Reassigning partitions when group membership changes; consumers pause (fully, with eager rebalancing), so lag spikes. Cooperative rebalancing, static membership and KIP-848 reduce the pain.

**Why:** a deploy that restarts 20 pods one by one can trigger 40 rebalances. Repeated rebalances from slow processing (exceeding `max.poll.interval.ms`) can stop a group making progress at all.

</details>
<details class="q"><summary>What is log compaction?</summary>

A retention mode that keeps at least the latest record per key, deleting older values; a null value (tombstone) deletes the key.

**Why:** it lets a topic act as a durable, replayable table of current state (for example, the latest customer profile per ID), which is how Kafka Streams state stores and changelog topics work.

</details>
<details class="q"><summary>Why is Kafka fast?</summary>

Sequential appends, the OS page cache, zero-copy transfer, batching and compression end to end, and a broker that doesn't track per-message state.

**Why:** disks and networks are fast at large sequential transfers and slow at small random ones; Kafka's design turns every operation into the fast kind.

</details>
<details class="q"><summary>What's the difference between at-most-once, at-least-once and exactly-once?</summary>

At-most-once may lose messages but never repeats them (commit before processing); at-least-once never loses but may repeat (commit after processing); exactly-once means each message's effect happens once, achieved with idempotent processing or Kafka transactions within Kafka.

**Why:** most real systems choose at-least-once plus idempotent consumers, because losing data is usually worse than handling a duplicate.

</details>
<details class="q"><summary>SNS + SQS fan-out: why put a queue behind each subscription?</summary>

So each consumer gets its own durable buffer, retries and DLQ, and can process at its own pace or be down for a while without losing messages.

**Why:** SNS pushes immediately and only retries delivery for a limited time; a subscribed SQS queue holds messages until the consumer is ready.

</details>

### Distributed systems
<details class="q"><summary>CAP in one sentence?</summary>

During a network partition you must choose between consistency (refuse requests) and availability (answer with possibly stale data).

**Why:** partitions happen in any distributed system, so the real choice is what to do during one. PACELC adds that even without a partition you trade latency against consistency.

</details>
<details class="q"><summary>Why are consensus clusters odd-sized?</summary>

Majority quorums: 3 nodes tolerate 1 failure and 4 nodes also tolerate only 1, so the extra even node adds cost without fault tolerance.

**Why:** a majority of 4 is 3, so losing 2 leaves no majority. Five nodes tolerate two failures.

</details>
<details class="q"><summary>What's a fencing token?</summary>

An increasing number issued with a lock; storage rejects writes with older tokens, stopping a paused former lock holder from corrupting data.

**Why:** a process can pause (GC, VM freeze) after its lock lease expires, without knowing it. The token lets the storage, not the process, decide whose write is current.

</details>
<details class="q"><summary>Retry with exponential backoff: why add jitter?</summary>

So clients don't retry in synchronised waves that hammer a recovering service.

**Why:** if 10,000 clients fail at the same moment and all wait exactly 1 s, 2 s, 4 s, they all return at the same instants. Randomising the wait spreads them out.

</details>
<details class="q"><summary>Circuit breaker states?</summary>

Closed (normal), open (fail fast after too many failures), half-open (allow trial calls to test recovery).

**Why:** failing fast frees threads and gives the struggling dependency room to recover instead of being buried in more requests.

</details>
<details class="q"><summary>What does R + W > N give you?</summary>

Read and write quorums overlap, so every read touches at least one replica with the latest acknowledged write.

**Why:** with N=3, W=2, R=2, any two replicas you read include at least one of the two that took the write. Lower R or W trades consistency for latency and availability.

</details>
<details class="q"><summary>Why not use wall-clock timestamps to order events across machines?</summary>

Clocks drift and can jump (NTP corrections), so a later event on one machine can carry an earlier timestamp than an earlier event on another.

**Why:** use per-entity version numbers, logical clocks, or a single ordered log (a Kafka partition) when order matters; use timestamps only where small errors are harmless.

</details>
<details class="q"><summary>What's the difference between a saga's compensation and a rollback?</summary>

A rollback undoes uncommitted work invisibly; a compensation is a new, visible business action (a refund, a stock release) that semantically undoes a step already committed.

**Why:** in a saga, other parties may already have seen the intermediate state, so compensations must be designed per step and be idempotent.

</details>

### Scaling, caching and databases
<details class="q"><summary>What's a cache stampede and two fixes?</summary>

Many requests miss the same expired hot key at once and hit the database; fix with single-flight loading (or a per-key lock) and stale-while-revalidate or early refresh.

**Why:** a key read 10,000 times a second expiring means 10,000 identical database queries in the next instant. Randomised TTLs also stop many keys expiring together.

</details>
<details class="q"><summary>Why delete instead of update the cache on writes?</summary>

Updates from concurrent writers can land out of order and leave stale data permanently; deleting makes the next read load the current value.

**Why:** writer A sets the cache to v1, writer B sets it to v2, but if the network reorders them the cache ends with v1 forever. A delete can't be "out of order" in a way that persists.

</details>
<details class="q"><summary>Why does Redis' single thread matter?</summary>

Commands are atomic without locks, but one slow command (KEYS, huge DEL) blocks every client.

**Why:** use `SCAN` instead of `KEYS`, `UNLINK` instead of `DEL` for big values, and Lua scripts or transactions for multi-step atomic operations.

</details>
<details class="q"><summary>When does Postgres ignore an index?</summary>

When the filter isn't selective, a function or cast wraps the column, the composite index order doesn't match, a leading wildcard is used, or statistics are stale.

**Why:** the planner estimates costs; reading 40% of a table through an index is slower than one sequential scan. `EXPLAIN (ANALYZE, BUFFERS)` shows what it chose and why.

</details>
<details class="q"><summary>What's write skew?</summary>

Two transactions read overlapping data, each makes a valid decision, and together they violate an invariant; only serializable isolation or explicit locks prevent it.

**Why:** the classic example is two on-call doctors each checking "someone else is on call" and both going off call. Neither wrote the row the other wrote, so row locks from updates don't catch it.

</details>
<details class="q"><summary>What is `SELECT … FOR UPDATE SKIP LOCKED` for?</summary>

Letting many workers claim different rows from a jobs table concurrently without blocking each other.

**Why:** without `SKIP LOCKED`, all workers queue on the same first rows; with it, each skips rows locked by others and takes the next.

</details>
<details class="q"><summary>What's the problem with offset pagination at scale?</summary>

Large offsets scan and discard rows (slow) and rows shift when data changes (duplicates or gaps); cursor pagination fixes both.

**Why:** a cursor (`WHERE (created_at, id) < (:c, :id)`) uses the index to jump straight to the next page.

</details>
<details class="q"><summary>Why can autoscaling break the database?</summary>

Each pod opens its own pool, so connections = pods × pool size, which can exceed `max_connections`; use a pooler and cap pool sizes.

**Why:** 50 pods × 20 connections is 1,000, and each Postgres connection is a process using memory. RDS Proxy or PgBouncer multiplexes them onto far fewer.

</details>
<details class="q"><summary>Good shard key properties?</summary>

High cardinality, even load, matches the dominant query so most queries hit one shard, and keeps transactional data together.

**Why:** a bad key (for example, date) sends all of today's writes to one shard; a key that doesn't match queries forces scatter-gather across every shard.

</details>
<details class="q"><summary>What's replication lag and how does it bite users?</summary>

The delay before a write on the primary appears on a replica; a user who writes and then reads from a replica may not see their own change.

**Why:** fix "read your own writes" by reading from the primary for a short window after a user's write, or by routing that user's reads with a minimum log position.

</details>
<details class="q"><summary>Read committed vs repeatable read in Postgres?</summary>

Read committed sees a fresh snapshot per statement; repeatable read uses one snapshot for the whole transaction, so repeated reads return the same data.

**Why:** under read committed, two `SELECT`s in one transaction can see different values if another transaction commits in between; repeatable read prevents that but can fail with serialisation errors on conflicting updates, which the app must retry.

</details>

### Kubernetes and platform
<details class="q"><summary>What does exit code 137 mean?</summary>

The container was killed with SIGKILL, usually the OOM killer after exceeding its memory limit.

**Why:** 137 = 128 + 9 (signal 9). Check `kubectl describe pod` for `OOMKilled`; for JVMs, check that heap plus metaspace, threads and direct buffers fit under the limit (`-XX:MaxRAMPercentage`).

</details>
<details class="q"><summary>What happens when a container exceeds its CPU limit?</summary>

It's throttled by the CFS quota (paused for the rest of the period), causing latency, not a crash.

**Why:** CPU is compressible (you can slow a process down), memory isn't (you can only kill it). That's why CPU over-use means latency and memory over-use means OOM kills.

</details>
<details class="q"><summary>Does the scheduler use requests or actual usage?</summary>

Requests.

**Why:** the scheduler guarantees each pod its requested resources; a node can be "full" by requests while nearly idle in reality, which is why right-sizing requests saves money.

</details>
<details class="q"><summary>Why must liveness probes not check the database?</summary>

A database blip would fail every pod's liveness and restart the whole fleet, turning a dependency hiccup into an outage.

**Why:** liveness should answer "is this process stuck?" Dependency health belongs (carefully) in readiness, or better in circuit breakers.

</details>
<details class="q"><summary>What does a PodDisruptionBudget protect against?</summary>

Voluntary disruptions (drains, upgrades, Karpenter consolidation) taking down too many replicas at once; not node crashes.

**Why:** the eviction API respects PDBs; a hardware failure doesn't ask permission. Replicas spread across nodes and AZs protect against involuntary failures.

</details>
<details class="q"><summary>What are Kubernetes Secrets, really?</summary>

Base64-encoded values in etcd; protect them with encryption at rest, RBAC, and preferably an external secret store.

**Why:** base64 is encoding, not encryption. External Secrets Operator or the Secrets Store CSI driver syncs from AWS Secrets Manager so the source of truth is audited and rotated.

</details>
<details class="q"><summary>Karpenter NodePool vs EC2NodeClass?</summary>

NodePool says what nodes are allowed and how they can be disrupted; EC2NodeClass says how to launch them on AWS (AMI, subnets, security groups, role, disks).

**Why:** the split separates scheduling policy (instance families, capacity types, limits, consolidation) from cloud plumbing, so several NodePools can share one NodeClass.

</details>
<details class="q"><summary>How do you stop Karpenter disrupting a long job?</summary>

The `karpenter.sh/do-not-disrupt: "true"` annotation on the pod, plus a `WhenEmpty` policy or disruption budgets on its NodePool.

**Why:** consolidation will otherwise move pods to cheaper nodes, which kills a multi-hour job mid-run. It doesn't protect against Spot interruptions, so long jobs belong on on-demand.

</details>
<details class="q"><summary>Does `helm rollback` undo database migrations?</summary>

No. It re-applies an earlier release's manifests as a new revision; data changes stay.

**Why:** that's why migrations must be backward compatible (expand → contract), so the old version works against the new schema after a rollback.

</details>
<details class="q"><summary>Why remote state with locking in Terraform?</summary>

Shared, durable state for the team, with locking so two applies can't corrupt it; encrypted because state contains secrets.

**Why:** state maps your code to real resource IDs. Lose it and Terraform no longer knows what it manages; corrupt it and it may try to recreate production.

</details>
<details class="q"><summary>`count` vs `for_each`?</summary>

`for_each` keys instances by stable map keys; `count` uses indexes, so removing one item shifts and recreates the rest.

**Why:** removing the first of three buckets created with `count` makes Terraform think buckets 1 and 2 changed into 0 and 1, so it destroys and recreates them.

</details>
<details class="q"><summary>What's a NAT gateway cost trap?</summary>

Per-GB processing on traffic to AWS services like S3 and ECR; use VPC endpoints instead.

**Why:** gateway endpoints for S3 and DynamoDB are free; image pulls and log shipping through NAT can quietly cost more than the compute.

</details>
<details class="q"><summary>What's the difference between a Service's ClusterIP and a headless Service?</summary>

A ClusterIP Service gives one virtual IP that load-balances across ready pods; a headless Service (`clusterIP: None`) returns the pod IPs directly in DNS.

**Why:** headless Services are used with StatefulSets so clients can address a specific pod (`db-0.db`), and by clients that do their own load balancing (gRPC, Kafka, Cassandra drivers).

</details>
<details class="q"><summary>How does IRSA (or EKS Pod Identity) work?</summary>

A pod's service account is mapped to an IAM role; the pod gets short-lived AWS credentials for that role, scoped to just that workload.

**Why:** it replaces node-wide instance roles (every pod on the node gets the same permissions) and long-lived access keys with least-privilege, automatically rotated credentials.

</details>

### Backend, auth and observability
<details class="q"><summary>Is a JWT encrypted?</summary>

No, it's signed; anyone can decode the payload, so never put secrets in it.

**Why:** the signature proves who issued it and that it wasn't changed; it doesn't hide anything. JWE exists for encryption but is rarely what you need.

</details>
<details class="q"><summary>Which OAuth flow for a single-page app?</summary>

Authorization Code with PKCE.

**Why:** the SPA can't keep a secret; PKCE proves the app that started the login is the one exchanging the code. Many teams go further with a BFF that keeps tokens server-side and gives the browser only an `HttpOnly` cookie.

</details>
<details class="q"><summary>How do you size an I/O-bound thread pool?</summary>

Roughly cores × (1 + wait time / compute time), then measure, and cap by downstream limits like the database pool.

**Why:** threads beyond what downstream can serve only wait in a queue, adding memory use and latency without adding throughput.

</details>
<details class="q"><summary>Why not average p99s across instances?</summary>

Percentiles don't average mathematically; aggregate the histograms, then compute the percentile.

**Why:** one pod with a terrible p99 and nineteen fine ones average to "fine", hiding exactly the users who are suffering.

</details>
<details class="q"><summary>What kills Prometheus memory?</summary>

High label cardinality: unbounded values like user IDs or raw URLs.

**Why:** every unique label combination is its own time series held in memory; use route templates and bounded labels, and put per-user detail in logs or traces.

</details>
<details class="q"><summary>Why can gRPC load-balance badly?</summary>

It uses long-lived HTTP/2 connections, so an L4 balancer pins all of a client's calls to one backend; use L7 or client-side balancing.

**Why:** L4 balances connections, not requests; with one connection carrying everything, new pods get no traffic until clients reconnect.

</details>
<details class="q"><summary>What's an SLO burn rate?</summary>

How fast you're using up the error budget compared with the rate that would exactly exhaust it by the end of the window.

**Why:** a burn rate of 14.4 over an hour means 2% of a 30-day budget gone in that hour, worth a page; a slow burn of 1–2× is a ticket. It alerts on user impact rather than on raw error counts.

</details>
<details class="q"><summary>What's the difference between 401 and 403?</summary>

401 means "I don't know who you are" (missing or invalid credentials); 403 means "I know who you are, and you're not allowed".

**Why:** clients react differently: on 401 they should re-authenticate (refresh the token); on 403 retrying with the same identity won't help.

</details>

## Mock interview scripts

Run each with a timer. Record yourself. Afterwards, score: did you clarify, estimate, state trade-offs, name failure modes, and bring in your experience?

**A simple scoring rubric (1–3 for each):**

| Dimension | 1 | 3 |
|---|---|---|
| Clarifying | Started designing immediately | Asked about scale, consistency and failure tolerance; stated scope |
| Numbers | None | Quick estimates that visibly changed a decision |
| Structure | Wandered | Requirements → design → deep dives → wrap-up, signposted aloud |
| Trade-offs | "X is best" | Named what each option costs and when you'd switch |
| Failure modes | Not mentioned | Each component's failure and its handling, unprompted |
| Experience | None, or rambling | Short, relevant evidence with numbers at the right moments |

### Mock 1: system design (45 minutes)
*"Design a file-ingestion platform: enterprise customers upload CSV/Excel files of up to 500,000 rows; rows are validated, enriched by an ML service, and stored for reporting. 100 customers, 2,000 files a day, spiky at month end."*

Checkpoints: upload directly to S3 with presigned URLs; event → queue; splitter → chunked messages on Kafka or SQS; per-file progress tracking; idempotent chunk processing; ML service calls batched with back-pressure and a circuit breaker; partial failure reporting per row; autoscaling on backlog (KEDA + Karpenter); month-end spike handling; graceful shutdown for long jobs; a per-tenant fairness strategy so one big customer doesn't starve others; retries and DLQ; reporting store design (partitioned tables, indexes); observability.

> **From your work** — This is almost your Scope 3 pipeline. The risk is rambling about your system; keep to the framework and use your experience as evidence at the deep-dive points.

**A model outline to compare against.**

```
Client ─► API: POST /uploads ─► presigned S3 URL ─► client uploads file directly to S3
S3 ObjectCreated ─► SQS ─► Splitter: stream-parse file, validate header, write file record
                         (status=SPLITTING, expected_rows), emit chunks of ~1,000 rows
Chunks ─► Kafka topic (key = tenant:file) or SQS  ─► Row workers:
           validate rows → batch call ML service (circuit breaker, semaphore back-pressure)
           → idempotent upsert keyed by (file_id, row_no) → increment chunk progress
Progress: chunk_done counters per file → status DONE / PARTIAL with per-row error report in S3
Scaling: KEDA on backlog → more workers; Karpenter → more nodes; per-tenant concurrency caps
Ops: DLQ per stage + redrive, lag-in-time and file-age alerts, traces across S3→queue→workers
```

**Estimates to say aloud.** 2,000 files a day at up to 500,000 rows is up to 1 billion rows a day in the worst case, but the average file is probably far smaller; ask. At month end, assume 5–10× the daily average arrives in a few hours, so design for bursts of tens of thousands of rows per second and let the backlog absorb the rest, with an SLA like "files finish within 2 hours at month end".

**Per-tenant fairness, the deep dive interviewers like.** If one customer uploads 300 large files at once, a plain FIFO queue makes everyone else wait behind them. Options: a concurrency cap per tenant (workers skip a tenant at its cap), weighted round-robin across per-tenant queues, or a separate lane for very large files. Say which you'd pick and what it costs (more queues and routing logic versus simplicity).

### Mock 2: deep dive (20 minutes)
*"Tell me about Kafka."* Let the interviewer pull: 30-second answer → architecture → durability settings → consumer groups and rebalancing → exactly-once boundaries → lag and slow consumers → your Event Hubs experience and what differs.

**How to pace it.** Give the 30-second answer, then stop and let them choose the direction ("I can go into durability or consumer scaling, whichever is more useful"). Each time they dig, go one level deeper with a concrete mechanism (ISR, high watermark, `acks=all` + `min.insync.replicas`, the commit-after-processing rule) and a production consequence. Bring in Event Hubs as a contrast: it speaks the Kafka protocol but differs in features such as transactions, compaction and retention options, which is why you'd consider MSK for those needs.

### Mock 3: platform troubleshooting (20 minutes)
*"After yesterday's deploy, p99 latency doubled and some pods restart every few hours."* Expect to cover: deploy diff, rollback, memory growth and OOM kills (137), CPU throttling from new limits, GC, connection pool exhaustion, traces, and what alert should have fired.

**A model walkthrough.** "First, user impact: if p99 doubling breaches our SLO, I'd roll back now, since the timing points squarely at the deploy, and investigate on a canary or in staging. Then I'd diff the deploy: code, dependency versions, JVM flags, resource requests and limits, config. Restarts every few hours with exit code 137 mean memory grows until the limit: a leak or a new cache without bounds; heap-after-GC rising steadily confirms it, and a heap dump shows what's growing. The p99 doubling could be GC pressure from the same leak, or CPU throttling if limits were lowered; I'd check the throttled-periods metric. I'd also check the connection pool: if the new version holds connections longer, requests queue for them. The alerts that should have fired: a canary analysis on p99 during rollout, and a memory-growth or restart-count alert."

### Mock 4: trade-off grilling (15 minutes)
Rapid "why not X?" questions: Why Kafka not SQS? Why EKS not ECS? Why Karpenter not Cluster Autoscaler? Why Terraform not CloudFormation? Why Postgres not DynamoDB? Why canary not blue-green? Answer each with the requirement that decides it, the cost you accept, and when you'd switch.

**Two example answers in the three-beat form.**

- *Why Postgres not DynamoDB?* "Our data is relational and the reporting queries change often, so I want joins, transactions and ad-hoc SQL; I accept that scaling writes beyond one primary takes work (partitioning, then sharding). I'd switch to DynamoDB for a part of the system with a small, fixed set of key-based access patterns at very high scale, like sessions or a per-device latest-state table."
- *Why canary not blue-green?* "Canary exposes a new version to a small slice of real traffic and promotes it on metrics, so a bad release hurts the fewest users, and it doesn't double the infrastructure. I accept a slower rollout and the need for good metrics. I'd use blue-green when I need an instant, all-at-once switch, for example a version that can't run alongside the old one."

### Mock 5: behavioural with technical depth (20 minutes)
- The hardest technical problem you solved (use a performance story with before and after numbers).
- A production incident (STAR, with mitigation then root cause).
- A decision you'd change (the AFTER_COMMIT listener vs outbox story).
- A migration you led (Azure → AWS).
- How you raised the bar for others (code reviews, verification scripts, contract docs).

**What "technical depth" means in a behavioural answer.** Don't stop at "I optimised the query". Say how you found it (the trace, `pg_stat_statements`, `EXPLAIN ANALYZE`), what the mechanism was (a correlated subquery executing once per row), what you changed and why it works, how you proved it was correct (identical result sets), and the measured result. The interviewer should be able to ask "why?" at any step and get a real answer.

## Final-week checklist

- [ ] I can give the 30-second answer for every module without notes.
- [ ] I can draw Kafka, Kubernetes, and my ingestion pipeline from memory in under a minute each.
- [ ] I can trace `kubectl apply` → running pod, and a request from DNS to database.
- [ ] I can answer all nine senior questions in 3 minutes and in 60 seconds.
- [ ] I have five stories with numbers: performance, incident, migration, design decision, leadership.
- [ ] I know the comparison cheat sheet's first lines by heart.
- [ ] I've done at least two timed mock system designs out loud.
- [ ] For every cheat-sheet row, I can add the deciding requirement and the cost I accept.
- [ ] I've scored myself on the rubric after each mock and re-done the weakest dimension.
