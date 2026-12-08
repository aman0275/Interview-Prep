# Scaling data: replication, partitioning and consistent hashing
<!-- day: 4 | short: Scaling data -->

Once data outgrows one machine, you **replicate** it (copies for availability and read scale) and **partition** it (split it so each machine holds a part). Almost every large design rests on these two ideas. The core track covers the Postgres-specific side ([Database scaling](#11-database-scaling)); this module covers the distributed-systems view interviewers probe: replication modes, quorums, consistent hashing, rebalancing and hot keys.

## Replication

### Understand
Replication keeps copies of the same data on several nodes so that you can survive node failures, serve more reads, and put data closer to users. The hard part is keeping copies consistent while writes happen.

### Three replication models
| Model | How writes work | Pros | Cons | Examples |
|---|---|---|---|---|
| **Single-leader** | All writes go to one leader; followers copy its log | Simple, no write conflicts, strong consistency from the leader | Leader is a write bottleneck; failover needed | Postgres, MySQL, MongoDB replica sets, Kafka partitions |
| **Multi-leader** | Several leaders (often one per region) accept writes and replicate to each other | Local writes in every region; survives region loss | **Write conflicts** must be resolved | Multi-region MySQL setups, CouchDB, collaborative apps |
| **Leaderless** | Clients write to several replicas directly; reads query several | No failover; high availability for writes | Needs quorums, read repair, anti-entropy; eventual consistency | Cassandra, DynamoDB (internally), Riak |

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

### Synchronous vs asynchronous replication
- **Synchronous**: the leader waits for followers before acknowledging. No data loss on failover, but higher write latency and writes stall if a follower is slow.
- **Asynchronous**: acknowledge immediately; followers catch up. Fast, but a leader crash can lose the last writes, and followers serve **stale reads**.
- **Semi-synchronous**: wait for one follower (or a quorum), not all. The usual compromise (Kafka's `acks=all` with `min.insync.replicas=2` is this idea).

### Problems caused by replication lag (and fixes)
| Problem | Example | Fix |
|---|---|---|
| **Read-your-writes** | You post a comment, refresh, and it's gone (read hit a lagging replica) | Read your own recent writes from the leader; or track the write's log position and wait for a replica that has it |
| **Monotonic reads** | A comment appears, then disappears on the next refresh (different replicas) | Pin a user's reads to one replica (hash user → replica) |
| **Consistent prefix** | You see an answer before its question | Keep causally related writes in one partition; or causal consistency |

### Failover and split brain
- Detect leader failure (missed heartbeats), elect a new leader (most up-to-date follower), redirect writes.
- Risks: losing unreplicated writes (async), and **split brain**, where two nodes both think they're leader. Prevent it with consensus-based election (Raft, ZooKeeper/etcd) and **fencing tokens** so the old leader's writes are rejected ([Distributed toolkit](#sd-09-distributed-toolkit)).

## Quorums (leaderless systems)

With **N** replicas, a write must be acknowledged by **W** of them and a read must query **R** of them.

- If **W + R > N**, every read set overlaps every write set, so a read sees at least one copy of the latest write (assuming no concurrent writes and clocks for ordering).
- Typical: N = 3, W = 2, R = 2. Tolerates one node down for both reads and writes.
- Tuning: W = N, R = 1 for fast reads; W = 1, R = N for fast writes; W = 1, R = 1 for speed with eventual consistency.

**How leaderless stores repair themselves:**
- **Read repair:** a read that finds a stale replica writes the newer value back.
- **Hinted handoff:** if a replica is down, another node stores the write with a "hint" and passes it on when the replica returns.
- **Anti-entropy with Merkle trees:** replicas compare hash trees of their data ranges and sync only the branches that differ.
- **Sloppy quorums:** during failures, accept writes on nodes outside the usual replica set (higher availability, weaker guarantees).

## Partitioning (sharding)

### Understand
Partitioning splits data so each node owns a subset. It scales writes and storage linearly, but makes cross-partition queries, transactions and rebalancing hard. **The partition key is the most important decision in the design.**

### Strategies
| Strategy | How | Pros | Cons |
|---|---|---|---|
| **Range** | Keys in sorted ranges (A–F, G–M…) or time ranges | Efficient range scans | Hot spots (all new writes hit the latest time range) |
| **Hash** | `hash(key) mod N` or a hash ring | Even distribution | Range queries hit every shard |
| **Directory / lookup** | A lookup table maps key → shard | Flexible, move tenants individually | The directory is a dependency to scale and cache |
| **Geographic / tenant** | By region or customer | Data residency, isolation | Uneven sizes |

### Choosing a partition key
- **High cardinality** (many distinct values) and **even access** (no single value dominates).
- **Matches the main query**, so most requests hit one partition: `user_id` for user data, `conversation_id` for messages, `tenant_id` for B2B.
- Avoid monotonically increasing keys (timestamps, auto-increment IDs) with range partitioning: every write hits the last partition.

### Secondary indexes on partitioned data
- **Local (document-partitioned) index:** each partition indexes its own data. Writes are cheap; a query by the secondary attribute must scatter to all partitions and gather.
- **Global (term-partitioned) index:** the index itself is partitioned by the indexed value. Reads hit one index partition; writes update a remote index (usually asynchronously).

## Consistent hashing

### The problem
With `hash(key) mod N`, changing N (adding or removing a node) remaps almost every key: a cache cluster loses nearly all its hits; a data store must move nearly all data.

### How it works

<figure class="dg"><svg viewBox="0 0 640 350" style="width:640px;max-width:100%;min-width:min(640px,560px)" role="img" aria-label="Consistent hashing ring" xmlns="http://www.w3.org/2000/svg"><defs><marker id="ring1" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="ahb" d="M0,0 L10,5 L0,10 z"/></marker></defs><circle cx="210" cy="175" r="118" fill="none" style="stroke:var(--line);stroke-width:6"/><text class="lt" x="210" y="169" text-anchor="middle">hash space 0 … 2³²</text><text class="lt" x="210" y="187" text-anchor="middle">(clockwise)</text><path class="e as" d="M238.7,40.0 A138,138 0 0,1 274.8,53.2" marker-end="url(#ring1)"/><circle cx="234.5" cy="59.6" r="5" style="fill:var(--card);stroke:var(--ink);stroke-width:1.5"/><text class="nt" x="232.0" y="22.5" text-anchor="middle">k1</text><path class="e as" d="M307.6,272.6 A138,138 0 0,1 261.7,303.0" marker-end="url(#ring1)"/><circle cx="293.4" cy="258.4" r="5" style="fill:var(--card);stroke:var(--ink);stroke-width:1.5"/><text class="nt" x="329.2" y="282.7" text-anchor="middle">k2</text><path class="e as" d="M75.0,146.3 A138,138 0 0,1 117.7,72.4" marker-end="url(#ring1)"/><circle cx="94.6" cy="150.5" r="5" style="fill:var(--card);stroke:var(--ink);stroke-width:1.5"/><text class="nt" x="53.5" y="157.0" text-anchor="middle">k3</text><circle cx="269.0" cy="72.8" r="13" style="fill:var(--route)"/><text x="269.0" y="77.3" text-anchor="middle" style="font:800 13px Overpass,sans-serif;fill:#fff">A</text><circle cx="169.6" cy="285.9" r="13" style="fill:var(--route)"/><text x="169.6" y="290.4" text-anchor="middle" style="font:800 13px Overpass,sans-serif;fill:#fff">A</text><circle cx="326.2" cy="195.5" r="13" style="fill:var(--brown)"/><text x="326.2" y="200.0" text-anchor="middle" style="font:800 13px Overpass,sans-serif;fill:#fff">B</text><circle cx="93.8" cy="195.5" r="13" style="fill:var(--brown)"/><text x="93.8" y="200.0" text-anchor="middle" style="font:800 13px Overpass,sans-serif;fill:#fff">B</text><circle cx="250.4" cy="285.9" r="13" style="fill:var(--vio)"/><text x="250.4" y="290.4" text-anchor="middle" style="font:800 13px Overpass,sans-serif;fill:#fff">C</text><circle cx="134.2" cy="84.6" r="13" style="fill:var(--vio)"/><text x="134.2" y="89.1" text-anchor="middle" style="font:800 13px Overpass,sans-serif;fill:#fff">C</text><text class="nt" x="390" y="62">Servers A, B, C each sit at two points</text><text class="nt" x="390" y="81">(virtual nodes) on the ring.</text><text class="nt" x="390" y="109">A key belongs to the next server</text><text class="nt" x="390" y="128">point clockwise from its hash:</text><text class="lt" x="390" y="147">k1 → A,   k2 → C,   k3 → C</text><text class="nt" x="390" y="175">Add server D between k3 and C:</text><text class="lt" x="390" y="194">only keys like k3 move to D.</text><text class="lt" x="390" y="213">Everything else stays put (about 1/N moves).</text><text class="nt" x="390" y="241">More virtual nodes per server</text><text class="lt" x="390" y="260">= smoother load, and a failed server's keys</text><text class="lt" x="390" y="279">spread over many servers, not one.</text></svg><figcaption>Consistent hashing with virtual nodes</figcaption></figure>

1. Hash both **nodes** and **keys** onto the same circular space (say 0 to 2³²).
2. A key belongs to the **first node clockwise** from its hash.
3. Adding a node takes over only the keys between it and its predecessor: about **1/N** of keys move, not all of them.
4. **Virtual nodes:** each physical node appears at many points (100–256) on the ring. This evens out load, and when a node leaves, its keys spread across many nodes rather than all landing on one neighbour. Bigger machines get more virtual nodes.
5. **Replication on the ring:** store each key on the next R distinct physical nodes clockwise (Dynamo, Cassandra).

Used by: Cassandra, DynamoDB (internally), Riak, memcached client libraries, CDN and load-balancer request routing, Discord's and many chat systems' session routing. Alternatives: **rendezvous (highest random weight) hashing** (score each node per key, pick the highest; simple and even) and **jump consistent hash** (fast, but only supports adding nodes at the end).

## Rebalancing

| Approach | How | Used by |
|---|---|---|
| **Fixed number of partitions** | Create many more partitions than nodes (e.g., 1,000 for 10 nodes); move whole partitions between nodes | Elasticsearch, Kafka (partition reassignment), Riak, Couchbase |
| **Dynamic splitting** | Split a partition when it grows too large; merge small ones | HBase, MongoDB, DynamoDB, Spanner |
| **Proportional to nodes** | Each node owns a fixed number of ranges (vnodes) | Cassandra |

> **Rule of thumb** — Never rebalance by changing `mod N`. Pre-split into many logical partitions (or use a ring), and move partitions, not keys. Throttle moves so rebalancing doesn't hurt live traffic.

## Hot keys and hot partitions

Even a good partition key fails when one value is extremely popular: a celebrity's posts, a flash-sale product, a viral URL.

| Technique | How | Trade-off |
|---|---|---|
| **Key salting / splitting** | Write to `key#0…key#9`; read all 10 and merge | Reads cost 10×; only for the few hot keys |
| **Caching hot reads** | Local in-process cache + distributed cache with short TTL | Staleness |
| **Request coalescing** | Collapse concurrent identical requests into one backend call | |
| **Dedicated capacity** | Move a hot tenant to its own shard or cell | Operational effort |
| **Write buffering** | Aggregate increments in memory or a stream, flush periodically | Counts lag slightly |

## Sharding costs to mention

- **Cross-shard queries** become scatter-gather; design so the common queries stay on one shard.
- **Cross-shard transactions** need sagas or 2PC; avoid by co-locating data that changes together (same tenant on one shard).
- **Global uniqueness** (unique emails) needs a separate lookup table or a global index.
- **Resharding** is a migration project: double-writing, backfill, verification, cut-over.
- **Operational load:** more nodes, backups, monitoring, schema changes everywhere.

> **From your work** — The Kafka ingestion keyed batches per key so related records stayed ordered within a partition, and the 82M-row `scope3_carbon_summary` table was partitioned in Postgres with per-partition indexes built `CONCURRENTLY`. Both are partitioning stories: one for ordering and throughput, one for query performance and maintenance.

## Say it

> **30 seconds** — Replication copies data for availability and read scale; partitioning splits data so writes and storage scale out. Single-leader replication is simplest; leaderless systems use quorums where W plus R greater than N gives overlapping reads and writes. I pick a partition key with high cardinality that matches the main query, and I use consistent hashing with virtual nodes so adding a node moves only about one Nth of the data.

> **2 minutes** — For replication, single-leader gives strong consistency from the leader and no conflicts, but the leader caps writes and needs safe failover with fencing to avoid split brain. Multi-leader helps multi-region writes but needs conflict resolution. Leaderless, like Cassandra, writes to W of N replicas and reads from R, repairing with read repair, hinted handoff and Merkle-tree anti-entropy. Async replication means lag, so I handle read-your-writes by reading recent writes from the leader and monotonic reads by pinning users to a replica. For partitioning, the key decides everything: high cardinality, even load, and most queries served by one partition. Range partitioning helps scans but creates hot spots on time keys; hash spreads load. I use consistent hashing or many fixed logical partitions so rebalancing moves partitions, not everything. Hot keys get caching, coalescing or key salting, and cross-partition transactions are avoided by co-locating data that changes together.

## Scenarios

<details class="q"><summary>You shard users across 4 databases with `user_id % 4`. Now you need 6. What happens and what should you have done?</summary>

`% 6` remaps about two-thirds of users, so you'd have to move most of the data and the cutover is risky. Better: create many logical shards up front (say 1,024), map logical shards to physical databases in a lookup table, and move whole logical shards when adding capacity. Or use consistent hashing. Migration now: introduce the logical layer, then move logical shards one at a time with double-writes, backfill, verification and a per-shard cut-over.
</details>

<details class="q"><summary>A user updates their profile and immediately sees the old version. Explain and fix.</summary>

The write went to the leader and the read went to an asynchronous replica that hasn't caught up: a read-your-writes violation. Fixes: route a user's reads to the leader for a short window after they write (e.g., 10 seconds, tracked in their session); or record the leader's log position (LSN) after the write and only read from replicas that have reached it; or update the client-side state optimistically. Don't route all reads to the leader; that defeats the replicas.
</details>

<details class="q"><summary>N = 3, W = 1, R = 1. What guarantees do you have?</summary>

Fast reads and writes and high availability, but no guarantee a read sees the latest write (W + R = 2, not greater than 3), so it's eventually consistent. Concurrent writes may conflict and are typically resolved by last-write-wins timestamps, which can silently drop writes. Use it for data where staleness is fine (view counts, activity), and W = R = 2 (quorum) for data that must be read back correctly.
</details>

## Traps

- Using `hash mod N` for anything that will grow.
- Partitioning by a timestamp with range partitioning (all writes hit one shard).
- Assuming replicas are always up to date.
- Forgetting that leader failover can lose acknowledged writes with async replication.
- Sharding before exhausting vertical scaling, replicas, caching and table partitioning.
