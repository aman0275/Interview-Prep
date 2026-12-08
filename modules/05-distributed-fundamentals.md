# Distributed systems fundamentals

Distributed systems are hard for three reasons: the **network** is unreliable (messages are lost, delayed, duplicated, reordered), **clocks** disagree, and **nodes** fail partially. Every theorem and pattern here is a way of living with those three facts.

## CAP theorem

### Understand
When a network **partition** splits your nodes, each side must choose: keep answering (and risk returning stale or conflicting data) or refuse to answer until it can be sure. You can't have both. That's CAP: during a **P**artition, choose **C**onsistency or **A**vailability.

- **C (consistency)** here means *linearizability*: every read sees the latest write, as if there were one copy.
- **A (availability)** means every request to a non-failed node gets a (non-error) response.
- **P (partition tolerance)** isn't optional in a real network. So the real choice is CP or AP *when a partition happens*.

### In production
- **CP:** a bank balance or a leader-election store (etcd, ZooKeeper). During a partition, the minority side rejects writes rather than diverge.
- **AP:** a shopping cart or social likes (DynamoDB with eventually consistent reads, Cassandra). Both sides accept writes and reconcile later.

### PACELC: the better framing
CAP only talks about partitions, which are rare. **PACELC** adds: **E**lse (normal operation), choose **L**atency or **C**onsistency. Synchronous replication across regions is consistent but slow; asynchronous replication is fast but stale. This is the trade-off you make *every day*.

| System | Partition → | Else → |
|---|---|---|
| DynamoDB (default reads), Cassandra | A | L |
| Spanner, etcd | C | C |
| PostgreSQL with async replicas | C on primary; replicas may be stale | L for replica reads |
| MongoDB (majority write concern) | C | C (tunable) |

