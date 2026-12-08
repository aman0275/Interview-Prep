# Back-of-the-envelope estimation
<!-- day: 1 | short: Estimation -->

Estimation turns "it needs to scale" into numbers that justify your choices: one database or ten shards, a cache or not, a queue or synchronous calls. Interviewers don't want precision. They want **orders of magnitude, done quickly, with stated assumptions**, and then a decision that follows from them.

## Understand

### What to estimate, and why
| Estimate | Formula | The decision it drives |
|---|---|---|
| **Requests per second (QPS)** | DAU × actions per user per day ÷ 86,400 | How many app servers; whether one DB can take the writes |
| **Peak QPS** | average × 2–5 (more for spiky events) | Autoscaling headroom, queue buffering |
| **Read/write ratio** | reads ÷ writes | Caches and replicas (read-heavy) vs write-optimised stores (write-heavy) |
| **Storage** | items/day × size × retention × replication | Single node vs sharding; hot vs cold tiers |
| **Bandwidth** | QPS × payload size | CDN need; network limits per instance |
| **Cache memory** | ~20% of the daily hot read set | Size of the Redis cluster |
| **Servers** | peak QPS ÷ QPS per server | Rough fleet size and cost |

> **Rule of thumb** — Only estimate what changes a decision. If the answer is "storage is 2 TB a year", say "that fits on one database node with room to spare" and move on.

## The numbers to memorise

### Time and rate conversions
- **1 day ≈ 86,400 s ≈ 10⁵ s** (round up; it makes the arithmetic easy and errs on the safe side).
- 1 month ≈ 2.6M s; 1 year ≈ 3 × 10⁷ s.

| Per day | Per second (average) | Typical peak (×3) |
|---|---|---|
| 1 million | ~12 | ~35 |
| 10 million | ~120 | ~350 |
| 100 million | ~1,200 | ~3,500 |
| 1 billion | ~12,000 | ~35,000 |
| 10 billion | ~120,000 | ~350,000 |

### Powers of two and data sizes
| Power | Exact | Approx | Name |
|---|---|---|---|
| 2¹⁰ | 1,024 | 10³ | 1 KB |
| 2²⁰ | 1,048,576 | 10⁶ | 1 MB |
| 2³⁰ | | 10⁹ | 1 GB |
| 2⁴⁰ | | 10¹² | 1 TB |
| 2⁵⁰ | | 10¹⁵ | 1 PB |

Typical object sizes:
| Thing | Size |
|---|---|
| `int64`, timestamp | 8 B |
| UUID | 16 B (36 as text) |
| A short text post with metadata | ~0.5–1 KB |
| A chat message row with metadata | ~100–300 B |
| A thumbnail | ~10–50 KB |
| A phone photo (compressed) | ~1–3 MB |
| 1 minute of 1080p video (streaming bitrate ~5 Mbps) | ~40 MB |
| A log line | ~200 B–1 KB |

### Latency numbers (orders of magnitude)
| Operation | Time | Feels like |
|---|---|---|
| L1 cache reference | ~1 ns | |
| Main memory reference | ~100 ns | |
| Compress 1 KB (fast codec) | ~2 µs | |
| Read 1 MB sequentially from memory | ~10–50 µs | |
| SSD random read | ~16–100 µs | |
| Read 1 MB sequentially from SSD | ~200 µs–1 ms | |
| Round trip within a data centre / AZ | ~0.5 ms | |
| Round trip between AZs in a region | ~1–2 ms | |
| HDD seek | ~5–10 ms | |
| Read 1 MB sequentially from HDD | ~5–20 ms | |
| Round trip across a continent | ~30–80 ms | |
| Round trip across an ocean | ~100–150 ms | |

What to take from the table:
1. **Memory is ~1,000× faster than SSD random reads**, which is why caches work.
2. **Network round trips dominate.** A request that makes 10 sequential calls to other services at 1–2 ms each has spent 10–20 ms before doing any work. Parallelise or batch.
3. **Cross-region is ~100 ms.** Synchronous replication across regions makes every write slow; that's why multi-region systems are usually asynchronous.
4. **Sequential beats random.** Logs (Kafka, LSM trees) are fast because they append.

### Capacity rules of thumb per component
These are planning figures for an interview, not benchmarks. Always say "roughly".

