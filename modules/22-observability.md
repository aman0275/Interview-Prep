# Observability: metrics, logs, traces and alerting

## Understand

**Monitoring** tells you *whether* something is wrong (known failure modes, dashboards, alerts). **Observability** lets you ask *why* about failures you didn't predict, by exploring rich telemetry. In distributed systems a single request crosses many services, so you need to correlate what happened across all of them.

### The signals

| Signal | What it is | Answers | Cost profile |
|---|---|---|---|
| **Metrics** | Numeric time series with labels | Is it healthy? How much? Trends, alerting | Cheap per data point; **cardinality** is the danger |
| **Logs** | Timestamped events with detail | What exactly happened in this case? | Expensive at volume |
| **Traces** | A request's path through services, as timed spans | Where did the time go? Which service failed? | Sampling keeps it affordable |
| **Profiles** | Where CPU and memory go inside code (continuous profiling) | Which function is hot? | Growing adoption (Pyroscope, Parca) |

The power is in **correlation**: an alert on a metric → exemplar trace showing the slow span → logs for that trace ID.

## Metrics and Prometheus

### Metric types
- **Counter:** only goes up (requests total, errors total). You query its rate: `rate(http_requests_total[5m])`.
- **Gauge:** goes up and down (memory in use, queue depth, active connections).
- **Histogram:** observations counted in buckets (request duration), so you can compute percentiles across instances: `histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))`. Native histograms in recent Prometheus versions make buckets cheaper and more precise.
- **Summary:** client-side percentiles; can't be aggregated across instances. Prefer histograms.

### How Prometheus works
- **Pull model:** Prometheus **scrapes** `/metrics` endpoints over HTTP at an interval (for example 15–30 s), discovering targets via Kubernetes service discovery (or `ServiceMonitor`/`PodMonitor` with the Prometheus Operator).
- Stores samples in its local **TSDB** (time-series database): in-memory head block plus compressed 2-hour blocks on disk.
- **PromQL** for queries; **recording rules** precompute expensive queries; **alerting rules** fire alerts to **Alertmanager**, which groups, deduplicates, silences and routes them (PagerDuty, Slack).
- **Scaling and long-term storage:** a single Prometheus is not clustered. For HA run pairs; for global views use **federation** or, better, `remote_write` to **Thanos**, **Grafana Mimir**, **Cortex** or Amazon Managed Service for Prometheus.
- **Pushgateway** only for short-lived batch jobs.

### Cardinality: the thing that kills Prometheus
Every unique combination of label values is a separate time series. Labels like `user_id`, `request_id` or full URLs with IDs create millions of series and exhaust memory. Use bounded labels (route template `/orders/{id}`, status code class, method, service).

> **From your work** — You used Micrometer to expose Prometheus metrics from Spring Boot (portalBackEnd, rocketData) and Python services (EFF), Prometheus **federation**, Grafana dashboards, and failure counters (for example rocketData's failure counters). If asked what you'd improve: move from federation to remote-write into a long-term store (Mimir or Amazon Managed Prometheus), add histograms with SLO-based alerts, and add tracing.

## Grafana
Visualisation over many data sources (Prometheus, Loki, Tempo, CloudWatch, Elasticsearch, SQL). Dashboards as code (JSON in Git, or Grafana's Terraform provider), variables for environment and service, alerting, and the **LGTM stack**: **L**oki (logs), **G**rafana, **T**empo (traces), **M**imir (metrics).

## Structured logging

### Principles
- **JSON logs** with consistent fields: `timestamp`, `level`, `service`, `version`, `trace_id`, `span_id`, `request_id`, `tenant_id`, `message`, plus event-specific fields. Machines can query them; humans can still read them.
- **Correlation IDs:** generate or accept a request ID at the edge and propagate it; include the trace ID in every log line (OpenTelemetry log bridges do it automatically).
- **Levels with meaning:** ERROR = needs attention; WARN = unexpected but handled; INFO = business events; DEBUG off in production (or dynamically enabled).
- **Never log secrets or personal data**; redact tokens, passwords, card numbers.
- **Log to stdout**; let the platform ship them (Fluent Bit / Vector / CloudWatch agent) to Loki, Elasticsearch/OpenSearch, or CloudWatch Logs.
- **Control cost:** sample noisy logs, set retention, don't log every successful request at INFO in high-volume paths (metrics are cheaper for that).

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

## What to measure: RED, USE and the golden signals
- **RED** (for request-driven services): **R**ate, **E**rrors, **D**uration.
- **USE** (for resources: CPU, memory, disks, connection pools, queues): **U**tilisation, **S**aturation, **E**rrors.
- **Google's four golden signals:** latency, traffic, errors, saturation.
- **Business metrics:** orders per minute, payments succeeded; often the fastest way to spot real problems.
- For queues and streams: depth or lag, **age of the oldest message**, processing rate, DLQ size.

### Percentiles, not averages
Averages hide pain. A p50 of 50 ms with a p99 of 3 s means 1 in 100 requests is terrible, and a page that makes 20 backend calls hits a p99 on most page loads. Track p50, p95, p99 (and p99.9 for critical paths). Never average percentiles across instances; aggregate histograms.

## Alerting that people trust
- **Alert on symptoms users feel** (error rate, latency SLO burn, availability), not every cause (CPU 80% is a dashboard, not a page).
- **SLO burn-rate alerts:** page when you're burning the monthly error budget fast (for example 14.4× the sustainable rate over 1 hour and 5 minutes → about 2% of the budget gone), ticket when slowly (6× over 6 hours). Multi-window, multi-burn-rate alerts are the standard.
- Every page must be **actionable**, with a **runbook** link. Cut noisy alerts ruthlessly; alert fatigue is how real incidents get missed.
- Severity routing: page for user impact now; ticket or Slack for things that can wait.
- Alert on the **absence** of data too (a dead exporter looks like "all fine").

## Say it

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

## Traps
- Averages instead of percentiles; averaging percentiles.
- Unbounded label cardinality.
- Paging on causes (CPU) instead of symptoms (SLOs).
- Tracing that stops at message queues because context isn't propagated in headers.
- Logs without correlation IDs.
- Head sampling at 1% and then wondering why you can't find the failed requests.
