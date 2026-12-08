# Design a distributed cache and a key-value store
<!-- day: 8 | short: Cache and KV store -->

Two infrastructure designs that test whether you can build a building block from the inside: partitioning, replication, eviction, consistency and failure handling. The **distributed cache** (like Redis Cluster or Memcached) favours speed and accepts loss; the **key-value store** (like DynamoDB or Cassandra, from the Dynamo paper) must be durable and highly available. The core track's [Caching and Redis](#08-caching-redis) module covers cache strategies from the user's side.

## Part 1: a distributed cache

## Requirements
- `get(key)`, `set(key, value, ttl)`, `delete(key)`.
- Sub-millisecond p99 within a data centre; **1M+ ops/s** total; values up to ~1 MB.
- Scales horizontally; survives node loss (some misses are acceptable, but not a full outage).
- Eviction when memory is full; TTL expiry.
- Not a durable store: the database is the source of truth.

## Estimates
- 1M ops/s ÷ ~100k ops/s per node → **10+ nodes** for throughput; memory: 2 TB of hot data ÷ 64 GB usable per node → **~32 nodes**. Memory decides, so ~32 primaries (+ replicas).

## High-level design

```flow
title: Distributed cache cluster
app: App servers\nwith cache client [client]
cfg: Config service\n(cluster map, etcd) [db]
n1: Cache node 1\n+ replica [cache]
n2: Cache node 2\n+ replica [cache]
n3: Cache node N\n+ replica [cache]
app -> cfg : watch cluster map
app -> n1 : hash(key)
app -> n2, n3
```

### Routing: who owns a key?
| Option | How | Trade-off |
|---|---|---|
| **Client-side routing** | The client library hashes the key and talks directly to the owning node, using a cluster map from a config service | Fastest (one hop); every client must be smart and get map updates |
| **Proxy** (Twemproxy, Envoy, mcrouter) | Clients talk to a proxy that routes | Simple clients; an extra hop and a tier to scale |
| **Cluster redirects** (Redis Cluster) | Any node answers or redirects (`MOVED`) to the owner; clients cache the slot map | Self-managing; clients need cluster support |

