# Data pipelines: batch, streaming, CDC, lakes and warehouses
<!-- day: 9 | short: Data pipelines -->

Every product has two lives. One serves users: posts, likes, payments, millisecond by millisecond. The other **learns from** users: dashboards, reports, billing totals, trending lists, recommendations, ML training. This module is about the second life: how data moves out of the systems that serve users and into the systems that analyse it.

It's the backbone of questions like "design an analytics platform", "design an ad-click aggregator" or "design a metrics system". We'll follow Shelfie's analytics as they grow up, one pain at a time.

## Step 1. The analyst who slowed down production

### The situation
An analyst runs "total likes per country per week for the last year" on Shelfie's production Postgres. It scans 400 million rows for twenty minutes. Meanwhile, feed requests time out, because the database's disk and memory are busy serving one giant query.

### Why it happened
The production database is built for **OLTP**: many tiny reads and writes of individual rows. The analyst needs **OLAP**: a few huge queries that scan millions of rows but only a handful of columns. They want opposite things from storage.

| | OLTP (operational) | OLAP (analytical) |
|---|---|---|
| Workload | Many small reads and writes of individual records | Few large queries scanning millions to billions of rows |
| Storage layout | Row-oriented | **Column-oriented** (read only the needed columns, compress well) |
| Latency | Milliseconds | Seconds to minutes |
| Examples | Postgres, MySQL, DynamoDB | BigQuery, Snowflake, Redshift, ClickHouse, Druid, Pinot |
| Users | The application | Analysts, dashboards, ML |

> **Analogy** — A row store is a filing cabinet of complete customer folders: perfect for "pull out Mrs Patel's file". A column store is a set of ledgers, one per field: one book of all countries, one of all dates, one of all like counts. To total likes by country, you only open two books, and each book is tightly packed.

> **Rule of thumb** — Never run heavy analytics on the production OLTP database. Copy the data out into a columnar store or a lake, and query it there.

## Step 2. Copying data out: batch processing

The first fix is a nightly job: export yesterday's data, load it into a warehouse, run the reports there. That's **batch processing**: process a bounded chunk of data all at once.

### MapReduce, the idea behind batch
Split the input across many workers. Each worker **maps** its records into key-value pairs (`country → 1 like`). A **shuffle** sends all values for the same key to the same worker. That worker **reduces** them to a result (`India → 3.2M likes`). If a worker dies, just rerun its piece.

Spark took the same idea, kept data in memory between steps, and allowed multi-step pipelines, which made it much faster than the original Hadoop MapReduce.

> **In the wild** — Google described MapReduce in a 2004 paper about processing the web on thousands of cheap machines, and Hadoop brought the idea to everyone else. Today most batch work is SQL in a warehouse or Spark jobs, but they still follow the same map, shuffle, reduce shape.

## Step 3. "We want it live": stream processing

### The situation
Marketing wants a live dashboard of sign-ups per minute during a TV ad. Yesterday's numbers aren't useful; they need numbers from ten seconds ago.

**Stream processing** handles an endless flow of events as they arrive, updating results continuously.

