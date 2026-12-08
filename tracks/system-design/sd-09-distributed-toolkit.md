# Distributed toolkit: IDs, clocks, consensus, locks and transactions
<!-- day: 5 | short: Distributed toolkit -->

These are the small mechanisms that make large designs correct: generating unique IDs without a central bottleneck, ordering events without trusting clocks, electing a leader, holding a lock safely, and changing data across services. Interviewers reach for them in deep dives ("how do you generate the short code?", "what if two workers grab the same job?"). The core track covers consensus, sagas and the outbox in detail ([Distributed fundamentals](#05-distributed-fundamentals), [Distributed patterns](#06-distributed-patterns)); this module gives you the interview-ready toolkit.

## Unique ID generation

### Understand
Every record needs a unique ID. On one database, an auto-increment column works. Across many servers and shards, you need IDs that are unique without coordination, ideally **sortable by time** (so recent items cluster in indexes and feeds sort naturally) and compact.

### Compare
| Approach | How | Sortable | Size | Coordination | Weakness |
|---|---|---|---|---|---|
| **Auto-increment** | Database sequence | Yes | 8 B | Single DB | Bottleneck; leaks volume; hard across shards |
| **UUIDv4** | 122 random bits | No | 16 B | None | Random inserts fragment B-tree indexes |
| **UUIDv7 / ULID** | 48-bit millisecond timestamp + random bits | Yes (by ms) | 16 B | None | Larger than 64 bits |
| **Snowflake** | 41-bit timestamp + 10-bit machine ID + 12-bit sequence | Yes | 8 B | Assign machine IDs once | Clock skew; machine ID management |
| **Ticket server / ranges** | Central service hands out blocks (e.g., 1,000 IDs) to each server | Roughly | 8 B | Per block, not per ID | Gaps on restart; central dependency |
| **Hash of content** | SHA-256 of the data | No | 32 B | None | Only for content-addressed data (dedupe) |

### Snowflake in detail
```
| 1 bit unused | 41 bits: ms since custom epoch | 10 bits: machine id | 12 bits: sequence |
   ~69 years of timestamps        1,024 machines        4,096 IDs per ms per machine
```
- Each generator increments the sequence within the same millisecond and waits for the next millisecond if it runs out (4M IDs/s per machine).
- **Clock going backwards** (NTP adjustment) could produce duplicates: refuse to generate until the clock catches up, or keep the last timestamp and continue from it.
- Machine IDs come from configuration, a coordination service (ZooKeeper/etcd lease), or the pod ordinal in a StatefulSet.

> **Rule of thumb** — Use UUIDv7 (or ULID) by default: no coordination, time-ordered, index-friendly. Use Snowflake when you need 64-bit IDs (compact keys, cheaper indexes) and can manage machine IDs. Never expose sequential IDs publicly if volume is sensitive.

## Clocks and ordering

### Why physical clocks can't order events
- Server clocks drift and are corrected by NTP, often by milliseconds, sometimes more; they can jump backwards.
- So "last write wins by timestamp" can drop a newer write that had an older timestamp.

### Logical clocks
| Clock | How | What it tells you |
|---|---|---|
| **Lamport timestamp** | Counter incremented on each event; on receive, `max(local, received) + 1` | A total order consistent with causality (if A → B then L(A) < L(B)); cannot detect concurrency |
| **Vector clock** | One counter per node; merge by element-wise max | Whether two events are causally ordered **or concurrent** (conflict detection) |
| **Hybrid logical clock (HLC)** | Physical time + logical counter | Close to wall-clock time and causality-preserving (CockroachDB, YugabyteDB) |
| **TrueTime** (Spanner) | GPS and atomic clocks give a bounded uncertainty interval; transactions wait out the uncertainty | Externally consistent global transactions |

> **Rule of thumb** — For ordering within one entity, don't use clocks at all: use a per-entity sequence number or a single partition (Kafka partition, one DB row with a version column).

## Consensus and leader election

### Understand
**Consensus** lets a group of nodes agree on a value (or a log of values) even when some fail. It underpins leader election, configuration stores and replicated state machines. **Raft** and **Paxos** are the main algorithms; in practice you use **etcd**, **ZooKeeper** or **Consul**, or a database that embeds Raft.

### Raft in one minute
1. Nodes are followers, candidates or a leader. Time is divided into numbered **terms**.
2. If a follower hears no heartbeat, it becomes a candidate and requests votes. A node with a **majority** of votes becomes leader for that term.
3. The leader appends client commands to its log and replicates them; an entry is **committed** once a majority has it.
4. A candidate can only win if its log is at least as up to date as the majority's, so committed entries are never lost.
5. Needs a majority: 3 nodes tolerate 1 failure, 5 tolerate 2. Even numbers add cost without extra tolerance.

```flow
title: Leader election with a coordination service
dir: LR
w1: Worker 1
w2: Worker 2
w3: Worker 3
zk: etcd / ZooKeeper\n(Raft, 3 or 5 nodes) [db]
w1 -> zk : acquire lease (wins)
w2 -> zk : watch
w3 -> zk : watch
```

### Using it for leader election
- Each candidate tries to create a key with a **lease** (etcd) or an **ephemeral sequential node** (ZooKeeper). The winner is leader while it keeps renewing the lease.
- Others watch the key and take over when it disappears (leader crashed or lost its session).
- Kubernetes has this built in: the **Lease** object, used by controllers and available to your apps.

## Distributed locks

### Understand
A lock across processes so that only one does something at a time: run a scheduled job, process a file, update an external system.

### Options
| Option | How | Safety | Notes |
|---|---|---|---|
| **Database row / advisory lock** | `SELECT … FOR UPDATE`, `pg_try_advisory_lock(key)` | Strong (within one DB) | Simple when you already have Postgres |
| **Redis `SET key token NX PX 30000`** | Set if absent with expiry; release with a check-and-delete script | Good for efficiency; not safe for correctness under pauses | Single Redis is a SPOF; Redlock over 5 nodes is debated |
| **etcd / ZooKeeper** | Lease or ephemeral node, with a revision number | Strong (consensus) | Best for correctness-critical locks |
| **Kubernetes Lease** | Leader election object | Strong enough for controllers | |

### The fencing token problem
A lock with a timeout can expire while the holder is paused (GC pause, network delay). Another process takes the lock, and then the first one wakes up and writes anyway.

```seq
title: Why locks need fencing tokens
participants: Client A, Lock service, Client B, Storage
Client A -> Lock service: acquire
Lock service --> Client A: granted, token 33
note Client A: long GC pause; lease expires
Client B -> Lock service: acquire
Lock service --> Client B: granted, token 34
Client B -> Storage: write (token 34)
Client A -> Storage: write (token 33)
Storage --> Client A: rejected: token 33 < 34
```

Fix: the lock service issues a **monotonically increasing token**; the storage layer rejects writes with a token lower than one it has seen. Without fencing, treat distributed locks as an optimisation (avoid duplicate work), and make the operation itself idempotent for correctness.

> **From your work** — You used Postgres advisory locks across pods (for example the advisory-lock self-heal for emission-factor ID clashes) and per-(company, period) locks to serialise ranking recomputes. That's the pragmatic choice: a lock in the same database as the data, with transactional semantics. Mention that for correctness-critical cases you'd still make the operation idempotent.

## Failure detection: heartbeats and gossip

- **Heartbeats:** nodes send "I'm alive" every interval; missing k heartbeats marks a node suspect. Trade-off: short timeouts detect failure fast but cause false positives during GC pauses or network blips.
- **Phi accrual detector** (Cassandra, Akka): outputs a suspicion level based on the observed heartbeat arrival distribution instead of a fixed timeout.
- **Gossip protocol:** each node periodically exchanges state with a few random peers; information spreads through the cluster in O(log N) rounds. Used for membership and failure detection (Cassandra, Consul, Redis Cluster) without a central coordinator.
- **Split brain:** a partition makes two groups each believe the other is dead. Prevent with **quorums** (only the majority side acts) and fencing.

## Distributed transactions

### Understand
When one business operation updates data owned by several services or databases, you can't use one local transaction. Options:

| Approach | How | Consistency | Availability / latency | Use |
|---|---|---|---|---|
| **Two-phase commit (2PC)** | Coordinator asks all participants to prepare, then commit | Atomic | Blocking: if the coordinator dies after prepare, participants hold locks | Within one database cluster or XA-capable systems; rarely across services |
| **Three-phase commit** | Adds a pre-commit phase to avoid blocking | Atomic under some failure models | More round trips; not partition-safe | Mostly theoretical |
| **Saga** | A sequence of local transactions, each with a **compensating** action | Eventually consistent | Non-blocking | Cross-service business workflows (orders, bookings) |
| **Outbox + idempotent consumers** | Write the business change and an event in one local transaction; relay publishes | Eventually consistent, no lost events | High | Reliable event publishing |

```seq
title: An orchestrated saga for an order
participants: Orchestrator, Orders, Payments, Inventory
Orchestrator -> Orders: create order (PENDING)
Orchestrator -> Payments: charge
Payments --> Orchestrator: charged
Orchestrator -> Inventory: reserve items
Inventory --> Orchestrator: out of stock
Orchestrator -> Payments: refund (compensation)
Orchestrator -> Orders: mark CANCELLED
```

- **Orchestration** (a central coordinator, e.g., Temporal, Step Functions) is easier to understand and monitor. **Choreography** (services react to each other's events) has less coupling but the flow is harder to see.
- Compensations must be idempotent and retryable; some steps can't be undone (an email was sent), so order steps with the irreversible ones last.
- Design the semantic states (PENDING, CONFIRMED, CANCELLED) so users see a sensible status while the saga runs.

## Say it

> **30 seconds** — For IDs I use UUIDv7 or Snowflake-style IDs: unique without coordination and sortable by time. I don't trust wall clocks for ordering; I use per-entity sequence numbers or logical clocks. For leader election and correctness-critical locks I use etcd or ZooKeeper leases with fencing tokens, and for cross-service changes I use sagas with compensations plus the outbox pattern, not two-phase commit.

> **2 minutes** — Snowflake packs a millisecond timestamp, a machine ID and a per-millisecond sequence into 64 bits, so IDs are compact, unique and roughly time-ordered; I handle clock regressions by waiting. UUIDv7 gives the same ordering without machine IDs at 128 bits. Clocks drift, so last-write-wins on timestamps can lose data; within an entity I order with a version or sequence, and across nodes Lamport or vector clocks capture causality and detect concurrent writes. Consensus via Raft gives a replicated log that survives a minority of failures; I use it through etcd or ZooKeeper for leader election with leases. Locks with timeouts can expire during a pause, so the storage must reject stale holders using fencing tokens, or the operation must be idempotent anyway. Failure detection uses heartbeats or gossip, with quorums to avoid split brain. For transactions across services, 2PC blocks and couples availability, so I use sagas, orchestrated for visibility, with idempotent compensations, and the outbox to publish events reliably.

## Scenarios

<details class="q"><summary>Two instances of a cron job both send the monthly invoice email. How do you make it run once?</summary>

Coordination: one runner via a lock (Postgres advisory lock or a lease row with expiry, or a Kubernetes CronJob with `concurrencyPolicy: Forbid`, or an EventBridge schedule triggering one task). Safety: make the job idempotent per invoice: a unique constraint on `(customer_id, period)` in an `invoices_sent` table written in the same transaction as the send record, so a second run skips customers already done. Never rely on the lock alone.
</details>

<details class="q"><summary>You need globally unique, roughly sortable 64-bit IDs across 300 servers. Design it.</summary>

Snowflake: 41 bits of milliseconds since a custom epoch (~69 years), 10 bits of worker ID (1,024 workers), 12 bits of sequence (4,096/ms/worker). Worker IDs are assigned by leasing them from etcd at startup (released on shutdown, expiring if the server dies) or from StatefulSet ordinals. Handle clock skew by refusing to issue IDs if the clock goes backwards (wait or fail) and alerting. IDs are k-sorted (ordered across workers only to the millisecond), which is fine for feeds.
</details>

<details class="q"><summary>Why is two-phase commit rarely used between microservices?</summary>

It's blocking: participants hold locks between prepare and commit, and if the coordinator fails at that point they're stuck until it recovers. It couples the availability of all services (all must be up), adds round trips to every transaction, and many technologies (Kafka, most NoSQL stores, external APIs) can't participate. Sagas with compensations and idempotent steps give eventual consistency with independent availability, which suits most business workflows.
</details>

## Traps

- Using wall-clock timestamps to order events across machines.
- Treating a Redis lock as safe for correctness without fencing or idempotency.
- Even-sized consensus clusters (4 nodes tolerate no more failures than 3).
- Sagas without idempotent compensations, or with irreversible steps first.
- Random UUIDv4 primary keys in large B-tree tables without considering index fragmentation.