Partitioning uses **consistent hashing with virtual nodes** or a fixed set of **hash slots** (Redis Cluster uses 16,384 slots assigned to nodes) so adding nodes moves only a fraction of keys ([Scaling data](#sd-08-scaling-data)).

### Inside a node
- A hash table for O(1) lookups plus an eviction structure.
- **Eviction policies:** LRU (doubly linked list + hash map), LFU (frequency counters, good for skewed popularity), approximated LRU (Redis samples a few keys and evicts the oldest: cheaper than a full list), TTL-based expiry (lazy on access + periodic sampling).
- **Memory management:** slab allocation by size class (Memcached) avoids fragmentation.
- **Concurrency:** single-threaded event loop (Redis: no locks, very fast per core; scale with more shards) or multi-threaded with striped locks (Memcached).

### Replication and failure
- Each primary has one or more replicas (async replication). On primary failure, a replica is promoted (Redis Sentinel/Cluster gossip votes); a few recent writes may be lost, acceptable for a cache.
- Without replicas, a node loss means its keys miss until refilled; the database must absorb that miss rate (plan for it).

## Deep dives

### Hot keys
A single key at 200k reads/s overwhelms one node. Options: replicate hot keys to several nodes and read from any (key suffixes `k#1..k#n`); a small **local cache** in each app server with a short TTL (1–5 s); detect hot keys with sampling or a count-min sketch and promote them automatically.

### Thundering herd and cache stampede
When a popular key expires, thousands of requests miss at once and hit the database.
- **Request coalescing** (single flight): one request recomputes; others wait for its result.
- **Lock or lease on miss:** the first miss gets a short lease to refill; others get a stale value or wait briefly.
- **Probabilistic early refresh:** refresh slightly before expiry, with randomness, so expiries don't align.
- **TTL jitter:** add ±10% randomness to TTLs.

### Consistency with the database
- **Cache-aside** with invalidation on write: update the DB, then delete the cache key. Race: a reader can repopulate stale data between the DB write and the delete. Mitigate with short TTLs, delayed double delete, or versioned values.
- **CDC-driven invalidation:** a Debezium/stream consumer deletes keys on row changes, so all writers are covered.
- Say clearly that a cache is eventually consistent unless every read goes through a write-through path.

### Scaling out without a stampede
Adding nodes with consistent hashing moves ~1/N of keys, which become misses. Add nodes gradually, warm them (copy hot keys first), and do it outside peak hours.

## Part 2: a durable key-value store (Dynamo-style)

## Requirements
- `put(key, value)`, `get(key)`; values up to ~1 MB.
- **Always writable** (high availability), even during node failures or partitions; tunable consistency.
- Petabytes of data, millions of ops/s, horizontal scale, multi-data-centre.

## High-level design

```flow
title: Leaderless key-value store (N = 3)
c: Client [client]
co: Coordinator node\n(any node)
a: Replica A [db]
b: Replica B [db]
d: Replica C [db]
c -> co : put(k, v)
co -> a : next 3 on ring
co -> b, d
```

| Concern | Technique |
|---|---|
| Partitioning | Consistent hashing with virtual nodes |
| Replication | Each key on the next N distinct nodes clockwise (N = 3), across racks/zones |
| Consistency | Quorums: W + R > N for read-your-writes (W = R = 2) |
| Versioning and conflicts | Vector clocks or last-write-wins timestamps; siblings returned to the client to merge (Dynamo) or LWW (Cassandra) |
| Temporary failures | Sloppy quorum + **hinted handoff** |
| Permanent failures / drift | **Anti-entropy** with Merkle trees per key range |
| Read repair | A read that sees stale replicas writes back the newest version |
| Membership and failure detection | **Gossip** protocol; phi accrual failure detector |
| Storage engine | LSM tree: commit log + memtable + SSTables + compaction; Bloom filters per SSTable |

```seq
title: A quorum write and read (N = 3, W = 2, R = 2)
participants: Client, Coordinator, Replica A, Replica B, Replica C
Client -> Coordinator: put(k, v)
Coordinator -> Replica A: write v (version 7)
Coordinator -> Replica B: write v (version 7)
Coordinator -> Replica C: write v (version 7)
Replica A --> Coordinator: ack
Replica B --> Coordinator: ack
Coordinator --> Client: OK (W = 2 reached)
== later read ==
Client -> Coordinator: get(k)
Coordinator -> Replica B: read
Coordinator -> Replica C: read
note Coordinator: C returns version 6: send v7 to C (read repair)
Coordinator --> Client: v (version 7)
```

### Write path on a node
1. Append to the commit log (durability), 2. insert into the memtable, 3. acknowledge, 4. flush the memtable to an SSTable when full, 5. compact SSTables in the background.

### Read path on a node
Check the memtable, then SSTables newest first, skipping files whose Bloom filter says "not present"; merge versions; return the newest.

### Deletes
A delete writes a **tombstone** (a marker), because simply removing data would let a stale replica resurrect it during repair. Tombstones are purged after a grace period longer than the repair interval.

## Say it

> **30 seconds** — A distributed cache partitions keys across in-memory nodes with consistent hashing or hash slots, evicts with LRU or LFU and TTLs, replicates asynchronously, and protects the database from stampedes with request coalescing and TTL jitter. A durable key-value store adds Dynamo's techniques: replication to N nodes on the ring, quorum reads and writes, vector clocks or last-write-wins, hinted handoff, read repair, Merkle-tree anti-entropy, gossip membership and an LSM storage engine.

> **2 minutes** — For the cache, memory usually decides node count. Clients route keys with consistent hashing using a cluster map from a config service, or the cluster redirects them. Each node is a hash table with approximate LRU or LFU eviction and lazy plus sampled TTL expiry; Redis does this on a single-threaded event loop, so scale is by shards. Replicas take over on failure, losing a few writes, which is fine for a cache. The real problems are hot keys, handled with replication and local caches; stampedes, handled with single-flight, leases and jittered TTLs; and staleness, handled with invalidation on write or from CDC. For the durable store I'd follow Dynamo: consistent hashing with virtual nodes, N equals 3 across zones, tunable W and R with W plus R greater than N when we need read-your-writes, sloppy quorums with hinted handoff for availability, read repair and Merkle trees to converge, gossip for membership, tombstones for deletes, and an LSM engine with a commit log, memtables, SSTables, Bloom filters and compaction.

## Follow-up questions

<details class="q"><summary>Why does Redis run commands on a single thread, and how does it scale?</summary>

Most cache operations are memory-bound and tiny, so a single thread avoids lock contention and context switches and gives predictable latency; I/O threading handles network reads/writes in newer versions. It scales by sharding: many single-threaded primaries (Redis Cluster hash slots), each on its own core or machine. The cost: one slow command (`KEYS *`, large `SMEMBERS`) blocks everything on that shard.
</details>

<details class="q"><summary>A network partition splits your Dynamo-style store. What happens to writes on both sides?</summary>

With sloppy quorums, both sides keep accepting writes (to whichever N nodes are reachable), storing hints for unreachable replicas. After the partition heals, hinted handoff and anti-entropy propagate writes; concurrent writes to the same key become conflicting versions, detected with vector clocks and resolved by the client (merge) or by last-write-wins (which may drop one). That's the AP choice: available during partitions, eventually consistent afterwards.
</details>

<details class="q"><summary>How do you add 10 nodes to a 30-node cache cluster during business hours safely?</summary>

Add them one or a few at a time so only a small fraction of keys remap per step (~1/N each); pre-warm new nodes by copying the hottest keys they'll own; watch database load and cache hit ratio between steps; rely on request coalescing to limit stampedes. With hash slots, migrate slots gradually (keys move with the slot) rather than remapping.
</details>

## Traps

- Using `hash mod N` to route keys.
- Treating the cache as the source of truth.
- Ignoring stampedes and hot keys, which are the actual production failures.
- Deleting data in a leaderless store without tombstones.
