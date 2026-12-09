# Running Spring Boot in production: Actuator, metrics, logging, shutdown, containers and startup
<!-- day: 7 | short: Production operations -->

A senior engineer is judged on how their services behave at 3 a.m.: can you see what's happening, do deploys drop requests, does the pod get OOMKilled, does it start fast enough to autoscale? This module covers the operational side of Spring Boot: Actuator and probes, Micrometer metrics done right, logging, graceful shutdown, container and JVM settings, startup time and the tuning knobs that matter. The core track's [observability module](#22-observability) covers the wider stack (Prometheus, Grafana, tracing backends).

## Actuator

| Endpoint | Shows | Exposure |
|---|---|---|
| `/actuator/health` (+ `/liveness`, `/readiness`) | Health and probe groups | Exposed; details only to authorised users |
| `/actuator/prometheus` | Metrics in Prometheus format | Internal network or authenticated |
| `/actuator/info` | Build, git, version info | Fine to expose |
| `/actuator/metrics/{name}` | Individual metrics with tags | Internal |
| `/actuator/env`, `/configprops` | Resolved configuration (values sanitised) | Locked down |
| `/actuator/loggers` | View and **change log levels at runtime** | Locked down; very useful in incidents |
| `/actuator/threaddump`, `/heapdump` | Diagnostics | Locked down (heap dumps contain data) |
| `/actuator/conditions`, `/beans`, `/mappings` | Auto-config report, beans, routes | Dev or locked down |

- Expose only what you need (`management.endpoints.web.exposure.include=health,info,prometheus`), consider a separate management port (`management.server.port=8081`) not routed publicly, and secure the rest.

### Health and Kubernetes probes
- `management.endpoint.health.probes.enabled=true` (automatic on Kubernetes) adds `/actuator/health/liveness` and `/actuator/health/readiness`.
- **Liveness** reflects the application's internal state (`LivenessState.CORRECT/BROKEN`); do **not** include databases or downstream services, or a dependency blip restarts every pod.
- **Readiness** (`ACCEPTING_TRAFFIC/REFUSING_TRAFFIC`) can include critical dependencies via health groups: `management.endpoint.health.group.readiness.include=readinessState,db,redis`.
- During startup, readiness is false until `ApplicationReadyEvent`; during shutdown it flips to refusing traffic first.
- Add a **startup probe** for slow starters so liveness doesn't kill a pod that's still booting.
- Custom health indicators (`HealthIndicator` beans) for things like "Kafka consumer assigned" or "model index loaded", but keep them cheap; they run on every probe.

## Metrics with Micrometer
- Micrometer is a facade (like SLF4J for metrics) with registries for Prometheus, Datadog, CloudWatch and others.
- **Auto-instrumented:** HTTP server requests (`http.server.requests` by URI template, method, status, outcome), JVM memory, GC, threads, class loading, CPU, Tomcat, **HikariCP** (active, idle, pending, acquire time), executors, caches (Caffeine/Redis with `recordStats`), Kafka clients, Spring Data repositories, `RestClient`/`WebClient` calls.

```java
@Component
class IngestionMetrics {
    private final MeterRegistry registry;
    private final Timer fileTimer;
    IngestionMetrics(MeterRegistry registry) {
        this.registry = registry;
        this.fileTimer = Timer.builder("ingestion.file.duration")
            .publishPercentileHistogram()                       // lets Prometheus compute p95/p99 across pods
            .serviceLevelObjectives(Duration.ofMinutes(1), Duration.ofMinutes(10))
            .register(registry);
    }
    void rowFailed(FailureReason reason) {                   // enum keeps the tag bounded
        registry.counter("ingestion.rows.failed", "reason", reason.name()).increment();
    }
}
```
- **Percentiles across pods:** client-side percentiles (`publishPercentiles`) can't be aggregated; use **histograms** (`publishPercentileHistogram`) and compute quantiles in Prometheus (`histogram_quantile`).
- **SLO buckets** (`serviceLevelObjectives`) let you count "requests under 300 ms" precisely for SLO dashboards.
- **Cardinality:** tags must be bounded (status class, endpoint template, reason enum), never user IDs, raw URLs or exception messages.
- **Common tags** for every metric: application, environment, region (`management.metrics.tags.application=…`).
- **Observation API** (Boot 3): `@Observed` or `Observation.createNotStarted(...)` produces a timer **and** a trace span from one instrumentation point.

> **From your work** — Your production setup was Micrometer/Prometheus metrics with **failure counters**, Grafana dashboards and a Prometheus federation scrape rule, and you owned on-call and RCA with them. The best metric story you have is the one that was missing: after the silent-data-loss incident, recording a failure reason at every skipped row turns "zero rows, zero failures, SUCCESS" into a visible counter. Alerting on rows processed = 0 is the symptom-based alert that would have caught it.

## Logging
- Boot uses Logback by default via SLF4J; configure with `logging.level.*` and `logback-spring.xml` (profile-specific blocks).
- **Structured JSON logs** in production (Boot 3.4+ has built-in `logging.structured.format.console=ecs|logstash`), with trace ID, span ID, tenant and request ID from MDC.
- Log at boundaries with context, once per error (don't log and rethrow at every layer); WARN for handled-but-unusual, ERROR for things someone must look at.
- Parameterised messages (`log.info("Processed {} rows for {}", n, uploadId)`), never string concatenation in hot paths; never log secrets, tokens or personal data.
- Change levels at runtime through `/actuator/loggers` during incidents instead of redeploying.

## Graceful shutdown
```yaml
server:
  shutdown: graceful                       # stop accepting, finish in-flight requests
spring:
  lifecycle:
    timeout-per-shutdown-phase: 30s        # per SmartLifecycle phase
```
```seq
title: Pod shutdown, graceful
participants: Kubernetes, Endpoints, Pod (Spring), Listeners
Kubernetes -> Endpoints: remove pod
Kubernetes -> Pod (Spring): preStop sleep, then SIGTERM
Pod (Spring) -> Pod (Spring): readiness = REFUSING
Pod (Spring) -> Pod (Spring): finish in-flight requests
Pod (Spring) -> Listeners: SmartLifecycle stop()
Listeners -> Listeners: pause, drain jobs
Listeners --> Pod (Spring): drained
Pod (Spring) --> Kubernetes: exit 0
note Kubernetes..Pod (Spring): SIGKILL if grace period ends first
```

What happens on SIGTERM:
1. Kubernetes removes the pod from Service endpoints (asynchronously) and sends SIGTERM.
2. Spring publishes readiness `REFUSING_TRAFFIC`, the web server stops accepting new requests and waits for active ones.
3. `SmartLifecycle` beans stop in reverse phase order (listener containers, schedulers, your drain logic).
4. `@PreDestroy` methods and executors shut down; the context closes.
- Because endpoint removal is asynchronous, add a short **`preStop` sleep** (5–10 s) so the load balancer stops sending traffic before the server stops accepting it.
- `terminationGracePeriodSeconds` must exceed the total drain time or Kubernetes sends SIGKILL.

> **From your work** — ScaleDownGuard is your production example: a `SmartLifecycle` bean that pauses Kafka and SQS listeners, acquires all semaphore permits and drains in-flight file jobs for up to 7,200 s, with `server.shutdown=graceful` and a pod grace period of 7,320 s so neither Kubernetes nor Karpenter's node consolidation kills a job mid-file. Explain the arithmetic: drain timeout plus a margin must fit inside the grace period.

## Containers and JVM settings
- Base image: a slim JRE (Temurin, Corretto, distroless), non-root user, layered jar for small diffs.
- **Memory:** `-XX:MaxRAMPercentage=70–75` rather than a fixed `-Xmx`; leave room for metaspace, threads, direct buffers. Kubernetes memory request = limit for predictable behaviour.
- **CPU:** very low CPU limits cause throttling (latency spikes, slow GC, slow startup). Many teams set CPU requests but no CPU limit for JVM services, or generous limits.
- `-XX:+ExitOnOutOfMemoryError` plus heap dumps to a volume; `-XX:ActiveProcessorCount` if the JVM misjudges CPUs.
- Set `JAVA_TOOL_OPTIONS` in the deployment so flags change without rebuilding images.

> **From your work** — Your images were multi-stage Maven → JRE builds, deployed to AKS and later EKS, with HPA first and then KEDA scaling on queue depth and lag, and Karpenter on-demand nodes (not Spot, because Spot's 2-minute notice can't cover 1–2 hour file jobs). That last decision is a good example of letting workload behaviour drive infrastructure choices.

## Startup time
Startup matters for autoscaling, deploy speed and cost.

| Technique | Effect | Trade-off |
|---|---|---|
| Fewer starters, narrower component scan | Fewer beans and auto-configs | Requires discipline |
| `spring.main.lazy-initialization=true` | Faster startup | Errors appear at first use; first requests slower |
| **Class Data Sharing (AppCDS)** | 20–40% faster startup by reusing parsed classes | Extra build step (Boot 3.3 supports it easily) |
| **CRaC** (checkpoint/restore) | Near-instant restore of a warmed JVM | Linux-only, special JDK, care with open resources |
| **Spring AOT + GraalVM native image** | Starts in tens of ms, lower memory | Long builds, reflection config, no JIT peak, some libraries unsupported |
| Virtual threads, tuned pools | Doesn't speed startup but reduces threads | — |

Measure with `ApplicationStartup` (`BufferingApplicationStartup` + `/actuator/startup`) to see which beans are slow.

## Tuning knobs worth knowing
- **Tomcat:** `server.tomcat.threads.max` (200), `accept-count`, `max-connections`, `connection-timeout`, keep-alive; size against downstream bottlenecks.
- **HikariCP:** `maximum-pool-size` (budget across pods), `connection-timeout` (fail fast), `max-lifetime` (below DB/proxy idle limits), `leak-detection-threshold`.
- **Executors:** explicit `ThreadPoolTaskExecutor` sizes and queue capacity; `spring.task.execution.*` for the default async executor; scheduling pool size.
- **Jackson:** reuse the auto-configured mapper; avoid per-request mapper creation.
- **Caches:** bounded sizes and TTLs, with stats exported.
- **Virtual threads:** `spring.threads.virtual.enabled=true` (Boot 3.2+, Java 21+) for I/O-heavy services.

> **From your work** — HikariCP **50 → 20 per pod** against RDS connection limits is your canonical tuning story; pair it with the async pool shape (core 20, max 40, queue 500, `CallerRunsPolicy`) and explain how each is sized against the database and the autoscaler's maximum replicas.

## Deployments
- Rolling updates with `maxUnavailable: 0`, `maxSurge: 1` and readiness gates; **PodDisruptionBudgets** so node drains don't take all replicas.
- **Backward-compatible releases:** database migrations expand before code changes and contract after; APIs and events stay compatible for one version.
- Canary or blue-green for risky changes, with automated rollback on error rate or latency.
- Feature flags to decouple deploy from release.

## Say it

> **30 seconds** — I expose health, info and Prometheus metrics through Actuator, keep liveness to the process itself and put dependencies in readiness. Micrometer gives HTTP, JVM, Hikari and executor metrics automatically; I add business counters with bounded tags and histograms for percentiles across pods. Logs are structured JSON with trace IDs. Shutdown is graceful: readiness flips, in-flight work drains through SmartLifecycle, and the pod grace period covers the drain. Containers use MaxRAMPercentage, and startup is measured and improved with CDS or AOT if autoscaling needs it.

> **2 minutes** — Operationally, I want to know a service is healthy, see why when it isn't, deploy without dropping work, and scale quickly. Actuator gives probes: liveness only checks the app itself, readiness includes the database and anything without which the pod shouldn't get traffic, and a startup probe protects slow boots. Micrometer instruments HTTP, JVM, Hikari, executors and Kafka out of the box; I add business metrics like rows processed and failures by reason, publish histograms so p99 works across pods, and keep tags bounded. Logs are JSON with trace and tenant IDs, and I change log levels through Actuator during incidents. On shutdown, readiness flips first, a preStop sleep lets endpoints update, the server stops accepting, and SmartLifecycle beans stop consumers and drain; in our ingestion service that drain could take two hours, so the grace period was 7,320 seconds. Containers use percentage-based heap sizing with headroom, no tight CPU limits, and exit on OOM with a heap dump. Pools are sized against the database's total budget across max replicas, which is why we cut Hikari from 50 to 20 per pod.

## Scenarios

<details class="q"><summary>During every deploy, clients see a burst of 502s. What's wrong and how do you fix it?</summary>

Pods are stopped while still receiving traffic: Kubernetes removes endpoints asynchronously, so the load balancer keeps routing for a few seconds after SIGTERM, and without graceful shutdown in-flight requests are cut. Fix: `server.shutdown=graceful`, a `preStop` sleep of 5–10 s, readiness that flips on shutdown, a grace period longer than the drain, `maxUnavailable: 0` with surge, and readiness probes so new pods only receive traffic when ready.
</details>

<details class="q"><summary>Your p99 latency dashboard averages the p99 reported by each pod. Why is that wrong?</summary>

Percentiles can't be averaged: the average of per-pod p99s isn't the p99 of all requests (a pod with few slow requests skews it). Publish histograms (`publishPercentileHistogram`) and compute `histogram_quantile(0.99, sum by (le) (rate(http_server_requests_seconds_bucket[5m])))` across pods.
</details>

<details class="q"><summary>Kubernetes keeps restarting pods during a database outage, making recovery slower. Why?</summary>

The liveness probe includes the database health indicator, so when the database is down every pod fails liveness and is restarted, then restarts again on boot, and comes back cold when the database recovers. Liveness should only reflect the process (deadlocks, broken state); dependencies belong in readiness, which takes pods out of rotation without restarting them.
</details>

<details class="q"><summary>Your service takes 90 seconds to start and autoscaling can't keep up with spikes. What do you do?</summary>

Measure first with `/actuator/startup` to find slow beans (eager cache warm-ups, schema validation, huge component scans, remote calls at startup). Move non-critical warm-up to after readiness or make it lazy, trim auto-configurations, enable AppCDS, consider CRaC or native images if the service fits. On the scaling side, scale on leading signals (queue depth, lag) rather than CPU, keep a minimum replica buffer, and pre-scale for known peaks.
</details>

## Traps

- Liveness probes that check dependencies.
- Exposing `/env` or `/heapdump` publicly.
- Averaging percentiles.
- High-cardinality tags.
- No preStop delay.
- Grace period shorter than the drain.
- Fixed `-Xmx` equal to the memory limit.
- Tight CPU limits on JVMs.
- Lazy initialisation hiding wiring errors in production.
