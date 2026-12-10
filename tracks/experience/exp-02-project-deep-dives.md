# Your backend and platform projects: deep dives
<!-- day: 2 | short: Backend project deep dives -->

Each project below is laid out the way an interviewer will dig into it: **what it is in one line**, **the architecture**, **the decisions you made and what you rejected**, **the hard parts**, **the measured impact**, and **the follow-up questions with answers**. Learn the one-liner and the decisions table for each; the rest is there for when they push. Your AI projects are in [AI and LLM questions](#exp-03-ai-llm-questions).

> **Rule of thumb** — For every project, be able to say three things without notes: the **one-line summary**, the **one decision you'd defend hardest**, and the **one number** that shows impact (with its caveat).

## 1. Queue-driven ingestion with back-pressure, autoscaling and safe scale-down

**One line**: "I built the SFTP-to-Kafka ingestion pipeline for large Scope 3 files, added back-pressure so the backlog stays visible as consumer lag, and moved the backend from CPU-based to lag-based autoscaling on EKS, scaling 1 to 7 pods and draining long jobs before a pod stops."

```flow
title: Ingestion, back-pressure and autoscaling
s: Customer files over SFTP [client]
p: Batching producer: per-key batches, flush at 500 or timer, GZIP + Base64
k: Kafka (Azure Event Hubs) + SQS
l: Listener: semaphore slot → ack → dedup → group by category
c: CompletableFuture per category → accounting
d: PostgreSQL (partitioned summary table)
ke: KEDA: Kafka lag + SQS depth → 1 or 7 pods [worker]
s -> p
p -> k
k -> l
l -> c
c -> d
k -> ke
```

| Decision | Why | Rejected alternative |
|---|---|---|
| Semaphore blocks the listener when all slots are busy | The backlog stays in Kafka as **lag**, which is the signal KEDA scales on | An unbounded in-memory queue: hides the backlog inside the JVM, so the scaler sees zero lag |
| Ack once a processing slot is held (before the 1–2 hour job) | Redelivering hour-long jobs risked duplicate rows in accounting tables; recovery goes through a reconciliation cron and a retrigger endpoint | Ack after processing: automatic redelivery, but duplicate-accounting risk on long jobs |
| Per-category fault isolation with CompletableFutures | One malformed category no longer aborts the whole batch; categories run in parallel | Process the batch as one unit |
| Scale on Kafka lag + SQS depth (KEDA), step 1 ↔ 7 pods | CPU lags real demand and misses queued work; uploads are bursty | CPU-based HPA; linear one-pod-at-a-time scaling (too slow for a 100K-row file) |
| On-demand m6a.large nodes (Karpenter), tainted pool | Spot gives 2 minutes' notice; jobs run 1–2 hours | Spot: cheaper, but kills long jobs |
| SmartLifecycle drain guard on shutdown | Pauses listeners and waits up to 2 hours for in-flight jobs before the pod exits | Default shutdown: kills jobs mid-way |

**Numbers**: scale-up at a combined backlog of 3 or more to 7 pods, otherwise 1; 60-second scale-up and 300-second scale-down stabilisation; drain up to 7,200 s with a pod grace period of 7,320 s; batches of 500 rows.

<details class="q"><summary>What happens if a pod crashes in the middle of a message?</summary>

"The message was already acknowledged when the job took its slot, so Kafka won't redeliver it. The upload's status stays incomplete, and our reconciliation cron and retrigger endpoint reprocess it by reference id. The trade-off was deliberate: no automatic redelivery, but no risk of duplicate accounting rows from re-running a one-to-two-hour job. The offset-id dedup map is in memory, so the next improvement would be a durable processed-message table."
</details>

<details class="q"><summary>Why scale on lag rather than CPU?</summary>

"CPU measures how busy the pods are, not how much work is waiting. Our workers spent long periods on I/O and the work arrived in bursts, so CPU stayed moderate while files queued up. Consumer lag plus SQS depth is the demand signal itself. Because the semaphore keeps the backlog in Kafka rather than in memory, lag is accurate."
</details>

<details class="q"><summary>How did you choose 7 pods?</summary>

"From the node arithmetic: three pods fit on an m6a.large, and we sized for preprod, production at 7 and one surge pod, which came to three machines plus a spare. It was also capped by the partition count, since extra consumers beyond the partitions just sit idle."
</details>

<details class="q"><summary>Why is scale-down slower than scale-up?</summary>

"Jobs run for hours. Scaling up fast clears a burst; scaling down eagerly would start draining pods that are mid-job. So scale-down has a 300-second stabilisation window, and the drain guard plus a long termination grace period make sure a pod that is being removed finishes its work first. I tested it by scaling down during a running file job and checking the guard's logs until the job completed."
</details>

## 2. Anomaly detection and the forecasting service

**One line**: "I designed and built a plant-level emissions anomaly-detection system end to end: a Spring Boot detection service that compares each month with a Prophet forecast built only from earlier history, with explainable reasons, analyst overrides, daily alerts and a React triage UI."

| Decision | Why | Rejected alternative |
|---|---|---|
| Forecast each month from **earlier history only** | No look-ahead: the check must work the way it would have in real time | Fit on the whole series (leaks the future) |
| Skip one-off spikes from history; keep sustained shifts after a streak | One bad upload would otherwise widen every later forecast and hide the next anomaly; a real change (new machines, fuel switch) must be learned | Keep everything (self-poisoning) or drop all outliers (never learns a real change) |
| Missing months as NaN, not zero | Zero is a real (and alarming) value; Prophet handles gaps natively | Fill with zero |
| Yearly seasonality only with ≥24 months | An 11-month series produced forecasts thousands of units below its own minimum; yearly patterns can't be identified from less than about two cycles | Always on |
| Recency-weighted, per-side residual-percentile bounds | Prophet's intervals collapsed or exploded after one outlier; separate sides respect skew | Prophet's default intervals |
| Idempotent recompute that replays "mark as normal" | Late and corrected uploads change history; human decisions must survive | Incremental updates |
| Shipped the conservative missing-data heuristic | Measured on 1,395 flagged groups; the higher-coverage one-sided bound was a guess at timeline edges | The higher-coverage version |

<details class="q"><summary>Why Prophet rather than ARIMA or z-scores?</summary>

"Monthly emissions series are short and have gaps. Prophet handles missing months natively, gives a trend with optional seasonality, and its components are explainable to analysts. A z-score ignores trend, so a growing plant would be flagged constantly. ARIMA needs a regular, filled series."
</details>

<details class="q"><summary>How do you know your false-positive rate without labels?</summary>

"Honestly, we didn't have a formal labelled set, and I don't claim a precision number. Analysts' 'mark as normal' actions are weak labels. The next step is to track the mark-as-normal rate per metric as a false-positive signal and tune the deviation threshold, and to backtest on held-out months. Before release I did measure the missing-data heuristic on 1,395 flagged groups and chose the conservative option."
</details>

<details class="q"><summary>What if the forecasting service is down?</summary>

"Calls are batched and retried; if they still fail, the error is recorded and visible. That's a direct lesson from the silent-data-loss bug I root-caused: a failure must never turn into an empty 'no anomalies' result."
</details>

## 3. Target-setting engine rewrite and its performance fixes

**One line**: "I led the rewrite of the science-based target-setting engine into a pluggable two-axis processor design covering 9 target types, ran v1 and v2 in parallel for about 5 months, then deleted the 2,068-line v1 module."

| Decision | Why | Rejected alternative |
|---|---|---|
| Two-axis factory: `EnumMap<Category, EnumMap<Approach, Processor>>` | Category × approach is the natural shape; adding a processor is the whole integration (self-registration at startup) | A switch statement that grows with every type |
| Separate factory for intensity denominators (production, revenue) | Category × approach × denominator would need about 20 classes; splitting the axis needs 9 + 2 | One factory with every combination |
| Parallel run before deleting v1 | Lets you compare outputs on real data before switching; rollback stays possible | Big-bang cut-over |

**Performance follow-ups**:
- The chart path was later restructured into metric processors with batched reads: **27 → 5 queries, 4.5 s → 1.1 s**.
- A slow target-data endpoint was a BitmapAnd of two single-column indexes on the partitioned 82M-row table. A composite (company, product, year, month) index built `CONCURRENTLY` per partition cut scan time **18.9 s → 0.32 s** and the query **47.4 s → 8.6 s, measured on pre-production**.

<details class="q"><summary>Why build the index CONCURRENTLY, and why per partition?</summary>

"`CREATE INDEX CONCURRENTLY` doesn't block writes, which matters on a live table, but PostgreSQL doesn't support it on a partitioned parent. So you build it concurrently on each partition and then attach them to the parent index."
</details>

<details class="q"><summary>Why was a composite index faster than two single-column indexes?</summary>

"With two single-column indexes, Postgres built two bitmaps, one over millions of rows, and ANDed them, then visited the heap. The composite index matches the query's filter columns in order, so it goes straight to the few matching rows. That's 'index for the query', and EXPLAIN ANALYZE showed it before and after."
</details>

<details class="q"><summary>The engine was restructured again later. How do you feel about that?</summary>

"Requirements moved toward metric-based charts with a single footprint load, so the structure changed to match. The parts I'd keep are the self-registering processors and the parallel-run discipline; the part I'd change earlier is designing the read path around batched queries from the start."
</details>

## 4. Supplier scorecard backend

**One line**: "I built the backend for a supplier sustainability scorecard: questionnaires, config-driven scoring, rankings, exports, with ranking recomputed asynchronously after commit and computed in a single SQL query."

| Decision | Why | Rejected alternative |
|---|---|---|
| `@TransactionalEventListener(AFTER_COMMIT)` + `@Async` | The ranking must read committed answers; it shouldn't slow the save request | A plain `@EventListener` (can run before commit and read stale data) |
| Per-(company, period) `ReentrantLock` | Two near-simultaneous answers would otherwise interleave delete-and-insert of the ranking snapshot | No lock |
| Overall and bucket ranks in one CTE query | Set-based window ranking in the database beats loading every answer into Java | Ranking in application code |
| Config-driven scoring processors (removed a DAG prototype the next day) | Question dependencies proved unnecessary for v1 | Kahn's-algorithm dependency scoring: a YAGNI lesson |

<details class="q"><summary>Your lock is in-JVM. What happens with several pods?</summary>

"It only serialises within one pod, which I'd raise myself. Across pods, I'd use a PostgreSQL advisory lock keyed by company and period, or `SELECT … FOR UPDATE` on a ranking-state row, or route refreshes through a queue keyed by company so one consumer handles each key in order."
</details>

<details class="q"><summary>Tell me about the DAG you built and removed.</summary>

"I built explicit dependency scoring with a topological sort and a cycle fallback, then the next day replaced it with config-driven rule processors once it was clear question dependencies weren't needed for v1. I tell it as a YAGNI story: the simpler design shipped faster, was easier to test, and the dependency idea can come back when a real requirement appears."
</details>

## 5. Impact-factor storage: 69 columns to JSONB

**One line**: "I redesigned LCA impact-factor storage from 69 fixed columns to a JSONB model keyed by (emission factor, methodology), so new methodologies need no schema change, with a value-by-value verified migration across four services."

| Decision | Why | Rejected alternative |
|---|---|---|
| JSONB keyed by (EF, methodology) | New methodologies arrive regularly; adding columns each time is a migration across every service | More columns; an EAV table (harder to query and validate) |
| Migration with backup, column mapping, **compare every value**, rollback on any difference | Correctness of published footprints matters more than migration speed | Migrate and spot-check |
| Preserve legacy totals as explicit entries | Re-summing could change published numbers by rounding | Recompute totals |
| Matching threshold 0.85 → 0.95 | Documented wrong-taxonomy matches above 0.85 ("tumble dry" → "air dry" at 0.89) | Keep 0.85 |
| Rollout order: DB → Python matcher → Java backend → UI | Each layer works with the previous layer's new shape before the next changes | All at once |

<details class="q"><summary>How would you index JSONB?</summary>

"A GIN index if you query inside the JSON (containment, keys). Here, lookups go by the key columns, emission factor and methodology, so a normal unique B-tree index on those columns is what matters; the JSON holds the values."
</details>

## 6. Root-causing silent data loss (your best debugging story)

**One line**: "I root-caused a silent data-loss bug where a service failure was reported as success, affecting 14 uploads across 6 customers, and defined the fix plan."

The chain: the emission-factor client turned **any** failure into an empty list → empty factor map → each row hit "factor is null, skip" with no failure reason → zero rows and zero failures counted as **SUCCESS** → approval promoted the empty staging data.

| What makes it a strong story | Say |
|---|---|
| You challenged the first assumption | "It looked like an upload bug; it wasn't." |
| You proved the chain | "The SUCCESS status couldn't have happened if any failure had been recorded." |
| You showed it pre-dated a refactor | "Both the old and new implementations had it, so reverting wouldn't fix it." |
| A prioritised fix | "First, record a failure reason at the skip, which works regardless of implementation; second, stop turning transport errors into 'no match'." |
| A general lesson | "Never convert an error into an empty result." |

A second debugging story: an **11-hour timestamp skew** caused by PostgreSQL reading the POSIX-style offset "UTC+5:30" with an **inverted sign** (in POSIX, `+` means west of Greenwich). The fix pinned the IANA zone `Asia/Kolkata`.

## 7. Performance stories (each with a verified result)

| Problem | Fix | Result |
|---|---|---|
| Supplier-mapping upsert row by row | Set-based SQL | **143.9 s → 0.16 s** |
| Higg FEM ingest | JDBC batching (500 rows) | **285.9 s → 1.6 s** |
| Supplier portfolio N+1 queries | Batched `IN` queries | **2,147 → 156 ms** |
| Correlated subquery | Rewritten as a JOIN | **270 → 47 ms**, results verified identical across 105K rows |
| Initiative save | Pooled sequences + Hibernate batching | **~220 → 13** SQL statements |
| Product passport session lookups | An index | **9.1 ms → 0.03 ms** |

For each, be ready to say **how you found it** (logs, query counts, EXPLAIN ANALYZE), **the fix**, and **how you verified results were unchanged**. The JOIN rewrite's "verified identical across 105K rows" is the model answer.

## 8. Kubernetes and the Azure-to-AWS migration

**One line**: "I containerised the Spring Boot backend and moved it to AKS, then migrated the platform from Azure to AWS (EKS, SQS, S3, RDS, Bedrock) in eu-central-1, with the AWS side in Terraform across separate pre-production and production accounts."

- Multi-stage Docker build (Maven → JRE image with runtime OS dependencies), HPA, resource quotas, Key Vault secrets via the CSI driver.
- Terraform for VPC networking, EKS on EC2 nodes, RDS, SQS, S3, ECR, IAM roles and Secrets Manager; GitHub Actions deploys to EKS and Elastic Beanstalk.
- Right-sized HikariCP **from 50 to 20 connections per pod** for RDS.

<details class="q"><summary>What broke when you scaled out, and what did you do?</summary>

"Connections. Each pod had a pool of 50, and autoscaling multiplies pods, so the total could exceed what RDS allows. I cut the pool to 20 per pod, which was enough for each pod's real concurrency. The next step I'd take is RDS Proxy or PgBouncer in transaction mode, keeping anything that uses advisory locks on direct connections."
</details>

## 9. Hashedin by Deloitte

| Story | One line | Be ready for |
|---|---|---|
| Amazon eInvoice | "Corrected supplier item mapping and built an eInvoice API that stopped overpayments of about $350 per order on rejected excess items." | How rejected excess items were still paid; what the API validates; how the figure was derived; testing and rollout |
| Store Receiving Tool | "Built an exception-review page so receiving discrepancies could be resolved with quantities traceable end to end." | What a discrepancy is; the review flow; React + Java split |
| Elevance pagination | "Designed a reusable pagination component adopted across 13 micro-frontends, cutting page-load time by 8%." | Component API; server-side paging with Spring Boot; adoption across teams; how 8% was measured |
| FileNet upload | "Integrated FileNet APIs with file-type validation, storing thousands of documents a week." | Upload flow, validation, failure handling, security |
| Carbon Abatement | "D3.js carbon-prediction visualisations; Angular test coverage from 57% to 73%." | Chart types; what you tested and mocked |

**Bridge**: "At Hashedin I built enterprise APIs and front ends for Amazon and Elevance Health. Deloitte's Carbon Abatement project got me into sustainability analytics, so I moved to GreenStitch to build a carbon-accounting platform end to end."

> **Remember this** —
> - Ingestion: semaphore → lag as the scaling signal; ack on slot (at-most-once + reconciliation) by choice; on-demand nodes; drain guard.
> - Anomaly detection: no look-ahead, spike-skipping with streaks, NaN not zero, seasonality ≥24 months, idempotent recompute, conservative release on 1,395 groups.
> - Target engine: two-axis self-registering factory, 5-month parallel run, −2,068 lines; 27 → 5 queries; index 47.4 → 8.6 s on preprod.
> - Scorecard: AFTER_COMMIT async ranking, per-key lock (and its cross-pod limit), CTE ranking, YAGNI.
> - JSONB: value-by-value verified migration; 0.85 → 0.95 from evidence.
> - Silent data loss: 14 uploads, 6 customers; never turn errors into empty results.
