# Design a URL shortener (and Pastebin)
<!-- day: 11 | short: URL shortener -->

Welcome to the designs. From today, each module is one full interview question, worked through with the four-phase routine from Day 2: **understand, shape, design, deepen**. Every deep dive is a ladder (bad → good → great), and every module ends with what to actually say.

The URL shortener is the classic warm-up. It looks simple, which is the trap: a senior answer covers generating short codes without collisions, a read path served almost entirely from cache, redirect semantics, analytics that never slow redirects, and abuse.

**Patterns:** high reads · unique IDs · caching · hot keys.

## The product in one minute

You paste `https://example.com/blog/2026/12/how-we-scaled-our-database-to-a-billion-rows?utm_source=newsletter` and get back `sho.rt/aZ3kQ9x`. Anyone who opens the short link is redirected to the long one. Marketing teams print short links on posters and in tweets, so one link can be clicked a million times in an hour. If redirects are slow or down, **someone else's** campaign breaks.

> **In the wild** — Bitly, TinyURL and the shorteners built into Twitter (t.co) and LinkedIn all follow this shape. t.co also checks links against malware lists on every click, which is why "abuse" is a real deep dive, not a footnote.

## Phase 1. Understand

### Features
- **In:** create a short URL for a long URL, with an optional custom alias and expiry; redirect a short URL to the long one; basic click analytics per link (count, referrer, country).
- **Out (say it):** user accounts beyond API keys, link editing, QR codes.

### Qualities that drive the design
- **Redirects are the hot path:** p99 under 50 ms, highly available.
- **Read-heavy:** about 100 reads for every write.
- **Short codes must be unique** and **not guessable in sequence** (people must not be able to enumerate private links).
- **Durable:** links live for years.

### Numbers
- 100M new links a month → **~40 writes a second**; reads **~4,000 a second** on average, ~20,000 at peak (viral links).
- 5 years × 1.2B links a year = 6B links × ~500 B = **~3 TB**.
- Key space: base62 with 7 characters = 62⁷ ≈ **3.5 trillion**: plenty.
- Cache: the hot 20% of daily reads fits in **~10–20 GB** of Redis.

**Conclusion to say:** "Writes are tiny and storage is modest. This is about fast, highly available reads and a good code generator."

## Phase 2. Shape: entities and API

```text
links (source of truth): code (PK, 7 chars) | long_url | owner_id | created_at | expires_at | is_custom
clicks (analytics store): code | ts | referrer | country | device
```

Almost every read is "get by code", a pure key-value lookup. A relational table works at 3 TB (one primary, or partitioned by code); DynamoDB or Cassandra fit perfectly too.

```http
POST /v1/links   {long_url, custom_alias?, expires_at?}   Idempotency-Key: ...
     -> 201 {short_url: "https://sho.rt/aZ3kQ9x", code: "aZ3kQ9x"}
GET  /{code}     -> 302 Location: <long_url>   (404 if missing, 410 if expired)
GET  /v1/links/{code}/stats -> {clicks, by_day[], top_referrers[]}
```

### 301 or 302?
- `301 Moved Permanently` lets browsers and CDNs cache the redirect, which cuts load, but repeat clicks never reach you (no analytics) and you can never change the target.
- `302 Found` (or `307`) reaches you every time.
- Most shorteners use **302** so analytics see every click, and offer 301 to customers who want maximum speed.

## Phase 3. Design: grow it

**Version 1, one sentence:** "A service with two endpoints and one table keyed by code: `POST` generates a code and inserts a row; `GET` looks up the code and returns a 302."

**What breaks first?** Reads: 20,000 lookups a second at peak, each needing to be fast. **Fix:** a Redis cache in front (cache-aside). Links almost never change, so staleness isn't an issue.

**What breaks next?** Writing a click record on every redirect would double the work on the hot path and couple redirects to the analytics store. **Fix:** emit click events asynchronously to Kafka; a stream job aggregates them into a columnar store.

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

- **Write API:** validates the URL (scheme, length, blocklist), gets a unique code, stores the mapping, returns the short URL.
- **Redirect service:** stateless, cache-first, returns 302, emits a click event asynchronously and never waits on analytics.
- **Links store:** the source of truth.
- **Analytics:** Kafka → stream aggregation → columnar store for the stats API.

### The hot path, step by step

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

