# Kubernetes workloads, configuration, networking and storage

## Pods

### Understand
A **pod** is the smallest deployable unit: one or more containers that share a network namespace (same IP, talk over `localhost`) and can share volumes, scheduled together on one node. Usually one main container per pod, plus optional helpers:
- **Init containers** run to completion before the main containers (wait for a dependency, run a migration, fetch config).
- **Sidecar containers** run alongside (log shippers, proxies). Native sidecars (an init container with `restartPolicy: Always`, stable since v1.33) start before and stop after the main container, which fixes old ordering problems.

Pods are **ephemeral and disposable**: when one dies it's replaced by a new pod with a new IP. Never manage bare pods; use a controller.

## The workload controllers

| Controller | Purpose | Key behaviour | Use for |
|---|---|---|---|
| **Deployment** | Stateless replicas | Manages ReplicaSets; rolling updates and rollbacks; pods interchangeable | APIs, web apps, workers |
| **ReplicaSet** | Keep N identical pods | Used by Deployments; rarely used directly | — |
| **StatefulSet** | Stateful replicas | Stable names (`db-0`, `db-1`), stable per-pod storage via `volumeClaimTemplates`, ordered start/stop/update, stable DNS via a headless Service | Databases, Kafka, ZooKeeper, Elasticsearch |
| **DaemonSet** | One pod per node (or per matching node) | Added automatically when nodes join | Log agents, node exporters, CNI and CSI agents |
| **Job** | Run to completion | Retries (`backoffLimit`), parallelism, completions; `activeDeadlineSeconds` | Batch tasks, migrations |
| **CronJob** | Jobs on a schedule | `concurrencyPolicy: Forbid/Replace/Allow`, `startingDeadlineSeconds` | Nightly reports, cleanup |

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

## ConfigMaps and Secrets

- **ConfigMap:** non-sensitive configuration as key-value pairs or files. Consumed as environment variables or mounted files.
- **Secret:** the same idea for sensitive values, but **only base64-encoded, not encrypted** by default. Protect them with: etcd encryption at rest (KMS envelope encryption, on by default in EKS for new clusters), RBAC limits on who can read Secrets, and, better, an external source of truth:
  - **External Secrets Operator:** syncs from AWS Secrets Manager or Parameter Store into Kubernetes Secrets.
  - **Secrets Store CSI Driver:** mounts secrets directly from the provider as files.
- **Updates:** mounted ConfigMaps and Secrets update in the pod eventually (about a minute); environment variables **don't** update until the pod restarts. Common pattern: put a hash of the config in a pod annotation (Helm's `checksum/config`) so config changes trigger a rolling restart.

> **From your work** — On AKS you used Azure Key Vault through the CSI driver; on AWS, Secrets Manager. That's the "Secrets Store CSI Driver" and "external secret store" answer from real experience.

## Namespaces, RBAC, quotas and policies

- **Namespaces** partition a cluster logically: per team, per environment or per app. Names are unique within a namespace. They are **not** a hard security boundary on their own.
- **RBAC:** `Role`/`ClusterRole` (what verbs on which resources) bound to users, groups or service accounts with `RoleBinding`/`ClusterRoleBinding`. Least privilege for CI systems and workloads.
- **ResourceQuota:** cap total CPU, memory, object counts per namespace. **LimitRange:** default and maximum requests and limits per container.
- **NetworkPolicy:** pod-level firewall rules (default deny, then allow specific traffic). Requires a CNI that enforces it (Calico, Cilium; the AWS VPC CNI supports network policies too).
- **Pod Security Admission:** enforce `baseline` or `restricted` standards (no privileged containers, non-root) per namespace.

> **From your work** — You used resource quotas on your services. Combine that with LimitRanges so pods without requests get sensible defaults, otherwise quota-enforced namespaces reject them.

## Storage: volumes, PVs, PVCs and StorageClasses

### Understand
Container filesystems vanish when the container restarts. Volumes provide storage that outlives containers, and persistent volumes outlive pods.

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

## Scenarios

<details class="q"><summary>You need to run a three-node Kafka (or Postgres) cluster on Kubernetes. What objects do you use?</summary>

A **StatefulSet** with 3 replicas for stable identities (`kafka-0..2`), a **headless Service** so each broker has a stable DNS name for peers and clients, and **`volumeClaimTemplates`** so each replica gets its own PVC (gp3 EBS, `WaitForFirstConsumer`, `Retain`). **Pod anti-affinity** or topology spread so replicas land in different AZs and nodes. A **PodDisruptionBudget** with `maxUnavailable: 1`. Readiness probes that reflect real cluster membership. Ideally use an **operator** (Strimzi for Kafka, CloudNativePG for Postgres) that handles upgrades, failover and configuration. And seriously ask whether a managed service (MSK, RDS) is better.

</details>

<details class="q"><summary>A pod with an EBS-backed PVC is stuck Pending after its node died. Why?</summary>

The EBS volume lives in one AZ and may still be attached to the dead node. If no healthy node in that AZ has capacity (or the node group has no nodes there), the pod can't schedule; and until the old attachment is released (which can take minutes for a node that's unreachable rather than terminated), the volume can't attach elsewhere. Check `kubectl describe pod` events for volume node affinity conflicts or multi-attach errors. Fixes: make sure each AZ has capacity (one node group per AZ, or Karpenter with zone requirements), confirm the dead node is gone (deleting the Node object releases it), and for HA design the app to replicate data across AZs rather than relying on one volume.

</details>

## Traps
- Treating Secrets as encrypted.
- Expecting environment variables from a ConfigMap to update in running pods.
- Using a Deployment with a shared RWO PVC for multiple replicas (they can't all mount it on different nodes).
- Forgetting the AZ affinity of EBS volumes.
- Thinking namespaces alone isolate tenants securely.
