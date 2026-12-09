# Distributed toolkit: IDs, clocks, consensus, locks and transactions
<!-- day: 8 | short: Distributed toolkit -->

On one machine, a lot of things are free: the database hands out the next ID, the clock tells you what happened first, a mutex stops two threads clashing, and a transaction keeps several tables in step. The moment Shelfie runs on many machines, **every one of those freebies disappears**. This module is about the small mechanisms that bring them back.

Interviewers reach for these in deep dives: "how do you generate the short code?", "what if two workers grab the same job?", "what if the payment succeeds but the order update fails?". We'll take six problems in the order a growing system meets them. The core track goes deeper on consensus, sagas and the outbox ([Distributed fundamentals](#05-distributed-fundamentals), [Distributed patterns](#06-distributed-patterns)).

## Problem 1. Who gets which ID?

### The situation
Shelfie shards its posts across 16 databases. Each database has its own auto-increment counter, so shard 3 and shard 9 both create post number 1,000,482. Two different posts, one ID. Links break, caches return the wrong post.

You need IDs that are **unique without asking anyone**, ideally **sortable by time** (so recent items sit together in indexes and feeds sort naturally), and compact.

> **Bad** — **Auto-increment per database.** Unique on one database, duplicated across shards. A single shared counter fixes uniqueness but becomes a bottleneck and a single point of failure, and sequential IDs leak your business volume to competitors.

> **Good** — **Random UUIDs (v4).** 122 random bits: no coordination, effectively never collide. But they're 16 bytes, not sortable, and random inserts scatter across a B-tree index, which hurts write performance on big tables.

> **Great** — **Time-ordered IDs**: UUIDv7/ULID (a millisecond timestamp followed by random bits), or Snowflake-style 64-bit IDs. Unique without coordination, sortable by creation time, and index-friendly.

### Snowflake in detail
```text
| 1 bit unused | 41 bits: ms since custom epoch | 10 bits: machine id | 12 bits: sequence |
   ~69 years of timestamps        1,024 machines        4,096 IDs per ms per machine
```
- Each generator increments the sequence within the same millisecond and waits for the next millisecond if it runs out (up to about 4 million IDs a second per machine).
- **If the clock jumps backwards** (an NTP correction), it could repeat IDs: refuse to generate until the clock catches up, or keep the last timestamp and continue from it.
- Machine IDs come from configuration, a coordination service (an etcd or ZooKeeper lease), or the pod ordinal in a Kubernetes StatefulSet.

> **In the wild** — Twitter created Snowflake around 2010 when it moved away from MySQL auto-increment IDs, and open-sourced it. Instagram published its own variant: a timestamp, a logical shard number and a sequence, generated inside Postgres, so every ID also says which shard holds the row. Both are worth naming.

| Approach | How | Sortable | Size | Coordination | Weakness |
|---|---|---|---|---|---|
| **Auto-increment** | Database sequence | Yes | 8 B | Single DB | Bottleneck; leaks volume; hard across shards |
| **UUIDv4** | 122 random bits | No | 16 B | None | Random inserts fragment B-tree indexes |
| **UUIDv7 / ULID** | 48-bit ms timestamp + random bits | Yes (by ms) | 16 B | None | Larger than 64 bits |
| **Snowflake** | 41-bit timestamp + 10-bit machine ID + 12-bit sequence | Yes | 8 B | Assign machine IDs once | Clock skew; machine ID management |
| **Ticket server / ranges** | A central service hands each server a block (say 1,000 IDs) | Roughly | 8 B | Per block, not per ID | Gaps on restart; central dependency |
| **Hash of content** | SHA-256 of the data | No | 32 B | None | Only for content-addressed data (dedupe) |

> **Rule of thumb** — Use UUIDv7 (or ULID) by default: no coordination, time-ordered, index-friendly. Use Snowflake when you need 64-bit IDs (compact keys, cheaper indexes) and can manage machine IDs. Never expose sequential IDs publicly if volume is sensitive.

## Problem 2. What happened first?

### The situation
A user edits a caption twice in quick succession from their phone. The two edits land on different servers. Server A's clock is 40 ms ahead of server B's. The system keeps "the latest by timestamp", and the *older* edit wins. The user's correction silently disappears.

### Why clocks can't be trusted
Server clocks drift and get corrected by NTP, usually by milliseconds, sometimes more, and occasionally they jump **backwards**. So "last write wins by timestamp" can quietly drop a newer write that happened to carry an older timestamp.

