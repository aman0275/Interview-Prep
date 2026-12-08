# AWS core services for backend engineers

You don't need to memorise every service. You need to know the core building blocks well enough to design with them, explain their trade-offs, and debug them. For each: what it is, how it works, when to choose it, and what trips people up.

## Compute: EC2, ECS, EKS, Lambda (and Fargate)

### EC2
Virtual machines. You pick the **instance family** (c = compute, m = general, r = memory, i = storage, g/p = GPU; `g` suffix = Graviton/ARM, `a` = AMD), size, AMI, storage (EBS), and networking.
- **Purchase options:** On-Demand (flexible, priciest), **Savings Plans / Reserved Instances** (1–3 year commitment, up to ~70% off), **Spot** (spare capacity, up to ~90% off, 2-minute interruption notice).
- **Auto Scaling groups** keep a fleet at a size or scale it; **launch templates** define instances.
- **Placement and resilience:** spread across AZs; instance store is ephemeral; EBS volumes are per-AZ.

### ECS
AWS's own container orchestrator. **Task definitions** (containers, CPU and memory, IAM task role, logging) → **services** (keep N tasks running, integrate with ALB, rolling or blue-green via CodeDeploy). Launch types: **EC2** (you manage instances, cheaper at scale) or **Fargate** (serverless, per-task billing, no nodes). Simpler than Kubernetes, deeply integrated with IAM, ALB and CloudWatch.

### EKS
Managed Kubernetes control plane; nodes via managed node groups, Karpenter, Fargate profiles or **EKS Auto Mode**. Pod-level AWS permissions via **IRSA** (IAM roles for service accounts, OIDC-based) or the newer **EKS Pod Identity** (simpler, no per-cluster OIDC provider setup). Pay per cluster-hour plus nodes.

### Lambda
Functions run on demand in response to events (API Gateway, SQS, S3, EventBridge, DynamoDB Streams, Kinesis). Pay per request and per GB-second.
- **Limits and knobs:** up to 15 minutes per invocation, up to 10 GB memory (CPU scales with memory), 10 GB ephemeral storage.
- **Cold starts:** a new execution environment must initialise (worse for JVM and big packages). Mitigations: **provisioned concurrency**, **SnapStart** (Java, Python, .NET), smaller packages, keeping initialisation light, initialising SDK clients outside the handler.
- **Concurrency:** account-level limit (default 1,000 per region, raisable); **reserved concurrency** caps a function (also protects downstream); scaling rate limits apply to bursts.
- **Good for:** spiky or low-volume event handling, glue, scheduled jobs. **Bad for:** steady high throughput (cost), long jobs, connection-heavy work (use RDS Proxy), latency-critical paths sensitive to cold starts.

### Choosing compute

| Need | Choose |
|---|---|
| Event-driven, spiky, short tasks; minimal ops | Lambda |
| Containers on AWS only, simplicity | ECS (Fargate for zero node management) |
| Kubernetes ecosystem, portability, platform for many teams | EKS |
| Full control, special OS or licensing, GPUs with custom setup | EC2 |
| Long-running batch without managing nodes | AWS Batch, ECS/EKS jobs, or Fargate |

> **From your work** — nexus' tools were **Lambdas** behind OpenAPI schemas (for example `brsr_pdf` rendering a PDF to S3 and returning a presigned URL), while the core backend and ML services ran on **EKS** and some smaller services on **Elastic Beanstalk**. A good "right tool for each workload" story.

## IAM

### Understand
IAM controls **who** (principal) can do **what** (action) on **which** resource, under **which conditions**.

### How it works
- **Principals:** users (avoid for apps), **roles** (assumed temporarily via STS; the right way for services, CI and humans through SSO), AWS services, federated identities.
- **Policies:** JSON documents with `Effect`, `Action`, `Resource`, `Condition`. Types: identity-based (attached to roles), **resource-based** (S3 bucket policies, SQS queue policies, KMS key policies), permission boundaries, **SCPs** (Organizations guardrails), session policies.
- **Evaluation:** default **deny**; an explicit **allow** grants; an explicit **deny anywhere wins**. Cross-account access needs both the caller's identity policy and the resource's policy (or a role in the target account) to allow it.
- **Trust policy:** on a role, says who may assume it (a service, another account, an OIDC provider like GitHub or EKS).

### Best practices
Least privilege (start narrow, use IAM Access Analyzer to refine); roles not users; no long-lived access keys (use SSO for humans, OIDC for CI, IRSA/Pod Identity for pods); MFA; separate accounts per environment with SCP guardrails; condition keys (`aws:SourceVpc`, `aws:PrincipalTag`).

## Networking: VPC

