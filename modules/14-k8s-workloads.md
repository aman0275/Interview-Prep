# Kubernetes workloads, configuration, networking and storage

**The map of this module.** You'll rarely create a pod directly. You'll create a **controller** (Deployment, StatefulSet, Job…) that creates pods for you; a **Service** that gives those pods a stable address; an **Ingress or Gateway** that exposes them to the internet; **ConfigMaps and Secrets** that configure them; **namespaces, RBAC and policies** that keep teams apart; and **volumes** that store data. Here's how they connect:

```
Gateway/Ingress ─► Service (stable IP + DNS) ─► selects pods by label ◄── created by ── Deployment/StatefulSet
                                                     │  mounts                          (desired replicas)
                                                     ├─ ConfigMap / Secret (config)
                                                     └─ PVC ─► PV ─► real disk (EBS/EFS)  ◄── StorageClass provisions
All of it lives in a Namespace, guarded by RBAC, ResourceQuota and NetworkPolicy.
```

The glue is **labels and selectors**: a Deployment stamps `app: orders` on its pods; the Service selects `app: orders`; a NetworkPolicy allows traffic to `app: orders`. Nothing references a pod by name, because pods are replaced all the time.

## Pods

### Understand
A **pod** is the smallest deployable unit: one or more containers that share a network namespace (same IP, talk over `localhost`) and can share volumes, scheduled together on one node. Usually one main container per pod, plus optional helpers:
- **Init containers** run to completion before the main containers (wait for a dependency, run a migration, fetch config).
- **Sidecar containers** run alongside (log shippers, proxies). Native sidecars (an init container with `restartPolicy: Always`, stable since v1.33) start before and stop after the main container, which fixes old ordering problems.

Pods are **ephemeral and disposable**: when one dies it's replaced by a new pod with a new IP. Never manage bare pods; use a controller.

**Why a pod and not just a container?** Some processes are so tightly coupled they must live together: an app and a proxy that intercepts its traffic, or an app and an agent that ships the files it writes. Putting them in one pod guarantees they're scheduled on the same node, share `localhost` and can share a volume. Kubernetes manages the group as one unit.

**The pod lifecycle in brief.** `Pending` (accepted, waiting to be scheduled or for images to pull) → `Running` (at least one container running) → `Succeeded` or `Failed` (all containers exited). Inside a running pod, each container has its own state (`Waiting`, `Running`, `Terminated`) and restart count; `CrashLoopBackOff` is a `Waiting` reason meaning "it keeps crashing, and I'm waiting longer and longer before restarting it".

## The workload controllers

| Controller | Purpose | Key behaviour | Use for |
|---|---|---|---|
| **Deployment** | Stateless replicas | Manages ReplicaSets; rolling updates and rollbacks; pods interchangeable | APIs, web apps, workers |
| **ReplicaSet** | Keep N identical pods | Used by Deployments; rarely used directly | — |
| **StatefulSet** | Stateful replicas | Stable names (`db-0`, `db-1`), stable per-pod storage via `volumeClaimTemplates`, ordered start/stop/update, stable DNS via a headless Service | Databases, Kafka, ZooKeeper, Elasticsearch |
| **DaemonSet** | One pod per node (or per matching node) | Added automatically when nodes join | Log agents, node exporters, CNI and CSI agents |
| **Job** | Run to completion | Retries (`backoffLimit`), parallelism, completions; `activeDeadlineSeconds` | Batch tasks, migrations |
| **CronJob** | Jobs on a schedule | `concurrencyPolicy: Forbid/Replace/Allow`, `startingDeadlineSeconds` | Nightly reports, cleanup |

**How a Deployment does a rolling update (and rollback).** A Deployment doesn't manage pods directly; it manages **ReplicaSets**, one per version of the pod template. When you change the image, it creates a new ReplicaSet and shifts replicas across gradually:

```
v1 ReplicaSet: 4 pods            v2 ReplicaSet: 0 pods
scale v2 → 1 (maxSurge 1)        wait until v2 pod is Ready
scale v1 → 3                     scale v2 → 2 ... and so on
v1 ReplicaSet: 0 pods (kept)     v2 ReplicaSet: 4 pods
```

