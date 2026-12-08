# Mock interviews, question bank and final cheat sheet
<!-- day: 15 | short: Mocks and cheat sheet -->

Day 15 is practice, not reading. Do **two timed mocks** (45 minutes each, out loud, drawing as you go), score yourself with the rubric, then skim the question bank and cheat sheet. Everything here points back to the module where it's taught.

## 1. How to run a mock on your own
1. Pick a problem you haven't designed in this track (from the bank below). Set a 45-minute timer.
2. Talk out loud as if the interviewer is there. Record yourself if you can; it's uncomfortable and extremely effective.
3. Follow the seven steps from [the interview framework](#sd-01-interview-framework): requirements → estimates → API → data model → high-level design → deep dives → wrap-up.
4. Draw on paper or a whiteboard tool. Boxes for services, cylinders for stores, arrows numbered in request order.
5. At 45 minutes stop, then score yourself with the rubric. Write down the one thing to fix next time.
6. Better still: swap mocks with a friend or use a peer-mock platform. Being interrupted is part of the skill.

## 2. Scoring rubric (senior level)

| Area | Below the bar | At the bar (senior) | Strong signal |
|---|---|---|---|
| Requirements | Starts drawing immediately | Clarifies functional and non-functional, states scope and assumptions | Identifies the 2–3 things that make this problem hard and says them |
| Estimates | Skips, or spends 10 minutes on arithmetic | Quick order-of-magnitude numbers that drive decisions | Uses numbers to rule options in or out ("40K writes/s, so one Postgres primary isn't enough") |
| High-level design | Boxes without purpose; missing pieces | Complete, working end-to-end flow; clear data ownership | Walks a request through it; design is simple first, then evolves |
| Deep dives | Stays shallow everywhere | Goes deep on the hardest parts with correct mechanics | Proactively picks the right deep dives; compares 2–3 options with trade-offs |
| Failures and scale | Ignores failure | Handles node, network and dependency failures; identifies bottlenecks | Talks about idempotency, back-pressure, hot keys, observability, rollout |
| Communication | Monologue or silent | Structured, checks in, adapts to hints | Drives the interview; time-boxes; summarises decisions |

## 3. Two worked mocks (compressed)

### Mock 1: design a rate limiter (as a service for many APIs)
**Requirements:** limit requests per user, per API key and per IP; rules configurable per endpoint; distributed across 50 gateway nodes; adds under ~2 ms; returns 429 with `Retry-After`; fails open if the limiter store is down (configurable).
**Estimates:** 1M requests/s total across gateways; 10M active keys; each counter ~100 B → ~1 GB in Redis.
**Design:**

```flow
title: Distributed rate limiter
c: Clients [client]
g: API gateway nodes\n(limiter middleware) [lb]
lc: Local token cache [cache]
r: Redis cluster\nLua: check + consume [cache]
cfg: Rules config\n(pushed to gateways) [store]
s: Backend services
c -> g
g -> lc : fast path
g -> r : atomic check
cfg --> g : rules
g -> s : allowed
```

**Deep dives:** algorithm choice (token bucket for bursts, sliding-window counter for smooth limits; see [edge and traffic](#sd-06-edge-traffic)); atomicity with a Lua script per check; hot keys (one big API key) handled with local pre-allocation of tokens per gateway; Redis failure policy (fail open for most APIs, fail closed for login and payment); headers (`X-RateLimit-Remaining`).
**Senior moves:** separate rule evaluation from counting; measure and alert on 429 rates per client; rate limits are part of the API contract.

### Mock 2: design a hotel reservation system (like Booking.com)
**Requirements:** search hotels by city and dates; view room types and prices; reserve a room type for a date range; pay; cancel. No overbooking (except a configurable overbooking percentage); search can be slightly stale.
**Key insight:** it's the [ticket booking](#sd-23-ticket-booking) problem by room **type** and **date** instead of by seat. Inventory is `room_type_inventory(hotel_id, room_type_id, date, total, reserved)`.
**Reservation:** in one transaction, for each night of the stay: `UPDATE … SET reserved = reserved + 1 WHERE … AND date = ? AND reserved + 1 <= total * 1.1`; all nights must succeed or roll back. Idempotency key on the reservation request.
**Search:** Elasticsearch for hotel attributes and geo; availability from a cache refreshed by inventory events; the true check happens at reservation.
**Deep dives:** concurrency (conditional update vs optimistic locking with a version column); payments as a saga with hold expiry; sharding by `hotel_id`; caching search results by city and date.

## 4. Question bank: 30 problems and where to look

| Problem | Core patterns | Deep dives to prepare | Study |
|---|---|---|---|
| URL shortener / Pastebin | High read, ID generation | Base62 vs hash, caching, analytics | [sd-15](#sd-15-url-shortener) |
| Rate limiter | Edge, atomic counters | Token bucket vs sliding window, Redis Lua | [sd-06](#sd-06-edge-traffic) |
| Distributed cache / key-value store | Partitioning, replication | Consistent hashing, quorums, eviction | [sd-16](#sd-16-distributed-cache-kv) |
| Unique ID generator | Distributed toolkit | Snowflake, clock skew | [sd-09](#sd-09-distributed-toolkit) |
| Notification service | Fan-out, queues, retries | Priority, dedupe, provider failover | [sd-17](#sd-17-notification-service) |
| WhatsApp / Messenger / Slack | Real-time, ordering | Delivery receipts, offline sync, groups | [sd-18](#sd-18-whatsapp) |
| Instagram / Twitter feed | Fan-out, hot keys | Push vs pull, celebrities, ranking | [sd-19](#sd-19-instagram-news-feed) |
| Netflix / YouTube / Spotify | Large blobs, CDN | Transcoding, adaptive bitrate, view counts | [sd-20](#sd-20-netflix-youtube) |
| Uber / Lyft / food delivery | Geo, real-time | Geo index, matching, trip state | [sd-21](#sd-21-uber-proximity) |
| Yelp / nearby places | Geo, high read | Geohash/quadtree, caching | [sd-21](#sd-21-uber-proximity) |
| Payment system / wallet | Distributed transactions | Idempotency, ledger, reconciliation | [sd-22](#sd-22-payment-system) |
| Stock exchange / order matching | Low latency, ordering | Single-threaded matching engine per symbol, event sourcing | [sd-22](#sd-22-payment-system), [sd-11](#sd-11-architecture-patterns) |
| Ticketmaster / flash sale | Contention, spikes | Holds, conditional updates, waiting room | [sd-23](#sd-23-ticket-booking) |
| Hotel / Airbnb booking | Contention by date | Inventory per date, search | Mock 2 above |
| Dropbox / Google Drive | Large blobs, sync | Chunking, metadata, conflicts | [sd-24](#sd-24-dropbox-drive) |
| Kafka / message queue | Replicated log | ISR, offsets, delivery semantics | [sd-25](#sd-25-message-queue-scheduler) |
| Job scheduler / cron service | Leases, exactly-once effect | Claiming, fencing, misfires | [sd-25](#sd-25-message-queue-scheduler) |
| Search autocomplete | Precompute, high read | Trie top-K, build pipeline | [sd-26](#sd-26-autocomplete-crawler) |
| Web crawler | Queues, dedupe | Frontier, politeness, Bloom filters | [sd-26](#sd-26-autocomplete-crawler) |
| Leaderboard | Ranking at scale | Sorted sets, sharding by score | [sd-27](#sd-27-leaderboard-metrics-adclick) |
| Metrics / monitoring | High write, time series | TSDB storage, cardinality, alerting | [sd-27](#sd-27-leaderboard-metrics-adclick) |
| Ad-click aggregation | Stream processing | Event time, exactly-once, reconciliation | [sd-27](#sd-27-leaderboard-metrics-adclick) |
| Google Docs | Concurrent writes, real-time | OT vs CRDT, per-doc owner | [sd-28](#sd-28-google-docs) |
| Top-K trending (heavy hitters) | Approximate counting | Count-min sketch, windows | [sd-10](#sd-10-data-structures-scale), [sd-27](#sd-27-leaderboard-metrics-adclick) |
| Live comments / live reactions | Real-time fan-out | Pub/sub per stream, sampling at scale | [sd-05](#sd-05-realtime-communication) |
| E-commerce checkout / Amazon cart | Transactions, inventory | Saga, reservations, idempotency | [sd-22](#sd-22-payment-system), [sd-23](#sd-23-ticket-booking) |
| Video conferencing (Zoom) | Real-time media | SFU vs MCU, WebRTC, regions | [sd-05](#sd-05-realtime-communication) |
| Distributed file system / S3 | Storage, durability | Erasure coding, metadata service | [sd-07](#sd-07-storage-choices), [sd-24](#sd-24-dropbox-drive) |
| Code judge (LeetCode) | Queues, isolation | Sandboxed workers, queueing, contest spikes | [sd-25](#sd-25-message-queue-scheduler), [sd-13](#sd-13-interview-patterns) |
| Email service (Gmail) | Storage, search | Mailbox storage, indexing, spam pipeline | [sd-12](#sd-12-big-data), [sd-26](#sd-26-autocomplete-crawler) |

## 5. One-page cheat sheet

**Numbers to know** (see [estimation](#sd-02-estimation))
- 1 day ≈ 86,400 s ≈ 10^5 s. 1M/day ≈ 12/s. 1B/day ≈ 12K/s.
- Memory read ~100 ns; SSD random read ~100 µs; same-region round trip ~0.5 ms; cross-continent ~150 ms.
- One Postgres primary: thousands to low tens of thousands of simple writes per second. One Redis node: ~100K ops/s. One Kafka partition: ~10 MB/s.
- Availability: 99.9% ≈ 8.8 hours of downtime a year; 99.99% ≈ 53 minutes.

**Default choices (and when to deviate)**
- Store: Postgres until you have a reason (scale of writes, access pattern by key only, global distribution) → DynamoDB or Cassandra.
- Cache: Redis, cache-aside with TTL, plus jitter; invalidate on write for correctness-sensitive data.
- Async: Kafka for streams, replay and multiple consumers; SQS for simple job queues with per-message retries.
- Search: Elasticsearch/OpenSearch fed by CDC. Blobs: S3 + CDN with presigned URLs.
- Real-time: WebSockets for two-way; SSE for server push; long-poll as a fallback.

**Correctness toolkit**
- Idempotency keys + unique constraints. Conditional updates / optimistic locking. Outbox for DB + event. Sagas with compensations. Fencing tokens with leases. Reconciliation jobs.

**Things to say in every design**
- What happens when each dependency is down. Where back-pressure lives. What you monitor and alert on. How you'd roll it out (feature flags, canary, migration). What you'd do differently at 10× scale.

## Say it

> **Your closing line in any design** — "To summarise: the core flow is X, the hard parts were Y and Z and I handled them with A and B. The main risks are C, which I'd monitor with D. At 10× scale the first thing to change would be E."

## Follow-up questions

<details class="q"><summary>The interviewer says "Let's assume you have unlimited budget." How do you respond?</summary>

Take the hint that they want to see the ideal design for scale or latency, but still justify choices: e.g. multi-region active-active with local writes and conflict resolution, more caching layers, dedicated clusters for hot tenants. Mention that cost still matters operationally (complexity, on-call burden), and say which pieces you'd still keep simple.
</details>

<details class="q"><summary>You've run out of time and haven't covered failures. What do you do?</summary>

Take 60 seconds to summarise: list the top failure modes (dependency down, node crash, hot key, retry storms) and your one-line mitigation for each (circuit breaker and fallback, replication and idempotent retries, key splitting, exponential backoff with jitter). A crisp list shows you know them even without the deep dive.
</details>

<details class="q"><summary>The interviewer pushes back on your choice of database. How do you handle it?</summary>

Don't defend reflexively. Restate the requirement that drove the choice, acknowledge the trade-off they're pointing at, and compare honestly: "I chose Postgres for transactions on bookings; you're right that write volume on the event log is high, so I'd move just that table to Cassandra and keep bookings in Postgres." Showing you can update a decision with new information is a senior signal.
</details>

## Traps

- Memorising one "answer" per problem; interviewers change a requirement to see if you adapt.
- Spending 20 minutes on requirements.
- Going deep on something easy while the hard part goes unmentioned.
- Never saying a number.
