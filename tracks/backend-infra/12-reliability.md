# Reliability: high availability, fault tolerance and disaster recovery

## Understand

- **High availability (HA):** the service stays up through component failures, measured as uptime.
- **Fault tolerance:** the system keeps working correctly *while* a component is failing (often a stricter form of HA: no visible blip).
- **Disaster recovery (DR):** getting back after a large-scale failure: a region down, data corrupted, an account compromised.
- **Resilience:** the umbrella: absorb failures, degrade gracefully, recover quickly.

**How they relate.** HA and fault tolerance are about *small, frequent* failures (a server dies, a disk fails, an AZ has a problem) and are handled automatically, in seconds, without humans. DR is about *rare, large* failures (a whole region is down, someone deleted the production database, ransomware) and usually involves a decision and a runbook, measured in minutes to hours. You need both: a perfectly redundant system still loses everything if a bad migration deletes a table, because the redundancy faithfully copies the deletion.

> **Analogy** — A plane has two engines (HA: one fails, you keep flying), its systems are built so a failure is detected and handled mid-flight (fault tolerance), and there are emergency procedures and life jackets (DR) for the rare case where things go badly wrong.

**Where outages actually come from.** Most incidents aren't hardware failures. They're **changes** (a deploy, a config change, a certificate expiring, a database migration), **dependencies** (a third-party API, DNS, a shared database) and **load** (a spike, a retry storm). Reliability work therefore covers safe deployment and dependency isolation as much as redundancy.

## Availability maths

| Availability | Downtime per year | Per month |
|---|---|---|
| 99% | 3.65 days | 7.3 hours |
| 99.9% | 8.8 hours | 43.8 minutes |
| 99.95% | 4.4 hours | 21.9 minutes |
| 99.99% | 52.6 minutes | 4.4 minutes |
| 99.999% | 5.3 minutes | 26 seconds |

- **In series** (A calls B calls C), availabilities multiply: 99.9% × 99.9% × 99.9% ≈ 99.7%. More synchronous dependencies = lower availability.
- **In parallel** (redundant copies), failure probabilities multiply: two independent 99% instances → 1 − 0.01² = 99.99%. That's why redundancy works, *if failures are independent* (different AZs, not the same rack or the same bad deploy).

**What this means for design.** Every synchronous call you add to a request path lowers its availability. A checkout that synchronously calls ten services, each 99.9% available, can't be better than about 99%. That's a strong argument for making non-essential calls asynchronous (send the email via a queue), caching dependencies' data, and having fallbacks. Redundancy then raises each component's availability, but only if copies fail independently: three replicas in the same AZ all disappear in an AZ outage.

