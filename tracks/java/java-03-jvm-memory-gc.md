# The JVM: memory, class loading, JIT and garbage collection
<!-- day: 2 | short: JVM and GC -->

Senior candidates are expected to explain what happens between `java -jar app.jar` and a running service, where objects live, how garbage collectors decide what to reclaim, which collector to choose, and how to size a JVM in a container. This is also the foundation for the troubleshooting module (day 7).

## What the JVM does

```flow
title: From source to running code
src: .java source [client]
jc: javac
bc: .class bytecode [store]
cl: Class loaders\nload, link, init
int: Interpreter
jit: JIT compilers\nC1 then C2 (hot code)
mc: Native machine code [cache]
gc: Garbage collector [worker]
src -> jc
jc -> bc
bc -> cl
cl -> int
int -> jit : hot methods
jit -> mc
```

### Class loading
- **Load → link (verify, prepare, resolve) → initialise** (static initialisers run on first active use).
- Delegation hierarchy: **bootstrap** (core `java.*`), **platform** (since Java 9, formerly extension), **application** (your classpath). A loader asks its parent first, which stops your code replacing `java.lang.String`.
- Frameworks and app servers create their own loaders (Spring Boot's fat-jar `LaunchedURLClassLoader`; hot reload in dev tools). **Class-loader leaks** (a thread or static reference holding a loader) cause `Metaspace` OOMs after repeated redeploys.

### JIT compilation
- Code starts **interpreted**. The JVM profiles it; hot methods are compiled by **C1** (quick, light optimisation), then the hottest by **C2** (aggressive optimisation using the profile): inlining, escape analysis, loop unrolling, lock elision. This is **tiered compilation**.
- Consequences: **warm-up** (the first requests are slower), and **deoptimisation** when an assumption breaks (a new subclass loaded invalidates an inlined call).
- Startup options: Class Data Sharing (AppCDS), CRaC checkpoint/restore, or **GraalVM native image** (ahead-of-time; fast startup and low memory, but no JIT peak performance and reflection needs configuration). Spring Boot 3 supports native images.

### Escape analysis
If the JIT proves an object never escapes a method, it can avoid allocating it on the heap (**scalar replacement**) and remove locks on it. That's why short-lived small objects are cheap.

## Memory areas

| Area | Holds | Per | Errors |
|---|---|---|---|
| **Heap** | All objects and arrays | JVM (shared) | `OutOfMemoryError: Java heap space` |
| Young generation (Eden + 2 survivor spaces) | New objects | | |
| Old generation | Long-lived objects | | |
| **Metaspace** (native memory, since Java 8; replaced PermGen) | Class metadata | JVM | `OutOfMemoryError: Metaspace` |
| **Thread stacks** | Frames: local variables, operand stack | Thread (default ~1 MB) | `StackOverflowError`; `unable to create native thread` |
| Code cache | JIT-compiled code | JVM | JIT stops compiling (slowdown) |
| **Direct memory** | `ByteBuffer.allocateDirect`, Netty, NIO | JVM | `OutOfMemoryError: Direct buffer memory` |

**Total process memory ≈ heap + metaspace + thread stacks × threads + code cache + direct buffers + GC structures + native libraries.** This is why a container with a 2 GB limit and `-Xmx2g` gets **OOMKilled** by Kubernetes: the heap alone already uses the whole budget.

### Stack vs heap
- Local primitives and references live in the stack frame; the objects they point to live on the heap (unless scalar-replaced).
- Each thread has its own stack: thread-confined data needs no synchronisation.

## Garbage collection

### How collectors find garbage
- **Reachability**, not reference counting: objects reachable from **GC roots** (thread stacks, static fields, JNI references) are live; everything else is garbage. Cycles are collected fine.
- **Generational hypothesis:** most objects die young. So the heap is split: frequent, cheap **minor GCs** on the young generation; rarer **major/mixed** GCs on the old generation.
- Minor GC: live objects in Eden are copied to a survivor space; objects surviving several GCs (the tenuring threshold) are **promoted** to the old generation. Copying is cheap when most objects are dead.
- **Stop-the-world (STW) pauses** happen when application threads must stop (at safepoints) so the GC can work safely. Modern collectors do most work **concurrently** with the application.

### The collectors

| Collector | Flag | Design | Pauses | Use when |
|---|---|---|---|---|
| Serial | `-XX:+UseSerialGC` | Single-threaded, STW | Long for large heaps | Tiny heaps, single-CPU containers |
| Parallel | `-XX:+UseParallelGC` | Multi-threaded STW | 100s of ms+ | Batch jobs; throughput over latency |
| **G1** (default since 9) | `-XX:+UseG1GC` | Heap split into regions; concurrent marking; collects regions with most garbage first; pause-time goal (`MaxGCPauseMillis=200`) | Tens to low hundreds of ms | General-purpose services; the safe default |
| **ZGC** | `-XX:+UseZGC` (generational in 21: `-XX:+ZGenerational`, default in 23) | Concurrent compaction with coloured pointers and load barriers | Under 1 ms, independent of heap size | Latency-sensitive services, large heaps |
| Shenandoah | `-XX:+UseShenandoahGC` | Concurrent compaction (Red Hat builds) | Under 10 ms | Similar to ZGC |
| Epsilon | `-XX:+UseEpsilonGC` | No collection at all | None until OOM | Benchmarks, very short-lived jobs |

**Trade-off triangle:** throughput, latency (pause times) and memory footprint. You can optimise two. Parallel maximises throughput; ZGC minimises pauses at some throughput and memory cost; G1 balances.

> **Rule of thumb** — Start with G1 and default settings, set the heap size properly, and measure before tuning. Most "GC problems" are allocation problems (too much garbage) or leaks, which no flag fixes.

### Reading a GC log
Enable unified logging: `-Xlog:gc*:file=gc.log:time,uptime,level,tags`. Look for:
- Pause times and frequency (are p99 latency spikes aligned with GC pauses?).
- **Allocation rate** (MB/s): high rates mean frequent young GCs.
- Old generation occupancy after each GC: **steadily rising after full GCs = leak**.
- `to-space exhausted` / evacuation failures (G1) or Full GCs: heap too small or humongous objects (objects ≥ half a region, e.g. huge arrays).

## Sizing the JVM in containers

- Java 10+ (and 8u191+) is **container-aware**: it reads cgroup CPU and memory limits.
- Prefer percentages to fixed sizes: `-XX:MaxRAMPercentage=75` (heap up to 75% of the container limit), leaving room for metaspace, stacks, direct memory and the OS.
- Set Kubernetes memory **request = limit** for JVM services (predictable, no OOMKill from node pressure), and size CPU so GC threads and JIT have room: very low CPU limits make GC slow and cause throttling (CFS quota), which looks like latency spikes.
- `-XX:+ExitOnOutOfMemoryError` (or `CrashOnOutOfMemoryError`) so a broken JVM dies and Kubernetes restarts it, plus `-XX:+HeapDumpOnOutOfMemoryError -XX:HeapDumpPath=/dumps` on a mounted volume for diagnosis.
- `-Xss` lowers per-thread stack size if you run thousands of platform threads (or move to virtual threads).

> **From your work** — Your backend runs as a container image built with a multi-stage Dockerfile (Maven build stage → JRE runtime, with Ghostscript installed for the PDF chunker) on Kubernetes with resource quotas. Memory-heavy paths in that service are good discussion material: large Excel uploads through Apache POI (know that `XSSFWorkbook` loads the whole workbook into memory, while streaming readers don't), PDF processing with PDFBox, and file jobs processing up to ~267K records. Be ready to explain how you'd size the heap with `MaxRAMPercentage`, why the pod limit must leave headroom beyond `-Xmx`, and how you'd stream large files instead of materialising them.

## References and memory leaks

| Reference | Collected when | Use |
|---|---|---|
| Strong | Never while reachable | Normal references |
| Soft | Under memory pressure | Memory-sensitive caches (unpredictable; prefer a bounded cache) |
| Weak | At the next GC once only weakly reachable | `WeakHashMap`, canonical maps, listeners |
| Phantom | After finalisation, for cleanup | `Cleaner` (replacement for `finalize`, deprecated) |

**Common Java memory leaks** (memory that is reachable but useless):
1. Unbounded caches and static maps (`static Map<String, X> cache = new HashMap<>()`).
2. `ThreadLocal` values in thread pools that are never `remove()`d (pool threads live forever).
3. Listeners and callbacks registered and never unregistered.
4. Long-lived collections holding request data (sessions, in-memory queues).
5. Class-loader leaks on redeploy (Metaspace).
6. Unclosed resources holding native memory (streams, direct buffers).
7. Hibernate persistence contexts kept open over huge loops (first-level cache grows: see the data access module).

## The Java Memory Model (preview)
The JMM defines when writes by one thread become **visible** to another, via **happens-before** relationships (`volatile`, locks, thread start/join, `final` field semantics). Without them, the JIT and CPU may reorder or cache values. Covered properly in the concurrency module.

## Say it

> **30 seconds** — Classes are loaded lazily by a parent-first loader hierarchy; code runs interpreted, then the JIT compiles hot methods with C1 then C2 using runtime profiles. Objects live on a generational heap; collectors trace reachability from GC roots, collect the young generation cheaply and the old generation less often. G1 is the balanced default, ZGC gives sub-millisecond pauses for latency-sensitive or large heaps, Parallel maximises batch throughput. In containers I size the heap as a percentage of the limit and leave headroom for non-heap memory.

> **2 minutes** — A JVM process isn't just heap: there's metaspace, thread stacks, the code cache and direct buffers, so in Kubernetes I set MaxRAMPercentage around 70 to 75 with request equal to limit, otherwise the pod gets OOMKilled even though the heap looks fine. For GC, I start with G1 and its pause goal, turn on unified GC logging, and look at pause times, allocation rate and old-generation occupancy after collections; a rising floor after full GCs means a leak, and I'd take a heap dump and look at dominators. If p99 latency is dominated by pauses on a big heap, I'd try generational ZGC. Most of the time, though, the fix is reducing allocation: streaming large files instead of loading them, batching, avoiding boxing in hot loops, and bounding caches. I also make the JVM exit on OOM and write a heap dump, so Kubernetes restarts it and we can diagnose afterwards.

## Scenarios

<details class="q"><summary>Your pod keeps getting OOMKilled, but heap usage in metrics never exceeds 60% of -Xmx. What's going on?</summary>

The container limit counts the whole process: heap plus metaspace, thread stacks (hundreds of threads × ~1 MB), code cache, direct buffers (Netty, NIO, some drivers), GC overhead and native libraries. If `-Xmx` is close to the limit, non-heap memory pushes the process over. Fixes: use `MaxRAMPercentage` (~70–75%), check thread count and direct memory (Native Memory Tracking: `-XX:NativeMemoryTracking=summary` then `jcmd <pid> VM.native_memory`), cap direct memory (`-XX:MaxDirectMemorySize`), and raise the limit if needed.
</details>

<details class="q"><summary>p99 latency spikes to 800 ms every few minutes. How do you check whether GC is the cause?</summary>

Correlate the spikes with GC logs or JFR GC events (or Micrometer's `jvm.gc.pause` metric). If pauses line up: look at which collection (young, mixed, full), heap occupancy before and after, and allocation rate. Full GCs suggest the old generation is filling (leak or undersized heap); long young pauses suggest a huge young generation with many survivors. Remedies: fix allocation hot spots, size the heap properly, tune G1's pause goal, or switch to ZGC. If pauses don't line up, look elsewhere: CPU throttling, connection pool waits, slow queries.
</details>

<details class="q"><summary>Old-generation usage after each full GC keeps rising until OOM. What next?</summary>

That's a leak signature. Capture a heap dump (on OOM automatically, or `jcmd <pid> GC.heap_dump`), open it in Eclipse MAT, and look at the **dominator tree** and "leak suspects": which objects retain the most memory and the path to GC roots. Typical culprits: a static map or unbounded cache, ThreadLocals in pools, listeners never removed, or a huge Hibernate persistence context. Fix the root cause, then add a bounded cache or cleanup and a test or metric that would catch it again.
</details>

<details class="q"><summary>Why might a service be slow for the first minute after each deploy?</summary>

JIT warm-up: code starts interpreted and gets compiled as it becomes hot; caches (application, connection pools, Hibernate metadata, class loading) are cold too. Mitigations: readiness probe that waits for warm-up, synthetic warm-up requests before taking traffic, gradual traffic shift (canary, slow start on the load balancer), AppCDS or CRaC for startup, and pre-initialising connection pools.
</details>

## Traps

- `-Xmx` equal to the container limit.
- Tuning GC flags before measuring.
- Calling `System.gc()`.
- Using soft references as a cache strategy.
- Forgetting `ThreadLocal.remove()` in pooled threads.
- Loading whole large files into memory.
- Ignoring metaspace and direct memory.
