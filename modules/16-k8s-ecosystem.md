# The Kubernetes ecosystem: CNI, CSI, CoreDNS, operators, service mesh and GitOps

## CNI: pod networking

### Understand
Kubernetes requires that every pod gets its own IP and can reach every other pod without NAT. Kubernetes doesn't implement this itself: a **Container Network Interface (CNI)** plugin does.

### The main options

| CNI | How | Notes |
|---|---|---|
| **AWS VPC CNI** | Pods get real VPC IPs from the node's ENIs | Native VPC routing, security groups for pods; **IP exhaustion** in small subnets; pods per node limited by ENIs (prefix delegation raises it) |
| **Calico** | Routes (BGP) or overlay (VXLAN/IP-in-IP); strong NetworkPolicy | Popular for policy |
| **Cilium** | **eBPF** in the kernel: routing, load balancing (can replace kube-proxy), NetworkPolicy at L3–L7, observability (Hubble) | Increasingly the default choice; EKS supports it |
| Flannel | Simple VXLAN overlay | No NetworkPolicy by itself |

**Overlay vs native routing:** overlays encapsulate pod traffic between nodes (works anywhere, small overhead); native routing (VPC CNI, BGP) uses the underlying network directly (faster, but pod IPs consume real address space).

> **Trap** — On EKS with the VPC CNI, "pods stuck in ContainerCreating with IP allocation errors" means the subnet ran out of IPs or the node hit its ENI/IP limit. Fixes: larger or secondary CIDR subnets (custom networking), prefix delegation, or a different CNI.

## CSI: storage plugins
The **Container Storage Interface** lets storage vendors ship drivers outside Kubernetes' core: the controller part provisions, attaches and snapshots volumes; the node part (a DaemonSet) mounts them. On AWS: **EBS CSI driver** (block, one AZ, RWO), **EFS CSI driver** (NFS, multi-AZ, RWX), and the **Mountpoint for S3** CSI driver. Covered in the workloads module.

## CoreDNS
CoreDNS is the cluster DNS server (a Deployment in `kube-system`). It answers `service.namespace.svc.cluster.local` from the API server's Services and EndpointSlices, and forwards other names upstream.

**The `ndots:5` problem:** pod `resolv.conf` has `ndots:5` and several search domains, so a name like `api.stripe.com` (only 2 dots) is first tried as `api.stripe.com.default.svc.cluster.local`, `…svc.cluster.local`, `…cluster.local`, and so on, before the real lookup. That can multiply DNS queries by 4–5×. Fixes: use fully qualified names with a trailing dot, lower `ndots` in the pod's `dnsConfig`, run **NodeLocal DNSCache**, and scale CoreDNS (cluster-proportional autoscaler).

## Operators and CRDs

### Understand
Kubernetes' built-in controllers know about Deployments and Services, not about "a Postgres cluster with failover and backups". **Custom Resource Definitions (CRDs)** add new object types; an **operator** is a controller that reconciles them, encoding operational knowledge (how to upgrade, fail over, back up) as code.

```
kind: PostgresCluster            ← custom resource you write
spec: { instances: 3, backups: s3://… }
        ▼ watched by
Operator (controller): creates StatefulSets, Services, Secrets, backup CronJobs;
                       on primary failure → promotes a replica; on version bump → rolling upgrade
```

**Examples:** Strimzi (Kafka), CloudNativePG / Zalando (Postgres), Prometheus Operator (`ServiceMonitor`, `PrometheusRule`), cert-manager (`Certificate`), External Secrets Operator, Karpenter itself (`NodePool`), Argo CD (`Application`).

**Building one:** Kubebuilder or Operator SDK (Go), Kopf (Python). Reconcile loops must be **idempotent** and **level-triggered**: compute desired state from scratch each time, and use status and finalizers (for cleanup before deletion).