## Phase 4. Deepen

### Deep dive 1: generating short codes

> **Bad** — **Hash the long URL and truncate:** `base62(md5(long_url))[:7]`. The same URL always gets the same code (free dedupe), but different URLs can collide on 7 characters, so every write needs a check-and-retry with a salt. And dedupe is often unwanted: two customers shortening the same URL each want their own stats.

> **Good** — **Random 7-character codes**, inserted with a uniqueness constraint and retried on conflict. Unguessable and no coordination. Collisions get more likely as the space fills, though at 6B of 3.5T they're still rare. Or **a global counter in base62**: never collides and codes are short, but sequential codes are guessable and the counter is a bottleneck.

> **Great** — **Counter ranges plus a scramble.** Each write server leases a block of 1,000–100,000 IDs from a central counter (a database sequence, ZooKeeper, or Redis `INCRBY`), so it coordinates once per block, not per request. Each ID goes through a reversible scramble (for example a small Feistel cipher over the ID space) and then base62. No collisions, no per-request coordination, and codes look random. If a server crashes, the rest of its block is simply skipped, which is harmless.

| Approach | How | Pros | Cons |
|---|---|---|---|
| **Hash + truncate** | `base62(md5(long_url))[:7]` | Same URL → same code (dedupe) | Collisions: check and retry with a salt; dedupe may be unwanted |
| **Random code** | 7 random base62 chars; unique constraint, retry on conflict | Unguessable, no coordination | Collision probability rises as the space fills |
| **Counter + base62** | A global counter, encoded in base62 | No collisions, short codes | Guessable; the counter is a bottleneck |
| **Counter ranges + shuffle** | Lease ranges, scramble with a bijection, then base62 | No collisions, no per-request coordination, not guessable | A little more complexity; unused IDs lost on crash (fine) |

Custom aliases go into the same table with a uniqueness check, plus a list of reserved words (`api`, `admin`, `login`).

### Deep dive 2: making redirects fast and available

> **Bad** — **Read the database on every redirect.** At 20k lookups a second, latency rises and the database becomes the single point of failure for every link on the internet that uses you.

> **Good** — **Cache-aside in Redis** with a long TTL (links rarely change), and cache "not found" for a short time so scans for nonexistent codes don't reach the database.

> **Great** — Add the layers that handle the hard cases:
> - **Hot links** (a viral tweet): a small in-process LRU cache in each redirect instance, so one key doesn't hammer one Redis shard; optionally serve opted-in 301s from the CDN.
> - **Redis failure:** fall back to the database behind a circuit breaker, with **request coalescing** so a cold cache doesn't stampede it; Redis replicas with automatic failover keep the outage short.
> - **Multi-region:** replicate links read-only to every region (async is fine: a link is created once and then only read) and route users to the nearest region with GeoDNS.

### Deep dive 3: analytics without slowing redirects
- The redirect drops a click event into a local in-memory buffer and returns; a background thread sends batches to Kafka. If Kafka is unavailable, drop or spill to disk rather than delay redirects. **Say it explicitly:** analytics are best-effort; redirects are sacred.
- A Flink job aggregates per code per minute (counts, unique visitors with HyperLogLog, top referrers) into ClickHouse; the stats API reads those aggregates.
- For billing-grade accuracy, keep raw events in S3 and reconcile in batch.

### Deep dive 4: abuse and safety
- Check URLs against malware and phishing lists at creation and periodically afterwards; disabled links show a warning page instead of redirecting.
- Rate-limit creation per API key and IP; CAPTCHA for anonymous creation.
- Refuse `javascript:` URLs and internal network addresses (no open redirects into your own infrastructure).

### Deep dive 5: expiry and cleanup
- Store `expires_at`; the redirect checks it and returns 410. A background job deletes expired rows in batches, or use the store's TTL feature (DynamoDB TTL, Cassandra TTL).
- Don't reuse codes for a long time after expiry: old links in documents would suddenly point somewhere new.

## Wrap-up: bottlenecks and growth
- **10× reads:** more redirect instances and Redis shards; CDN caching of 301s for opted-in links.
- **10× writes** (still small): partition the links table by code hash; more ID ranges.
- **ID service outage:** servers keep a buffer (fetch the next range when 20% of the current one remains), so a brief outage doesn't block writes.
- **Monitor:** redirect p99, cache hit ratio, 404 rate (scans), Kafka producer errors, write error rate.

