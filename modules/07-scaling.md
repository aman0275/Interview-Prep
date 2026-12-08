# Scaling and load balancing

**What "scaling" really means.** A system is scalable if you can handle more load by adding resources, without redesigning it. "Load" can be requests per second, data size, number of users, or concurrent connections, and each stresses a different part. The skill interviewers look for isn't knowing tools; it's finding the **bottleneck** (the one component that saturates first) and removing load from it, then finding the next one.

## Horizontal vs vertical scaling

### Understand
When one server can't keep up you either get a **bigger server** (vertical, scale up) or **more servers** (horizontal, scale out). Vertical is simple and has a ceiling; horizontal is near-limitless and forces you to solve distribution problems.

> **Analogy** — A restaurant that's too busy can hire a faster chef (vertical) or open more kitchens (horizontal). The faster chef needs no new processes, but there's only so fast one person can cook, and if they're ill, nobody eats. More kitchens can feed any number of people, but now you need a way to send customers to kitchens and to make sure every kitchen has the same recipes.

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

**Why the database scales vertically first.** An app server holds no data, so ten copies are interchangeable. A database *is* the data: ten copies must agree on every write, which brings back all the replication and consistency problems from the distributed-systems modules. A bigger database instance avoids all of that. Modern instances are huge, so many companies never need to shard.

### The prerequisite for horizontal scaling: statelessness
Move state out of the process: sessions into Redis or signed tokens (JWT), uploads to S3, caches to a shared tier (or accept per-node caches), scheduled jobs behind a lock or a single scheduler. Then any request can go to any instance.

**What goes wrong if you don't.** A user logs in on instance A, which stores their session in memory. Their next request goes to instance B, which has never heard of them, and they're logged out. Or a user uploads a file to A's local disk, and B can't find it. Or every instance runs the nightly job, so it runs five times. Each of these is a piece of state that pins work to one machine. Once it's externalised, instances become disposable: autoscaling, rolling deploys and Spot instances all just work.

### Say it
> **30 seconds** — Vertical scaling means a bigger machine: no code changes, but there's a ceiling and it's a single point of failure. Horizontal scaling means more machines behind a load balancer: near-unlimited and more available, but the service must be stateless or its data partitioned. My default is horizontal for stateless services from the start, vertical for the database for as long as it lasts, then replicas, caching and finally sharding.

## Load balancing

### Understand
A load balancer spreads requests across healthy instances, hides instance churn behind one address, and removes failed instances via health checks.

**Three jobs, not one.** (1) **Distribution:** no instance is overloaded while another is idle. (2) **Abstraction:** clients use one stable address while instances come and go. (3) **Health:** traffic only goes to instances that pass checks, so a crashed instance stops receiving requests within seconds. Many also terminate TLS, so instances don't each need certificates.

### Layer 4 vs layer 7

| | L4 (transport) | L7 (application) |
|---|---|---|
| Sees | IPs, ports, TCP/UDP | HTTP: paths, headers, cookies, gRPC methods |
| Can do | Forward connections; very fast; TLS passthrough | Path/host routing, header rewrites, TLS termination, auth, retries, canary weights |
| Cost | Cheapest, lowest latency | More CPU per request |
| AWS | NLB | ALB, API Gateway |
| Others | HAProxy (TCP mode), IPVS | NGINX, Envoy, HAProxy (HTTP mode), Traefik |

**The difference in one picture.** An L4 balancer sees "a TCP connection from 1.2.3.4:5555 to port 443" and picks a backend for the whole connection without reading it. An L7 balancer terminates the connection, reads the HTTP request (`GET /api/orders`, `Host: shop.com`, cookie, headers), and then decides, per request, where it goes. That's why only L7 can route `/api/*` to one service and `/images/*` to another, or send 5% of traffic to a canary.

```
L4:  client ══TCP connection══► NLB ══same connection══► backend 2      (decides once per connection)
L7:  client ══TLS══► ALB: reads "GET /api/orders" ─► orders service     (decides per request)
                          reads "GET /img/1.png"  ─► static service
```

**When to pick which.** NLB (L4) for non-HTTP protocols (raw TCP, UDP, MQTT, databases), extreme throughput, static IPs, or when you need the client's original IP and TLS passthrough. ALB (L7) for HTTP APIs and web apps, where routing by path or host, auth integration and per-request balancing matter.

**gRPC trap:** gRPC uses long-lived HTTP/2 connections. An L4 balancer balances *connections*, not requests, so one client may pin to one backend. Use an L7 balancer (Envoy, ALB with gRPC support, a mesh) or client-side load balancing.

### Algorithms

| Algorithm | How | Good for |
|---|---|---|
| Round robin (weighted) | Next server in turn | Uniform, short requests |
| Least connections / least outstanding requests | Server with fewest active requests | Uneven request durations (ALB offers least outstanding requests) |
| **Power of two choices** | Pick two at random, send to the less loaded | Near-optimal with little coordination; used by Envoy and NGINX |
| IP hash / consistent hashing | Same client or key → same server | Cache affinity, sticky state; consistent hashing minimises reshuffling when servers change |
| Latency-aware (EWMA) | Prefer fastest recently | Heterogeneous backends |

