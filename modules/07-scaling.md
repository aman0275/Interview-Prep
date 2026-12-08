# Scaling and load balancing

## Horizontal vs vertical scaling

### Understand
When one server can't keep up you either get a **bigger server** (vertical, scale up) or **more servers** (horizontal, scale out). Vertical is simple and has a ceiling; horizontal is near-limitless and forces you to solve distribution problems.

### Compare

| | Vertical (scale up) | Horizontal (scale out) |
|---|---|---|
| How | Bigger instance: more CPU, RAM, IOPS | More instances behind a load balancer |
| Code changes | None | Service must be stateless or state must be partitioned |
| Ceiling | The largest instance (hundreds of vCPUs, terabytes of RAM) | Practically none for stateless tiers |
| Availability | Single point of failure | Redundancy built in |
| Cost curve | Non-linear at the top end | Roughly linear; can use small, cheap or Spot instances |
| Downtime to change | Often a restart | None: add or remove nodes live |
| Best for | Databases (first), legacy apps, quick wins | Stateless web and API tiers, workers |

### In production
The usual path: scale the **stateless tier horizontally** from day one (it's cheap to do), scale the **database vertically** as long as you can (it's the hardest thing to distribute), add **read replicas and caching**, and **shard** only when write volume or data size truly outgrows the biggest box.

### The prerequisite for horizontal scaling: statelessness
Move state out of the process: sessions into Redis or signed tokens (JWT), uploads to S3, caches to a shared tier (or accept per-node caches), scheduled jobs behind a lock or a single scheduler. Then any request can go to any instance.

### Say it
> **30 seconds** — Vertical scaling means a bigger machine: no code changes, but there's a ceiling and it's a single point of failure. Horizontal scaling means more machines behind a load balancer: near-unlimited and more available, but the service must be stateless or its data partitioned. My default is horizontal for stateless services from the start, vertical for the database for as long as it lasts, then replicas, caching and finally sharding.

## Load balancing

### Understand
A load balancer spreads requests across healthy instances, hides instance churn behind one address, and removes failed instances via health checks.

### Layer 4 vs layer 7

| | L4 (transport) | L7 (application) |
|---|---|---|
| Sees | IPs, ports, TCP/UDP | HTTP: paths, headers, cookies, gRPC methods |
| Can do | Forward connections; very fast; TLS passthrough | Path/host routing, header rewrites, TLS termination, auth, retries, canary weights |
| Cost | Cheapest, lowest latency | More CPU per request |
| AWS | NLB | ALB, API Gateway |
| Others | HAProxy (TCP mode), IPVS | NGINX, Envoy, HAProxy (HTTP mode), Traefik |

**gRPC trap:** gRPC uses long-lived HTTP/2 connections. An L4 balancer balances *connections*, not requests, so one client may pin to one backend. Use an L7 balancer (Envoy, ALB with gRPC support, a mesh) or client-side load balancing.

### Algorithms

| Algorithm | How | Good for |
|---|---|---|
| Round robin (weighted) | Next server in turn | Uniform, short requests |
| Least connections / least outstanding requests | Server with fewest active requests | Uneven request durations (ALB offers least outstanding requests) |
| **Power of two choices** | Pick two at random, send to the less loaded | Near-optimal with little coordination; used by Envoy and NGINX |
| IP hash / consistent hashing | Same client or key → same server | Cache affinity, sticky state; consistent hashing minimises reshuffling when servers change |
| Latency-aware (EWMA) | Prefer fastest recently | Heterogeneous backends |

### Consistent hashing
Place servers (and many **virtual nodes** per server) on a hash ring; a key goes to the next server clockwise. Adding or removing a server moves only about 1/N of keys, instead of almost all of them with `hash % N`. Used by load balancers for cache affinity, by Cassandra and DynamoDB for partitioning, and by client-side cache sharding.

### Health checks, draining and stickiness
- **Active health checks** (probe `/health`) plus **passive** (outlier detection: eject backends that return errors).
- **Connection draining / deregistration delay:** finish in-flight requests before removing an instance (ALB default 300 seconds; tune it).
- **Sticky sessions:** a cookie pins a client to an instance. Avoid them: they unbalance load and lose sessions on instance loss. Externalise session state instead.

### The layers of load balancing in a real stack
```
User ─► DNS (Route 53: latency/geo/failover routing)
     ─► CDN edge (CloudFront)
     ─► Regional L7 load balancer (ALB) or API Gateway
     ─► Ingress / Gateway in Kubernetes (NGINX, Envoy)
     ─► Service (kube-proxy / eBPF) ─► Pods
     ─► Client-side or mesh balancing for service-to-service calls
```

## Auto-scaling