| Component | Rough capacity per node |
|---|---|
| Stateless app server (simple JSON API) | 1k–10k requests/s |
| PostgreSQL / MySQL primary | ~5k–20k simple writes/s; far more reads with indexes and caching |
| Redis | ~100k+ ops/s per shard (single-threaded command loop) |
| Cassandra / ScyllaDB node | tens of thousands of writes/s |
| Kafka partition | plan for ~10 MB/s; a broker handles hundreds of MB/s |
| Amazon S3 | 3,500 writes/s and 5,500 reads/s **per prefix** (scales with more prefixes) |
| DynamoDB partition | 1,000 write units and 3,000 read units per second |
| WebSocket server | ~100k–1M idle connections with tuning; far fewer if chatty |
| Network per instance | ~10–25 Gbps (≈1–3 GB/s) |

## How it works: a repeatable method

1. **State the assumptions**: DAU, actions per user, payload sizes, retention.
2. **Average QPS** = daily actions ÷ 10⁵.
3. **Peak QPS** = average × 3 (say why: daily cycle, events).
4. **Storage per year** = writes/day × size × 365, then × replication factor (usually 3) if relevant.
5. **Bandwidth** = peak QPS × payload.
6. **Cache** = 20% of daily read volume (80/20 rule: 20% of items get 80% of reads).
7. **Conclusion**: one sentence on what the numbers mean for the design.

## In production: worked examples

### Example 1: a Twitter-like timeline service
Assumptions: 200M DAU; each user posts 0.5 times a day and reads their timeline 20 times a day; a post is 1 KB; 20% of posts have a 1 MB image.

- Writes: 200M × 0.5 = 100M posts/day → **~1,000/s average, ~3,000/s peak**.
- Reads: 200M × 20 = 4B timeline loads/day → **~40,000/s average, ~120,000/s peak**. Read/write ≈ 40:1 → **read-heavy**: precompute timelines and cache aggressively.
- Text storage: 100M × 1 KB = 100 GB/day → **~36 TB/year** (×3 replicas ≈ 110 TB). Needs partitioning, but modest.
- Media: 20M images × 1 MB = 20 TB/day → **~7 PB/year**. Object storage plus a CDN, not a database.
- Bandwidth for timeline reads: if each load returns 20 posts × 1 KB = 20 KB, then 120k/s × 20 KB = **2.4 GB/s** of text at peak; images come from the CDN.
- **Conclusion:** text is a partitioned key-value/wide-column problem; media is S3 + CDN; the hard part is read fan-out, not storage.

### Example 2: a URL shortener
Assumptions: 100M new URLs/month, read/write 100:1, 500 bytes per record, keep for 5 years.

- Writes: 100M ÷ 2.6M s ≈ **40/s**; reads ≈ **4,000/s**, peak ~12,000/s.
- Storage: 100M × 12 × 5 = 6B records × 500 B = **3 TB**. One well-sized database could hold it; sharding is optional.
- Key space: base62 with 7 characters = 62⁷ ≈ **3.5 trillion** keys, far more than 6B. 6 characters (≈57B) would also do.
- Cache: hot 20% of daily reads. 4,000/s × 10⁵ = 400M reads/day; caching 20% of distinct URLs read each day (say 20M × 500 B) = **10 GB**: one Redis node.
- **Conclusion:** the read path should be a cache hit served in a few ms; the system is small, so spend the interview on ID generation and redirect latency.

### Example 3: a chat system
Assumptions: 500M DAU, 40 messages sent per user per day, 200 bytes per message, store for a year.

- Messages: 20B/day → **~200,000/s average, ~600,000/s peak**. Write-heavy.
- Storage: 20B × 200 B = 4 TB/day → **~1.5 PB/year** before replication.
- Connections: if 30% are online at peak, 150M concurrent WebSocket connections. At ~500k connections per server that's **~300 gateway servers**.
- **Conclusion:** writes need a horizontally scalable, append-optimised store (Cassandra-style, partitioned by conversation); connections need a dedicated gateway tier with a routing layer.

### Example 4: video uploads
Assumptions: 500 hours of video uploaded per minute (a commonly cited figure for the largest platform); each hour is ~1 GB as uploaded; transcoding to 5 renditions roughly doubles it.

- 500 h/min × 60 × 24 = 720,000 hours/day → **~720 TB/day uploaded**, ~1.4 PB/day after transcoding.
- **Conclusion:** storage and transcoding compute dominate cost; the design needs a pipeline (upload → queue → transcode workers → CDN), lifecycle policies to colder storage, and probably dropping rarely watched renditions.