The old ReplicaSet is kept with 0 replicas, so `kubectl rollout undo` just scales it back up: rollback is instant because nothing needs rebuilding. `maxSurge` (extra pods allowed during the rollout) and `maxUnavailable` (pods allowed to be missing) control speed vs safety. The rollout only progresses as new pods become **Ready**, which is why readiness probes are essential: without them, a broken version is "ready" immediately and replaces everything.

**Why StatefulSets exist.** A database replica isn't interchangeable: `db-0` is the primary with its own data on its own disk, and its peers must be able to find *it* specifically. A Deployment would give a replacement pod a random name, a new IP and possibly a fresh empty volume. A StatefulSet guarantees that the replacement for `db-0` is again called `db-0`, reachable at `db-0.db.namespace.svc`, and reattached to `db-0`'s own volume. It also starts `db-0` before `db-1` (so a primary can come up first) and updates in reverse order.

**DaemonSets, Jobs and CronJobs in one line each.** A DaemonSet guarantees one copy per node, for node-level agents (logs, metrics, networking). A Job runs pods until a number of them complete successfully, retrying failures. A CronJob creates Jobs on a schedule; set `concurrencyPolicy: Forbid` if two runs must never overlap.

### Deployment vs StatefulSet: the interview version
> **30 seconds** — A Deployment treats pods as interchangeable cattle: random names, any can be replaced, all share the same volume claim if any. A StatefulSet gives each replica an identity that survives rescheduling: a stable ordinal name, a stable DNS name through a headless service, and its own persistent volume that follows it. It also starts, stops and updates pods in order. I use StatefulSets for clustered stateful systems like databases or Kafka brokers, though in the cloud I'd usually prefer a managed database over running one in a StatefulSet.

## Services: stable networking for unstable pods

### Understand
Pods come and go with new IPs. A **Service** gives a stable virtual IP and DNS name, and load-balances to the pods matching its **label selector** that are **Ready**.

| Type | What it does | Use |
|---|---|---|
| **ClusterIP** (default) | Virtual IP reachable inside the cluster | Service-to-service |
| **NodePort** | Opens a port (30000–32767) on every node | Rarely directly; building block |
| **LoadBalancer** | Provisions a cloud load balancer (on AWS, an NLB via the AWS Load Balancer Controller) | Exposing TCP services |
| **ExternalName** | DNS CNAME to an external name | Aliasing external services |
| **Headless** (`clusterIP: None`) | No virtual IP; DNS returns each pod's IP | StatefulSets, client-side load balancing |

Under the hood, the **EndpointSlice** controller tracks ready pod IPs, and kube-proxy (iptables/IPVS) or eBPF routes the virtual IP to them. DNS names look like `orders.payments.svc.cluster.local`.

**Follow one request.** The checkout pod calls `http://orders/api`. CoreDNS resolves `orders` (in the same namespace) to the Service's ClusterIP, say `172.20.14.9`. That IP doesn't belong to any machine; it's virtual. On the checkout pod's node, kube-proxy has written iptables rules (or Cilium has loaded eBPF programs) that say "packets to `172.20.14.9:80` → pick one of these ready pod IPs and rewrite the destination". The packet goes straight to, say, `10.0.3.17:8080` on another node. If that pod fails its readiness probe, it's removed from the EndpointSlice, the rules are updated, and new connections stop going to it.

```
checkout pod ─► DNS "orders" → 172.20.14.9 (ClusterIP, virtual)
            ─► node's iptables/eBPF: 172.20.14.9:80 → {10.0.3.17, 10.0.5.22, 10.0.7.8}:8080 (ready pods only)
            ─► 10.0.3.17:8080
```

## Ingress and the Gateway API

### Understand
Services handle L4. To expose many HTTP services through one entry point with host and path routing and TLS, use **Ingress** (or its successor, the **Gateway API**).

