# Karpenter

## Understand

Pods need nodes. The **Cluster Autoscaler** adds nodes by bumping the size of pre-defined node groups (Auto Scaling groups), each a fixed instance type. That causes three problems: you must predefine many node groups to get variety, scale-up is slow (ASG → instance → join), and bin-packing is poor because you get whatever the group's instance type is, not what the pending pods actually need.

**Karpenter** is an open-source node autoscaler (created by AWS, now a Kubernetes SIG Autoscaling project, with providers for AWS and Azure) that skips node groups. It looks at the pending pods' actual requirements and launches **exactly the right instances, directly**, usually in under a minute, then continuously **consolidates** the cluster onto fewer, cheaper nodes.

> **Analogy** — Cluster Autoscaler is a car-hire desk that only has three car models, so if your group needs seven seats, you get two sedans. Karpenter looks at who's waiting (5 people, 2 big suitcases, 1 needs a child seat) and orders exactly the vehicle that fits them best and costs least, and later notices when two half-empty cars could be one car, and swaps them.

**Where Karpenter sits.** It only manages **nodes**. Something else (HPA, KEDA, a human) decides how many **pods** there should be. When those pods can't fit on existing nodes, they become `Pending`, and that's Karpenter's signal.

```
HPA/KEDA: "we need 10 worker pods" ─► 4 pods Pending (no room) ─► Karpenter: launch nodes for them
Load drops ─► HPA removes pods ─► nodes half empty ─► Karpenter: consolidate onto fewer nodes
```

## How it works

```
Pending pods (unschedulable)
   │ watch
   ▼
Karpenter controller
   1. Batch pending pods for a few seconds
   2. Simulate scheduling: requests, node selectors/affinity, taints/tolerations,
      topology spread, PVC zones, NodePool requirements and limits
   3. Pick instance types that fit (bin-packing) and are cheapest/most available
   4. Create a NodeClaim → launch via EC2 CreateFleet (no ASG)
   5. Node joins; the scheduler binds pods
Continuously: disruption controller (consolidation, drift, expiry, interruption)
```

**A worked provisioning example.** Five pods are pending: three API pods requesting 1 CPU / 2 GiB each, and two worker pods requesting 2 CPU / 4 GiB each with a toleration for the `batch` taint.
- Karpenter batches them for a few seconds rather than reacting to each one.
- It sees two groups with different constraints: the workers can only go to the `batch` NodePool (tainted); the API pods can't (they don't tolerate the taint), so they need the `general` NodePool.
- API pods: 3 CPU / 6 GiB total, plus DaemonSet overhead. The cheapest fitting instance allowed by `general` might be one `m7g.xlarge` (4 vCPU, 16 GiB), or, if topology spread requires zones, three smaller nodes in different AZs.
- Workers: 4 CPU / 8 GiB plus overhead → one `m6a.xlarge` from the `batch` pool.
- It calls EC2 Fleet to launch them; nodes join in roughly 30–60 seconds; the scheduler binds the pods.

The Cluster Autoscaler, by contrast, would scale whatever node group matched, maybe adding two `m5.large` nodes when one larger node would do, or scaling a group whose instance type doesn't fit at all.

### The key objects (v1 API, stable since 2024)

**NodePool:** *what* nodes are allowed and how they may be disrupted.
```yaml
apiVersion: karpenter.sh/v1
kind: NodePool
metadata: { name: batch }
spec:
  template:
    spec:
      nodeClassRef: { group: karpenter.k8s.aws, kind: EC2NodeClass, name: default }
      requirements:
        - { key: karpenter.sh/capacity-type, operator: In, values: ["on-demand"] }
        - { key: karpenter.k8s.aws/instance-family, operator: In, values: ["m6a", "m7a"] }
        - { key: kubernetes.io/arch, operator: In, values: ["amd64"] }
      taints:
        - { key: workload, value: batch, effect: NoSchedule }
      expireAfter: 720h                 # replace nodes after 30 days
  limits: { cpu: "200", memory: 800Gi } # cap total size of this pool
  disruption:
    consolidationPolicy: WhenEmptyOrUnderutilized   # or WhenEmpty
    consolidateAfter: 5m
    budgets:
      - nodes: "10%"                    # disrupt at most 10% of nodes at once
      - nodes: "0"                      # …and none during business hours
        schedule: "0 9 * * mon-fri"
        duration: 8h
```

**Reading that NodePool in plain words:** "Nodes in this pool are on-demand, from the m6a or m7a families, x86. They're tainted so only batch pods land here. Replace any node after 30 days. Never let the pool exceed 200 CPUs and 800 GiB in total. Remove or repack underused nodes after they've been underused for 5 minutes, but never disrupt more than 10% of nodes at a time, and none at all during weekday business hours."

