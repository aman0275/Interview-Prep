# API latency and performance metrics: measuring speed honestly
<!-- day: 19 | short: Latency and metrics -->

"The API is fast: the average response time is 80 ms." That sentence has failed many interviews. Senior interviewers want to hear **percentiles**, **where the time goes**, **which metrics you'd alert on**, and **how you'd make a slow endpoint faster in the right order**. This module gives you the vocabulary and a step-by-step method.

> **Story** — A checkout API reports an average of 80 ms and everyone is happy. Then customers complain it "hangs". The team looks at p99: **2.4 seconds**. One request in a hundred is 30 times slower than average. Worse, the checkout page calls this API five times, so about 1 in 20 page loads (1 − 0.99⁵) hits at least one slow call. The average hid everything. That's why we measure percentiles.

## Why averages lie

| Metric | Meaning | Why it matters |
|---|---|---|
| Average (mean) | Sum ÷ count | Hidden by a few huge values, or pulled up by them; describes no real user |
| **p50** (median) | Half of requests are faster than this | The "typical" experience |
| **p95** | 95% are faster | Most users' worst normal case |
| **p99** | 99% are faster | Tail latency: what heavy users and fan-out calls feel |
| p99.9 | 999 in 1,000 are faster | For very high-traffic or fan-out systems |
| Max | The single slowest | Useful for debugging, too noisy to alert on |

> **Analogy** — Average salary in a room with nine teachers and one billionaire says everyone is rich. The median says what a typical person earns. Latency is the same: one stuck request drags the average around, while percentiles describe what users actually feel.

### Tail latency gets worse with fan-out

If a page or service calls **N** backends in parallel and waits for all of them, it's as slow as the **slowest** one. With each backend's p99 at 1 second, the chance that at least one of 100 calls is that slow is 1 − 0.99¹⁰⁰ ≈ **63%**. Your p99 problem becomes everyone's median problem. This is the core of Google's well-known "The Tail at Scale" paper.

> **Trap** — You **can't average percentiles** across servers or time windows. The p99 of two servers isn't the average of their p99s. Use histograms (Prometheus histograms, HdrHistogram) that you can merge, then compute the percentile.

## The metrics to know

### The four golden signals (Google SRE)

| Signal | Question | Example metric |
|---|---|---|
| **Latency** | How long do requests take? Split success and errors | p50/p95/p99 of `http_server_requests_seconds` |
| **Traffic** | How much demand? | Requests per second (RPS/QPS) |
| **Errors** | How many fail? | 5xx rate, plus "200 but wrong" |
| **Saturation** | How full are we? | CPU, memory, thread pool and DB pool usage, queue depth |

Shortcuts you can name: **RED** for services (Rate, Errors, Duration) and **USE** for resources (Utilisation, Saturation, Errors).

### Other terms you'll hear

| Term | Meaning |
|---|---|
| **Throughput** | Work done per second (requests, rows, MB) |
| **Latency vs response time** | Strictly, latency is time waiting to be handled; response time includes processing. In interviews they're usually used the same way |
| **TTFB** (time to first byte) | Time until the first byte of the response arrives; streaming improves it |
| **SLI** | The measurement, e.g. "% of requests under 300 ms" |
| **SLO** | The target, e.g. "99% of requests under 300 ms over 30 days" |
| **SLA** | A contract with penalties, looser than the SLO |
| **Error budget** | 100% − SLO; how much failure you're allowed before you slow down releases |
| **Apdex** | A 0–1 satisfaction score from "satisfied", "tolerating" and "frustrated" thresholds |

### Little's Law: the one formula worth knowing

**Concurrency = throughput × latency.** At 1,000 requests a second and 200 ms each, about **200 requests are in flight** at any moment. That sizes thread pools and connection pools, and it explains why a slow database (latency up) suddenly exhausts your pools (concurrency up) even though traffic didn't change.

> **Say it** — "If latency doubles, the number of requests in flight doubles too, by Little's Law. So a slow dependency fills our thread and connection pools, and that's how one slow service causes a cascading failure. That's why I put timeouts and a bulkhead around each dependency."

