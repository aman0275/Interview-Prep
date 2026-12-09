# Back-of-the-envelope estimation, without the fear
<!-- day: 7 | short: Estimation -->

Estimation sounds like a maths test. It isn't. It's a way to turn "it needs to scale" into a few numbers that **justify your choices**: one database or ten, a cache or not, a queue or a direct call. Interviewers don't want precision. They want **rough numbers, done quickly, with your assumptions said out loud**, followed by a decision.

We've put this on Day 7 on purpose. Now that you know what replicas, caches, shards and CDNs are for, the numbers have something to decide. We'll learn one trick, practise it on one example step by step, then collect the reference numbers.

> **Analogy** — The physicist Enrico Fermi was famous for estimating things like "how many piano tuners work in Chicago?" with nothing but common sense: people in the city, share of homes with pianos, how often a piano is tuned, how many a tuner can do a day. Each guess is rough, but the errors partly cancel and the answer lands in the right ballpark. System design estimation is the same game.

## The one trick: a day is about 100,000 seconds

A day has 86,400 seconds. Round it up to **10⁵** (100,000). It makes every calculation one division, and rounding up errs on the safe side.

So: **anything per day ÷ 100,000 = per second.**

| Per day | Per second (average) | Typical peak (×3) |
|---|---|---|
| 1 million | ~12 | ~35 |
| 10 million | ~120 | ~350 |
| 100 million | ~1,200 | ~3,500 |
| 1 billion | ~12,000 | ~35,000 |
| 10 billion | ~120,000 | ~350,000 |

Two more conversions: a month ≈ 2.6 million seconds; a year ≈ 3 × 10⁷ seconds.

> **Rule of thumb** — Systems fail at **peak**, not average. Multiply by 2–3 for normal daily cycles, and by 10–100 for flash sales, ticket launches and live events. Say which applies.

## Worked slowly: Shelfie's feed

Let's estimate Shelfie the way you would in an interview, saying each step.

**1. State assumptions.** "Say 10 million daily users. Each opens the feed 10 times a day and posts once every 10 days. A post's data is about 1 KB; its photo about 2 MB."

**2. Reads per second.** 10M × 10 = 100M feed loads a day → ÷ 10⁵ = **1,000 a second**, about **3,000 at peak**.

**3. Writes per second.** 10M × 0.1 = 1M posts a day → **~10 a second**, ~30 at peak.

**4. Ratio.** 1,000 : 10 = **100:1 read-heavy.** → *Decision: caching and read replicas are the levers; writes are trivial.*

**5. Storage.** Post data: 1M × 1 KB = 1 GB a day → **~400 GB a year**. → *Decision: fits one database for years.* Photos: 1M × 2 MB = 2 TB a day → **~700 TB a year**. → *Decision: object storage and a CDN, never the database.*

**6. Conclude in one sentence.** "So the database is small and the read path is what matters: cache the feed, serve photos from a CDN, and one Postgres primary with replicas is plenty."

That's the whole method. Two minutes, and three design decisions are now justified.

## The method, as a checklist

1. **State the assumptions:** daily users, actions per user, payload sizes, retention.
2. **Average QPS** = daily actions ÷ 10⁵.
3. **Peak QPS** = average × 3 (and say why).
4. **Storage per year** = writes per day × size × 365, × 3 if you're counting replicas.
5. **Bandwidth** = peak QPS × payload size.
6. **Cache size** ≈ 20% of the daily hot read set (the 80/20 rule: 20% of items get 80% of reads).
7. **Conclusion:** one sentence on what the numbers mean for the design.

> **Rule of thumb** — Only estimate what changes a decision. If storage comes to 2 TB a year, say "that fits on one database node with room to spare" and move on.

### What each estimate decides

| Estimate | Formula | The decision it drives |
|---|---|---|
| **Requests per second (QPS)** | DAU × actions per user per day ÷ 10⁵ | How many app servers; whether one DB can take the writes |
| **Peak QPS** | average × 2–5 (more for spiky events) | Autoscaling headroom, queue buffering |
| **Read/write ratio** | reads ÷ writes | Caches and replicas (read-heavy) vs write-optimised stores (write-heavy) |
| **Storage** | items/day × size × retention × replication | One node vs sharding; hot vs cold tiers |
| **Bandwidth** | QPS × payload size | Need for a CDN; network limits per instance |
| **Cache memory** | ~20% of the daily hot read set | Size of the Redis cluster |
| **Servers** | peak QPS ÷ QPS per server | Rough fleet size and cost |

## Reference numbers

You don't need to memorise these on day one. Come back to them as you practise; they'll stick through use.

### Data sizes

| Power | Exact | Approx | Name |
|---|---|---|---|
| 2¹⁰ | 1,024 | 10³ | 1 KB |
| 2²⁰ | 1,048,576 | 10⁶ | 1 MB |
| 2³⁰ | | 10⁹ | 1 GB |
| 2⁴⁰ | | 10¹² | 1 TB |
| 2⁵⁰ | | 10¹⁵ | 1 PB |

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

### How long things take (orders of magnitude)

