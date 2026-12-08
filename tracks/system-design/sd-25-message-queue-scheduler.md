# Design a distributed message queue (Kafka) and a distributed job scheduler
<!-- day: 13 | short: Queue and scheduler -->

Two infrastructure designs that share the same core: **durable, replicated, ordered logs** and **work that must run exactly once in effect**, despite crashes. You already know Kafka and SQS as a user from the core track; here you design them. **Patterns:** replication and leader election, partitioning, delivery guarantees, leases, idempotency.

## Part A: design a distributed message queue

### 1. Requirements
**Functional**
- Producers publish messages to a **topic**; consumers subscribe and read them.
- Multiple independent consumer groups each receive every message; within a group, each message goes to one consumer.
- Ordering within a key (all events for one order arrive in order).
- Retention by time or size; consumers can replay from an old position.

**Non-functional**
- High throughput (millions of messages per second across the cluster), low latency (ms).
- Durability: an acknowledged message survives broker failures.
- Configurable delivery: at-most-once, at-least-once, effectively-once.
- Horizontal scaling by adding brokers and partitions.

### 2. Core idea: the partitioned, replicated log
- A topic is split into **partitions**; each partition is an **append-only log** on disk. A message's identity is `(topic, partition, offset)`.
- Appending to the end of a file and reading sequentially is extremely fast (sequential disk I/O, OS page cache, zero-copy `sendfile` to the network).
- The producer picks the partition by `hash(key) % partitions`, so one key's messages go to one partition, in order.
- Consumers **pull** and track their own **offset** per partition (committed to an internal topic). The broker doesn't track per-message acks, so replay is just "seek to an earlier offset".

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

### 3. Replication and durability
- Each partition has a **leader** and followers on other brokers (replication factor 3). Producers write to the leader; followers fetch from it.
- The **in-sync replica set (ISR)** is the followers that are caught up. With `acks=all` and `min.insync.replicas=2`, a write is acknowledged only when at least 2 replicas have it, so one broker can die without losing acknowledged data.
- The **high-water mark** is the highest offset replicated to all ISR members; consumers only see messages up to it, so they never read something that could be lost in a failover.
- A **controller** (Raft-based metadata quorum, KRaft, in modern Kafka; ZooKeeper before) tracks brokers, elects a new leader from the ISR when one fails, and bumps a **leader epoch** so a returning old leader truncates its divergent tail: fencing again.

### 4. Consumer groups and rebalancing
- Partitions are the unit of parallelism: a group can have at most one active consumer per partition. Need more parallelism? Add partitions (plan ahead, because changing the count remaps keys).
- When consumers join or leave, a **rebalance** reassigns partitions. Cooperative (incremental) rebalancing moves only the partitions that must move, instead of stopping the whole group.
- **Consumer lag** (log end offset minus committed offset) is the key health metric and a great autoscaling signal.

### 5. Delivery semantics
| Semantics | How | Risk |
|---|---|---|
| At-most-once | Commit offset, then process | Crash after commit loses the message |
| At-least-once | Process, then commit offset | Crash before commit reprocesses: consumers must be idempotent |
| Effectively-once | Idempotent producer (producer ID + sequence numbers dedupe retries) + transactions (write outputs and offsets atomically), or idempotent sinks | Only inside Kafka-to-Kafka, or with an idempotent external write |

### 6. Queue-style features (what SQS adds)
- **Per-message acknowledgement with a visibility timeout:** a received message is hidden for N seconds; if not deleted in time, it reappears for another consumer.
- **Dead-letter queue:** after N failed receives, move the message aside for inspection.
- **Delayed messages** and per-message retries without blocking the partition.
- Log-based systems handle these with retry topics and DLQ topics, because one stuck message would otherwise block its whole partition (head-of-line blocking).

### 7. Storage details worth mentioning
- Each partition is a series of **segment files** plus a sparse offset index; retention deletes whole old segments (cheap).
- **Log compaction** keeps only the latest value per key: a changelog that doubles as a table snapshot (used for offsets and CDC).
- Batching and compression on the producer (linger, batch size, gzip or zstd) trade a few milliseconds of latency for much higher throughput.
- **Tiered storage:** old segments move to object storage, so brokers keep only the hot tail on local disk.

## Part B: design a distributed job scheduler

### 1. Requirements
- Schedule jobs to run once at a time, after a delay, or on a cron schedule ("every day at 02:00 UTC").
- Millions of scheduled jobs; tens of thousands firing per second at peak (top of the hour).
- Each run happens **at least once, effectively once**; no job is silently skipped; a missed run is detected.
- Retries with backoff, timeouts, priorities, and visibility (status, history, logs).

### 2. Data model
```
jobs       job_id | owner | schedule (cron or run_at) | payload | handler | retry_policy | timeout | enabled
job_runs   run_id | job_id | scheduled_for | status (PENDING/LEASED/RUNNING/SUCCEEDED/FAILED) | attempt | lease_owner | lease_expires_at | started_at | finished_at
```
`(job_id, scheduled_for)` is unique, so the same occurrence can't be created twice.

### 3. Architecture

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

