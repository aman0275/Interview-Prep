# Core trade-offs: scalability, availability, reliability, latency and consistency
<!-- day: 3 | short: Core principles -->

On Day 1, every time Shelfie grew, we fixed one pain and paid one cost. Today we give those pains and costs their proper names. Almost every sentence you'll say in an interview uses one of five words: **scalability, availability, reliability, latency** and **consistency**. Learn what each means, how to measure it and how to improve it, and you'll be able to justify any design choice.

We'll take them one at a time. Each section starts with a situation, then the idea, then how to use it in an interview. The core track goes further on CAP ([Distributed fundamentals](#05-distributed-fundamentals)) and on HA/DR ([Reliability](#12-reliability)).

## 1. Scalability: handling more without falling over

### The situation
Shelfie gets featured on a popular TV show. Overnight, traffic goes from 500 requests a second to 15,000. Does the system cope by adding machines, or does it fall over no matter how many you add?

### The idea
**Scalability** is the ability to handle more load by adding resources, ideally with cost growing in step with load. "Load" can mean requests per second, data volume, open connections, or number of customers.

There are two ways to add resources:
- **Vertical scaling (scale up):** a bigger machine. No code changes, and transactions and joins stay simple. Limits: the biggest machine you can buy, cost that grows faster than capacity, and it's still one machine that can fail.
- **Horizontal scaling (scale out):** more machines behind a load balancer. Near-unlimited and fault tolerant, but it only works if the services are **stateless** and the data is **partitioned**.

> **Analogy** — Vertical scaling is buying a bigger truck. Horizontal scaling is hiring more trucks. A bigger truck is easier to drive, but there's a biggest truck, and if it breaks down nothing gets delivered.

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

### Stateless vs stateful
- **Stateless** services keep no per-user data in memory between requests. Any copy can serve any request, so you can add, remove and replace copies freely.
- **Stateful** services (databases, WebSocket gateways, caches) own data or connections. Scaling them needs partitioning, replication and careful rebalancing.
- To make the app tier stateless, push state out: sessions into Redis or a signed token, files into object storage, work into a queue.

### Three ways to scale: the scale cube
A handy way to name what you're doing:

| Axis | What you do | Example |
|---|---|---|
| **X: clone** | Run identical copies behind a load balancer | 20 replicas of a stateless API |
| **Y: split by function** | Separate services by capability | Orders, payments and search as separate services |
| **Z: split by data** | Each copy owns a slice of the data | Shard users by `user_id` hash; cells per region |

> **In the wild** — Stack Overflow is the famous counter-example to "scale out everything". For years it served a huge share of the world's developers from a small number of powerful, well-tuned servers and a large SQL Server database, scaling up and caching aggressively. It shows that vertical scaling plus caching goes much further than people assume, and that sharding is a choice, not a rite of passage.

> **Rule of thumb** — Scale the stateless tier horizontally from day one. Scale the database vertically first (bigger instance, read replicas, caching) and shard only when the numbers force it.

## 2. Availability: being there when users need you

### The situation
Shelfie's checkout for premium accounts calls three services: the gateway, the billing service and the database. Each one is up 99.9% of the time. The product manager asks, "So checkout is up 99.9% of the time, right?" It isn't.

### The idea
**Availability** is the fraction of time the system successfully serves requests, usually stated in "nines". Each extra nine cuts allowed downtime by ten:

| Availability | Downtime per year | Per month | Per week |
|---|---|---|---|
| 99% ("two nines") | 3.65 days | 7.3 hours | 1.7 hours |
| 99.9% | 8.8 hours | 43.8 minutes | 10.1 minutes |
| 99.95% | 4.4 hours | 21.9 minutes | 5 minutes |
| 99.99% | 52.6 minutes | 4.4 minutes | 1 minute |
| 99.999% | 5.3 minutes | 26 seconds | 6 seconds |

### The maths (simpler than it looks)
- **In a chain** (the request needs every part): multiply. Three parts at 99.9% → 0.999 × 0.999 × 0.999 ≈ **99.7%**. Every synchronous dependency *lowers* availability. That's the answer to the product manager.
- **In parallel** (any one copy is enough): multiply the *failure* chances. Two copies at 99% each both fail 1% × 1% = 0.01% of the time, so together they're **99.99%**. Redundancy *raises* availability.

```flow
title: A chain multiplies: 99.9% three times is about 99.7%
dir: LR
c: Request [client]
a: Gateway\n99.9%
b: Service\n99.9%
d: Database\n99.9%
c -> a
a -> b
b -> d
```