### Say it
> **30 seconds** — CAP says that when the network partitions, a distributed system must choose between consistency (refuse requests it can't serve correctly) and availability (answer anyway, possibly with stale data). Since partitions will happen, the real design question is which behaviour each piece of data needs. I find PACELC more useful day to day: even without partitions, you're trading latency against consistency every time you choose sync or async replication.

### Traps
- "Pick two of three" as if you can drop P. You can't, on a network.
- Confusing CAP's C (linearizability) with ACID's C (constraints hold).
- Labelling a whole product CP or AP: most are tunable per request (DynamoDB's `ConsistentRead`, Cassandra's consistency levels, Mongo's read and write concerns).

## Consistency models

From strongest to weakest, with what each guarantees:

| Model | Guarantee | Example |
|---|---|---|
| **Linearizable (strong)** | Every operation appears to happen at one instant between its start and end; everyone sees the same latest value | etcd, Spanner, a single Postgres primary |
| **Sequential** | All nodes see operations in the same order, not necessarily real-time order | Some replicated logs |
| **Causal** | If A caused B (B saw A), everyone sees A before B; unrelated writes can be seen in any order | Comment replies after their post |
| **Read-your-writes** | You always see your own writes | After updating my profile I see the update |
| **Monotonic reads** | You never see time go backwards (newer, then older) | Not bouncing between replicas with different lag |
| **Eventual** | If writes stop, replicas converge | DNS, DynamoDB default reads, S3 replication |

### Practical techniques for the session guarantees
- **Read-your-writes:** read from the primary for a few seconds after a user writes, or route a user's reads to the replica that has caught up to their last write's position (LSN).
- **Monotonic reads:** pin a user's session to one replica (sticky routing).
- **Causal:** carry version vectors or a "last seen" token with requests.

> **Rule of thumb** — Most systems need strong consistency for a small core (money, inventory reservation, uniqueness) and are fine with eventual consistency everywhere else. Say which data is which.

## Quorums

With N replicas, a write waits for W acknowledgements and a read queries R replicas. If **R + W > N**, every read overlaps the latest write in at least one replica. Typical: N=3, W=2, R=2. Trade-offs: W=N makes writes slow and fragile; R=1, W=1 is fast and eventually consistent. Quorums alone aren't linearizable under concurrent writes and failures (you also need read repair or similar), but they're the core idea behind Dynamo-style stores.

## Consensus: Raft in plain words

### Understand
Consensus lets several nodes agree on one ordered sequence of decisions, even if some crash. It powers etcd (Kubernetes' brain), Kafka's KRaft, Consul, CockroachDB and RabbitMQ quorum queues.

### How Raft works
1. **Leader election:** nodes start as followers. If a follower hears nothing from a leader within a randomised timeout, it becomes a candidate, increments the **term**, and asks for votes. A majority makes it leader. Randomised timeouts make split votes rare.
2. **Log replication:** clients send writes to the leader; it appends to its log and sends entries to followers. Once a **majority** have it, the entry is **committed** and applied.
3. **Safety:** a node only votes for candidates whose log is at least as up to date as its own, so a new leader always has every committed entry.

**Majority** is the key: with 5 nodes you tolerate 2 failures; with 3 nodes, 1. That's why clusters are odd-sized: 4 nodes tolerate the same 1 failure as 3.

> **30 seconds** — Raft elects a leader by majority vote; the leader appends each write to its log and replicates it, and a write is committed once a majority has it. Because any two majorities overlap, a newly elected leader always has every committed write. You need 2f+1 nodes to survive f failures, which is why etcd clusters are 3 or 5 nodes.

## Time and ordering

### Why clocks can't be trusted
Wall clocks drift and NTP adjusts them, sometimes backwards. Two events on different machines can't be ordered reliably by timestamp. **Last-write-wins with wall clocks silently loses data.**

### Tools
- **Lamport clocks:** a counter incremented on every event and on message receipt (`max(local, received) + 1`). Gives an order consistent with causality, but can't tell you whether two events were concurrent.
- **Vector clocks:** one counter per node; can detect concurrent writes (conflicts). Used in Dynamo-style systems.
- **Hybrid logical clocks (HLC):** physical time plus a logical counter; close to wall time and causally consistent (CockroachDB, MongoDB).
- **TrueTime (Spanner):** GPS and atomic clocks bound the uncertainty; Spanner waits out the uncertainty before committing, which gives global linearizability.
- **Fencing tokens:** a lock service hands out increasing tokens; the storage rejects writes with an older token. This stops a paused "zombie" process that thinks it still holds a lock.

## Failure modes you should name

- **Crash failures:** the node stops. Easy to reason about.
- **Omission:** messages lost. Handle with retries and idempotency.
- **Timing:** GC pauses, slow disks, noisy neighbours. A node that's slow looks dead, and it may come back thinking it's still the leader.
- **Partial failure:** the database accepted the write but the response was lost. Did it happen? You don't know, so make it safe to retry.
- **Split brain:** two nodes both believe they're the leader. Prevent it with majority quorums, leases and fencing.
- **Gray failure:** the health check passes but real requests fail (for example the disk is full only for writes). Health checks should exercise real paths.
- **Byzantine:** nodes lie. Ignored in most backend systems (relevant to blockchains).

## Distributed locks and leader election

### When you need them
Only one instance should run the nightly job, rebuild an index, or process a tenant at a time.

### Options
| Approach | Strength | Watch out for |
|---|---|---|
| Database row lock or `SELECT … FOR UPDATE SKIP LOCKED` | Simple, transactional | Holds a connection |
| **Postgres advisory locks** | Cheap, released when the session ends | Tied to a connection; PgBouncer transaction mode breaks session locks |
| Redis `SET key value NX PX 30000` | Fast | Async replication can lose a lock on failover; Redlock is debated; use fencing tokens for correctness |
| etcd / ZooKeeper / Consul leases | Proper consensus-backed locks | Another system to run |
| Kubernetes `Lease` objects | Built in for controllers | Same lease caveats |

> **From your work** — EFF used a Postgres advisory lock across pods so only one pod rebuilt the entity-resolution index at a time, and Atlas used one for its EF id-clash self-heal. Good follow-up answer: *"Advisory locks are session-scoped, so they're released automatically if the pod dies and its connection drops. That's a built-in lease. The catch is connection poolers: in PgBouncer transaction mode a session lock can leak to another client, so we used direct connections for it."*

### Traps
- A lock without an expiry: a crashed holder blocks everyone forever.
- A lock with an expiry but no fencing: a paused holder wakes up and writes after its lock expired.
- Using locks where idempotency or a unique constraint would do.

## Scenarios

<details class="q"><summary>Your service reads from a Postgres replica, and users complain their just-saved changes disappear on refresh. Explain and fix.</summary>

Replication lag: the write went to the primary; the next read hit an asynchronous replica that hadn't caught up. This violates read-your-writes. Fixes, from simplest: read from the primary for that user for a few seconds after a write (store a "last write at" timestamp in the session); route reads that must be fresh to the primary; or record the primary's WAL position (LSN) after the write and only read from a replica that has replayed past it. Also monitor replica lag and alert, because lag of seconds usually means the replica is undersized or a long query is blocking replay.

</details>

<details class="q"><summary>Two instances of a scheduled job both ran and double-charged customers. How do you prevent it?</summary>

Two layers. **Coordination:** elect one runner, using a Postgres advisory lock, a lease row with an expiry, a Kubernetes Lease, or move the trigger to one place (Kubernetes CronJob with `concurrencyPolicy: Forbid`, EventBridge Scheduler). **Safety:** make the job idempotent regardless, for example a unique constraint on `(customer_id, billing_period)` for charges, so even if two runners get through, the second insert fails. Never rely on the lock alone for money.

</details>