**EC2NodeClass:** *how* to launch on AWS: AMI, subnets, security groups, IAM role, disks, user data.
```yaml
apiVersion: karpenter.k8s.aws/v1
kind: EC2NodeClass
metadata: { name: default }
spec:
  amiSelectorTerms: [{ alias: al2023@latest }]   # pin a version in production
  role: KarpenterNodeRole-prod
  subnetSelectorTerms:        [{ tags: { karpenter.sh/discovery: prod } }]
  securityGroupSelectorTerms: [{ tags: { karpenter.sh/discovery: prod } }]
  blockDeviceMappings:
    - deviceName: /dev/xvda
      ebs: { volumeSize: 100Gi, volumeType: gp3, encrypted: true }
```

**Why two objects?** The split mirrors two concerns. NodePool is Kubernetes-level policy (which kinds of nodes, for which workloads, how disruptive) and is the same idea on any cloud. EC2NodeClass is AWS plumbing (which AMI, network and IAM role). Several NodePools can share one EC2NodeClass.

**NodeClaim:** Karpenter's record of one node it's launching or managing (created by Karpenter, not by you).

### Instance selection
Karpenter considers every instance type that satisfies the requirements and fits the pods. For **on-demand** it prefers the cheapest; for **Spot** it uses EC2 Fleet's **price-capacity-optimized** strategy, choosing pools with low interruption risk and good prices. **Wide requirements = better prices and availability**: allowing many families and sizes is the single biggest Spot-reliability lever.

**Spot in one paragraph.** Spot instances are spare EC2 capacity sold at a large discount (often 60–90% off on-demand). The catch: AWS can reclaim them with a **2-minute warning** when it needs the capacity back. Each combination of instance type and AZ is a separate "Spot pool" with its own availability. If you allow only `m5.large`, you depend on one or a few pools and get interrupted often; if you allow dozens of types across families and sizes, Karpenter can choose pools that are deep and stable, and replace interrupted nodes from other pools. That's why "wide requirements" matters so much.

### Disruption: how Karpenter removes and replaces nodes
- **Consolidation:**
  - *Delete:* a node's pods can all fit on other existing nodes → drain and remove it.
  - *Replace:* the node's pods could run on one cheaper node → launch it, move the pods, remove the old one.
  - `WhenEmpty` only removes empty nodes (gentle); `WhenEmptyOrUnderutilized` actively repacks (cheaper, more pod churn).
- **Drift:** the node no longer matches its NodePool or EC2NodeClass (new AMI, changed requirements) → replaced, giving you automatic rolling node upgrades.
- **Expiration:** `expireAfter` replaces old nodes (patching, hygiene).
- **Interruption:** with an SQS queue fed by EventBridge, Karpenter receives **Spot interruption warnings** (2 minutes), rebalance recommendations, scheduled maintenance and instance state changes, and cordons and drains the node proactively while launching a replacement.

**Consolidation, worked through.** After a traffic peak, three nodes are each about 30% used:

```
Before:  node A (4 CPU): ■□□□    node B (4 CPU): ■□□□    node C (4 CPU): ■■□□
Delete consolidation: A's and B's pods fit into C's free space → drain A and B → 1 node left
Replace consolidation: C's pods would fit on a cheaper 2-CPU node → launch it, move pods, remove C
```

Each step is: simulate ("would the evicted pods fit somewhere?"), cordon the node (no new pods), evict pods through the Eviction API (which respects PDBs), wait for them to reschedule, then terminate the instance.

