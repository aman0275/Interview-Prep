# Performance and troubleshooting Java services in production
<!-- day: 7 | short: Performance and troubleshooting -->

"Production is slow. What do you do?" is a favourite senior question because it tests method, not memorised facts. The best answers follow a calm loop: **observe → hypothesise → measure → fix → verify → prevent**, and they name the right tool for each symptom. This module gives you that playbook for Java services on Kubernetes.

## The method

1. **Scope the problem:** which endpoints or consumers, since when, for whom (all users, one tenant, one pod), what changed (deploy, traffic, data volume, dependency)?
2. **Look at the golden signals:** latency (p50, p99), traffic, errors, saturation (CPU, memory, threads, pool usage, queue depth, lag).
3. **Find where time goes:** traces (which span is slow?), then inside the JVM (profiles, thread dumps), then the database (slow query log, `EXPLAIN ANALYZE`).
4. **Form one hypothesis at a time** and test it with data. Avoid "fixing" by restarting or scaling without understanding.
5. **Fix, verify with the same measurement**, then **prevent**: a test, an alert, a dashboard, a runbook.

> **Rule of thumb** — In typical CRUD and data services, the cause is usually the database (missing index, N+1, lock contention), then pools and timeouts, then GC or CPU in the JVM. Check in that order unless the evidence says otherwise.

## Symptom → tool → usual causes

| Symptom | First tools | Usual causes |
|---|---|---|
| High latency, low CPU | Traces, thread dump, Hikari metrics, DB slow log | Waiting: slow queries, pool exhaustion, slow dependency, lock contention |
| High CPU | `top -H` + thread dump, async-profiler / JFR CPU profile | Hot loop, regex backtracking, JSON (de)serialisation, excessive logging, GC thrashing |
| Memory grows until OOM | GC logs, heap dump (MAT) | Unbounded cache, leaks via statics or ThreadLocals, huge result sets, persistence context |
| OOMKilled pod, heap fine | Native Memory Tracking, container metrics | Heap too close to limit, threads, direct buffers, metaspace |
| Periodic latency spikes | GC logs or JFR, CPU throttling metrics | GC pauses, CFS throttling, scheduled jobs, cache expiry stampede |
| Requests hang | Thread dump | Deadlock, no timeouts, pool exhaustion, blocked on a lock |
| Consumer lag rising | Lag metrics, processing time per message, thread dump | Slow sink, rebalances, poison message retried forever, too few partitions or consumers |
| Errors after deploy | Diff the deploy, logs by version | Config or migration issue, incompatible change |

## JVM diagnostic tools

| Tool | Use |
|---|---|
| `jcmd <pid> Thread.print` (or `jstack`) | Thread dump: what every thread is doing now |
| `jcmd <pid> GC.heap_dump file.hprof` | Heap dump for leak analysis (pauses the JVM; large file) |
| `jcmd <pid> GC.class_histogram` | Quick object counts by class, no full dump |
| `jcmd <pid> VM.native_memory summary` | Native memory breakdown (needs `-XX:NativeMemoryTracking=summary`) |
| **Java Flight Recorder** (`jcmd <pid> JFR.start duration=60s filename=rec.jfr`) | Low-overhead production profiling: CPU, allocations, locks, GC, I/O; open in JDK Mission Control |
| **async-profiler** | CPU, allocation and lock flame graphs, including native frames; very low overhead |
| Eclipse MAT | Heap dump analysis: dominator tree, leak suspects, paths to GC roots |
| GC logs (`-Xlog:gc*`) + GCeasy-type viewers | Pause times, allocation rate, heap after GC |
| `kubectl exec`, `kubectl top`, ephemeral debug containers | Get into a pod; JDK tools need a JDK image or a debug sidecar |

> **Rule of thumb** — Take **three thread dumps a few seconds apart**. One dump is a snapshot; threads stuck in the same frame across all three are the real problem.

