# Core principles: scalability, availability, reliability and latency
<!-- day: 2 | short: Core principles -->

Every design decision trades one of these qualities against another. This module gives you precise definitions, the maths behind them, and the vocabulary interviewers expect. The core track covers CAP and consistency in depth ([Distributed fundamentals](#05-distributed-fundamentals)) and HA/DR ([Reliability](#12-reliability)); here you get the system-design view.

## Scalability

### Understand
**Scalability** is the ability to handle more load by adding resources, ideally with cost growing roughly in proportion to load. Load can mean requests per second, data volume, connections, or the number of tenants.

### How it works
- **Vertical scaling (scale up):** a bigger machine. Simple, no code changes, keeps strong consistency easy. Limits: the biggest instance, cost that grows faster than capacity, and a single point of failure.
- **Horizontal scaling (scale out):** more machines behind a load balancer. Near-unlimited, fault tolerant, but requires **stateless services** and **partitioned data**.

```flow
title: Scaling out a stateless tier
dir: LR
c: Clients [client]
lb: Load balancer [lb]
a1: App 1
a2: App 2
a3: App N
s: Shared state:\nDB, cache, sessions [db]
c -> lb
lb -> a1, a2, a3
a1 -> s
a2 -> s
a3 -> s
```

### The scale cube
A useful way to name the three ways of scaling:

| Axis | What you do | Example |
|---|---|---|
| **X: clone** | Run identical copies behind a load balancer | 20 replicas of a stateless API |
| **Y: split by function** | Separate services by capability | Orders, payments and search as separate services |
| **Z: split by data** | Each instance owns a subset of the data | Shard users by `user_id` hash; cells per region |

### Stateless vs stateful
- **Stateless** services keep no per-client data in memory between requests. Any instance can serve any request, so you can add, remove and replace instances freely.
- **Stateful** services (databases, WebSocket gateways, caches) own data or connections. Scaling them needs partitioning, replication, and careful rebalancing.
- Make the app tier stateless by pushing state out: sessions into Redis or a signed token, files into object storage, work into a queue.

> **Rule of thumb** — Scale the stateless tier horizontally from day one; scale the database vertically first (read replicas, a bigger instance, caching) and shard only when the numbers force it.

## Availability

### Understand
**Availability** is the fraction of time the system serves requests successfully. It's usually stated in "nines".

| Availability | Downtime per year | Per month | Per week |
|---|---|---|---|
| 99% ("two nines") | 3.65 days | 7.3 hours | 1.7 hours |
| 99.9% | 8.8 hours | 43.8 minutes | 10.1 minutes |
| 99.95% | 4.4 hours | 21.9 minutes | 5 minutes |
| 99.99% | 52.6 minutes | 4.4 minutes | 1 minute |
| 99.999% | 5.3 minutes | 26 seconds | 6 seconds |

### Availability maths
- **Components in series** (a request needs all of them): multiply. Three services at 99.9% each → 0.999³ ≈ **99.7%**. Every synchronous dependency lowers your availability.
- **Redundant components in parallel** (any one is enough): 1 − (probability all fail). Two replicas at 99% each → 1 − 0.01² = **99.99%**.

```flow
title: Series lowers availability; redundancy raises it
dir: LR
c: Request [client]
a: Gateway\n99.9%
b: Service\n99.9%
d: Database\n99.9%
c -> a
a -> b
b -> d
```

That chain is ≈ 99.7%. Put two independent database replicas behind automatic failover and the database step becomes ≈ 99.9999%, so the chain approaches 99.8%.

### How to raise availability
1. **Remove single points of failure (SPOFs)**: run at least two of everything across availability zones.
2. **Fail over automatically**: health checks + a load balancer or a managed failover (RDS Multi-AZ, Redis Sentinel/cluster).
3. **Reduce synchronous dependencies**: do non-critical work asynchronously (queues), so a slow email service can't break checkout.
4. **Degrade gracefully**: serve stale cache, hide recommendations, queue writes, rather than failing the whole page.
5. **Contain failures**: timeouts, circuit breakers, bulkheads, rate limits ([Distributed patterns](#06-distributed-patterns)).
6. **Deploy safely**: most outages come from changes, so canaries and fast rollback raise availability more than extra replicas.

### Active-active vs active-passive
| | Active-passive | Active-active |
|---|---|---|
| How | A standby takes over when the primary fails | All nodes serve traffic |
| Failover time | Seconds to minutes | Near zero (traffic shifts) |
| Capacity cost | Standby sits idle | All capacity is used, but you need headroom to absorb a failed node |
| Hard part | Detecting failure, avoiding split brain | Data consistency when several nodes accept writes |
| Typical use | Databases with one writer | Stateless services, multi-region reads |

## Reliability and fault tolerance

- **Reliability**: the system does the right thing, consistently, over time, including under faults. A system can be "available" (responding) but unreliable (returning wrong data).
- **Fault tolerance**: continuing to operate when components fail. Achieved with redundancy, replication, retries with idempotency, and isolation.
- **Resilience**: recovering quickly from failure (self-healing, automated rollback).
- **Durability**: once acknowledged, data isn't lost (replication, `fsync`, backups).
- Measure reliability with **MTBF** (mean time between failures) and **MTTR** (mean time to recovery). Improving MTTR (detection, rollback, runbooks) is usually cheaper than improving MTBF.

> **From your work** — The silent data-loss bug you root-caused is a reliability story, not an availability one: the system stayed up and reported SUCCESS while skipping rows for 14 uploads across 6 companies. The fix was to make failures loud (record and surface errors instead of converting an exception to an empty list). Use it when asked "what's the difference between available and reliable?"

## Latency, throughput and bandwidth

| Term | Meaning | Unit |
|---|---|---|
| **Latency** | Time for one request to complete | ms |
| **Throughput** | Work completed per unit of time | requests/s, MB/s |
| **Bandwidth** | Maximum data rate of a link | Gbps |

- Latency and throughput are related but different. Batching raises throughput and raises latency. Adding parallel workers raises throughput without improving the latency of a single request.
- **Little's law:** concurrency = throughput × latency. Use it to size thread pools, connection pools and queues.

### Measure percentiles, not averages
- Averages hide the slow requests users notice. Report **p50, p95, p99, p99.9**.
- **Tail latency amplification:** if a page calls 100 backends in parallel and each has a 1% chance of being slow (its p99), the page is slow whenever *any* call is slow: 1 − 0.99¹⁰⁰ ≈ **63%** of page loads hit at least one p99. Fan-out turns rare backend slowness into common user slowness.
- Fixes: fewer fan-out calls, timeouts with partial results, **hedged requests** (send a duplicate after the p95 time and take the first answer), caching, and keeping queues short.

## Consistency

### The spectrum
| Model | Guarantee | Example |
|---|---|---|
| **Linearizable (strong)** | Every read sees the latest committed write, as if there were one copy | Single-leader DB read from the leader; etcd; Spanner |
| **Sequential** | All nodes see operations in the same order, not necessarily in real time | |
| **Causal** | If A caused B, everyone sees A before B | A reply never appears before the message it answers |
| **Read-your-writes** | You always see your own updates | After editing your profile, you see the edit |
| **Monotonic reads** | You never see data go backwards | Refreshing doesn't make a comment disappear |
| **Eventual** | Replicas converge if writes stop | DNS, Cassandra at ONE, async replicas |

### CAP and PACELC in one paragraph
During a **network partition**, a replicated system must choose between **consistency** (reject some requests) and **availability** (answer with possibly stale data). PACELC adds the everyday case: **else**, when there's no partition, you still trade **latency** against **consistency** (waiting for replicas vs answering fast). In interviews, say which data needs which: "Account balances need strong consistency; like counts can be eventually consistent."

> **Rule of thumb** — Pick consistency per data type, not per system. Money, inventory and seat bookings: strong. Feeds, counters, recommendations, analytics: eventual.

## Concurrency vs parallelism, push vs pull, sync vs async

- **Concurrency**: dealing with many things at once (interleaving), such as one event loop handling 10,000 connections. **Parallelism**: doing many things at the same instant on multiple cores or machines.
- **Push vs pull:** push (server sends updates: WebSockets, fan-out on write) gives low latency but the server must track recipients; pull (clients poll, fan-out on read) is simple and stateless but wastes requests and adds delay.
- **Synchronous vs asynchronous:** synchronous calls are simple and give immediate answers but couple availability and latency; asynchronous messaging decouples and absorbs spikes but adds eventual consistency and operational complexity ([Messaging foundations](#01-messaging)).

## The top trade-offs to name in interviews

| Trade-off | Choose the first when… | Choose the second when… |
|---|---|---|
| Consistency vs availability | Money, inventory, uniqueness | Feeds, counters, social data |
| Latency vs throughput | Interactive requests | Batch and analytics |
| Normalisation vs denormalisation | Writes dominate, integrity matters | Reads dominate, joins are too slow |
| SQL vs NoSQL | Relationships, transactions, ad-hoc queries | Massive scale, simple access patterns |
| Push vs pull | Real-time needs, few recipients | Many recipients, tolerance for delay |
| Sync vs async | The caller needs the result now | Work can happen later; spikes must be absorbed |
| Stateful vs stateless | Connection or data locality matters | Elastic scaling matters |
| Cache-aside vs write-through | Read-heavy, misses tolerable | Must never serve stale after write |
| Strong vs eventual consistency | Correctness over speed | Speed and availability over freshness |
| Build vs buy (managed) | Core differentiator | Commodity infrastructure |

## Say it

> **30 seconds** — Scalability is handling more load by adding resources, ideally horizontally with stateless services and partitioned data. Availability is the share of time you serve requests; you raise it by removing single points of failure, failing over automatically and degrading gracefully. Latency is time per request, throughput is requests per second, and I always reason with percentiles, because fan-out turns rare slow calls into common slow pages.

> **2 minutes** — I scale stateless tiers horizontally behind a load balancer and push state out to databases, caches, object storage and queues. Databases I scale vertically first, with replicas and caches, and partition when the write rate or data size forces it. For availability I do the maths: synchronous dependencies multiply, so three 99.9% services in a chain give 99.7%, while redundancy multiplies failure probabilities instead. So I remove single points of failure across zones, make non-critical work asynchronous, and add timeouts, circuit breakers and graceful degradation. I separate availability from reliability: a system can be up and still silently wrong. For performance I talk percentiles and Little's law, and I watch tail amplification in fan-out. And I choose consistency per data type: strong for money and inventory, eventual for feeds and counters.

## Scenarios

<details class="q"><summary>A page depends synchronously on six services, each 99.9% available. The product wants 99.95% for the page. What do you do?</summary>

0.999⁶ ≈ 99.4%, well below target. Options: (1) make non-essential calls optional: render the page without recommendations or reviews if they fail (timeouts plus fallbacks), so only the essential two or three services are in the critical path; (2) cache responses so a dependency outage serves slightly stale data; (3) make writes asynchronous through a queue; (4) raise the availability of the critical dependencies with redundancy across zones. Then measure the availability users see (synthetic checks and SLOs), not per-service uptime.
</details>

<details class="q"><summary>Your p50 is 40 ms but your p99 is 2 s. Where do you look?</summary>

A big gap means something occasional: GC pauses, lock contention, cold caches, a slow dependency with retries, connection pool waits, noisy neighbours, or a few huge requests (large tenants). Break the p99 down by endpoint, tenant and dependency using traces. Fixes depend on cause: timeouts and hedged requests for slow dependencies, pagination for large payloads, pool sizing via Little's law, GC tuning, isolating heavy tenants.
</details>

<details class="q"><summary>When would you choose vertical scaling in a senior interview answer?</summary>

For the database tier early on, when the workload fits one big machine: it keeps transactions and joins simple and avoids sharding complexity. Also for workloads that are hard to partition (complex graphs, global uniqueness) and for short-term relief while a longer-term partitioning plan is built. Say the limits: an instance ceiling, higher cost per unit, and a single point of failure, which you mitigate with a standby replica.
</details>

## Traps

- Treating availability and reliability as the same thing.
- Quoting averages instead of percentiles.
- Assuming horizontal scaling is free: it requires stateless services and partitioned data.
- Claiming "five nines" without multi-region, automated failover and very safe deployments.
- Choosing one consistency model for the whole system.
