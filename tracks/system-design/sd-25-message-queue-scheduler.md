# Design a distributed message queue (Kafka) and a distributed job scheduler
<!-- day: 16 | short: Queue and scheduler -->

Two infrastructure designs that share the same core: **durable, replicated, ordered logs**, and **work that must happen exactly once in effect** even though machines crash. You know Kafka and SQS as a user from the core track; today you design them from the inside.

**Patterns:** replication and leader election · partitioning · delivery guarantees · leases · idempotency.

## The story: why a log?

In 2010, LinkedIn had a mess: dozens of systems (search, recommendations, the data warehouse, monitoring) each needed the same activity data (page views, profile edits), and each had its own custom pipe to get it. Every new system meant new pipes, and every pipe broke differently.

Their engineers' fix was almost embarrassingly simple: **one append-only log**. Producers add records to the end; every consumer reads at its own pace and remembers its own position. Nobody deletes on read, so a new consumer can start from the beginning, and a buggy one can rewind. That log became Kafka.

The job scheduler has an equally relatable origin: the single "cron box" under someone's desk. It runs the nightly billing job... until the night it's rebooted for patching and nobody notices that billing never ran.

> **In the wild** — Slack described rebuilding its job queue after a Redis-based queue ran out of memory during an outage and dropped work: they put Kafka in front as a durable buffer, with Redis kept for fast in-memory processing. It's a good illustration of the difference between a **durable log** and a fast **work queue**, and why mature systems often combine them.

## Part A. Design a distributed message queue

### Phase 1. Understand
- **Features:** producers publish to a **topic**; consumers subscribe. Several independent consumer groups each get every message; within a group, each message goes to one consumer. Ordering within a key (all events for one order arrive in order). Retention by time or size; replay from an old position.
- **Qualities:** millions of messages a second across the cluster, millisecond latency; an acknowledged message survives broker failures; configurable delivery (at-most-once, at-least-once, effectively-once); scale by adding brokers and partitions.

### Phase 3. Design: the partitioned, replicated log
- A topic is split into **partitions**; each partition is an **append-only log** on disk. A message's identity is `(topic, partition, offset)`.
- Appending to a file and reading sequentially is extremely fast (sequential disk I/O, the OS page cache, zero-copy `sendfile` to the network).
- The producer picks a partition by `hash(key) % partitions`, so one key's messages go to one partition, in order.
- Consumers **pull** and track their own **offset** per partition (committed to an internal topic). The broker doesn't track per-message acknowledgements, so replay is just "seek to an earlier offset".

```flow
title: Distributed log architecture
p: Producers [client]
b1: Broker 1\nleader P0, follower P1
b2: Broker 2\nleader P1, follower P0
b3: Broker 3\nfollower P0, P1
ctl: Controller\n(Raft metadata quorum)
cg: Consumer group\n(one consumer per partition) [worker]
ofs: Offsets topic [queue]
p -> b1 : P0 writes
p -> b2 : P1 writes
b1 -> b3 : replicate
b2 -> b3 : replicate
ctl -> b1 : leadership, ISR
ctl -> b2
b1 -> cg : fetch
b2 -> cg : fetch
cg -> ofs : commit offsets
```

> **Analogy** — A ship's logbook. Entries are only ever added at the end, each with a line number. Anyone can read it, and each reader keeps a bookmark. Reading doesn't tear out pages, so a new officer can read from page one.

### Phase 4. Deepen

#### Deep dive 1: replication and durability

> **Bad** — **One copy per partition.** A disk failure loses data.

> **Good** — **Replicate to followers, acknowledge when the leader has it** (`acks=1`). Fast, but if the leader dies before followers fetch the message, a follower becomes leader without it: acknowledged data is lost.

> **Great** — **In-sync replicas.** Each partition has a leader and followers (replication factor 3). The **ISR** is the set of followers that are caught up. With `acks=all` and `min.insync.replicas=2`, a write is acknowledged only once two replicas have it. The **high-water mark** (highest offset on all ISR members) is the limit consumers can read, so they never see something a failover could erase. A **controller** (a Raft quorum, KRaft, in modern Kafka; ZooKeeper before) elects new leaders from the ISR and bumps a **leader epoch**, so a returning old leader truncates its divergent tail: fencing again.

#### Deep dive 2: consumer groups and rebalancing
- **Partitions are the unit of parallelism:** a group can have at most one active consumer per partition. Need more parallelism? Add partitions, and plan ahead, because changing the count remaps keys.
- When consumers join or leave, a **rebalance** reassigns partitions. Cooperative (incremental) rebalancing moves only what must move instead of stopping the whole group.
- **Consumer lag** (log end offset minus committed offset) is the key health metric and a great autoscaling signal.

#### Deep dive 3: delivery semantics

| Semantics | How | Risk |
|---|---|---|
| At-most-once | Commit offset, then process | A crash after commit loses the message |
| At-least-once | Process, then commit offset | A crash before commit reprocesses: consumers must be idempotent |
| Effectively-once | Idempotent producer (producer ID + sequence numbers dedupe retries) + transactions (write outputs and offsets atomically), or idempotent sinks | Only inside Kafka-to-Kafka, or with an idempotent external write |

