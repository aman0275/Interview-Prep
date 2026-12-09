# The Kubernetes ecosystem: CNI, CSI, CoreDNS, operators, service mesh and GitOps

**Why there's an "ecosystem" at all.** Kubernetes deliberately defines *interfaces* rather than implementing everything: it says "every pod gets an IP" but lets a CNI plugin do it; it says "volumes get provisioned" but lets a CSI driver do it; it says "you can add your own object types" and lets operators manage them. This keeps the core small and lets clouds and vendors plug in. In interviews, these plug-ins are where real production problems live: running out of IPs, DNS latency, mesh overhead, and how deployments reach the cluster.

```
                 Kubernetes core (API server, scheduler, kubelet)
   ┌────────────┬────────────┬─────────────┬───────────────┬──────────────┐
   CNI          CSI          CRI           CRDs+operators  Admission webhooks
 (networking)  (storage)   (runtime)     (new object types) (policy, injection)
 VPC CNI,      EBS, EFS     containerd    Strimzi, Karpenter, Kyverno, Istio
 Cilium                                   cert-manager, Argo  sidecar injector
```

## CNI: pod networking

### Understand
Kubernetes requires that every pod gets its own IP and can reach every other pod without NAT. Kubernetes doesn't implement this itself: a **Container Network Interface (CNI)** plugin does.

**Why "every pod gets an IP" matters.** In plain Docker, containers on a host share the host's IP and you map ports (`-p 8080:80`). With hundreds of containers across many hosts, port mapping becomes unmanageable: two containers can't both use port 8080 on one host, and every client must know which host port maps to which container. Giving each pod its own IP means every app can listen on its normal port and talk to any other pod directly, like VMs on a flat network.

**What the CNI plugin actually does when a pod starts.** The kubelet creates the pod's network namespace and calls the CNI plugin, which (1) allocates an IP from a pool, (2) creates a virtual network interface pair connecting the pod's namespace to the node, and (3) sets up routes (or an overlay tunnel) so packets to that IP from any other node arrive here.

### The main options

| CNI | How | Notes |
|---|---|---|
| **AWS VPC CNI** | Pods get real VPC IPs from the node's ENIs | Native VPC routing, security groups for pods; **IP exhaustion** in small subnets; pods per node limited by ENIs (prefix delegation raises it) |
| **Calico** | Routes (BGP) or overlay (VXLAN/IP-in-IP); strong NetworkPolicy | Popular for policy |
| **Cilium** | **eBPF** in the kernel: routing, load balancing (can replace kube-proxy), NetworkPolicy at L3–L7, observability (Hubble) | Increasingly the default choice; EKS supports it |
| Flannel | Simple VXLAN overlay | No NetworkPolicy by itself |

**Overlay vs native routing:** overlays encapsulate pod traffic between nodes (works anywhere, small overhead); native routing (VPC CNI, BGP) uses the underlying network directly (faster, but pod IPs consume real address space).

```
Overlay (VXLAN):   pod A (10.244.1.5) → [outer packet node1 → node2 [inner packet to 10.244.2.7]] → pod B
Native (VPC CNI):  pod A (10.0.12.5)  → VPC routes it directly → pod B (10.0.40.7)   (pod IPs are VPC IPs)
```

**Why the VPC CNI runs out of IPs.** Each pod takes a real IP from the subnet. A /24 subnet has about 250 usable addresses; three nodes running 80 pods each, plus warm IPs the CNI pre-allocates for fast pod start, exhausts it quickly. Each instance type also has a maximum number of ENIs and IPs per ENI, which caps pods per node (prefix delegation assigns /28 blocks to ENIs to raise that cap).

**Why eBPF (Cilium) is the trend.** kube-proxy implements Services with iptables rules: thousands of Services mean tens of thousands of rules evaluated in sequence, and updates rewrite large tables. eBPF programs run inside the kernel and use hash-map lookups, so Service routing stays fast at scale; the same mechanism also enforces L3–L7 network policy and exports flow-level observability (Hubble) without sidecars.

> **Trap** — On EKS with the VPC CNI, "pods stuck in ContainerCreating with IP allocation errors" means the subnet ran out of IPs or the node hit its ENI/IP limit. Fixes: larger or secondary CIDR subnets (custom networking), prefix delegation, or a different CNI.

