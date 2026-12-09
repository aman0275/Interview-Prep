# Containers and Kubernetes architecture

**How this week fits together.** Containers package an app so it runs the same everywhere. Kubernetes runs many containers across many machines and keeps them healthy. Karpenter adds and removes those machines. Helm and Kustomize package the Kubernetes configuration, and Terraform builds the cloud infrastructure underneath. Each layer solves a problem the layer below leaves open; this module covers the first two.

## Containers and Docker

### Understand
"It works on my machine" happens because the app depends on things around it: OS libraries, runtime versions, config. A **container** packages the app with its dependencies into an image that runs the same everywhere, while sharing the host's kernel, so it's far lighter than a virtual machine.

**The problem before containers.** A Java service needs Java 21, a particular `libc`, some fonts for PDF generation and a config file. The developer's laptop has all of these; the test server has Java 17; production has different fonts. Every environment drifts, and deploys fail in ways that can't be reproduced. VMs solved this by shipping a whole operating system per app, but a VM is gigabytes and takes a minute to boot. Containers ship just the app and its user-space dependencies, and share the host's kernel: megabytes, starting in under a second.

> **Analogy** — A shipping container. Before containers, every port handled barrels, sacks and crates differently. A standard box that fits every ship, train and truck made logistics uniform. Docker images are that standard box for software: any machine with a container runtime can run them the same way.

### How it works
A container is just a Linux process with isolation:
- **Namespaces** give it its own view of the system: PID (its own process tree), network (its own interfaces and IP), mount (its own filesystem), UTS (hostname), IPC, user.
- **cgroups** limit and account for its resources: CPU, memory, I/O. This is what Kubernetes requests and limits turn into.
- **Union filesystem (overlayfs):** an image is a stack of read-only layers plus a thin writable layer. Layers are shared and cached, so pulling a new version only downloads changed layers.

**What that means in practice.** Run `ps` inside a container and you see only its own processes, with your app as PID 1: that's the PID namespace. It has its own IP address: network namespace. It sees its own root filesystem from the image: mount namespace. Meanwhile, on the host, the same app is just an ordinary process (with a different PID) that the kernel restricts. If it tries to use more memory than its cgroup allows, the kernel's OOM killer stops it, which is exactly the `OOMKilled` you see in Kubernetes. Namespaces control **what a process can see**; cgroups control **how much it can use**.

```
Host kernel (shared)
├── container A: PID ns, net ns (10.0.1.5), mount ns → image layers + writable layer, cgroup: 1 CPU, 512 MiB
├── container B: PID ns, net ns (10.0.1.6), mount ns → image layers + writable layer, cgroup: 2 CPU, 2 GiB
└── ordinary host processes
```

### Containers vs VMs
| | Containers | Virtual machines |
|---|---|---|
| Isolation | Process level, shared kernel | Hardware level, own kernel |
| Start-up | Milliseconds to seconds | Tens of seconds to minutes |
| Size | MBs | GBs |
| Density | High | Lower |
| Security boundary | Weaker (kernel shared) | Stronger (sandboxed runtimes like gVisor or Firecracker microVMs close the gap) |

**Why "weaker security boundary" matters.** All containers on a node share one kernel. A kernel vulnerability can let a process escape its container and reach others on the same node. For your own trusted services that's usually acceptable; for running untrusted code (customer code, CI jobs from forks) you'd use stronger isolation: microVMs (Firecracker, used by Lambda and Fargate), gVisor, or separate nodes.

### Building good images
- **Multi-stage builds:** compile in a full SDK image, copy only the artefact into a slim runtime image (distroless, Alpine, or a JRE-only image).
- **Order layers for caching:** copy the dependency manifest and install dependencies before copying source code.
- **Run as non-root**, pin base image versions (by digest for production), scan images (Trivy, ECR scanning), keep images small.
- **One process per container**, logs to stdout/stderr, config from environment or mounted files.
- **Handle SIGTERM:** your process is PID 1 and must forward or handle signals (use `exec` form in `ENTRYPOINT`, or a tiny init like `tini`).