- **Ingress** is just a set of rules; an **ingress controller** implements them (NGINX, Traefik, HAProxy, or the AWS Load Balancer Controller, which creates an ALB per Ingress or Ingress group).
- **Gateway API** is the modern, more expressive standard: `GatewayClass` → `Gateway` (owned by the platform team) → `HTTPRoute`/`GRPCRoute` (owned by app teams), with traffic splitting, header matching and cross-namespace delegation built in.
- The community **ingress-nginx** controller was retired (maintenance ended in early 2026), so new platforms are moving to Gateway API implementations (Envoy Gateway, Istio, Cilium, NGINX Gateway Fabric) or cloud controllers. Mentioning this shows you're current.

```
Internet ─► ALB / NLB ─► Ingress controller or Gateway ─► Service ─► Pods
             host: api.example.com, path /orders → orders-svc:80
```

**Why Gateway API replaced Ingress.** Ingress could only express host and path routing; anything else (canary weights, header matching, timeouts, rewrites) needed controller-specific annotations, so configs weren't portable and one big Ingress object mixed platform and app concerns. Gateway API splits the roles: the platform team owns the `Gateway` (listeners, TLS certificates, which namespaces may attach), and each app team owns its own `HTTPRoute` in its namespace, with traffic splitting and matching built into the standard.

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata: { name: orders, namespace: orders }
spec:
  parentRefs: [{ name: public-gw, namespace: platform }]
  hostnames: ["api.example.com"]
  rules:
  - matches: [{ path: { type: PathPrefix, value: /orders } }]
    backendRefs:
    - { name: orders-v1, port: 80, weight: 90 }
    - { name: orders-v2, port: 80, weight: 10 }     # 10% canary, no annotations needed
```

## ConfigMaps and Secrets

- **ConfigMap:** non-sensitive configuration as key-value pairs or files. Consumed as environment variables or mounted files.
- **Secret:** the same idea for sensitive values, but **only base64-encoded, not encrypted** by default. Protect them with: etcd encryption at rest (KMS envelope encryption, on by default in EKS for new clusters), RBAC limits on who can read Secrets, and, better, an external source of truth:
  - **External Secrets Operator:** syncs from AWS Secrets Manager or Parameter Store into Kubernetes Secrets.
  - **Secrets Store CSI Driver:** mounts secrets directly from the provider as files.
- **Updates:** mounted ConfigMaps and Secrets update in the pod eventually (about a minute); environment variables **don't** update until the pod restarts. Common pattern: put a hash of the config in a pod annotation (Helm's `checksum/config`) so config changes trigger a rolling restart.

**Why separate config from the image.** The same image should run in dev, staging and production; only configuration differs. If config were baked into the image, you'd build a different image per environment, and what you tested wouldn't be exactly what you ship. Keeping config in ConfigMaps and Secrets means one tested image, promoted unchanged.

**Why "base64 isn't encryption" matters.** Anyone with permission to `get` Secrets in a namespace (or read etcd, or read a backup of it) can decode them in a second. So the controls are: encrypt etcd at rest with KMS, restrict RBAC so only the workloads and few people that need Secrets can read them, avoid putting Secrets in Git (or use Sealed Secrets / SOPS if you must), and prefer an external store (Secrets Manager, Vault) as the source of truth with rotation.

> **From your work** — On AKS you used Azure Key Vault through the CSI driver; on AWS, Secrets Manager. That's the "Secrets Store CSI Driver" and "external secret store" answer from real experience.

## Namespaces, RBAC, quotas and policies

- **Namespaces** partition a cluster logically: per team, per environment or per app. Names are unique within a namespace. They are **not** a hard security boundary on their own.
- **RBAC:** `Role`/`ClusterRole` (what verbs on which resources) bound to users, groups or service accounts with `RoleBinding`/`ClusterRoleBinding`. Least privilege for CI systems and workloads.
- **ResourceQuota:** cap total CPU, memory, object counts per namespace. **LimitRange:** default and maximum requests and limits per container.
- **NetworkPolicy:** pod-level firewall rules (default deny, then allow specific traffic). Requires a CNI that enforces it (Calico, Cilium; the AWS VPC CNI supports network policies too).
- **Pod Security Admission:** enforce `baseline` or `restricted` standards (no privileged containers, non-root) per namespace.

**How these combine into tenant isolation.** A namespace alone only separates names. To isolate team A from team B you layer: RBAC (A's people and CI can only touch namespace A), ResourceQuota (A can't consume the whole cluster), NetworkPolicy (B's pods can't call A's database), Pod Security (nobody runs privileged containers that could escape to the node), and for stricter needs, separate node pools or separate clusters.

```yaml
# Default deny all ingress in a namespace, then allow only the API to reach the DB
kind: NetworkPolicy
apiVersion: networking.k8s.io/v1
metadata: { name: db-allow-api, namespace: orders }
spec:
  podSelector: { matchLabels: { app: orders-db } }
  ingress:
  - from: [{ podSelector: { matchLabels: { app: orders-api } } }]
    ports: [{ port: 5432 }]
