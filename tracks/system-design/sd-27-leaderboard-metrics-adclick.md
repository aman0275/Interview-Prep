# Design a leaderboard / top-K, a metrics monitoring system, and an ad-click aggregator
<!-- day: 17 | short: Leaderboard, metrics, ads -->

Three designs that are really one skill: **counting and ranking huge streams of events**, fast enough to be useful and accurate enough to be trusted. The **leaderboard** is real-time ranking. **Monitoring** is time-series storage and alerting. **Ad clicks** are exactly-once aggregation where the numbers turn into invoices.

**Patterns:** stream processing · counting at scale · hot keys · approximate data structures · reconciliation.

## The story: three ways counting goes wrong

- **The leaderboard:** a game launches a weekend tournament. The ranking page runs `SELECT … ORDER BY score DESC` over 50 million rows on every refresh. By Saturday noon the database is at 100% CPU and nobody can even submit a score.
- **The dashboard:** an engineer adds `customer_id` as a label on a request metric "to make debugging easier". Overnight the number of time series jumps from thousands to millions, the monitoring cluster runs out of memory, and the team is blind during the next incident.
- **The invoice:** an ad platform counts clicks by the minute they *arrive*. After a two-hour pipeline outage, the backlog is replayed and the clicks land in the wrong hours. Advertisers' bills differ from their own logs, and finance spends a week explaining why.

Each part of this module fixes one of these stories.

> **In the wild** — Prometheus was created at SoundCloud in 2012, inspired by Google's internal Borgmon monitoring system, and became the second project to graduate in the Cloud Native Computing Foundation after Kubernetes. Facebook's Gorilla paper (2015) described the time-series compression trick (store the change of the change in timestamps, and XOR successive values) that cut samples to under 2 bytes each and is now used by most time-series databases.

## Part A. Real-time leaderboard and top-K

### Phase 1. Understand
- A game with 50M daily players; scores update when a match ends.
- Show the global top 100, a player's own rank, and the players around them.
- Updates visible within a second or two; daily and monthly boards; reset each period.

### Phase 3. Design: the sorted set

> **Bad** — **`ORDER BY score` per request.** Sorts tens of millions of rows for every page view: the tournament story.

> **Good** — **An index on score in the database** and `COUNT(*) WHERE score > mine` for rank. Top 100 becomes cheap, but a player's rank still counts millions of rows, and score updates contend on the index.

> **Great** — **A Redis sorted set per period** (a skip list plus a hash): `ZINCRBY board:2026-12 25 player42` is O(log n); `ZREVRANGE board 0 99` gives the top 100; `ZREVRANK board player42` gives a rank in O(log n). 50M members is about 5 GB: one node, tens of thousands of updates a second. The database (scores per match, recorded idempotently) stays the source of truth; the sorted set is a rebuildable index.

```flow
title: Leaderboard
g: Game servers [client]
api: Score svc
db: Match results DB [db]
k: Score events [queue]
r: Redis sorted sets\nper period [cache]
rd: Leaderboard API
u: Players [client]
g -> api : match ended
api -> db : record (idempotent)
api --> k
k --> r : ZINCRBY
u -> rd : top 100, my rank
rd -> r
```

