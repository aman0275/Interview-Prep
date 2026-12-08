# Observability: metrics, logs, traces and alerting

## Understand

**Monitoring** tells you *whether* something is wrong (known failure modes, dashboards, alerts). **Observability** lets you ask *why* about failures you didn't predict, by exploring rich telemetry. In distributed systems a single request crosses many services, so you need to correlate what happened across all of them.

**Why this got harder with microservices.** In a monolith, one log file and one stack trace usually tell the whole story of a failed request. In a system of 30 services, a single checkout touches the gateway, orders, inventory, payments, a queue and two databases, each with its own logs on different pods. "Checkout is slow" could be caused by any of them. Without a way to follow one request across all of them, you're guessing. Observability is that way: consistent signals from every service, tied together by a shared request (trace) ID.

> **Analogy** — Metrics are your car's dashboard (speed, fuel, engine temperature: is something wrong?). Traces are a GPS log of one journey (where did the time go, which road was slow?). Logs are the mechanic's detailed notes on a specific event (exactly what happened when the warning light came on). You need all three, and you need to jump from one to the other.

### The signals

| Signal | What it is | Answers | Cost profile |
|---|---|---|---|
| **Metrics** | Numeric time series with labels | Is it healthy? How much? Trends, alerting | Cheap per data point; **cardinality** is the danger |
| **Logs** | Timestamped events with detail | What exactly happened in this case? | Expensive at volume |
| **Traces** | A request's path through services, as timed spans | Where did the time go? Which service failed? | Sampling keeps it affordable |
| **Profiles** | Where CPU and memory go inside code (continuous profiling) | Which function is hot? | Growing adoption (Pyroscope, Parca) |

The power is in **correlation**: an alert on a metric → exemplar trace showing the slow span → logs for that trace ID.

```
Alert: checkout p99 > 1 s
   └─► Grafana panel → exemplar (a sample trace ID attached to the slow bucket)
          └─► Trace 4bf9…: payments-svc span 700 ms → stripe call 650 ms
                 └─► Logs filtered by trace_id=4bf9…: "retrying stripe after 429, attempt 3"
```

## Metrics and Prometheus

### Metric types
- **Counter:** only goes up (requests total, errors total). You query its rate: `rate(http_requests_total[5m])`.
- **Gauge:** goes up and down (memory in use, queue depth, active connections).
- **Histogram:** observations counted in buckets (request duration), so you can compute percentiles across instances: `histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))`. Native histograms in recent Prometheus versions make buckets cheaper and more precise.
- **Summary:** client-side percentiles; can't be aggregated across instances. Prefer histograms.

**Why counters only go up.** If a counter reported "requests in the last minute", a scrape that missed a minute would lose data, and two Prometheus servers scraping at different moments would disagree. A monotonic counter ("requests since the process started") never loses information: `rate()` computes the per-second increase between any two samples, and handles restarts (the counter dropping to zero) automatically.

**How a histogram gives a percentile.** The app counts each request into cumulative buckets: `≤50ms`, `≤100ms`, `≤250ms`, `≤500ms`, `≤1s`, `+Inf`. Because these are just counters, Prometheus can add them up across all 20 pods and then estimate "the duration below which 99% of requests fall". You can't do that with per-pod percentiles: the average of 20 pods' p99s isn't the fleet's p99.

### How Prometheus works
- **Pull model:** Prometheus **scrapes** `/metrics` endpoints over HTTP at an interval (for example 15–30 s), discovering targets via Kubernetes service discovery (or `ServiceMonitor`/`PodMonitor` with the Prometheus Operator).
- Stores samples in its local **TSDB** (time-series database): in-memory head block plus compressed 2-hour blocks on disk.
- **PromQL** for queries; **recording rules** precompute expensive queries; **alerting rules** fire alerts to **Alertmanager**, which groups, deduplicates, silences and routes them (PagerDuty, Slack).
- **Scaling and long-term storage:** a single Prometheus is not clustered. For HA run pairs; for global views use **federation** or, better, `remote_write` to **Thanos**, **Grafana Mimir**, **Cortex** or Amazon Managed Service for Prometheus.
- **Pushgateway** only for short-lived batch jobs.

**Why pull rather than push.** Prometheus decides what to scrape and how often, so a misbehaving app can't flood it; a target that stops responding is immediately visible (the `up` metric goes to 0); and you can curl any app's `/metrics` to see exactly what it exposes. The trade-off: short-lived jobs may finish before a scrape, which is why the Pushgateway exists for them.

