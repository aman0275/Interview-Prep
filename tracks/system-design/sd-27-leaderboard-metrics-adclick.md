# Design a leaderboard / top-K, a metrics monitoring system, and an ad-click aggregator
<!-- day: 14 | short: Leaderboard, metrics, ads -->

Three designs that are really one skill: **counting and ranking huge streams of events**, fast enough to be useful and accurate enough to be trusted. The leaderboard is about real-time ranking; monitoring is about time-series storage and alerting; ad clicks are about exactly-once aggregation where the numbers turn into money. **Patterns:** stream processing, counting at scale, hot keys, approximate data structures, reconciliation.

## Part A: real-time leaderboard and top-K

### 1. Requirements
- A game with 50M daily players; scores update when a match ends.
- Show the global top 100, a player's own rank, and the players around them.
- Updates visible within a second or two; monthly and daily boards; reset each period.

### 2. The core tool: a sorted set
- Redis **sorted sets** keep members ordered by score in a skip list plus a hash: `ZINCRBY board:2026-12 25 player42` is O(log n); `ZREVRANGE board 0 99` gives the top 100; `ZREVRANK board player42` gives a rank in O(log n).
- One sorted set of 50M members is about 5 GB of memory: fits on one node, and handles tens of thousands of updates per second.
- Durability: the database (scores per match) is the source of truth; the sorted set is a rebuildable index (replay from the DB or the event stream).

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

