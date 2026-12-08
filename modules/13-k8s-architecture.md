# Containers and Kubernetes architecture

## Containers and Docker

### Understand
"It works on my machine" happens because the app depends on things around it: OS libraries, runtime versions, config. A **container** packages the app with its dependencies into an image that runs the same everywhere, while sharing the host's kernel, so it's far lighter than a virtual machine.

### How it works
A container is just a Linux process with isolation:
- **Namespaces** give it its own view of the system: PID (its own process tree), network (its own interfaces and IP), mount (its own filesystem), UTS (hostname), IPC, user.
- **cgroups** limit and account for its resources: CPU, memory, I/O. This is what Kubernetes requests and limits turn into.
- **Union filesystem (overlayfs):** an image is a stack of read-only layers plus a thin writable layer. Layers are shared and cached, so pulling a new version only downloads changed layers.

### Containers vs VMs
| | Containers | Virtual machines |
|---|---|---|
| Isolation | Process level, shared kernel | Hardware level, own kernel |
| Start-up | Milliseconds to seconds | Tens of seconds to minutes |
| Size | MBs | GBs |
| Density | High | Lower |
| Security boundary | Weaker (kernel shared) | Stronger (sandboxed runtimes like gVisor or Firecracker microVMs close the gap) |

### Building good images
- **Multi-stage builds:** compile in a full SDK image, copy only the artefact into a slim runtime image (distroless, Alpine, or a JRE-only image).
- **Order layers for caching:** copy the dependency manifest and install dependencies before copying source code.
- **Run as non-root**, pin base image versions (by digest for production), scan images (Trivy, ECR scanning), keep images small.
- **One process per container**, logs to stdout/stderr, config from environment or mounted files.
- **Handle SIGTERM:** your process is PID 1 and must forward or handle signals (use `exec` form in `ENTRYPOINT`, or a tiny init like `tini`).

> **From your work** — You used multi-stage Docker builds for every service. If asked about JVM images: mention a JRE-only or distroless base, container-aware memory settings (`-XX:MaxRAMPercentage`), and layered Spring Boot jars for better caching.

### Container runtimes and the CRI
- **OCI** standards define the image format and the runtime spec.
- **runc** is the low-level runtime that creates the namespaces and cgroups.
- **containerd** and **CRI-O** are high-level runtimes that pull images and manage containers; Kubernetes talks to them through the **Container Runtime Interface (CRI)**.
- **Docker** is a developer toolchain built on containerd. Kubernetes removed **dockershim** in v1.24, so nodes run containerd or CRI-O directly. Docker-built images still run fine: they're OCI images.

## Kubernetes: the problem it solves

### Understand
Running hundreds of containers across dozens of machines raises questions: where does each container run? What restarts it when it dies? How do others find it? How do you roll out a new version without downtime? How do you scale it? Kubernetes answers all of these with one idea: **you declare the desired state, and controllers continuously work to make reality match it.**

## Kubernetes architecture

```
                         CONTROL PLANE
 kubectl/CI ──► kube-apiserver ◄──► etcd (all cluster state, Raft)
                    ▲   ▲   ▲
        ┌───────────┘   │   └──────────────┐
   kube-scheduler   kube-controller-manager   cloud-controller-manager
   (assign pods      (Deployment, ReplicaSet,  (load balancers, node
    to nodes)         Node, Job, EndpointSlice  lifecycle, routes)
                      controllers…)
 ─────────────────────────────────────────────────────────────────────
                         WORKER NODES
   kubelet ──CRI──► containerd ──► pods (containers)
   kube-proxy (iptables/IPVS) or eBPF dataplane (Cilium)
   CNI plugin (pod networking)   CSI driver (volumes)
```

### Control plane
- **kube-apiserver:** the front door and the only component that talks to etcd. Authenticates, authorises (RBAC), runs **admission controllers** (mutating, then validating; for example policy engines like Kyverno or OPA Gatekeeper), validates and stores objects. Everything else is a client that **watches** it.
- **etcd:** a consistent key-value store (Raft) holding all cluster state. Back it up; its health is the cluster's health. Run 3 or 5 members.
- **kube-scheduler:** watches for pods with no node. **Filters** nodes that can't run the pod (insufficient requested resources, taints, affinity, volume zone), **scores** the rest (spreading, resource balance, affinity preferences), and **binds** the pod to the best node.
- **kube-controller-manager:** runs the built-in controllers, each a reconcile loop: observe current state, compare with desired, act. Deployment controller manages ReplicaSets; ReplicaSet controller manages pod counts; Node controller notices dead nodes; and more.
- **cloud-controller-manager:** cloud-specific loops: create a cloud load balancer for a `LoadBalancer` Service, label nodes with zones, remove deleted instances.

### Worker nodes
- **kubelet:** the node agent. Watches for pods bound to its node, tells the runtime to start containers, mounts volumes, runs probes, reports status, and evicts pods under resource pressure.
- **Container runtime:** containerd or CRI-O.
- **kube-proxy:** programs iptables or IPVS rules so a Service's virtual IP routes to its ready pods. Many clusters replace it with Cilium's eBPF data plane.
- **CNI plugin:** gives each pod an IP and connects pods across nodes (AWS VPC CNI, Calico, Cilium).

On **EKS**, AWS runs the control plane (API servers and etcd across three AZs); you run (or let AWS manage) the nodes.

## What happens when you run `kubectl apply -f deployment.yaml`

This is a favourite interview question. Tell it as a story:

1. **kubectl** sends the Deployment to the **API server** over HTTPS.
2. The API server **authenticates** you, checks **RBAC**, runs **mutating admission** (inject defaults or sidecars), **validates** the schema, runs **validating admission** (policies), and writes it to **etcd**.
3. The **Deployment controller**, watching Deployments, sees a new one and creates a **ReplicaSet**.
4. The **ReplicaSet controller** sees it needs 3 pods and creates 3 **Pod** objects (with no node yet).
5. The **scheduler** sees unscheduled pods, filters and scores nodes, and writes a **binding** for each pod.
6. The **kubelet** on each chosen node sees a pod bound to it, asks **CNI** for networking (pod IP), asks **CSI** to attach and mount volumes, pulls the image through **containerd**, and starts the containers.
7. The kubelet runs **startup, readiness and liveness probes** and reports status to the API server.
8. When the pod is **Ready**, the **EndpointSlice controller** adds its IP to the Service's endpoints, and **kube-proxy** (or eBPF) updates routing so traffic reaches it.

No component calls another directly: they all communicate by writing to and watching the API server. That's why Kubernetes is resilient: any controller can crash and resume from the stored state.

### Say it
> **30 seconds** — Kubernetes is a container orchestrator built around declarative desired state. You tell the API server what you want, it's stored in etcd, and controllers run reconcile loops that keep nudging reality toward it: creating pods, rescheduling them when nodes die, updating endpoints. The scheduler places pods on nodes based on resource requests and constraints, and the kubelet on each node actually runs the containers and reports health back.

> **2 minutes** — The control plane has the API server, which is the only thing that talks to etcd and the hub everything else watches; etcd, the consistent store for all state; the scheduler, which filters and scores nodes for each new pod; and the controller manager, which runs reconcile loops for Deployments, ReplicaSets, nodes, jobs and so on. Each node runs a kubelet that starts containers through containerd via the CRI, sets up networking via the CNI plugin and storage via CSI, runs probes, and reports status. kube-proxy or an eBPF data plane routes Service virtual IPs to ready pods. When I apply a Deployment, the Deployment controller creates a ReplicaSet, which creates pods, the scheduler binds them, kubelets start them, and once readiness passes they're added to the Service endpoints. Everything is loosely coupled through watches on the API server, which is why the system self-heals.

## Deep-dive follow-ups

- **What if etcd is lost?** The cluster's state is gone; running pods keep running (kubelets keep containers alive), but nothing can change or heal. Hence etcd backups (managed services handle it).
- **What if the API server is down?** Existing workloads keep running and serving traffic; no scheduling, scaling or self-healing until it returns. This is static stability in action.
- **What if the scheduler is down?** New pods stay Pending; existing ones are unaffected.
- **How do controllers avoid fighting?** Each owns specific objects (owner references), and they use optimistic concurrency (`resourceVersion`) when updating. Controllers running with several replicas use **leader election** through Lease objects.
- **Level-triggered, not edge-triggered:** controllers reconcile the whole desired state each time, so missed events don't matter: the next loop fixes things.

## Compare: Kubernetes vs ECS vs Docker Swarm (and Nomad)

| | Kubernetes (EKS/AKS/GKE) | Amazon ECS | Docker Swarm | HashiCorp Nomad |
|---|---|---|---|---|
| What | Full orchestrator and extensible platform | AWS's own container orchestrator | Docker-native clustering | Lightweight scheduler for containers and non-containers |
| Complexity | High | Low to medium | Low | Low to medium |
| Ecosystem | Enormous (Helm, operators, mesh, GitOps) | AWS integrations | Small, largely stagnant | Moderate |
| Portability | Any cloud or on-premises | AWS only | Anywhere Docker runs | Anywhere |
| Control plane cost | EKS charges per cluster-hour | Free | Free | Self-run |
| Extensibility | CRDs and operators | Limited | Limited | Plugins |
| Best for | Large or multi-team platforms, portability, complex workloads | AWS-only teams wanting simplicity, especially with Fargate | Small, simple setups | Mixed workloads, simplicity |

### EKS vs ECS vs plain EC2
- **EC2 (with Auto Scaling groups):** you manage everything: AMIs, deployment, process supervision. Fine for a handful of services or special needs (licensed software, GPUs with custom setup).
- **ECS:** AWS-managed scheduling with task definitions and services, deep IAM and ALB integration, **Fargate** for serverless containers (no nodes). Fastest path for AWS-only teams.
- **EKS:** Kubernetes, managed control plane. Choose it for the ecosystem (Helm, ArgoCD, operators, KEDA, Karpenter), portability, or when the organisation already invests in Kubernetes. Costs more people-time. **EKS Auto Mode** (late 2024) lets AWS manage nodes, Karpenter-based scaling, and core add-ons.

### Say it
> **30 seconds** — If a team is all-in on AWS, has a modest number of services and wants the least operations, I'd pick ECS, probably with Fargate. If we need the Kubernetes ecosystem, things like operators, Helm, GitOps with Argo, KEDA or Karpenter, portability across clouds, or we're building an internal platform for many teams, EKS is worth its extra complexity. Plain EC2 only for workloads that don't fit containers well.

> **From your work** — You ran both: AKS on Azure in 2025 and EKS on AWS in 2026 after the migration, plus Elastic Beanstalk for some services. If asked why some services stayed on Beanstalk: smaller, simpler services where Kubernetes' overhead wasn't justified, which is a mature trade-off to describe.

## Traps
- Saying containers are "lightweight VMs" without explaining namespaces and cgroups.
- Believing Docker was removed from Kubernetes in a way that breaks Docker images. Only dockershim went.
- Thinking the API server talks directly to kubelets to start pods. Kubelets watch the API server (the API server does connect to kubelets for `logs`, `exec` and `port-forward`).
- Forgetting that pods keep running when the control plane is down.
