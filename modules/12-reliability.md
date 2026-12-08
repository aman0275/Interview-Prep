# Reliability: high availability, fault tolerance and disaster recovery

## Understand

- **High availability (HA):** the service stays up through component failures, measured as uptime.
- **Fault tolerance:** the system keeps working correctly *while* a component is failing (often a stricter form of HA: no visible blip).
- **Disaster recovery (DR):** getting back after a large-scale failure: a region down, data corrupted, an account compromised.
- **Resilience:** the umbrella: absorb failures, degrade gracefully, recover quickly.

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

## Building blocks of HA

- **Redundancy at every layer:** multiple instances across **availability zones**, load balancers that are themselves redundant, databases with standby replicas.
- **No single points of failure:** look for the one NAT gateway, the one Redis node, the one cron host, the one person who knows the deploy.
- **Health checks and automatic failover:** load balancers drop dead instances; Kubernetes restarts crashed pods; RDS fails over to the standby.
- **Statelessness**, so any instance can serve any request.
- **Static stability:** the system keeps working without needing to make changes during a failure. For example, run enough capacity in each AZ to survive losing one AZ *without* needing to launch new instances (because the control plane you'd use to launch them might also be impaired).
- **Graceful degradation:** non-critical features fail softly.
- **Cell-based architecture:** split the system into independent cells (each serving a subset of customers), so a bad deploy or poison request affects one cell, not everyone. Limits the **blast radius**.
- **Safe deployments:** canaries, gradual rollouts, automatic rollback. Most outages are caused by changes.

## Multi-AZ vs multi-region

| | Multi-AZ | Multi-region |
|---|---|---|
| Protects against | Data-centre failure | Region-wide outage, regional disaster |
| Latency between sites | ~1–2 ms (synchronous replication feasible) | Tens to hundreds of ms (usually asynchronous) |
| Complexity | Low (managed services do it) | High: data replication, routing, consistency, cost |
| Cost | Modest | Roughly 2× infrastructure plus data transfer |
| Default? | Yes, for anything in production | Only when the business case justifies it |

## Disaster recovery

### RPO and RTO
- **RPO (recovery point objective):** how much data you can afford to lose, as time. RPO 5 minutes = losing up to 5 minutes of writes is acceptable.
- **RTO (recovery time objective):** how long you can be down.

### The four DR strategies (AWS terminology, widely used)

| Strategy | What runs in the DR region | RPO | RTO | Cost |
|---|---|---|---|---|
| **Backup and restore** | Nothing; backups copied there | Hours | Hours to a day | Lowest |
| **Pilot light** | Data replicated live; core infrastructure defined but off or minimal | Minutes | Tens of minutes | Low |
| **Warm standby** | A scaled-down but fully working copy | Seconds to minutes | Minutes | Medium |
| **Multi-site active-active** | Full production in two or more regions, both serving | Near zero | Near zero | Highest |

### What makes DR real
- **Infrastructure as code**, so the DR environment can be built identically and quickly.
- **Backups that are tested:** restore drills, because an untested backup is a hope. Use point-in-time recovery (PITR) for databases, versioned and replicated S3 buckets, and **immutable / cross-account backups** in case of ransomware or account compromise.
- **Runbooks and game days:** practise failover; measure the real RTO.
- **DNS failover** (Route 53 health checks) or global load balancing for traffic shift.
- **Data corruption is a DR scenario too:** replication copies the corruption instantly. Only backups and PITR save you.

## SLIs, SLOs, SLAs and error budgets

- **SLI (indicator):** a measurement of user experience, such as the percentage of requests that succeed in under 300 ms.
- **SLO (objective):** the target for an SLI over a window, such as 99.9% over 30 days.
- **SLA (agreement):** a contract with customers, with penalties. Set it looser than the SLO.
- **Error budget:** 100% − SLO. At 99.9%, you can "spend" 43 minutes a month. When the budget runs out, slow down risky releases and spend time on reliability. It turns reliability vs velocity from an argument into a policy.

## Chaos engineering
Deliberately inject failures (kill instances, add latency, fail an AZ, exhaust CPU) in a controlled way to find weaknesses before real outages do. Tools: AWS Fault Injection Service, Chaos Mesh, Litmus, Gremlin. Start in staging with a hypothesis ("if one Redis replica dies, p99 stays under 200 ms") and a small blast radius.

## Say it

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

## Traps
- Calling replication a backup.
- Multi-region "because it's more reliable" without the cost or consistency discussion.
- Forgetting that redundancy only helps if failures are independent (a bad deploy hits all replicas).
- Untested backups and DR plans.
- Not knowing the difference between RPO and RTO.
