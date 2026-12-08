# Caching and Redis

## Understand

A cache keeps a copy of expensive-to-get data somewhere faster. Memory is roughly 100× faster than SSD, and a Redis lookup (~0.5 ms in the same AZ) is far cheaper than a database query with joins. Caching cuts latency, cuts load on the database, and absorbs spikes. The price: **staleness** and a new set of failure modes.

> **Rule of thumb** — "There are only two hard things in computer science: cache invalidation and naming things." Interviewers test the first one.

## Where caches live

```
Browser cache ─► CDN (CloudFront) ─► API gateway cache ─► App in-process cache (Caffeine)
      ─► Distributed cache (Redis / Memcached) ─► Database buffer pool ─► OS page cache ─► Disk
```
- **In-process (L1):** fastest (nanoseconds), no network, but each instance has its own copy, which goes inconsistent and is lost on restart.
- **Distributed (L2):** shared across instances, survives deploys, ~sub-millisecond network hop.
- **Two-tier:** L1 for very hot, small, rarely changing data with short TTLs, L2 for the rest, with invalidation broadcast to L1s.

> **From your work** — You ran exactly this: Caffeine as L1 and Redis as L2 with `@Cacheable`, plus Redis pub/sub to broadcast reload events so every pod refreshed its in-memory maps. And Atlas' Conversion Graph cache (15-second TTL, invalidated on approval) cut requests from about 1–2 s to under 1 ms.

## Caching strategies

| Strategy | How it works | Pros | Cons | Use for |
|---|---|---|---|---|
| **Cache-aside (lazy loading)** | App reads cache; on miss, reads DB and fills cache; writes go to DB and **delete** the key | Simple; only caches what's used; cache failure isn't fatal | First request misses; stale window | The default for most reads |
| **Read-through** | Cache library loads from DB on miss | Cleaner app code | Needs a provider that supports it | Same as cache-aside |
| **Write-through** | Write to cache and DB synchronously | Cache always fresh | Slower writes; caches data never read | Read-heavy data that must be fresh |
| **Write-behind (write-back)** | Write to cache; flush to DB asynchronously | Very fast writes; batches | Data loss if cache dies before flush | Counters, metrics, likes |
| **Write-around** | Write to DB only; cache fills on read | Avoids caching write-once data | First read misses | Logs, rarely re-read data |
| **Refresh-ahead** | Refresh hot keys before they expire | No miss latency for hot keys | Wasted refreshes | Predictable hot data |