### 4. How it works
1. **Materialise upcoming runs:** for cron jobs, a planner computes the next occurrence and inserts a `job_runs` row (idempotent thanks to the unique key).
2. **Find due runs efficiently:** index on `(scheduled_for, status)`; scheduler nodes each own a shard of jobs (by consistent hashing of `job_id`, or by time bucket) so they don't all scan the same rows. Alternatively, a **timing wheel** or a Redis sorted set keyed by timestamp (`ZRANGEBYSCORE now`) holds the next few minutes of runs in memory.
3. **Claim atomically:** `UPDATE job_runs SET status='LEASED', lease_owner=?, lease_expires_at=now()+30s WHERE run_id=? AND status='PENDING'`, or `SELECT … FOR UPDATE SKIP LOCKED` so many schedulers can pull work without blocking each other.
4. **Execute with a lease:** the worker heartbeats to extend the lease; if it dies, the lease expires and the **reaper** returns the run to PENDING (attempt + 1).
5. **Effectively once:** because a run can execute twice (a worker that was slow, not dead), handlers must be idempotent (keyed by `run_id`), and writes should carry a **fencing token** (the attempt number) so a stale worker's late write is rejected.
6. **Finish:** record status and schedule the next occurrence; failures retry with exponential backoff and jitter, then dead-letter and alert.

### 5. Scale and correctness concerns
- **Thundering herd at the top of the hour:** many cron jobs fire at 00:00. Add small deterministic jitter where the owner allows it, and let the ready queue absorb the burst.
- **Clock skew:** schedulers use a common time source; runs carry their intended `scheduled_for`, not "now".
- **Missed runs after an outage:** on startup, the planner finds occurrences in the past that never ran and applies the job's misfire policy (run once now, run all, or skip).
- **Leader-based alternative:** a single elected scheduler (via a lease in etcd or ZooKeeper) is simpler for moderate scale; shard by job hash when one leader isn't enough.
- **Long jobs and deploys:** drain in-flight work before a node stops; otherwise every deploy kills and retries long jobs.

> **From your work** — This is your Scope 3 ingestion pipeline, from the other side. You built a batching Kafka (Event Hubs) producer (per-key batches flushed on size or timer, GZIP + Base64 payloads, failed flushes merged back), a consumer that acks once a processing slot is held (at-most-once per pod) with recovery through a DB-driven retrigger and reconciliation cron, and semaphore back-pressure so the backlog stays visible as consumer lag. KEDA scales pods on that lag plus SQS depth, and your `SmartLifecycle` ScaleDownGuard pauses listeners and drains in-flight file jobs for up to 2 hours before a pod stops, which is the "long jobs and deploys" point above. Say clearly why you chose at-most-once plus retrigger rather than exactly-once: writes go to Postgres, not Kafka, so exactly-once would need idempotent writes keyed by row identity.

## Say it

> **30 seconds (queue)** — Topics are split into partitions, each an append-only log replicated to three brokers with a leader and an in-sync replica set. Producers hash keys to partitions for per-key ordering and write with acks=all; consumers pull and commit offsets, so replay is just seeking back. A Raft-based controller handles leader election with epochs for fencing. Consumer groups assign one consumer per partition; lag drives scaling.

> **30 seconds (scheduler)** — Jobs and their concrete runs live in a database with a unique key per occurrence. Scheduler nodes each own a shard, find due runs, and claim them with an atomic update or SKIP LOCKED; workers execute under a heartbeated lease, and a reaper re-queues runs whose lease expired. Because a run can execute twice, handlers are idempotent and writes carry a fencing token. Retries back off with jitter, misfires are handled on recovery, and nodes drain before shutdown.

## Follow-up questions

<details class="q"><summary>Why does Kafka make consumers pull instead of pushing to them?</summary>

Pull lets each consumer go at its own pace (natural back-pressure), lets it batch efficiently, and keeps the broker simple: it doesn't track per-consumer delivery state, only serves reads from an offset. Replay and multiple independent groups fall out naturally. The cost is polling when idle, solved with long-poll fetches that wait for data.
</details>

<details class="q"><summary>A partition leader dies right after acknowledging a message to a producer using acks=1. What can happen?</summary>

With acks=1 only the leader had it. If a follower that hadn't fetched the message becomes leader, the message is lost, and when the old leader returns it truncates to the new leader's log. With acks=all and min.insync.replicas=2, the ack only happens after another in-sync replica has it, and the new leader comes from the ISR, so the message survives.
</details>

<details class="q"><summary>How do you stop two scheduler nodes firing the same job at the same time?</summary>

Make claiming atomic: the occurrence has a unique row, and the claim is a conditional update from PENDING to LEASED (or SELECT … FOR UPDATE SKIP LOCKED), so only one node wins. Shard ownership reduces contention but isn't relied on for correctness. If a lease expires while the original worker is still running, the fencing token (attempt number) makes the stale worker's writes fail, and idempotent handlers absorb any duplicate side effects.
</details>

## Traps

- Promising exactly-once end to end without idempotent sinks.
- Thinking more consumers than partitions adds parallelism.
- A per-message ack design that leaves head-of-line blocking unaddressed.
- A single cron box with no failover.
- Leases without fencing.
- Ignoring missed runs after an outage.