**Say it plainly:** exactly-once *delivery* over a network isn't possible; exactly-once *effect* is, by combining at-least-once delivery with idempotent processing.

#### Deep dive 4: queue-style features (what SQS adds)
- **Per-message acknowledgement with a visibility timeout:** a received message is hidden for N seconds; if not deleted in time, it reappears for another consumer.
- **Dead-letter queue:** after N failed receives, move the message aside for inspection.
- **Delayed messages** and per-message retries that don't block anything else.
- Log-based systems emulate these with retry topics and DLQ topics, because one stuck message would otherwise block its whole partition (head-of-line blocking).

#### Deep dive 5: storage details worth mentioning
- Each partition is a series of **segment files** plus a sparse offset index; retention deletes whole old segments (cheap).
- **Log compaction** keeps only the latest value per key: a changelog that doubles as a table snapshot (used for offsets and CDC).
- Producer batching and compression (linger, batch size, gzip or zstd) trade a few milliseconds for much higher throughput.
- **Tiered storage:** old segments move to object storage, so brokers keep only the hot tail on local disk.

## Part B. Design a distributed job scheduler

### Phase 1. Understand
- Schedule jobs to run once at a time, after a delay, or on a cron schedule ("every day at 02:00 UTC").
- Millions of scheduled jobs; tens of thousands firing per second at peak (the top of the hour).
- Each run happens **at least once, effectively once**; no run is silently skipped; a missed run is detected.
- Retries with backoff, timeouts, priorities and visibility (status, history, logs).

### Phase 2. Shape

```text
jobs       job_id | owner | schedule (cron or run_at) | payload | handler | retry_policy | timeout | enabled
job_runs   run_id | job_id | scheduled_for | status (PENDING/LEASED/RUNNING/SUCCEEDED/FAILED) | attempt | lease_owner | lease_expires_at | started_at | finished_at
```

`(job_id, scheduled_for)` is unique, so the same occurrence can't be created twice. The key idea: separate the **job** (the recipe) from each **run** (one cooking of it).

### Phase 3. Design

```flow
title: Distributed job scheduler
api: Scheduler API
db: Jobs + runs DB\n(partitioned by time) [db]
sc: Scheduler nodes\n(own a partition) [worker]
q: Ready queue\n(per priority) [queue]
w: Worker pool [worker]
rp: Reaper\n(expired leases) [worker]
api -> db : create job
sc -> db : find due runs
sc -> q : enqueue run
q -> w : lease run
w -> db : heartbeat, finish
rp -> db
```

1. **Materialise upcoming runs:** for cron jobs, a planner computes the next occurrence and inserts a `job_runs` row (idempotent thanks to the unique key).
2. **Find due runs efficiently:** index on `(scheduled_for, status)`; each scheduler node owns a shard of jobs (consistent hashing of `job_id`, or time buckets) so they don't all scan the same rows. Or keep the next few minutes of runs in memory in a **timing wheel** or a Redis sorted set keyed by time (`ZRANGEBYSCORE now`).
3. **Claim atomically:** `UPDATE job_runs SET status='LEASED', lease_owner=?, lease_expires_at=now()+30s WHERE run_id=? AND status='PENDING'`, or `SELECT … FOR UPDATE SKIP LOCKED`, so many schedulers pull work without blocking each other.
4. **Execute under a lease:** the worker heartbeats to extend it; if the worker dies, the lease expires and the **reaper** returns the run to PENDING (attempt + 1).
5. **Effectively once:** a run can execute twice (a slow worker, not a dead one), so handlers are idempotent (keyed by `run_id`) and writes carry a **fencing token** (the attempt number) so a stale worker's late write is rejected.
6. **Finish:** record status and schedule the next occurrence; failures retry with exponential backoff and jitter, then dead-letter and alert.

### Phase 4. Deepen: who fires the job?

> **Bad** — **One cron server.** Simple, until it's rebooted during the 02:00 window, and the nightly job silently never runs.

> **Good** — **One elected leader** (a lease in etcd or ZooKeeper) does all scheduling, with a standby ready to take over. Simple and correct for moderate scale, but one node must keep up with the whole top-of-the-hour burst, and a failover gap needs misfire handling.

> **Great** — **Sharded schedulers + atomic claims + leases + fencing.** Each node owns a shard of jobs; claims are conditional updates or SKIP LOCKED, so even overlapping ownership can't double-claim; workers hold heartbeated leases; a reaper recovers dead workers' runs; fencing tokens reject stale writes; and a planner detects missed runs after outages and applies each job's misfire policy.

> **In the wild** — Java's Quartz scheduler runs in "clustered" mode exactly this way: every node shares database tables and uses row locks to decide which node fires each trigger, so a node can die without jobs being lost or run twice.

