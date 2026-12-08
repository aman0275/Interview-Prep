# Twenty recurring interview patterns
<!-- day: 7 | short: Interview patterns -->

Most system design problems are combinations of the same twenty or so problems. If you recognise the pattern, you already know the toolkit. This module is the bridge between the building blocks (days 1–6) and the full designs (days 8–14). For each pattern: the signal that it's present, the standard solutions, and the designs where it shows up.

> **Rule of thumb** — In the requirements step, say which patterns you see: "This is a high-read, fan-out, real-time-updates problem with a hot-key risk." The interviewer immediately knows you'll go deep on the right things.

## 1. High read traffic
**Signal:** read/write ratio of 10:1 or more; the same data read by many users (timelines, product pages, short URLs).
**Toolkit:** caching at every layer (CDN, Redis, in-process), read replicas, denormalised read models, precomputation (materialised views, fan-out on write), CQRS.
**Appears in:** URL shortener, news feed, product catalogue, Netflix metadata.

## 2. High write traffic
**Signal:** tens of thousands of writes per second or more; append-mostly data (logs, metrics, messages, clicks, locations).
**Toolkit:** write-optimised stores (LSM: Cassandra, ScyllaDB, DynamoDB), partitioning by a well-spread key, batching and buffering (Kafka in front of the store), async processing, aggregating before storing (pre-sum counts), time-bucketed partitions, dropping precision (sample, downsample).
**Appears in:** chat, metrics, ad clicks, ride location updates, IoT.

## 3. Hot keys
**Signal:** one key gets a disproportionate share of traffic: a celebrity, a viral post, a flash-sale item.
**Toolkit:** replicate the hot key across cache nodes or keep it in local in-process caches; key salting (`key#0..N`) for writes with merge on read; request coalescing; rate limits per key; detect hot keys dynamically (count-min sketch) and treat them specially.
**Appears in:** Twitter/Instagram celebrity posts, likes counters, flash sales, live events.

## 4. Traffic spikes
**Signal:** predictable or sudden 10–100× surges (ticket launches, sales, breaking news, a campaign).
**Toolkit:** queues to absorb bursts and drain at a safe rate (load levelling), autoscaling on queue depth or lag (KEDA) with pre-warming for known events, rate limiting and admission control, virtual waiting rooms, caching and static fallbacks, graceful degradation (turn off non-essential features), load shedding by priority.
**Appears in:** Ticketmaster, flash sale, notification blasts, live streaming.

> **From your work** — KEDA scaling on Kafka lag and SQS depth (1 ↔ 7 pods), semaphore back-pressure that keeps the backlog in the broker, and Karpenter on-demand nodes for long file jobs: that's a complete "handle a 10× spike" answer from production.

