# Redis internals: why one thread is so fast, and how it stays up
<!-- day: 19 | short: Redis internals -->

Almost every design you draw has a box labelled "Redis". The follow-up a senior interviewer asks is "**how does it actually work?**": why is a single-threaded server so fast, what happens to your data when it restarts, what does it throw away when memory is full, and how does a Redis Cluster decide which node owns a key. This module walks through Redis from the inside, one question at a time.

> **Story** — A team puts a session store in Redis. It works fine for a year. Then one morning p99 latency for **every** request jumps to 2 seconds for a few seconds at a time. Nothing is wrong with the network or CPU. The cause: an engineer ran `KEYS session:*` from a debugging script. Redis runs commands on one thread, so while it scanned 40 million keys, every other client waited. Once you know Redis is single-threaded, the bug is obvious. Without that, it's a mystery.

## The idea in plain words

Redis is a **data-structure server that lives in memory**. You don't just store bytes; you ask the server to do things to lists, hashes, sets and sorted sets (`LPUSH`, `HINCRBY`, `ZADD`) and each command runs **atomically**. Memory makes it fast. One thread makes it simple and atomic. Snapshots and logs make it survive restarts. Replication and clustering make it big and available.

> **Analogy** — Redis is a single, extremely fast cashier. Because there's one cashier, there's never a fight over the till (no locks), and each customer is served completely before the next (atomic commands). It's fast because each customer is quick. One customer with a trolley of 40 million items (`KEYS *`) holds up the whole queue.

## Why one thread is fast

| Reason | What it means |
|---|---|
| Everything is in RAM | A memory read is ~100 ns; an SSD read is ~100 µs, 1,000 times slower |
| No locks | One thread runs commands, so there's no lock contention or context switching between commands |
| Event loop with I/O multiplexing | One thread watches thousands of sockets with `epoll` (Linux) / `kqueue` (macOS) and serves whichever is ready |
| Simple, tuned data structures | Small collections use compact encodings that fit in CPU cache |
| The bottleneck is usually the network | A single instance handles roughly 100K+ simple operations a second; past that, the NIC and syscalls cost more than the commands |

```flow
title: One Redis event loop iteration
c: Thousands of client sockets [client]
e: epoll: which sockets are ready?
r: Read and parse the command
x: Execute it (one at a time) [worker]
w: Write the reply
t: Time events: expire keys, persistence checks
c -> e
e -> r
r -> x
x -> w
w -> t
t -> e
```

Since **Redis 6**, optional **I/O threads** read from and write to sockets in parallel, but commands still **execute on one thread**. So the atomicity guarantee hasn't changed.

> **Trap** — "Single-threaded" doesn't mean Redis uses one core for everything. Background threads handle things like closing files and freeing big values (`UNLINK`), and a forked **child process** writes snapshots. The rule to remember: **command execution is single-threaded**.

### What blocks the one thread

| Slow thing | Why | Do instead |
|---|---|---|
| `KEYS pattern` | O(n) over every key | `SCAN` with a cursor, in small batches |
| `HGETALL`, `SMEMBERS`, `LRANGE 0 -1` on huge collections | O(n) of the collection | `HSCAN` / `SSCAN`, or paginate |
| `DEL` of a 1 GB key | Freeing memory takes time | `UNLINK` (frees in the background) |
| Long Lua scripts | The script is atomic, so nothing else runs | Keep scripts short |
| Big keys (a 50 MB value) | Slow to read, send and replicate | Split into smaller keys |

## Data types and how they're stored

Each type switches between a **compact encoding** when small and a **fast encoding** when big. You never choose; Redis converts automatically at a size threshold.

| Type | Small encoding | Large encoding | Typical use |
|---|---|---|---|
| String | `int` (numbers) or `embstr` | raw dynamic string (SDS) | Cache values, counters (`INCR`), locks (`SET NX PX`) |
| List | listpack | **quicklist** (a linked list of listpacks) | Queues, recent activity |
| Hash | listpack | hash table | Objects: `user:42 → {name, email}` |
| Set | intset (all integers) or listpack | hash table | Unique visitors, tags |
| Sorted set | listpack | **skip list + hash table** | Leaderboards, rate-limit windows, delayed jobs |
| Stream | radix tree of listpacks | — | Event log with consumer groups |
| Bitmap, HyperLogLog | string | — | Daily active flags; approximate unique counts in 12 KB |
| Geo | sorted set of geohashes | — | "Drivers within 2 km" |

### The sorted set, because it's always asked