```dockerfile
# Stage 1: build with the full JDK and Maven
FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /app
COPY pom.xml .
RUN mvn -q dependency:go-offline          # cached unless pom.xml changes
COPY src ./src
RUN mvn -q package -DskipTests

# Stage 2: run with only a JRE
FROM eclipse-temurin:21-jre
RUN useradd -r app
USER app
COPY --from=build /app/target/app.jar /app.jar
ENTRYPOINT ["java", "-XX:MaxRAMPercentage=75", "-jar", "/app.jar"]   # exec form: java is PID 1, gets SIGTERM
```

Why each line matters: the final image has no compiler or Maven (smaller, fewer vulnerabilities); dependencies are downloaded in their own layer, so changing a source file doesn't re-download them; the process runs as a non-root user; the exec-form `ENTRYPOINT` means Java receives `SIGTERM` directly (the shell form `ENTRYPOINT java -jar …` wraps it in `/bin/sh`, which doesn't forward signals, so graceful shutdown never happens and Kubernetes kills it after the grace period).

> **From your work** — You used multi-stage Docker builds for every service. If asked about JVM images: mention a JRE-only or distroless base, container-aware memory settings (`-XX:MaxRAMPercentage`), and layered Spring Boot jars for better caching.

### Container runtimes and the CRI
- **OCI** standards define the image format and the runtime spec.
- **runc** is the low-level runtime that creates the namespaces and cgroups.
- **containerd** and **CRI-O** are high-level runtimes that pull images and manage containers; Kubernetes talks to them through the **Container Runtime Interface (CRI)**.
- **Docker** is a developer toolchain built on containerd. Kubernetes removed **dockershim** in v1.24, so nodes run containerd or CRI-O directly. Docker-built images still run fine: they're OCI images.

```
kubelet ──CRI (gRPC)──► containerd ──► runc ──► namespaces + cgroups ──► your process
docker CLI ───────────► dockerd ────► containerd ──► runc            (the same lower layers)
```

<details class="q"><summary>Interview: what actually is a container, at the operating-system level?</summary>

A normal Linux process that the kernel isolates and limits. Namespaces give it its own view of process IDs, network interfaces, mounts, hostname and users, so it believes it's alone on the machine. Cgroups cap and measure its CPU, memory and I/O. Its filesystem comes from an image: read-only layers stacked with overlayfs plus a writable layer on top. There's no separate kernel and no hypervisor, which is why containers start in milliseconds and are small, and also why their isolation is weaker than a VM's.

**Follow-up: what happens when a container exceeds its memory limit?** The cgroup memory limit is enforced by the kernel: when the container's processes try to use more, the kernel's OOM killer kills a process in that cgroup, usually your app. Kubernetes reports it as `OOMKilled` with exit code 137 and restarts the container. CPU limits behave differently: exceeding them causes throttling (the process is paused until the next period), not a kill.

</details>

## Kubernetes: the problem it solves

### Understand
Running hundreds of containers across dozens of machines raises questions: where does each container run? What restarts it when it dies? How do others find it? How do you roll out a new version without downtime? How do you scale it? Kubernetes answers all of these with one idea: **you declare the desired state, and controllers continuously work to make reality match it.**

**Declarative vs imperative, with an example.** Imperative: "start 3 copies of the orders container on servers 4, 7 and 9". If server 7 dies at 3 a.m., nobody restarts that copy until a human notices. Declarative: "there should always be 3 healthy copies of orders running". Kubernetes stores that statement and keeps checking it. When server 7 dies, the count drops to 2, the difference is noticed, and a new copy is started on another server, with nobody awake.

> **Analogy** — A thermostat. You don't say "run the heater for 20 minutes". You say "keep the room at 21°C", and a loop measures, compares and acts, forever. Every Kubernetes controller is a thermostat for one kind of object.

```
          ┌──────────── reconcile loop (every controller) ────────────┐
          │  observe actual state ─► compare with desired ─► act      │
          │         ▲                                          │      │
          └─────────┴──────────────── repeat ◄─────────────────┘      │
desired:  replicas: 3          actual: 2 running pods  →  action: create 1 pod
```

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