| | Batch | Stream |
|---|---|---|
| Input | A bounded data set (yesterday's logs) | An unbounded flow of events |
| Latency | Minutes to hours | Milliseconds to seconds |
| Correctness | Simple: all the data is there | Harder: late and out-of-order events, state, exactly-once |
| Reprocessing | Rerun the job | Replay the log from an offset |
| Tools | Spark, Hadoop MapReduce, dbt, SQL in the warehouse | Flink, Kafka Streams, Spark Structured Streaming, Kinesis Data Analytics |
| Use | Reports, billing reconciliation, model training, backfills | Fraud detection, live dashboards, alerting, real-time recommendations |

### The four ideas that make streaming correct
1. **Windows.** You can't total "all events ever", so you total per window: **tumbling** (fixed, non-overlapping: every minute), **sliding** (overlapping: the last 5 minutes, every minute), **session** (a window closes after a gap of inactivity).
2. **Event time, not arrival time.** A phone in airplane mode sends a sign-up event two hours late. It belongs in the minute it *happened*, not the minute it arrived.
3. **Watermarks.** The processor's estimate that "all events up to time T have probably arrived". When the watermark passes the end of a window, the window is closed and emitted. Events arriving later are dropped, sent to a side output, or used to correct the result.
4. **State and exactly-once.** Running counts are state. Flink checkpoints state to durable storage so a crash doesn't lose or double-count it; with transactional or idempotent sinks, results are exactly-once. Kafka Streams does the same with Kafka transactions.

> **Analogy** — A watermark is the moment a teacher stops accepting homework for Monday. A few stragglers will still turn up late; the teacher decides whether to mark them anyway, mark them separately, or ignore them. Wait too long and grades come out late; close too early and you miss work.

```flow
title: Streaming aggregation pipeline
src: Click events [client]
k: Kafka\npartitioned by ad_id [queue]
f: Flink job\n1-min tumbling windows,\nwatermarks [worker]
olap: OLAP store\n(ClickHouse / Druid) [db]
dash: Dashboards / API
lake: Raw archive (S3) [store]
src -> k
k -> f
f -> olap : per-minute aggregates
olap -> dash
k --> lake : raw events
```

> **In the wild** — LinkedIn built Kafka to carry its activity data (page views, clicks) as streams to many consumers, instead of building a separate pipeline for every pair of systems. That "one durable log, many readers" idea is now the centre of most data platforms.

## Step 4. Keeping copies in sync: change data capture

### The situation
Shelfie's search index and warehouse must reflect every change to the posts table. The first attempt: the app writes to Postgres **and** publishes to Kafka. One day the Kafka publish fails after the database commit; a week later the search index is missing thousands of posts, and nobody knows which. That's the **dual-write problem**: two writes, no shared transaction, so they drift apart.

### The fix
**Change data capture (CDC)** reads the database's own transaction log (Postgres WAL, MySQL binlog) and turns every insert, update and delete into an event. Since the log *is* the database's record of what committed, nothing can be missed or invented.

```flow
title: CDC keeps derived systems in sync
app: App
pg: Postgres [db]
dz: Debezium\n(reads WAL) [worker]
k: Kafka [queue]
es: Search index [db]
dw: Warehouse [db]
c: Cache invalidation [cache]
app -> pg : writes
pg --> dz : WAL
dz --> k : row-change events
k --> es, dw, c
```

- Tools: Debezium (Kafka Connect), AWS DMS, DynamoDB Streams, MongoDB change streams.
- **Outbox vs CDC:** the outbox publishes *business events you design* ("OrderPlaced"); raw CDC publishes *table changes*, which ties consumers to your schema. A common combination is CDC on the outbox table: you get designed events with log-level reliability.
- Watch for: schema changes, the initial snapshot of very large tables, and replication-slot growth in Postgres if the consumer stops (the disk can fill up).

## Step 5. Where the data lives: lakes, warehouses and lakehouses

- **ETL:** extract, transform in a separate engine, then load into the warehouse.
- **ELT:** extract and load raw data first, then transform *inside* the warehouse with SQL (dbt). The modern default, because warehouses are cheap and powerful.

| Layer | What it is | Format | Examples |
|---|---|---|---|
| **Data lake** | Cheap object storage holding raw data of any shape | Files (Parquet, JSON, CSV) | S3 + Glue catalogue + Athena |
| **Data warehouse** | Structured, curated, fast SQL analytics | Managed columnar | Snowflake, BigQuery, Redshift |
| **Lakehouse** | Warehouse features (ACID tables, schema evolution, time travel) on lake storage | Open table formats over Parquet | Apache Iceberg, Delta Lake, Hudi |

- **Parquet** (columnar, compressed, with per-column statistics) is the standard file format. Partition data by date in the path (`dt=2026-12-09/`) so queries skip whole folders.
- **Medallion layers:** bronze (raw), silver (cleaned and joined), gold (business-ready aggregates).

> **Analogy** — The lake is a warehouse full of unopened delivery boxes: cheap, everything kept, but you have to dig. The warehouse (in the data sense) is a shop floor with everything unpacked, labelled and shelved: fast to find, more effort to maintain. A lakehouse puts shelving and labels directly into the cheap storage.

> **In the wild** — Apache Iceberg began at Netflix, whose analysts were struggling with huge tables stored as plain files on S3; Iceberg added table-level metadata, safe concurrent writes and time travel on top. It's now one of the main open lakehouse formats.

## Step 6. One pipeline or two? Lambda vs Kappa

With both batch and streaming in play, how do you combine them?

| | Lambda | Kappa |
|---|---|---|
| Idea | Two paths: a **batch layer** recomputes accurate results from all data; a **speed layer** gives quick approximate results; a serving layer merges them | One streaming path; to reprocess, replay the log through a new version of the job |
| Pros | The batch layer corrects streaming errors | One codebase, simpler operations |
| Cons | Two codebases computing the same thing | Needs long log retention (or tiered storage) and a capable stream processor |
| Today | Still used for billing-grade accuracy (stream for dashboards, nightly batch for invoices) | The default for new systems built on Flink/Kafka |

> **In the wild** — Nathan Marz named the Lambda architecture; Jay Kreps (a Kafka co-creator) later questioned it in an essay arguing that a replayable log plus a good stream processor makes the second path unnecessary, which became known as Kappa. You can mention both names; the trade-off is what matters.

## The whole platform

```flow
title: From operational data to analytics and ML
apps: Services [client]
db: OLTP databases [db]
ev: Event stream (Kafka) [queue]
cdc: CDC [worker]
lake: Lake (S3, Iceberg) [store]
str: Stream processing [worker]
wh: Warehouse / OLAP [db]
bi: BI dashboards
ml: ML training
rt: Real-time features / alerts
apps --> ev : events
db --> cdc
cdc --> ev
ev --> lake
ev --> str
str --> rt
lake --> wh : ELT (dbt)
wh --> bi
lake --> ml
```

> **From your work** — Your Prophet forecasting and anomaly-detection system is a batch analytics pipeline over operational data: a daily cron recomputes forecasts and anomaly bands per plant, with idempotent recompute that replays analysts' overrides. The nexus KPI generation ran on a scheduled EventBridge job. And the audit sign-off snapshots (freezing data into `audit_carbon_summary`) are a materialised, point-in-time analytical copy. Use these for "batch vs streaming: when would you choose batch?"

> **Remember this** — Keep analytics off production. Batch when hours-old and exact is fine; streaming when seconds matter, with event-time windows and watermarks. CDC instead of dual writes. Raw data in a lake (Parquet, Iceberg), curated data in a warehouse. Stream for dashboards, batch to reconcile anything billed.

## Say it

> **30 seconds** — I keep analytics off the operational database: CDC or events move data into a lake and a columnar warehouse or OLAP store. I use batch when results can be hours old and must be exact, like billing, and streaming with Flink or Kafka Streams when they must be seconds old, like dashboards and fraud alerts, handling late events with event-time windows and watermarks.

> **2 minutes** — Operational stores are row-oriented and serve small transactions; analytics needs columnar stores that scan billions of rows. To move data I prefer CDC from the transaction log, or an outbox, so there are no dual writes. Raw data lands in object storage in Parquet, organised as Iceberg or Delta tables, and gets transformed with ELT in the warehouse. For freshness I choose between batch, which is simple and exact, and streaming, which needs windows, watermarks, state checkpoints and idempotent sinks for exactly-once results. Lambda architecture runs both paths and merges them; Kappa runs one streaming path and reprocesses by replaying the log, which is the modern default. A common compromise is streaming for live dashboards and a nightly batch reconciliation for anything billed.

## Practice

<details class="q"><summary>Product wants a dashboard of orders per minute by region, updated within 10 seconds. The orders table is in Postgres.</summary>

Don't query Postgres every few seconds. Stream order events (outbox or CDC via Debezium into Kafka), aggregate in Flink or Kafka Streams with one-minute tumbling windows by region on event time, with a watermark allowing a few seconds of lateness, and write results to a fast store (Redis for the latest minutes, or ClickHouse/Druid for history). The dashboard reads the aggregate store. A nightly batch job reconciles totals against Postgres.
</details>

<details class="q"><summary>A streaming job's counts are slightly off compared with the nightly batch. Why might that be?</summary>

Late events dropped after the watermark; duplicates from at-least-once delivery without idempotent sinks; processing-time instead of event-time windows; restarts that replayed events without exactly-once state; time-zone boundaries. Fixes: event-time windows with allowed lateness and side outputs for late data, idempotent or transactional sinks, checkpointed state, and treat the batch result as the source of truth for billing.
</details>

<details class="q"><summary>Debezium stopped for a day and the Postgres disk filled up. What happened?</summary>

The logical replication slot kept WAL segments until the consumer confirmed them, so WAL piled up. Monitor replication-slot lag and disk usage, alert early, set `max_slot_wal_keep_size` to cap retention (accepting a re-snapshot if it's exceeded), and run the connector with high availability.
</details>

<details class="q"><summary>Explain event time vs processing time with an example where the difference matters.</summary>

Event time is when something happened; processing time is when the pipeline saw it. A mobile game sends score events in batches when the phone reconnects. A player who scored at 23:58 but reconnected at 00:05 belongs in yesterday's leaderboard. Windowing by processing time puts the score in today's, giving wrong daily results. Windowing by event time, with a watermark that waits a reasonable time for stragglers, puts it in the right day.
</details>

<details class="q"><summary>When would you choose a nightly batch over streaming, even if streaming is possible?</summary>

When nobody acts on the data within hours (monthly reports, model training), when results must be exactly right and auditable (invoices, payouts, regulatory reports), when the logic involves large joins over full history, or when the team doesn't have streaming expertise to operate it. Batch is simpler to build, test, rerun and reason about. Use streaming only where freshness has real value.
</details>

## Traps

- Running analytics queries on the primary OLTP database.
- Processing-time windows when the question is about event time.
- Dual writes to the database and Kafka instead of CDC or an outbox.
- Choosing streaming when a nightly batch would meet the requirement.