### Reading a thread dump
- Group threads by state and top frame. Many threads in `HikariPool.getConnection` → pool exhaustion. Many `BLOCKED` on the same monitor → lock contention (find who holds it). Many in `SocketInputStream.read` on one host → slow dependency without a timeout.
- "Found one Java-level deadlock" → lock ordering bug.
- Name your threads (`ingest-worker-3`, `sftp-1`) so dumps tell a story.

### Reading a flame graph
- The x-axis is the share of samples (not time order); width = cost. Look for wide plateaus at the top: that's where CPU goes. Common surprises: logging with string formatting, `String.format` in hot paths, exceptions used for control flow (stack trace capture is expensive), reflection-heavy mapping, regex.

## Database-side troubleshooting

- `EXPLAIN (ANALYZE, BUFFERS)` the slow query: look for sequential scans on big tables, row estimates far from actual (stale statistics: `ANALYZE`), nested loops over large sets, sorts spilling to disk.
- `pg_stat_statements`: top queries by total time (frequency × duration often matters more than the single slowest query).
- `pg_stat_activity` and `pg_locks`: what's running and who's blocking whom; long-running transactions holding locks or preventing vacuum.
- Index design: composite index column order matches filters (equality first, then range), covering indexes (`INCLUDE`), partial indexes for hot subsets, and per-partition indexes on partitioned tables.

> **From your work** — Your query work is the strongest material here: EXPLAIN-driven composite indexes on partitioned tables (measured on preprod), N+1 removal (2,147 → 156 ms), a correlated subquery rewritten as a JOIN (270 → 47 ms, verified identical across 105,715 rows), JDBC batching (285.9 s → 1.6 s) and a set-based upsert (143.9 s → 0.16 s). The target engine's chart path went from 27 queries to 5 and from 4.5 s to 1.1 s by restructuring into metric processors with batched reads. Tell these as method stories: how you found it (measurement), why it was slow (mechanism), how you proved the fix (before/after numbers and result equivalence).

## Common Java performance fixes

### Reduce work
- Fetch less: projections, pagination, filters pushed into SQL.
- Do it once: caching with correct invalidation; memoise expensive computations within a request.
- Batch: bulk reads (`IN`), JDBC batches, batched HTTP calls (`/batchEmissionFactor` instead of one call per row).
- Move loops into the database (set-based SQL).

### Reduce waiting
- Parallelise independent I/O (CompletableFuture with a dedicated executor, or virtual threads), bounded.
- Timeouts everywhere; async for work the user doesn't need to wait for (send email after commit).

### Reduce allocation and CPU
- Avoid boxing in hot loops (`int` streams, primitive collections), reuse `ObjectMapper` instances (thread-safe and expensive to create), avoid `String.format` and string concatenation in debug logs (use parameterised logging), precompile regexes (`Pattern.compile` once).
- Stream large files instead of loading them (SAX/streaming parsers, `BufferedReader`, chunked processing).

### Measure correctly: microbenchmarks
- Naive timing in `main()` lies: JIT warm-up, dead-code elimination and GC distort results. Use **JMH** (`@Benchmark`, warm-up iterations, forks, `Blackhole`) for micro-level questions, and load tests (Gatling, k6) for service-level questions.

## Load testing and capacity
- Test with realistic data volumes (production-sized tables change query plans) and realistic mixes of requests.
- Find the knee: increase load until latency rises sharply; that's capacity per pod. Then autoscale before reaching it.
- **Little's Law:** concurrency = throughput × latency. 200 requests/s at 250 ms needs ~50 requests in flight: size thread pools and connection pools accordingly.

## Incident handling (the senior part)
1. **Mitigate first:** roll back the deploy, scale out, shed load, disable a feature flag. Restore service before root-causing.
2. **Communicate:** status updates at a regular cadence.
3. **Preserve evidence** before restarting: thread dumps, heap dump (if memory-related), logs, metrics snapshots.
4. **Root cause and blameless postmortem:** timeline, contributing factors, what detection missed, action items with owners.
5. **Prevent:** tests, alerts on the symptom, guardrails (timeouts, limits), runbooks.