Put two independent database copies behind automatic failover and the database step becomes ≈ 99.9999%, so the chain rises towards 99.8%.

> **Analogy** — A string of fairy lights wired in series goes dark if any one bulb fails: more bulbs, more ways to fail. Wire them in parallel and one dead bulb doesn't matter. Synchronous calls are series wiring; redundant copies are parallel wiring.

### How to raise availability, in order of payoff
1. **Deploy safely.** Most outages are caused by changes, so canary releases and fast rollback buy more availability than extra replicas.
2. **Remove single points of failure.** Run at least two of everything, spread across availability zones.
3. **Fail over automatically.** Health checks and a load balancer, or managed failover (RDS Multi-AZ, Redis Sentinel or cluster mode).
4. **Shorten the chain.** Make non-critical work asynchronous through queues, so a slow email service can't break checkout.
5. **Degrade gracefully.** Serve stale cache, hide recommendations, queue writes, rather than failing the whole page.
6. **Contain failures.** Timeouts, circuit breakers, bulkheads and rate limits ([Distributed patterns](#06-distributed-patterns)).

> **In the wild** — In February 2017, a large part of Amazon S3 in its biggest US region went down for several hours, taking many well-known websites with it. The cause, according to Amazon's public write-up, was a command entered during routine maintenance that removed more servers than intended. Two lessons interviewers love: most outages come from **changes**, and depending on a **single region** is a single point of failure.

### Active-passive vs active-active

| | Active-passive | Active-active |
|---|---|---|
| How | A standby takes over when the primary fails | All copies serve traffic |
| Failover time | Seconds to minutes | Near zero (traffic shifts) |
| Capacity cost | The standby sits idle | All capacity is used, but you need headroom to absorb a lost copy |
| Hard part | Detecting failure, avoiding two primaries ("split brain") | Keeping data consistent when several copies accept writes |
| Typical use | Databases with one writer | Stateless services, multi-region reads |

## 3. Reliability: being right, not just being up

### The situation
Every upload on a reporting dashboard shows a green "SUCCESS". Months later, a customer notices numbers are missing. The system was up 100% of the time. It was also quietly wrong.

### The idea
These words sound alike but mean different things. Interviewers notice when you separate them.

| Word | Means | Achieved with |
|---|---|---|
| **Availability** | It responds | Redundancy, failover |
| **Reliability** | It does the *right thing*, consistently, including under faults | Validation, idempotency, loud failures, testing |
| **Fault tolerance** | It keeps working when parts fail | Replication, retries with idempotency, isolation |
| **Resilience** | It recovers quickly after a failure | Self-healing, automated rollback |
| **Durability** | Once acknowledged, data is never lost | Replication, `fsync`, backups |

Measure reliability with **MTBF** (mean time between failures) and **MTTR** (mean time to recovery). Improving MTTR (faster detection, rollback, runbooks) is usually cheaper than improving MTBF.

> **From your work** — The silent data-loss bug you root-caused is a reliability story, not an availability one: the system stayed up and reported SUCCESS while skipping rows for 14 uploads across 6 companies. The fix was to make failures loud (record and surface errors instead of converting an exception to an empty list). Use it when asked "what's the difference between available and reliable?"

## 4. Latency and throughput: fast for one, fast for all

### The situation
Shelfie's average feed load is 120 ms, which looks great on a dashboard. Yet users complain it's slow. Both things are true.

### The idea

| Term | Meaning | Unit |
|---|---|---|
| **Latency** | How long one request takes | ms |
| **Throughput** | How much work gets done per unit of time | requests/s, MB/s |
| **Bandwidth** | The maximum data rate of a link | Gbps |

They're related but different. Batching raises throughput and *raises* latency (each item waits for the batch). Adding workers raises throughput without making any single request faster.

> **Analogy** — A motorway: latency is how long your drive takes; throughput is how many cars pass per hour; bandwidth is the number of lanes. Adding lanes doesn't make your car faster, but it stops the jam.

**Little's law** connects them: *items in flight = throughput × latency*. If you serve 1,000 requests a second and each takes 0.2 seconds, about 200 are in progress at any moment, so you need a connection pool or thread pool of roughly that size. It's the quickest way to size pools and queues.

### Why averages lie: use percentiles
Averages hide the slow requests users notice. Report **p50** (the typical request), **p95**, **p99** and **p99.9** (the slowest 1 in 1,000). The user who complains is living in your p99.

**Tail latency amplification:** a feed page that calls 100 backends in parallel is slow whenever *any one* of them is slow. If each is slow 1% of the time, then 1 − 0.99¹⁰⁰ ≈ **63%** of page loads hit at least one slow call. Fan-out turns rare backend slowness into common user slowness.

Fixes: fewer fan-out calls, timeouts with partial results, **hedged requests** (send a duplicate after the p95 time and take whichever answers first), caching, and keeping queues short.

> **In the wild** — Google's well-known paper "The Tail at Scale" (Dean and Barroso) describes exactly this effect in large fan-out services like web search, and popularised hedged requests as a fix. Using the idea is a strong senior signal: "I'd use hedged requests for the fan-out to cut tail latency."

## 5. Consistency: does everyone see the same thing?

### The situation
You change your Shelfie profile photo. You refresh, and see the old one. Your friend in another country sees the new one. Then you refresh again and see the new one. Nothing is broken; copies of your profile are catching up with each other. Whether that's acceptable depends entirely on what the data is.

### The idea
Once data has more than one copy (replicas, caches, regions), you must decide how up to date a read must be. There's a spectrum:

| Model | Guarantee | Example |
|---|---|---|
| **Linearizable (strong)** | Every read sees the latest write, as if there were one copy | Single-leader DB read from the leader; etcd; Spanner |
| **Sequential** | Everyone sees operations in the same order, not necessarily in real time | |
| **Causal** | If A caused B, everyone sees A before B | A reply never appears before the message it answers |
| **Read-your-writes** | You always see your own updates | After editing your profile, you see the edit |
| **Monotonic reads** | You never see data go backwards | Refreshing doesn't make a comment disappear |
| **Eventual** | Copies agree once writes stop | DNS, Cassandra at consistency ONE, async replicas |

### CAP and PACELC, in plain words
When the network between copies breaks (a **partition**), a system must choose: **refuse** some requests to stay correct (consistency), or **answer** with possibly stale data (availability). That's CAP. PACELC adds the everyday case: **even when nothing is broken**, waiting for copies to agree costs time, so you trade **latency** against **consistency**.

> **Analogy** — Two bank branches lose their phone line. A customer tries to withdraw cash at one branch. The branch can refuse ("we can't check your balance right now": consistent, not available) or pay out and sort it later (available, maybe inconsistent). Banks often allow small withdrawals and block large ones, which is exactly the "per data type" choice you'll make in designs.

> **In the wild** — Amazon's Dynamo paper describes a shopping cart that always accepts "add to cart", even during failures, because a cart that refuses items loses sales. The cost: conflicting copies are merged later, and occasionally a deleted item reappears in the cart. Amazon judged that acceptable for carts, never for payments. That's the trade-off in one example.

> **Rule of thumb** — Pick consistency **per data type**, not per system. Money, inventory, seat bookings, usernames: strong. Feeds, counters, recommendations, analytics: eventual.

## 6. Three more pairs you'll use constantly

- **Concurrency vs parallelism.** Concurrency is *dealing with* many things at once by interleaving them, such as one event loop handling 10,000 connections. Parallelism is *doing* many things at the same instant on several cores or machines.
- **Push vs pull.** Push (the server sends updates: WebSockets, fan-out on write) gives low delay, but the server must track who to send to. Pull (clients poll, fan-out on read) is simple and stateless but wastes requests and adds delay.
- **Synchronous vs asynchronous.** Synchronous calls are simple and give an immediate answer, but they chain availability and latency together. Asynchronous messaging decouples parts and absorbs spikes, at the cost of eventual consistency and more moving parts ([Messaging foundations](#01-messaging)).

## The trade-off menu

Keep this table in your head. Most design discussions are one of these rows.

| Trade-off | Choose the first when… | Choose the second when… |
|---|---|---|
| Consistency vs availability | Money, inventory, uniqueness | Feeds, counters, social data |
| Latency vs throughput | Interactive requests | Batch and analytics |
| Normalisation vs denormalisation | Writes dominate, integrity matters | Reads dominate, joins are too slow |
| SQL vs NoSQL | Relationships, transactions, ad-hoc queries | Massive scale, simple access patterns |
| Push vs pull | Real-time needs, few recipients | Many recipients, delay is fine |
| Sync vs async | The caller needs the result now | Work can happen later; spikes must be absorbed |
| Stateful vs stateless | Connection or data locality matters | Elastic scaling matters |
| Cache-aside vs write-through | Read-heavy, misses tolerable | Must never serve stale after a write |
| Strong vs eventual consistency | Correctness over speed | Speed and availability over freshness |
| Build vs buy (managed) | Core differentiator | Commodity infrastructure |

> **Remember this** — Scalability: add machines, keep services stateless. Availability: chains multiply down, copies multiply up. Reliability: up is not the same as right. Latency: talk percentiles, beware fan-out. Consistency: choose per data type.

## Say it

> **30 seconds** — Scalability is handling more load by adding resources, ideally horizontally with stateless services and partitioned data. Availability is the share of time you serve requests; you raise it by removing single points of failure, failing over automatically and degrading gracefully. Latency is time per request, throughput is requests per second, and I always reason with percentiles, because fan-out turns rare slow calls into common slow pages. And I choose consistency per data type: strong for money, eventual for feeds.

> **2 minutes** — I scale stateless tiers horizontally behind a load balancer and push state out to databases, caches, object storage and queues. Databases I scale vertically first, with replicas and caches, and partition when the write rate or data size forces it. For availability I do the maths: synchronous dependencies multiply, so three 99.9% services in a chain give 99.7%, while redundancy multiplies failure probabilities instead. So I remove single points of failure across zones, make non-critical work asynchronous, and add timeouts, circuit breakers and graceful degradation, and I remember that most outages come from deploys, so safe rollout matters most. I separate availability from reliability: a system can be up and still silently wrong. For performance I talk percentiles and Little's law, and I watch tail amplification in fan-out, using hedged requests or partial results. And I choose consistency per data type: strong for money and inventory, eventual for feeds and counters, with read-your-writes where users would notice their own change missing.

## Practice

<details class="q"><summary>A page depends synchronously on six services, each 99.9% available. The product wants 99.95% for the page. What do you do?</summary>

0.999⁶ ≈ 99.4%, well below target. Options: (1) make non-essential calls optional: render the page without recommendations or reviews if they fail (timeouts plus fallbacks), so only the essential two or three services are in the critical path; (2) cache responses so a dependency outage serves slightly stale data; (3) make writes asynchronous through a queue; (4) raise the availability of the critical dependencies with redundancy across zones. Then measure the availability users see (synthetic checks and SLOs), not per-service uptime.
</details>

<details class="q"><summary>Your p50 is 40 ms but your p99 is 2 s. Where do you look?</summary>

A big gap means something occasional: GC pauses, lock contention, cold caches, a slow dependency with retries, connection pool waits, noisy neighbours, or a few huge requests (large tenants). Break the p99 down by endpoint, tenant and dependency using traces. Fixes depend on the cause: timeouts and hedged requests for slow dependencies, pagination for large payloads, pool sizing via Little's law, GC tuning, isolating heavy tenants.
</details>

<details class="q"><summary>When would you choose vertical scaling in a senior interview answer?</summary>

For the database tier early on, when the workload fits one big machine: it keeps transactions and joins simple and avoids sharding complexity. Also for workloads that are hard to partition (complex graphs, global uniqueness) and for short-term relief while a longer-term partitioning plan is built. Say the limits: an instance ceiling, higher cost per unit, and a single point of failure, which you cover with a standby replica.
</details>

<details class="q"><summary>Explain the difference between availability and reliability with an example.</summary>

Availability is whether the system answers; reliability is whether the answer is right. A reporting pipeline that marks every upload SUCCESS while silently dropping rows is 100% available and unreliable. You improve availability with redundancy and failover; you improve reliability with validation, idempotency, reconciliation and making failures loud (alerts on error counts, not just on uptime).
</details>

<details class="q"><summary>You serve 2,000 requests a second and each takes 50 ms of database time. Roughly how big should the database connection pool be?</summary>

Little's law: in flight = throughput × latency = 2,000 × 0.05 s = 100 connections busy on average. Add headroom for bursts and slow periods, so something like 150–200 across all app instances, then divide by instance count. If the database can't handle that many connections, put a pooler (like PgBouncer) in front, or cut the query time, which shrinks the pool you need.
</details>

<details class="q"><summary>Which data in an e-commerce site needs strong consistency, and which can be eventual?</summary>

Strong: payments and refunds, stock levels at checkout (to avoid overselling), order status changes, unique usernames and coupon redemptions. Eventual: product reviews and ratings, "customers also bought", view counts, search indexes, and the order history list (with read-your-writes so a buyer sees their new order immediately). Say it per data type; that's the senior framing.
</details>

## Traps

- Treating availability and reliability as the same thing.
- Quoting averages instead of percentiles.
- Assuming horizontal scaling is free: it needs stateless services and partitioned data.
- Claiming "five nines" without multi-region, automated failover and very safe deployments.
- Choosing one consistency model for the whole system.