**Why round robin fails with uneven work.** Requests A, C, E take 10 seconds (report exports) and B, D, F take 10 ms. With two servers, round robin sends all the slow ones to server 1, which drowns while server 2 idles. "Least outstanding requests" notices server 1 is busy and sends new work to server 2.

**Why "power of two choices" is clever.** Checking every server's load for every request is expensive and the information is always slightly stale; many balancers acting on the same stale data all pick the same "least loaded" server and overload it (herding). Picking two servers at random and taking the less busy one is cheap, avoids herding, and in practice gives almost the same balance as checking everything.

### Consistent hashing
Place servers (and many **virtual nodes** per server) on a hash ring; a key goes to the next server clockwise. Adding or removing a server moves only about 1/N of keys, instead of almost all of them with `hash % N`. Used by load balancers for cache affinity, by Cassandra and DynamoDB for partitioning, and by client-side cache sharding.

**Why `hash % N` is a problem.** With 4 cache servers, key `user:42` goes to `hash % 4`. Add a fifth server and almost every key now maps to a different server (`hash % 5`), so nearly the whole cache misses at once and the database gets slammed. On a ring, adding a server only takes over the keys between it and its neighbour, about a fifth of them.

```
             0
       S3 ●     ● S1          key k1 (hash 20) → next server clockwise → S1
     270          90          key k2 (hash 150) → S2
       S4 ●     ● S2          add S5 at 120: only keys between 90 and 120 move (from S2 to S5)
            180
```

**Virtual nodes** give each server many points on the ring (say 100–200), so load evens out and a server leaving spreads its keys across all the others instead of dumping them on one neighbour.

### Health checks, draining and stickiness
- **Active health checks** (probe `/health`) plus **passive** (outlier detection: eject backends that return errors).
- **Connection draining / deregistration delay:** finish in-flight requests before removing an instance (ALB default 300 seconds; tune it).
- **Sticky sessions:** a cookie pins a client to an instance. Avoid them: they unbalance load and lose sessions on instance loss. Externalise session state instead.

**What a good health check checks.** It should answer "can this instance serve requests right now?": the process is up, it has finished starting, and its critical dependencies are reachable. But be careful: if `/health` checks the database and the database blips, *every* instance fails its check and the load balancer removes all of them, turning a small blip into a full outage. A common split: the load balancer's check covers the instance itself; dependency problems are handled by timeouts and circuit breakers, and surfaced in metrics.

### The layers of load balancing in a real stack
```
User ─► DNS (Route 53: latency/geo/failover routing)
     ─► CDN edge (CloudFront)
     ─► Regional L7 load balancer (ALB) or API Gateway
     ─► Ingress / Gateway in Kubernetes (NGINX, Envoy)
     ─► Service (kube-proxy / eBPF) ─► Pods
     ─► Client-side or mesh balancing for service-to-service calls
```

Each layer balances at a different scope: DNS picks a region, the CDN serves what it can from the edge, the ALB picks a cluster or target group, the ingress picks a service by path, and the Service picks a pod.

> **2 minutes (load balancing)** — A load balancer spreads requests over healthy instances, gives clients one stable address, and removes failed instances using health checks. The first choice is layer 4 vs 7: an L4 balancer like NLB forwards TCP connections without reading them, so it's fast and protocol-agnostic; an L7 balancer like ALB or Envoy reads each HTTP request, so it can route by path or host, terminate TLS, retry and do canary weights. For algorithms, round robin is fine for uniform short requests, but for uneven work I want least outstanding requests or power of two choices, and for cache affinity, consistent hashing, which moves only about 1/N of keys when servers change. Operationally, I make sure health checks test the instance itself rather than every dependency, set connection draining so deploys don't cut off in-flight requests, and avoid sticky sessions by keeping state out of the app. And with gRPC or other long-lived connections, I make sure balancing happens per request at L7 or on the client, not per connection.

## Auto-scaling

### Understand
Auto-scaling adds capacity as load rises and removes it as load falls, so you pay for what you use and survive peaks.

**The control loop.** Every autoscaler works the same way: measure a metric, compare it to a target, compute the desired capacity, and change it, then repeat every few seconds. For target tracking: `desired = current × (current metric ÷ target metric)`. If 4 instances run at 90% CPU and the target is 60%, desired = 4 × 90/60 = 6 instances.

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

**Why CPU misleads for I/O-bound services.** A service that spends most of its time waiting for the database or an external API can have every thread busy (and requests queuing) while CPU sits at 20%. The autoscaler sees 20% and does nothing. For such services, scale on concurrency (in-flight requests per instance) or requests per second, which measure the actual work.

### The things that make scaling slow
Instance boot time, image pull, JVM warm-up and JIT, cache warm-up, health check grace periods, and node provisioning in Kubernetes. Real scale-up can take 2–5 minutes. Mitigations: keep headroom (target 50–60% not 90%), over-provision with low-priority placeholder pods, pre-pull images, scheduled scale-ups, and smaller, faster-starting images.