## Where the time goes in one request

```flow
title: The life of one API request
u: User [client]
d: DNS + TCP + TLS (first request)
e: CDN / load balancer / gateway
a: App: auth, validation, serialisation
c: Cache lookup
b: Database query (pool wait + query)
x: Downstream service calls
r: Response over the network
u -> d
d -> e
e -> a
a -> c
c -> b
b -> x
x -> r
```

Rough costs to reason with:

| Step | Typical cost |
|---|---|
| Same-region network hop | ~0.5–1 ms |
| Cross-continent round trip | 100–200 ms |
| New TLS connection | 1–2 extra round trips |
| Redis GET | ~0.2–1 ms |
| Indexed DB lookup | 1–5 ms |
| Unindexed scan of a large table | seconds |
| Waiting for a free DB connection | 0 ms, or **everything**, when the pool is exhausted |
| LLM call | hundreds of ms to many seconds |

## How to make a slow endpoint fast, in order

Measure first, then fix the biggest piece. A **distributed trace** shows each span (DB, cache, HTTP calls) on a timeline, so you can see where the time goes instead of guessing.

| Step | Look for | Fixes |
|---|---|---|
| 1. Measure | p50/p95/p99 per endpoint; a trace of a slow request | Add histograms and tracing (OpenTelemetry) if missing |
| 2. Database | Slow query log, `EXPLAIN ANALYZE`, N+1 queries, pool wait time | Index for the query, fix N+1 with joins or batching, set-based SQL, pool sizing |
| 3. Remote calls | Sequential calls that could be parallel; chatty calls | Run in parallel, batch, cache results, add timeouts |
| 4. Caching | Repeated identical reads | Cache-aside in Redis, an in-process cache for hot config, HTTP caching / CDN |
| 5. Payload | Huge JSON, no pagination, no compression | Paginate, select fewer fields, gzip/brotli |
| 6. Do less in the request | Work the user doesn't need to wait for | Move it to a queue (emails, reports, recalculation) and return 202 |
| 7. Runtime | GC pauses, thread pool exhaustion, cold starts | Right-size heap and pools, warm-up, virtual threads for blocking I/O |
| 8. Tail-specific | Random slow outliers | Timeouts with retries and jitter, **hedged requests** (send a second copy after the p95 time), avoid head-of-line blocking |

> **From your work** — You've done most of this list for real, with numbers: N+1 queries removed in the supplier portfolio (2,147 → 156 ms), a correlated subquery replaced with a JOIN (270 → 47 ms, results verified identical across 105K rows), an upsert moved to set-based SQL (143.9 s → 0.16 s), JDBC batching of 500 rows (285.9 s → 1.6 s), and an initiative save cut from about 220 SQL statements to 13. Order them as a story: "measure, find the query count, fix the access pattern, then verify the results are identical."

> **From your work** — Your target-engine chart path was restructured into metric processors with batched reads: 27 queries became 5, and response time went from 4.5 s to 1.1 s. And the composite (company, product, year, month) index on the 82M-row partitioned table took a query from 47.4 s to 8.6 s, measured on preprod.

## Bad, good, great: "this endpoint's p99 is 3 seconds; fix it"

> **Bad** — "Add a cache" or "scale up the servers" before knowing where the time goes.

> **Good** — Pull traces for slow requests, find the dominant span (say, a database query), run `EXPLAIN ANALYZE`, add the right index or remove an N+1, and confirm p99 dropped on a dashboard.

> **Great** — Also ask **why only the tail** is slow: is it specific tenants with big data, GC pauses, pool waits at peak, a cold cache after deploys, or one slow downstream? Fix the cause, then protect the tail: timeouts on every call, a bulkhead per dependency, pagination so big tenants don't create huge responses, and an SLO with burn-rate alerts (a fast burn pages someone; a slow burn opens a ticket). Finally add a performance test to CI so it doesn't regress.

## Alerting without noise