### Phase 4. Deepen: scaling beyond one node
- **Top-K only:** shard players across N sorted sets by `hash(player)`; each shard returns its top 100 and a merger combines them (the global top 100 must be inside the union of every shard's top 100).
- **Exact rank at huge scale:** shard by **score range** instead (0–1,000, 1,000–5,000, …); a player's rank is their rank within their shard plus the sizes of all higher shards. Rebalance ranges as scores drift.
- **Approximate rank** is often enough below the top: "top 12%" from a histogram of score buckets is cheap, and nobody checks exactness at rank 4,821,337.
- **Ties:** encode a tie-breaker into the score (for example `score × 10^10 + (MAX_TS − achieved_at)`) so earlier achievers rank first.

### Top-K over a stream (trending items)
- "Top 100 most-viewed videos in the last hour" across billions of events: exact counts per item are expensive.
- **Count-min sketch + heap:** approximate counts in fixed memory, with a min-heap of the current top K, computed per partition and merged.
- Or exact counts with **windowed aggregation** in Flink (tumbling one-minute windows, rolled up), when the key space is manageable.

## Part B. Metrics monitoring and alerting (Prometheus / Datadog)

### Phase 1. Understand
- Collect metrics (counters, gauges, histograms) from 100K hosts and services: **10M active time series**, **~1M samples a second**.
- Dashboards querying the last hour up to a year; alerts within a minute of a condition.
- Retention: raw for 15 days, downsampled for a year or more.

### Phase 2. Shape: the data model
- A **time series** is a metric name plus labels: `http_requests_total{service="orders", status="500", region="eu"}`, a stream of `(timestamp, value)`.
- **Cardinality** (the number of unique label combinations) is the cost driver. Labels like `user_id` explode it: never put unbounded values in labels. That's the dashboard story.

### Phase 3. Design

```flow
title: Metrics pipeline
s: Services\n/metrics endpoint [client]
c: Collectors\n(scrape or push) [worker]
k: Ingest stream [queue]
w: TSDB ingesters\n(sharded by series) [worker]
t: Time-series DB\nhot blocks [db]
o: Object storage\ncompacted blocks [store]
q: Query service
a: Alert evaluator
n: Pager / Slack [ext]
d: Dashboards [client]
s -> c : scrape every 15 s
c -> k
k -> w
w -> t
t -> o : compact, downsample
d -> q
q -> t
q -> o
a -> q : rule every 30 s
a -> n : firing
```

### Phase 4. Deepen
- **Pull vs push:** pull (Prometheus scrapes `/metrics`) makes dead targets obvious (the scrape fails) and controls load; push suits short-lived jobs and serverless (via a gateway or agent). Large systems run agents that scrape locally and push upstream.
- **Storage:** append samples per series into in-memory chunks with a write-ahead log, then flush immutable blocks. **Delta-of-delta timestamps and XOR-compressed floats** (Gorilla) shrink samples to ~1.4 bytes each.
- **Sharding:** by series hash across ingesters, replicated 3× for availability; queries fan out and merge.
- **Downsampling:** 5-minute and 1-hour rollups (min, max, sum, count) for long ranges; raw data expires.
- **Alerting:** rules are queries evaluated on a schedule (`rate(errors[5m]) / rate(requests[5m]) > 0.02 for 5m`); the `for` clause avoids flapping. An alert manager deduplicates, groups and routes, with silences for maintenance.
- **Meta-monitoring:** the monitoring system is watched by something independent, and **"no data" alerts too** (a dead-man's switch).
- **Logs and traces** complete the "three pillars": logs (Loki, Elasticsearch), traces (OpenTelemetry → Tempo or Jaeger), linked by a trace ID in every log line, with exemplars linking a latency spike to a concrete trace.

## Part C. Ad-click event aggregation

### Phase 1. Understand
- 1B ad clicks a day (~12K a second on average, 50K at peak). Advertisers pay per click.
- Aggregate clicks per ad per minute for dashboards and billing; query the last N minutes with filters (country, device).
- **Accuracy is money:** no double counting, no lost clicks; late events handled.
- Filter fraud and bot clicks.

### Phase 3. Design

```flow
title: Ad-click aggregation (streaming + reconciliation)
cl: Click redirect\nservice [client]
k: Raw clicks topic\n(retained 7 days) [queue]
f: Stream aggregator\n(Flink, event-time windows) [worker]
k2: Aggregates topic [queue]
olap: OLAP store\n(per-minute counts) [db]
q: Query + billing API
raw: Raw archive\n(S3 / lakehouse) [store]
b: Daily batch recount [worker]
cl -> k : click event (click_id)
k -> f
f -> k2
k2 -> olap
q -> olap
k --> raw
raw --> b
b --> olap : reconcile
```

### Phase 4. Deepen

#### Counting by the right clock (the invoice story)

> **Bad** — **Count by arrival time (processing time).** A 10:59 click arriving at 11:02 lands in the wrong minute, and replaying after an outage gives different numbers each time.

> **Good** — **Count by event time** (when the click happened), stored with each event. Now numbers are replayable, but when is "10:59" finished? Late events keep arriving.

> **Great** — **Event time + watermarks + allowed lateness + reconciliation.** Watermarks decide when a minute is complete; late events within, say, 5 minutes still update their window; later stragglers go to a correction path. Flink checkpoints state and Kafka offsets together and writes **idempotent upserts** by `(ad_id, minute)`. Clicks are deduplicated by `click_id`. And raw events are archived so a **daily batch recount** is the billing truth, compared with the stream and alerting on drift.

#### Other points
- **Capture:** the click hits a redirect service that logs the event (unique `click_id`, signed impression token, timestamp) asynchronously to a durable topic, then redirects. The redirect stays fast.
- **Hot ads:** a viral ad sends most events to one key. Pre-aggregate locally before the shuffle, or split the key into sub-keys (`ad42#0…#9`) and sum later.
- **Fraud:** rules in the stream (click rate per IP or device, impossible timing); flagged clicks are excluded from billing but kept for audit.
- **Query store:** an OLAP database (ClickHouse, Druid, Pinot) built for fast aggregations over time-partitioned data with filters.

> **Analogy** — A shop counting the day's takings. The till gives a running total (the stream), but at closing time someone counts the cash in the drawer (the batch recount). If the two differ, the drawer wins, and you investigate the till.

> **From your work** — Your supplier scorecard is a small leaderboard: after an answer is saved and the transaction commits, an `AFTER_COMMIT` async listener recomputes overall and bucket ranks for a company and period with one set-based CTE query, under a `ReentrantLock` keyed `company:period`. Raise its limits yourself: the lock only serialises within one pod (across pods use a Postgres advisory lock or a queue keyed by company and period), and recomputing every rank per answer should become a debounced or incremental refresh as volume grows. At very high write rates, that's when a sorted set replaces SQL ranking.
>
> You also owned production on-call and RCA backed by Micrometer/Prometheus metrics, failure counters and Grafana dashboards, which is the user's side of Part B. Your best RCA story is a monitoring lesson too: February energy data vanished while the upload said Completed, because a client turned failures into an empty list, a null factor was skipped with no failure reason, and zero rows plus zero failures counted as SUCCESS. The fix was to record a failure reason at every skip. In a design round, say it as a principle: **absence of errors is not evidence of success**; alert on "zero rows processed" and on missing data, not only on error counts.

> **Remember this** — Leaderboard: Redis sorted sets per period, database as truth, shard by player for top-K or by score range for exact rank, tie-breaker in the score. Metrics: bounded label cardinality, compressed chunks + WAL, downsampling, alerts with `for`, monitor the monitor. Ad clicks: event time, watermarks, dedupe by click ID, idempotent sinks, daily recount as truth.

## Say it

> **30 seconds (leaderboard)** — Scores are recorded in the database idempotently per match, and a stream updates Redis sorted sets per period with ZINCRBY; top-N and a player's rank are O(log n) reads. One sorted set handles tens of millions of players; beyond that, shard by player for top-K with a merge, or by score range for exact ranks, and use histograms for approximate ranks deep in the list.

> **30 seconds (metrics)** — Agents scrape services and push samples into a stream; ingesters shard by series hash and write compressed chunks with a WAL into a time-series database, then compact and downsample blocks into object storage. Queries fan out and merge. Alert rules run on a schedule with a "for" duration, and an alert manager dedupes and routes. Control label cardinality and monitor the monitor.

> **30 seconds (ad clicks)** — The redirect service logs each click with a unique ID to Kafka. Flink aggregates per ad per minute by event time with watermarks and allowed lateness, deduplicates by click ID, and writes idempotent upserts to an OLAP store with checkpointed exactly-once. Raw events are archived, and a daily batch recount reconciles with the stream and is the billing truth. Hot ads are split into sub-keys.

## Practice

<details class="q"><summary>Why aggregate by event time rather than processing time for ad clicks?</summary>

Clicks can arrive late (mobile offline, retries, pipeline lag). By processing time, a click from 10:59 arriving at 11:02 would be counted in the wrong minute, and replaying data after an outage would produce different numbers. Event time with watermarks gives deterministic, replayable results, which billing needs.
</details>

<details class="q"><summary>Someone adds `customer_id` as a label to a request metric. What happens?</summary>

Every customer creates a new time series per metric and label combination. With 1M customers, the series count explodes, ingesters run out of memory, queries slow down, and costs jump. Use bounded labels (endpoint, status class, region) and put per-customer detail in logs or traces, or in an analytics store.
</details>

<details class="q"><summary>How do you rank 500M players exactly?</summary>

Shard by score range so each shard is a sorted set of manageable size. A player's global rank = their rank within their shard + the total count of all shards with higher score ranges (cached counts). Rebalance ranges when shards grow uneven. If exactness isn't required below the top, keep an exact top-K and give approximate percentile ranks from a score histogram.
</details>

<details class="q"><summary>Your service's error-rate alert never fired, but customers saw nothing for an hour. How could that happen, and what alert was missing?</summary>

If the service stopped receiving traffic (a broken load balancer route, a dead upstream, a deploy that never registered), there are no requests and therefore no errors: the error *rate* is undefined or zero. Missing alerts: a traffic-volume alert ("requests below X% of the usual for this hour"), an "absent data" alert for the metric itself, and an external synthetic check that exercises the user path. It's the same lesson as the February energy data story: no errors is not success.
</details>

<details class="q"><summary>The tournament resets monthly. How do you handle the reset without downtime?</summary>

Use a new key per period (`board:2026-12`, `board:2027-01`) rather than clearing one key. Score events carry their period (by event time), so late events from December still go to December's board. The API switches to the new key at the boundary; the old one is kept read-only for "last month's winners", then archived to the database and expired with a TTL.
</details>

## Traps

- Leaderboard: `SELECT … ORDER BY score LIMIT` on every request at scale; no tie-break.
- Metrics: unbounded label cardinality; only alerting on errors, never on missing data.
- Ad clicks: processing-time windows, no dedupe by click ID, no reconciliation path for billing.
