# Design a distributed cache and a key-value store
<!-- day: 11 | short: Cache and KV store -->

Yesterday's URL shortener *used* a cache. Today you **build one**, and then its durable big sibling, a key-value store. These are infrastructure questions: few features, lots of internals. They test whether you can design a building block from the inside: partitioning, replication, eviction, consistency and failure handling.

The two are deliberately paired because they make opposite choices. A **distributed cache** (like Redis Cluster or Memcached) favours raw speed and accepts losing data. A **key-value store** (like DynamoDB or Cassandra, both descended from Amazon's Dynamo paper) must never lose data and must stay writable during failures. The core track's [Caching and Redis](#08-caching-redis) covers caching from the user's side.

**Patterns:** hot keys · high reads/writes · surviving failures · keeping data in sync.

## Part 1. A distributed cache

### Phase 1. Understand
- **Features:** `get(key)`, `set(key, value, ttl)`, `delete(key)`; eviction when memory is full; TTL expiry.
- **Qualities:** sub-millisecond p99 inside a data centre; **1M+ operations a second** in total; values up to ~1 MB; scales by adding nodes; survives losing a node (some misses are fine, a full outage isn't).
- **Not** a durable store: the database remains the source of truth.
- **Numbers:** 1M ops/s ÷ ~100k ops/s per node → **10+ nodes** for throughput. But 2 TB of hot data ÷ 64 GB usable per node → **~32 nodes**. Say it: "**Memory decides the size**, not throughput: about 32 primaries plus replicas."

### Phase 3. Design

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

### Phase 4. Deepen

#### Deep dive 1: who owns a key?

> **Bad** — **`hash(key) mod N`.** Simple, but adding or removing one node remaps nearly every key, so the whole cache empties at once and the database is flattened (the Day 7 story).

> **Good** — **Consistent hashing with virtual nodes.** Adding a node moves only about 1/N of keys, and virtual nodes keep load even.

> **Great** — **A fixed set of hash slots** (Redis Cluster uses 16,384) assigned to nodes, with a cluster map clients cache. Rebalancing moves whole slots gradually, keys travel with their slot, and clients learn the new owner from a redirect.

And how does a request find the owner?

| Option | How | Trade-off |
|---|---|---|
| **Client-side routing** | The client library hashes the key and talks directly to the owner, using a cluster map from a config service | Fastest (one hop); every client must be smart and receive map updates |
| **Proxy** (Twemproxy, Envoy, mcrouter) | Clients talk to a proxy that routes | Simple clients; an extra hop and a tier to scale |
| **Cluster redirects** (Redis Cluster) | Any node answers or replies `MOVED` to the owner; clients cache the slot map | Self-managing; clients need cluster support |

> **In the wild** — Twitter built Twemproxy and Facebook built mcrouter precisely because thousands of app servers each holding connections to hundreds of cache nodes became unmanageable; a proxy pools the connections and hides the routing.

#### Deep dive 2: inside one node
- A **hash table** for O(1) lookups plus an eviction structure.
- **Eviction policies:** LRU (a doubly linked list + hash map); LFU (frequency counters, good when a few keys are always popular); **approximate LRU** (Redis samples a few keys and evicts the oldest, far cheaper than maintaining a full list); TTL expiry (lazily on access, plus periodic sampling).
- **Memory:** slab allocation by size class (Memcached) avoids fragmentation.
- **Concurrency:** a single-threaded event loop (Redis: no locks, very fast per core; scale by adding shards) or multi-threaded with striped locks (Memcached).

> **Analogy** — LRU is a desk with limited space: when it's full, the paper you haven't touched for longest goes back in the drawer. LFU keeps the papers you use most often, even if you haven't touched one today.

#### Deep dive 3: hot keys
One key at 200k reads a second overwhelms its node, however many nodes you have.
- Replicate the hot key to several nodes and read from any (`k#1..k#n`).
- A small **local cache** in each app server with a short TTL (1–5 s).
- Detect hot keys by sampling or with a count-min sketch, and promote them automatically.

#### Deep dive 4: the stampede when a popular key expires

> **Bad** — **Let every miss go to the database.** A popular key expires and 5,000 requests miss in the same second, all running the same expensive query.

> **Good** — **TTL jitter** (±10% randomness so expiries don't align) and **request coalescing** (single-flight: one request recomputes, the others wait for its result).

> **Great** — **Leases or early refresh.** The first miss gets a short lease to refill; others receive the slightly stale value or wait briefly. Or refresh *before* expiry with a small random probability, so a hot key is rebuilt in the background and never actually expires under load.

> **In the wild** — Facebook's paper on scaling Memcached describes "leases" for exactly this: the cache hands one client a token to refill a missing key and tells the others to wait briefly, which both stops stampedes and prevents a slow writer from putting stale data back.

#### Deep dive 5: staying consistent with the database
- **Cache-aside with invalidation on write:** update the database, then delete the cache key. There's a race: a reader can refill the cache with old data between the write and the delete. Mitigate with short TTLs, a delayed second delete, or versioned values.
- **CDC-driven invalidation:** a stream consumer deletes keys whenever rows change, so every writer is covered, including ones that forgot.
- Say it clearly: a cache is eventually consistent unless every read goes through a write-through path.

#### Deep dive 6: replication, failure and scaling out
- Each primary has one or more replicas (async). If a primary dies, a replica is promoted (Redis Sentinel or Cluster vote); a few recent writes may be lost, which is acceptable for a cache.
- Without replicas, a lost node means its keys miss until refilled, and the database must absorb that miss rate. Plan for it.
- **Adding nodes** turns ~1/N of keys into misses: add nodes gradually, pre-warm them with the hottest keys they'll own, and do it off-peak.

## Part 2. A durable key-value store (Dynamo-style)

### The story
In the mid-2000s, Amazon found that during failures its relational databases chose to **refuse** writes, and a shopping cart that refuses "add to cart" loses money. Their answer was Dynamo: a store that is **always writable**, even during node failures and network partitions, and fixes inconsistencies afterwards. The 2007 Dynamo paper inspired Cassandra (first built at Facebook), Riak and DynamoDB's design.

### Phase 1. Understand
- **Features:** `put(key, value)`, `get(key)`; values up to ~1 MB.
- **Qualities:** always writable; tunable consistency; petabytes of data, millions of operations a second; horizontal scale; multiple data centres.

### Phase 3. Design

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

Every concern maps to a technique you met on Days 7 and 8:

| Concern | Technique |
|---|---|
| Partitioning | Consistent hashing with virtual nodes |
| Replication | Each key on the next N distinct nodes clockwise (N = 3), across racks/zones |
| Consistency | Quorums: W + R > N for read-your-writes (W = R = 2) |
| Versioning and conflicts | Vector clocks or last-write-wins timestamps; conflicting versions returned to the client to merge (Dynamo) or LWW (Cassandra) |
| Temporary failures | Sloppy quorum + **hinted handoff** |
| Permanent failures / drift | **Anti-entropy** with Merkle trees per key range |
| Read repair | A read that sees a stale replica writes back the newest version |
| Membership and failure detection | **Gossip**; phi accrual failure detector |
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

### Phase 4. Deepen

#### On one node: the write path
1. Append to the commit log (durability). 2. Insert into the memtable. 3. Acknowledge. 4. Flush the memtable to an SSTable when full. 5. Compact SSTables in the background.

#### On one node: the read path
Check the memtable, then SSTables newest first, skipping any file whose Bloom filter says "not here"; merge versions; return the newest.

#### Deletes need tombstones
A delete writes a **tombstone** (a "this was deleted" marker). If you simply removed the data, a replica that missed the delete would later "repair" the others by copying the old value back: the deleted item comes back from the dead. Tombstones are purged after a grace period longer than the repair interval.

> **Analogy** — Crossing a name off a shared guest list, rather than tearing out the page. If you tear it out, someone with an old copy will helpfully add the name back. A visible cross-out tells every copy "deliberately removed".

#### During a network partition
With sloppy quorums, both sides of a partition keep accepting writes to whichever nodes they can reach, leaving hints for the unreachable replicas. When the partition heals, hinted handoff and anti-entropy spread the writes; concurrent writes to the same key become conflicting versions, merged by the client or resolved by last-write-wins. That's the **AP** choice, stated plainly: available during partitions, eventually consistent afterwards.

> **Remember this** — Cache: slots or a ring for ownership, approximate LRU/LFU, replicas for quick failover, and the real problems are hot keys, stampedes and staleness. KV store: Dynamo's toolkit (ring, N = 3, quorums, hinted handoff, read repair, Merkle trees, gossip, tombstones, LSM).

## Say it

> **30 seconds** — A distributed cache partitions keys across in-memory nodes with consistent hashing or hash slots, evicts with LRU or LFU and TTLs, replicates asynchronously, and protects the database from stampedes with request coalescing and TTL jitter. A durable key-value store adds Dynamo's techniques: replication to N nodes on the ring, quorum reads and writes, vector clocks or last-write-wins, hinted handoff, read repair, Merkle-tree anti-entropy, gossip membership and an LSM storage engine.

> **2 minutes** — For the cache, memory usually decides node count. Clients route keys with consistent hashing using a cluster map from a config service, or the cluster redirects them. Each node is a hash table with approximate LRU or LFU eviction and lazy plus sampled TTL expiry; Redis does this on a single-threaded event loop, so scale is by shards. Replicas take over on failure, losing a few writes, which is fine for a cache. The real problems are hot keys, handled with replication and local caches; stampedes, handled with single-flight, leases and jittered TTLs; and staleness, handled with invalidation on write or from CDC. For the durable store I'd follow Dynamo: consistent hashing with virtual nodes, N equals 3 across zones, tunable W and R with W plus R greater than N when we need read-your-writes, sloppy quorums with hinted handoff for availability, read repair and Merkle trees to converge, gossip for membership, tombstones for deletes, and an LSM engine with a commit log, memtables, SSTables, Bloom filters and compaction.

## Practice

<details class="q"><summary>Why does Redis run commands on a single thread, and how does it scale?</summary>

Most cache operations are memory-bound and tiny, so a single thread avoids lock contention and context switches and gives predictable latency; I/O threads handle network reads and writes in newer versions. It scales by sharding: many single-threaded primaries (Redis Cluster hash slots), each on its own core or machine. The cost: one slow command (`KEYS *`, a huge `SMEMBERS`) blocks everything on that shard.
</details>

<details class="q"><summary>A network partition splits your Dynamo-style store. What happens to writes on both sides?</summary>

With sloppy quorums, both sides keep accepting writes (to whichever N nodes are reachable), storing hints for unreachable replicas. After the partition heals, hinted handoff and anti-entropy propagate writes; concurrent writes to the same key become conflicting versions, detected with vector clocks and resolved by the client (merge) or by last-write-wins (which may drop one). That's the AP choice: available during partitions, eventually consistent afterwards.
</details>

<details class="q"><summary>How do you add 10 nodes to a 30-node cache cluster during business hours safely?</summary>

Add them one or a few at a time so only a small fraction of keys remap per step (~1/N each); pre-warm new nodes by copying the hottest keys they'll own; watch database load and cache hit ratio between steps; rely on request coalescing to limit stampedes. With hash slots, migrate slots gradually (keys move with the slot) rather than remapping.
</details>

<details class="q"><summary>A deleted item keeps reappearing in your key-value store a few days after deletion. What's happening?</summary>

A replica that was down (or partitioned) during the delete still has the old value. If tombstones were purged before that replica was repaired, anti-entropy or read repair sees the old value on one replica and nothing on the others, and treats the old value as newest, resurrecting it. Fix: keep tombstones for longer than the maximum time a replica can be out of sync (the repair interval, Cassandra's `gc_grace_seconds`), and make sure repairs actually run within that window.
</details>

<details class="q"><summary>Write-through or cache-aside for a product catalogue cache?</summary>

Cache-aside is the default: reads check the cache, misses load from the database, and writes update the database then delete the key. It's simple, and the cache only holds what's actually read. Write-through (write the cache and database together on every update) keeps the cache fresh for keys that are read immediately after writing, but it caches things nobody reads and adds latency to writes. For a catalogue that's read far more than it's written, cache-aside with CDC-driven invalidation and a modest TTL is the usual answer.
</details>

## Traps

- Using `hash mod N` to route keys.
- Treating the cache as the source of truth.
- Ignoring stampedes and hot keys, which are the actual production failures.
- Deleting data in a leaderless store without tombstones.