> **Analogy** — Asking several servers what time it is, is like asking a room full of people with cheap watches. Everyone is roughly right, nobody agrees to the millisecond, and you can't use their watches to decide who spoke first.

### The fix: count, don't time
> **Rule of thumb** — To order changes to **one thing**, don't use clocks at all: use a per-item version or sequence number, or route all changes for that item through one place (one Kafka partition, one database row with a version column).

When you genuinely need ordering *across* machines, there are logical clocks:

| Clock | How | What it tells you |
|---|---|---|
| **Lamport timestamp** | A counter incremented on each event; on receive, `max(local, received) + 1` | An order consistent with cause and effect (if A caused B, L(A) < L(B)); can't spot concurrent events |
| **Vector clock** | One counter per node; merge by taking the max of each | Whether two events are causally ordered **or concurrent** (so you can detect conflicts) |
| **Hybrid logical clock (HLC)** | Physical time plus a logical counter | Close to real time and causality-preserving (CockroachDB, YugabyteDB) |
| **TrueTime** (Spanner) | GPS and atomic clocks give a time *interval* with bounded uncertainty; transactions wait out the uncertainty | Globally ordered transactions |

## Problem 3. Who's in charge?

### The situation
Shelfie has a job that recalculates trending shelves every minute. It must run on exactly one machine. Run it on one fixed server and the job dies with that server. Run it everywhere and it runs eight times. You need the machines to **agree on a leader**, and to agree on a new one when the leader dies.

### Consensus, in plain words
**Consensus** lets a group of machines agree on a value (or a sequence of values) even when some of them fail. It's the foundation of leader election, configuration stores and replicated logs. The main algorithms are **Raft** and **Paxos**, but you almost never implement them: you use **etcd**, **ZooKeeper** or **Consul**, or a database that has Raft inside.

### Raft in one minute
1. Each machine is a follower, a candidate or the leader. Time is split into numbered **terms**.
2. If a follower stops hearing the leader's heartbeat, it becomes a candidate and asks for votes. Whoever gets a **majority** leads that term.
3. The leader appends commands to its log and copies them to the others; an entry is **committed** once a majority has it.
4. A candidate can only win if its log is at least as complete as the majority's, so committed entries are never lost.
5. It needs a majority alive: 3 machines survive 1 failure, 5 survive 2. Even numbers add cost but no extra tolerance.

> **Analogy** — A committee that can only pass a motion with a majority present. If the chair leaves, anyone can call a vote, but only someone who has the full minutes can be elected, so no decision already made is ever forgotten.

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
- Each candidate tries to create a key with a **lease** (etcd) or an **ephemeral node** (ZooKeeper). The winner is leader for as long as it keeps renewing the lease.
- The others watch the key and take over when it disappears (the leader crashed or lost its session).
- Kubernetes has this built in: the **Lease** object, used by its own controllers and available to your apps.

> **In the wild** — Kubernetes itself stores all cluster state in etcd, a Raft-based store, and its controllers use leases so only one copy of each controller is active at a time. When you run Kubernetes, you're already relying on consensus every second.

## Problem 4. Only one at a time: distributed locks

### The situation
Two instances of the monthly billing job start at the same moment after a deploy. Both email every customer their invoice. Customers get two invoices and some pay twice.

### The options

| Option | How | Safety | Notes |
|---|---|---|---|
| **Database row / advisory lock** | `SELECT … FOR UPDATE`, `pg_try_advisory_lock(key)` | Strong (within one DB) | Simple when you already have Postgres |
| **Redis `SET key token NX PX 30000`** | Set if absent, with expiry; release with a check-and-delete script | Fine for efficiency; not safe for correctness when processes pause | A single Redis is a SPOF; Redlock across 5 nodes is debated |
| **etcd / ZooKeeper** | Lease or ephemeral node, with a revision number | Strong (consensus) | Best for correctness-critical locks |
| **Kubernetes Lease** | Leader-election object | Strong enough for controllers | |

### The trap: a lock can expire while you still think you hold it
A lock with a timeout can expire while its holder is frozen (a long GC pause, a network stall). Another process takes the lock and does its work. Then the first process wakes up, still believing it holds the lock, and writes anyway.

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

**The fix: fencing tokens.** The lock service hands out an ever-increasing number with each grant; the storage rejects any write carrying a lower number than one it has already seen. Without fencing, treat a distributed lock as an **optimisation** (avoid duplicate work), and make the operation itself idempotent for correctness.