```

**Workload identity on AWS.** Pods shouldn't use node credentials or static access keys. **IRSA** (IAM Roles for Service Accounts) or the newer **EKS Pod Identity** maps a Kubernetes service account to an IAM role, so each workload gets temporary AWS credentials scoped to exactly what it needs (this pod may read this one S3 bucket).

> **From your work** — You used resource quotas on your services. Combine that with LimitRanges so pods without requests get sensible defaults, otherwise quota-enforced namespaces reject them.

## Storage: volumes, PVs, PVCs and StorageClasses

### Understand
Container filesystems vanish when the container restarts. Volumes provide storage that outlives containers, and persistent volumes outlive pods.

**Why three objects (PV, PVC, StorageClass) instead of one.** They separate *who needs storage* from *how it's provided*. The app developer writes a **PVC**: "I need 50 GiB, read-write by one node, of class `gp3`". The platform team defines the **StorageClass** `gp3`: "provision EBS gp3 volumes via the EBS CSI driver, encrypted, retain on delete". When the PVC is created, the provisioner creates a real disk and a **PV** object representing it, and binds the PVC to it. The app never knows whether it's on AWS, Azure or on-premises.

```
Pod ─ uses ─► PVC "data-db-0" (50Gi, RWO, class gp3)
                    │ bound
                    ▼
              PV "pvc-8f2…" ─ represents ─► EBS volume vol-0ab… in us-east-1a
                    ▲