## Say it

> **30 seconds** — I estimate only what changes a decision: peak requests per second, the read/write ratio, storage per year and bandwidth. I use a day as 10⁵ seconds, so a million a day is about 12 a second, and I multiply by three for peak. Then I say what the number means, like "40,000 reads a second at 40:1 read-heavy means the timeline must be precomputed and cached".

> **2 minutes** — I state assumptions first: daily active users, actions per user, payload sizes and retention. Then average QPS is daily actions divided by 10⁵, and peak is about three times that. Storage is items per day times size times retention, times three if I'm counting replicas, and that tells me whether one database node works or I need partitioning, and whether large blobs belong in object storage. Bandwidth is peak QPS times payload, which usually tells me whether I need a CDN. For caches I take roughly 20% of the daily hot read set. I keep a few capacity figures in mind: an app server does thousands of requests a second, a Postgres primary maybe ten thousand simple writes a second, a Redis shard around a hundred thousand operations, a Kafka partition around 10 MB/s. I round aggressively and always end with a one-line conclusion that drives the design.

## Deep dive: estimation shortcuts and checks

- **Round to friendly numbers.** 86,400 → 100,000; 2.6M s per month → 2.5M; 365 → 400 when it simplifies. Say you're rounding.
- **Work in powers of ten.** 3 × 10⁸ × 2 × 10³ B = 6 × 10¹¹ B = 600 GB.
- **Sanity-check against reality.** If your estimate says a chat app needs 10 servers worldwide or 10 million, one assumption is off.
- **Peak multipliers:** 2–3× for consumer daily cycles; 10–100× for flash sales, ticket launches, live events. Say which one applies.
- **Little's law** for concurrency: in-flight requests = throughput × latency. 10,000 req/s at 200 ms means 2,000 requests in flight, which sizes thread pools and connection pools.
- **Replication and overhead:** storage × 3 for replicas, plus 20–30% for indexes and free space.

> **From your work** — Use real scale when you can: the GreenStitch platform held 11.6M emission records for 96 companies and 15.6K suppliers in a 187 GB PostgreSQL database, with an 82M-row partitioned summary table. That's a good anchor for "how far does one Postgres go?": comfortably that far with partitioning and the right composite index.

## Scenarios

<details class="q"><summary>Estimate the storage for a photo-sharing app with 50M DAU where 10% of users upload two photos a day.</summary>

Uploads: 50M × 10% × 2 = 10M photos/day. At ~2 MB each (plus ~100 KB of thumbnails and metadata) that's ~20 TB/day, **~7 PB/year**. Metadata (1 KB per photo) is only 10 GB/day, ~4 TB/year. Conclusion: photos go to object storage with lifecycle tiers and a CDN; metadata fits a partitioned database easily. Store a few resized versions rather than resizing on every read.
</details>

<details class="q"><summary>Your API serves 5,000 requests/s at a p99 of 400 ms, and each request holds a DB connection for its whole duration. How many connections do you need?</summary>

Little's law: concurrency = throughput × latency. 5,000 × 0.4 s = 2,000 concurrent requests at the tail. That's far more connections than one Postgres should hold (a few hundred is typical). So the design must change: hold the connection only for the query (not the whole request), cut latency, add a pooler like PgBouncer in transaction mode, or move reads to replicas and caches. This is also why HikariCP was cut from 50 to 20 per pod: many pods × a large pool exceeds what the database can serve efficiently.
</details>

<details class="q"><summary>The interviewer says your estimate is wrong by 10×. What do you do?</summary>

Thank them, ask which assumption is off, and recompute out loud. Then say what changes: "At 10× the writes, a single primary won't hold, so I'd partition by user ID from the start." The estimate exists to drive decisions, so show that the design responds to it. Don't argue about the number.
</details>

## Traps

- Spending ten minutes on arithmetic. Three to five minutes is plenty.
- Precision theatre: "11,574.07 requests per second". Say "about 12k".
- Forgetting peak. Systems fail at peak, not average.
- Mixing bits and bytes. Network speeds are in bits (Gbps); storage in bytes. 10 Gbps ≈ 1.25 GB/s.
- Estimating without concluding. Every number should end in a design decision.