**Each extra nine costs roughly 10× more.** Going from 99.9% to 99.99% means you can no longer rely on humans to respond (4 minutes a month isn't enough to get paged and log in): everything must fail over automatically, deploys must be gradual and auto-rollback, and dependencies must meet the same bar. So ask what the business actually needs before promising nines.

## Building blocks of HA

- **Redundancy at every layer:** multiple instances across **availability zones**, load balancers that are themselves redundant, databases with standby replicas.
- **No single points of failure:** look for the one NAT gateway, the one Redis node, the one cron host, the one person who knows the deploy.
- **Health checks and automatic failover:** load balancers drop dead instances; Kubernetes restarts crashed pods; RDS fails over to the standby.
- **Statelessness**, so any instance can serve any request.
- **Static stability:** the system keeps working without needing to make changes during a failure. For example, run enough capacity in each AZ to survive losing one AZ *without* needing to launch new instances (because the control plane you'd use to launch them might also be impaired).
- **Graceful degradation:** non-critical features fail softly.
- **Cell-based architecture:** split the system into independent cells (each serving a subset of customers), so a bad deploy or poison request affects one cell, not everyone. Limits the **blast radius**.
- **Safe deployments:** canaries, gradual rollouts, automatic rollback. Most outages are caused by changes.

**Static stability with numbers.** You need 6 instances' worth of capacity at peak. Spread across 3 AZs, that's 2 per AZ. Lose an AZ and you're down to 4: overloaded, and you'd need to launch 2 more, during an incident when the EC2 APIs might be slow or throttled. Statically stable: run 3 per AZ (9 total), so losing any AZ leaves 6, exactly enough, with no action required. You pay 50% more capacity for "nothing needs to happen during the failure".

```
Not statically stable                      Statically stable
AZ-a: ■ ■     AZ-b: ■ ■     AZ-c: ■ ■       AZ-a: ■ ■ ■   AZ-b: ■ ■ ■   AZ-c: ■ ■ ■
lose AZ-c → 4 left, need 6 → must scale    lose AZ-c → 6 left, need 6 → nothing to do
```

**Cells, explained.** Instead of one big system serving all customers, run (say) 10 identical copies, each serving a tenth of customers, with a thin routing layer that maps each customer to a cell. A bad deploy goes to one cell first; a poison request crashes only its cell; a noisy customer only affects their cell. The cost is more infrastructure and a routing layer.

## Multi-AZ vs multi-region

| | Multi-AZ | Multi-region |
|---|---|---|
| Protects against | Data-centre failure | Region-wide outage, regional disaster |
| Latency between sites | ~1–2 ms (synchronous replication feasible) | Tens to hundreds of ms (usually asynchronous) |
| Complexity | Low (managed services do it) | High: data replication, routing, consistency, cost |
| Cost | Modest | Roughly 2× infrastructure plus data transfer |
| Default? | Yes, for anything in production | Only when the business case justifies it |

**Why multi-region is so much harder.** Within a region, AZs are close enough for synchronous replication, so a failover loses no data and the application doesn't change. Across regions, synchronous replication would add tens of milliseconds to every write, so replication is asynchronous, meaning a failover can lose recent writes, and active-active needs conflict resolution. You also need global routing, data residency rules, duplicate deployments, and you must regularly prove the second region actually works. That's why "multi-AZ always, multi-region when justified" is the standard answer.

## Disaster recovery

### RPO and RTO
- **RPO (recovery point objective):** how much data you can afford to lose, as time. RPO 5 minutes = losing up to 5 minutes of writes is acceptable.
- **RTO (recovery time objective):** how long you can be down.

```
             last good copy                disaster                service back
 ─────────────────●──────────────────────────✖──────────────────────────●────────►
                  │◄──────── RPO ───────────►│◄──────── RTO ───────────►│
                  data written here is lost   time users can't use you
```

**Memory hook:** RP**O** is about **O**ld data (how far back you go), RT**O** is about **T**ime (how long you're down). RPO is set by how often you copy data (backup frequency, replication lag); RTO by how fast you can bring a working system up (automation, warm capacity, practice).

### The four DR strategies (AWS terminology, widely used)

| Strategy | What runs in the DR region | RPO | RTO | Cost |
|---|---|---|---|---|
| **Backup and restore** | Nothing; backups copied there | Hours | Hours to a day | Lowest |
| **Pilot light** | Data replicated live; core infrastructure defined but off or minimal | Minutes | Tens of minutes | Low |
| **Warm standby** | A scaled-down but fully working copy | Seconds to minutes | Minutes | Medium |
| **Multi-site active-active** | Full production in two or more regions, both serving | Near zero | Near zero | Highest |

**The trade-off in one line:** each step up costs more money to buy less data loss and less downtime. The business decides how much an hour of downtime and an hour of lost data cost, and that decides the strategy, often differently per service (payments active-passive with warm standby, internal reporting backup-and-restore).

### What makes DR real
- **Infrastructure as code**, so the DR environment can be built identically and quickly.
- **Backups that are tested:** restore drills, because an untested backup is a hope. Use point-in-time recovery (PITR) for databases, versioned and replicated S3 buckets, and **immutable / cross-account backups** in case of ransomware or account compromise.
- **Runbooks and game days:** practise failover; measure the real RTO.
- **DNS failover** (Route 53 health checks) or global load balancing for traffic shift.
- **Data corruption is a DR scenario too:** replication copies the corruption instantly. Only backups and PITR save you.

**Why cross-account backups.** If an attacker (or a buggy script with admin rights) gets into your production account, they can delete both the database and its snapshots in that account. Copies in a separate, locked-down backup account (with AWS Backup vault lock making them immutable for N days) survive that.

## SLIs, SLOs, SLAs and error budgets

- **SLI (indicator):** a measurement of user experience, such as the percentage of requests that succeed in under 300 ms.
- **SLO (objective):** the target for an SLI over a window, such as 99.9% over 30 days.
- **SLA (agreement):** a contract with customers, with penalties. Set it looser than the SLO.
- **Error budget:** 100% − SLO. At 99.9%, you can "spend" 43 minutes a month. When the budget runs out, slow down risky releases and spend time on reliability. It turns reliability vs velocity from an argument into a policy.

**A worked example.** Your checkout API handles 10 million requests a month with an SLO of 99.9% "successful and under 500 ms". The error budget is 0.1% = 10,000 bad requests a month. A bad deploy that fails 2% of requests for 30 minutes (about 7,000 bad requests) burns 70% of the budget in one go. The policy says: with less than 30% left, only bug fixes and reliability work ship until the window rolls over. Engineers and product managers agreed this in advance, so there's no argument during the incident.

**Why alert on burn rate, not on raw errors.** A 5% error rate for 1 minute might be fine; 0.2% for a week might exhaust the budget. **Burn-rate alerts** fire when you're consuming budget fast enough to run out before the window ends (for example, "burning 14× faster than sustainable over the last hour"), which catches both sharp outages and slow leaks without paging for blips.

## Chaos engineering
Deliberately inject failures (kill instances, add latency, fail an AZ, exhaust CPU) in a controlled way to find weaknesses before real outages do. Tools: AWS Fault Injection Service, Chaos Mesh, Litmus, Gremlin. Start in staging with a hypothesis ("if one Redis replica dies, p99 stays under 200 ms") and a small blast radius.

**What it finds in practice.** Timeouts that were never set, retries that turn a blip into a storm, health checks that remove every instance when a dependency is slow, failovers that take 10 minutes instead of 30 seconds because clients cache DNS, and runbooks that reference servers that no longer exist. Each finding is cheaper to fix on a Tuesday afternoon than at 3 a.m.

## Say it

> **30 seconds** — High availability means surviving component failures automatically: redundancy across availability zones, health checks and failover, no single points of failure. Disaster recovery is for big failures like a region outage or data corruption, and it's driven by RPO, how much data we can lose, and RTO, how long we can be down. I set both per service, pick the cheapest DR strategy that meets them, and test restores and failovers regularly, because an untested plan doesn't count.

> **2 minutes** — I think about reliability in layers. Within a region, everything runs across at least three availability zones: stateless services spread with enough headroom to lose an AZ without scaling, databases with synchronous standbys like RDS Multi-AZ or Aurora, and no single points of failure, including things like a single NAT gateway or a single cron host. On top of that I add resilience patterns, timeouts, retries with backoff, circuit breakers and bulkheads, so failures don't cascade, and graceful degradation for non-critical features. For disaster recovery I start from the business's RPO and RTO: most services are fine with warm standby or pilot light in a second region, built from the same Terraform, with cross-region backups and tested restores; only a few truly need active-active. And because most outages come from changes, safe deployment, canaries and automatic rollback, is part of reliability. I measure all this with SLOs and error budgets.

## Scenarios

<details class="q"><summary>Design a highly available microservices architecture on AWS.</summary>

**Edge:** Route 53 → CloudFront (static and cacheable content, WAF) → ALB across three AZs. **Compute:** EKS (or ECS) with nodes in three AZs, pods spread by topology spread constraints, PodDisruptionBudgets, HPA plus Karpenter, readiness probes, graceful shutdown. **Service-to-service:** timeouts, retries with jitter, circuit breakers, optionally a mesh for mTLS. **Async:** SQS/SNS or MSK for decoupling; DLQs. **Data:** Aurora with Multi-AZ replicas and RDS Proxy; ElastiCache with replicas across AZs; DynamoDB where it fits; S3 for objects. **Ops:** everything in Terraform; CI/CD with canaries and automatic rollback; Prometheus/Grafana or CloudWatch with SLO-based alerts; tracing with OpenTelemetry. **DR:** cross-region backups, a warm standby or pilot light for the tier that needs it, Route 53 failover, regular game days. Call out remaining risks: shared dependencies (one region's control plane, a third-party API), and deploys as the main cause of incidents.

</details>

<details class="q"><summary>Your RPO is 1 minute and RTO 15 minutes for a payments database. What do you build?</summary>

Within the region, Aurora (or RDS Multi-AZ) for automatic failover in under a minute. For a region failure: **Aurora Global Database** (storage-level replication to a secondary region, typically under a second of lag; managed failover in minutes) meets RPO 1 minute and RTO 15 minutes. Application infrastructure in the second region as a warm standby, from the same Terraform and images, with Route 53 failover. Runbook plus quarterly failover drills to prove the 15 minutes. Separately, PITR and cross-account backup copies, because replication won't protect against bad writes or deletion.

</details>

<details class="q"><summary>How do you reduce infrastructure costs without hurting reliability?</summary>

Measure first: cost by service, team and environment (tags, Cost Explorer, Kubecost). Then: **rightsize** using real utilisation (VPA recommendations, CloudWatch); **commit** to steady baseline (Savings Plans, reserved instances); use **Spot** for fault-tolerant, interruptible work (stateless web replicas with enough spread, CI, batch with checkpointing), with diverse instance types; **bin-pack** better (Karpenter consolidation, sensible requests); **scale to zero** non-production at night; **storage lifecycle** (S3 tiers, gp3 instead of gp2, delete orphaned volumes and snapshots); **cut data transfer** (VPC endpoints instead of NAT gateway traffic, keep chatty services in one AZ where safe, CDN caching); and right-size log retention and metric cardinality. Guard reliability by keeping per-AZ headroom, PDBs, and on-demand for stateful or long jobs.

</details>

<details class="q"><summary>Interview: someone dropped a critical table in production 20 minutes ago. Walk me through recovery.</summary>

First, stop the bleeding: confirm what's lost, stop writes that depend on it (maintenance mode or feature flag), and make sure nothing will make it worse (no automated "fix" scripts). Replication won't help: the drop has already replicated. Use **point-in-time recovery** to restore the database to a new instance at a timestamp just before the drop (RDS PITR restores to a new instance). From that restored copy, export just the dropped table and import it into production, rather than replacing the whole database, so writes to other tables in the last 20 minutes aren't lost. Then reconcile any writes that failed or were lost for that table in the meantime, using application logs or events. Afterwards: a blameless review, and guardrails, such as no direct production DDL outside migrations, least-privilege database roles, and regular restore drills so the steps above are practised.

</details>

<details class="q"><summary>Interview: how would you set an SLO for a new service?</summary>

Start from what users care about, not what's easy to measure: for an API, the fraction of requests that succeed within a latency threshold; for a pipeline, freshness (data processed within N minutes) and correctness. Look at the current measured performance for a few weeks, then set the SLO slightly below it, so it's achievable, and check it meets the business need. Don't aim for 100%: it leaves no room to deploy. Agree an error-budget policy with the product owner (what happens when the budget is spent), alert on burn rate, and revisit the SLO quarterly. Also make sure dependencies can support it: a service can't promise 99.99% if it synchronously depends on something at 99.9%.

</details>

## Traps
- Calling replication a backup.
- Multi-region "because it's more reliable" without the cost or consistency discussion.
- Forgetting that redundancy only helps if failures are independent (a bad deploy hits all replicas).
- Untested backups and DR plans.
- Not knowing the difference between RPO and RTO.
- Promising more nines than your dependencies have.