> **Analogy** — A fencing token is like the numbered ticket at a deli counter. If you wander off and your number gets skipped, the counter won't serve you when you come back waving ticket 33, because they're already on 34.

> **In the wild** — Martin Kleppmann's widely read essay on distributed locking criticised Redis's Redlock algorithm for exactly this reason: without fencing tokens, no lock with timeouts can be safe against process pauses. It's a well-known debate, and knowing it exists is a senior signal.

> **From your work** — You used Postgres advisory locks across pods (for example the advisory-lock self-heal for emission-factor ID clashes) and per-(company, period) locks to serialise ranking recomputes. That's the pragmatic choice: a lock in the same database as the data, with transactional semantics. Mention that for correctness-critical cases you'd still make the operation idempotent.

## Problem 5. Is that machine dead, or just slow?

You can't tell the difference between a crashed machine and a slow network. Every failure detector is a guess.

- **Heartbeats:** each machine sends "I'm alive" every interval; missing several in a row marks it suspect. Short timeouts detect failure fast but cause false alarms during GC pauses and network blips.
- **Phi accrual detector** (Cassandra, Akka): instead of a fixed timeout, it learns the normal rhythm of heartbeats and outputs a *level of suspicion*.
- **Gossip:** each machine regularly swaps what it knows with a few random peers; news spreads through the whole cluster in O(log N) rounds, with no central coordinator (Cassandra, Consul, Redis Cluster).
- **Split brain:** a network partition makes two groups each believe the other is dead. Prevent it with **quorums** (only the majority side may act) and fencing.

> **Analogy** — Gossip works like office rumours: you tell two colleagues, they each tell two more, and by lunch everyone knows, without anyone sending an all-staff email.

## Problem 6. One change, several services

### The situation
Placing a Shelfie premium order touches three services: Orders creates the order, Payments charges the card, Entitlements unlocks premium. Payments succeeds, then Entitlements is down. The customer has paid for something they don't have. There's no single database transaction that spans all three.

> **Bad** — **Call the three services one after another and hope.** Any failure in the middle leaves the system half-done, with no record of what to undo.

> **Good** — **Two-phase commit (2PC).** A coordinator asks every participant to *prepare*, then to *commit*. It's atomic, but it's **blocking**: if the coordinator dies between the phases, participants sit holding locks. It ties every service's availability together, and most technologies (Kafka, most NoSQL stores, third-party APIs) can't take part.

> **Great** — **A saga**: a sequence of local transactions, each with a **compensating action** that undoes it. If step 3 fails, run the compensations for steps 2 and 1. Pair it with the **outbox pattern** (write the business change and its event in one local transaction, and let a relay publish the event), so no step's event is ever lost.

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

| Approach | How | Consistency | Availability / latency | Use |
|---|---|---|---|---|
| **Two-phase commit (2PC)** | Coordinator asks all participants to prepare, then commit | Atomic | Blocking: if the coordinator dies after prepare, participants hold locks | Within one database cluster or XA-capable systems; rarely across services |
| **Three-phase commit** | Adds a pre-commit phase to avoid blocking | Atomic under some failure models | More round trips; not partition-safe | Mostly theoretical |
| **Saga** | A sequence of local transactions, each with a **compensating** action | Eventually consistent | Non-blocking | Cross-service business workflows (orders, bookings) |
| **Outbox + idempotent consumers** | Write the business change and an event in one local transaction; a relay publishes | Eventually consistent, no lost events | High | Reliable event publishing |