| Operation | Time |
|---|---|
| L1 cache reference | ~1 ns |
| Main memory reference | ~100 ns |
| Compress 1 KB (fast codec) | ~2 µs |
| Read 1 MB sequentially from memory | ~10–50 µs |
| SSD random read | ~16–100 µs |
| Read 1 MB sequentially from SSD | ~200 µs–1 ms |
| Round trip within a data centre / AZ | ~0.5 ms |
| Round trip between AZs in a region | ~1–2 ms |
| HDD seek | ~5–10 ms |
| Read 1 MB sequentially from HDD | ~5–20 ms |
| Round trip across a continent | ~30–80 ms |
| Round trip across an ocean | ~100–150 ms |

> **Analogy** — Scale it to human time: if reading from memory took **1 second**, a random SSD read would take about **5 minutes**, a round trip inside the data centre about **1.5 hours**, and a round trip across an ocean about **2 weeks**. Suddenly it's obvious why caches and CDNs exist.

Four things to take from the table:
1. **Memory is ~1,000× faster than an SSD random read,** which is why caches work.
2. **Network round trips dominate.** A request making 10 sequential calls at 1–2 ms each has spent 10–20 ms before doing any work. Parallelise or batch.
3. **Cross-region is ~100 ms.** Synchronous replication across regions makes every write slow, which is why multi-region systems usually replicate asynchronously.
4. **Sequential beats random.** Logs (Kafka, LSM trees) are fast because they only append.

### Rough capacity per component
Planning figures for an interview, not benchmarks. Always say "roughly".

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

## Four more worked examples

Read each one, then cover the answers and redo it yourself out loud.

### Example 1: a Twitter-like timeline
Assumptions: 200M DAU; each user posts 0.5 times a day and reads their timeline 20 times a day; a post is 1 KB; 20% of posts have a 1 MB image.

- Writes: 200M × 0.5 = 100M posts a day → **~1,000/s average, ~3,000/s peak**.
- Reads: 200M × 20 = 4B timeline loads a day → **~40,000/s average, ~120,000/s peak**. Read/write ≈ 40:1 → **read-heavy**: precompute timelines and cache aggressively.
- Text storage: 100M × 1 KB = 100 GB a day → **~36 TB a year** (×3 replicas ≈ 110 TB). Needs partitioning, but modest.
- Media: 20M images × 1 MB = 20 TB a day → **~7 PB a year**. Object storage plus a CDN, not a database.
- Bandwidth for timeline reads: 20 posts × 1 KB = 20 KB per load, so 120k/s × 20 KB = **2.4 GB/s** of text at peak; images come from the CDN.
- **Conclusion:** text is a partitioned key-value/wide-column problem; media is S3 + CDN; the hard part is read fan-out, not storage.

### Example 2: a URL shortener
Assumptions: 100M new URLs a month, read/write 100:1, 500 bytes per record, kept for 5 years.

- Writes: 100M ÷ 2.6M s ≈ **40/s**; reads ≈ **4,000/s**, peak ~12,000/s.
- Storage: 100M × 12 × 5 = 6B records × 500 B = **3 TB**. One well-sized database could hold it; sharding is optional.
- Key space: base62 with 7 characters = 62⁷ ≈ **3.5 trillion** keys, far more than 6B. 6 characters (≈57B) would also do.
- Cache: 4,000/s × 10⁵ = 400M reads a day; caching the hot ~20M distinct URLs × 500 B = **10 GB**: one Redis node.
- **Conclusion:** the read path should be a cache hit served in a few ms; the system is small, so spend the interview on ID generation and redirect latency.

### Example 3: a chat system
Assumptions: 500M DAU, 40 messages sent per user per day, 200 bytes per message, stored for a year.

- Messages: 20B a day → **~200,000/s average, ~600,000/s peak**. Write-heavy.
- Storage: 20B × 200 B = 4 TB a day → **~1.5 PB a year** before replication.
- Connections: if 30% are online at peak, 150M concurrent WebSockets. At ~500k connections per server that's **~300 gateway servers**.
- **Conclusion:** writes need a horizontally scalable, append-optimised store (Cassandra-style, partitioned by conversation); connections need a dedicated gateway tier with a routing layer.

### Example 4: video uploads
Assumptions: 500 hours of video uploaded per minute (a commonly cited figure for the largest platform); each hour is ~1 GB as uploaded; transcoding into 5 renditions roughly doubles it.

- 500 h/min × 60 × 24 = 720,000 hours a day → **~720 TB a day uploaded**, ~1.4 PB a day after transcoding.
- **Conclusion:** storage and transcoding compute dominate cost; the design needs a pipeline (upload → queue → transcode workers → CDN), lifecycle policies to colder storage, and probably dropping rarely watched renditions.

## Shortcuts and sanity checks

