# AWS core services for backend engineers

You don't need to memorise every service. You need to know the core building blocks well enough to design with them, explain their trade-offs, and debug them. For each: what it is, how it works, when to choose it, and what trips people up.

**How the pieces fit in one request.** It helps to see the services as layers a single request passes through. A user's browser resolves your domain with **Route 53**, gets static files from **CloudFront** (backed by **S3**), and sends an API call through CloudFront or **API Gateway** to an **ALB** in public subnets of your **VPC**. The ALB forwards to containers on **EKS/ECS** or to **Lambda** in private subnets. Those read from **ElastiCache** and **RDS/Aurora** in isolated subnets, publish events to **SQS/SNS/EventBridge**, and log to **CloudWatch**. **IAM** decides what each piece may do, **KMS** encrypts the data, and **Secrets Manager** holds the passwords.

```
User ─► Route 53 ─► CloudFront (+WAF) ─┬─► S3 (static assets, via OAC)
                                       └─► ALB (public subnets) ─► EKS pods / Lambda (private subnets)
                                                                    ├─► ElastiCache, RDS/Aurora (data subnets)
                                                                    ├─► SQS/SNS/EventBridge (via VPC endpoints)
                                                                    └─► CloudWatch logs/metrics
IAM roles everywhere · KMS for encryption · Secrets Manager for credentials
```

## Compute: EC2, ECS, EKS, Lambda (and Fargate)

**The spectrum of control.** Compute options trade control for operational effort. With **EC2** you manage the OS, patches, scaling and deployment. With **ECS/EKS** you manage containers and (unless you use Fargate) the nodes under them. With **Fargate** you manage only containers. With **Lambda** you manage only a function. The further right, the less you run, and the less you can tune.

```
More control, more work ◄──────────────────────────────────────────► Less control, less work
   EC2          ECS/EKS on EC2          ECS/EKS on Fargate          Lambda
 (VMs)       (containers + nodes)     (containers, no nodes)      (functions)
```

### EC2
Virtual machines. You pick the **instance family** (c = compute, m = general, r = memory, i = storage, g/p = GPU; `g` suffix = Graviton/ARM, `a` = AMD), size, AMI, storage (EBS), and networking.
- **Purchase options:** On-Demand (flexible, priciest), **Savings Plans / Reserved Instances** (1–3 year commitment, up to ~70% off), **Spot** (spare capacity, up to ~90% off, 2-minute interruption notice).
- **Auto Scaling groups** keep a fleet at a size or scale it; **launch templates** define instances.
- **Placement and resilience:** spread across AZs; instance store is ephemeral; EBS volumes are per-AZ.

**Reading an instance name.** `m7g.xlarge`: `m` = general purpose, `7` = generation, `g` = Graviton (ARM), `xlarge` = size (4 vCPU, 16 GiB for m-family). `c6a.2xlarge`: compute-optimised, 6th generation, AMD, 8 vCPU. Newer generations and Graviton usually give better price-performance.

**How to combine purchase options.** Cover the steady baseline you'll run all year with Savings Plans; run variable, interruption-tolerant capacity on Spot; use On-Demand for the rest. A common split: ~60% Savings Plans, ~30% Spot, ~10% On-Demand.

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

**What a cold start actually is.** Each concurrent Lambda invocation runs in an execution environment (a Firecracker microVM). If no warm environment is free, Lambda must create one: download your code, start the runtime (a JVM, say), and run your initialisation code (load Spring, create SDK clients, open connections). That can take hundreds of milliseconds to several seconds. The environment is then reused for later invocations (a warm start), so code outside the handler runs once per environment, which is why you create clients there.

```
Cold:  [create microVM][load code][start runtime][init code: clients, config] [handler]   ← slow first call
Warm:                                                                          [handler]   ← reused environment
```

**Why Lambda + RDS is dangerous without a proxy.** Each concurrent environment opens its own database connection. A burst to 800 concurrent invocations means 800 connections, beyond what a typical Postgres instance allows. RDS Proxy pools them; reserved concurrency caps how many can exist.

### Choosing compute

| Need | Choose |
|---|---|
| Event-driven, spiky, short tasks; minimal ops | Lambda |
| Containers on AWS only, simplicity | ECS (Fargate for zero node management) |
| Kubernetes ecosystem, portability, platform for many teams | EKS |
| Full control, special OS or licensing, GPUs with custom setup | EC2 |
| Long-running batch without managing nodes | AWS Batch, ECS/EKS jobs, or Fargate |