**The timeline of a Kubernetes scale-up, to show why headroom matters:**

```
t=0s     traffic jumps
t=15s    metrics scraped; HPA computes more replicas
t=20s    new pods created, but no room on existing nodes → Pending
t=25s    Karpenter/Cluster Autoscaler requests a new EC2 instance
t=90s    node boots and joins the cluster
t=120s   image pulled, container starts
t=150s   JVM warm, readiness probe passes → pod gets traffic
```

For two and a half minutes the existing pods must absorb the spike alone. If they were running at 90% before it started, they fail. At 50–60% they bend but hold.

### Stabilisation and flapping
Scale up fast and scale down slowly (cooldowns, stabilisation windows), or you thrash.

**Why.** Load is noisy. If you scale down the moment load dips, you remove instances just before the next burst, then add them back, paying startup cost each time and risking capacity gaps. A stabilisation window ("use the highest recommendation of the last 5 minutes before scaling down") smooths this out. Scaling up quickly is safe because over-capacity costs only money; scaling down quickly risks outages.

> **From your work** — Your KEDA setup scaled on Kafka lag plus SQS depth: at a combined backlog of 3 or more, go to 7 pods, otherwise 1, with a 60-second scale-up and 300-second scale-down stabilisation. Explain *why* the scale-down is slower: jobs ran for hours, and scaling down too eagerly would interrupt work, so you also had the graceful drain guard and a long termination grace period.

<details class="q"><summary>Interview: how do you choose what metric to autoscale on?</summary>

I pick the metric that measures the resource that actually runs out first. For a CPU-heavy service (image processing, JSON-heavy APIs), CPU works. For an I/O-bound API, I scale on concurrent requests or requests per second per instance, because CPU stays low while threads wait. For queue workers, backlog per worker or age of the oldest message, because that's the unfinished work. I avoid scaling on latency because latency also rises when a *downstream* is slow, and adding instances then makes things worse. And I check the metric is available quickly: a metric scraped every minute makes a slow autoscaler.

**Follow-up: your autoscaler keeps adding and removing pods every few minutes. What do you change?** Add a scale-down stabilisation window, make scale-down steps smaller (remove at most 10–20% at a time), make sure the metric isn't noisy (average over a longer window), and check that the target isn't sitting right on the edge of normal load.

</details>

## Handling millions of requests: the shape of the answer

A system serving millions of requests isn't one trick. It's layers, each removing load from the next:

1. **CDN and edge caching** for static assets and cacheable API responses.
2. **Stateless app tier** behind L7 load balancers, autoscaled.
3. **Caching** (Redis) in front of the database for hot reads.
4. **Database:** read replicas, connection pooling, good indexes; sharding when needed.
5. **Async processing:** queues for anything that doesn't need to finish within the request.
6. **Rate limiting and load shedding** at the edge to protect the core.
7. **Observability** to find the next bottleneck.

**How the layers shrink the load.** Suppose 100,000 requests per second arrive. The CDN serves 80% of them (images, scripts, cached pages): 20,000 reach the load balancer. The app tier is stateless and autoscaled, so it handles them. Redis answers 90% of the reads: maybe 2,000 queries per second reach the database, which one good primary with replicas can handle. Writes that can wait (emails, analytics) go to a queue and reach the database at a steady rate. Each layer exists to protect the one behind it.

**Back-of-envelope:** 1 million requests per day is only about 12 per second on average. 100 million per day is about 1,160 per second average, maybe 3,000–5,000 at peak. A single well-tuned service instance handles hundreds to thousands of simple requests per second; the database is usually the real limit.

> **Rule of thumb** — Divide daily numbers by about 100,000 to get per-second averages (there are 86,400 seconds in a day), then multiply by 3–5 for peak.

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

**Follow-up: give a number.** 20 app pods with a connection pool of 20 each is 400 connections. If Postgres is sized for 200, new connections are refused or queue, and each connection also uses memory on the database server. Doubling pods to 40 makes it 800. That's why you size pools from the database's limit downwards, and use a pooler like PgBouncer or RDS Proxy in between.

</details>

<details class="q"><summary>Interview: how would you find the bottleneck in a system that's slow under load?</summary>

Follow the request and look for saturation. I'd use the USE method on each resource (Utilisation, Saturation, Errors) and the RED method on each service (Rate, Errors, Duration). Concretely: compare latency at each hop using traces to see where time goes; check app thread-pool and connection-pool wait times (requests waiting for a connection mean the database side is the limit); check database CPU, active connections, lock waits and slow queries; check downstream latencies and throttling. The bottleneck is the component whose queue grows first. Then I fix that one thing and measure again, because removing one bottleneck reveals the next.

</details>

## Traps
- Saying "just add more servers" without checking where the bottleneck is.
- Scaling on CPU for an I/O-bound service.
- Forgetting that horizontal scaling multiplies database connections.
- Sticky sessions as a scaling strategy.
- Health checks that test every dependency, so one dependency blip removes every instance.