- **Round to friendly numbers.** 86,400 → 100,000; 2.6M seconds a month → 2.5M; 365 → 400 when it helps. Say you're rounding.
- **Work in powers of ten.** 3 × 10⁸ × 2 × 10³ B = 6 × 10¹¹ B = 600 GB.
- **Sanity-check against reality.** If your estimate says a chat app needs 10 servers worldwide, or 10 million, an assumption is off.
- **Little's law** for concurrency: in-flight requests = throughput × latency. 10,000 req/s at 200 ms means 2,000 in flight, which sizes thread pools and connection pools.
- **Overheads:** storage × 3 for replicas, plus 20–30% for indexes and free space.
- **Bits vs bytes:** network speeds are in bits (Gbps), storage in bytes. 10 Gbps ≈ 1.25 GB/s.

> **From your work** — Use real scale when you can: the GreenStitch platform held 11.6M emission records for 96 companies and 15.6K suppliers in a 187 GB PostgreSQL database, with an 82M-row partitioned summary table. That's a good anchor for "how far does one Postgres go?": comfortably that far with partitioning and the right composite index.

> **Remember this** — Per day ÷ 100,000 = per second; × 3 for peak. Say assumptions, round hard, and end every number with a decision. Memory is fast, disks are slower, networks are slowest.

## Say it

> **30 seconds** — I estimate only what changes a decision: peak requests per second, the read/write ratio, storage per year and bandwidth. I use a day as 10⁵ seconds, so a million a day is about 12 a second, and I multiply by three for peak. Then I say what the number means, like "40,000 reads a second at 40:1 read-heavy means the timeline must be precomputed and cached".

> **2 minutes** — I state assumptions first: daily active users, actions per user, payload sizes and retention. Then average QPS is daily actions divided by 10⁵, and peak is about three times that. Storage is items per day times size times retention, times three if I'm counting replicas, and that tells me whether one database node works or I need partitioning, and whether large blobs belong in object storage. Bandwidth is peak QPS times payload, which usually tells me whether I need a CDN. For caches I take roughly 20% of the daily hot read set. I keep a few capacity figures in mind: an app server does thousands of requests a second, a Postgres primary maybe ten thousand simple writes a second, a Redis shard around a hundred thousand operations, a Kafka partition around 10 MB/s. I round aggressively and always end with a one-line conclusion that drives the design.

## Practice

<details class="q"><summary>Estimate the storage for a photo-sharing app with 50M DAU where 10% of users upload two photos a day.</summary>

Uploads: 50M × 10% × 2 = 10M photos a day. At ~2 MB each (plus ~100 KB of thumbnails and metadata) that's ~20 TB a day, **~7 PB a year**. Metadata (1 KB per photo) is only 10 GB a day, ~4 TB a year. Conclusion: photos go to object storage with lifecycle tiers and a CDN; metadata fits a partitioned database easily. Store a few resized versions rather than resizing on every read.
</details>

<details class="q"><summary>Your API serves 5,000 requests/s at a p99 of 400 ms, and each request holds a DB connection for its whole duration. How many connections do you need?</summary>

Little's law: concurrency = throughput × latency. 5,000 × 0.4 s = 2,000 concurrent requests at the tail. That's far more connections than one Postgres should hold (a few hundred is typical). So the design must change: hold the connection only for the query (not the whole request), cut latency, add a pooler like PgBouncer in transaction mode, or move reads to replicas and caches. This is also why HikariCP was cut from 50 to 20 per pod: many pods × a large pool exceeds what the database can serve efficiently.
</details>

<details class="q"><summary>The interviewer says your estimate is wrong by 10×. What do you do?</summary>

Thank them, ask which assumption is off, and recompute out loud. Then say what changes: "At 10× the writes, a single primary won't hold, so I'd partition by user ID from the start." The estimate exists to drive decisions, so show that the design responds to it. Don't argue about the number.
</details>

<details class="q"><summary>A notification service sends 2 billion pushes a day. How many per second at peak, and what does that tell you?</summary>

2 × 10⁹ ÷ 10⁵ = 20,000 a second on average. Notifications are bursty (a breaking-news alert goes to everyone at once), so plan for 5–10× peaks: 100,000–200,000 a second. Conclusion: sending must be asynchronous through a queue with many parallel workers, rate-limited per provider (APNs, FCM), and the API that accepts notification requests must answer immediately rather than wait for delivery.
</details>

<details class="q"><summary>Estimate how much memory a cache needs for user profiles: 100M users, 30M active daily, 2 KB per profile.</summary>

Caching every profile: 100M × 2 KB = 200 GB, possible across a few Redis nodes but wasteful. Caching the daily active set: 30M × 2 KB = 60 GB. With the 80/20 rule, the hottest 20% of actives (6M × 2 KB = 12 GB) serve most reads. So something like 15–60 GB depending on the hit rate you want: one or two large Redis nodes, or a small cluster with replicas. Then mention TTLs and eviction (LRU) so the cache holds what's actually hot.
</details>

## Traps

- Spending ten minutes on arithmetic. Three to five minutes is plenty.
- Precision theatre: "11,574.07 requests per second". Say "about 12k".
- Forgetting peak. Systems fail at peak, not average.
- Mixing bits and bytes. Network speeds are in bits (Gbps); storage in bytes.
- Estimating without concluding. Every number should end in a design decision.
