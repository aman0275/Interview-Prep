# Reading guide: Alex Xu Vol. 1 and 2, Arpit Bhayani, and what to study next
<!-- day: 19 | short: Books and resources -->

This programme already follows the structure of the best-known resources. This module maps them to it chapter by chapter, so you know **what you've already covered**, **what each chapter's one big idea is**, and **where to go deeper**. Use it for revision: if you can say the big idea of every chapter below in two sentences, you're in good shape.

> **Rule of thumb** — Don't read these books cover to cover before interviewing. Read a chapter, then explain its design out loud in 10 minutes without looking. Explaining is what you'll do in the room; reading feels productive but doesn't train it.

## *System Design Interview, Vol. 1* (Alex Xu)

The most widely used system design interview book. Its first three chapters are the foundation; the rest are worked designs.

| Ch. | Chapter | The one big idea | Covered here |
|---|---|---|---|
| 1 | Scale from zero to millions of users | Add each component (LB, replicas, cache, CDN, queue, shards) only when a real problem appears | [From one server to millions](#sd-00-zero-to-millions) |
| 2 | Back-of-the-envelope estimation | Round hard; QPS, storage and bandwidth from users × actions | [Estimation](#sd-02-estimation) |
| 3 | A framework for system design interviews | Clarify → high level → deep dive → wrap up | [Interview framework](#sd-01-interview-framework) |
| 4 | Design a rate limiter | Token bucket / sliding window counters in Redis, at the gateway | [Rate limiting](#09-rate-limiting), [Mock interviews](#sd-29-mock-interviews) |
| 5 | Design consistent hashing | A ring with virtual nodes moves only ~1/N keys when nodes change | [Scaling data](#sd-08-scaling-data) |
| 6 | Design a key-value store | Partition with consistent hashing, replicate N, tune quorum R + W > N, LSM storage | [Distributed cache and KV store](#sd-16-distributed-cache-kv) |
| 7 | Design a unique ID generator | Snowflake: timestamp + machine id + sequence, sortable by time | [Distributed toolkit](#sd-09-distributed-toolkit) |
| 8 | Design a URL shortener | Base62 of a unique id; heavy read caching; 301 vs 302 | [URL shortener](#sd-15-url-shortener) |
| 9 | Design a web crawler | URL frontier with politeness queues, dedup with Bloom filters and content hashes | [Autocomplete and crawler](#sd-26-autocomplete-crawler) |
| 10 | Design a notification system | Queue per channel, workers, retries, user preferences, dedup | [Notification service](#sd-17-notification-service) |
| 11 | Design a news feed system | Fan-out on write for most users, on read for celebrities (hybrid) | [Instagram and news feed](#sd-19-instagram-news-feed) |
| 12 | Design a chat system | WebSockets to stateful chat servers, KV message store, presence via heartbeats | [WhatsApp](#sd-18-whatsapp) |
| 13 | Design a search autocomplete system | Trie with cached top-k per prefix, rebuilt offline from query logs | [Autocomplete and crawler](#sd-26-autocomplete-crawler) |
| 14 | Design YouTube | Upload to object storage, parallel transcoding DAG, CDN for popular videos | [Netflix and YouTube](#sd-20-netflix-youtube) |
| 15 | Design Google Drive | Block-level chunking and dedup, sync via notifications, conflict handling | [Dropbox / Google Drive](#sd-24-dropbox-drive) |
| 16 | The learning continues | Read real engineering blogs | This page |

## *System Design Interview, Vol. 2* (Alex Xu and Sahn Lam)

Harder, more specialised designs. Several aren't full modules here, so their big ideas are summarised below.

| Ch. | Chapter | The one big idea | Covered here |
|---|---|---|---|
| 1 | Proximity service | Geohash or quadtree index; read-heavy, so replicas and caching of business lists by geohash | [Uber and proximity](#sd-21-uber-proximity) |
| 2 | Nearby friends | Location updates over WebSockets, fanned out through **Redis pub/sub** channels per user; only to friends within range | Summary below |
| 3 | Google Maps | Pre-rendered map **tiles** served from a CDN; routing on a graph split into hierarchical **routing tiles**; ETA from live traffic | Summary below |
| 4 | Distributed message queue | Partitioned append-only log, replication with ISR, consumer groups | [Kafka internals](#sd-31-kafka-internals), [Message queue and scheduler](#sd-25-message-queue-scheduler) |
| 5 | Metrics monitoring and alerting | Pull or push collection into a time-series DB, downsampling, alert rules | [Leaderboard, metrics, ad clicks](#sd-27-leaderboard-metrics-adclick) |
| 6 | Ad click event aggregation | Stream processing with windows, exactly-once via idempotent sinks, reconciliation with batch | [Leaderboard, metrics, ad clicks](#sd-27-leaderboard-metrics-adclick) |
| 7 | Hotel reservation system | Prevent double booking with DB constraints or optimistic locking on room-type inventory per date; idempotent reservations | [Ticket booking](#sd-23-ticket-booking) (same core problem) |
| 8 | Distributed email service | SMTP in, metadata in a wide-column store keyed by user, attachments in object storage, search index per user | Summary below |
| 9 | S3-like object storage | Separate metadata service from data nodes; data stored in large append-only files; replication or **erasure coding** for durability | Summary below |
| 10 | Real-time gaming leaderboard | Redis sorted sets (`ZINCRBY`, `ZREVRANGE`, `ZREVRANK`) | [Leaderboard](#sd-27-leaderboard-metrics-adclick), [Redis internals](#sd-30-redis-internals) |
| 11 | Payment system | Idempotency keys, a double-entry ledger, reconciliation with the payment provider | [Payment system](#sd-22-payment-system) |
| 12 | Digital wallet | Transfers as ordered events, **event sourcing** and state machines for exact, auditable balances | [Payment system](#sd-22-payment-system) |
| 13 | Stock exchange | A single-threaded, in-memory **matching engine** per symbol, sequenced input, ultra-low-latency design | Summary below |

### Short summaries for the chapters without their own module

**Nearby friends.** Each active user sends a location update every ~30 seconds over a WebSocket. The server stores the latest location in a cache with a TTL and **publishes** it on that user's Redis pub/sub channel. Each user's WebSocket handler is subscribed to their friends' channels, computes the distance, and pushes the update only if the friend is within range. The hard parts: millions of channels (shard the pub/sub cluster with consistent hashing) and sizing for the update rate (users × updates per second), not for storage.

**Google Maps.** Three separate problems. **Showing the map**: the world is pre-rendered into image or vector tiles at each zoom level, stored in object storage and served from a CDN, so the client just fetches tile URLs for its view. **Routing**: the road network is a graph cut into tiles at several levels of detail (local roads, arterials, highways), so a long route uses coarse tiles and a short one detailed tiles, with an A*-style search. **ETA and traffic**: phones stream location updates into a pipeline that updates live traffic speeds on road segments, which feed the routing weights and ETA models.

**Distributed email service.** Incoming mail arrives over SMTP, is checked for spam and viruses, and is stored: metadata (from, subject, folder, read flag) in a wide-column store **partitioned by user id**, since every query is "this user's mailbox"; large bodies and attachments in object storage. A per-user search index supports searching. Real-time new-mail notifications go over WebSockets. The interesting trade-offs: one user's data on one partition, and conversation threading.

**S3-like object storage.** Split the **metadata** (bucket, object name → where its bytes are) from the **data** (the bytes). The data service appends many small objects into large files on data nodes (so the file system isn't flooded with tiny files) and protects them with **replication** (3 copies, simple, 200% overhead) or **erasure coding** (for example 8 data + 4 parity chunks: survives 4 lost chunks with 50% overhead, but slower to rebuild). Metadata is sharded by bucket and object name. Large uploads use **multipart upload**; deletes mark objects and a garbage collector reclaims space later.

**Stock exchange.** Orders arrive at a gateway, are risk-checked, and go into a **sequencer** that stamps each with a strictly increasing number. A **matching engine** per symbol, single-threaded and fully in memory, matches buy and sell orders from an order book (price-time priority) and emits executions. Because input is sequenced and the engine is deterministic, a standby replays the same input to stay identical, which gives fast failover. Latency is attacked everywhere: everything on one machine where possible, memory-mapped message passing, no garbage collection pauses, and market data multicast to participants.

## Arpit Bhayani: fundamentals and internals

Arpit Bhayani is an engineer and educator known for explaining **how things work underneath**: database internals, Redis, distributed systems and real-world architectures. His material is the right complement to Alex Xu: Alex Xu shows **what to draw**, Arpit shows **why the boxes behave the way they do**.

| Resource | What it is | Use it for |
|---|---|---|
| YouTube channel ("Asli Engineering" / Arpit Bhayani) | Hundreds of short, no-fluff videos on internals and real architectures | Watch one video per concept as you revise each module here |
| **Redis Internals** course | A self-paced course that reimplements Redis features in Go: the event loop, persistence, transactions | Making [Redis internals](#sd-30-redis-internals) concrete |
| **DiceDB** (GitHub: DiceDB/dice) | His open-source in-memory database, which grew out of that course | Reading real event-loop and data-structure code |
| **System Design for Beginners** | A self-paced course on the fundamentals (databases, isolation levels, caching, and more) | Shoring up foundations |
| **System Design Masterclass** | His cohort-based course for working engineers, built around real systems | Deep, structured practice if you want a course |
| Blog and newsletter at [arpitbhayani.me](https://arpitbhayani.me) | Essays on algorithms, database internals and engineering | Reading on topics like LFU/LRU, consistent hashing, copy-on-write |
| GitHub `arpitbbhayani/knowledge-base` | A curated list of engineering papers and blogs he recommends | Picking real-world case studies |

**How to use his videos with this programme.** For each concept module, search his channel for the topic (for example "Arpit Bhayani consistent hashing", "Arpit Bhayani Bloom filter", "Arpit Bhayani database isolation levels", "Arpit Bhayani Kafka", "Arpit Bhayani sharding"), watch one video, then answer that module's practice questions out loud. Course availability and video titles change, so check his site for what's current.

## Other resources worth your time

| Resource | Best for |
|---|---|
| Martin Kleppmann, *Designing Data-Intensive Applications* | The deepest single book on data systems: replication, partitioning, transactions, consistency, streams. Read chapters 5–9 for senior rounds |
| ByteByteGo (Alex Xu's newsletter and YouTube) | Short visual explanations of systems and protocols |
| Hello Interview (website and YouTube) | The delivery framework and "bad, good, great" deep dives this programme follows; mock interview videos |
| `donnemartin/system-design-primer` (GitHub) | Free, broad reference: trade-offs, building blocks, practice questions |
| Company engineering blogs (Netflix, Uber, Discord, Stripe, Cloudflare, Meta, Slack) | Real "In the wild" stories to quote in interviews |
| Google SRE book (free online) | SLOs, monitoring, incident response, reliability culture |
| Michael Nygard, *Release It!* | Stability patterns: timeouts, circuit breakers, bulkheads |

## A simple revision plan with these books

| Week | Do |
|---|---|
| 1 | Vol. 1 chapters 1–3 alongside [Days 1–3](#sd-00-zero-to-millions) here; one Arpit video per concept |
| 2 | Vol. 1 chapters 4–9; for each, give a 10-minute spoken design, then compare with the book |
| 3 | Vol. 1 chapters 10–15 and this programme's case studies |
| 4 | Vol. 2 chapters you're likely to get (payments, message queue, proximity, leaderboard, hotel booking), plus the summaries above |
| 5 | DDIA chapters 5–9 for depth; two full mock interviews a week ([Mock interviews](#sd-29-mock-interviews)) |

> **Remember this** —
> - Vol. 1 = the foundations and the classic designs; Vol. 2 = specialised designs (maps, exchange, S3, payments, wallet).
> - Know each chapter's one big idea in two sentences.
> - Alex Xu shows what to draw; Arpit Bhayani and DDIA show why it works.
> - Explain designs out loud after reading; that's the skill being tested.

## Practice

<details class="q"><summary>In two sentences: how does a stock exchange's matching engine stay fast and fail over safely?</summary>

Each symbol's order book lives in memory on a single thread, so matching needs no locks and takes microseconds. All input is sequenced first, and because the engine is deterministic, a standby replaying the same sequence ends up in exactly the same state and can take over instantly.
</details>

<details class="q"><summary>Erasure coding or 3× replication for an object store?</summary>

Replication is simpler and faster to read and rebuild, but stores 3× the data. Erasure coding (say 8 + 4) survives more failures with about 1.5× storage, but reconstruction costs CPU and network and small objects suffer. Real systems often replicate hot or small data and erasure-code cold, large data.
</details>

<details class="q"><summary>Nearby friends: why Redis pub/sub instead of storing locations in a database and polling?</summary>

Locations change every few seconds and only matter right now. Polling a database for millions of users is huge wasted load; pub/sub pushes each update only to the friends who are online and subscribed, and nothing needs to be stored long-term except the latest location in a TTL cache.
</details>

<details class="q"><summary>Hotel reservation: how do you stop two people booking the last room?</summary>

Keep an inventory row per (hotel, room type, date) with `total` and `reserved`, and update it with a condition: `UPDATE ... SET reserved = reserved + 1 WHERE ... AND reserved < total` (or a version column for optimistic locking, or a check constraint). Only one of the two updates succeeds. Add an idempotency key on the reservation request so retries don't double-book.
</details>