### Say it
> **30 seconds** — An operator extends Kubernetes with a custom resource and a controller that manages it, turning a runbook into code. For example, with a Postgres operator I declare "a three-instance cluster with backups to S3", and the operator creates the StatefulSet, services and backup jobs, and handles failover and upgrades. It's the same reconcile-loop pattern Kubernetes uses internally, applied to an application.

## Service mesh and Istio

### Understand
In a microservice system, every service needs the same networking features: mutual TLS, retries, timeouts, circuit breaking, traffic splitting, and metrics and traces for every call. Building them into every service, in every language, is repetitive and inconsistent. A **service mesh** moves them into the infrastructure.

### How it works
- **Data plane:** proxies (usually **Envoy**) next to every workload intercept all traffic. Classic model: a **sidecar** in every pod. Newer model: **Istio ambient mode** (stable in Istio 1.24, late 2024) uses a per-node L4 proxy (**ztunnel**) for mTLS and optional per-namespace **waypoint** proxies for L7 features, so there are no sidecars to inject, restart or pay memory for.
- **Control plane** (Istio's **istiod**): pushes configuration and certificates to the proxies (via the xDS APIs).

### What a mesh gives you
- **Security:** automatic **mTLS** between services, workload identity (SPIFFE), authorisation policies ("only `orders` may call `payments`").
- **Traffic management:** retries, timeouts, circuit breaking (outlier detection), canary traffic splits by percentage or header, fault injection, mirroring.
- **Observability:** uniform golden-signal metrics and trace spans for every hop, without code changes (apps must still propagate trace headers).

### Costs
Extra latency per hop (sidecars: about a millisecond), memory and CPU per pod, a complex control plane to upgrade, and a steep debugging curve. Alternatives: **Linkerd** (simpler, lighter, Rust proxy), **Cilium service mesh** (eBPF, sidecarless), or just libraries (Resilience4j) plus NetworkPolicies when you have few services.

### When to adopt
When you have many services and languages, a zero-trust requirement (mTLS everywhere), or need advanced traffic management for progressive delivery. Not for five services owned by one team.

### Say it
> **2 minutes** — A service mesh takes cross-cutting networking concerns out of application code: mTLS between services, retries, timeouts, circuit breaking, traffic splitting, and consistent telemetry. Istio does it with Envoy proxies in the data plane, programmed by istiod in the control plane. Traditionally that's a sidecar per pod; ambient mode replaces sidecars with a per-node proxy for L4 and mTLS, plus optional waypoint proxies for L7 policies, which cuts the resource overhead and operational pain a lot. I'd adopt one when we have enough services and languages that doing this in libraries is inconsistent, or when we need zero-trust mTLS and canary routing. For a small system, the latency, cost and complexity aren't worth it.

## GitOps and Argo CD

### Understand
**GitOps** means Git is the single source of truth for the desired state of your clusters, and an agent **in the cluster pulls** that state and reconciles it continuously. Deployment = merge a pull request. Rollback = revert a commit.

### How Argo CD works
- An **Application** resource points to a Git repo path (plain YAML, Helm chart or Kustomize overlay) and a destination cluster and namespace.
- Argo CD renders the manifests, compares them to the live cluster, shows **OutOfSync** differences, and syncs (automatically or manually). With **self-heal**, manual `kubectl` changes are reverted (drift correction). With **prune**, resources removed from Git are deleted.
- **ApplicationSets** generate Applications for many clusters or environments from templates. **Sync waves and hooks** order resources (CRDs before custom resources; migrations before the app).
- **Argo Rollouts** (a sibling project) adds canary and blue-green with automated analysis.
- **Flux** is the main alternative (more composable, CLI-first, no built-in UI).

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

## Traps
- Thinking the mesh removes the need for apps to propagate trace context (it doesn't).
- Calling Kubernetes Secrets in Git "GitOps" without encrypting them (use Sealed Secrets, SOPS, or External Secrets pointing to a secret manager).
- Operators that aren't idempotent.
- Ignoring IP exhaustion with the AWS VPC CNI.