### Understand
A **VPC** is your private network in a region. You divide it into **subnets** (each in one AZ) and control routing and access.

```
VPC 10.0.0.0/16 (region)
 ├─ AZ-a: public 10.0.0.0/24   (route 0.0.0.0/0 → Internet Gateway)  ALB, NAT GW
 │        private 10.0.10.0/23 (route 0.0.0.0/0 → NAT GW in AZ-a)     EKS nodes, apps
 │        data 10.0.20.0/24    (no internet route)                    RDS, ElastiCache
 ├─ AZ-b: … same pattern …
 └─ AZ-c: … same pattern …
 VPC endpoints: S3 & DynamoDB (gateway, free), ECR/STS/SQS/Secrets Manager (interface, PrivateLink)
```

### Key pieces
- **Internet Gateway:** internet access for public subnets.
- **NAT Gateway:** outbound internet for private subnets. **One per AZ** for resilience (a single NAT is a single point of failure and creates cross-AZ charges). NAT data processing is a notorious hidden cost: use **VPC endpoints** for S3, ECR, etc.
- **Route tables** per subnet.
- **Security groups:** **stateful**, allow-only rules at the ENI/instance level; can reference other security groups ("allow from the app SG"). **NACLs:** **stateless**, subnet-level, allow and deny rules, evaluated in order. Use SGs for almost everything.
- **Connecting VPCs:** **peering** (one-to-one, non-transitive), **Transit Gateway** (hub for many VPCs and on-premises), **PrivateLink** (expose one service privately to other VPCs or accounts).
- **Plan CIDRs** carefully: EKS with the VPC CNI consumes many IPs; avoid overlaps with other VPCs and on-premises.

## Load balancers: ALB vs NLB (vs API Gateway)

| | ALB | NLB | API Gateway |
|---|---|---|---|
| Layer | 7 (HTTP/HTTPS, gRPC, WebSocket) | 4 (TCP, UDP, TLS) | 7, managed API front door |
| Routing | Host, path, header, query, method; weighted target groups | By port | Routes, stages, per-method integrations |
| Performance | Scales automatically; some warm-up for sudden huge spikes | Millions of requests/s, ultra-low latency | Throttling quotas apply |
| IPs | Dynamic (use DNS) | **Static IP / Elastic IP per AZ** | Managed endpoint |
| TLS | Terminates | Terminates or **passes through** | Terminates |
| Extras | WAF, Cognito/OIDC auth, sticky sessions, least outstanding requests | Preserves client source IP, PrivateLink endpoint services | Auth (IAM, Cognito, Lambda authorisers, JWT), API keys, usage plans, caching, request transformation |
| Use for | HTTP microservices, path routing, Kubernetes ingress | Non-HTTP, extreme performance, static IPs, PrivateLink | Public APIs needing auth, throttling, usage plans; serverless backends |

**API Gateway flavours:** **HTTP API** (cheaper, faster, JWT auth, fewer features) vs **REST API** (usage plans, API keys, request validation, caching, WAF). Plus WebSocket APIs.

## Data services

### RDS and Aurora
- **RDS:** managed PostgreSQL, MySQL, MariaDB, Oracle, SQL Server. **Multi-AZ** = synchronous standby with automatic failover (or Multi-AZ clusters with two readable standbys). **Read replicas** = asynchronous, for read scaling and cross-region DR. Automated backups with **point-in-time recovery**; snapshots.
- **Aurora:** cloud-native storage (six copies, three AZs), up to 15 low-lag replicas, fast failover, **Global Database** for cross-region (sub-second replication, managed failover), **Serverless v2** for variable load, backtrack (MySQL), fast cloning.
- **RDS Proxy:** managed connection pooling and faster failover handling; essential with Lambda.
- Choose Aurora for higher availability and read scale; plain RDS for cost-sensitive, simpler workloads or engines Aurora lacks.

> **From your work** — The platform ran on **AWS RDS (PostgreSQL) in eu-central-1** after the migration from Azure Postgres: a 187 GB database with about 92M activity rows. Talk about the connection limits that drove HikariCP sizing, and what you'd add next (RDS Proxy, Performance Insights).

### DynamoDB
Covered in the databases module: key design, GSIs, capacity modes, Streams, TTL, global tables. Remember: single-digit millisecond at any scale, but you design tables around access patterns.

### ElastiCache
Managed **Valkey**, **Redis OSS** or **Memcached**. Cluster mode for sharding, Multi-AZ with automatic failover, **serverless** option. Use it for caching, sessions, rate limiting, leaderboards. (MemoryDB if you need Redis-compatible *durable* storage.)