A sorted set keeps **two** structures for the same data:
- a **hash table** from member to score, for O(1) `ZSCORE`;
- a **skip list** ordered by score, for O(log n) `ZADD`, `ZRANK` and range queries.

> **Analogy** — A skip list is a sorted linked list with express lanes. The bottom lane stops at every station; each higher lane skips more stations. To find something, ride the fastest lane until you'd overshoot, then drop down a lane. On average that's O(log n), like a balanced tree, but much simpler to code and to update concurrently.

Why a skip list and not a balanced tree? Simpler code, easy range scans (just walk the bottom level), and similar performance. That's the reasoning Redis's author has given.

### The hash table grows without a pause

When a hash table fills up, Redis doesn't rehash everything at once (that would block the one thread). It keeps **two tables** and moves a few buckets on every operation (**incremental rehashing**), plus a little in the background. Lookups check both tables during the move.

## Expiry: how keys with a TTL disappear

Redis deletes expired keys in two ways:
1. **Lazily**: when a client touches a key, Redis checks whether it has expired and deletes it.
2. **Actively**: a few times a second, Redis samples a small batch of keys that have TTLs and deletes the expired ones. If many of the sample were expired, it repeats straight away.

So an expired key may sit in memory briefly, but no client ever reads it.

## Eviction: what goes when memory is full

`maxmemory` caps memory; `maxmemory-policy` decides what to remove.

| Policy | Evicts | Use when |
|---|---|---|
| `noeviction` | Nothing; writes fail | Redis is a **store** (queues, locks), not a cache |
| `allkeys-lru` | Least recently used key | General cache: the default choice |
| `allkeys-lfu` | Least frequently used key | Cache with a stable "popular" set; survives one-off scans |
| `volatile-lru` / `volatile-lfu` / `volatile-ttl` | Only keys that have a TTL | Mixed: cache keys have TTLs, permanent keys don't |
| `allkeys-random` | Any key at random | Access is truly uniform |

**Approximate LRU.** Real LRU needs a linked list across all keys, which costs memory and time. Redis instead **samples** a few keys (5 by default, `maxmemory-samples`) and evicts the oldest of those, with a small pool of good candidates kept between rounds. It's close to true LRU at a fraction of the cost.

**LFU** stores a tiny logarithmic counter per key (it grows slower the larger it gets) that also **decays** over time, so yesterday's popular key can eventually be evicted.

## Persistence: surviving a restart

| | RDB (snapshot) | AOF (append-only file) |
|---|---|---|
| What | Point-in-time copy of all data | Log of every write command |
| How | `fork()` a child process; the child writes the file while the parent keeps serving | Each write is appended; `fsync` per `appendfsync` setting |
| Data lost on crash | Everything since the last snapshot (minutes) | `always`: none (slow); `everysec`: up to ~1 s (the usual choice); `no`: OS decides |
| Restart speed | Fast (load a compact file) | Slower (replay the log) |
| File size | Small | Grows; compacted by an **AOF rewrite** |

**How the fork works.** The operating system uses **copy-on-write**: the child shares the parent's memory pages, and a page is copied only when the parent changes it. So the snapshot is cheap at first, but on a write-heavy instance memory use can briefly approach **double**. That's why you leave headroom (often 30–50%) on a Redis server that snapshots.

Production default: **both**. Modern Redis writes the AOF with an RDB snapshot at its start (hybrid), so restarts are fast and you lose at most about a second.

> **Rule of thumb** — If Redis is only a cache, you might turn persistence off entirely and rebuild from the database. If it holds anything you can't rebuild (queues, sessions you care about, rate-limit state), use AOF `everysec` plus RDB.

## Replication: copies on other machines

- A primary streams its write commands to **replicas**, **asynchronously**.
- A new replica gets a full RDB snapshot, then the live command stream.
- If a replica disconnects briefly, it asks to **continue from its offset**; the primary keeps a **replication backlog** buffer for this, so a short blip doesn't need a full copy.
- Reads can go to replicas (they may be slightly stale).

> **Trap** — Because replication is asynchronous, a write the primary acknowledged can be **lost** if the primary dies before the replica receives it. `WAIT n timeout` lets a client wait until n replicas have the write, which narrows the window but still doesn't make Redis strongly consistent. Say this when someone proposes Redis as the only copy of money or orders.

## High availability: Sentinel and Cluster

### Sentinel (one primary, automatic failover)

Sentinel processes watch the primary. If enough of them (a **quorum**) agree it's down, they promote a replica and tell clients the new address. Use it when your data fits on one machine and you need failover.

### Cluster (many primaries, sharded)