- Alert on **symptoms users feel** (SLO burn: errors and latency), not on every cause (CPU at 80%).
- Use **multi-window burn-rate alerts**: page if you're burning a month's error budget in an hour; ticket if you're burning it over days.
- Keep cause metrics (CPU, pool usage, GC, queue depth) on dashboards for diagnosis.

> **In the wild** — Amazon found in early experiments that every 100 ms of extra latency cost a measurable slice of sales, and Google found that slower search results reduced searches. Those studies are why big companies set **latency SLOs on p99**, not averages: the slowest experiences are the ones that make people leave.

> **Rule of thumb** — Report p50, p95 and p99 together, set SLOs on p95 or p99, and always say the time window ("p99 over 5 minutes").

> **Remember this** —
> - Averages hide the tail. Use p50/p95/p99, from mergeable histograms.
> - Fan-out multiplies tail latency: the slowest call decides.
> - Golden signals: latency, traffic, errors, saturation (RED for services, USE for resources).
> - Little's Law: in-flight = throughput × latency. Slow dependencies exhaust pools.
> - Fix in order: measure → database → remote calls → cache → payload → async → runtime → tail tricks.
> - Alert on SLO burn, not CPU.

> **30 seconds** — "I never use averages for latency; I look at p50, p95 and p99 from histograms, because the tail is what users feel, especially when one page fans out to many calls. For any service I watch the golden signals: latency, traffic, errors and saturation. To speed up an endpoint I first trace a slow request to see where the time goes. It's usually the database, like a missing index or N+1 queries, then sequential remote calls, then missing caching. I alert on SLO burn rate rather than raw CPU."

## Practice

<details class="q"><summary>Why can't you average p99s from 10 servers to get the service's p99?</summary>

Percentiles aren't linear. A server with few requests but a terrible tail counts the same as a busy one, and the true p99 depends on the whole distribution. Each server should export a histogram (bucket counts); you sum the buckets across servers and compute the percentile from the merged histogram.
</details>

<details class="q"><summary>Traffic is flat, but your service starts timing out because the DB connection pool is exhausted. What happened?</summary>

Database latency rose (a slow query, a lock, a vacuum), so each request held its connection longer. By Little's Law, in-flight requests = throughput × latency, so more connections were needed at the same traffic. Look at pool wait time and DB query latency, fix the slow query, and set sensible pool and request timeouts so callers fail fast instead of piling up.
</details>

<details class="q"><summary>What's a hedged request, and when is it worth it?</summary>

Send the request to one replica; if no response comes within about the p95 latency, send a second copy to another replica and use whichever answers first. It cuts tail latency for idempotent reads at the cost of a few percent extra load. Don't use it for non-idempotent writes, and cap the extra load.
</details>

<details class="q"><summary>Define SLI, SLO, SLA and error budget for a payments API.</summary>

SLI: the fraction of payment requests that succeed within 500 ms. SLO: 99.9% of them over a rolling 30 days. SLA: the contract with customers, say 99.5% with credits if missed. Error budget: 0.1% of requests in 30 days can fail or be slow; if it's used up, slow down risky releases and spend time on reliability.
</details>

<details class="q"><summary>An endpoint makes five independent downstream calls one after another, each about 100 ms. What do you do?</summary>

Run them in parallel (`CompletableFuture.allOf`, or structured concurrency), so the total is about the slowest call (~100 ms) instead of the sum (~500 ms). Give each call a timeout, decide what to do if an optional one fails (return partial data), and consider caching or batching any call that returns the same data often.
</details>

## Traps

- Quoting averages.
- Averaging percentiles.
- Optimising before tracing.
- Alerting on CPU instead of user-facing SLOs.
- No timeouts, so slow dependencies take down the caller.
- Caching to hide an N+1 query instead of fixing it.

## Learn more

- [Observability](#22-observability), [Reliability](#12-reliability), [Performance and troubleshooting Java services](#java-09-performance-troubleshooting).
- Google's *Site Reliability Engineering* book (free online): chapters on monitoring and SLOs.
- Jeff Dean and Luiz Barroso, "The Tail at Scale" (Communications of the ACM, 2013).