**Respecting workloads during disruption:** Karpenter honours **PodDisruptionBudgets**, **disruption budgets** on the NodePool, and the pod annotation `karpenter.sh/do-not-disrupt: "true"` (don't voluntarily disrupt the node while this pod runs, which is ideal for long jobs). Disruption is graceful: cordon, drain with the Eviction API, then terminate.

**Voluntary vs involuntary, again.** Everything above (consolidation, drift, expiry) is *voluntary*: Karpenter chooses to do it, so PDBs, budgets and `do-not-disrupt` can stop it. A Spot reclaim or a hardware failure is *involuntary*: nothing can block it, Karpenter can only react quickly (drain on the 2-minute warning, launch a replacement). So the protections that matter for long jobs are different for each kind.

## In production

> **From your work** — Your EKS setup used a Karpenter NodePool of **on-demand m6a.large** nodes, **tainted** for the ingestion workers, with `WhenEmptyOrUnderutilized` consolidation, and KEDA scaling the pods. You chose on-demand over Spot because **Spot's 2-minute interruption notice is far too short for 1–2 hour jobs** that can't checkpoint. Karpenter's IAM was in Terraform. Tell it like this: *"KEDA scaled pods on Kafka lag and SQS depth; when they couldn't fit, Karpenter launched m6a.large nodes for them in about a minute; and when the backlog cleared, consolidation removed the nodes. Because jobs ran for hours, consolidation could interrupt them, so our graceful drain guard plus a long termination grace period protected in-flight work, and I'd add the `do-not-disrupt` annotation to job pods as an extra guard."*

A typical cost-optimised layout:
- **NodePool `general`:** Spot + on-demand fallback, many instance families (c, m, r; Graviton and x86), for stateless web services with several replicas and PDBs.
- **NodePool `critical`:** on-demand only, for stateful or latency-critical workloads.
- **NodePool `batch`:** tainted, on-demand (or Spot if jobs checkpoint), consolidation `WhenEmpty`, with `do-not-disrupt` on running jobs.
- **NodePool `gpu`:** tainted, GPU families, strict limits.
- Weighted NodePools (`weight`) to prefer, say, Savings-Plan-covered families first.

**What to monitor:** pending pods and time-to-schedule, nodes launched and terminated per hour (churn), consolidation actions, NodePool usage against `limits`, Spot interruption counts, and cost per NodePool. A spike in churn usually means consolidation is too aggressive for the workload or requests are badly sized.

## Say it

> **30 seconds** — Karpenter is a node autoscaler for Kubernetes. Instead of scaling predefined node groups like the Cluster Autoscaler, it looks at the pods that can't be scheduled, works out what they need, and launches the cheapest instance types that fit, directly through EC2, usually in under a minute. It then continuously consolidates, removing or replacing underused nodes, which cuts costs, and handles Spot interruptions and node upgrades through drift and expiry.

> **2 minutes** — You configure two things: a NodePool, which says what kinds of nodes are allowed (instance families, Spot or on-demand, architectures, zones, taints), resource limits, and the disruption policy; and an EC2NodeClass, which says how to launch them: AMI, subnets, security groups, IAM role and disks. When pods are pending, Karpenter batches them, simulates scheduling against all their constraints, picks instance types by price and availability, and launches with EC2 Fleet. For cost, consolidation keeps repacking pods onto fewer or cheaper nodes, and wide instance requirements let it use Spot safely with price-capacity-optimized allocation. For reliability, it respects PDBs and disruption budgets, handles Spot interruption notices through an SQS queue, and the `do-not-disrupt` annotation protects long-running pods. Compared with Cluster Autoscaler it's faster, needs no node-group sprawl, and bin-packs far better; the trade-off is that it's tied to providers it supports and its active consolidation causes more pod movement, so workloads must handle eviction gracefully.

## Deep dive

- **Why faster than CA?** No ASG in the loop: it calls the EC2 API directly and doesn't wait for a group's scaling activity. It also makes one decision for a batch of pods.
- **Scheduling constraints it understands:** resource requests, node selectors and affinity, taints and tolerations, topology spread (it launches across zones to satisfy spread), pod anti-affinity, PVC zone topology (launches in the volume's AZ), `hostPort`, and NodePool limits.
- **Daemonset overhead** is included in its calculations.
- **Consolidation safety:** it simulates whether evicted pods can reschedule before acting; won't consolidate nodes with pods that have `do-not-disrupt`, pods blocked by PDBs, or (by default) pods not owned by a controller.
- **Spot-to-spot consolidation** needs enough instance type flexibility (it's guarded so it doesn't churn into worse pools).
- **Running Karpenter itself:** run its controller on a small managed node group or Fargate, not on nodes it manages.
- **EKS Auto Mode** runs Karpenter-based node management as a managed service; **AKS Node Auto Provisioning** brings Karpenter to Azure.

**Why requests matter so much to Karpenter.** Karpenter sizes nodes from pod *requests*, just like the scheduler. If pods request 4 GiB but use 500 MiB, Karpenter buys eight times more memory than you need and consolidation can't help, because by requests the nodes really are full. Right-sizing requests (VPA recommendations, real metrics) is the prerequisite for Karpenter's savings.

## Compare: Karpenter vs Cluster Autoscaler

| | Cluster Autoscaler | Karpenter |
|---|---|---|
| Unit of scaling | Node groups (ASGs, fixed instance types) | Individual nodes of any fitting type |
| Instance selection | What the group defines | Chosen per batch of pods, by price and fit |
| Speed | Minutes (through ASGs) | Typically under a minute |
| Bin-packing | Limited by group shapes | Right-sized nodes |
| Consolidation | Scale-down of underused nodes in a group | Delete or replace with cheaper nodes, actively |
| Spot | Mixed-instance ASGs, manual diversification | Native, price-capacity-optimized, interruption handling |
| Upgrades | Via node group updates | Drift and expiry replace nodes automatically |
| Cloud support | Many clouds | AWS, Azure (more via community providers) |
| Maturity | Very mature, conservative | Mature on AWS; more pod churn by design |
| Choose when | Non-AWS clouds, managed node groups policy, very conservative environments | AWS (or AKS NAP), cost-sensitive, varied workloads |

### Karpenter vs HPA vs VPA (people mix these up)
HPA and VPA scale **pods**. Karpenter and CA scale **nodes**. Pod autoscalers create demand; node autoscalers satisfy it.

## Interview questions

<details class="q"><summary>How does Karpenter decide which instance type to launch?</summary>

It starts from every instance type the NodePool's requirements allow (families, sizes, architectures, capacity type, zones). It filters to those that can fit the batch of pending pods, including DaemonSet overhead and all scheduling constraints (taints, affinity, topology spread, volume zones). Then it chooses by cost: for on-demand, the cheapest that fits; for Spot, it passes a set of candidate types to EC2 Fleet with the price-capacity-optimized strategy, which picks pools that are both cheap and unlikely to be interrupted. It may launch several nodes if constraints require spreading across zones.

**Follow-up: how would you make it prefer Graviton or Savings-Plan-covered instances?** Use NodePool `weight`: a higher-weight NodePool limited to those families is tried first, with a lower-weight general NodePool as fallback. Or narrow requirements to arm64 for workloads whose images support it.

</details>

<details class="q"><summary>When would you NOT use Spot with Karpenter?</summary>

When a workload can't tolerate being stopped with two minutes' notice: long-running jobs that can't checkpoint, stateful systems where losing a node causes a slow, risky recovery (databases, Kafka brokers), singletons with no replica to take over, and anything latency-critical with too few replicas to absorb a loss. Stateless services with several replicas spread across zones, PDBs and fast start-up are the ideal Spot candidates; batch jobs that checkpoint are good too.

</details>

## Scenarios

<details class="q"><summary>Karpenter keeps consolidating nodes and our long-running jobs get killed. Fix it.</summary>

Add `karpenter.sh/do-not-disrupt: "true"` to the job pods so their nodes aren't voluntarily disrupted while they run. Put jobs on their own NodePool with `consolidationPolicy: WhenEmpty` (only remove empty nodes), and use disruption budgets (for example no disruption during business hours, or `nodes: "1"`). Add PDBs for services. Make jobs checkpoint and resume if possible. Remember involuntary disruptions (Spot interruptions, hardware failures) still happen, so long jobs belong on on-demand capacity unless they checkpoint.

</details>

<details class="q"><summary>Pods are Pending and Karpenter isn't launching nodes. What do you check?</summary>

Karpenter's logs and the pod events: it reports why it can't provision. Common causes: no NodePool's requirements match the pod (a node selector, an architecture, a toleration that no NodePool provides); the NodePool hit its `limits`; the requested resources exceed every allowed instance type; subnets or security groups not found by the selector tags; IAM role or instance profile problems; insufficient capacity for the only allowed instance types in the zone (widen requirements); a PVC pinned to a zone the NodePool doesn't allow. Also check pods aren't pending for non-node reasons (ResourceQuota, a missing PVC).

</details>

<details class="q"><summary>Cut the compute bill of a 100-node EKS cluster by 40% without hurting reliability.</summary>

Measure where cost goes (Kubecost or per-NodePool costs). Right-size requests using VPA recommendations, since inflated requests are the usual biggest waste and they also break bin-packing. Enable Karpenter consolidation so the cluster repacks. Move stateless services with 3+ replicas and PDBs to Spot with broad instance flexibility and on-demand fallback. Adopt Graviton (arm64) instances where images support it (typically ~20% better price-performance). Cover the stable baseline with Compute Savings Plans. Scale non-production clusters down at night. Keep critical and stateful workloads on on-demand with topology spread and headroom, and watch SLOs throughout.

</details>

<details class="q"><summary>Scenario: you change the AMI in the EC2NodeClass. What happens across the cluster?</summary>

Every node launched from that EC2NodeClass is now **drifted** (it no longer matches its spec). Karpenter replaces drifted nodes gradually, respecting the NodePool's disruption budgets and PDBs: launch a replacement, cordon and drain the old node, terminate it. This is effectively an automatic rolling node upgrade. That's powerful, and also why `@latest` AMI aliases are risky in production: a new AMI release triggers a fleet-wide rollout you didn't schedule. Pin AMI versions, test in staging, and use budgets to control the pace.

</details>

## Traps
- Saying Karpenter scales pods.
- Narrow instance requirements with Spot (poor availability, frequent interruptions).
- Running the Karpenter controller on nodes it manages.
- Forgetting PDBs, then blaming consolidation for outages.
- Using `latest` AMI aliases in production without testing (drift will roll every node to a new AMI automatically).
- Inflated pod requests, which make Karpenter buy capacity you don't use.