| Concept | How it works |
|---|---|
| **16,384 hash slots** | `slot = CRC16(key) mod 16384`; each primary owns a range of slots |
| Routing | A client caches the slot map. If it asks the wrong node, it gets `MOVED` (the slot lives elsewhere) or `ASK` (it's mid-migration) and retries |
| Resharding | Move slots between nodes one key at a time, online |
| Failover | Each primary has replicas; nodes **gossip** and promote a replica when a primary fails |
| Multi-key commands | Only work if all keys are in the **same slot** |
| **Hash tags** | `{user:42}:cart` and `{user:42}:profile` hash only the part inside `{}`, so they share a slot |

> **Trap** — Hash tags fix multi-key operations but can create **hot slots**: if you tag everything with `{tenant}`, one big tenant lands on one node. Tag at the level you actually need atomic access, such as a user, not a whole tenant.

Why 16,384 slots and not consistent hashing? Fixed slots make ownership an explicit, small table (about 2 KB as a bitmap) that nodes can gossip cheaply, and moving a slot is a clear, bounded unit of work.

## Atomic operations beyond one command

| Tool | What it gives | Catch |
|---|---|---|
| `MULTI` / `EXEC` | Queue commands and run them together, with nothing in between | **No rollback**: if one command fails, the others still run |
| `WATCH` + `MULTI` | Optimistic locking: `EXEC` fails if a watched key changed | Retry loop on conflict |
| Lua script / Redis Function | Any logic, run atomically on the server | Blocks everything while it runs: keep it short |
| `SET key value NX PX 30000` | A lock with an expiry in one command | Single-node lock; for safety-critical locks add a **fencing token** checked by the resource |

## Pub/Sub vs Streams

| | Pub/Sub | Streams |
|---|---|---|
| Delivery | Fire and forget to whoever is connected now | Stored log; consumers read from an id |
| Offline subscriber | Misses messages | Catches up later |
| Consumer groups, acks | No | Yes (`XREADGROUP`, `XACK`, pending list) |
| Use | Cache invalidation broadcasts, live notifications | Lightweight job queues, event logs |

> **From your work** — You ran exactly this: Caffeine as L1 and Redis as L2 with `@Cacheable`, plus Redis pub/sub to broadcast reload events so every pod refreshed its in-memory maps. And Atlas' Conversion Graph cache (15-second TTL, invalidated on approval) cut requests from about 1–2 s to under 1 ms.

> **From your work** — Your AI translation service resolved each string in order: Redis, then the database, then the LLM. Only strings found in neither cache went to the model, in parallel batches of 20 with a timeout, and new results were written back to every tier. That's the cache-aside pattern used to cut LLM calls.

> **In the wild** — Twitter's home timelines were famously served from Redis: each user's timeline was a Redis list of tweet ids, built on write ("fan-out on write"), so reading a timeline was one fast list read. They ran it on a large fleet of Redis instances with replicas, and rebuilt a timeline from storage if its cache was lost. It's the classic example of "Redis as a precomputed view", not the source of truth.

> **In the wild** — In 2024 Redis changed from its open-source BSD licence, and the Linux Foundation forked the last open version as **Valkey**, which cloud providers such as AWS ElastiCache now offer. Redis later added an AGPL option. In an interview it's fine to say "Redis or Valkey"; the internals in this module apply to both.

## Bad, good, great: "Redis is slow sometimes"

> **Bad** — "Add more Redis nodes." If one command blocks the single thread, more nodes don't help that shard.

> **Good** — Check `SLOWLOG GET` and `LATENCY DOCTOR` for slow commands, find big keys with `redis-cli --bigkeys` or `MEMORY USAGE`, and replace `KEYS` and huge `HGETALL`s with `SCAN`-style paging.

> **Great** — All of that, plus check the **fork**: latency spikes every few minutes that line up with RDB snapshots or AOF rewrites mean the fork is slow (large memory, transparent huge pages enabled) or memory is short during copy-on-write. Fix with memory headroom, disabling transparent huge pages, snapshotting from a replica instead of the primary, and spreading hot keys. Then add a p99 latency alert per shard so one hot slot is visible.

> **Remember this** —
> - Commands run on **one thread**: atomic, lock-free, and blocked by any O(n) command. Never `KEYS` in production.
> - Small collections use compact encodings; sorted sets are a **skip list + hash table**.
> - Expiry is lazy plus active sampling; eviction (LRU/LFU) is **approximate**, by sampling.
> - RDB = fork + copy-on-write snapshot; AOF `everysec` = lose at most ~1 s. Use both if the data matters.
> - Replication is **asynchronous**: acknowledged writes can be lost on failover.
> - Cluster = 16,384 slots, `CRC16(key) mod 16384`, `MOVED`/`ASK` redirects, hash tags for multi-key ops.

> **30 seconds** — "Redis keeps everything in memory and executes commands on a single thread with an event loop, so each command is atomic and there's no locking, which is why it's so fast. The trade-off is that any slow command, like KEYS or a huge HGETALL, blocks everyone. For durability it has RDB snapshots, made by forking with copy-on-write, and an append-only log, usually fsynced every second. Replication is asynchronous, so a failover can lose recent writes. Redis Cluster shards keys across 16,384 hash slots and redirects clients with MOVED when they hit the wrong node."

> **2 minutes** — Add: data-type encodings (listpack for small collections; skip list + hash table for sorted sets, and why a skip list), incremental rehashing so growth never pauses, approximate LRU by sampling and LFU with a decaying counter, the memory headroom needed for copy-on-write during snapshots, Sentinel versus Cluster, hash tags and their hot-slot risk, and `MULTI` having no rollback.

## Practice

<details class="q"><summary>Redis is single-threaded. How can it serve 100,000 requests a second?</summary>

Each command takes microseconds because data is in memory and the structures are simple, there are no locks or context switches, and one thread serves thousands of connections with `epoll`, handling whichever sockets are ready. At that point the network and syscalls are the limit, which Redis 6+ helps with optional I/O threads. To go further you shard with Redis Cluster, since one thread means one core per instance for commands.
</details>

<details class="q"><summary>Your Redis memory usage doubles for a minute every hour. What's happening?</summary>

A snapshot or AOF rewrite: Redis forks, and with copy-on-write every page the parent changes during the dump gets copied. On a write-heavy instance that can approach double memory. Leave headroom (`maxmemory` well below RAM), disable transparent huge pages (they make each copy 2 MB instead of 4 KB), and consider snapshotting on a replica.
</details>

<details class="q"><summary>Why can't you run `MGET user:1 user:2` on Redis Cluster, and how do you fix it?</summary>

The two keys probably hash to different slots on different nodes, and multi-key commands must stay within one slot. Issue separate GETs instead (cluster-aware clients group and pipeline them per node). Don't "fix" it with a shared hash tag like `{users}:1`, because that puts every user on one node. Use hash tags only for keys that genuinely belong together, such as `{user:1}:cart` and `{user:1}:profile`.
</details>

<details class="q"><summary>Why does Redis use a skip list for sorted sets instead of a balanced tree?</summary>

Similar O(log n) performance with much simpler code, cheap in-order range scans by walking the bottom level, and easy tuning of memory versus speed by changing the level probability. A hash table alongside it gives O(1) score lookups by member.
</details>

<details class="q"><summary>Is a lock with `SET lock:x token NX PX 30000` safe?</summary>

It's fine for efficiency (avoiding duplicate work), but not for correctness on its own. If the holder pauses (a GC pause) past 30 seconds, the lock expires, another client takes it, and both act. Asynchronous replication can also lose the lock on failover. For correctness, pass a monotonically increasing **fencing token** to the protected resource and have it reject older tokens, or use a consensus-backed lock (etcd, ZooKeeper).
</details>

<details class="q"><summary>A `MULTI` block has three commands; the second fails because of a wrong type. What happens?</summary>

The first and third still run. Redis transactions guarantee that nothing else runs in between, not all-or-nothing. Errors found when queuing (a syntax error) abort the whole transaction, but runtime errors don't roll anything back. If you need conditional logic, use a Lua script or `WATCH` with a retry.
</details>

## Traps

- `KEYS *`, `FLUSHALL` or huge `HGETALL` in production.
- Treating Redis replication as durable or strongly consistent.
- No memory headroom for snapshot forks.
- Using `noeviction` for a cache, or `allkeys-lru` for a queue.
- Hash-tagging everything into one slot.
- Assuming `MULTI` rolls back.
- A Redis lock with no fencing token guarding money or inventory.

## Learn more

- **Arpit Bhayani's Redis Internals** course and videos: he reimplements Redis features in Go (the event loop, persistence, transactions), and the code lives on in his open-source **DiceDB** project. It's the best way to *see* the single-threaded event loop. See [arpitbhayani.me/redis-internals](https://arpitbhayani.me/redis-internals/).
- The official Redis docs on persistence, eviction, replication and the cluster specification.
- Related modules: [Caching and Redis](#08-caching-redis), [Design a distributed cache](#sd-16-distributed-cache-kv), [Leaderboards](#sd-27-leaderboard-metrics-adclick).