**Why everything goes through the API server.** It's the single place where authentication, authorisation, validation and policy happen, and it's the only writer to etcd, so etcd's data is always valid. Components never talk to each other directly; they **watch** the API server (a long-lived stream of "this object changed") and write their results back. That makes the design loosely coupled: you can add a new controller (an operator, Karpenter, ArgoCD) without changing anything else, because it's just another client watching and writing objects.

**How the scheduler decides, with an example.** A pod requests 2 CPU and 4 GiB and tolerates the `gpu` taint. Filtering removes nodes with less than 2 CPU / 4 GiB *unrequested* (it looks at requests, not actual usage), nodes with taints the pod doesn't tolerate, and nodes in the wrong zone for its volume. Scoring then ranks the survivors: prefer nodes that spread replicas of the same app across zones, prefer balanced CPU/memory use, honour preferred affinities. The top-scoring node wins, and the scheduler writes the binding. It never starts anything itself.

### Worker nodes
- **kubelet:** the node agent. Watches for pods bound to its node, tells the runtime to start containers, mounts volumes, runs probes, reports status, and evicts pods under resource pressure.
- **Container runtime:** containerd or CRI-O.
- **kube-proxy:** programs iptables or IPVS rules so a Service's virtual IP routes to its ready pods. Many clusters replace it with Cilium's eBPF data plane.
- **CNI plugin:** gives each pod an IP and connects pods across nodes (AWS VPC CNI, Calico, Cilium).

On **EKS**, AWS runs the control plane (API servers and etcd across three AZs); you run (or let AWS manage) the nodes.

**The pod: the unit Kubernetes schedules.** Kubernetes doesn't schedule containers; it schedules **pods**, a group of one or more containers that share a network namespace (one IP, they talk over `localhost`) and can share volumes, and that are always placed on the same node together. Most pods have one main container; extra containers are helpers (a log shipper, a proxy sidecar, an init container that runs migrations before the app starts).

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

```
kubectl ─► API server ─► etcd
              │ watch
              ├─► Deployment controller ─► creates ReplicaSet
              ├─► ReplicaSet controller ─► creates 3 Pods (no node)
              ├─► Scheduler ─► binds each Pod to a node
              ├─► kubelet (node) ─► CNI (IP) + CSI (volume) + containerd (start) ─► probes ─► status Ready
              └─► EndpointSlice controller ─► adds pod IP ─► kube-proxy/eBPF routes Service traffic
```

### Say it
> **30 seconds** — Kubernetes is a container orchestrator built around declarative desired state. You tell the API server what you want, it's stored in etcd, and controllers run reconcile loops that keep nudging reality toward it: creating pods, rescheduling them when nodes die, updating endpoints. The scheduler places pods on nodes based on resource requests and constraints, and the kubelet on each node actually runs the containers and reports health back.

> **2 minutes** — The control plane has the API server, which is the only thing that talks to etcd and the hub everything else watches; etcd, the consistent store for all state; the scheduler, which filters and scores nodes for each new pod; and the controller manager, which runs reconcile loops for Deployments, ReplicaSets, nodes, jobs and so on. Each node runs a kubelet that starts containers through containerd via the CRI, sets up networking via the CNI plugin and storage via CSI, runs probes, and reports status. kube-proxy or an eBPF data plane routes Service virtual IPs to ready pods. When I apply a Deployment, the Deployment controller creates a ReplicaSet, which creates pods, the scheduler binds them, kubelets start them, and once readiness passes they're added to the Service endpoints. Everything is loosely coupled through watches on the API server, which is why the system self-heals.

## Deep-dive follow-ups