> **From your work** — nexus' tools were **Lambdas** behind OpenAPI schemas (for example `brsr_pdf` rendering a PDF to S3 and returning a presigned URL), while the core backend and ML services ran on **EKS** and some smaller services on **Elastic Beanstalk**. A good "right tool for each workload" story.

<details class="q"><summary>Interview: Lambda or containers for a new API?</summary>

It depends on traffic shape and latency needs. Lambda wins for spiky or low, unpredictable traffic (you pay nothing when idle, it scales instantly from zero) and for small teams that want no servers. Containers win for steady, high throughput (a continuously busy Lambda fleet costs more than equivalent containers), for latency-critical paths where cold starts hurt, for long-running or connection-heavy work, and when you need full control of the runtime. A useful rule: if the service is busy most of the day, containers are usually cheaper; if it's idle most of the day, Lambda is. You can also mix: Lambda for glue and event handlers, containers for the core API.

**Follow-up: how would you reduce Java Lambda cold starts?** SnapStart (snapshot of an initialised environment), provisioned concurrency for predictable traffic, a lighter framework or none, fewer dependencies, and lazy initialisation of rarely used components.

</details>

## IAM

### Understand
IAM controls **who** (principal) can do **what** (action) on **which** resource, under **which conditions**.

### How it works
- **Principals:** users (avoid for apps), **roles** (assumed temporarily via STS; the right way for services, CI and humans through SSO), AWS services, federated identities.
- **Policies:** JSON documents with `Effect`, `Action`, `Resource`, `Condition`. Types: identity-based (attached to roles), **resource-based** (S3 bucket policies, SQS queue policies, KMS key policies), permission boundaries, **SCPs** (Organizations guardrails), session policies.
- **Evaluation:** default **deny**; an explicit **allow** grants; an explicit **deny anywhere wins**. Cross-account access needs both the caller's identity policy and the resource's policy (or a role in the target account) to allow it.
- **Trust policy:** on a role, says who may assume it (a service, another account, an OIDC provider like GitHub or EKS).

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"],
    "Resource": "arn:aws:sqs:eu-central-1:123456789012:jobs"
  }]
}
```

**How a request is evaluated, step by step.** A pod calls `s3:GetObject` on `reports/q3.pdf`:
1. Is there an explicit `Deny` anywhere (SCP, permission boundary, identity policy, bucket policy)? If yes → denied. Deny always wins.
2. Does the Organization's SCP allow the action? If not → denied (SCPs are guardrails: they never grant, only limit).
3. Does the role's identity policy, or the bucket's resource policy, `Allow` it? If neither → denied (default deny).
4. Otherwise → allowed.

**Roles vs users, in one sentence.** A user has permanent credentials that can leak; a role is assumed for a short time and returns temporary credentials that expire, so services, CI and people (via SSO) should always use roles.

### Best practices
Least privilege (start narrow, use IAM Access Analyzer to refine); roles not users; no long-lived access keys (use SSO for humans, OIDC for CI, IRSA/Pod Identity for pods); MFA; separate accounts per environment with SCP guardrails; condition keys (`aws:SourceVpc`, `aws:PrincipalTag`).

<details class="q"><summary>Interview: how does a pod on EKS get AWS permissions, and why not use the node's role?</summary>

With IRSA or EKS Pod Identity, a Kubernetes service account is linked to an IAM role. When the pod starts, it receives a token identifying its service account; the AWS SDK exchanges it with STS for temporary credentials for that role. So each workload gets only its own permissions. Using the node's instance role would give every pod on the node the union of all permissions any pod needs: a compromised pod could read every bucket and queue the node can reach. Per-pod roles are least privilege and give clean audit trails in CloudTrail.

</details>

## Networking: VPC

### Understand
A **VPC** is your private network in a region. You divide it into **subnets** (each in one AZ) and control routing and access.

**Why three kinds of subnet.** The difference between "public" and "private" is only the route table: a public subnet routes `0.0.0.0/0` to an Internet Gateway, so things in it can have public IPs and be reached from the internet. A private subnet routes outbound internet traffic through a NAT gateway, so things in it can call out (download packages, call APIs) but can't be reached from outside. A data subnet has no internet route at all. You put each component in the most restricted subnet that still works: only load balancers and NAT gateways need to be public.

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

**Stateful vs stateless, explained.** A security group remembers connections: if it allows an inbound request on port 443, the response is automatically allowed out. A NACL doesn't remember anything: you must allow the inbound request *and* the outbound response (on ephemeral ports 1024–65535) separately, which is why NACL mistakes cause mysterious one-way failures.

**Security groups referencing each other.** Instead of "allow 10.0.10.0/23 to the database", you write "allow the `app-sg` group to reach `db-sg` on 5432". Any instance or pod with `app-sg` can connect, wherever its IP is; nothing else can. It survives scaling and IP changes and documents intent.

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

**When API Gateway rather than an ALB.** API Gateway is an API *product* front door: per-client API keys and quotas, request validation, built-in auth, and native Lambda integration, priced per request. An ALB is a load balancer: priced per hour plus capacity used, cheaper at high steady volume, and the natural front for containers. Public, metered APIs or serverless backends → API Gateway; high-volume internal or container traffic → ALB.

## Data services

### RDS and Aurora
- **RDS:** managed PostgreSQL, MySQL, MariaDB, Oracle, SQL Server. **Multi-AZ** = synchronous standby with automatic failover (or Multi-AZ clusters with two readable standbys). **Read replicas** = asynchronous, for read scaling and cross-region DR. Automated backups with **point-in-time recovery**; snapshots.
- **Aurora:** cloud-native storage (six copies, three AZs), up to 15 low-lag replicas, fast failover, **Global Database** for cross-region (sub-second replication, managed failover), **Serverless v2** for variable load, backtrack (MySQL), fast cloning.
- **RDS Proxy:** managed connection pooling and faster failover handling; essential with Lambda.
- Choose Aurora for higher availability and read scale; plain RDS for cost-sensitive, simpler workloads or engines Aurora lacks.

**Multi-AZ vs read replica (frequently confused).** A Multi-AZ standby is for *availability*: a synchronous copy in another AZ that takes over automatically if the primary fails; with classic Multi-AZ it serves no traffic. A read replica is for *scale*: an asynchronous copy that serves reads, may lag, and must be promoted manually (or by your tooling) if you want it to become primary. Many production setups have both.

> **From your work** — The platform ran on **AWS RDS (PostgreSQL) in eu-central-1** after the migration from Azure Postgres: a 187 GB database with about 92M activity rows. Talk about the connection limits that drove HikariCP sizing, and what you'd add next (RDS Proxy, Performance Insights).

### DynamoDB
Covered in the databases module: key design, GSIs, capacity modes, Streams, TTL, global tables. Remember: single-digit millisecond at any scale, but you design tables around access patterns.

### ElastiCache
Managed **Valkey**, **Redis OSS** or **Memcached**. Cluster mode for sharding, Multi-AZ with automatic failover, **serverless** option. Use it for caching, sessions, rate limiting, leaderboards. (MemoryDB if you need Redis-compatible *durable* storage.)

### S3
Object storage: 11 nines of durability, strong read-after-write consistency (since 2020), storage classes (Standard, Intelligent-Tiering, Infrequent Access, Glacier tiers), lifecycle rules, versioning, replication, presigned URLs for direct client upload/download, event notifications (to SQS, SNS, Lambda, EventBridge). **Block Public Access** on by default; bucket policies for access; SSE-S3 or SSE-KMS encryption.

**The presigned upload flow (a very common design element).** Routing a 500 MB file through your API servers wastes their bandwidth and memory and risks timeouts. Instead:

```
1. Client → API: "I want to upload report.xlsx"
2. API checks auth, creates a presigned PUT URL for s3://uploads/tenant-7/<uuid>.xlsx, valid 10 minutes
3. Client → S3: PUT directly to that URL (the API never touches the bytes)
4. S3 → event notification → SQS → worker processes the file
```

The URL is signed with the API's credentials and only allows that one operation on that one key until it expires.

> **From your work** — Moving from Azure Blob with SAS tokens to S3 with signed redirects: SAS tokens and presigned URLs are the same idea (time-limited, scoped access without proxying bytes through your servers).

## Edge: CloudFront and Route 53

### CloudFront
CDN with 600+ edge locations. Caches static and dynamic content near users, terminates TLS at the edge, absorbs DDoS (with **Shield Standard**) and integrates **WAF**.
- **Origins:** S3 (secured with **Origin Access Control** so the bucket isn't public), ALB, API Gateway, any HTTP server.
- **Cache behaviours** per path; **cache policies** decide the cache key (which headers, cookies, query strings), which directly drives your hit ratio.
- **Origin Shield:** an extra caching layer to protect origins.
- **Edge compute:** **CloudFront Functions** (lightweight JS, header rewrites, redirects) and **Lambda@Edge** (heavier logic).
- **Invalidation** costs time and money; prefer **versioned filenames** (`app.3f2a.js`) with long TTLs.

**Why the cache key decides the hit rate.** If the cache key includes every query string and the `User-Agent` header, almost every request looks unique and nothing is reused. If it includes only what actually changes the response (say, the `lang` query parameter), thousands of users share each cached copy. Narrow cache keys are the biggest CloudFront tuning lever.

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

**Envelope encryption in one paragraph.** KMS keys never leave KMS, and KMS can only encrypt small amounts of data directly. So to encrypt a 1 GB file, a service asks KMS for a fresh **data key**, gets it back both in plain form and encrypted under your KMS key, encrypts the file locally with the plain data key, throws the plain key away, and stores the encrypted data key next to the file. To decrypt, it sends the encrypted data key to KMS (which checks IAM and logs the call in CloudTrail) and gets the plain key back. That's how S3, EBS and RDS encryption work under the hood, and why revoking KMS access makes the data unreadable.

## Scenarios

<details class="q"><summary>Our NAT gateway bill is huge. Why, and how do you cut it?</summary>

NAT gateways charge per GB processed. Private workloads pulling container images from ECR, reading and writing S3, calling AWS APIs (SQS, STS, Secrets Manager) or shipping logs all go through NAT. Fixes: **gateway VPC endpoints for S3 and DynamoDB** (free), **interface endpoints** for ECR (api and dkr), STS, SQS, Secrets Manager, CloudWatch Logs (each has an hourly cost, so add them for the heavy hitters); keep NAT per AZ so traffic doesn't also cross AZs; cache images on nodes; and check for unexpected traffic (a misconfigured service downloading large data from the internet). Use VPC Flow Logs and Cost Explorer to find the top talkers.

</details>

<details class="q"><summary>Design the network for a production EKS cluster.</summary>

A /16 VPC (or larger, with a secondary CIDR for pods if IP-hungry) across 3 AZs. Public subnets for ALBs/NLBs and NAT gateways (one per AZ). Private subnets for nodes and pods (large, for example /19s, because the VPC CNI uses a VPC IP per pod; enable prefix delegation). Isolated data subnets for RDS and ElastiCache with no internet route. VPC endpoints for S3, ECR, STS, SQS, Secrets Manager and CloudWatch Logs. Security groups: ALB SG → node or pod SGs → database SG (referencing SGs, not CIDRs). Private EKS API endpoint (or public restricted to known CIDRs). Flow logs on. Transit Gateway if it must reach other VPCs or on-premises.

</details>

<details class="q"><summary>Interview: a service in a private subnet can't reach S3. How do you debug it?</summary>

Walk the path. DNS: does the bucket name resolve (and to the endpoint's prefix list if there's a gateway endpoint)? Routing: does the subnet's route table have a route to S3, either the gateway endpoint or a NAT gateway with an Internet Gateway behind it? Security group: does it allow outbound HTTPS? NACL: are both the outbound request and the return traffic on ephemeral ports allowed? Permissions: does the role allow the action on that bucket and key, and does the bucket policy (or a VPC endpoint policy) allow it, with no explicit deny (for example "deny unless from this VPC endpoint")? KMS: if the object is SSE-KMS encrypted, does the role have `kms:Decrypt` on the key? The error type tells you which layer: a timeout means network; `AccessDenied` means IAM, bucket policy, endpoint policy or KMS.

</details>

## Traps
- A single NAT gateway for all AZs.
- Long-lived IAM user keys in applications.
- Lambda connecting directly to RDS at high concurrency (connection exhaustion) without RDS Proxy.
- Public S3 buckets for website assets instead of CloudFront with OAC.
- Confusing security groups (stateful) and NACLs (stateless).
- Thinking Multi-AZ RDS standbys serve reads (classic Multi-AZ instance standbys don't; read replicas or Multi-AZ clusters do).
- Forgetting `kms:Decrypt` when objects are encrypted with a customer-managed KMS key.
