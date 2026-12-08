# Kubernetes operations: resources, probes, scheduling, autoscaling, deployments and debugging

## Resource requests and limits

### Understand
The scheduler needs to know how much a pod needs to place it, and the node needs to stop one pod starving the others. **Requests** are for scheduling; **limits** are for enforcement.

### How it works
- **Requests:** the scheduler only places a pod on a node whose *allocatable* capacity minus the *sum of existing requests* fits it. Actual usage doesn't matter to the scheduler. Requests also set the pod's CPU **weight** under contention.
- **CPU limit:** enforced by the CFS quota. Exceeding it means **throttling**: the container is paused for the rest of each 100 ms period. Latency spikes; no crash.
- **Memory limit:** exceeding it means the kernel's OOM killer kills the container: **OOMKilled**, exit code **137**. Memory can't be throttled.
- **Node pressure:** if a node runs low on memory or disk, the kubelet **evicts** pods, starting with those using most beyond their requests.

### QoS classes

| Class | Condition | Eviction order |
|---|---|---|
| **Guaranteed** | Every container has requests = limits for CPU and memory | Last |
| **Burstable** | Some requests or limits set, not equal | Middle |
| **BestEffort** | No requests or limits | First |

### Practical guidance (and the debate)
- Always set **memory requests and limits**, usually equal (memory isn't compressible; overcommit causes OOM kills and evictions).
- Always set **CPU requests**. **CPU limits** are debated: they cause throttling even when the node has idle CPU, which hurts latency. Many teams set CPU requests only for latency-sensitive services, and use limits where noisy neighbours or multi-tenancy are concerns. Say both sides.
- Base numbers on real usage (Prometheus, VPA recommendations), with headroom.
- JVM: size heap relative to the container limit (`-XX:MaxRAMPercentage=75`), leaving room for metaspace, threads and off-heap buffers.

> **Rule of thumb** — Requests too high wastes money (nodes look full but sit idle). Requests too low causes noisy neighbours, evictions and bad scheduling. Limits too low cause throttling and OOM kills.

## Probes: liveness, readiness and startup

| Probe | Question | On failure | Typical check |
|---|---|---|---|
| **Startup** | Has the app finished starting? | Keep waiting until the threshold, then restart; other probes are disabled until it passes | Same endpoint as liveness, with a long allowance (`failureThreshold × periodSeconds`) |
| **Readiness** | Can it serve traffic **right now**? | Removed from Service endpoints (no restart) | Dependencies the request path needs, warm-up done, not overloaded |
| **Liveness** | Is it hopelessly stuck? | **Container restarted** | Process responsive (event loop not deadlocked); **not** dependencies |

Probe mechanisms: HTTP GET, TCP socket, exec command, gRPC.

### The mistakes interviewers look for
- **Liveness checks a dependency** (database). The database blips, every pod's liveness fails, Kubernetes restarts the whole fleet, and you've turned a database hiccup into a full outage. Liveness should only check the process itself.
- **No startup probe for slow starters** (JVM apps): liveness kills the pod before it finishes starting, causing CrashLoopBackOff.
- **Readiness that's too strict:** all pods go unready at once because of a shared dependency, so the Service has zero endpoints. Sometimes it's better to stay ready and return errors or degraded responses.
- **Same endpoint for both, with identical thresholds:** removes the distinction.

> **From your work** — Spring Boot Actuator exposes `/actuator/health/liveness` and `/actuator/health/readiness` separately; use them. Your long-running ingestion pods are an interesting case: readiness should go false during drain so no new work arrives, while liveness stays healthy.

## Scheduling controls

| Tool | What it does | Example |
|---|---|---|
| `nodeSelector` | Pod only on nodes with these labels | `nodepool: gpu` |
| **Node affinity** | Required or preferred node rules, with operators | Prefer `m6a` instances; require zone in `[a, b]` |
| **Pod affinity / anti-affinity** | Place near or away from other pods (by topology key) | Spread replicas across nodes; co-locate a cache with its app |
| **Taints and tolerations** | Nodes repel pods unless they tolerate the taint | Dedicated batch or GPU nodes |
| **Topology spread constraints** | Even spread across zones and nodes with a max skew | `maxSkew: 1` across `topology.kubernetes.io/zone` |
| **PriorityClass and preemption** | Higher-priority pods can evict lower ones when the cluster is full | Critical services above batch |
| **PodDisruptionBudget (PDB)** | Limits *voluntary* disruptions (drains, upgrades, consolidation) | `minAvailable: 2` or `maxUnavailable: 1` |

**Taints vs affinity:** a taint keeps *other* pods off a node; affinity attracts *your* pods to it. For dedicated nodes you need both: taint the nodes, and give your pods a toleration plus a node affinity.

> **From your work** — Your ingestion NodePool was tainted, so only the batch workers (with the matching toleration) landed there. That's the dedicated-node pattern; mention you'd pair it with node affinity so those pods can't drift onto general nodes either.

## Autoscaling: HPA, VPA, Cluster Autoscaler and KEDA

### Horizontal Pod Autoscaler (HPA)
Changes the **number of replicas** based on metrics.

```
desiredReplicas = ceil( currentReplicas × currentMetricValue / targetMetricValue )
```
- **Resource metrics** (CPU, memory as % of *requests*) come from metrics-server.
- **Custom metrics** (requests per second per pod) and **external metrics** (queue depth) come from adapters: Prometheus Adapter, or **KEDA**.
- **`behavior`:** stabilisation windows (scale-down defaults to 300 seconds), and policies like "add at most 4 pods or 100% per 60 seconds".
- Gotcha: CPU utilisation is relative to **requests**, so wrong requests mean wrong scaling.

### Vertical Pod Autoscaler (VPA)
Changes **requests (and limits) per pod** based on observed usage.
- Modes: `Off` (recommendations only, the safe way to start), `Initial` (set at pod creation), `Recreate`/`Auto` (evict and recreate pods with new values), and `InPlaceOrRecreate`, which uses **in-place pod resizing** (newer Kubernetes) to change resources without a restart where possible.
- Don't use VPA and HPA on the **same metric** (both on CPU fight each other). Common combination: HPA on a custom metric (RPS, queue length), VPA for right-sizing.

### HPA vs VPA

| | HPA | VPA |
|---|---|---|
| Scales | Replica count | Resources per pod |
| Good for | Stateless services with variable load | Right-sizing; workloads that can't scale out (singletons) |
| Speed | Seconds to minutes | Slower; may restart pods |
| Risk | Thrashing without stabilisation | Restarts; conflicts with HPA on the same metric |

### Cluster Autoscaler (CA)
Changes the **number of nodes**. It watches for **Pending** pods that can't fit, simulates which **node group** (Auto Scaling group) could fit them, and increases that group's desired count. It scales down nodes whose pods could fit elsewhere (below ~50% utilisation for ~10 minutes, respecting PDBs). Limitations: it works in node groups of fixed instance types, so you need many groups for variety, and scale-up depends on ASG speed. **Karpenter** is the modern alternative on AWS (see its module).

### KEDA (Kubernetes Event-Driven Autoscaling)
Feeds external event sources (Kafka lag, SQS depth, Prometheus queries, cron, RabbitMQ, Redis streams…) to the HPA and can **scale to zero**. A `ScaledObject` defines triggers; **scaling modifiers** combine triggers with formulas.

### How they fit together
```
Load ↑ ─► HPA / KEDA adds pods ─► pods Pending (no room) ─► Karpenter / CA adds nodes ─► pods run
Load ↓ ─► HPA removes pods ─► nodes underused ─► Karpenter consolidates / CA scales down
VPA (often in recommendation mode) keeps requests honest so both layers make good decisions.
```

> **From your work** — KEDA `ScaledObject` combining Kafka lag and SQS depth with a scaling modifier: 3 or more → 7 pods, otherwise 1, 60-second up and 300-second down stabilisation, and Karpenter adding m6a.large on-demand nodes. This is a complete pod-plus-node autoscaling story. Be ready for: "why a step to 7 rather than proportional?" (predictable capacity and DB connection limits; each pod held a pool of 20 connections) and "why not scale to zero?" (keeping one warm pod avoids cold-start latency for the first file).

## Deployment strategies, rolling updates and self-healing

### Rolling update (the Deployment default)
New ReplicaSet scales up while the old one scales down, governed by:
- `maxSurge`: extra pods above desired during the rollout (default 25%).
- `maxUnavailable`: pods allowed to be unavailable (default 25%). For zero downtime with small replica counts, use `maxUnavailable: 0, maxSurge: 1`.
- A new pod only counts once it's **Ready** (and stays ready for `minReadySeconds`).
- `progressDeadlineSeconds` marks a stuck rollout as failed. `kubectl rollout undo` rolls back to the previous ReplicaSet.

**Recreate** kills all old pods first: downtime, but needed when two versions can't run together.

**Blue-green and canary** need more than a plain Deployment: two Deployments with Service selector switching, or **Argo Rollouts** / **Flagger**, which shift traffic gradually via the ingress or mesh and roll back automatically on bad metrics. (See the CI/CD module.)

### Zero-downtime termination: the sequence to know
When a pod is deleted, two things happen **in parallel**: the kubelet starts shutdown, and the endpoints controller removes the pod from Services. Load balancers and kube-proxy take a moment to notice, so requests can still arrive after SIGTERM.

```
1. Pod marked Terminating → removed from EndpointSlices (propagates over seconds)
2. preStop hook runs (e.g. sleep 10 s, so routing updates first)
3. SIGTERM → app stops accepting new work, finishes in-flight requests
4. terminationGracePeriodSeconds (default 30 s) expires → SIGKILL
```
So: add a `preStop` sleep, handle SIGTERM gracefully (Spring `server.shutdown=graceful`), make the grace period longer than your longest request, and set readiness to fail during shutdown.

> **From your work** — Your `ScaleDownGuard` (a `SmartLifecycle` bean) paused listeners, acquired all semaphore permits (meaning every in-flight job had finished), and drained the executor for up to 7,200 seconds, with `terminationGracePeriodSeconds` at 7,320. That's an advanced graceful-shutdown design for long batch jobs. Explain the extra 120 seconds: headroom after the drain so the pod can finish shutting down before SIGKILL.

### Self-healing, concretely
- Container crashes → kubelet restarts it (with exponential back-off, which is CrashLoopBackOff).
- Liveness fails → restart.
- Readiness fails → removed from traffic until it recovers.
- Pod deleted or node lost → the ReplicaSet controller creates a replacement elsewhere.
- Node unhealthy → marked NotReady; pods evicted after a toleration period (default 300 seconds for `not-ready`/`unreachable` taints); autoscalers replace capacity.

## Debugging production issues

### The standard toolkit
```bash
kubectl get pods -o wide                      # status, restarts, node, IP
kubectl describe pod <pod>                    # events: scheduling, probes, pulls, OOM
kubectl logs <pod> -c <container> --previous  # logs of the crashed instance
kubectl get events --sort-by=.lastTimestamp   # cluster-wide recent events
kubectl top pod / kubectl top node            # live CPU and memory (metrics-server)
kubectl exec -it <pod> -- sh                  # inside the container
kubectl debug -it <pod> --image=busybox --target=<container>   # ephemeral debug container
kubectl rollout status|history|undo deploy/<name>
kubectl get endpointslices -l kubernetes.io/service-name=<svc>  # are pods behind the Service?
```

### Failure states and what they mean

| Symptom | Usual cause | Where to look |
|---|---|---|
| **Pending** | No node fits (requests too big, taints, affinity, quota, PVC zone), or autoscaler not adding nodes | `describe pod` events: "0/12 nodes available: insufficient memory…" |
| **ImagePullBackOff / ErrImagePull** | Wrong tag, private registry auth, ECR permissions, rate limits | Events; node IAM or `imagePullSecrets` |
| **CrashLoopBackOff** | App exits on start: bad config, missing secret, failed dependency, liveness killing a slow start | `logs --previous`; exit code; probes |
| **OOMKilled (137)** | Memory limit exceeded (or heap sized beyond the limit) | `describe` last state; memory metrics |
| **Running but not Ready** | Readiness failing; dependency down; slow warm-up | Probe events; app logs |
| **Evicted** | Node pressure (memory, disk, ephemeral storage) | Node conditions; usage vs requests |
| **CreateContainerConfigError** | Missing ConfigMap or Secret key | Events |
| **Service has no endpoints** | Selector doesn't match labels, or no pod is Ready | EndpointSlices; labels |
| **Intermittent DNS failures** | CoreDNS overloaded, `ndots:5` causing many lookups, conntrack races | CoreDNS metrics; NodeLocal DNSCache |
| **Latency spikes, no errors** | CPU throttling from limits | `container_cpu_cfs_throttled_periods_total` |
| **5xx during deploys** | No preStop or graceful shutdown; readiness wrong | Termination sequence above |

### Say it
> **2 minutes** — I go from the outside in. First, what's the user-visible symptom and when did it start, and did anything change: a deploy, a config change, a node event? Then I look at pod status: Pending points to scheduling, so I read the events for insufficient resources, taints, or volume zone issues; CrashLoopBackOff means I read the previous container's logs and the exit code, 137 being an OOM kill; Running but not Ready means probes or dependencies. If pods look fine, I check the Service has endpoints, then DNS, then the ingress. For performance problems I look at CPU throttling and memory against limits, node pressure, and then application metrics and traces to find whether the time goes to the database or a downstream call. Throughout, the first fix is usually to restore service, roll back or scale up, and then find the root cause.

## Scenarios

<details class="q"><summary>How would you recover from a Kubernetes node failure?</summary>

**What Kubernetes does on its own:** the node stops sending heartbeats; after about 40–50 seconds the node controller marks it `NotReady`/`Unreachable` and taints it; after the pods' toleration (default 300 seconds) they're marked for deletion, and Deployments' ReplicaSets create replacements on healthy nodes. Services stop routing to those pods once they're not ready. Karpenter or Cluster Autoscaler add capacity if needed.

**What needs you:** StatefulSet pods are **not** replaced automatically while the old pod might still be running (Kubernetes guarantees at most one pod per identity), so you must confirm the node is really gone and delete the Node object or force-delete the pod. EBS volumes may stay attached to the dead instance until it's terminated. Check PDBs aren't blocking drains.

**How to make it a non-event:** at least 2–3 replicas per service, spread across nodes and zones with topology spread constraints; PDBs; per-AZ capacity headroom; readiness probes; shorter toleration seconds for latency-critical services; and node health monitoring (the node auto-repair in EKS, or Karpenter replacing unhealthy nodes).

</details>

<details class="q"><summary>Pods are stuck in CrashLoopBackOff after a deploy. Walk through it.</summary>

`kubectl rollout undo` first if users are affected. Then: `kubectl logs --previous` for the crash reason; `describe pod` for the exit code and events. Exit 137 with OOMKilled → memory limit vs heap; exit 1 with a stack trace → config or code; "connection refused" to a dependency at start → missing secret, wrong env var, network policy; no logs and killed after N seconds → liveness probe failing during a slow start (add a startup probe). Compare the diff of the deploy: image, config, secrets, resources.

</details>

<details class="q"><summary>p99 latency is high but CPU usage is only 40%. What might Kubernetes be doing?</summary>

CPU throttling: with CPU limits, a multi-threaded app (a JVM with many GC and request threads) can burn its quota early in each 100 ms period and then be paused for the rest, so p99 suffers while average usage looks low. Check `container_cpu_cfs_throttled_periods_total` vs total periods. Fixes: raise or remove the CPU limit, size thread pools and GC threads to the CPU request, or set requests higher. Also check noisy neighbours on the node, and GC pauses.

</details>

## Traps
- Liveness probes that depend on databases.
- Thinking requests are limits, or that the scheduler looks at actual usage.
- HPA and VPA both on CPU for the same workload.
- Forgetting CPU utilisation in HPA is relative to requests.
- Assuming SIGTERM means no more traffic will arrive.
- Not knowing what exit code 137 means.