## CSI: storage plugins
The **Container Storage Interface** lets storage vendors ship drivers outside Kubernetes' core: the controller part provisions, attaches and snapshots volumes; the node part (a DaemonSet) mounts them. On AWS: **EBS CSI driver** (block, one AZ, RWO), **EFS CSI driver** (NFS, multi-AZ, RWX), and the **Mountpoint for S3** CSI driver. Covered in the workloads module.

**Why CSI replaced in-tree drivers.** Storage drivers used to be compiled into Kubernetes itself, so fixing an EBS bug meant waiting for a Kubernetes release, and every vendor's code lived in the core repository. CSI moved drivers out: vendors release on their own schedule, and Kubernetes only speaks a standard gRPC interface.

## CoreDNS
CoreDNS is the cluster DNS server (a Deployment in `kube-system`). It answers `service.namespace.svc.cluster.local` from the API server's Services and EndpointSlices, and forwards other names upstream.

**The `ndots:5` problem:** pod `resolv.conf` has `ndots:5` and several search domains, so a name like `api.stripe.com` (only 2 dots) is first tried as `api.stripe.com.default.svc.cluster.local`, `…svc.cluster.local`, `…cluster.local`, and so on, before the real lookup. That can multiply DNS queries by 4–5×. Fixes: use fully qualified names with a trailing dot, lower `ndots` in the pod's `dnsConfig`, run **NodeLocal DNSCache**, and scale CoreDNS (cluster-proportional autoscaler).

```
pod looks up "api.stripe.com" (2 dots < ndots 5 → try search domains first)
  1. api.stripe.com.payments.svc.cluster.local   → NXDOMAIN
  2. api.stripe.com.svc.cluster.local            → NXDOMAIN
  3. api.stripe.com.cluster.local                → NXDOMAIN
  4. api.stripe.com.ec2.internal                 → NXDOMAIN
  5. api.stripe.com                              → answer
(each for both A and AAAA records → up to 10 queries for one name)
```