### Why delete, not update, on write
If two writers update the DB and the cache in different orders, the cache can end up holding the older value permanently. Deleting the key means the next read loads the current value. Remaining race: a reader loads an old value, the writer deletes, then the reader writes its stale value into the cache. Mitigations: short TTLs as a safety net, a **delayed double delete**, versioned values, or **CDC-driven invalidation** (Debezium on the DB's change log deletes keys, so invalidation follows the committed order).

## The classic cache failure modes

| Problem | What happens | Fixes |
|---|---|---|
| **Stampede (dogpile)** | A hot key expires; thousands of requests miss at once and hit the DB | Request coalescing / single-flight (one loader, others wait); a lock per key; **stale-while-revalidate**; probabilistic early refresh |
| **Penetration** | Requests for keys that don't exist always miss (often an attack) | Cache negative results briefly; a Bloom filter of valid IDs; input validation |
| **Avalanche** | Many keys expire at the same moment, or the cache cluster dies | TTL jitter (`ttl + random(0..10%)`); multi-AZ replicas; circuit breaker and rate limiting in front of the DB; warm-up |
| **Hot key** | One key gets a huge share of traffic and overloads one Redis shard | L1 in-process cache for it; replicate it under several keys (`key#1..N`) and read one at random; read from replicas |
| **Big key** | A 50 MB hash or list blocks Redis' single thread | Split it; avoid `KEYS`, `HGETALL` on huge hashes; use `SCAN`, `UNLINK` |

## Eviction policies
When memory is full, Redis' `maxmemory-policy` decides:
- `allkeys-lru`: evict least recently used keys. A good default for a pure cache.
- `allkeys-lfu`: evict least frequently used. Better when popularity is skewed and stable.
- `volatile-lru`, `volatile-ttl`: evict only keys with a TTL. Use when Redis also holds data that must not be evicted.
- `noeviction`: writes fail. Use when Redis is a store, not a cache.

## Redis internals

### Understand
Redis is an in-memory data-structure server: strings, hashes, lists, sets, sorted sets, streams, bitmaps, HyperLogLog, geospatial indexes, plus Lua scripting and pub/sub.

### How it works
- **Single-threaded command execution** on an event loop: every command is atomic, there are no locks, and throughput is around 100,000+ operations per second per core. Since Redis 6, network I/O can use extra threads, but commands still run one at a time. So **one slow command blocks everyone** (`KEYS *`, big `SORT`, large `DEL`).
- **Persistence:** **RDB** snapshots (fork + copy-on-write; compact, may lose minutes) and **AOF** (append-only log of writes; `appendfsync everysec` loses at most about a second). Many caches run with neither.
- **Replication:** asynchronous primary → replicas. A failover can lose the last writes acknowledged by the old primary.
- **High availability:** **Sentinel** monitors and fails over a primary/replica set. **Redis Cluster** shards keys over **16,384 hash slots** (`CRC16(key) % 16384`) across primaries, each with replicas. Clients follow `MOVED`/`ASK` redirects. Multi-key operations need all keys in one slot, which you force with **hash tags**: `{user:42}:cart` and `{user:42}:profile`.
- **Atomic patterns:** `INCR` for counters, `SET key val NX PX ttl` for locks, `MULTI/EXEC` transactions (no rollback), and **Lua scripts** for read-modify-write atomically (rate limiters).

### Redis vs Memcached vs Valkey

| | Redis / Valkey | Memcached |
|---|---|---|
| Data types | Rich | Strings only |
| Persistence and replication | Yes | No |
| Threads | Single-threaded execution (I/O threads) | Multi-threaded |
| Use | Caching plus counters, leaderboards, rate limits, locks, queues, sessions | Simple, huge, multi-threaded key/value caching |

**Valkey** is the Linux Foundation fork created in 2024 after Redis changed its licence; AWS ElastiCache and MemoryDB now offer Valkey (cheaper than Redis OSS on ElastiCache). Redis 8 later added an AGPL licence option. For interviews: same protocol and data model.

### ElastiCache and MemoryDB
- **ElastiCache** (Redis OSS / Valkey / Memcached): managed caching, cluster mode, Multi-AZ failover, serverless option.
- **MemoryDB:** Redis-compatible but **durable** (multi-AZ transaction log), usable as a primary database.

## In production

A product catalogue API serves 20,000 reads/s and 50 writes/s. Cache-aside in Redis with a 10-minute TTL plus jitter; writes go to Postgres, then delete the key; a Debezium consumer also deletes keys from the CDC stream to catch any writes from other paths. The top 1,000 products also sit in a 30-second Caffeine cache per pod. Cache hit rate is 97%, the DB sees about 600 reads/s, p99 drops from 120 ms to 8 ms. A single-flight loader prevents stampedes on flash-sale items.

## Say it

> **30 seconds** — I cache to cut latency and protect the database. My default is cache-aside in Redis: read the cache, on a miss load from the database and populate it with a TTL; on writes, update the database and delete the key rather than updating it, to avoid races. The things I design for are invalidation, stampedes on hot keys, TTL jitter to avoid mass expiry, and making sure the system still works, slower, if Redis is down.

> **2 minutes** — First I ask what can be stale and for how long, because that sets the TTL and the invalidation strategy. For most reads, cache-aside with TTL plus delete-on-write is enough; if correctness needs tighter freshness, I drive invalidation from the database change stream with CDC so it follows commit order. For very hot keys I add a small in-process cache in front of Redis, with short TTLs and pub/sub invalidation. To prevent stampedes I use single-flight loading or stale-while-revalidate, and TTL jitter to avoid avalanches. Redis itself runs as a cluster with replicas across AZs, eviction set to allkeys-lru for pure caches, and I watch hit rate, evictions, memory and latency. And I make the cache optional: if Redis is down, a circuit breaker sends traffic to the DB with rate limiting so the DB survives.

## Scenarios

<details class="q"><summary>Redis goes down. What happens to your system?</summary>

If the cache is truly a cache, the system should degrade, not die. Every request now misses and hits the database, potentially 10–50× its normal load, so the real risk is the DB falling over. Defences: a circuit breaker on Redis calls with short timeouts (don't wait 2 s per request on a dead cache); rate limiting or load shedding of DB-bound traffic; an L1 in-process cache that keeps hot data alive; Redis replicas with automatic failover (Multi-AZ) so the outage is seconds; and warming the cache gradually on recovery. If Redis held things that aren't cache (sessions, rate-limit counters, locks), decide per use: sessions might force re-login, rate limits might fail open, locks must fail safe.

</details>

<details class="q"><summary>Design a cache for user profiles where users must always see their own edits immediately.</summary>

Cache-aside with delete-on-write. On the user's own write: update the DB, delete the key, and for their next reads (say for 5 seconds) bypass the cache or read from the primary. Other users can tolerate a short staleness window (TTL 5 minutes with jitter). Alternatively write-through for profile updates so the cache holds the new value straight away, accepting slightly slower writes. Add CDC-based invalidation if other services also update profiles.

</details>

<details class="q"><summary>Your cache hit rate dropped from 95% to 60% after a deploy. What do you check?</summary>

A changed cache key format (new version prefix, a new field in the key, different serialisation), so every lookup misses. TTLs shortened by config. Cache size reduced or eviction policy changed (check evictions per second). New traffic patterns (a new endpoint not using the cache). A cache cluster that was resized or failed over and is cold. Check Redis `INFO stats` for keyspace hits and misses and evictions, and compare keys written vs read.

</details>

## Traps
- Caching without thinking about invalidation and staleness.
- Updating the cache on write (race) instead of deleting.
- No TTLs: stale data lives forever and memory fills.
- Treating Redis as durable storage without persistence and replication planned for it.
- Running `KEYS *` in production.
- Distributed locks with Redis for correctness-critical work without fencing tokens.