```
Pods expose /metrics ◄── scrape every 15 s ── Prometheus (TSDB, rules)
                                                 ├─ alerting rules ─► Alertmanager ─► PagerDuty / Slack
                                                 ├─ remote_write ──► Mimir / Thanos / AMP (long-term, global)
                                                 └─ queried by ────► Grafana dashboards
```

### Cardinality: the thing that kills Prometheus
Every unique combination of label values is a separate time series. Labels like `user_id`, `request_id` or full URLs with IDs create millions of series and exhaust memory. Use bounded labels (route template `/orders/{id}`, status code class, method, service).

**The multiplication, with numbers.** `http_requests_total` with labels `service` (30) × `route` (50) × `method` (4) × `status` (10) × `pod` (20) is up to 1.2 million series. Add `user_id` with 100,000 users and it's effectively unbounded. Each series costs memory in Prometheus, so cardinality, not request volume, is what decides cost.

> **From your work** — You used Micrometer to expose Prometheus metrics from Spring Boot (portalBackEnd, rocketData) and Python services (EFF), Prometheus **federation**, Grafana dashboards, and failure counters (for example rocketData's failure counters). If asked what you'd improve: move from federation to remote-write into a long-term store (Mimir or Amazon Managed Prometheus), add histograms with SLO-based alerts, and add tracing.

## Grafana
Visualisation over many data sources (Prometheus, Loki, Tempo, CloudWatch, Elasticsearch, SQL). Dashboards as code (JSON in Git, or Grafana's Terraform provider), variables for environment and service, alerting, and the **LGTM stack**: **L**oki (logs), **G**rafana, **T**empo (traces), **M**imir (metrics).

**What a good service dashboard shows, top to bottom:** request rate, error rate and latency percentiles (RED) per endpoint; saturation of the service's resources (CPU and throttling, memory and GC, thread-pool and connection-pool usage and wait time); dependency health (latency and errors of each downstream call); and for workers, queue depth, lag, age of oldest message and DLQ size. Plus deploy markers, so a change in a graph can be matched to a release.

## Structured logging

### Principles
- **JSON logs** with consistent fields: `timestamp`, `level`, `service`, `version`, `trace_id`, `span_id`, `request_id`, `tenant_id`, `message`, plus event-specific fields. Machines can query them; humans can still read them.
- **Correlation IDs:** generate or accept a request ID at the edge and propagate it; include the trace ID in every log line (OpenTelemetry log bridges do it automatically).
- **Levels with meaning:** ERROR = needs attention; WARN = unexpected but handled; INFO = business events; DEBUG off in production (or dynamically enabled).
- **Never log secrets or personal data**; redact tokens, passwords, card numbers.
- **Log to stdout**; let the platform ship them (Fluent Bit / Vector / CloudWatch agent) to Loki, Elasticsearch/OpenSearch, or CloudWatch Logs.
- **Control cost:** sample noisy logs, set retention, don't log every successful request at INFO in high-volume paths (metrics are cheaper for that).

**Unstructured vs structured, side by side:**

```
Unstructured: 2026-12-09 10:14:03 ERROR Payment failed for order 8812 after 3 retries
Structured:   {"ts":"2026-12-09T10:14:03Z","level":"ERROR","service":"payments","version":"1.4.2",
               "trace_id":"4bf92f…","order_id":"8812","tenant_id":"t-7","attempts":3,
               "error":"provider_timeout","message":"payment failed"}
```

With the second, you can ask "how many `provider_timeout` errors per tenant in the last hour, for version 1.4.2?" and jump to the trace. With the first, you're writing regexes.

## Distributed tracing and OpenTelemetry

### How tracing works
A **trace** is a tree of **spans**. Each span has a name, start and end time, attributes and status, and a parent. The **trace context** (trace ID, parent span ID, sampling flag) travels between services in headers, standardised as **W3C `traceparent`**. For async messaging, put the context in message headers (Kafka headers, SQS message attributes) so the consumer continues the trace (or links to it).

```
trace 4bf9…  [ API gateway  ─────────────────────────────── 820 ms ]
               [ orders-svc  ──────────────────────── 790 ms ]
                  [ postgres SELECT  ── 40 ms ]
                  [ payments-svc  ─────────────────── 700 ms ]   ← the slow part
                       [ HTTP POST stripe  ─────────── 650 ms ]
```

**How the context travels.** The gateway starts a trace and sends `traceparent: 00-4bf92f…-a3ce929d…-01` (version, trace ID, its span ID, "sampled") with its call to orders. Orders' instrumentation reads the header, creates a child span with the same trace ID and the gateway's span as parent, and adds its own span ID to the header on its calls to payments. Every service reports its spans to a collector, which reassembles the tree by trace ID. If any hop drops the header (a hand-written HTTP client, a queue without header propagation), the trace breaks into disconnected pieces.

### Sampling
- **Head sampling:** decide at the start (keep 5%). Cheap, but may miss the rare slow or failed requests.
- **Tail sampling:** decide after the trace completes (keep all errors and slow traces, 1% of the rest). Better signal, needs a buffering collector tier.

### OpenTelemetry (OTel)
The vendor-neutral CNCF standard for generating and shipping telemetry:
- **API and SDKs** per language; **auto-instrumentation** (Java agent, Python, Node, .NET) covers HTTP servers and clients, JDBC, Kafka clients, gRPC, with no code changes.
- **OTLP:** the wire protocol.
- **Collector:** receives, processes (batching, redaction, tail sampling, attribute enrichment with Kubernetes metadata) and exports to any back end (Tempo, Jaeger, X-Ray, Datadog, Honeycomb, Prometheus).
- Deployed as an agent (DaemonSet) plus a gateway tier.
- Why it matters: **instrument once, switch vendors freely**; one context propagates across metrics, logs and traces.

```
App (OTel SDK / Java agent) ─OTLP─► Collector agent (DaemonSet: adds k8s metadata, batches)
                                       ─► Collector gateway (tail sampling, redaction)
                                            ├─► Tempo / Jaeger / X-Ray   (traces)
                                            ├─► Prometheus / Mimir       (metrics)
                                            └─► Loki / OpenSearch        (logs)
```

## What to measure: RED, USE and the golden signals
- **RED** (for request-driven services): **R**ate, **E**rrors, **D**uration.
- **USE** (for resources: CPU, memory, disks, connection pools, queues): **U**tilisation, **S**aturation, **E**rrors.
- **Google's four golden signals:** latency, traffic, errors, saturation.
- **Business metrics:** orders per minute, payments succeeded; often the fastest way to spot real problems.
- For queues and streams: depth or lag, **age of the oldest message**, processing rate, DLQ size.

**RED vs USE, when to use which.** RED describes how a *service* looks from its callers' point of view: are requests succeeding, and how fast? USE describes whether a *resource* is the bottleneck: is the connection pool full, are threads waiting? You alert on RED (users feel it) and debug with USE (it tells you why).

### Percentiles, not averages
Averages hide pain. A p50 of 50 ms with a p99 of 3 s means 1 in 100 requests is terrible, and a page that makes 20 backend calls hits a p99 on most page loads. Track p50, p95, p99 (and p99.9 for critical paths). Never average percentiles across instances; aggregate histograms.

**The fan-out maths.** If one backend call has a 1% chance of being slow (its p99), a page that makes 20 such calls has a 1 − 0.99²⁰ ≈ 18% chance of hitting at least one slow call. Tail latency of individual services becomes *typical* latency for users of composite pages. That's why seniors care about p99 and p99.9, not averages.

## Alerting that people trust
- **Alert on symptoms users feel** (error rate, latency SLO burn, availability), not every cause (CPU 80% is a dashboard, not a page).
- **SLO burn-rate alerts:** page when you're burning the monthly error budget fast (for example 14.4× the sustainable rate over 1 hour and 5 minutes → about 2% of the budget gone), ticket when slowly (6× over 6 hours). Multi-window, multi-burn-rate alerts are the standard.
- Every page must be **actionable**, with a **runbook** link. Cut noisy alerts ruthlessly; alert fatigue is how real incidents get missed.
- Severity routing: page for user impact now; ticket or Slack for things that can wait.
- Alert on the **absence** of data too (a dead exporter looks like "all fine").

**Why burn rate, explained.** With a 99.9% SLO over 30 days, "burning at 1×" means you'll use exactly the whole error budget by the end of the month. Burning at 14.4× for an hour uses 2% of the monthly budget in that hour: if it continues, you'll exhaust the budget in about two days, so page someone now. Burning at 1.5× isn't urgent tonight, but it'll exhaust the budget before month end, so open a ticket. The two windows (1 hour *and* 5 minutes) make sure the alert fires quickly and also stops quickly once the problem is fixed.

## Say it

> **30 seconds** — I use three correlated signals: metrics in Prometheus for health and alerting, traces through OpenTelemetry to see where time goes across services, and structured JSON logs with the trace ID in every line for the details. I alert on user-facing SLOs with burn rates, not on CPU, and I watch percentiles, not averages, while keeping metric labels low-cardinality.

> **2 minutes** — I instrument services with OpenTelemetry so metrics, traces and logs share context. Metrics, in Prometheus, cover RED for every service and USE for resources like pools and queues, with histograms so I can get accurate percentiles; I keep label cardinality bounded. Traces show where time goes across services, with W3C trace context propagated through HTTP and message headers, and tail sampling to keep every error and slow trace. Logs are structured JSON with the trace ID in every line, so from an alert I can jump to an exemplar trace and then to the exact logs. Alerts are based on SLOs with burn-rate thresholds, so we page on user impact rather than on CPU, and every page links to a runbook. Grafana sits on top for dashboards.

## Scenario: troubleshooting increasing latency

<details class="q"><summary>Application latency has been creeping up over two days. How do you troubleshoot it?</summary>

1. **Scope it:** which endpoints, which percentile (p50 vs p99), which instances, regions, tenants? All endpoints suggests a shared resource; one endpoint suggests its query or dependency. Correlate the start time with deploys, config changes, traffic growth, data growth.
2. **Traces:** pull slow traces and see which span grew: the database, a downstream service, a third-party call, or time inside our own code.
3. **Saturation (USE):** CPU and CPU throttling, memory and GC pauses (JVM GC logs, heap after GC creeping up suggests a leak), thread pool and connection pool **wait times**, queue depths, file descriptors.
4. **Database:** slow query log or `pg_stat_statements` sorted by total time; growing tables changing plans; lock waits; replica lag; index or table bloat from a blocked vacuum; connection count.
5. **Dependencies:** downstream p99s; retries amplifying (a retry storm looks like slowness); DNS latency; TLS handshakes without connection reuse.
6. **Infrastructure:** noisy neighbours, a node with a degraded disk, cross-AZ traffic after a rescheduling, a cache hit rate drop.
7. **Mitigate first** if users suffer (roll back, scale out, shed load), then fix the root cause, and add the missing alert or dashboard that would have caught it earlier.

A gradual creep over days usually means **growth**: data volume (queries slowing as tables grow), memory leak (GC time increasing), or a cache becoming less effective. A step change usually means a **deploy or config change**.

</details>

<details class="q"><summary>Your Prometheus server keeps running out of memory. What's going on?</summary>

Almost always **cardinality**: a label with unbounded values (user IDs, request IDs, raw URLs, pod names on high-churn jobs, error messages). Check `prometheus_tsdb_head_series` and the TSDB status page's top series by metric and label. Fix: remove or bucket the label at the source (route templates instead of URLs), drop it with `metric_relabel_configs`, shorten retention on the local instance and remote-write to a scalable store, and shard scraping if the series count is legitimately large.

</details>

<details class="q"><summary>Interview: you join a team with no observability. What do you add first?</summary>

The things that tell us when users are hurting, then the things that tell us why. First: RED metrics for every service at the edge and per endpoint (rate, errors, latency histograms), and an SLO-based alert on the main user journeys, so we stop learning about outages from customers. Second: structured JSON logs with a request or trace ID, shipped centrally with retention. Third: OpenTelemetry auto-instrumentation for traces, starting with the Java agent so we get HTTP, JDBC and Kafka spans without code changes. Then USE metrics for pools and queues, dashboards per service, runbooks for each alert, and business metrics. I'd keep it vendor-neutral with OTel so the back end can change later.

</details>

<details class="q"><summary>Interview: how do you trace a request through Kafka or SQS?</summary>

The producer's instrumentation injects the trace context (`traceparent`) into message headers (Kafka record headers, SQS message attributes). The consumer extracts it when it processes the message and either continues the same trace (a child span) or, more commonly for batch or long-delayed processing, starts a new trace with a **span link** to the producer's span, so the two traces are connected without one trace lasting hours. The OTel Java agent does this automatically for the Kafka client and AWS SDK; hand-rolled consumers need to do it explicitly, or traces stop at the queue.

</details>

## Traps
- Averages instead of percentiles; averaging percentiles.
- Unbounded label cardinality.
- Paging on causes (CPU) instead of symptoms (SLOs).
- Tracing that stops at message queues because context isn't propagated in headers.
- Logs without correlation IDs.
- Head sampling at 1% and then wondering why you can't find the failed requests.
- Health that looks fine because the exporter died: no alert on missing data.