- **What if etcd is lost?** The cluster's state is gone; running pods keep running (kubelets keep containers alive), but nothing can change or heal. Hence etcd backups (managed services handle it).
- **What if the API server is down?** Existing workloads keep running and serving traffic; no scheduling, scaling or self-healing until it returns. This is static stability in action.
- **What if the scheduler is down?** New pods stay Pending; existing ones are unaffected.
- **How do controllers avoid fighting?** Each owns specific objects (owner references), and they use optimistic concurrency (`resourceVersion`) when updating. Controllers running with several replicas use **leader election** through Lease objects.
- **Level-triggered, not edge-triggered:** controllers reconcile the whole desired state each time, so missed events don't matter: the next loop fixes things.
- **What if a node dies?** The node stops sending heartbeats (it updates a Lease object every few seconds). After about 40 seconds the node controller marks it `NotReady`, and taints it; pods on it are evicted after their toleration period (300 seconds by default), and their controllers create replacements elsewhere. That's why the default recovery time from a dead node is around five minutes unless you shorten the tolerations.

**Level-triggered, explained.** An edge-triggered system reacts to events: "a pod died, start one". If that event is lost, nothing happens. A level-triggered system looks at the state: "I want 3, I see 2, start one". It doesn't matter how it got to 2 or whether it missed the event; the next loop notices. That's why Kubernetes heals itself even after controllers crash and restart.

<details class="q"><summary>Interview: the control plane goes down. What still works?</summary>

Everything that's already running keeps running: kubelets keep containers alive and restart crashed containers locally, kube-proxy or eBPF rules keep routing Service traffic to the pods that were ready, and DNS keeps answering from cached records. What stops is anything that needs a decision or a change: no new pods scheduled, no rescheduling from failed nodes, no scaling (HPA, Karpenter), no deploys, no new endpoints. So a control plane outage is serious but not instant downtime, which is one reason managed control planes (EKS runs them across three AZs) are worth paying for.

**Follow-up: a node also dies while the control plane is down?** Its pods are gone and nothing replaces them until the control plane returns, because rescheduling needs the API server and scheduler. Capacity headroom across nodes and AZs is what keeps you serving in the meantime.

</details>

<details class="q"><summary>Interview: why does Kubernetes store everything in etcd rather than a normal database?</summary>

It needs a small, strongly consistent store that supports **watches** (stream me every change to these keys) and survives node failures without split brain. etcd is built for exactly that: Raft consensus across 3 or 5 members, linearizable reads and writes, and efficient watch streams with revision numbers so clients can resume from where they left off. The API server's optimistic concurrency (`resourceVersion`) is built on etcd's revisions. A relational database could store the data, but doesn't give consensus-based HA and watches out of the box.

</details>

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

**Fargate in one paragraph.** With Fargate you don't manage nodes at all: each task (ECS) or pod (EKS) runs in its own small, AWS-managed microVM, sized to what you request, billed per second. No patching, no bin-packing, no node autoscaling, and strong isolation between workloads. The trade-offs: higher price per CPU-hour than well-packed EC2, slower start-up, no DaemonSets on EKS, limited GPU and storage options. Great for small teams and spiky or low-volume services; less so for large, steady fleets.

### Say it
> **30 seconds** — If a team is all-in on AWS, has a modest number of services and wants the least operations, I'd pick ECS, probably with Fargate. If we need the Kubernetes ecosystem, things like operators, Helm, GitOps with Argo, KEDA or Karpenter, portability across clouds, or we're building an internal platform for many teams, EKS is worth its extra complexity. Plain EC2 only for workloads that don't fit containers well.

> **From your work** — You ran both: AKS on Azure in 2025 and EKS on AWS in 2026 after the migration, plus Elastic Beanstalk for some services. If asked why some services stayed on Beanstalk: smaller, simpler services where Kubernetes' overhead wasn't justified, which is a mature trade-off to describe.

## Traps
- Saying containers are "lightweight VMs" without explaining namespaces and cgroups.
- Believing Docker was removed from Kubernetes in a way that breaks Docker images. Only dockershim went.
- Thinking the API server talks directly to kubelets to start pods. Kubelets watch the API server (the API server does connect to kubelets for `logs`, `exec` and `port-forward`).
- Forgetting that pods keep running when the control plane is down.
- Using the shell form of `ENTRYPOINT`, so the app never receives `SIGTERM` and can't shut down gracefully.