Getting sagas right:
- **Orchestration** (a central coordinator such as Temporal or AWS Step Functions) is easier to understand and monitor. **Choreography** (services react to each other's events) couples less, but the overall flow is harder to see.
- Compensations must be idempotent and retryable. Some steps can't be undone (an email was sent), so put irreversible steps **last**.
- Give the business object clear in-between states (PENDING, CONFIRMED, CANCELLED) so users see something sensible while the saga runs.

> **Analogy** — Booking a holiday is a saga. You book the flight, then the hotel, then the car. If the car hire falls through and you cancel the trip, you don't "roll back time"; you cancel the hotel and the flight, possibly paying a fee. Compensations are real actions, not undo buttons.

> **In the wild** — Uber built a workflow engine called Cadence to run long, multi-step business processes reliably; its creators later founded Temporal, now a common choice for orchestrated sagas. Mentioning "a durable workflow engine like Temporal or Step Functions" is the modern answer to "who coordinates the saga?".

> **Remember this** — IDs: time-ordered, no coordination. Ordering: version numbers, not clocks. Leaders: leases from etcd/ZooKeeper. Locks: fencing tokens, or idempotency. Failure detection is always a guess; use quorums. Cross-service changes: sagas with compensations plus the outbox, not 2PC.

## Say it

> **30 seconds** — For IDs I use UUIDv7 or Snowflake-style IDs: unique without coordination and sortable by time. I don't trust wall clocks for ordering; I use per-entity sequence numbers or logical clocks. For leader election and correctness-critical locks I use etcd or ZooKeeper leases with fencing tokens, and for cross-service changes I use sagas with compensations plus the outbox pattern, not two-phase commit.

> **2 minutes** — Snowflake packs a millisecond timestamp, a machine ID and a per-millisecond sequence into 64 bits, so IDs are compact, unique and roughly time-ordered; I handle clock regressions by waiting. UUIDv7 gives the same ordering without machine IDs at 128 bits. Clocks drift, so last-write-wins on timestamps can lose data; within an entity I order with a version or sequence, and across nodes Lamport or vector clocks capture causality and detect concurrent writes. Consensus via Raft gives a replicated log that survives a minority of failures; I use it through etcd or ZooKeeper for leader election with leases. Locks with timeouts can expire during a pause, so the storage must reject stale holders using fencing tokens, or the operation must be idempotent anyway. Failure detection uses heartbeats or gossip, with quorums to avoid split brain. For transactions across services, 2PC blocks and couples availability, so I use sagas, orchestrated for visibility, with idempotent compensations, and the outbox to publish events reliably.

## Practice

<details class="q"><summary>Two instances of a cron job both send the monthly invoice email. How do you make it run once?</summary>

Coordination: one runner via a lock (a Postgres advisory lock or a lease row with expiry, or a Kubernetes CronJob with `concurrencyPolicy: Forbid`, or an EventBridge schedule triggering one task). Safety: make the job idempotent per invoice: a unique constraint on `(customer_id, period)` in an `invoices_sent` table written in the same transaction as the send record, so a second run skips customers already done. Never rely on the lock alone.
</details>

<details class="q"><summary>You need globally unique, roughly sortable 64-bit IDs across 300 servers. Design it.</summary>

Snowflake: 41 bits of milliseconds since a custom epoch (~69 years), 10 bits of worker ID (1,024 workers), 12 bits of sequence (4,096 per ms per worker). Worker IDs are assigned by leasing them from etcd at startup (released on shutdown, expiring if the server dies) or from StatefulSet ordinals. Handle clock skew by refusing to issue IDs if the clock goes backwards (wait or fail) and alerting. IDs are k-sorted (ordered across workers only to the millisecond), which is fine for feeds.
</details>

<details class="q"><summary>Why is two-phase commit rarely used between microservices?</summary>

It's blocking: participants hold locks between prepare and commit, and if the coordinator fails at that point they're stuck until it recovers. It couples the availability of all services (all must be up), adds round trips to every transaction, and many technologies (Kafka, most NoSQL stores, external APIs) can't participate. Sagas with compensations and idempotent steps give eventual consistency with independent availability, which suits most business workflows.
</details>

<details class="q"><summary>Why does a 4-node consensus cluster tolerate no more failures than a 3-node one?</summary>

Consensus needs a majority. With 3 nodes the majority is 2, so 1 can fail. With 4 nodes the majority is 3, so still only 1 can fail, and you're paying for an extra machine and an extra vote on every write. With 5, the majority is 3, so 2 can fail. That's why clusters are sized 3 or 5 (sometimes 7).
</details>

<details class="q"><summary>A worker takes a Redis lock with a 30-second expiry, then hits a 45-second GC pause. What can go wrong, and how do you protect against it?</summary>

The lock expires during the pause; another worker acquires it and starts the same job. When the first worker resumes, it still believes it holds the lock and writes, so both act at once: duplicate work or corrupted data. Protections: fencing tokens (the storage rejects writes with an older token than it has seen), making the operation idempotent (unique constraints, conditional updates on a version), and for correctness-critical cases, a consensus-backed lock service rather than a single Redis.
</details>

## Traps

- Using wall-clock timestamps to order events across machines.
- Treating a Redis lock as safe for correctness without fencing or idempotency.
- Even-sized consensus clusters (4 nodes tolerate no more failures than 3).
- Sagas without idempotent compensations, or with irreversible steps first.
- Random UUIDv4 primary keys in large B-tree tables without considering index fragmentation.