### S3
Object storage: 11 nines of durability, strong read-after-write consistency (since 2020), storage classes (Standard, Intelligent-Tiering, Infrequent Access, Glacier tiers), lifecycle rules, versioning, replication, presigned URLs for direct client upload/download, event notifications (to SQS, SNS, Lambda, EventBridge). **Block Public Access** on by default; bucket policies for access; SSE-S3 or SSE-KMS encryption.

> **From your work** — Moving from Azure Blob with SAS tokens to S3 with signed redirects: SAS tokens and presigned URLs are the same idea (time-limited, scoped access without proxying bytes through your servers).

## Edge: CloudFront and Route 53

### CloudFront
CDN with 600+ edge locations. Caches static and dynamic content near users, terminates TLS at the edge, absorbs DDoS (with **Shield Standard**) and integrates **WAF**.
- **Origins:** S3 (secured with **Origin Access Control** so the bucket isn't public), ALB, API Gateway, any HTTP server.
- **Cache behaviours** per path; **cache policies** decide the cache key (which headers, cookies, query strings), which directly drives your hit ratio.
- **Origin Shield:** an extra caching layer to protect origins.
- **Edge compute:** **CloudFront Functions** (lightweight JS, header rewrites, redirects) and **Lambda@Edge** (heavier logic).
- **Invalidation** costs time and money; prefer **versioned filenames** (`app.3f2a.js`) with long TTLs.

### Route 53
DNS with health checks and routing policies: simple, weighted (canaries, migrations), **latency-based**, **failover** (active-passive DR), geolocation, geoproximity, multivalue.

## Observability: CloudWatch
- **Metrics** (AWS services publish automatically; custom metrics via the API or **Embedded Metric Format** in logs), **alarms** (static thresholds, anomaly detection, composite alarms), **dashboards**.
- **Logs** with **Logs Insights** queries, metric filters, subscription filters (stream to Lambda, Firehose or OpenSearch).
- **Container Insights** (EKS/ECS), **Application Signals**, **X-Ray** tracing (now OpenTelemetry-based), **Synthetics** canaries.
- Costs come from custom metric counts, high-cardinality dimensions, log ingestion and retention. Set retention policies.

## Messaging and integration
SQS, SNS, EventBridge, Kinesis and MSK: see the AWS messaging module. **Step Functions** for workflow orchestration (sagas, retries, human approval steps). **AWS Batch** for batch compute.

## Security services worth naming
**KMS** (encryption keys, envelope encryption), **Secrets Manager** (rotation, versioning; vs **SSM Parameter Store**, cheaper, simpler, no built-in rotation for most cases), **WAF**, **Shield**, **GuardDuty** (threat detection), **Security Hub**, **CloudTrail** (API audit log: keep it on and immutable), **Config** (resource compliance).

## Scenarios

<details class="q"><summary>Our NAT gateway bill is huge. Why, and how do you cut it?</summary>

NAT gateways charge per GB processed. Private workloads pulling container images from ECR, reading and writing S3, calling AWS APIs (SQS, STS, Secrets Manager) or shipping logs all go through NAT. Fixes: **gateway VPC endpoints for S3 and DynamoDB** (free), **interface endpoints** for ECR (api and dkr), STS, SQS, Secrets Manager, CloudWatch Logs (each has an hourly cost, so add them for the heavy hitters); keep NAT per AZ so traffic doesn't also cross AZs; cache images on nodes; and check for unexpected traffic (a misconfigured service downloading large data from the internet). Use VPC Flow Logs and Cost Explorer to find the top talkers.

</details>

<details class="q"><summary>Design the network for a production EKS cluster.</summary>

A /16 VPC (or larger, with a secondary CIDR for pods if IP-hungry) across 3 AZs. Public subnets for ALBs/NLBs and NAT gateways (one per AZ). Private subnets for nodes and pods (large, for example /19s, because the VPC CNI uses a VPC IP per pod; enable prefix delegation). Isolated data subnets for RDS and ElastiCache with no internet route. VPC endpoints for S3, ECR, STS, SQS, Secrets Manager and CloudWatch Logs. Security groups: ALB SG → node or pod SGs → database SG (referencing SGs, not CIDRs). Private EKS API endpoint (or public restricted to known CIDRs). Flow logs on. Transit Gateway if it must reach other VPCs or on-premises.

</details>

## Traps
- A single NAT gateway for all AZs.
- Long-lived IAM user keys in applications.
- Lambda connecting directly to RDS at high concurrency (connection exhaustion) without RDS Proxy.
- Public S3 buckets for website assets instead of CloudFront with OAC.
- Confusing security groups (stateful) and NACLs (stateless).
- Thinking Multi-AZ RDS standbys serve reads (classic Multi-AZ instance standbys don't; read replicas or Multi-AZ clusters do).