### 3. Scaling beyond one node
- **Top-K only:** shard players across N sorted sets by `hash(player)`; each shard returns its top 100 and a merger combines them (the global top 100 must be inside the union of each shard's top 100).
- **Exact rank at huge scale:** shard by **score range** instead (0–1,000, 1,000–5,000, …); a player's rank is their rank within their shard plus the sizes of all higher shards. Rebalance the ranges as scores drift.
- **Approximate rank** is often enough below the top: "top 12%" from a histogram of score buckets is cheap and nobody checks exactness at rank 4,821,337.
- **Ties:** encode a tie-breaker in the score (e.g. `score × 10^10 + (MAX_TS − achieved_at)`) so earlier achievers rank first.

### 4. Top-K over a stream (trending items)
- "Top 100 most-viewed videos in the last hour" across billions of events: exact counts per item are expensive.
- **Count-min sketch + heap:** approximate counts in fixed memory, keeping a min-heap of the current top K. Computed per partition, then merged.
- Or exact counts with **windowed aggregation** in Flink (tumbling 1-minute windows, then roll up), if the key space is manageable.

## Part B: metrics monitoring and alerting (Prometheus / Datadog)

### 1. Requirements
- Collect metrics (counters, gauges, histograms) from 100K hosts and services; 10M active time series; ~1M samples per second.
- Dashboards with queries over the last hour to a year; alerting within a minute of a condition.
- Retention: raw for 15 days, downsampled for a year or more.

### 2. Data model
- A **time series** is identified by a metric name plus labels: `http_requests_total{service="orders", status="500", region="eu"}`. Each series is a stream of `(timestamp, value)`.
- **Cardinality** (the number of unique label combinations) is the cost driver. Labels such as `user_id` explode it: never put unbounded values in labels.

### 3. Architecture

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

### 4. Key design points
- **Pull vs push:** pull (Prometheus scrapes `/metrics`) makes it easy to detect dead targets (scrape failed) and control load; push suits short-lived jobs and serverless (via a gateway or an agent). Large systems use agents that scrape locally and push upstream.
- **Storage:** time-series databases append samples per series into in-memory chunks, write a write-ahead log, then flush immutable blocks. **Delta-of-delta timestamps and XOR-compressed floats** (the Gorilla technique) shrink samples to ~1.4 bytes each.
- **Sharding:** by series hash across ingesters, replicated 3× for availability; queries fan out and merge.
- **Downsampling:** 5-minute and 1-hour rollups (min, max, sum, count) for long ranges; raw data expires.
- **Alerting:** rules are queries evaluated on a schedule (`rate(errors[5m]) / rate(requests[5m]) > 0.02 for 5m`); the `for` clause avoids flapping. An alert manager deduplicates, groups and routes notifications, with silences for maintenance.
- **Meta-monitoring:** the monitoring system must be monitored by something independent; "no data" must alert too (a dead-man's switch).

### 5. Logs and traces
- Logs (Loki, Elasticsearch) and traces (OpenTelemetry → Tempo or Jaeger) complete the "three pillars". Link them with a trace ID in every log line, and exemplars that link a latency spike in a histogram to a concrete trace.

## Part C: ad-click event aggregation

### 1. Requirements
- 1B ad clicks/day (~12K/s average, 50K/s peak). Advertisers are billed per click.
- Aggregate clicks per ad per minute for dashboards and billing; query the last N minutes with filters (country, device).
- **Accuracy matters:** counts are money. No double counting, no lost clicks; late events must be handled.
- Fraud and bot clicks filtered.

### 2. Architecture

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

### 3. Key design points
- **Capture:** the click hits a redirect service that logs the event (with a unique `click_id`, signed impression token, timestamp) and redirects to the advertiser. Logging is async to a durable topic so the redirect stays fast.
- **Event time, not processing time:** aggregate by when the click happened. Use **watermarks** to decide when a minute is complete, and allow late events (e.g. up to 5 minutes) to update the window; later stragglers go to a correction path.
- **Exactly-once aggregation:** Flink checkpoints its state and Kafka offsets together; the sink is idempotent (upsert by `(ad_id, minute)`) or transactional. Deduplicate retried clicks by `click_id` within a window.
- **Hot ads:** a viral ad sends most events to one key. Pre-aggregate locally (combine before shuffle) or split the key into sub-keys (`ad42#0…#9`) and sum later.
- **Lambda-style safety net:** keep raw events in object storage and run a **daily batch recount** that is the billing truth; compare it with streaming results and alert on drift. This is reconciliation again, the same idea as in payments.
- **Fraud:** filter by rules (click rate per IP or device, impossible timing) in the stream; flagged clicks are excluded from billing but retained for audit.
- **Query store:** an OLAP database (ClickHouse, Druid, Pinot) built for fast aggregations over time-partitioned data with filters.

> **From your work** — Your supplier scorecard is a small leaderboard: after an answer is saved and the transaction commits, an `AFTER_COMMIT` async listener recomputes overall and bucket ranks for a company and period with one set-based CTE query, under a `ReentrantLock` keyed `company:period`. Raise its limits yourself: the lock only serialises within one pod (across pods use a Postgres advisory lock or a queue keyed by company and period), and recomputing every rank per answer should become a debounced or incremental refresh as volume grows. At very high write rates, that's when a sorted set replaces SQL ranking.
>
> You also owned production on-call and RCA backed by Micrometer/Prometheus metrics, failure counters and Grafana dashboards, which is the user's side of Part B. Your best RCA story is a monitoring lesson too: February energy data vanished while the upload said Completed, because a client turned failures into an empty list, a null factor was skipped with no failure reason, and zero rows plus zero failures counted as SUCCESS. The fix was to record a failure reason at every skip. In a design round, say it as a principle: **absence of errors is not evidence of success**; alert on "zero rows processed" and on missing data, not only on error counts.

## Say it

> **30 seconds (leaderboard)** — Scores are recorded in the database idempotently per match, and a stream updates Redis sorted sets per period with ZINCRBY; top-N and a player's rank are O(log n) reads. One sorted set handles tens of millions of players; beyond that, shard by player for top-K with a merge, or by score range for exact ranks, and use histograms for approximate ranks deep in the list.

> **30 seconds (metrics)** — Agents scrape services and push samples into a stream; ingesters shard by series hash and write compressed chunks with a WAL into a time-series database, then compact and downsample blocks into object storage. Queries fan out and merge. Alert rules run on a schedule with a "for" duration, and an alert manager dedupes and routes. Control label cardinality and monitor the monitor.

> **30 seconds (ad clicks)** — The redirect service logs each click with a unique ID to Kafka. Flink aggregates per ad per minute by event time with watermarks and allowed lateness, deduplicates by click ID, and writes idempotent upserts to an OLAP store with checkpointed exactly-once. Raw events are archived, and a daily batch recount reconciles with the stream and is the billing truth. Hot ads are split into sub-keys.

## Follow-up questions

<details class="q"><summary>Why aggregate by event time rather than processing time for ad clicks?</summary>

Clicks can arrive late (mobile offline, retries, pipeline lag). By processing time, a click from 10:59 arriving at 11:02 would be counted in the wrong minute, and replaying data after an outage would produce different numbers. Event time with watermarks gives deterministic, replayable results, which billing needs.
</details>

<details class="q"><summary>Someone adds `customer_id` as a label to a request metric. What happens?</summary>

Every customer creates a new time series per metric and label combination. With 1M customers, series count explodes, ingesters run out of memory, queries slow down, and costs jump. Use bounded labels (endpoint, status class, region) and put per-customer detail in logs or traces, or in an analytics store.
</details>

<details class="q"><summary>How do you rank 500M players exactly?</summary>

Shard by score range so each shard is a sorted set of manageable size. A player's global rank = their rank within their shard + the total count of all shards with higher score ranges (cached counts). Rebalance ranges when shards grow uneven. If exactness isn't required below the top, keep exact top-K and give approximate percentile ranks from a score histogram.
</details>

## Traps

- Leaderboard: `SELECT … ORDER BY score LIMIT` on every request at scale; no tie-break.
- Metrics: unbounded label cardinality; only alerting on errors, never on missing data.
- Ad clicks: processing-time windows, no dedupe by click ID, no reconciliation path for billing.
