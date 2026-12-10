# System design, fault tolerance and backend questions, answered with your work
<!-- day: 3 | short: Design and backend answers -->

These are the questions senior backend and platform interviews ask again and again: scaling, fault tolerance, messaging, databases, concurrency, APIs and production operations. Each answer follows the [four-layer shape](#exp-01-how-to-answer): **the concept in a line**, **why it matters**, **how it works or the trade-off**, then **your real example**, ending with what you'd do next where that's honest. Use them as spines; say them in your own words.

## Scalability

<details class="q"><summary>How do you scale a backend service?</summary>

"Find the bottleneck first, then remove it in order: stateless app servers behind a load balancer so you can add instances; cache reads; move slow or bursty work onto queues; read replicas; partition; and shard only when writes outgrow one primary. Autoscale on the signal that measures demand. On my platform the expensive work was file ingestion, so it ran through Kafka and SQS consumers, and I replaced CPU-based autoscaling with KEDA on Kafka lag plus SQS depth, stepping from 1 to 7 pods under backlog. The database side was scaled with indexing, partitioning and set-based SQL rather than more hardware."
</details>

<details class="q"><summary>What breaks first when you scale out horizontally?</summary>

"Shared resources, usually database connections. Autoscaling multiplies pods, and each pod has a connection pool, so the total can exceed what the database accepts. When we moved to RDS I right-sized HikariCP from 50 to 20 connections per pod. The next step would be RDS Proxy or PgBouncer in transaction mode, keeping advisory-lock users on direct connections. Other common ones: per-pod in-memory state, like a lock or a cache, that silently stops being global."
</details>

<details class="q"><summary>Vertical or horizontal scaling?</summary>

"Vertical is simplest and often right for a database, up to the biggest sensible instance; horizontal is right for stateless services and gives redundancy. I'd scale app servers horizontally and the primary database vertically first, then add replicas and partitioning. Our 82-million-row summary table stayed on PostgreSQL by partitioning it and indexing for the actual queries: one composite index took a query from 47.4 s to 8.6 s on pre-production."
</details>

## Fault tolerance and reliability

<details class="q"><summary>How do you make a system fault tolerant?</summary>

"Assume every dependency fails and decide what happens. Timeouts on every remote call, bounded retries with backoff and jitter only for idempotent work, circuit breakers and bulkheads, graceful degradation, queues to absorb spikes, redundancy across availability zones, and failures that are loud. In my ingestion service, per-category isolation meant one malformed category no longer aborted a whole batch; back-pressure meant overload became visible lag instead of memory exhaustion; and a drain guard let long jobs finish before a pod was removed."
</details>

<details class="q"><summary>What's the difference between availability and reliability? Give a real example.</summary>

"Availability is whether the system responds; reliability is whether it does the right thing. My best example is a silent data-loss bug I root-caused: the system was fully available and reported uploads as SUCCESS, but an emission-factor client had turned failures into an empty list, so every row was skipped with no failure recorded. It affected 14 uploads across 6 companies. The fix was to make failures loud: record a failure reason at the skip, and stop converting transport errors into 'no match'."
</details>

<details class="q"><summary>How do you shut down a service without losing work?</summary>

"Stop taking new work, finish or hand back in-flight work, then exit. I wrote a Spring SmartLifecycle guard that pauses the Kafka and SQS listeners, waits for in-flight messages and file jobs for up to two hours, and only then lets the pod exit, with the pod's termination grace period set just above that. Because jobs were long, I also used on-demand nodes rather than Spot, which only gives two minutes' notice."
</details>

<details class="q"><summary>How do you handle a downstream service being slow or down?</summary>

"Timeouts, limited retries with backoff and jitter, a circuit breaker so you fail fast, and a separate pool per dependency so one slow service can't exhaust all threads. Then decide the fallback: cached data, a partial response, or queueing the work for later. The key is that a failure must carry a reason to the user and to metrics. In the anomaly service, calls to the forecasting service are batched and retried, and if they still fail, the error is recorded rather than shown as 'no anomalies'."
</details>

<details class="q"><summary>Tell me about an incident or a production bug you handled.</summary>

"The silent data loss is the strongest: symptom, wrong first assumption, the proven failure chain, the fact that it pre-dated a refactor, and a prioritised fix plan. A shorter one: an 11-hour timestamp skew, where PostgreSQL read the offset 'UTC+5:30' in POSIX style, where plus means west of Greenwich, so the sign was inverted. Pinning the IANA zone `Asia/Kolkata` fixed it. I also owned on-call and RCAs, backed by Micrometer and Prometheus metrics, failure counters and Grafana dashboards."
</details>

## Messaging and distributed systems

<details class="q"><summary>Kafka or SQS: when would you use each?</summary>

"SQS for jobs: one message, one worker, built-in retries, visibility timeouts and dead-letter queues, no partitions to manage. Kafka for event streams: several consumers of the same events, replay, strict per-key ordering at high throughput. I've used both side by side: Kafka (on Azure Event Hubs) for the batched Scope 3 ingestion stream, and SQS for file jobs and the LLM spreadsheet analyser's work queue, with KEDA scaling on both signals."
</details>

<details class="q"><summary>What delivery guarantee did your consumer provide, and why?</summary>

"At-most-once per delivery, by choice. The consumer acknowledged once a processing slot was held, before the one-to-two-hour job ran, because redelivering such long jobs risked duplicate rows in accounting tables. A crash mid-job leaves the upload incomplete, and a reconciliation cron plus a retrigger endpoint reprocess it by reference id. Within a pod, an offset-id dedup map guards against duplicates. If I revisited it, I'd add a durable processed-message table and idempotent writes keyed by row identity, which would allow acknowledging after processing."
</details>

<details class="q"><summary>What is back-pressure, and how did you implement it?</summary>

"Back-pressure means a slow consumer slows the producer or the intake instead of being overwhelmed. In my Kafka listener, a semaphore holds the processing slots; when they're all busy, the listener stops polling. The backlog stays in Kafka as consumer lag instead of piling up in memory, which also made lag an honest autoscaling signal for KEDA. An unbounded in-memory queue would have hidden the backlog and risked running out of memory."
</details>

<details class="q"><summary>How do you avoid two pods doing the same work at the same time?</summary>

"Within one process, a lock keyed by the resource: my scorecard ranking used a ReentrantLock per (company, period) so two answers couldn't interleave the delete and insert of a ranking snapshot. That only works inside one pod, which I'd point out. Across pods: a database advisory lock, a conditional update or `SELECT … FOR UPDATE`, or a queue partitioned by key so one consumer owns each key. I've used an advisory lock for self-healing emission-factor id clashes, and file-lock job claiming in my multi-agent job-application tool."
</details>

<details class="q"><summary>What's the outbox pattern, and when would you need it?</summary>

"When a service must update its database and publish an event, doing both separately can leave them inconsistent if one fails. The outbox writes the event into an outbox table in the same transaction as the data change; a relay publishes it afterwards. A related idea I used: in the scorecard, ranking recomputation listens for the transaction's AFTER_COMMIT event, so it only runs on data that was actually committed."
</details>

## Databases and performance

<details class="q"><summary>How do you approach a slow query?</summary>

"Measure, then read the plan. EXPLAIN ANALYZE shows where the time goes. On a slow target-data endpoint, the plan showed a BitmapAnd of two single-column indexes over an 82-million-row partitioned table. A composite index on (company, product, year, month), built concurrently per partition, cut scan time from 18.9 s to 0.32 s and the query from 47.4 s to 8.6 s, measured on pre-production. Other times the fix is the access pattern, not the index: an N+1 replaced with batched queries took the supplier portfolio from 2,147 to 156 ms."
</details>

<details class="q"><summary>How do you speed up bulk writes?</summary>

"Stop writing row by row. Set-based SQL turned a supplier-mapping upsert from 143.9 s to 0.16 s; JDBC batching at 500 rows turned an ingest from 285.9 s to 1.6 s; and pooled sequences with Hibernate batching cut an initiative save from about 220 SQL statements to 13. The principle: let the database do set operations, and avoid a round trip per row."
</details>

<details class="q"><summary>How do you make sure a performance fix didn't change results?</summary>

"Compare outputs, not just timings. When I replaced a correlated subquery with a JOIN (270 to 47 ms), I verified the results were identical across 105K rows. For the impact-factor migration, every value was recomputed and compared, with rollback on any difference."
</details>

<details class="q"><summary>Partitioning vs sharding: have you done either?</summary>

"Partitioning splits a table inside one database server; sharding splits data across servers. I've worked with partitioning: the 82-million-row Scope 3 summary table is partitioned in PostgreSQL, so queries that filter on the partition key only touch the relevant partitions, and indexes are built per partition. I haven't needed to shard; the next steps before sharding would be read replicas, archiving and connection pooling. If I did shard a multi-tenant system, tenant id would be the natural key, with a directory so a very large tenant can move."
</details>

<details class="q"><summary>When would you use JSONB in PostgreSQL instead of columns?</summary>

"When part of the data varies and keeps growing in shape. Impact factors had 69 fixed columns for one methodology; every new methodology meant a schema change across four services. I moved them to JSONB keyed by (emission factor, methodology), so a new methodology is data, not DDL. The migration backed up the tables, mapped columns, compared every value and rolled back on any difference. The core relational parts stayed as columns with constraints."
</details>

## APIs, security and design

<details class="q"><summary>How did you secure your APIs?</summary>

"Spring Security with short-lived JWTs (five minutes), re-authentication, a rate-limited authenticate endpoint, input sanitising and a Content Security Policy header. The product-passport API used API keys plus JWT. For the AI assistant, tenant identity travelled as session attributes the model never sees. The principle: identity and tenant context come from the auth layer, never from user input or a prompt."
</details>

<details class="q"><summary>Tell me about a design pattern you used well.</summary>

"A self-registering factory in the target-setting engine: an `EnumMap` of category to an `EnumMap` of approach to processor, filled at startup from all processor beans. Adding a target type means adding one class; there's no switch statement to edit. I split intensity denominators into their own factory, which brought roughly 20 combinations down to 9 plus 2. I'd contrast it with a dependency-graph scorer I built for the scorecard and replaced the next day with simpler config-driven processors: patterns should earn their place."
</details>

<details class="q"><summary>How do you run a large migration safely?</summary>

"Parallel run, verify, then remove. The target engine's v1 and v2 ran side by side for about five months before I deleted the 2,068-line v1 module as a separate, deliberate change. The impact-factor migration was verified value by value with rollback. For infrastructure, the Azure-to-AWS move was built in Terraform with separate pre-production and production accounts."
</details>

## Observability and operations

<details class="q"><summary>What do you monitor for a queue-driven service?</summary>

"Consumer lag and queue depth first: they show whether we're keeping up, and they were our autoscaling signal. Then processing time per job, failure counts by reason, dead or stuck jobs, pod count, and database latency and connections. We used Micrometer with Prometheus, failure counters and Grafana dashboards. What I'd add: latency histograms with SLO-based alerts and distributed tracing."
</details>

## A full design question, with your experience woven in

<details class="q"><summary>Design a system that ingests large customer files and computes results asynchronously.</summary>

"Clients upload to object storage (presigned URLs) or SFTP; an upload record is created with a status. A message goes onto a queue. Workers pull jobs, parse in batches, and write with set-based SQL or JDBC batching, because row-by-row writes were orders of magnitude slower in my experience (285.9 s to 1.6 s with batching). Workers use back-pressure, a semaphore so they only take what they can process, and scale on queue depth or lag, not CPU. Failures are isolated per logical unit (I did it per emission category) and every failure is recorded with a reason, never turned into an empty success. Long jobs need graceful draining on scale-down and nodes that won't be reclaimed mid-job. Status is exposed by polling or notification, and a reconciliation job catches anything stuck. That's essentially the pipeline I built, with KEDA scaling 1 to 7 pods."
</details>

> **Remember this** —
> - Scaling: bottleneck first; lag-based autoscaling (1 → 7 pods); pool right-sizing (50 → 20 per pod).
> - Fault tolerance: isolation per category, back-pressure, drain guard, loud failures (14 uploads / 6 companies).
> - Messaging: Kafka for streams, SQS for jobs; your at-most-once choice and why.
> - Databases: EXPLAIN → composite index (47.4 → 8.6 s preprod); set-based and batched writes; verify identical results.
> - Always end with the honest next step: durable dedup, cross-pod locks, tracing, SLO alerts.
