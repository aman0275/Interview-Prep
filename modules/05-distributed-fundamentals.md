# Distributed systems fundamentals

Distributed systems are hard for three reasons: the **network** is unreliable (messages are lost, delayed, duplicated, reordered), **clocks** disagree, and **nodes** fail partially. Every theorem and pattern here is a way of living with those three facts.

**Why this matters for a backend engineer.** The moment your system has more than one machine (an app server plus a database, two replicas, a cache, a queue), you are building a distributed system. You can't tell the difference between "the other machine is dead" and "the other machine is slow" or "the network dropped my message". Every question below, from "why did the user see old data?" to "why did the job run twice?", comes from that uncertainty.

> **Analogy** — Two people trying to coordinate by sending letters. Letters can get lost, arrive late or arrive twice. Each person's watch shows a slightly different time. Either person might fall asleep for a while without warning. Now try to agree on who owns the car this weekend. That's distributed systems.

## CAP theorem

### Understand
When a network **partition** splits your nodes, each side must choose: keep answering (and risk returning stale or conflicting data) or refuse to answer until it can be sure. You can't have both. That's CAP: during a **P**artition, choose **C**onsistency or **A**vailability.

- **C (consistency)** here means *linearizability*: every read sees the latest write, as if there were one copy.
- **A (availability)** means every request to a non-failed node gets a (non-error) response.
- **P (partition tolerance)** isn't optional in a real network. So the real choice is CP or AP *when a partition happens*.

### Walk through a partition
Two replicas, one in each data centre, both holding `stock = 1` for the last concert ticket. The link between data centres breaks.

```
   DC-East                 ✂ link down ✂               DC-West
 replica A: stock=1                                 replica B: stock=1
 Alice: "buy ticket" ─►                              ◄─ Bob: "buy ticket"
```

Each replica now has to decide, without being able to talk to the other:

- **Choose availability (AP):** both say "yes, sold". Both customers got an answer, but you sold one ticket twice. When the link heals, you must reconcile (refund someone, or apologise).
- **Choose consistency (CP):** a replica that can't reach a majority refuses: "sorry, try again later". Nobody is oversold, but some customers got an error.

Neither is "right". For tickets and money you usually want CP; for a "like" counter or a shopping cart, AP is fine and the merge is easy.

### In production
- **CP:** a bank balance or a leader-election store (etcd, ZooKeeper). During a partition, the minority side rejects writes rather than diverge.
- **AP:** a shopping cart or social likes (DynamoDB with eventually consistent reads, Cassandra). Both sides accept writes and reconcile later.

### PACELC: the better framing
CAP only talks about partitions, which are rare. **PACELC** adds: **E**lse (normal operation), choose **L**atency or **C**onsistency. Synchronous replication across regions is consistent but slow; asynchronous replication is fast but stale. This is the trade-off you make *every day*.

**Why it's a daily trade-off.** To make a write consistent everywhere, the leader must wait for other replicas to confirm before telling the client "done". If a replica is in another region 70 ms away, every write pays at least that 70 ms. If you don't wait (async replication), writes are fast, but a read from that replica might be a little behind. That choice exists on every write, partition or not.

| System | Partition → | Else → |
|---|---|---|
| DynamoDB (default reads), Cassandra | A | L |
| Spanner, etcd | C | C |
| PostgreSQL with async replicas | C on primary; replicas may be stale | L for replica reads |
| MongoDB (majority write concern) | C | C (tunable) |