### Pastebin variant
Same shape with bigger values: paste text goes to object storage (S3) keyed by code, metadata in the database, served through a CDN; enforce size limits; expiry via lifecycle rules. Large pastes upload directly to S3 via presigned URLs.

## What a strong answer covers, by level

| Level | Expected |
|---|---|
| Mid | Working API, a table keyed by code, a cache, base62 codes |
| Senior | All of that, plus the code-generation ladder with collision and guessability trade-offs, 301 vs 302, async analytics, hot keys, cache failure, expiry |
| Staff | Plus multi-region replication, abuse and safety as a system, cost of the analytics pipeline, and migration to 8-character codes |

> **Remember this** — Small writes, huge reads. Codes from leased ranges, scrambled. 302 for analytics. Cache first, coalesce misses, in-process LRU for viral links. Analytics never block a redirect.

## Say it

> **30 seconds** — It's a read-heavy key-value problem. Writes take a long URL, generate a unique 7-character base62 code from leased counter ranges scrambled so codes aren't guessable, and store the mapping. Redirects are served from Redis with a 302, with click events sent asynchronously to Kafka for analytics, so the hot path is one cache lookup.

> **2 minutes** — At 100 million new links a month, writes are only about 40 a second but reads are 4,000 to 20,000, and storage is about 3 TB over five years, so the design is about fast, available reads. For codes, hashing needs collision handling and counters are guessable, so each write server leases a block of IDs from a central counter, scrambles each ID with a reversible permutation, and base62-encodes it: no collisions, no per-request coordination. The redirect service is stateless: it checks an in-process LRU for hot links, then Redis, then the database, caches negative lookups, and returns a 302 so analytics see every click. It never waits on analytics: click events are buffered and sent to Kafka, aggregated by a stream job into ClickHouse. Links replicate read-only to every region, expiry is handled by TTL plus a cleanup job, and creation is rate-limited and checked against malware lists.

## Practice

<details class="q"><summary>Two users shorten the same long URL. Should they get the same code?</summary>

Usually no: each user wants their own analytics, expiry and ability to delete. Generate a new code per creation (with the idempotency key preventing duplicates from retries of the *same* request). If storage or dedupe matters for anonymous links, you can look up an existing code by URL hash for anonymous creations only.
</details>

<details class="q"><summary>Redis fails and the database receives 20,000 lookups a second. What happens and how do you protect it?</summary>

The database may fall over, taking writes down too. Protections: in-process LRU caches absorb hot links; request coalescing (single-flight) so concurrent misses for the same code make one DB call; a circuit breaker and concurrency limit to the DB, with fallback errors for the overflow; read replicas sized for some cache-miss load; Redis replicas with automatic failover so the outage is short; warm the replacement cache gradually.
</details>

<details class="q"><summary>How would you support 100 billion links?</summary>

62⁷ ≈ 3.5T still suffices; consider 8 characters for headroom. Storage ~50 TB: a partitioned key-value store (DynamoDB/Cassandra) keyed by code. The counter-range service partitions its ranges (for example the top bits identify the allocator) so it isn't a single point. Cold links move to cheaper storage tiers; the cache holds only the hot set.
</details>

<details class="q"><summary>Why scramble the counter instead of just using random codes?</summary>

Random codes need a uniqueness check on every insert and occasional retries, and the retry rate grows as the space fills. A counter guarantees uniqueness by construction, so writes never collide. Scrambling with a bijection (a one-to-one mapping) keeps that guarantee while making codes look random, so nobody can guess the next link. You get the best of both: no collision checks, no guessability.
</details>

<details class="q"><summary>The interviewer asks for analytics accurate enough to bill customers per click. What changes?</summary>

Best-effort buffering is no longer enough. Click events must be durable before the redirect counts them (write to a local durable log or Kafka with acks, accepting a little latency, or write asynchronously with a durable local spool), deduplicate by a click ID, and count exactly-once in the stream job with idempotent sinks. Keep raw events in S3 and run a batch reconciliation that is the source of truth for invoices, with the streaming numbers used for live dashboards.
</details>

## Traps

- Spending the interview on the hash function and ignoring the read path.
- Blocking redirects on analytics writes.
- Sequential, guessable codes.
- 301 by default without realising you lose analytics.