### Scale and correctness concerns
- **Thundering herd at the top of the hour:** many cron jobs fire at 00:00. Add small deterministic jitter where the owner allows it, and let the ready queue absorb the burst.
- **Clock skew:** schedulers use a common time source; runs carry their intended `scheduled_for`, not "now".
- **Missed runs after an outage:** on startup, the planner finds past occurrences that never ran and applies the misfire policy (run once now, run all, or skip).
- **Long jobs and deploys:** drain in-flight work before a node stops; otherwise every deploy kills and retries long jobs.

> **From your work** — This is your Scope 3 ingestion pipeline, from the other side. You built a batching Kafka (Event Hubs) producer (per-key batches flushed on size or timer, GZIP + Base64 payloads, failed flushes merged back), a consumer that acks once a processing slot is held (at-most-once per pod) with recovery through a DB-driven retrigger and reconciliation cron, and semaphore back-pressure so the backlog stays visible as consumer lag. KEDA scales pods on that lag plus SQS depth, and your `SmartLifecycle` ScaleDownGuard pauses listeners and drains in-flight file jobs for up to 2 hours before a pod stops, which is the "long jobs and deploys" point above. Say clearly why you chose at-most-once plus retrigger rather than exactly-once: writes go to Postgres, not Kafka, so exactly-once would need idempotent writes keyed by row identity.

> **Remember this** — Queue: partitions of append-only logs, replicated with an ISR, `acks=all` + `min.insync.replicas=2`, consumers pull and own offsets, one consumer per partition, lag is the metric. Scheduler: job vs run, unique occurrence key, atomic claim, heartbeated lease, reaper, fencing token, idempotent handlers, misfire policy.

## Say it

> **30 seconds (queue)** — Topics are split into partitions, each an append-only log replicated to three brokers with a leader and an in-sync replica set. Producers hash keys to partitions for per-key ordering and write with acks=all; consumers pull and commit offsets, so replay is just seeking back. A Raft-based controller handles leader election with epochs for fencing. Consumer groups assign one consumer per partition; lag drives scaling.

> **30 seconds (scheduler)** — Jobs and their concrete runs live in a database with a unique key per occurrence. Scheduler nodes each own a shard, find due runs, and claim them with an atomic update or SKIP LOCKED; workers execute under a heartbeated lease, and a reaper re-queues runs whose lease expired. Because a run can execute twice, handlers are idempotent and writes carry a fencing token. Retries back off with jitter, misfires are handled on recovery, and nodes drain before shutdown.

## Practice

<details class="q"><summary>Why does Kafka make consumers pull instead of pushing to them?</summary>

Pull lets each consumer go at its own pace (natural back-pressure), lets it batch efficiently, and keeps the broker simple: it doesn't track per-consumer delivery state, it only serves reads from an offset. Replay and multiple independent groups fall out naturally. The cost is polling when idle, solved with long-poll fetches that wait for data.
</details>

<details class="q"><summary>A partition leader dies right after acknowledging a message to a producer using acks=1. What can happen?</summary>

With acks=1 only the leader had it. If a follower that hadn't fetched the message becomes leader, the message is lost, and when the old leader returns it truncates to the new leader's log. With acks=all and min.insync.replicas=2, the ack only happens after another in-sync replica has it, and the new leader comes from the ISR, so the message survives.
</details>

<details class="q"><summary>How do you stop two scheduler nodes firing the same job at the same time?</summary>

Make claiming atomic: the occurrence has a unique row, and the claim is a conditional update from PENDING to LEASED (or SELECT … FOR UPDATE SKIP LOCKED), so only one node wins. Shard ownership reduces contention but isn't relied on for correctness. If a lease expires while the original worker is still running, the fencing token (attempt number) makes the stale worker's writes fail, and idempotent handlers absorb any duplicate side effects.
</details>

<details class="q"><summary>One message in a partition always fails processing. What happens, and how do you fix it?</summary>

In a log, the consumer can't commit past it, so it retries forever and every later message in that partition waits: head-of-line blocking, visible as lag growing on one partition only. Fix: after N attempts, publish the message to a retry topic (with a delay) and then a dead-letter topic, commit past it, and alert. Keep the original key and partition info in headers so it can be replayed later once the bug is fixed. If strict per-key order matters, park all later messages for that key too, or pause just that key.
</details>

<details class="q"><summary>You have 12 partitions and 20 consumers in a group. Consumer lag keeps growing. What do you do?</summary>

Eight consumers are idle: only 12 can be active, one per partition. Adding consumers won't help. Options: make each consumer faster (batching, async I/O, more threads processing per partition while preserving per-key order), or increase the partition count (which remaps keys, so do it deliberately, ideally when per-key ordering can tolerate the switch or by creating a new topic and migrating). Also check whether one partition is hot because of a skewed key.
</details>

## Traps

- Promising exactly-once end to end without idempotent sinks.
- Thinking more consumers than partitions adds parallelism.
- A per-message ack design that leaves head-of-line blocking unaddressed.
- A single cron box with no failover.
- Leases without fencing.
- Ignoring missed runs after an outage.