### Say it
> **30 seconds** — CAP says that when the network partitions, a distributed system must choose between consistency (refuse requests it can't serve correctly) and availability (answer anyway, possibly with stale data). Since partitions will happen, the real design question is which behaviour each piece of data needs. I find PACELC more useful day to day: even without partitions, you're trading latency against consistency every time you choose sync or async replication.

> **2 minutes** — In a real network, partitions happen, so CAP is really a choice of behaviour during a partition: a CP system refuses requests on the side that can't reach a majority, so it never returns wrong data but loses availability there; an AP system keeps answering on both sides and reconciles afterwards. The C in CAP is linearizability, which is stricter than ACID's consistency. I don't label whole products CP or AP because most are tunable: DynamoDB lets you choose strongly consistent reads per request, Cassandra has consistency levels per query. And PACELC reminds me that even when the network is fine, synchronous replication buys consistency with latency, while asynchronous replication buys latency with staleness. So in a design I go data item by data item: balances and inventory reservations are CP, while feeds, counters and recommendations are AP and eventually consistent.

### Traps
- "Pick two of three" as if you can drop P. You can't, on a network.
- Confusing CAP's C (linearizability) with ACID's C (constraints hold).
- Labelling a whole product CP or AP: most are tunable per request (DynamoDB's `ConsistentRead`, Cassandra's consistency levels, Mongo's read and write concerns).

<details class="q"><summary>Interview: is a single PostgreSQL primary with async replicas CP or AP?</summary>

It depends which part you look at, which is why labels are misleading. Writes go only to the primary, so if the primary is cut off from clients, writes fail: that's CP behaviour for writes. Reads from async replicas stay available during a partition but may be stale: AP behaviour for replica reads. And if you fail over to a replica that hadn't received the last few writes, you lose those acknowledged writes, which is neither C nor ideal, which is why people use synchronous replication to at least one standby for critical data.

**Follow-up: how do you avoid losing writes on failover?** Synchronous replication (`synchronous_commit` with `synchronous_standby_names`) so a commit waits for at least one standby, or a managed service that does it for you (Aurora's storage layer writes to a quorum of six copies across three AZs).

</details>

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

**A story that shows each model.** Alice posts "We're engaged!" and Bob replies "Congratulations!".
- With **eventual** consistency, Carol might see Bob's reply before Alice's post exists, which is confusing.
- **Causal** consistency fixes that: Bob's reply was caused by Alice's post, so everyone sees the post first.
- **Read-your-writes** means Alice, refreshing her page, always sees her own post, even if Carol doesn't yet.
- **Monotonic reads** means Carol, refreshing twice, never sees the post and then sees it disappear (which happens if her two requests hit replicas with different lag).
- **Linearizable** means everyone sees exactly the same thing at the same moment, as if there were one database. Strongest, and the most expensive.

The session guarantees (read-your-writes, monotonic reads) are the ones users actually notice, and they are cheap to provide compared with full linearizability.

### Practical techniques for the session guarantees
- **Read-your-writes:** read from the primary for a few seconds after a user writes, or route a user's reads to the replica that has caught up to their last write's position (LSN).
- **Monotonic reads:** pin a user's session to one replica (sticky routing).
- **Causal:** carry version vectors or a "last seen" token with requests.

> **Rule of thumb** — Most systems need strong consistency for a small core (money, inventory reservation, uniqueness) and are fine with eventual consistency everywhere else. Say which data is which.

## Quorums

With N replicas, a write waits for W acknowledgements and a read queries R replicas. If **R + W > N**, every read overlaps the latest write in at least one replica. Typical: N=3, W=2, R=2. Trade-offs: W=N makes writes slow and fragile; R=1, W=1 is fast and eventually consistent. Quorums alone aren't linearizable under concurrent writes and failures (you also need read repair or similar), but they're the core idea behind Dynamo-style stores.

**Why the overlap works, with a picture.** Three replicas, W=2, R=2. A write of `v2` reaches A and B (C is slow and still has `v1`). A read asks any two replicas. Whatever two you pick, at least one of them is A or B:

```
Replicas:     A     B     C
After write:  v2    v2    v1        (W=2 reached A, B)
Read {A,C} →  v2,   v1   → take newest version → v2  ✓
Read {B,C} →  v2,   v1   → v2  ✓
Read {A,B} →  v2,   v2   → v2  ✓
```

The reader compares versions (timestamps or version numbers) and returns the newest, and often writes it back to the stale replica (**read repair**). Tuning: an analytics counter might use W=1, R=1 for speed; a user profile W=2, R=2 for freshness; Cassandra calls these consistency levels `ONE`, `QUORUM`, `ALL`.

## Consensus: Raft in plain words

### Understand
Consensus lets several nodes agree on one ordered sequence of decisions, even if some crash. It powers etcd (Kubernetes' brain), Kafka's KRaft, Consul, CockroachDB and RabbitMQ quorum queues.

**Why you need it.** Replicating data is easy when nothing fails: the leader sends every write to the followers. The hard part is failure: if the leader dies, who takes over, and how do we make sure the new leader has every write the old leader confirmed to a client? And how do we stop two nodes both believing they're the leader? Consensus algorithms like Raft (and Paxos before it) answer those questions with proofs.

### How Raft works
1. **Leader election:** nodes start as followers. If a follower hears nothing from a leader within a randomised timeout, it becomes a candidate, increments the **term**, and asks for votes. A majority makes it leader. Randomised timeouts make split votes rare.
2. **Log replication:** clients send writes to the leader; it appends to its log and sends entries to followers. Once a **majority** have it, the entry is **committed** and applied.
3. **Safety:** a node only votes for candidates whose log is at least as up to date as its own, so a new leader always has every committed entry.

```
Term 3, leader = N1
client ─ write x=5 ─► N1 log: [..., x=5]
                       ├──► N2 log: [..., x=5]  ack ┐
                       ├──► N3 log: [..., x=5]  ack ┼─ majority (3 of 5) → COMMITTED → reply "ok"
                       ├──► N4 (slow)               │
                       └──► N5 (down)               ┘
```

**What happens when the leader dies.** N1 crashes. N2's election timer (say 180 ms) fires first, so it becomes a candidate for term 4 and asks for votes. N3 votes for it because N2's log is at least as complete as N3's. N4 might have a shorter log; it still votes for N2 because N2 is more up to date. With 3 of 5 votes, N2 is leader for term 4. Because `x=5` was on a majority (N1, N2, N3), and any majority that elects a new leader must include at least one of those nodes, the new leader is guaranteed to have it. That's the key safety argument: **any two majorities overlap**.

**Terms stop old leaders.** If N1 wakes up after a long GC pause and still thinks it's leader of term 3, its first message reveals the higher term 4, and it steps down. Its stale writes were never committed (it couldn't reach a majority), so nothing is lost.

**Majority** is the key: with 5 nodes you tolerate 2 failures; with 3 nodes, 1. That's why clusters are odd-sized: 4 nodes tolerate the same 1 failure as 3.

| Cluster size | Majority needed | Failures tolerated |
|---|---|---|
| 1 | 1 | 0 |
| 3 | 2 | 1 |
| 4 | 3 | 1 |
| 5 | 3 | 2 |
| 7 | 4 | 3 (but writes get slower) |

> **30 seconds** — Raft elects a leader by majority vote; the leader appends each write to its log and replicates it, and a write is committed once a majority has it. Because any two majorities overlap, a newly elected leader always has every committed write. You need 2f+1 nodes to survive f failures, which is why etcd clusters are 3 or 5 nodes.

<details class="q"><summary>Interview: why don't we run a 2-node or 4-node etcd cluster?</summary>

A majority of 2 is 2, so a 2-node cluster stops accepting writes if either node fails: worse availability than one node. A majority of 4 is 3, so 4 nodes tolerate one failure, exactly like 3 nodes, but every write must reach 3 nodes instead of 2, so it's slower and has more hardware that can fail. Odd sizes give the best fault tolerance per node. Bigger clusters (7+) tolerate more failures but every write waits on more replicas, so 3 or 5 is the norm.

**Follow-up: a 3-node cluster is split 2–1 by a network partition. What happens?** The side with 2 nodes still has a majority, so it elects (or keeps) a leader and accepts writes. The single node can't reach a majority, so it can't become leader and rejects writes. When the partition heals, it catches up from the leader. No split brain.

</details>

## Time and ordering

### Why clocks can't be trusted
Wall clocks drift and NTP adjusts them, sometimes backwards. Two events on different machines can't be ordered reliably by timestamp. **Last-write-wins with wall clocks silently loses data.**

**Example of the data loss.** Server A's clock is 50 ms fast. A user updates their address on server B at real time 12:00:00.100 (timestamp .100), then corrects it on server A at 12:00:00.120 (timestamp .170 because of the skew). Fine so far. But if the order is reversed (correction on B *after* the first update on A), B's later write gets an *earlier* timestamp and last-write-wins throws it away. The user's correction silently disappears.

### Tools
- **Lamport clocks:** a counter incremented on every event and on message receipt (`max(local, received) + 1`). Gives an order consistent with causality, but can't tell you whether two events were concurrent.
- **Vector clocks:** one counter per node; can detect concurrent writes (conflicts). Used in Dynamo-style systems.
- **Hybrid logical clocks (HLC):** physical time plus a logical counter; close to wall time and causally consistent (CockroachDB, MongoDB).
- **TrueTime (Spanner):** GPS and atomic clocks bound the uncertainty; Spanner waits out the uncertainty before committing, which gives global linearizability.
- **Fencing tokens:** a lock service hands out increasing tokens; the storage rejects writes with an older token. This stops a paused "zombie" process that thinks it still holds a lock.

**Lamport clock in action.** Node A does an event (counter 1) and sends a message carrying 1. Node B's counter is 0; on receipt it sets `max(0, 1) + 1 = 2`. Any event caused by that message gets a higher number than its cause. The order is consistent with cause and effect even though no clock was consulted.

**When vector clocks help.** Two users edit the same cart on different replicas at the same time. Replica 1's version is `{R1:3, R2:1}`, replica 2's is `{R1:2, R2:2}`. Neither is greater in every position, so the system knows these are **concurrent** and must merge (for a cart: union of items) instead of picking one and losing the other. That's exactly what Amazon's original Dynamo did.

<details class="q"><summary>Interview: why not just use timestamps to order events across services?</summary>

Because clocks on different machines disagree by milliseconds or more and can jump backwards when NTP corrects them, so "the later timestamp" isn't reliably "the later event". For most logging and display, that's fine. For correctness decisions, like which write wins or whether an event is stale, I use something that doesn't depend on wall time: a version number on the row (optimistic concurrency), a sequence from a single source such as the database or a Kafka partition offset, or logical clocks. Where order matters per entity, I route that entity's events through one partition so the broker gives me the order.

</details>

## Failure modes you should name

- **Crash failures:** the node stops. Easy to reason about.
- **Omission:** messages lost. Handle with retries and idempotency.
- **Timing:** GC pauses, slow disks, noisy neighbours. A node that's slow looks dead, and it may come back thinking it's still the leader.
- **Partial failure:** the database accepted the write but the response was lost. Did it happen? You don't know, so make it safe to retry.
- **Split brain:** two nodes both believe they're the leader. Prevent it with majority quorums, leases and fencing.
- **Gray failure:** the health check passes but real requests fail (for example the disk is full only for writes). Health checks should exercise real paths.
- **Byzantine:** nodes lie. Ignored in most backend systems (relevant to blockchains).

**The most important one in interviews: partial failure.** Your service calls the payment provider, and the call times out. Three possibilities: the request never arrived; it arrived and failed; or it **succeeded and the response was lost**. From your side they look identical. If you retry blindly, you may charge twice. If you don't retry, you may never charge. The only safe design is to make the operation **idempotent** (send an idempotency key so the provider can recognise the retry) and, if needed, to **query the status** before retrying. Almost every reliability pattern in the next modules exists because of this one problem.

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

**Why a lock with an expiry still isn't enough: the zombie problem.**

```
Client 1: acquire lock (expires in 30 s, token 33)
Client 1: ── long GC pause (40 s) ──────────────────────────► wakes up, writes "I still hold the lock!"
                    lock expires at 30 s
Client 2: acquire lock (token 34) ─► writes
Storage:  accepts token 34 write; later REJECTS client 1's write because 33 < 34   ← fencing
```

Without fencing, both clients wrote while each believed it held the lock. With a **fencing token** (a number that increases with each lock grant, checked by the storage), the stale holder's write is rejected. In databases, the same effect comes from a version column (`UPDATE … WHERE version = 33`).

> **From your work** — EFF used a Postgres advisory lock across pods so only one pod rebuilt the entity-resolution index at a time, and Atlas used one for its EF id-clash self-heal. Good follow-up answer: *"Advisory locks are session-scoped, so they're released automatically if the pod dies and its connection drops. That's a built-in lease. The catch is connection poolers: in PgBouncer transaction mode a session lock can leak to another client, so we used direct connections for it."*

### Traps
- A lock without an expiry: a crashed holder blocks everyone forever.
- A lock with an expiry but no fencing: a paused holder wakes up and writes after its lock expired.
- Using locks where idempotency or a unique constraint would do.

<details class="q"><summary>Interview: how would you implement leader election for a set of worker pods?</summary>

On Kubernetes, the simplest correct option is a `Lease` object via the client library's leader-election helper: each pod tries to acquire the lease, the holder renews it every few seconds, and if it stops renewing, another pod takes over after the lease duration. Outside Kubernetes, a Postgres advisory lock on a dedicated connection or an etcd/Consul lease works the same way. Whatever the mechanism, I assume there can briefly be two leaders (a paused old leader), so the work itself is protected: idempotent operations, unique constraints, or fencing tokens on writes.

**Follow-up: why not Redis `SET NX`?** It's fine for efficiency (avoid doing work twice most of the time), but Redis replication is asynchronous, so a failover can lose the lock and grant it twice. For correctness, pair it with fencing or use a consensus-backed store.

</details>

## Scenarios

<details class="q"><summary>Your service reads from a Postgres replica, and users complain their just-saved changes disappear on refresh. Explain and fix.</summary>

Replication lag: the write went to the primary; the next read hit an asynchronous replica that hadn't caught up. This violates read-your-writes. Fixes, from simplest: read from the primary for that user for a few seconds after a write (store a "last write at" timestamp in the session); route reads that must be fresh to the primary; or record the primary's WAL position (LSN) after the write and only read from a replica that has replayed past it. Also monitor replica lag and alert, because lag of seconds usually means the replica is undersized or a long query is blocking replay.

</details>

<details class="q"><summary>Two instances of a scheduled job both ran and double-charged customers. How do you prevent it?</summary>

Two layers. **Coordination:** elect one runner, using a Postgres advisory lock, a lease row with an expiry, a Kubernetes Lease, or move the trigger to one place (Kubernetes CronJob with `concurrencyPolicy: Forbid`, EventBridge Scheduler). **Safety:** make the job idempotent regardless, for example a unique constraint on `(customer_id, billing_period)` for charges, so even if two runners get through, the second insert fails. Never rely on the lock alone for money.

</details>

<details class="q"><summary>A call to an external payment API timed out. Do you retry?</summary>

Only safely. A timeout means I don't know whether the charge happened. If the provider supports idempotency keys (Stripe does), I send the same key on the retry, so a duplicate is recognised and returns the original result. If it doesn't, I query the payment's status by my own reference before deciding to retry. I record the attempt in my database before calling, so after a crash I know there's an uncertain payment to reconcile. Retries use exponential backoff with jitter and a limit, and anything still uncertain goes to a reconciliation job rather than being retried forever.

</details>