**Why it matters in production.** At high request rates, these extra lookups overload CoreDNS and occasionally hit Linux conntrack races on UDP, which show up as random 5-second delays (the DNS client's retry timeout) on outbound calls. NodeLocal DNSCache runs a small cache on every node, so most lookups never leave the node.

## Operators and CRDs

### Understand
Kubernetes' built-in controllers know about Deployments and Services, not about "a Postgres cluster with failover and backups". **Custom Resource Definitions (CRDs)** add new object types; an **operator** is a controller that reconciles them, encoding operational knowledge (how to upgrade, fail over, back up) as code.

**Why operators exist.** Running a stateful system well involves expert procedures: "to upgrade Kafka, roll brokers one at a time, waiting until under-replicated partitions are zero before moving on"; "if the Postgres primary fails, promote the replica with the least lag and repoint the service". Traditionally that lived in runbooks and in people's heads. An operator turns the runbook into a controller that runs it automatically, 24/7, using the same reconcile-loop pattern as Kubernetes itself.

```
kind: PostgresCluster            ← custom resource you write
spec: { instances: 3, backups: s3://… }
        ▼ watched by
Operator (controller): creates StatefulSets, Services, Secrets, backup CronJobs;
                       on primary failure → promotes a replica; on version bump → rolling upgrade
```

**Examples:** Strimzi (Kafka), CloudNativePG / Zalando (Postgres), Prometheus Operator (`ServiceMonitor`, `PrometheusRule`), cert-manager (`Certificate`), External Secrets Operator, Karpenter itself (`NodePool`), Argo CD (`Application`).

**Building one:** Kubebuilder or Operator SDK (Go), Kopf (Python). Reconcile loops must be **idempotent** and **level-triggered**: compute desired state from scratch each time, and use status and finalizers (for cleanup before deletion).

**Finalizers, explained.** If you delete a `PostgresCluster` object, the operator may need to take a final backup or delete an S3 bucket first. A finalizer is a marker on the object that tells Kubernetes "don't actually remove this until I've cleaned up". The object stays in `Terminating` until the operator finishes and removes the finalizer. (A stuck finalizer, for example after uninstalling the operator, is why some objects never finish deleting.)

### Say it
> **30 seconds** — An operator extends Kubernetes with a custom resource and a controller that manages it, turning a runbook into code. For example, with a Postgres operator I declare "a three-instance cluster with backups to S3", and the operator creates the StatefulSet, services and backup jobs, and handles failover and upgrades. It's the same reconcile-loop pattern Kubernetes uses internally, applied to an application.

## Service mesh and Istio

### Understand
In a microservice system, every service needs the same networking features: mutual TLS, retries, timeouts, circuit breaking, traffic splitting, and metrics and traces for every call. Building them into every service, in every language, is repetitive and inconsistent. A **service mesh** moves them into the infrastructure.

**The problem in practice.** Team A uses Java with Resilience4j and sets 2-second timeouts; team B uses Python with its own retry decorator and no timeouts; team C forgot TLS between services. Nobody can answer "which services call payments, and how often do those calls fail?" without each team adding metrics. A mesh gives every service the same mTLS, timeouts, retries and metrics, configured centrally, without changing application code.

### How it works
- **Data plane:** proxies (usually **Envoy**) next to every workload intercept all traffic. Classic model: a **sidecar** in every pod. Newer model: **Istio ambient mode** (stable in Istio 1.24, late 2024) uses a per-node L4 proxy (**ztunnel**) for mTLS and optional per-namespace **waypoint** proxies for L7 features, so there are no sidecars to inject, restart or pay memory for.
- **Control plane** (Istio's **istiod**): pushes configuration and certificates to the proxies (via the xDS APIs).

```
Sidecar mode:
  [ orders app ⇄ Envoy ] ══ mTLS ══ [ Envoy ⇄ payments app ]      (one proxy per pod)
Ambient mode:
  orders pod → ztunnel (node A) ══ mTLS (L4) ══ ztunnel (node B) → payments pod
                    └─ optional waypoint proxy for L7 rules (retries, routing, authz on paths)
istiod ── config + certificates ──► all proxies
```

### What a mesh gives you
- **Security:** automatic **mTLS** between services, workload identity (SPIFFE), authorisation policies ("only `orders` may call `payments`").
- **Traffic management:** retries, timeouts, circuit breaking (outlier detection), canary traffic splits by percentage or header, fault injection, mirroring.
- **Observability:** uniform golden-signal metrics and trace spans for every hop, without code changes (apps must still propagate trace headers).

**mTLS in one paragraph.** Normal TLS proves the *server's* identity to the client. Mutual TLS also proves the *client's* identity to the server: both present certificates. In a mesh, istiod issues each workload a short-lived certificate tied to its service account identity, and proxies rotate them automatically. Result: traffic between services is encrypted, and `payments` can know for certain that the caller is `orders` and enforce "only `orders` may call me", which is the basis of zero-trust networking.

### Costs
Extra latency per hop (sidecars: about a millisecond), memory and CPU per pod, a complex control plane to upgrade, and a steep debugging curve. Alternatives: **Linkerd** (simpler, lighter, Rust proxy), **Cilium service mesh** (eBPF, sidecarless), or just libraries (Resilience4j) plus NetworkPolicies when you have few services.

### When to adopt
When you have many services and languages, a zero-trust requirement (mTLS everywhere), or need advanced traffic management for progressive delivery. Not for five services owned by one team.

### Say it
> **2 minutes** — A service mesh takes cross-cutting networking concerns out of application code: mTLS between services, retries, timeouts, circuit breaking, traffic splitting, and consistent telemetry. Istio does it with Envoy proxies in the data plane, programmed by istiod in the control plane. Traditionally that's a sidecar per pod; ambient mode replaces sidecars with a per-node proxy for L4 and mTLS, plus optional waypoint proxies for L7 policies, which cuts the resource overhead and operational pain a lot. I'd adopt one when we have enough services and languages that doing this in libraries is inconsistent, or when we need zero-trust mTLS and canary routing. For a small system, the latency, cost and complexity aren't worth it.

<details class="q"><summary>Interview: service mesh vs a resilience library like Resilience4j — which do you choose?</summary>

They overlap on timeouts, retries and circuit breaking. A library lives in the app: precise, language-specific, can implement business-aware fallbacks (return cached recommendations), and adds no infrastructure. A mesh lives in the network: language-agnostic, consistent across every service, centrally configured, and adds mTLS, traffic splitting and uniform telemetry, at the cost of extra hops, resources and operational complexity. With a few services in one language, I'd use the library plus NetworkPolicies. With many services, several languages or a zero-trust requirement, the mesh, and I'd still keep business fallbacks in the app, because the mesh can't know what a sensible degraded response is. And I'd make sure retries aren't configured in both places.

</details>

## GitOps and Argo CD

### Understand
**GitOps** means Git is the single source of truth for the desired state of your clusters, and an agent **in the cluster pulls** that state and reconciles it continuously. Deployment = merge a pull request. Rollback = revert a commit.

**Why GitOps.** With push-based deploys, the CI system holds powerful credentials to every cluster, and once it has run `kubectl apply`, nothing notices if someone later edits a resource by hand: the cluster slowly drifts from what's in Git, and nobody knows what's really running. GitOps flips it: the cluster pulls from Git, compares constantly, and either alerts on drift or fixes it. Git history becomes the audit log of every change to production.

### How Argo CD works
- An **Application** resource points to a Git repo path (plain YAML, Helm chart or Kustomize overlay) and a destination cluster and namespace.
- Argo CD renders the manifests, compares them to the live cluster, shows **OutOfSync** differences, and syncs (automatically or manually). With **self-heal**, manual `kubectl` changes are reverted (drift correction). With **prune**, resources removed from Git are deleted.
- **ApplicationSets** generate Applications for many clusters or environments from templates. **Sync waves and hooks** order resources (CRDs before custom resources; migrations before the app).
- **Argo Rollouts** (a sibling project) adds canary and blue-green with automated analysis.
- **Flux** is the main alternative (more composable, CLI-first, no built-in UI).

```
Developer PR ─► app repo ─► CI: build, test, scan, push image :1.4.2
                              └─► PR/commit to config repo: image tag 1.4.1 → 1.4.2
Argo CD (in cluster) ─ watches config repo ─► sees new commit ─► renders Helm/Kustomize
                    ─► diff vs live ─► sync ─► cluster now runs 1.4.2
Rollback: git revert the tag commit → Argo CD syncs back to 1.4.1
```

### Push CI/CD vs pull GitOps

| | Push (CI runs `kubectl`/`helm` against the cluster) | Pull (GitOps agent in the cluster) |
|---|---|---|
| Credentials | CI needs cluster admin credentials | Cluster pulls from Git; CI never touches the cluster |
| Drift | Undetected | Detected and corrected |
| Audit and rollback | CI logs | Git history; revert to roll back |
| Multi-cluster | Pipeline per cluster | Declarative fleet management |
| Speed of feedback | Immediate in the pipeline | Asynchronous; need notifications |

The common combination: **CI builds and tests the image, then commits the new image tag to the config repo; Argo CD deploys it.**

> **From your work** — Your deploys were push-based through GitHub Actions to EKS and Beanstalk. A good senior reflection: *"That was simple and fast for our size; as the number of services and environments grew, I'd move to Argo CD so CI no longer needs cluster credentials and we get drift detection."*

<details class="q"><summary>Interview: what problems does GitOps NOT solve?</summary>

Secrets: you still need a safe way to get them into the cluster (External Secrets, Sealed Secrets, SOPS), never plain Secrets in Git. Ordering and data: database migrations and schema changes need sync waves or hooks and backward-compatible design; reverting a commit doesn't revert a migration. Progressive delivery: plain Argo CD syncs everything at once, so canaries need Argo Rollouts or Flagger. Feedback: a merged PR isn't a successful deploy, so you need health checks and notifications. And infrastructure outside the cluster (VPCs, databases) is usually still Terraform, unless you add something like Crossplane.

</details>

## Traps
- Thinking the mesh removes the need for apps to propagate trace context (it doesn't).
- Calling Kubernetes Secrets in Git "GitOps" without encrypting them (use Sealed Secrets, SOPS, or External Secrets pointing to a secret manager).
- Operators that aren't idempotent.
- Ignoring IP exhaustion with the AWS VPC CNI.
- Adopting a mesh for a handful of services and paying the complexity without the benefit.
