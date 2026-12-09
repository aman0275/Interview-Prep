# Scaling data: replication, partitioning and consistent hashing
<!-- day: 7 | short: Scaling data -->

On Day 1, Shelfie's database hit two walls: first too many **reads**, then too many **writes** and too much **data**. The two fixes were copying the data (**replication**) and splitting it (**partitioning**, or sharding). Almost every large design rests on these two ideas, so today we slow down and look at each properly: how they work, what goes wrong, and what to say.

The core track covers the Postgres side ([Database scaling](#11-database-scaling)). This module is the distributed-systems view interviewers probe: replication modes, quorums, consistent hashing, rebalancing and hot keys.

> **Analogy** — Replication is photocopying the whole phone book and putting a copy in every library, so more people can read it and one fire doesn't destroy it. Partitioning is splitting the phone book into volumes (A–F, G–M…) so no single book is too heavy. Big systems do both: every volume, photocopied.

## Part 1. Replication: keeping copies

### Why copy data at all?
Three reasons, and it helps to say which one you're after:
1. **Survive failures:** if one machine dies, another has the data.
2. **Serve more reads:** spread reads across copies.
3. **Be closer to users:** a copy in each region cuts latency.

The hard part is keeping copies in agreement while writes keep arriving.

### Three ways to organise copies

| Model | How writes work | Pros | Cons | Examples |
|---|---|---|---|---|
| **Single-leader** | All writes go to one leader; followers copy its log | Simple, no write conflicts, strong consistency from the leader | The leader is a write bottleneck; failover needed | Postgres, MySQL, MongoDB replica sets, Kafka partitions |
| **Multi-leader** | Several leaders (often one per region) accept writes and sync with each other | Local writes in every region; survives losing a region | **Write conflicts** must be resolved | Multi-region MySQL setups, CouchDB, collaborative apps |
| **Leaderless** | Clients write to several copies directly; reads ask several | No failover; writes stay available | Needs quorums, repair processes; eventual consistency | Cassandra, DynamoDB (internally), Riak |

```flow
title: Single-leader replication
dir: LR
c: Writes [client]
l: Leader [db]
f1: Follower 1 [db]
f2: Follower 2 [db]
r: Reads [client]
c -> l
l --> f1 : replication log
l --> f2
r -> f1, f2
```

> **Analogy** — Single-leader is a newsroom with one editor: every change goes through them, then copies go out. Multi-leader is two editors in different cities editing the same document; sometimes they change the same sentence and someone must decide whose version wins. Leaderless is a group chat where you tell several friends at once and later compare notes.

### Wait for the copies, or not?
- **Synchronous:** the leader waits until followers confirm before saying "saved". No data lost on failover, but every write is slower, and writes stall if a follower is slow.
- **Asynchronous:** say "saved" immediately; followers catch up. Fast, but if the leader crashes, the last few writes may be lost, and followers can serve **stale reads**.
- **Semi-synchronous:** wait for one follower (or a majority), not all. This is the usual compromise; Kafka's `acks=all` with `min.insync.replicas=2` is the same idea.

### What replication lag looks like to users

| Problem | What the user sees | Fix |
|---|---|---|
| **Read-your-writes** | You post a comment, refresh, and it's gone (the read hit a lagging copy) | Read your own recent writes from the leader, or wait for a copy that has caught up to your write |
| **Monotonic reads** | A comment appears, then disappears on the next refresh (two different copies) | Pin each user's reads to one copy (hash user → replica) |
| **Consistent prefix** | You see an answer before its question | Keep related writes in one partition, or use causal consistency |

### When the leader dies: failover and split brain
Failover means: notice the leader is gone (missed heartbeats), promote the most up-to-date follower, and send writes there. Two things can go wrong:
- **Lost writes:** with async replication, writes the old leader acknowledged but never shipped are gone.
- **Split brain:** the old leader was only slow, not dead, comes back, and *also* accepts writes. Now two leaders disagree. Prevent it with consensus-based election (Raft, ZooKeeper/etcd) and **fencing tokens**, so writes from the old leader are rejected ([Distributed toolkit](#sd-09-distributed-toolkit)).

> **In the wild** — GitHub published a detailed post-incident report in 2018: a brief network partition triggered an automatic database failover to another data centre, and some writes had reached the old primary but not the new one. Reconciling them took around a day of degraded service. It's a real-world reminder that failover with asynchronous replication can lose or fork writes, and that automatic failover across regions needs great care.

## Part 2. Quorums: leaderless agreement by counting

In a leaderless store with **N** copies of each item, a write waits for **W** copies to confirm, and a read asks **R** copies and takes the newest answer.

- If **W + R > N**, the set you wrote to and the set you read from **must overlap** by at least one copy, so a read sees the latest write (ignoring concurrent writes).
- Typical: N = 3, W = 2, R = 2. Survives one copy being down for both reads and writes.
- Tune for the workload: W = N, R = 1 for fast reads; W = 1, R = N for fast writes; W = 1, R = 1 for speed with only eventual consistency.

> **Analogy** — Three friends keep the club's diary. Every update must be told to at least two of them; anyone checking asks at least two. However you pick the two, they always share at least one friend who heard the latest update.

**How leaderless stores heal themselves:**
- **Read repair:** a read that finds a stale copy writes the newer value back to it.
- **Hinted handoff:** if a copy is down, another node holds the write with a "hint" and hands it over when the copy returns.
- **Anti-entropy with Merkle trees:** copies compare trees of hashes over their data and sync only the branches that differ.
- **Sloppy quorums:** during failures, accept writes on nodes outside the usual set (more available, weaker guarantees).

## Part 3. Partitioning: splitting the data

### Why split?
Replication doesn't help writes: every copy still takes every write. When writes or data size outgrow one machine, you split the data so each machine owns a slice. Writes and storage then scale with the number of machines. The price: queries across slices, transactions across slices, and moving data when you add machines.

**The partition key is the single most important decision in the design.**

### Four ways to split

| Strategy | How | Pros | Cons |
|---|---|---|---|
| **Range** | Keys in sorted ranges (A–F, G–M…) or time ranges | Efficient range scans | Hot spots (all new writes hit the latest time range) |
| **Hash** | `hash(key) mod N` or a hash ring | Even spread | Range queries hit every shard |
| **Directory / lookup** | A table maps key → shard | Flexible; move tenants individually | The directory is one more thing to scale and cache |
| **Geographic / tenant** | By region or customer | Data residency, isolation | Uneven sizes |

### Choosing a partition key
- **Many distinct values** (high cardinality) and **even access** (no single value dominates).
- **Matches the main query**, so most requests touch one partition: `user_id` for user data, `conversation_id` for messages, `tenant_id` for B2B.
- **Avoid ever-increasing keys** (timestamps, auto-increment IDs) with range partitioning: every new write lands on the last partition.

### Secondary indexes on split data
- **Local index:** each partition indexes its own data. Writes are cheap; a query by the secondary attribute must ask every partition and merge the answers (scatter-gather).
- **Global index:** the index itself is partitioned by the indexed value. Reads hit one index partition; writes must also update a remote index, usually asynchronously.

## Part 4. Consistent hashing: adding machines without chaos

### The problem
Shelfie's cache uses `hash(key) mod 4` across four cache servers. Black Friday is coming, so the team adds a fifth: `mod 5`. Instantly, about 80% of keys map to a different server. The cache is effectively empty, every request falls through to the database, and the database falls over. The fix for load caused the outage.

### How consistent hashing fixes it

<figure class="dg"><svg viewBox="0 0 640 350" style="width:640px;max-width:100%;min-width:min(640px,560px)" role="img" aria-label="Consistent hashing ring" xmlns="http://www.w3.org/2000/svg"><defs><marker id="ring1" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="ahb" d="M0,0 L10,5 L0,10 z"/></marker></defs><circle cx="210" cy="175" r="118" fill="none" style="stroke:var(--line-2);stroke-width:6"/><text class="lt" x="210" y="169" text-anchor="middle">hash space 0 … 2³²</text><text class="lt" x="210" y="187" text-anchor="middle">(clockwise)</text><path class="e as" d="M238.7,40.0 A138,138 0 0,1 274.8,53.2" marker-end="url(#ring1)"/><circle cx="234.5" cy="59.6" r="5" style="fill:var(--bg-raised);stroke:var(--ink);stroke-width:1.5"/><text class="nt" x="232.0" y="22.5" text-anchor="middle">k1</text><path class="e as" d="M307.6,272.6 A138,138 0 0,1 261.7,303.0" marker-end="url(#ring1)"/><circle cx="293.4" cy="258.4" r="5" style="fill:var(--bg-raised);stroke:var(--ink);stroke-width:1.5"/><text class="nt" x="329.2" y="282.7" text-anchor="middle">k2</text><path class="e as" d="M75.0,146.3 A138,138 0 0,1 117.7,72.4" marker-end="url(#ring1)"/><circle cx="94.6" cy="150.5" r="5" style="fill:var(--bg-raised);stroke:var(--ink);stroke-width:1.5"/><text class="nt" x="53.5" y="157.0" text-anchor="middle">k3</text><circle cx="269.0" cy="72.8" r="13" style="fill:var(--say)"/><text class="nt" x="269.0" y="77.3" text-anchor="middle" style="fill:var(--on-brand);font-weight:800">A</text><circle cx="169.6" cy="285.9" r="13" style="fill:var(--say)"/><text class="nt" x="169.6" y="290.4" text-anchor="middle" style="fill:var(--on-brand);font-weight:800">A</text><circle cx="326.2" cy="195.5" r="13" style="fill:var(--story)"/><text class="nt" x="326.2" y="200.0" text-anchor="middle" style="fill:var(--on-brand);font-weight:800">B</text><circle cx="93.8" cy="195.5" r="13" style="fill:var(--story)"/><text class="nt" x="93.8" y="200.0" text-anchor="middle" style="fill:var(--on-brand);font-weight:800">B</text><circle cx="250.4" cy="285.9" r="13" style="fill:var(--analogy)"/><text class="nt" x="250.4" y="290.4" text-anchor="middle" style="fill:var(--on-brand);font-weight:800">C</text><circle cx="134.2" cy="84.6" r="13" style="fill:var(--analogy)"/><text class="nt" x="134.2" y="89.1" text-anchor="middle" style="fill:var(--on-brand);font-weight:800">C</text><text class="nt" x="390" y="62">Servers A, B, C each sit at two points</text><text class="nt" x="390" y="81">(virtual nodes) on the ring.</text><text class="nt" x="390" y="109">A key belongs to the next server</text><text class="nt" x="390" y="128">point clockwise from its hash:</text><text class="lt" x="390" y="147">k1 → A,   k2 → C,   k3 → C</text><text class="nt" x="390" y="175">Add server D between k3 and C:</text><text class="lt" x="390" y="194">only keys like k3 move to D.</text><text class="lt" x="390" y="213">Everything else stays put (about 1/N moves).</text><text class="nt" x="390" y="241">More virtual nodes per server</text><text class="lt" x="390" y="260">= smoother load, and a failed server's keys</text><text class="lt" x="390" y="279">spread over many servers, not one.</text></svg><figcaption>Consistent hashing with virtual nodes</figcaption></figure>

1. Put both **servers** and **keys** on the same circle of hash values (say 0 to 2³²).
2. A key belongs to the **first server clockwise** from its position.
3. Adding a server takes over only the keys between it and the server before it: about **1/N** of keys move, not almost all.
4. **Virtual nodes:** each physical server appears at many points (100–256) on the circle. This evens out the load, and when a server leaves, its keys spread across many servers instead of all landing on one neighbour. Bigger machines get more virtual nodes.
5. **Replication on the ring:** store each key on the next R distinct physical servers clockwise (Dynamo, Cassandra).

> **Analogy** — Picture a round table with seats numbered like a clock, and guests (keys) seated around it. Each waiter (server) serves the guests between them and the previous waiter. Hire a new waiter and they take over one stretch of the table; every other guest keeps their waiter.

> **In the wild** — Amazon's Dynamo paper made consistent hashing with virtual nodes famous, and Cassandra inherited the design. The same idea shows up in client libraries for memcached, in CDN and load-balancer request routing, and in chat systems that route each user's session to a stable server.

Alternatives worth naming: **rendezvous (highest random weight) hashing** (score every server for each key and pick the top; simple and even) and **jump consistent hash** (very fast, but servers can only be added at the end).

## Part 5. Rebalancing: growing without pain

| Approach | How | Used by |
|---|---|---|
| **Fixed number of partitions** | Create far more partitions than machines (say 1,000 for 10 machines); move whole partitions between machines | Elasticsearch, Kafka (partition reassignment), Riak, Couchbase |
| **Dynamic splitting** | Split a partition when it grows too big; merge small ones | HBase, MongoDB, DynamoDB, Spanner |
| **Proportional to nodes** | Each machine owns a fixed number of ranges (vnodes) | Cassandra |

> **Rule of thumb** — Never rebalance by changing `mod N`. Pre-split into many logical partitions (or use a ring), and move partitions, not keys. Throttle the moves so rebalancing doesn't hurt live traffic.

## Part 6. Hot keys: when one key is everyone's favourite

Even a perfect partition key fails when one value is wildly popular: a celebrity's posts, a flash-sale product, a viral link. All that traffic lands on one partition, and adding machines doesn't help.

| Technique | How | Trade-off |
|---|---|---|
| **Key salting / splitting** | Write to `key#0…key#9`; read all 10 and merge | Reads cost 10×; use only for the few hot keys |
| **Caching hot reads** | In-process cache + distributed cache with a short TTL | Staleness |
| **Request coalescing** | Merge concurrent identical requests into one backend call | |
| **Dedicated capacity** | Move a hot tenant to its own shard or cell | Operational effort |
| **Write buffering** | Add up increments in memory or a stream, flush periodically | Counts lag slightly |

## What sharding costs (say these out loud)

- **Cross-shard queries** become scatter-gather; design so common queries stay on one shard.
- **Cross-shard transactions** need sagas or two-phase commit; avoid them by keeping data that changes together on one shard (same tenant, same shard).
- **Global uniqueness** (unique emails) needs a separate lookup table or a global index.
- **Resharding** is a migration project: double-writing, backfill, verification, cut-over.
- **Operational load:** more machines, backups, monitoring, and schema changes everywhere.

> **From your work** — The Kafka ingestion keyed batches per key so related records stayed ordered within a partition, and the 82M-row `scope3_carbon_summary` table was partitioned in Postgres with per-partition indexes built `CONCURRENTLY`. Both are partitioning stories: one for ordering and throughput, one for query performance and maintenance.

> **Remember this** — Replication = copies (reads, survival); partitioning = slices (writes, size). Async copies lag, so handle read-your-writes. W + R > N means reads see writes. The partition key decides everything. Consistent hashing moves 1/N of keys, not all. Hot keys need special treatment.

## Say it

> **30 seconds** — Replication copies data for availability and read scale; partitioning splits data so writes and storage scale out. Single-leader replication is simplest; leaderless systems use quorums, where W plus R greater than N makes reads overlap writes. I pick a partition key with high cardinality that matches the main query, and I use consistent hashing with virtual nodes so adding a node moves only about one Nth of the data.

> **2 minutes** — For replication, single-leader gives strong consistency from the leader and no conflicts, but the leader caps writes and needs safe failover with fencing to avoid split brain. Multi-leader helps multi-region writes but needs conflict resolution. Leaderless, like Cassandra, writes to W of N replicas and reads from R, repairing with read repair, hinted handoff and Merkle-tree anti-entropy. Async replication means lag, so I handle read-your-writes by reading recent writes from the leader and monotonic reads by pinning users to a replica. For partitioning, the key decides everything: high cardinality, even load, and most queries served by one partition. Range partitioning helps scans but creates hot spots on time keys; hash spreads load. I use consistent hashing or many fixed logical partitions so rebalancing moves partitions, not everything. Hot keys get caching, coalescing or key salting, and cross-partition transactions are avoided by co-locating data that changes together.

## Practice

<details class="q"><summary>You shard users across 4 databases with `user_id % 4`. Now you need 6. What happens and what should you have done?</summary>

`% 6` remaps about two-thirds of users, so you'd have to move most of the data and the cut-over is risky. Better: create many logical shards up front (say 1,024), map logical shards to physical databases in a lookup table, and move whole logical shards when adding capacity. Or use consistent hashing. Migration now: introduce the logical layer, then move logical shards one at a time with double-writes, backfill, verification and a per-shard cut-over.
</details>

<details class="q"><summary>A user updates their profile and immediately sees the old version. Explain and fix.</summary>

The write went to the leader and the read went to an asynchronous replica that hasn't caught up: a read-your-writes violation. Fixes: route a user's reads to the leader for a short window after they write (say 10 seconds, tracked in their session); or record the leader's log position (LSN) after the write and only read from replicas that have reached it; or update the client-side state optimistically. Don't route all reads to the leader; that defeats the replicas.
</details>

<details class="q"><summary>N = 3, W = 1, R = 1. What guarantees do you have?</summary>

Fast reads and writes and high availability, but no guarantee that a read sees the latest write (W + R = 2, not greater than 3), so it's eventually consistent. Concurrent writes may conflict and are typically resolved by last-write-wins timestamps, which can silently drop writes. Use it for data where staleness is fine (view counts, activity), and W = R = 2 (quorum) for data that must be read back correctly.
</details>

<details class="q"><summary>Why do virtual nodes matter in consistent hashing?</summary>

With one point per server, the arcs between servers are uneven by chance, so some servers own far more keys than others. And when a server fails, *all* its keys fall onto the single next server, which may then overload too. With 100+ virtual points per server, each server owns many small arcs, so load averages out, and a failed server's keys spread across many others. You can also give bigger machines more points.
</details>

<details class="q"><summary>A celebrity's posts make one shard run at 100% CPU while the others idle. What do you do?</summary>

First, absorb reads: cache the celebrity's hot data close to the app (in-process cache plus a distributed cache), and coalesce identical concurrent requests. If writes are hot (likes, comments counters), buffer them and flush aggregated increments, or split the counter into N sub-keys (`post:9#0…#9`) and sum on read. If one tenant or account is permanently huge, move it to dedicated capacity. Changing the partition key for everyone is rarely the answer.
</details>

## Traps

- Using `hash mod N` for anything that will grow.
- Range-partitioning by timestamp (all writes hit one shard).
- Assuming replicas are always up to date.
- Forgetting that leader failover can lose acknowledged writes with async replication.
- Sharding before exhausting vertical scaling, replicas, caching and table partitioning.
