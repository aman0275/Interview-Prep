# Design a URL shortener (and Pastebin)
<!-- day: 8 | short: URL shortener -->

The classic warm-up. It looks simple, which is the trap: a senior answer covers short-code generation without collisions, a read path served almost entirely from cache, redirect semantics, analytics without slowing redirects, and abuse. **Patterns:** high reads, unique IDs, caching, hot keys.

## 1. Requirements

**Functional**
- Create a short URL for a long URL; optionally a custom alias and an expiry.
- Redirect a short URL to the long URL.
- Basic click analytics per link (count, referrer, country).

**Non-functional**
- Redirects are the hot path: **p99 < 50 ms**, highly available (a broken short link breaks other people's pages).
- Read-heavy: about 100:1 reads to writes.
- Short codes must be unique and **not guessable in sequence** (don't let people enumerate private links).
- Links live for years; durability matters.

**Out of scope:** user accounts beyond API keys, link editing, QR codes.

## 2. Estimates
- 100M new links/month → ~40 writes/s; reads ~4,000/s average, ~20,000/s peak (viral links).
- 5 years × 1.2B links/year = 6B links × ~500 B = **~3 TB**.
- Key space: base62, 7 characters = 62⁷ ≈ **3.5 trillion**, plenty.
- Cache: the hot 20% of daily reads fits in **~10–20 GB** of Redis.

## 3. API
```
POST /v1/links   {long_url, custom_alias?, expires_at?}   Idempotency-Key: ...
     -> 201 {short_url: "https://sho.rt/aZ3kQ9x", code: "aZ3kQ9x"}
GET  /{code}     -> 301/302 Location: <long_url>   (404 if missing, 410 if expired)
GET  /v1/links/{code}/stats -> {clicks, by_day[], top_referrers[]}
```

**301 or 302?** `301 Moved Permanently` lets browsers and CDNs cache the redirect, cutting load, but you lose analytics for repeat clicks and can't change the target. `302 Found` (or `307`) reaches you every time. Most shorteners use **302** for analytics; offer 301 for customers who prefer speed.

## 4. Data model
```
links: code (PK, 7 chars) | long_url | owner_id | created_at | expires_at | is_custom
clicks (analytics store): code | ts | referrer | country | device
```
Access pattern: almost all reads are "get by code" → a key-value lookup. A relational table works at 3 TB (one primary, or partition by code); DynamoDB or Cassandra also fit perfectly.

## 5. High-level design

```flow
title: URL shortener architecture
c: Browser / API client [client]
cdn: CDN (optional,\nfor 301s) [lb]
lb: Load balancer [lb]
w: Write API
r: Redirect service
idg: ID generator\n(counter ranges) [db]
cache: Redis cache [cache]
db: Links store\n(KV / Postgres) [db]
k: Click events\n(Kafka) [queue]
an: Analytics pipeline\n(stream aggregation) [worker]
ch: Analytics store\n(ClickHouse) [db]
c -> cdn
cdn -> lb
lb -> w : POST /links
lb -> r : GET /{code}
w -> idg : next ID range
w -> db : insert
r -> cache : get code
cache -> db : on miss
r --> k : click event
k --> an
an --> ch
```

- **Write API**: validates the URL (scheme, length, blocklist), gets a unique code, stores the mapping, returns the short URL.
- **Redirect service**: stateless, cache-first lookup, returns 302, emits a click event asynchronously (never blocks the redirect on analytics).
- **Links store**: the source of truth.
- **Analytics**: Kafka → stream aggregation → columnar store for stats.

## 6. Request flows

```seq
title: Redirect (the hot path)
participants: Browser, Redirect service, Redis, Links DB, Kafka
Browser -> Redirect service: GET /aZ3kQ9x
Redirect service -> Redis: GET link:aZ3kQ9x
note Redis: hit for ~95%+ of requests
Redis --> Redirect service: long_url
Redirect service --> Kafka: click event (async, fire-and-forget with buffer)
Redirect service --> Browser: 302 Location: long_url
== cache miss ==
Redirect service -> Links DB: SELECT by code
Links DB --> Redirect service: row (or not found)
Redirect service -> Redis: SET with TTL (also cache "not found" briefly)
```

## 7. Deep dives

### Deep dive 1: generating short codes
| Approach | How | Pros | Cons |
|---|---|---|---|
| **Hash + truncate** | `base62(md5(long_url))[:7]` | Same URL → same code (dedupe) | Collisions: must check and retry with a salt; dedupe may be unwanted (per-user stats) |
| **Random code** | 7 random base62 chars; insert with a uniqueness constraint, retry on conflict | Unguessable, no coordination | Collision probability rises as the space fills (still tiny at 6B of 3.5T) |
| **Counter + base62** | A global counter, encoded in base62 | No collisions, short codes | Sequential codes are guessable; the counter is a bottleneck |
| **Counter ranges + shuffle** | Each server leases a range of 1,000–100,000 IDs from a counter (DB sequence, ZooKeeper, Redis `INCRBY`); apply a reversible bijective scramble (e.g., a Feistel cipher over the ID space) before base62 | No collisions, no per-request coordination, not guessable | A little more complexity; unused IDs in a range are lost on crash (fine) |

**Recommendation:** counter ranges + a bijective scramble + base62. Writes need no collision checks, servers only coordinate once per range, and codes look random. Custom aliases go through the same table with a uniqueness check, in a separate namespace or with a reserved-word list.

### Deep dive 2: making redirects fast and available
- **Cache-aside in Redis** with a long TTL (links rarely change); cache negative results ("not found") for a short time to absorb scans for nonexistent codes.
- **Hot links** (a viral tweet): add a small in-process LRU cache in each redirect instance so one key doesn't hammer one Redis shard; optionally serve popular 301s from the CDN.
- **Availability**: redirect service in multiple zones; Redis with replicas; if Redis is down, fall back to the DB with a circuit breaker and request coalescing so a cold cache doesn't stampede the DB.
- **Multi-region reads**: replicate links read-only to every region (async is fine: a link is created once and then only read); route users to the nearest region with GeoDNS.

### Deep dive 3: analytics without slowing redirects
- The redirect publishes a click event to a local buffer and returns; a background thread batches events to Kafka. If Kafka is unavailable, drop or spill to disk rather than delay redirects (analytics can be best-effort; say so).
- A Flink job aggregates per code per minute (counts, unique visitors with HyperLogLog, top referrers) into ClickHouse; the stats API reads aggregates.
- For billing-grade accuracy, keep raw events in S3 and reconcile in batch.

### Deep dive 4: abuse and safety
- Check URLs against malware/phishing lists at creation and periodically; disable bad links (the redirect returns a warning page).
- Rate-limit creation per API key and IP; CAPTCHA for anonymous creation.
- Don't allow open redirects to `javascript:` or internal network addresses.

### Deep dive 5: expiry and cleanup
- Store `expires_at`; the redirect checks it (returns 410). A background job deletes expired rows in batches, or use the store's TTL feature (DynamoDB TTL, Cassandra TTL).
- Don't reuse codes for a long time after expiry (old links in documents would point somewhere new).

## 8. Bottlenecks and scaling
- **10× reads:** more redirect instances and Redis shards; CDN caching of 301s for opted-in links.
- **10× writes** (still small): partition the links table by code hash; more ID ranges.
- **Failure of the ID service:** servers hold a range buffer (fetch the next range when 20% remains), so a brief outage doesn't block writes.
- **Monitoring:** redirect p99, cache hit ratio, 404 rate (scans), Kafka producer errors, write error rate.

## Pastebin variant
Same pattern with bigger values: store paste text in object storage (S3) keyed by code, metadata in the database, serve through a CDN; enforce size limits; expiry via lifecycle rules. Reads are cache/CDN-heavy; writes go direct to S3 via presigned URLs for large pastes.

## Say it

> **30 seconds** — It's a read-heavy key-value problem. Writes take a long URL, generate a unique 7-character base62 code from leased counter ranges scrambled so codes aren't guessable, and store the mapping. Redirects are served from Redis with a 302, with click events sent asynchronously to Kafka for analytics, so the hot path is one cache lookup.

> **2 minutes** — At 100 million new links a month, writes are only about 40 a second but reads are 4,000 to 20,000, and storage is about 3 TB over five years, so the design is about fast, available reads. For codes, hashing needs collision handling and counters are guessable, so each write server leases a block of IDs from a central counter, scrambles each ID with a reversible permutation, and base62-encodes it: no collisions, no per-request coordination. The redirect service is stateless: it checks an in-process LRU for hot links, then Redis, then the database, caches negative lookups, and returns a 302 so analytics see every click. It never waits on analytics: click events are buffered and sent to Kafka, aggregated by a stream job into ClickHouse. Links replicate read-only to every region, expiry is handled by TTL plus a cleanup job, and creation is rate-limited and checked against malware lists.

## Follow-up questions

<details class="q"><summary>Two users shorten the same long URL. Should they get the same code?</summary>

Usually no: each user wants their own analytics, expiry and ability to delete. Generate a new code per creation (with the idempotency key preventing duplicates from retries of the *same* request). If storage or dedupe matters for anonymous links, you can look up an existing code by URL hash for anonymous creations only.
</details>

<details class="q"><summary>Redis fails and the database receives 20,000 lookups a second. What happens and how do you protect it?</summary>

The database may fall over, taking writes down too. Protections: in-process LRU caches absorb hot links; request coalescing (single-flight) so concurrent misses for the same code make one DB call; a circuit breaker and concurrency limit to the DB with fallback errors for the overflow; read replicas sized for some cache-miss load; Redis replicas with automatic failover so the outage is short; warm the replacement cache gradually.
</details>

<details class="q"><summary>How would you support 100 billion links?</summary>

62⁷ ≈ 3.5T still suffices; consider 8 characters for headroom. Storage ~50 TB: a partitioned key-value store (DynamoDB/Cassandra) keyed by code. The counter-range service partitions its ranges (e.g., the top bits identify the allocator) so it isn't a single point. Cold links move to cheaper storage tiers; the cache holds only the hot set.
</details>

## Traps

- Spending the interview on the hash function and ignoring the read path.
- Blocking redirects on analytics writes.
- Sequential, guessable codes.
- 301 by default without realising you lose analytics.