StorageClass "gp3" ─ provisioned it via EBS CSI driver
```

### How it works
- **Volume types in a pod:** `emptyDir` (scratch space, lives as long as the pod), `configMap`/`secret`, `projected`, and `persistentVolumeClaim`.
- **PersistentVolume (PV):** a piece of real storage (an EBS volume, an EFS share).
- **PersistentVolumeClaim (PVC):** a pod's request for storage (size, access mode, class).
- **StorageClass:** describes how to **dynamically provision** PVs (for example `gp3` EBS via the EBS CSI driver), with a reclaim policy and binding mode.
- **CSI drivers** implement provisioning, attach and mount for each storage system.

### Details that get asked
- **Access modes:** `ReadWriteOnce` (one node; EBS), `ReadWriteMany` (many nodes; EFS, NFS), `ReadOnlyMany`, `ReadWriteOncePod`.
- **EBS volumes live in one AZ.** A pod using one can only be scheduled in that AZ. Use `volumeBindingMode: WaitForFirstConsumer` so the volume is created in the AZ where the pod is scheduled, not before.
- **Reclaim policy:** `Delete` (default for dynamic; deleting the PVC deletes the disk) or `Retain` (keep the disk for manual recovery). Use `Retain` for anything precious.
- **Volume expansion:** allowed if the StorageClass sets `allowVolumeExpansion: true`.
- **Snapshots:** `VolumeSnapshot` objects through CSI.

**Why `WaitForFirstConsumer` matters.** With the default `Immediate` mode, the volume is created as soon as the PVC exists, in some AZ, say `1a`. Then the scheduler finds that the only node with room is in `1b`. The pod can't use a `1a` disk from `1b`, so it's stuck Pending. Waiting until a pod is scheduled, and then creating the disk in *that* pod's AZ, avoids the problem.

## Interview questions

<details class="q"><summary>Why do we need Services if pods have IPs?</summary>

Because pod IPs are temporary: every time a pod is rescheduled, scaled or redeployed, it gets a new IP, and there are usually several replicas. Clients would need to track the current list of healthy pods and load-balance themselves. A Service gives one stable name and virtual IP, keeps an up-to-date list of *ready* pods via EndpointSlices, and spreads connections across them. It also decouples clients from the deployment: you can replace every pod and clients never notice.

**Follow-up: when would you use a headless Service?** When clients need to reach specific pods rather than any pod, like StatefulSet members talking to each other (`kafka-0.kafka`), or when the client does its own load balancing (gRPC clients balancing per request across all pod IPs returned by DNS).

</details>

<details class="q"><summary>How do you roll out a config change safely?</summary>

Treat config like code: change it in Git, review, and deploy through the same pipeline. Because environment variables only change on restart, I make the change trigger a rolling restart, by putting a hash of the ConfigMap in a pod-template annotation (Helm's `checksum/config`), so the Deployment does a normal rolling update with readiness checks and can be rolled back. For risky changes, I prefer versioned ConfigMaps (`app-config-v2`) referenced by the Deployment, so rollback is just pointing back at v1. For feature behaviour that changes often, a feature-flag system is better than ConfigMaps.

</details>

## Scenarios

<details class="q"><summary>You need to run a three-node Kafka (or Postgres) cluster on Kubernetes. What objects do you use?</summary>

A **StatefulSet** with 3 replicas for stable identities (`kafka-0..2`), a **headless Service** so each broker has a stable DNS name for peers and clients, and **`volumeClaimTemplates`** so each replica gets its own PVC (gp3 EBS, `WaitForFirstConsumer`, `Retain`). **Pod anti-affinity** or topology spread so replicas land in different AZs and nodes. A **PodDisruptionBudget** with `maxUnavailable: 1`. Readiness probes that reflect real cluster membership. Ideally use an **operator** (Strimzi for Kafka, CloudNativePG for Postgres) that handles upgrades, failover and configuration. And seriously ask whether a managed service (MSK, RDS) is better.

</details>

<details class="q"><summary>A pod with an EBS-backed PVC is stuck Pending after its node died. Why?</summary>

The EBS volume lives in one AZ and may still be attached to the dead node. If no healthy node in that AZ has capacity (or the node group has no nodes there), the pod can't schedule; and until the old attachment is released (which can take minutes for a node that's unreachable rather than terminated), the volume can't attach elsewhere. Check `kubectl describe pod` events for volume node affinity conflicts or multi-attach errors. Fixes: make sure each AZ has capacity (one node group per AZ, or Karpenter with zone requirements), confirm the dead node is gone (deleting the Node object releases it), and for HA design the app to replicate data across AZs rather than relying on one volume.

</details>

<details class="q"><summary>Scenario: team B's pods can call team A's internal admin API in the same cluster. How do you lock it down?</summary>

Network traffic between pods is allowed by default, so add NetworkPolicies: a default-deny ingress policy in team A's namespace, then allow only the specific callers (by namespace and pod labels) on specific ports. Confirm the CNI enforces policies. Add authentication on the API itself (service-to-service tokens or mTLS via a mesh), because network rules are one layer, not the only one. Check RBAC too, so team B can't simply `exec` into team A's pods or read their Secrets. Longer term, consider default-deny for every namespace as a platform standard.

</details>

## Traps
- Treating Secrets as encrypted.
- Expecting environment variables from a ConfigMap to update in running pods.
- Using a Deployment with a shared RWO PVC for multiple replicas (they can't all mount it on different nodes).
- Forgetting the AZ affinity of EBS volumes.
- Thinking namespaces alone isolate tenants securely.
- Deployments without readiness probes: a broken version is "Ready" immediately and the rollout replaces every good pod.