### Understand
Auto-scaling adds capacity as load rises and removes it as load falls, so you pay for what you use and survive peaks.

### Strategies
- **Target tracking:** "keep average CPU at 60%" or "keep requests per target at 1,000". The default choice.
- **Step scaling:** add N instances when a metric crosses thresholds; more control for spiky workloads.
- **Scheduled:** scale up before a known peak (9 a.m. traffic, a sale, a marketing email).
- **Predictive:** ML on historical patterns (AWS predictive scaling) for recurring daily cycles.
- **Queue-based:** scale workers on backlog per worker (SQS depth ÷ messages a worker handles in the target time) or Kafka lag.

### Choosing the metric
- **CPU** is fine for CPU-bound services; misleading for I/O-bound ones.
- **Requests per instance** or **concurrency** suits web tiers.
- **Queue depth, lag, or age of oldest message** suits workers.
- **Latency** is a symptom: good for alerting, risky for scaling (if the DB is the bottleneck, adding app servers makes it worse).

### The things that make scaling slow
Instance boot time, image pull, JVM warm-up and JIT, cache warm-up, health check grace periods, and node provisioning in Kubernetes. Real scale-up can take 2–5 minutes. Mitigations: keep headroom (target 50–60% not 90%), over-provision with low-priority placeholder pods, pre-pull images, scheduled scale-ups, and smaller, faster-starting images.

### Stabilisation and flapping
Scale up fast and scale down slowly (cooldowns, stabilisation windows), or you thrash.

> **From your work** — Your KEDA setup scaled on Kafka lag plus SQS depth: at a combined backlog of 3 or more, go to 7 pods, otherwise 1, with a 60-second scale-up and 300-second scale-down stabilisation. Explain *why* the scale-down is slower: jobs ran for hours, and scaling down too eagerly would interrupt work, so you also had the graceful drain guard and a long termination grace period.

## Handling millions of requests: the shape of the answer

A system serving millions of requests isn't one trick. It's layers, each removing load from the next:

1. **CDN and edge caching** for static assets and cacheable API responses.
2. **Stateless app tier** behind L7 load balancers, autoscaled.
3. **Caching** (Redis) in front of the database for hot reads.
4. **Database:** read replicas, connection pooling, good indexes; sharding when needed.
5. **Async processing:** queues for anything that doesn't need to finish within the request.
6. **Rate limiting and load shedding** at the edge to protect the core.
7. **Observability** to find the next bottleneck.

**Back-of-envelope:** 1 million requests per day is only about 12 per second on average. 100 million per day is about 1,160 per second average, maybe 3,000–5,000 at peak. A single well-tuned service instance handles hundreds to thousands of simple requests per second; the database is usually the real limit.

## Scenario: the sudden 10x traffic spike

<details class="q"><summary>Traffic jumps 10x in five minutes. What happens, and what do you do?</summary>

**Immediately (stabilise):**
1. Check dashboards: which tier saturates first? Usually the database or a downstream dependency, not the app tier.
2. Make sure autoscaling is actually firing; if it's too slow, manually raise minimum capacity.
3. Turn on load shedding and rate limits: protect core flows (checkout, login) and shed or degrade non-essential ones (recommendations, analytics, search suggestions). Serve stale cache where acceptable.
4. Check whether it's legitimate traffic or an attack or bot surge (WAF rules, per-client limits).

**Why it hurts:** autoscaling takes minutes; caches are cold for new keys; connection pools multiply with instances and exhaust database connections; downstream third parties rate-limit you; retries amplify everything.

**Design for next time:**
- Headroom: run at 50–60% utilisation; set minimums for known peaks; scheduled scaling before events.
- CDN and cache the hot paths; request coalescing for hot keys.
- Queue writes that can be asynchronous so the database absorbs a smooth rate.
- Connection pooling via a proxy (RDS Proxy, PgBouncer) so more app instances don't mean more DB connections.
- Rate limits per client, circuit breakers and bulkheads to stop cascades.
- Load-test at 10x and run game days.

</details>

<details class="q"><summary>Adding app servers made latency worse. Why?</summary>

The bottleneck wasn't the app tier. More instances means more concurrent queries and more database connections, so the database (or a downstream service, or a shared lock) saturates further, and contention rises. Classic signs: DB CPU or connection count at the limit, lock waits, connection-pool wait time in the app. Fix the actual bottleneck: query optimisation and indexes, caching, read replicas, connection pooling, or queueing writes. Then cap app concurrency to what the database can handle.

</details>

## Traps
- Saying "just add more servers" without checking where the bottleneck is.
- Scaling on CPU for an I/O-bound service.
- Forgetting that horizontal scaling multiplies database connections.
- Sticky sessions as a scaling strategy.
