# Big data and pipelines: batch, streaming, CDC, lakes and warehouses
<!-- day: 6 | short: Data pipelines -->

Many designs have an analytics side: counting views, aggregating ad clicks, building dashboards, training models, generating reports. This module covers how data moves from operational systems into analytical ones, and the batch-versus-streaming decision that comes up in "design an analytics platform", "design an ad-click aggregator" and "design a metrics system".

## OLTP vs OLAP

| | OLTP (operational) | OLAP (analytical) |
|---|---|---|
| Workload | Many small reads and writes of individual records | Few large queries scanning millions to billions of rows |
| Storage layout | Row-oriented | **Column-oriented** (read only needed columns, compress well) |
| Latency | Milliseconds | Seconds to minutes |
| Examples | Postgres, MySQL, DynamoDB | BigQuery, Snowflake, Redshift, ClickHouse, Druid, Pinot |
| Users | The application | Analysts, dashboards, ML |

> **Rule of thumb** — Never run heavy analytics on the production OLTP database. Copy data out (CDC or ETL) into a columnar store or a lake.

## Batch vs stream processing

| | Batch | Stream |
|---|---|---|
| Input | A bounded data set (yesterday's logs) | An unbounded flow of events |
| Latency | Minutes to hours | Milliseconds to seconds |
| Correctness | Simple: all data is present | Harder: late and out-of-order events, state, exactly-once |
| Reprocessing | Rerun the job | Replay the log from an offset |
| Tools | Spark, Hadoop MapReduce, dbt, SQL in the warehouse | Flink, Kafka Streams, Spark Structured Streaming, Kinesis Data Analytics |
| Use | Reports, billing reconciliation, model training, backfills | Fraud detection, live dashboards, alerting, real-time recommendations |

### MapReduce in one paragraph
Split input across workers; **map** each record to key-value pairs; **shuffle** so all values for a key reach the same reducer; **reduce** each key's values to a result. It made large-scale batch processing fault tolerant on commodity machines (rerun failed tasks). Spark generalised it with in-memory datasets and a DAG of operations, which is much faster for multi-step jobs.

### Stream processing concepts
- **Windows:** tumbling (fixed, non-overlapping: per minute), sliding (overlapping: last 5 minutes every 1 minute), session (gaps of inactivity close a window).
- **Event time vs processing time:** aggregate by when the event happened, not when it arrived.
- **Watermarks:** the processor's estimate that "all events up to time T have arrived"; windows close at the watermark. Late events after it are dropped, sent to a side output, or used to update results.
- **State:** counts and joins keep state per key; Flink checkpoints state to durable storage so it survives failures.
- **Exactly-once:** Flink achieves exactly-once state updates with checkpoints plus transactional or idempotent sinks; Kafka Streams with Kafka transactions.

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

## Lambda vs Kappa architecture

| | Lambda | Kappa |
|---|---|---|
| Idea | Two paths: a **batch layer** recomputes accurate results from all data; a **speed layer** gives approximate real-time results; a serving layer merges them | One streaming path; to reprocess, replay the log through a new version of the job |
| Pros | Batch layer corrects streaming errors | One codebase, simpler operations |
| Cons | Two codebases computing the same thing | Needs long log retention (or tiered storage) and a capable stream processor |
| Today | Still used for billing-grade accuracy (stream for dashboards, nightly batch for invoices) | Default for new systems with Flink/Kafka |

## Change data capture (CDC)

### Understand
CDC streams every insert, update and delete from a database's transaction log (Postgres WAL, MySQL binlog) as events. It lets other systems (search indexes, caches, warehouses, other services) stay in sync **without dual writes** from the application.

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
- **Outbox vs CDC:** the outbox publishes *business events you design* ("OrderPlaced"); raw CDC publishes *table changes*, which couples consumers to your schema. Common combination: CDC on the outbox table.
- Watch: schema changes, initial snapshots of large tables, replication slot growth in Postgres if the consumer stops (disk fills up).

## ETL, ELT and the storage layer

- **ETL:** extract, transform, then load into the warehouse (transformation in a separate engine).
- **ELT:** extract and load raw data first, then transform inside the warehouse with SQL (dbt). The modern default, because warehouses are cheap and powerful.

| Layer | What it is | Format | Examples |
|---|---|---|---|
| **Data lake** | Cheap object storage holding raw data of any shape | Files (Parquet, JSON, CSV) | S3 + Glue catalogue + Athena |
| **Data warehouse** | Structured, curated, fast SQL analytics | Managed columnar | Snowflake, BigQuery, Redshift |
| **Lakehouse** | Warehouse features (ACID tables, schema evolution, time travel) on lake storage | Open table formats over Parquet | Apache Iceberg, Delta Lake, Hudi |

- **Parquet** (columnar, compressed, with column statistics) is the standard file format; partition data by date in the path (`dt=2026-12-09/`) so queries prune files.
- **Medallion layers:** bronze (raw), silver (cleaned, joined), gold (business aggregates).

## In production: a typical modern data platform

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

## Say it

> **30 seconds** — I keep analytics off the operational database: CDC or events move data into a lake and a columnar warehouse or OLAP store. I use batch when results can be hours old and must be exact, like billing, and streaming with Flink or Kafka Streams when they must be seconds old, like dashboards and fraud alerts, handling late events with event-time windows and watermarks.

> **2 minutes** — Operational stores are row-oriented and serve small transactions; analytics needs columnar stores that scan billions of rows. To move data I prefer CDC from the transaction log, or an outbox, so there are no dual writes. Raw data lands in object storage in Parquet, organised as Iceberg or Delta tables, and gets transformed with ELT in the warehouse. For freshness I choose between batch, which is simple and exact, and streaming, which needs windows, watermarks, state checkpoints and idempotent sinks for exactly-once results. Lambda architecture runs both paths and merges them; Kappa runs one streaming path and reprocesses by replaying the log, which is the modern default. A common compromise is streaming for live dashboards and a nightly batch reconciliation for anything billed.

## Scenarios

<details class="q"><summary>Product wants a dashboard of orders per minute by region, updated within 10 seconds. The orders table is in Postgres.</summary>

Don't query Postgres every few seconds. Stream order events (outbox or CDC via Debezium into Kafka), aggregate in Flink or Kafka Streams with one-minute tumbling windows by region on event time, with a watermark allowing a few seconds of lateness, and write results to a fast store (Redis for the latest minutes, or ClickHouse/Druid for history). The dashboard reads the aggregate store. A nightly batch job reconciles totals against Postgres.
</details>

<details class="q"><summary>A streaming job's counts are slightly off compared with the nightly batch. Why might that be?</summary>

Late events dropped after the watermark; duplicates from at-least-once delivery without idempotent sinks; processing-time vs event-time windowing; restarts that replayed events without exactly-once state; time-zone boundaries. Fixes: event-time windows with allowed lateness and side outputs for late data, idempotent or transactional sinks, checkpointed state, and treat the batch result as the source of truth for billing.
</details>

<details class="q"><summary>Debezium stopped for a day and the Postgres disk filled up. What happened?</summary>

The logical replication slot kept WAL segments until the consumer confirmed them, so WAL accumulated. Monitor replication slot lag and disk usage, alert early, set `max_slot_wal_keep_size` to cap retention (accepting a re-snapshot if exceeded), and run the connector with high availability.
</details>

## Traps

- Running analytics queries on the primary OLTP database.
- Processing-time windows when the question is about event time.
- Dual writes to the database and Kafka instead of CDC or an outbox.
- Choosing streaming when a nightly batch would meet the requirement.