## 5. Real-time updates
**Signal:** users must see changes within a second or two (chat, live scores, driver location, collaborative editing).
**Toolkit:** WebSockets or SSE through a gateway tier, a pub/sub bus to route updates to the right gateway, a connection registry, presence via heartbeats, persist-then-push with resync by sequence number ([Real-time communication](#sd-05-realtime-communication)).
**Appears in:** WhatsApp, Uber, Google Docs, live comments, dashboards.

## 6. Fan-out
**Signal:** one event must reach many recipients (a post to followers, a message to a group, a notification campaign).
**Toolkit:** **fan-out on write** (push into each recipient's inbox: fast reads, expensive for huge audiences), **fan-out on read** (pull and merge at read time: cheap writes, slower reads), **hybrid** (push for normal users, pull for celebrities); queues to parallelise fan-out work; batching.
**Appears in:** news feed, Instagram, notification service, group chat.

## 7. Handling large files
**Signal:** uploads or downloads of MBs to GBs (videos, documents, backups).
**Toolkit:** presigned URLs for direct-to-object-storage transfer, multipart and resumable uploads (chunks with checksums), content-addressed chunking and deduplication, async processing triggered by storage events, CDN for downloads, range requests.
**Appears in:** Dropbox/Google Drive, YouTube upload, file ingestion.

## 8. Media streaming
**Signal:** video or audio delivery to many devices and network conditions.
**Toolkit:** transcoding into multiple bitrates and resolutions, segmenting into small chunks (HLS/DASH) with manifests, adaptive bitrate on the client, CDN with origin shield, pre-positioning popular content at the edge, DRM and signed URLs.
**Appears in:** Netflix, YouTube, Spotify, Twitch.

## 9. Surviving component failures
**Signal:** any design; interviewers ask "what if X goes down?"
**Toolkit:** redundancy across zones, health checks and failover, timeouts, retries with backoff and jitter, circuit breakers, bulkheads, idempotency, queues as buffers, graceful degradation, DLQs, multi-region for region loss.
**Appears in:** everything.

## 10. Deduplicating data
**Signal:** retries, at-least-once delivery, duplicate uploads, repeated clicks.
**Toolkit:** idempotency keys, unique constraints, dedupe tables with TTL, upserts on business keys, content hashes, Bloom filters for cheap pre-checks, exactly-once processing within a stream processor.
**Appears in:** payments, ad clicks, notifications, crawlers, file storage.

## 11. Multi-region architecture
**Signal:** global users needing low latency, regional disaster recovery, or data residency.
**Toolkit:** GeoDNS/anycast routing, home-region partitioning of users, async cross-region replication, global tables or distributed SQL where strong consistency is required, CRDTs for mergeable data, cell-based isolation.
**Appears in:** WhatsApp, payments, Netflix, any "global" prompt.

## 12. Distributed transactions
**Signal:** one business operation changes data in several services or stores (order + payment + inventory).
**Toolkit:** sagas (orchestrated or choreographed) with compensations, outbox for reliable events, idempotent steps, semantic locks (PENDING states), avoid by co-locating data that must change together.
**Appears in:** e-commerce checkout, payments, booking.

## 13. Keeping data in sync
**Signal:** the same data lives in several places (DB + cache + search index + warehouse).
**Toolkit:** a single source of truth with derived copies, CDC or outbox to propagate changes, cache invalidation on change events with TTL as a safety net, reconciliation jobs, versioning to reject stale updates.
**Appears in:** search, caching layers, CQRS read models, analytics.

## 14. Preventing double booking (contention)
**Signal:** many users compete for a limited resource (seats, rooms, inventory, usernames).
**Toolkit:** pessimistic locks (`SELECT … FOR UPDATE`) for high contention on few rows, optimistic concurrency (version column, conditional writes) for low contention, **temporary holds with expiry** (reserve for 10 minutes; release on timeout), atomic counters (Redis `DECR` or `UPDATE … SET stock = stock - 1 WHERE stock > 0`), unique constraints as the final guard, queues to serialise per resource.
**Appears in:** Ticketmaster, hotel booking, flash sale, Uber (driver assignment).

## 15. Long-running tasks
**Signal:** work takes seconds to hours (video transcoding, report generation, ML inference, file imports).
**Toolkit:** accept the request and return `202` + job ID, queue the work, workers with heartbeats and visibility timeouts, checkpointing for resumability, progress tracking in a job table, notifications or webhooks on completion, graceful shutdown and drain on scale-down.
**Appears in:** YouTube transcoding, LeetCode judge, data exports, file ingestion.

> **From your work** — The ScaleDownGuard (`SmartLifecycle` pausing listeners and draining file jobs up to 2 hours before the pod exits) and choosing on-demand nodes because Spot's two-minute notice can't cover 1–2 hour jobs are exactly the long-running-task deep dive.

## 16. Scheduling delayed and recurring jobs
**Signal:** "send this at 9 am in the user's time zone", reminders, retries after a delay, cron at scale.
**Toolkit:** a jobs table indexed by `run_at` polled with `SELECT … FOR UPDATE SKIP LOCKED`, delay queues (SQS delay up to 15 minutes, Redis sorted set by timestamp), timer wheels, partitioning jobs by time bucket, leader-elected schedulers that enqueue due jobs to workers, idempotent execution.
**Appears in:** job scheduler, notification service, reminders, billing.

## 17. Search and typeahead
**Signal:** text search with relevance, autocomplete, filters.
**Toolkit:** inverted indexes (Elasticsearch/OpenSearch), tries with precomputed top-K completions, caching popular prefixes at the edge, ranking signals (popularity, personalisation), CDC to keep the index fresh, sharding by document with scatter-gather queries.
**Appears in:** search autocomplete, e-commerce search, Twitter search, Google search.

## 18. Handling location data
**Signal:** "near me", tracking moving objects, routing.
**Toolkit:** geohash/H3/S2 cells or quadtrees, in-memory location index with frequent updates and TTLs, partition by region/cell, query neighbouring cells, graph algorithms on road networks (Dijkstra/A*, contraction hierarchies) with precomputation.
**Appears in:** Uber, Yelp, food delivery, Google Maps, Tinder.

## 19. Generating unique IDs
**Signal:** IDs across shards without a central sequence; short codes.
**Toolkit:** Snowflake, UUIDv7/ULID, ticket servers handing out ranges, base62 encoding of counters for short codes, hashing with collision checks ([Distributed toolkit](#sd-09-distributed-toolkit)).
**Appears in:** URL shortener, tweets, messages, orders.

## 20. Distributed counting
**Signal:** likes, views, inventory, rate limits at high write rates.
**Toolkit:** sharded counters (N rows summed on read), in-memory aggregation with periodic flush, Redis `INCR` with persistence, stream aggregation (Flink windows), approximate counts (HyperLogLog for uniques, count-min sketch for frequencies), CRDT counters for multi-region, accepting eventual accuracy for display counts and exactness only where it matters (inventory, billing).
**Appears in:** like counters, view counts, ad clicks, rate limiters, leaderboards.

## Pattern map by problem

| Design | Main patterns |
|---|---|
| URL shortener | High reads, unique IDs, caching, hot keys |
| WhatsApp | Real-time, high writes, fan-out (groups), multi-region, dedupe |
| Instagram / news feed | High reads, fan-out, hot keys, large files, media |
| Netflix / YouTube | Large files, media streaming, long-running tasks, high reads |
| Uber | Location, real-time, contention (dispatch), high writes |
| Payment system | Distributed transactions, dedupe/idempotency, failures, reconciliation |
| Ticketmaster | Double booking, spikes, hot keys |
| Notification service | Fan-out, scheduling, dedupe, spikes, failures |
| Ad-click aggregator | High writes, distributed counting, dedupe, streaming |
| Google Docs | Real-time, conflict resolution (OT/CRDT) |
| Dropbox | Large files, keeping data in sync, dedupe |
| Rate limiter | Distributed counting, hot keys, low latency |
| Distributed job scheduler | Scheduling, long-running tasks, failures |

## Say it

> **30 seconds** — Most design problems are a few recurring patterns: high reads, high writes, hot keys, spikes, real-time updates, fan-out, large files, contention, long-running jobs, location, counting and keeping data in sync. I name the patterns during requirements, and each one comes with a known toolkit, so I can spend the interview on the trade-offs that are specific to this problem.

> **2 minutes** — When I hear the prompt I classify it. Read-heavy means caching, replicas and precomputation; write-heavy means LSM stores, partitioning, batching and queues. Hot keys get replication, salting or coalescing. Spikes get queues for load levelling, autoscaling on backlog, rate limits and degradation. Real-time needs a gateway tier with pub/sub and persist-then-push. Fan-out is push, pull or hybrid depending on audience size. Contention for seats or stock gets holds with expiry and atomic conditional writes, with a unique constraint as the last guard. Long tasks are queued with job IDs, heartbeats, checkpoints and graceful drain. Location uses geo cells. Counting uses sharded or approximate counters, and syncing derived data uses CDC or an outbox. Then I pick the two patterns that are hardest for this specific problem and go deep there.

## Scenarios

<details class="q"><summary>"Design a system for a live sports app: scores update in real time for 20 million concurrent users during the final." Which patterns?</summary>

Real-time updates (SSE or WebSockets via a gateway tier), massive fan-out of the same update to everyone (pub/sub to gateways; each gateway pushes to its connections; or clients poll a CDN-cached JSON with a 1–2 s TTL, which is far cheaper at this scale), traffic spikes (pre-scale before kick-off), and a hot key (the match). The interesting trade-off: push vs CDN polling. With identical data for everyone, short-TTL CDN polling with `stale-while-revalidate` is often the most robust.
</details>

<details class="q"><summary>Which patterns make "design a flash sale for 10,000 units with 2 million users at noon" hard?</summary>

Traffic spike (2M users at one instant), contention (10k units, prevent overselling), hot key (one product). Toolkit: a virtual waiting room that admits users at a controlled rate; inventory decremented atomically in Redis (`DECR` with a floor check in a Lua script) as a fast gate, then an order queued for the database with a unique constraint per user; holds that expire if payment isn't completed; static, CDN-served pages for everything else; rate limits per user.
</details>

## Traps

- Treating each design as brand new instead of recognising patterns.
- Naming patterns without the trade-off: "fan-out on write" without the celebrity problem.
- Solving contention only with application-level checks (race conditions) instead of atomic operations or constraints.