> **From your work** — The silent-data-loss RCA is your incident story: the wrong first assumption (an upload bug), the actual chain (failures turned into empty lists → null factor skipped without a reason → zero rows and zero failures marked SUCCESS → approval promoted empty data), the proof (step 4 couldn't happen if any failure had been recorded), and the fix ordered by robustness (record a failure reason at every skip, then stop translating transport errors into "no match"). The timezone bug is a second good one: Postgres read `UTC+5:30` as a POSIX zone where `+` means west of Greenwich, putting the session clock 11 hours off; the fix pinned the IANA zone `Asia/Kolkata`.

## Say it

> **30 seconds** — I scope the problem, check latency, errors and saturation, then follow the time: traces to find the slow span, thread dumps and profiles inside the JVM, EXPLAIN ANALYZE in the database. Most latency is waiting: slow queries, pool exhaustion or a dependency without a timeout. CPU problems show up in flame graphs, memory problems in GC logs and heap dumps. I mitigate first, preserve evidence, fix with before-and-after numbers, and add a test or alert so it can't recur silently.

> **2 minutes** — Say a key endpoint's p99 jumps after a release. First I scope it: one endpoint or all, one tenant or all, which pods, and what changed. If CPU is low but latency high, the threads are waiting, so I take three thread dumps a few seconds apart; many threads in Hikari's getConnection points to pool exhaustion, which usually means slow queries or connections held across remote calls. Then pg_stat_statements and EXPLAIN ANALYZE on the top queries: a sequential scan after a data change, a missing composite index, or an N+1 introduced by a new lazy association. If CPU is high, a JFR or async-profiler flame graph shows the hot path. If memory climbs, GC logs show whether the old-generation floor rises, and a heap dump in MAT shows the dominator. I mitigate first, usually by rolling back, then fix with measured before and after numbers. That's how I've worked on our platform: 27 queries to 5 on the target engine, N+1 from 2,147 to 156 ms, and a correlated subquery to a JOIN with results verified identical across 105K rows. Then I add a guard: a query-count test, an alert, or a failure counter.

## Scenarios

<details class="q"><summary>CPU on all pods is at 95% and latency is climbing. Walk through your first 15 minutes.</summary>

Mitigate: scale out if the autoscaler hasn't, or roll back if it started with a deploy. Then diagnose on one pod: `top -H` to see whether it's many threads or a few, a thread dump to map hot thread IDs to stacks, and a 60-second JFR or async-profiler CPU profile. Check GC logs: if the GC itself is eating CPU (heap nearly full, back-to-back collections), it's a memory problem in disguise. Common findings: a regex or JSON hot path, a new loop over a large collection, excessive logging, or a retry storm amplifying traffic. Fix, verify the profile changed, add a load test or alert.
</details>

<details class="q"><summary>Requests intermittently fail with "Connection is not available, request timed out after 30000ms". What do you investigate?</summary>

Hikari pool exhaustion. Check pool metrics (active, idle, pending, wait time) and a thread dump: who holds connections and what are they doing? Usual causes: slow queries (look at pg_stat_activity), transactions held open across HTTP or LLM calls, leaked connections (enable `leakDetectionThreshold`), long batch jobs sharing the pool, or traffic beyond what pool size supports. Fixes: shorten transactions, fix the slow query, give batch jobs their own pool, lower `connectionTimeout` to fail fast, and size the pool deliberately against the database budget.
</details>

<details class="q"><summary>A microbenchmark shows your new parser is 10× faster, but production shows no improvement. Why might that be?</summary>

The benchmark may be flawed (no warm-up, dead-code elimination, a tiny input that fits in cache), or the parser was never the bottleneck: if 95% of request time is database and network, a 10× faster parser saves almost nothing (Amdahl's law). Profile production first, benchmark with JMH using realistic inputs, and measure end-to-end latency after the change.
</details>

## Traps

- Restarting before capturing evidence.
- Tuning GC before checking queries.
- Benchmarks without JMH.
- Load tests with tiny datasets.
- Fixing without before/after numbers.
- Scaling pods when the bottleneck is the database.
- Adding indexes without checking write cost and plans.
